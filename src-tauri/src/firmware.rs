//! Прошивка как исходники: описание (opconfig describe), копия для сборки,
//! запись конфигурации (opconfig apply), сборка и заливка через PlatformIO.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use crate::util::{cache_dir, command, core_dir, err, find_pio, find_python, run_capture, run_streaming, Res};

/// Что копировать из репозитория прошивки: только то, из чего она собирается.
const COPY_DIRS: &[&str] = &["include", "src", "lib"];
const COPY_ROOT_EXT: &[&str] = &["ini", "csv"];
/// Скрипты сборки из platformio.ini (extra_scripts = tools/sitl_link.py у
/// симулятора): без них PlatformIO падает «missing SConscript file».
const SCRIPT_DIRS: &[&str] = &["tools"];
/// Файлы, которые пишет приложение, — их нет в исходниках, синхронизация их не удаляет.
const GENERATED: &[&str] = &["include/config/Project.h"];

fn opconfig(source: &Path) -> Res<PathBuf> {
    let script = source.join("tools").join("opconfig.py");
    if script.is_file() {
        Ok(script)
    } else {
        Err(format!(
            "в {} нет tools/opconfig.py — это не исходники OpenPlane или они старые",
            source.display()
        ))
    }
}

fn python() -> Res<PathBuf> {
    find_python().ok_or_else(|| "не найден Python (ставится вместе с PlatformIO)".to_string())
}

pub fn pio() -> Res<PathBuf> {
    find_pio().ok_or_else(|| "не найден PlatformIO (pio)".to_string())
}

/// Всё о прошивке одним JSON — tools/opconfig.py describe.
pub fn describe(source: &Path) -> Res<Value> {
    let mut cmd = command(python()?);
    cmd.arg(opconfig(source)?).arg("describe").arg("--root").arg(source);
    let out = run_capture(cmd, None)?;
    if out.code != 0 {
        return Err(format!("opconfig describe: {}{}", out.stderr.trim(), out.stdout.trim()));
    }
    serde_json::from_str(&out.stdout).map_err(err("opconfig describe: не JSON"))
}

/// Записать конфигурацию в копию исходников — tools/opconfig.py apply.
/// Ошибки конфигурации — {"ok": false, "errors": [...]}, не Err.
pub fn apply(source: &Path, root: &Path, config: &Value) -> Res<Value> {
    let mut cmd = command(python()?);
    cmd.arg(opconfig(source)?).args(["apply", "--config", "-", "--root"]).arg(root);
    let out = run_capture(cmd, Some(&config.to_string()))?;
    match serde_json::from_str::<Value>(out.stdout.trim()) {
        Ok(v) => Ok(v),
        Err(_) => Err(format!("opconfig apply (код {}): {}{}", out.code, out.stderr.trim(), out.stdout.trim())),
    }
}

/// Выпуски прошивки на GitHub — теги vX.Y.Z, новые первыми.
pub fn versions() -> Res<Vec<String>> {
    crate::source::versions()
}

/// Исходники с GitHub в папку приложения: выпуск (тег) или ветка main —
/// только файлы, из которых собирается прошивка. Возвращает путь к исходникам.
pub fn fetch_github(app: &AppHandle, version: Option<&str>) -> Res<Fetched> {
    let root = cache_dir(app)?.join("source");
    fs::create_dir_all(&root).map_err(err("папка исходников"))?;
    let before = crate::source::marker_commit(&root.join("OpenPlaneProject"));
    let dir = crate::source::fetch(&root, version, &|_| {})?;
    let (reference, commit) = crate::source::marker(&dir).unwrap_or_default();
    Ok(Fetched { fresh: before.as_deref() != Some(commit.as_str()), dir: dir.to_string_lossy().into_owned(), reference, commit })
}

/// Что взяли с GitHub — чтобы кнопка показала итог, даже если качать было нечего.
#[derive(Debug, Serialize)]
pub struct Fetched {
    pub dir: String,
    /// выпуск (тег) или ветка
    pub reference: String,
    pub commit: String,
    /// false — этот коммит уже был скачан, ничего не менялось
    pub fresh: bool,
}

