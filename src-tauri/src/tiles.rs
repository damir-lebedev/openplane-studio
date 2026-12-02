//! Тайлы карты для «Полёта на карте» (P16): скачать curl-ом и держать на
//! диске. Что хоть раз смотрели дома, открывается в поле без сети.
//! Источники — открытые слои без ключа: схема OSM, рельеф OpenTopoMap,
//! снимки Esri и высоты Terrarium (PNG, высота в цвете — профиль под треком).

use std::fs;
use std::path::{Path, PathBuf};

use crate::source::download;
use crate::util::{err, Res};

/// Источник: имя, адрес с {z}/{x}/{y}, расширение файла в кэше, наибольший зум.
pub const SOURCES: &[(&str, &str, &str, u32)] = &[
    ("osm", "https://tile.openstreetmap.org/{z}/{x}/{y}.png", "png", 19),
    ("topo", "https://tile.opentopomap.org/{z}/{x}/{y}.png", "png", 17),
    ("sat", "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", "jpg", 19),
    ("dem", "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", "png", 15),
];

fn source(name: &str) -> Res<&'static (&'static str, &'static str, &'static str, u32)> {
    SOURCES.iter().find(|s| s.0 == name).ok_or_else(|| format!("нет слоя карты «{name}»"))
}

/// Адрес тайла; номер проверяется (за краем мира тайлов нет).
pub fn url(name: &str, z: u32, x: u32, y: u32) -> Res<String> {
    let s = source(name)?;
    if z > s.3 || x >= (1u32 << z) || y >= (1u32 << z) {
        return Err(format!("нет тайла {name} {z}/{x}/{y}"));
    }
    Ok(s.1.replace("{z}", &z.to_string()).replace("{x}", &x.to_string()).replace("{y}", &y.to_string()))
}

/// Где тайл лежит в кэше: <root>/tiles/<слой>/<z>/<x>/<y>.<ext>.
pub fn cache_path(root: &Path, name: &str, z: u32, x: u32, y: u32) -> Res<PathBuf> {
    let s = source(name)?;
    Ok(root.join("tiles").join(name).join(z.to_string()).join(x.to_string()).join(format!("{y}.{}", s.2)))
}

/// Тайл: из кэша, иначе скачать (через .part — оборванная загрузка не
/// остаётся «тайлом»). offline — только кэш.
pub fn get(root: &Path, name: &str, z: u32, x: u32, y: u32, offline: bool) -> Res<Vec<u8>> {
    let u = url(name, z, x, y)?;
    let path = cache_path(root, name, z, x, y)?;
    if let Ok(b) = fs::read(&path) {
        if !b.is_empty() {
            return Ok(b);
        }
    }
    if offline {
        return Err("тайла нет в кэше".into());
    }
    let part = path.with_extension("part");
    if let Err(e) = download(&u, &part) {
        let _ = fs::remove_file(&part);
        return Err(e);
    }
    fs::rename(&part, &path).map_err(err("кэш карты"))?;
    fs::read(&path).map_err(err("кэш карты"))
}

/// Сколько места занимает кэш карты, байт.
pub fn cache_size(root: &Path) -> u64 {
    fn walk(p: &Path) -> u64 {
        let Ok(rd) = fs::read_dir(p) else { return 0 };
        rd.flatten()
            .map(|e| match e.metadata() {
                Ok(m) if m.is_dir() => walk(&e.path()),
                Ok(m) => m.len(),
                Err(_) => 0,
            })
            .sum()
    }
    walk(&root.join("tiles"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_fills_numbers_and_checks_range() {
        assert_eq!(url("osm", 3, 4, 5).unwrap(), "https://tile.openstreetmap.org/3/4/5.png");
        // у Esri порядок y/x
        assert!(url("sat", 2, 1, 3).unwrap().ends_with("/tile/2/3/1"));
        assert!(url("osm", 3, 8, 0).is_err());
        assert!(url("dem", 16, 0, 0).is_err());
        assert!(url("nope", 1, 0, 0).is_err());
    }

    #[test]
    fn cached_tile_is_read_without_network() {
        let root = std::env::temp_dir().join(format!("op-tiles-{}", std::process::id()));
        let p = cache_path(&root, "topo", 10, 600, 300).unwrap();
        assert!(p.ends_with(Path::new("tiles/topo/10/600/300.png")));
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, [1u8, 2, 3]).unwrap();
        assert_eq!(get(&root, "topo", 10, 600, 300, true).unwrap(), vec![1, 2, 3]);
        assert!(get(&root, "topo", 10, 601, 300, true).is_err());
        assert_eq!(cache_size(&root), 3);
        let _ = fs::remove_dir_all(&root);
    }
}
