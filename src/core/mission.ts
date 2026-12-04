// Миссия самолёта (P76b) — прошивка autopilot/Mission.h, режим AUTO.
// Точка в плате — 16 байт (широта и долгота ×1e7, высота над домом, действие,
// кругов, скорость, радиус), CRC32 как zlib по всем точкам подряд. Загрузка —
// строками после STX: "mis clear", "mis wp …" на каждую точку (без ответа),
// "mis save N crc"; плата отвечает "@mis {ok,count,crc,draft,error}".
// Чтение — "mis get": "@wp i latE7 lonE7 alt act turns speed radius" и итог "@mis".
// Здесь же — длина, время и мА·ч маршрута и профиль над рельефом.

import { N_ } from "../i18n";
import { distanceM } from "./flightMap";

export type MissionAction = "WP" | "LOITER" | "LAND";
export const ACTIONS: MissionAction[] = ["WP", "LOITER", "LAND"];
const CODE: Record<MissionAction, number> = { WP: 0, LOITER: 1, LAND: 2 };

/** Config::MISSION_MAX_ITEMS прошивки */
export const MAX_POINTS = 32;

export interface MissionPoint {
  lat: number;
  lon: number;
  /** над домом (местом взлёта), м */
  alt: number;
  action: MissionAction;
  /** LOITER: сколько кругов, 0 — без конца */
  turns: number;
  /** воздушная скорость участка, м/с; 0 — круизная */
  speed: number;
  /** LOITER: радиус, м; 0 — LOITER_RADIUS_M */
  radius: number;
}

/** mission.json рядом с plane.json в ангаре. */
export interface MissionDoc {
  version: 1;
  points: MissionPoint[];
  /** дом (место взлёта) для профиля и первого участка; нет — от первой точки */
  home?: [number, number] | null;
  /** ток в круизе, А (из журналов или вручную) */
  cruiseAmps?: number | null;
  /** ёмкость батареи, мА·ч (0 — не считать долю) */
  packMah?: number | null;
  /** CRC последней миссии, загруженной в плату из Studio */
  uploadedCrc?: string | null;
}

export const emptyMission = (): MissionDoc => ({ version: 1, points: [] });

export function newPoint(lat: number, lon: number, prev?: MissionPoint): MissionPoint {
  return { lat, lon, alt: prev ? prev.alt : 100, action: "WP", turns: 0, speed: 0, radius: 0 };
}

// ---------------- формат платы ----------------

const e7 = (deg: number) => Math.round(deg * 1e7);
const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v) || 0));

/** Как MissionUpload::parseItem примет: целые и в границах. */
export function boardPoint(p: MissionPoint): MissionPoint {
  return {
    lat: e7(p.lat) / 1e7,
    lon: e7(p.lon) / 1e7,
    alt: clampInt(p.alt, -1000, 10000),
    action: p.action,
    turns: clampInt(p.turns, 0, 255),
    speed: clampInt(p.speed, 0, 255),
    radius: clampInt(p.radius, 0, 10000),
  };
}

/** 16 байт точки — Mission::encode. */
export function encodePoint(p: MissionPoint): Uint8Array {
  const b = boardPoint(p);
  const out = new Uint8Array(16);
  const dv = new DataView(out.buffer);
  dv.setInt32(0, e7(b.lat), true);
  dv.setInt32(4, e7(b.lon), true);
  dv.setInt16(8, b.alt, true);
  out[10] = CODE[b.action];
  out[11] = b.turns;
  out[12] = b.speed;
  out[13] = 0;
  dv.setUint16(14, b.radius, true);
  return out;
}

let table: Uint32Array | null = null;

/** CRC32 как zlib.crc32. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = ~crc >>> 0;
  for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/** CRC миссии, как Mission::crc() — 8 hex-цифр строчными. */
export function missionCrc(points: MissionPoint[]): string {
  let c = 0;
  for (const p of points) c = crc32(encodePoint(p), c);
  return c.toString(16).padStart(8, "0");
}

export function wpCommand(p: MissionPoint): string {
  const b = boardPoint(p);
  return `mis wp ${e7(b.lat)} ${e7(b.lon)} ${b.alt} ${CODE[b.action]} ${b.turns} ${b.speed} ${b.radius}`;
}