/// git-коммит исходников; "-dirty" — есть незакоммиченные правки в том, из
/// чего собирается прошивка (модели планера, документация и т. п. не в счёт).
/// Снимок, скачанный приложением, — коммит из его метки.
pub fn source_commit(source: &Path) -> Option<String> {
    let mut cmd = command("git");
    cmd.arg("-C").arg(source).args(["rev-parse", "--short", "HEAD"]);
    let head = match run_capture(cmd, None).ok().filter(|o| o.code == 0) {
        Some(out) => out.stdout.trim().to_string(),
        None => return crate::source::marker_commit(source).map(|c| c.chars().take(7).collect()),
    };
    let mut cmd = command("git");
    cmd.arg("-C").arg(source).args(["status", "--porcelain", "--untracked-files=no", "--"]);
    cmd.args(COPY_DIRS).args(["*.ini", "*.csv"]);
    let dirty = run_capture(cmd, None).map(|o| !o.stdout.trim().is_empty()).unwrap_or(false);
    Some(if dirty { format!("{head}-dirty") } else { head })
}

fn same_content(a: &Path, b: &Path) -> bool {
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(ma), Ok(mb)) if ma.len() == mb.len() => fs::read(a).ok() == fs::read(b).ok(),
        _ => false,
    }
}

fn collect(dir: &Path, base: &Path, out: &mut Vec<PathBuf>) -> Res<()> {
    for entry in fs::read_dir(dir).map_err(err("чтение папки"))? {
        let entry = entry.map_err(err("чтение папки"))?;
        let path = entry.path();
        if path.is_dir() {
            collect(&path, base, out)?;
        } else {
            out.push(path.strip_prefix(base).unwrap().to_path_buf());
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Prepared {
    pub dir: String,
    pub copied: usize,
    pub removed: usize,
}

/// Копия исходников для сборки этого самолёта: копируется только то, что
/// изменилось, — PlatformIO не пересобирает лишнего (.pio остаётся).
pub fn prepare(app: &AppHandle, source: &Path, plane_id: &str) -> Res<Prepared> {
    if plane_id.is_empty() || !plane_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("неверный id самолёта".into());
    }
    let dest = cache_dir(app)?.join("builds").join(plane_id);
    fs::create_dir_all(&dest).map_err(err("папка сборки"))?;

    // симулятор самолёта (env sitl-plane) собирается в той же копии: ему нужны фейки железа
    let dirs = || COPY_DIRS.iter().chain(SCRIPT_DIRS).chain(crate::source::NEEDED_TEST_DIRS.iter());
    let mut wanted: Vec<PathBuf> = Vec::new();
    for d in dirs() {
        let dir = source.join(d);
        if dir.is_dir() {
            collect(&dir, source, &mut wanted)?;
        }
    }
    for entry in fs::read_dir(source).map_err(err("исходники"))? {
        let path = entry.map_err(err("исходники"))?.path();
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if path.is_file() && COPY_ROOT_EXT.contains(&ext) {
            wanted.push(path.strip_prefix(source).unwrap().to_path_buf());
        }
    }

    let mut copied = 0;
    for rel in &wanted {
        let from = source.join(rel);
        let to = dest.join(rel);
        if !same_content(&from, &to) {
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent).map_err(err("папка сборки"))?;
            }
            fs::copy(&from, &to).map_err(err("копирование исходников"))?;
            copied += 1;
        }
    }

    // Лишнее (удалённое из исходников) — убрать, кроме .pio и файлов приложения.
    let mut existing = Vec::new();
    for d in dirs() {
        let dir = dest.join(d);
        if dir.is_dir() {
            collect(&dir, &dest, &mut existing)?;
        }
    }
    let mut removed = 0;
    for rel in existing {
        let generated = GENERATED.iter().any(|g| Path::new(g) == rel);
        if !generated && !wanted.contains(&rel) {
            let _ = fs::remove_file(dest.join(&rel));
            removed += 1;
        }
    }
    Ok(Prepared { dir: dest.to_string_lossy().into_owned(), copied, removed })
}

#[derive(Serialize)]
pub struct TaskResult {
    pub ok: bool,
    pub code: i32,
    pub tail: String,
    pub firmware: Option<String>,
}

