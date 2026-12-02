// Полёт на карте (P16): трек из записей GPS журнала, проекция Меркатора для
// тайлов (как у OSM: 256 пикселей, зум z — 2^z тайлов по стороне), вид
// «вписать трек», точка под мышью, профиль рельефа под треком по тайлам
// высот Terrarium и сдвиг видео очков относительно журнала.
// Всё здесь — без DOM: картинки грузит и рисует components/blackbox/FlightMap.

import { Flight, Series, valueAt } from "./blackbox";

export const TILE = 256;
/** Зум тайлов высот: ~38 м на пиксель на экваторе — рельеф, а не дома. */
export const DEM_Z = 12;

export type MapLayer = "osm" | "topo" | "sat";
export const LAYER_MAX_Z: Record<MapLayer, number> = { osm: 19, topo: 17, sat: 19 };
export const ATTRIBUTION: Record<MapLayer | "dem", string> = {
  osm: "© OpenStreetMap",
  topo: "© OpenStreetMap, SRTM · © OpenTopoMap (CC-BY-SA)",
  sat: "© Esri, Maxar, Earthstar Geographics",
  dem: "Terrarium: © Mapzen, SRTM, USGS",
};

export interface TrackPoint {
  /** время журнала, с */
  t: number;
  lat: number;
  lon: number;
  /** высота GPS над уровнем моря, м */
  alt: number;
  /** путевая скорость, м/с, и курс, ° */
  speed: number;
  course: number;
  /** пройдено от начала трека, м */
  dist: number;
}

const R_EARTH = 6371000;
const RAD = Math.PI / 180;

/** Расстояние по большому кругу, м. */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Быстрее этого GPS не летает — точка-скачок (сбой приёмника) выкидывается, м/с. */
const MAX_SPEED_MS = 150;

/** Трек из серии GPS: только точки с фиксом (2D/3D), без нулей и скачков. */
export function flightTrack(f: Flight): TrackPoint[] {
  const g = f.series.GPS;
  if (!g || !g.count || !g.cols.lat || !g.cols.lon) return [];
  const c = g.cols;
  const out: TrackPoint[] = [];
  for (let i = 0; i < g.count; i++) {
    if (c.fix && c.fix[i] < 2) continue;
    const lat = c.lat[i];
    const lon = c.lon[i];
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0) || Math.abs(lat) > 85) continue;
    const prev = out[out.length - 1];
    const step = prev ? distanceM(prev.lat, prev.lon, lat, lon) : 0;
    if (prev && step > MAX_SPEED_MS * Math.max(0.2, g.t[i] - prev.t)) continue;
    out.push({
      t: g.t[i],
      lat,
      lon,
      alt: c.alt_m ? c.alt_m[i] : 0,
      speed: c.speed_ms ? c.speed_ms[i] : 0,
      course: c.course ? c.course[i] : 0,
      dist: (prev?.dist ?? 0) + step,
    });
  }
  return out;
}

// ---- проекция ----

/** Широта/долгота → пиксель мира на зуме z. */
export function worldPx(lat: number, lon: number, z: number): [number, number] {
  const s = TILE * 2 ** z;
  const sin = Math.sin(lat * RAD);
  return [((lon + 180) / 360) * s, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s];
}

/** Обратно: пиксель мира → широта/долгота. */
export function worldToLatLon(x: number, y: number, z: number): [number, number] {
  const s = TILE * 2 ** z;
  const lon = (x / s) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / s;
  return [Math.atan(Math.sinh(n)) / RAD, lon];
}

/** Вид карты: целый зум и центр в пикселях мира этого зума. */
export interface MapView {
  z: number;
  cx: number;
  cy: number;
}

