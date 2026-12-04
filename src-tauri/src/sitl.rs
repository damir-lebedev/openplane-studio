//! Симулятор (SITL): прошивка коптера, собранная для ПК (env "sitl" в
//! platformio.ini прошивки, src/sitl/main.cpp), — настоящий CLI, настройки,
//! живые кадры, а вместо железа модель полёта. Приложение собирает её из той
//! же копии исходников, что и прошивку платы, запускает и подключается по
//! TCP, как к COM-порту (link.rs, порт "tcp:127.0.0.1:5761"). Настройки
//! симулятора — свой «флеш» в папке данных приложения.
//!
//! Борт — коптер (env "sitl", порт 5761) или самолёт (env "sitl-plane",
//! src/sitl_plane/main.cpp, порт 5762): самолёт собирается в копии исходников
//! для сборки этого самолёта (firmware::prepare + opconfig apply с plane.json),
//! поэтому в симуляторе летают его настройки.
//!
//! Борт из ангара (P83): «флеш» — свой у каждого (sitl/<id>.bin), чтобы
//! калибровки и автотриммер бортов не смешивались; после удачной сборки рядом
//! с exe — метка с хэшем конфигурации копии (OP_CONFIG_HASH из Project.h):
//! Studio сравнивает её с plane.json и просит пересобрать, если менялся.

use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::Mutex;

use serde::Serialize;
use tauri::AppHandle;

use crate::util::{command, home, local_data_dir, run_streaming, Res};

pub const PORT: u16 = 5761;
pub const PLANE_PORT: u16 = 5762;

/// Какой борт: "plane" — самолёт, всё остальное — коптер (как было).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Vehicle {
    Copter,
    Plane,
}

impl Vehicle {
    pub fn parse(name: &str) -> Vehicle {
        if name == "plane" {
            Vehicle::Plane
        } else {
            Vehicle::Copter
        }
    }
    pub fn env(self) -> &'static str {
        match self {
            Vehicle::Copter => "sitl",
            Vehicle::Plane => "sitl-plane",
        }
    }
    pub fn port(self) -> u16 {
        match self {
            Vehicle::Copter => PORT,
            Vehicle::Plane => PLANE_PORT,
        }
    }
    /// «Флеш» симулятора без ангара: у самолёта — свой, калибровки коптера ему чужие.
    fn eeprom(self) -> &'static str {
        match self {
            Vehicle::Copter => "eeprom.bin",
            Vehicle::Plane => "eeprom-plane.bin",
        }
    }
}