/** Все строки загрузки по порядку. */
export function uploadCommands(points: MissionPoint[]): string[] {
  return ["mis clear", ...points.map(wpCommand), `mis save ${points.length} ${missionCrc(points)}`];
}

export interface MisReply {
  ok: boolean;
  count: number;
  crc: string;
  draft: number;
  error?: string;
}

/** "@mis {...}" → ответ; другая строка — null. */
export function parseMis(line: string): MisReply | null {
  const m = /^@mis (\{.*\})\s*$/.exec(line.trim());
  if (!m) return null;
  try {
    const v = JSON.parse(m[1]) as MisReply;
    return typeof v.ok === "boolean" ? v : null;
  } catch {
    return null;
  }
}

/** "@wp i latE7 lonE7 alt act turns speed radius" → точка. */
export function parseWp(line: string): { index: number; point: MissionPoint } | null {
  if (!line.trim().startsWith("@wp ")) return null;
  const v = line.trim().slice(4).split(/\s+/).map(Number);
  if (v.length !== 8 || v.some((x) => !Number.isFinite(x))) return null;
  const action = ACTIONS[v[4]];
  if (!action) return null;
  return {
    index: v[0],
    point: { lat: v[1] / 1e7, lon: v[2] / 1e7, alt: v[3], action, turns: v[5], speed: v[6], radius: v[7] },
  };
}

/** Ответ на "mis get" из строк консоли: точки по номерам и итог; итога ещё нет — null. */
export function collectGet(lines: string[]): { points: MissionPoint[]; reply: MisReply } | null {
  const got: MissionPoint[] = [];
  for (const l of lines) {
    const wp = parseWp(l);
    if (wp) {
      got[wp.index] = wp.point;
      continue;
    }
    const r = parseMis(l);
    if (r) return { points: got.slice(0, r.count).filter(Boolean), reply: r };
  }
  return null;
}

/** Итог загрузки из строк консоли после "mis clear": ответ на save или первая ошибка; ещё не пришёл — null. */
export function uploadResult(lines: string[]): MisReply | null {
  let replies = 0;
  for (const l of lines) {
    const r = parseMis(l);
    if (!r) continue;
    replies++;
    if (!r.ok || replies >= 2) return r; // первый ответ — на clear, второй — на save
  }
  return null;
}

/** Почему миссию не загрузить (те же правила, что в плате); пусто — годится. */
export function missionProblems(points: MissionPoint[]): string[] {
  const out: string[] = [];
  if (!points.length) out.push(N_("нет точек"));
  if (points.length > MAX_POINTS) out.push(N_("больше 32 точек"));
  if (points.some((p, i) => p.action === "LAND" && i !== points.length - 1)) out.push(N_("посадка — только последней точкой"));
  if (points.some((p) => p.action !== "LAND" && p.alt < 20)) out.push(N_("точка ниже 20 м над домом"));
  if (points.some((p) => p.action === "LOITER" && p.turns === 0 && points.indexOf(p) !== points.length - 1))
    out.push(N_("круги без конца — дальше самолёт не полетит"));
  return out;
}

// ---------------- длина, время, энергия ----------------

export interface PlanParams {
  /** круизная скорость, м/с (CRUISE_AIRSPEED_MS) */
  cruiseMs: number;
  /** радиус круга по умолчанию, м (LOITER_RADIUS_M) */
  loiterRadiusM: number;
  /** ток в круизе, А; нет — мА·ч не считаем */
  cruiseAmps: number | null;
}

export interface Leg {
  /** откуда (null — от дома) и куда (номер точки) */
  from: number | null;
  to: number;
  distM: number;
  timeS: number;
}

export interface PlanStats {
  legs: Leg[];
  distM: number;
  timeS: number;
  mah: number | null;
  /** есть круги без конца: время и мА·ч — до первого круга */
  endless: boolean;
}

export function planStats(points: MissionPoint[], home: [number, number] | null, k: PlanParams): PlanStats {
  const legs: Leg[] = [];
  let distM = 0;
  let timeS = 0;
  let endless = false;
  let prev: [number, number] | null = home;
  points.forEach((p, i) => {
    const speed = Math.max(3, p.speed || k.cruiseMs);
    let d = prev ? distanceM(prev[0], prev[1], p.lat, p.lon) : 0;
    if (p.action === "LOITER") {
      const r = p.radius || k.loiterRadiusM;
      if (p.turns === 0) endless = true;
      else d += p.turns * 2 * Math.PI * r;
    }
    const t = d / speed;
    legs.push({ from: i ? i - 1 : null, to: i, distM: d, timeS: t });
    distM += d;
    timeS += t;
    prev = [p.lat, p.lon];
  });
  const mah = k.cruiseAmps && k.cruiseAmps > 0 ? (k.cruiseAmps * timeS * 1000) / 3600 : null;
  return { legs, distM, timeS, mah, endless };
}

