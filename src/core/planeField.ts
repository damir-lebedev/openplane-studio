// Наладка самолёта: проверки P70, которые раньше делались консолью (S57) —
// GPS (фикс, спутники, разброс точки на плане), MAVLink на TELEM (плата шлёт
// HEARTBEAT, станция отвечает), чёрный ящик (проба «записать 10 с и
// прочитать») и режимы на столе (тумблер → режим → рули отвечают наклону).
// Всё — по живому кадру прошивки (AppLink.h: pos, mav, bb, mode, out, att).

import { LiveFrame } from "../api";
import { N_ } from "../i18n";
import { Flight } from "./blackbox";
import { Binding } from "./manifest";

// ---------------- GPS ----------------

export interface GpsPoint {
  lat: number;
  lon: number;
  /** оценка точности приёмника по горизонтали, м */
  acc: number;
}

const EARTH_R = 6371008.8;

/** Метры к востоку и к северу от center (для разброса в десятки метров — плоско). */
export function toLocal(center: { lat: number; lon: number }, p: { lat: number; lon: number }): [number, number] {
  const k = (Math.PI / 180) * EARTH_R;
  return [(p.lon - center.lon) * k * Math.cos((center.lat * Math.PI) / 180), (p.lat - center.lat) * k];
}

export interface GpsSpread {
  center: { lat: number; lon: number };
  /** точки в метрах от центра: восток, север */
  pts: [number, number][];
  /** радиус, в который легла половина точек, м */
  r50: number;
  /** самая дальняя точка, м */
  rMax: number;
}

/** Разброс точки, пока самолёт стоит: чем меньше, тем лучше приём. */
export function gpsSpread(points: GpsPoint[]): GpsSpread | null {
  if (points.length === 0) return null;
  const center = {
    lat: points.reduce((s, p) => s + p.lat, 0) / points.length,
    lon: points.reduce((s, p) => s + p.lon, 0) / points.length,
  };
  const pts = points.map((p) => toLocal(center, p));
  const r = pts.map(([x, y]) => Math.hypot(x, y)).sort((a, b) => a - b);
  return { center, pts, r50: r[Math.floor((r.length - 1) / 2)], rMax: r[r.length - 1] };
}

/** Точка из живого кадра (есть только при фиксе 2D/3D). */
export function livePoint(live: LiveFrame | null): GpsPoint | null {
  if (!live?.pos) return null;
  const [lat, lon, acc] = live.pos;
  return { lat, lon, acc };
}

export type GpsStage = "off" | "none" | "noresp" | "search" | "2d" | "3d";

export function gpsStage(live: LiveFrame | null): GpsStage {
  if (!live) return "off";
  if (live.gps === "none") return "none";
  if (live.gps === "noresp") return "noresp";
  const fix = live.fix ?? 0;
  return fix >= 3 ? "3d" : fix === 2 ? "2d" : "search";
}

/** Сколько спутников и какая точность нужны для RTH и LOITER. */
export const GPS_MIN_SATS = 6;
export const GPS_MAX_ACC_M = 5;

/** Готов ли GPS к полёту с возвратом домой: 3D, спутников хватает, точность приличная. */
export function gpsReady(live: LiveFrame | null): boolean {
  const p = livePoint(live);
  return gpsStage(live) === "3d" && (live?.sats ?? 0) >= GPS_MIN_SATS && !!p && p.acc > 0 && p.acc <= GPS_MAX_ACC_M;
}

export function formatCoord(lat: number, lon: number): string {
  return `${lat.toFixed(7)}, ${lon.toFixed(7)}`;
}

// ---------------- MAVLink ----------------

/** Счётчики MAVLink из кадра: HEARTBEAT ушло, кадров принято, станция на связи. */
export interface MavSample {
  t: number;
  hb: number;
  rx: number;
  gcs: boolean;
}

export function mavSample(live: LiveFrame | null): MavSample | null {
  if (!live?.mav) return null;
  return { t: live.t, hb: live.mav[0], rx: live.mav[1], gcs: live.mav[2] === 1 };
}

/**
 * "old" — прошивка без счётчиков; "wait" — мало данных; "silent" — HEARTBEAT
 * не уходят (порт TELEM не работает); "sending" — плата шлёт, станции нет;
 * "gcs" — станция (QGC, Mission Planner) прислала свой HEARTBEAT.
 */
export type MavState = "old" | "wait" | "silent" | "sending" | "gcs";

