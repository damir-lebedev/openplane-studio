//! Регуляторы через полётник (ESC passthrough, 094 прошивки OpenPlane;
//! Betaflight отвечает так же): прочитать, что за регулятор на каждом
//! моторе и какая на нём прошивка. Порт держит link.rs; задача забирает его,
//! как чёрный ящик.
//!
//!   ПК:  MSP_SET_PASSTHROUGH (245)             → число регуляторов
//!   ПК:  4-way 0x37 (подключить ESC i)          → подпись, вход, режим
//!   ПК:  4-way 0x3A 0x1A00 ×0x70 (SiLabs)        → настройки BLHeli_S/Bluejay:
//!        версия 0..1, ревизия раскладки 2, раскладка 0x40, чип 0x50, имя 0x60
//!   ПК:  4-way 0x35 (запустить ESC i), 0x34 (выход) — плата перезагружается.
//!
//! Кадр 4-way: 2F cmd addrH addrL len params… crcH crcL (CRC16 XMODEM),
//! ответ: 2E cmd addrH addrL len params… ack crcH crcL. Описание — в
//! прошивке, include/copter/EscPassthrough.h.

use std::io::{Read, Write};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::link::quiet;
use crate::util::Res;

const MSP_SET_PASSTHROUGH: u8 = 245;
const CMD_EXIT: u8 = 0x34;
const CMD_RESET: u8 = 0x35;
const CMD_INIT: u8 = 0x37;
const CMD_READ: u8 = 0x3A;
const SILABS_SETTINGS: u16 = 0x1A00;
const SILABS_SETTINGS_LEN: u8 = 0x70;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct EscInfo {
    pub index: u8,
    pub ok: bool,
    /// Подпись чипа (0xE8B2 — EFM8BB2 и т.д.).
    pub signature: u16,
    /// 1 — SiLabs (BLHeli_S, Bluejay), 2 — Atmel, 4 — ARM (BLHeli_32, AM32).
    pub mode: u8,
    /// Настройки BLHeli_S/Bluejay (только SiLabs).
    pub main: Option<u8>,
    pub sub: Option<u8>,
    pub layout_rev: Option<u8>,
    pub layout: Option<String>,
    pub mcu: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EscReport {
    pub count: u8,
    pub escs: Vec<EscInfo>,
}

pub fn crc_xmodem(data: &[u8]) -> u16 {
    let mut crc: u16 = 0;
    for &b in data {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 { (crc << 1) ^ 0x1021 } else { crc << 1 };
        }
    }
    crc
}

pub fn frame(cmd: u8, addr: u16, params: &[u8]) -> Vec<u8> {
    let mut f = vec![0x2F, cmd, (addr >> 8) as u8, addr as u8, params.len() as u8];
    f.extend_from_slice(params);
    let crc = crc_xmodem(&f);
    f.push((crc >> 8) as u8);
    f.push(crc as u8);
    f
}

fn byte<P: Read + ?Sized>(p: &mut P, deadline: Instant) -> Res<u8> {
    let mut b = [0u8; 1];
    loop {
        match p.read(&mut b) {
            Ok(1) => return Ok(b[0]),
            Ok(_) => {}
            Err(e) if quiet(&e) => {}
            Err(e) => return Err(e.to_string()),
        }
        if Instant::now() > deadline {
            return Err("регуляторы: плата не отвечает".into());
        }
    }
}

/// MSP_SET_PASSTHROUGH: число регуляторов (0 — плата отказала: ARM, старая прошивка).
fn passthrough<P: Read + Write + ?Sized>(p: &mut P) -> Res<u8> {
    p.write_all(&[b'$', b'M', b'<', 0, MSP_SET_PASSTHROUGH, MSP_SET_PASSTHROUGH]).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(2);
    // до ответа в порту могут быть строки живых данных — ищем «$M»
    let mut last = 0u8;
    loop {
        let b = byte(p, deadline)?;
        if last == b'$' && b == b'M' {
            let dir = byte(p, deadline)?;
            let len = byte(p, deadline)?;
            let cmd = byte(p, deadline)?;
            let mut payload = Vec::new();
            for _ in 0..len {
                payload.push(byte(p, deadline)?);
            }
            byte(p, deadline)?; // xor
            if cmd != MSP_SET_PASSTHROUGH {
                last = 0;
                continue;
            }
            if dir != b'>' {
                return Err("регуляторы: прошивка платы не умеет passthrough".into());
            }
            return Ok(payload.first().copied().unwrap_or(0));
        }
        last = b;
    }
}