/**
 * Ток в круизе по журналу самолёта: мА·ч на время в воздухе по всем его
 * полётам (≥ 60 с) — средний, вместе со взлётом; нет полётов — null.
 */
export function cruiseAmpsFromLog(entries: { craft: string; vehicle: string; mah: number | null; armedS: number }[], craft: string): number | null {
  let mah = 0;
  let s = 0;
  for (const e of entries) {
    if (e.vehicle !== "plane" || e.craft !== craft || !e.mah || e.armedS < 60) continue;
    mah += e.mah;
    s += e.armedS;
  }
  return s > 0 ? Math.round(((mah * 3.6) / s) * 10) / 10 : null;
}

// ---------------- профиль над рельефом ----------------

/** Запас над землёй меньше этого — «деревья и дома», м (тайлы высот их не видят). */
export const TREES_M = 30;

export interface MissionProfilePoint {
  /** от начала, м */
  dist: number;
  /** высота самолёта над домом, м */
  alt: number;
  /** рельеф над уровнем дома, м; нет тайла — null */
  ground: number | null;
  /** к какой точке летит (номер) */
  to: number;
}

export interface MissionProfile {
  points: MissionProfilePoint[];
  /** меньший запас над рельефом, м, и где */
  minClear: { dist: number; clear: number; to: number } | null;
  /** номера точек, на пути к которым запас < 0 (под землёй) и < TREES_M */
  below: number[];
  low: number[];
}

/**
 * Профиль: от дома (высота 0 — взлёт) по прямым между точками, высота меняется
 * равномерно по участку (как глиссада прошивки), рельеф — от рельефа дома.
 * Первые и последние 150 м у посадки в запас не идут (там и должно быть низко).
 */
export function missionProfile(
  points: MissionPoint[],
  home: [number, number] | null,
  ground: (lat: number, lon: number) => number | null,
  step = 25,
): MissionProfile {
  const out: MissionProfilePoint[] = [];
  const below = new Set<number>();
  const low = new Set<number>();
  let minClear: MissionProfile["minClear"] = null;
  if (!points.length) return { points: out, minClear, below: [], low: [] };
  const start: [number, number] = home ?? [points[0].lat, points[0].lon];
  const g0 = ground(start[0], start[1]);
  let prev = { lat: start[0], lon: start[1], alt: home ? 0 : points[0].alt };
  let dist = 0;
  const total = points.reduce(
    (acc, p, i) => {
      const a = i ? points[i - 1] : { lat: start[0], lon: start[1] };
      return acc + distanceM(a.lat, a.lon, p.lat, p.lon);
    },
    0,
  );
  const landing = points[points.length - 1].action === "LAND";
  points.forEach((p, i) => {
    const d = distanceM(prev.lat, prev.lon, p.lat, p.lon);
    const n = Math.max(1, Math.ceil(d / step));
    for (let s = i === 0 ? 0 : 1; s <= n; s++) {
      const k = s / n;
      const lat = prev.lat + (p.lat - prev.lat) * k;
      const lon = prev.lon + (p.lon - prev.lon) * k;
      const alt = prev.alt + (p.alt - prev.alt) * k;
      const at = dist + d * k;
      const g = ground(lat, lon);
      const rel = g === null || g0 === null ? null : g - g0;
      out.push({ dist: at, alt, ground: rel, to: i });
      if (rel === null) continue;
      const nearEnds = at < 150 || (landing && total - at < 150);
      if (nearEnds) continue;
      const clear = alt - rel;
      if (!minClear || clear < minClear.clear) minClear = { dist: at, clear, to: i };
      if (clear < 0) below.add(i);
      else if (clear < TREES_M) low.add(i);
    }
    dist += d;
    prev = { lat: p.lat, lon: p.lon, alt: p.alt };
  });
  return { points: out, minClear, below: [...below], low: [...low].filter((i) => !below.has(i)) };
}