fn firmware_file(dir: &Path, env: &str) -> Option<String> {
    let build = dir.join(".pio").join("build").join(env);
    ["firmware.bin", "firmware.hex", "firmware.elf"]
        .iter()
        .map(|f| build.join(f))
        .find(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
}

pub fn build(app: &AppHandle, dir: &Path, env: &str) -> Res<TaskResult> {
    crate::setup::seed_libdeps(dir, env);
    let mut cmd = command(pio()?);
    cmd.args(["run", "-e", env, "-d"]).arg(dir);
    let (code, tail) = run_streaming(app, "build", cmd)?;
    Ok(TaskResult { ok: code == 0, code, tail, firmware: firmware_file(dir, env) })
}

pub fn upload(app: &AppHandle, dir: &Path, env: &str, port: Option<&str>) -> Res<TaskResult> {
    let mut cmd = command(pio()?);
    cmd.args(["run", "-e", env, "-t", "nobuild", "-t", "upload", "-d"]).arg(dir);
    if let Some(port) = port {
        cmd.args(["--upload-port", port]);
    }
    let (code, tail) = run_streaming(app, "upload", cmd)?;
    Ok(TaskResult { ok: code == 0, code, tail, firmware: firmware_file(dir, env) })
}

/// tools/bf_board.py из исходников: плата из-под Betaflight — опрос, дамп CLI,
/// загрузчик DFU (bl), бэкап родной прошивки, заголовок платы, возврат родной.
/// Папки для файлов после --out создаются заранее.
pub fn bf_board(app: &AppHandle, source: &Path, args: &[String]) -> Res<TaskResult> {
    let script = source.join("tools").join("bf_board.py");
    if !script.is_file() {
        return Err(format!("в {} нет tools/bf_board.py — исходники прошивки старые", source.display()));
    }
    for pair in args.windows(2) {
        if pair[0] == "--out" {
            if let Some(dir) = Path::new(&pair[1]).parent() {
                fs::create_dir_all(dir).map_err(err("папка для файлов платы"))?;
            }
        }
    }
    let mut cmd = command(python()?);
    cmd.arg(script).args(args).env("PLATFORMIO_CORE_DIR", core_dir()).current_dir(source);
    let (code, tail) = run_streaming(app, "bfboard", cmd)?;
    Ok(TaskResult { ok: code == 0, code, tail, firmware: None })
}

/// Имя файла экспорта годится: `.bin`, без папок и запрещённых в Windows символов.
pub fn export_name_ok(name: &str) -> bool {
    file_name_ok(name, ".bin")
}

/// Имя файла с расширением `ext` (".bin", ".txt"): без папок и запрещённых в Windows символов.
pub fn file_name_ok(name: &str, ext: &str) -> bool {
    name.len() > ext.len()
        && name.len() <= 120
        && name.to_lowercase().ends_with(ext)
        && !name.starts_with('.')
        && !name.chars().any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control())
        && name != ".."
}

/// Расширения текстовых файлов, которые приложение сохраняет в «Загрузки»:
/// CLI (.txt), таблица журнала (.csv), страница для печати в PDF (.html).
const TEXT_EXTS: [&str; 3] = [".txt", ".csv", ".html"];

/// Текст CLI (diff all / dump), CSV или страница для печати — в «Загрузки»/<name>;
/// файл с таким именем есть — «<name> (2).txt» и дальше, старый не трогаем.
pub fn export_text(name: &str, text: &str, dest: Option<&Path>) -> Res<String> {
    let Some(ext) = TEXT_EXTS.iter().copied().find(|e| file_name_ok(name, e)) else {
        return Err(format!("имя файла «{name}» не подходит"));
    };
    let target_dir = match dest {
        Some(d) => d.to_path_buf(),
        None => downloads_dir().ok_or_else(|| "нет папки «Загрузки»".to_string())?,
    };
    fs::create_dir_all(&target_dir).map_err(err("папка для файла"))?;
    let stem = &name[..name.len() - ext.len()];
    let mut out = target_dir.join(name);
    let mut n = 2;
    while out.exists() {
        out = target_dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    fs::write(&out, text).map_err(err("запись файла"))?;
    Ok(out.to_string_lossy().into_owned())
}

/// Папка «Загрузки» пользователя; нет — None (тогда папка рядом с проектом).
fn downloads_dir() -> Option<PathBuf> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    let dir = PathBuf::from(home).join("Downloads");
    dir.is_dir().then_some(dir)
}

/// «Экспорт для телефона» (P48): собранный `firmware.bin` копией `<dest>/<name>`
/// (по умолчанию — «Загрузки»), затем папка открывается с выделенным файлом.
/// Телефон прошивает этот файл кнопкой «Прошить файлом»: самолёт со своими
/// датчиками и тумблерами собирается только на ПК (Config.h компилируется).
pub fn export_bin(dir: &Path, env: &str, name: &str, dest: Option<&Path>) -> Res<String> {
    if !export_name_ok(name) {
        return Err(format!("имя файла «{name}» не подходит"));
    }
    let bin = dir.join(".pio").join("build").join(env).join("firmware.bin");
    if !bin.is_file() {
        return Err(format!("NO_BIN: нет {} — сначала сборка", bin.display()));
    }
    let target_dir = match dest {
        Some(d) => d.to_path_buf(),
        None => downloads_dir().unwrap_or_else(|| dir.join("export")),
    };
    fs::create_dir_all(&target_dir).map_err(err("папка для файла"))?;
    let out = target_dir.join(name);
    fs::copy(&bin, &out).map_err(err("копия прошивки"))?;
    Ok(out.to_string_lossy().into_owned())
}