/// Команда 4-way: (параметры, подтверждение).
fn ask<P: Read + Write + ?Sized>(p: &mut P, cmd: u8, addr: u16, params: &[u8], wait: Duration) -> Res<(Vec<u8>, u8)> {
    p.write_all(&frame(cmd, addr, params)).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + wait;
    while byte(p, deadline)? != 0x2E {}
    let mut head = vec![0x2E];
    for _ in 0..4 {
        head.push(byte(p, deadline)?);
    }
    let len = if head[4] == 0 { 256 } else { head[4] as usize };
    for _ in 0..len + 1 {
        head.push(byte(p, deadline)?);
    }
    let crc = ((byte(p, deadline)? as u16) << 8) | byte(p, deadline)? as u16;
    if crc != crc_xmodem(&head) || head[1] != cmd {
        return Err("регуляторы: испорченный ответ платы".into());
    }
    let ack = head[5 + len];
    Ok((head[5..5 + len].to_vec(), ack))
}

/// Строка из поля настроек: печатные ASCII, без хвостовых пробелов и 0xFF.
fn text(b: &[u8]) -> Option<String> {
    let s: String = b.iter().take_while(|&&c| c != 0 && c != 0xFF).map(|&c| if (0x20..0x7F).contains(&c) { c as char } else { '?' }).collect();
    let s = s.trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

fn read_esc<P: Read + Write + ?Sized>(p: &mut P, index: u8) -> Res<EscInfo> {
    let mut info = EscInfo { index, ok: false, signature: 0, mode: 0, main: None, sub: None, layout_rev: None, layout: None, mcu: None, name: None };
    let (init, ack) = ask(p, CMD_INIT, 0, &[index], Duration::from_secs(2))?;
    if ack != 0 || init.len() < 4 {
        return Ok(info);
    }
    info.ok = true;
    info.signature = ((init[1] as u16) << 8) | init[0] as u16;
    info.mode = init[3];
    if info.mode == 1 {
        let (s, ack) = ask(p, CMD_READ, SILABS_SETTINGS, &[SILABS_SETTINGS_LEN], Duration::from_secs(2))?;
        if ack == 0 && s.len() == SILABS_SETTINGS_LEN as usize {
            info.main = Some(s[0]);
            info.sub = Some(s[1]);
            info.layout_rev = Some(s[2]);
            info.layout = text(&s[0x40..0x50]);
            info.mcu = text(&s[0x50..0x60]);
            info.name = text(&s[0x60..0x70]);
        }
    }
    Ok(info)
}

/// Всё целиком: passthrough, опрос каждого регулятора, запуск их прошивок, выход.
/// После выхода плата перезагружается — связь переподключится.
pub fn read_all<P: Read + Write + ?Sized>(p: &mut P) -> Res<EscReport> {
    let count = passthrough(p)?;
    if count == 0 {
        return Err("регуляторы: плата не дала passthrough — снимите ARM и закройте CLI".into());
    }
    let mut escs = Vec::new();
    let mut result = Ok(());
    for i in 0..count {
        match read_esc(p, i) {
            Ok(e) => escs.push(e),
            Err(e) => {
                result = Err(e);
                break;
            }
        }
    }
    // регуляторы — снова в свои прошивки, плата — из passthrough (даже после ошибки)
    for e in escs.iter().filter(|e| e.ok) {
        let _ = ask(p, CMD_RESET, 0, &[e.index], Duration::from_millis(500));
    }
    let _ = ask(p, CMD_EXIT, 0, &[0], Duration::from_millis(500));
    result.map(|_| EscReport { count, escs })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    /// Плата с passthrough: отвечает на MSP 245 и 4-way, регуляторы — в памяти.
    struct FakeBoard {
        out: VecDeque<u8>,
        inbox: Vec<u8>,
        escs: Vec<Option<(u16, Vec<u8>)>>, // подпись, настройки 0x70 (None — молчит)
        log: Vec<u8>,
    }

    impl FakeBoard {
        fn reply(&mut self, cmd: u8, addr: u16, params: &[u8], ack: u8) {
            let mut r = vec![0x2E, cmd, (addr >> 8) as u8, addr as u8, params.len() as u8];
            r.extend_from_slice(params);
            r.push(ack);
            let crc = crc_xmodem(&r);
            r.push((crc >> 8) as u8);
            r.push(crc as u8);
            self.out.extend(r);
        }
        fn handle(&mut self) {
            if self.inbox.starts_with(b"$M<") && self.inbox.len() >= 6 {
                self.inbox.drain(..6);
                let n = self.escs.len() as u8;
                self.out.extend(b"live garbage $ line\n".iter().copied());
                self.out.extend([b'$', b'M', b'>', 1, 245, n, 1 ^ 245 ^ n]);
                return;
            }
            if self.inbox.first() == Some(&0x2F) && self.inbox.len() >= 7 {
                let len = self.inbox[4] as usize;
                if self.inbox.len() < 5 + len + 2 {
                    return;
                }
                let f: Vec<u8> = self.inbox.drain(..5 + len + 2).collect();
                let (cmd, addr, p0) = (f[1], ((f[2] as u16) << 8) | f[3] as u16, f[5]);
                self.log.push(cmd);
                match cmd {
                    CMD_INIT => match self.escs.get(p0 as usize).cloned().flatten() {
                        Some((sig, _)) => self.reply(cmd, addr, &[sig as u8, (sig >> 8) as u8, b'd', if sig >> 8 >= 0xE8 { 1 } else { 4 }], 0),
                        None => self.reply(cmd, addr, &[0], 0x0F),
                    },
                    CMD_READ => {
                        let s = self.escs.iter().flatten().next().unwrap().1.clone();
                        self.reply(cmd, addr, &s[..p0 as usize], 0)
                    }
                    _ => self.reply(cmd, addr, &[0], 0),
                }
            }
        }
    }
    impl Read for FakeBoard {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            match self.out.pop_front() {
                Some(b) => {
                    buf[0] = b;
                    Ok(1)
                }
                None => Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "t")),
            }
        }
    }
    impl Write for FakeBoard {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.inbox.extend_from_slice(b);
            self.handle();
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn bluejay() -> Vec<u8> {
        let mut s = vec![0xFFu8; 0x70];
        s[0] = 0;
        s[1] = 21;
        s[2] = 208;
        s[0x40..0x50].copy_from_slice(b"#G_H_30#        ");
        s[0x50..0x60].copy_from_slice(b"#BLHELI$EFM8B21#");
        s[0x60..0x67].copy_from_slice(b"Bluejay");
        s
    }

    #[test]
    fn crc_and_frame() {
        assert_eq!(crc_xmodem(b"123456789"), 0x31C3);
        let f = frame(0x37, 0, &[2]);
        assert_eq!(&f[..6], &[0x2F, 0x37, 0, 0, 1, 2]);
        assert_eq!(f.len(), 8);
    }

    #[test]
    fn reads_every_esc_then_resets_and_exits() {
        let mut b = FakeBoard { out: VecDeque::new(), inbox: vec![], escs: vec![Some((0xE8B2, bluejay())), None, Some((0x1F06, vec![]))], log: vec![] };
        let r = read_all(&mut b).unwrap();
        assert_eq!(r.count, 3);
        let e = &r.escs[0];
        assert!(e.ok);
        assert_eq!(e.signature, 0xE8B2);
        assert_eq!(e.mode, 1);
        assert_eq!((e.main, e.sub, e.layout_rev), (Some(0), Some(21), Some(208)));
        assert_eq!(e.layout.as_deref(), Some("#G_H_30#"));
        assert_eq!(e.mcu.as_deref(), Some("#BLHELI$EFM8B21#"));
        assert_eq!(e.name.as_deref(), Some("Bluejay"));
        assert!(!r.escs[1].ok);
        assert!(r.escs[2].ok && r.escs[2].mode == 4 && r.escs[2].name.is_none());
        // ESC 1 и 3 запущены, в конце — выход
        assert_eq!(b.log, vec![CMD_INIT, CMD_READ, CMD_INIT, CMD_INIT, CMD_RESET, CMD_RESET, CMD_EXIT]);
    }

    #[test]
    fn refused_passthrough_is_an_error() {
        let mut b = FakeBoard { out: VecDeque::new(), inbox: vec![], escs: vec![], log: vec![] };
        assert!(read_all(&mut b).unwrap_err().contains("ARM"));
        assert!(b.log.is_empty());
    }
}