/** samples — последние кадры по времени; смотрим окно ~3 с (HEARTBEAT раз в секунду). */
export function mavState(samples: MavSample[]): MavState {
  if (samples.length === 0) return "old";
  const last = samples[samples.length - 1];
  if (last.gcs) return "gcs";
  const first = samples.find((s) => last.t - s.t <= 3000) ?? samples[0];
  if (last.t - first.t < 2500) return last.hb > first.hb ? "sending" : "wait";
  return last.hb > first.hb ? "sending" : "silent";
}

// ---------------- чёрный ящик ----------------

export const PROBE_SECONDS = 10;

export interface ProbeReport {
  ok: boolean;
  seconds: number;
  /** потоки записи: имя, записей, Гц */
  streams: { name: string; count: number; hz: number }[];
  problems: string[];
}

/** Разбор пробной записи "bb rec": длина, потоки, битые сектора. Тексты — ключи перевода. */
export function probeReport(flight: Flight, seconds = PROBE_SECONDS): ProbeReport {
  const length = Math.max(0, flight.stop - flight.start);
  const streams = Object.values(flight.series)
    .filter((s) => s.count > 0)
    .map((s) => ({ name: s.name, count: s.count, hz: length > 0 ? Math.round(s.count / length) : 0 }))
    .sort((a, b) => b.hz - a.hz);
  const problems: string[] = [];
  if (streams.length === 0) problems.push(N_("в записи нет данных"));
  else if (length < seconds - 1.5) problems.push(N_("запись короче заказанной"));
  if (flight.badSectors > 0) problems.push(N_("есть битые сектора — карта сбоит"));
  if (flight.tornRecords > 0) problems.push(N_("есть оборванные записи"));
  return { ok: problems.length === 0, seconds: length, streams, problems };
}

// ---------------- режимы на столе ----------------

/** Режимы, которые тумблеры проекта умеют включить, по порядку, без "MODE_". */
export function boundModes(bindings: Binding[]): string[] {
  const out: string[] = [];
  const add = (m: string) => {
    const name = m.replace(/^MODE_/, "");
    if (!out.includes(name)) out.push(name);
  };
  for (const b of bindings) {
    if (b.kind === "modes") b.modes.forEach(add);
    else if (b.kind === "mode") add(b.mode);
  }
  return out;
}

/** В MANUAL плата не стабилизирует: рули — только от стиков. */
export function modeStabilizes(mode: string): boolean {
  return mode !== "MANUAL";
}

export interface ModeTrack {
  seen: boolean;
  /** наклоняли самолёт при стиках в центре, и рули ответили */
  answered: boolean;
  /** размах крена/тангажа и рулей (элероны, РВ, РН) с начала, ° и мкс */
  att: [number, number, number, number];
  out: [number, number];
}

/** Самолёт наклонили хотя бы на столько… */
export const TILT_DEG = 10;
/** …и хотя бы один руль ушёл на столько от своего края — «ответил». */
export const ANSWER_US = 60;
const STICK_CENTER_US = 40;

/** Стики крена, тангажа и рыскания в центре (каналы AETR) — руль двигает плата, а не пилот. */
export function sticksCentered(live: LiveFrame): boolean {
  return [0, 1, 3].every((i) => Math.abs((live.ch[i] ?? 1500) - 1500) <= STICK_CENTER_US);
}

/** Один кадр в копилку режима: увидели режим, а в стабилизирующем — ответ рулей на наклон. */
export function trackMode(tracks: Record<string, ModeTrack>, live: LiveFrame): Record<string, ModeTrack> {
  const mode = live.mode;
  const prev = tracks[mode];
  const next: ModeTrack = prev ? { ...prev, att: [...prev.att], out: [...prev.out] } : { seen: true, answered: false, att: [Infinity, -Infinity, Infinity, -Infinity], out: [Infinity, -Infinity] };
  if (!next.answered && modeStabilizes(mode) && live.att && sticksCentered(live)) {
    const [roll, pitch] = live.att;
    next.att = [Math.min(next.att[0], roll), Math.max(next.att[1], roll), Math.min(next.att[2], pitch), Math.max(next.att[3], pitch)];
    // элерон Л, РВ, РН — сумма отклонений от центра: любой руль, ответивший наклону
    const deflection = [0, 2, 3].reduce((s, i) => s + Math.abs((live.out[i] ?? 1500) - 1500), 0);
    next.out = [Math.min(next.out[0], deflection), Math.max(next.out[1], deflection)];
    const tilted = next.att[1] - next.att[0] >= TILT_DEG || next.att[3] - next.att[2] >= TILT_DEG;
    next.answered = tilted && next.out[1] - next.out[0] >= ANSWER_US;
  }
  return { ...tracks, [mode]: next };
}