/// Показать файл в проводнике / Finder (папка — на Linux).
pub fn reveal(path: &Path) -> Res<()> {
    let mut cmd = if cfg!(windows) {
        let mut c = command("explorer");
        c.arg(format!("/select,{}", path.display()));
        c
    } else if cfg!(target_os = "macos") {
        let mut c = command("open");
        c.arg("-R").arg(path);
        c
    } else {
        let mut c = command("xdg-open");
        c.arg(path.parent().unwrap_or(path));
        c
    };
    cmd.spawn().map_err(err("проводник"))?;
    Ok(())
}

/// Открыть свой только что сохранённый файл программой по умолчанию (страница .html —
/// в браузере: там печать и «Сохранить как PDF»).
pub fn open_file(path: &Path) -> Res<()> {
    let mut cmd = if cfg!(windows) {
        let mut c = command("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else if cfg!(target_os = "macos") {
        command("open")
    } else {
        command("xdg-open")
    };
    cmd.arg(path);
    cmd.spawn().map_err(err("браузер"))?;
    Ok(())
}

#[cfg(test)]
mod export_tests {
    use super::*;

    #[test]
    fn export_name_rules() {
        assert!(export_name_ok("Мой-квадрик-matek-h743-quad.bin"));
        assert!(export_name_ok("openplane-matek-h743.BIN"));
        assert!(!export_name_ok("../evil.bin"));
        assert!(!export_name_ok("a\\b.bin"));
        assert!(!export_name_ok("firmware.hex"));
        assert!(!export_name_ok(".bin"));
        assert!(!export_name_ok("con:.bin"));
        assert!(file_name_ok("cli-speedybee.txt", ".txt"));
        assert!(!file_name_ok("cli.bin", ".txt"));
        assert!(!file_name_ok("../cli.txt", ".txt"));
    }

    #[test]
    fn text_export_never_overwrites() {
        let dest = std::env::temp_dir().join(format!("op-text-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dest);
        let a = export_text("diff.txt", "set a = 1\n", Some(&dest)).unwrap();
        let b = export_text("diff.txt", "set a = 2\n", Some(&dest)).unwrap();
        assert!(a.ends_with("diff.txt") && b.ends_with("diff (2).txt"));
        assert_eq!(fs::read_to_string(&a).unwrap(), "set a = 1\n");
        assert!(export_text("x/../y.txt", "", Some(&dest)).is_err());
        // журнал пилота: таблица и страница для печати, повтор — «(2)» с тем же расширением
        let c = export_text("logbook.csv", "a,b\n", Some(&dest)).unwrap();
        let c2 = export_text("logbook.csv", "a,b\n", Some(&dest)).unwrap();
        assert!(c.ends_with("logbook.csv") && c2.ends_with("logbook (2).csv"));
        assert!(export_text("logbook.html", "<p>", Some(&dest)).unwrap().ends_with("logbook.html"));
        assert!(export_text("run.exe", "", Some(&dest)).is_err());
        assert!(export_text(".csv", "", Some(&dest)).is_err());
        let _ = fs::remove_dir_all(&dest);
    }

    #[test]
    fn copies_built_bin_and_refuses_without_build() {
        let root = std::env::temp_dir().join(format!("op-export-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let dest = root.join("out");
        assert!(export_bin(&root, "matek-h743-quad", "q-matek-h743-quad.bin", Some(&dest)).unwrap_err().starts_with("NO_BIN"));
        let build = root.join(".pio").join("build").join("matek-h743-quad");
        fs::create_dir_all(&build).unwrap();
        fs::write(build.join("firmware.bin"), [1u8, 2, 3]).unwrap();
        let out = export_bin(&root, "matek-h743-quad", "q-matek-h743-quad.bin", Some(&dest)).unwrap();
        assert_eq!(fs::read(&out).unwrap(), vec![1, 2, 3]);
        assert!(out.ends_with("q-matek-h743-quad.bin"));
        assert!(export_bin(&root, "matek-h743-quad", "../x.bin", Some(&dest)).is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