/// id борта ангара годится в имя файла (как у firmware::prepare); иначе — без борта.
fn craft_id(craft: Option<&str>) -> Option<&str> {
    craft.filter(|c| !c.is_empty() && c.len() <= 64 && c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'))
}

/// Файл «флеша»: у борта ангара — свой по id, без борта — общий для вида.
fn eeprom_name(vehicle: Vehicle, craft: Option<&str>) -> String {
    match craft_id(craft) {
        Some(id) => format!("{id}.bin"),
        None => vehicle.eeprom().to_string(),
    }
}

/// Что запущено: вид и борт (другой борт — перезапуск со своим «флешем»).
type Running = (Vehicle, Option<String>);

#[derive(Default)]
pub struct SitlState(Mutex<Option<Child>>, Mutex<Option<Running>>);

#[derive(Serialize)]
pub struct SitlStatus {
    /// Собранный симулятор (путь к exe) или None — сначала собрать.
    pub exe: Option<String>,
    pub running: bool,
    pub port: String,
    /// Хэш конфигурации, с которой собран exe (метка сборки); нет метки — None.
    pub config: Option<String>,
}

const BUILT_MARK: &str = "openplane-config.txt";

/// OP_CONFIG_HASH из include/config/Project.h копии (пишет opconfig apply).
fn project_hash(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(dir.join("include").join("config").join("Project.h")).ok()?;
    let line = text.lines().find(|l| l.starts_with("#define OP_CONFIG_HASH "))?;
    let value = line["#define OP_CONFIG_HASH ".len()..].trim();
    Some(value.trim_matches('"').to_string()).filter(|v| !v.is_empty())
}

pub fn port_name(vehicle: Vehicle) -> String {
    format!("tcp:127.0.0.1:{}", vehicle.port())
}

fn exe_path(dir: &Path, vehicle: Vehicle) -> PathBuf {
    let name = if cfg!(windows) { "program.exe" } else { "program" };
    dir.join(".pio").join("build").join(vehicle.env()).join(name)
}

fn data_dir() -> PathBuf {
    local_data_dir().join("sitl")
}

impl SitlState {
    fn running(&self) -> bool {
        let Ok(mut guard) = self.0.lock() else { return false };
        match guard.as_mut() {
            Some(child) => match child.try_wait() {
                Ok(None) => true,
                _ => {
                    *guard = None;
                    false
                }
            },
            None => false,
        }
    }

    pub fn status(&self, dir: &Path, vehicle: Vehicle) -> SitlStatus {
        let exe = exe_path(dir, vehicle);
        let built = exe.is_file();
        let config = built
            .then(|| exe.with_file_name(BUILT_MARK))
            .and_then(|m| std::fs::read_to_string(m).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        SitlStatus {
            exe: built.then(|| exe.to_string_lossy().into_owned()),
            running: self.running(),
            port: port_name(vehicle),
            config,
        }
    }

    pub fn start(&self, dir: &Path, vehicle: Vehicle, craft: Option<&str>) -> Res<String> {
        let want: Running = (vehicle, craft_id(craft).map(str::to_string));
        // запущен другой борт — остановить: симулятор один
        if self.running() {
            if self.1.lock().map_err(|_| "симулятор: блокировка")?.as_ref() == Some(&want) {
                return Ok(port_name(vehicle));
            }
            self.stop();
        }
        let exe = exe_path(dir, vehicle);
        if !exe.is_file() {
            return Err("SITL_NOT_BUILT: симулятор ещё не собран".into());
        }
        // сирота от упавшего/убитого прошлого Studio занял бы порт и папку
        if let Some(build) = exe.parent() {
            crate::system::kill_running_from(build);
        }
        let data = data_dir();
        std::fs::create_dir_all(&data).map_err(|e| format!("{}: {e}", data.display()))?;
        let mut cmd = command(&exe);
        with_mingw(&mut cmd);
        let child = cmd
            .args(["--port", &vehicle.port().to_string(), "--eeprom"])
            .arg(data.join(eeprom_name(vehicle, craft)))
            .current_dir(&data)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("{}: {e}", exe.display()))?;
        *self.0.lock().map_err(|_| "симулятор: блокировка")? = Some(child);
        *self.1.lock().map_err(|_| "симулятор: блокировка")? = Some(want);
        Ok(port_name(vehicle))
    }

    /// Остановить (родитель SITL держит ребёнка в задании Windows — уходят оба).
    pub fn stop(&self) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    /// Стереть настройки симулятора этого борта (как новая плата).
    pub fn reset_settings(&self, vehicle: Vehicle, craft: Option<&str>) -> Res<()> {
        self.stop();
        let f = data_dir().join(eeprom_name(vehicle, craft));
        if f.is_file() {
            std::fs::remove_file(&f).map_err(|e| format!("{}: {e}", f.display()))?;
        }
        Ok(())
    }
}

/// Собрать симулятор: pio run -e sitl (sitl-plane) в копии исходников. Нужен
/// компилятор C++ для ПК (на Windows — MinGW/WinLibs: ~/tools/mingw64 или в PATH).
pub fn build(app: &AppHandle, dir: &Path, vehicle: Vehicle) -> Res<(bool, String)> {
    let mut cmd = command(crate::firmware::pio()?);
    cmd.args(["run", "-e", vehicle.env(), "-d"]).arg(dir);
    with_mingw(&mut cmd);
    let exe = exe_path(dir, vehicle);
    let _ = std::fs::remove_file(exe.with_file_name(BUILT_MARK));
    let (code, tail) = run_streaming(app, "build", cmd)?;
    if code == 0 {
        if let Some(hash) = project_hash(dir) {
            let _ = std::fs::write(exe.with_file_name(BUILT_MARK), hash);
        }
    }
    Ok((code == 0, tail))
}

/// MinGW (~/tools/mingw64/bin) первым в PATH: компилятор для сборки и его DLL
/// (libstdc++-6, libgcc_s_seh-1, libwinpthread-1) для запуска. Прошивка
/// собирает симулятор статически (tools/sitl_link.py), но exe из копий
/// исходников до этого без DLL не стартует: Studio из меню «Пуск» MinGW в
/// PATH не видит, и Windows показывает «libstdc++-6.dll was not found».
fn with_mingw(cmd: &mut std::process::Command) {
    let mingw = home().join("tools").join("mingw64").join("bin");
    if !mingw.is_dir() {
        return;
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut parts = vec![mingw];
    parts.extend(std::env::split_paths(&path));
    if let Ok(joined) = std::env::join_paths(parts) {
        cmd.env("PATH", joined);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vehicle_picks_env_port_and_own_flash() {
        let plane = Vehicle::parse("plane");
        assert_eq!(plane.env(), "sitl-plane");
        assert_eq!(port_name(plane), "tcp:127.0.0.1:5762");
        // неизвестное и пустое — коптер, как было до выбора борта
        for name in ["", "copter", "boat"] {
            let v = Vehicle::parse(name);
            assert_eq!(v.env(), "sitl");
            assert_eq!(v.port(), PORT);
        }
        assert_ne!(Vehicle::Plane.eeprom(), Vehicle::Copter.eeprom());
        assert!(exe_path(Path::new("x"), plane).to_string_lossy().contains("sitl-plane"));
    }

    #[test]
    fn each_hangar_craft_has_own_flash() {
        assert_eq!(eeprom_name(Vehicle::Plane, Some("astro-1")), "astro-1.bin");
        assert_ne!(eeprom_name(Vehicle::Plane, Some("a")), eeprom_name(Vehicle::Plane, Some("b")));
        // без борта и с плохим id — общий файл вида, как было
        assert_eq!(eeprom_name(Vehicle::Plane, None), "eeprom-plane.bin");
        assert_eq!(eeprom_name(Vehicle::Copter, Some("")), "eeprom.bin");
        assert_eq!(eeprom_name(Vehicle::Plane, Some("../x")), "eeprom-plane.bin");
    }

    #[test]
    fn project_hash_reads_opconfig_header() {
        let dir = std::env::temp_dir().join(format!("op-sitl-hash-{}", std::process::id()));
        let inc = dir.join("include").join("config");
        std::fs::create_dir_all(&inc).unwrap();
        assert_eq!(project_hash(&dir), None);
        std::fs::write(inc.join("Project.h"), "#pragma once\n#define OP_BOARD_ENV \"x\"\n#define OP_CONFIG_HASH \"ab12cd\"\n").unwrap();
        assert_eq!(project_hash(&dir).as_deref(), Some("ab12cd"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