/** Наибольший зум, при котором трек влезает в окно w×h с полями pad. */
export function fitView(track: { lat: number; lon: number }[], w: number, h: number, maxZ = 18, pad = 28): MapView {
  if (!track.length) return { z: 2, cx: TILE * 2, cy: TILE * 2 };
  let lat0 = Infinity, lat1 = -Infinity, lon0 = Infinity, lon1 = -Infinity;
  for (const p of track) {
    lat0 = Math.min(lat0, p.lat);
    lat1 = Math.max(lat1, p.lat);
    lon0 = Math.min(lon0, p.lon);
    lon1 = Math.max(lon1, p.lon);
  }
  for (let z = maxZ; z >= 1; z--) {
    const [x0, y1] = worldPx(lat0, lon0, z);
    const [x1, y0] = worldPx(lat1, lon1, z);
    if ((x1 - x0 <= w - 2 * pad && y1 - y0 <= h - 2 * pad) || z === 1) {
      return { z, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
    }
  }
  return { z: 1, cx: TILE, cy: TILE };
}

/** Точка на экране (левый верхний угол окна — 0,0). */
export function screenOf(v: MapView, w: number, h: number, lat: number, lon: number): [number, number] {
  const [x, y] = worldPx(lat, lon, v.z);
  return [x - v.cx + w / 2, y - v.cy + h / 2];
}

/** Зум на шаг (+1 / −1) вокруг точки экрана sx,sy: она остаётся на месте. */
export function zoomView(v: MapView, w: number, h: number, sx: number, sy: number, dz: number, maxZ: number): MapView {
  const z = Math.max(2, Math.min(maxZ, v.z + dz));
  if (z === v.z) return v;
  const k = 2 ** (z - v.z);
  const ax = v.cx + sx - w / 2;
  const ay = v.cy + sy - h / 2;
  return { z, cx: ax * k - (sx - w / 2), cy: ay * k - (sy - h / 2) };
}

export interface TileRef {
  z: number;
  /** номер тайла (x — по кругу через 180°) */
  x: number;
  y: number;
  /** где рисовать, пиксели окна */
  left: number;
  top: number;
}

/** Тайлы, видимые в окне w×h. */
export function visibleTiles(v: MapView, w: number, h: number): TileRef[] {
  const n = 2 ** v.z;
  const ox = v.cx - w / 2;
  const oy = v.cy - h / 2;
  const out: TileRef[] = [];
  for (let ty = Math.floor(oy / TILE); ty <= Math.floor((oy + h) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(ox / TILE); tx <= Math.floor((ox + w) / TILE); tx++) {
      out.push({ z: v.z, x: ((tx % n) + n) % n, y: ty, left: tx * TILE - ox, top: ty * TILE - oy });
    }
  }
  return out;
}

/** Ближайшая к точке экрана точка трека (не дальше maxPx) — её номер или null. */
export function nearestPoint(track: TrackPoint[], v: MapView, w: number, h: number, sx: number, sy: number, maxPx = 12): number | null {
  let best: number | null = null;
  let bestD = maxPx * maxPx;
  for (let i = 0; i < track.length; i++) {
    const [x, y] = screenOf(v, w, h, track[i].lat, track[i].lon);
    const d = (x - sx) ** 2 + (y - sy) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Положение в момент t: между соседними точками — по прямой. До первой точки — null. */
export function pointAt(track: TrackPoint[], t: number): TrackPoint | null {
  if (!track.length || t < track[0].t) return null;
  const last = track[track.length - 1];
  if (t >= last.t) return last;
  let lo = 0, hi = track.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (track[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = track[lo], b = track[hi];
  const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  const mix = (p: number, q: number) => p + (q - p) * k;
  return { t, lat: mix(a.lat, b.lat), lon: mix(a.lon, b.lon), alt: mix(a.alt, b.alt), speed: mix(a.speed, b.speed), course: a.course, dist: mix(a.dist, b.dist) };
}

// ---- цвет трека ----

/** Цвет по доле 0..1: синий (мало) → зелёный → жёлтый → красный (много). */
export function rampColor(k: number): string {
  const x = Math.max(0, Math.min(1, Number.isFinite(k) ? k : 0));
  return `hsl(${Math.round(220 - 220 * x)} 85% 55%)`;
}

/** Нижняя и верхняя граница для раскраски (5-й и 95-й перцентили — выброс не съедает шкалу). */
export function valueRange(values: (number | null)[]): [number, number] | null {
  const v = values.filter((x): x is number => x !== null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const lo = v[Math.floor((v.length - 1) * 0.05)];
  const hi = v[Math.ceil((v.length - 1) * 0.95)];
  return hi > lo ? [lo, hi] : [lo, lo + 1];
}

// ---- высота и рельеф ----

/** Высота Terrarium по цвету пикселя, м над уровнем моря. */
export function terrarium(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** Тайл высот (ключ "z/x/y") и пиксель в нём для точки. */
export function demPixel(lat: number, lon: number, z = DEM_Z): { key: string; x: number; y: number; px: number; py: number } {
  const [wx, wy] = worldPx(lat, lon, z);
  const x = Math.floor(wx / TILE);
  const y = Math.floor(wy / TILE);
  return { key: `${z}/${x}/${y}`, x, y, px: wx - x * TILE, py: wy - y * TILE };
}

/** Какие тайлы высот нужны под трек. */
export function demTilesFor(track: { lat: number; lon: number }[], z = DEM_Z): { z: number; x: number; y: number; key: string }[] {
  const seen = new Map<string, { z: number; x: number; y: number; key: string }>();
  for (const p of track) {
    const d = demPixel(p.lat, p.lon, z);
    if (!seen.has(d.key)) seen.set(d.key, { z, x: d.x, y: d.y, key: d.key });
  }
  return [...seen.values()];
}

/** Высота рельефа в точке по загруженным тайлам (256×256 высот) — билинейно; нет тайла — null. */
export function groundAt(tiles: Map<string, Float32Array>, lat: number, lon: number, z = DEM_Z): number | null {
  const d = demPixel(lat, lon, z);
  const h = tiles.get(d.key);
  if (!h) return null;
  const fx = Math.max(0, Math.min(TILE - 1.001, d.px - 0.5));
  const fy = Math.max(0, Math.min(TILE - 1.001, d.py - 0.5));
  const x = Math.floor(fx), y = Math.floor(fy);
  const kx = fx - x, ky = fy - y;
  const at = (i: number, j: number) => h[j * TILE + i];
  const top = at(x, y) * (1 - kx) + at(x + 1, y) * kx;
  const bottom = at(x, y + 1) * (1 - kx) + at(x + 1, y + 1) * kx;
  return top * (1 - ky) + bottom * ky;
}

/**
 * Высота от взлёта, м, во времени: коптер — QSTATE (барометр с акселерометром),
 * самолёт — BARO, иначе GPS. Ноль — в момент base (ARM или первая точка трека):
 * GPS по высоте гуляет на метры, барометр — нет.
 */
export function heightSource(f: Flight, track: TrackPoint[]): { at: (t: number) => number | null; base: number; name: "QSTATE" | "BARO" | "GPS" } {
  const arm = f.events.find((e) => e.kind === "arm");
  const base = arm ? Math.max(arm.t, track[0]?.t ?? arm.t) : (track[0]?.t ?? f.start);
  const pick: [Series | undefined, "QSTATE" | "BARO"][] = [[f.series.QSTATE, "QSTATE"], [f.series.BARO, "BARO"]];
  for (const [s, name] of pick) {
    if (!s || !s.count || !s.cols.alt_m) continue;
    const zero = valueAt(s, "alt_m", base) ?? 0;
    return { at: (t) => (t < s.t[0] ? null : (valueAt(s, "alt_m", t) ?? zero) - zero), base, name };
  }
  const zero = pointAt(track, base)?.alt ?? track[0]?.alt ?? 0;
  return { at: (t) => { const p = pointAt(track, t); return p ? p.alt - zero : null; }, base, name: "GPS" };
}

export interface ProfilePoint {
  t: number;
  dist: number;
  /** высота аппарата над уровнем моря: рельеф места взлёта + высота от взлёта, м */
  alt: number;
  /** рельеф под ним, м; нет тайла — null */
  ground: number | null;
}

export interface Profile {
  points: ProfilePoint[];
  /** самый низкий просвет над рельефом в полёте (после взлёта), м, и когда */
  minClear: { t: number; clear: number } | null;
  /** рельеф места взлёта, м */
  startGround: number | null;
}

/** Просвет ниже этого считается «у земли» (взлёт, посадка) и в minClear не идёт, м. */
const GROUND_CLEAR_M = 3;

/**
 * Профиль под треком. Высота аппарата = рельеф точки взлёта + высота от
 * взлёта: рельеф по тайлам высот (точность — метры, лес и дома не видны).
 */
export function terrainProfile(f: Flight, track: TrackPoint[], ground: (lat: number, lon: number) => number | null): Profile {
  if (!track.length) return { points: [], minClear: null, startGround: null };
  const h = heightSource(f, track);
  const start = pointAt(track, h.base) ?? track[0];
  const g0 = ground(start.lat, start.lon);
  const points: ProfilePoint[] = [];
  let minClear: Profile["minClear"] = null;
  let maxRel = 0;
  for (const p of track) {
    const rel = h.at(p.t);
    if (rel === null) continue;
    const g = ground(p.lat, p.lon);
    const alt = (g0 ?? 0) + rel;
    points.push({ t: p.t, dist: p.dist, alt, ground: g });
    maxRel = Math.max(maxRel, rel);
    if (g === null || g0 === null || p.t < h.base || maxRel < GROUND_CLEAR_M) continue;
    const clear = alt - g;
    if (rel > GROUND_CLEAR_M && (!minClear || clear < minClear.clear)) minClear = { t: p.t, clear };
  }
  return { points, minClear, startGround: g0 };
}

// ---- видео очков ----

/**
 * Где в журнале начинается видео, с: очки и DVR обычно пишут с ARM.
 * Пилот подвигает сдвиг сам, если начал запись раньше.
 */
export function videoOffsetGuess(f: Flight): number {
  return f.events.find((e) => e.kind === "arm")?.t ?? f.start;
}

/** Время в видео для курсора журнала; вне видео — null. */
export function videoTimeAt(cursor: number, offset: number, duration: number): number | null {
  const v = cursor - offset;
  return v < 0 || (Number.isFinite(duration) && duration > 0 && v > duration) ? null : v;
}

