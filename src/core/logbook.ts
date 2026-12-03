// Журнал пилота и бортов (P13): каждый сохранённый полёт чёрного ящика —
// строка журнала (дата, борт, длительность, высота, удаление, батарея,
// события), итоги налёта пилота и каждого борта, экспорт CSV.
// Дата — из события ящика «GPS время: …» (своих часов у платы нет); без GPS —
// время сохранения файла (помечается как неточное).

import { FLAG, Summary, summarize } from "./bbanalysis";
import { Flight } from "./blackbox";
import { cellsFrom, noteFromFlight } from "./tips";

export interface LogEntry {
  /** один и тот же полёт в двух папках — одна строка */
  key: string;
  path: string;
  file: string;
  /** начало записи, мс UTC */
  date: number;
  /** откуда дата: часы GPS на борту, время файла на ПК или часы ПК во время полёта (телеметрия, P13c) */
  dateSource: "gps" | "file" | "tlm";
  craft: string;
  vehicle: "copter" | "plane";
  board: string;
  number: number;
  /** время в воздухе с ARM, с */
  armedS: number;
  durationS: number;
  maxAltM: number | null;
  maxDistM: number | null;
  mah: number | null;
  minVolts: number | null;
  cells: number | null;
  maxAmps: number | null;
  /** напряжение батареи перед полётом (первый кадр), В — заряжена ли была */
  startVolts: number | null;
  /** внутреннее сопротивление батареи за полёт, мОм (событие ящика «батарея: R=…», P14) */
  irMohm: number | null;
  /** вибрации за полёт, °/с: RMS «сырой − фильтрованный гироскоп» в ARM (событие «ТО: …» или QGYRO, P15) */
  vibDps?: number | null;
  /** наибольшая температура регуляторов за полёт, °C (событие «ТО: …», P15) */
  escTempC?: number | null;
  /** наименьший запас до дома за полёт, с (< 0 — не хватало; событие «запас до дома: наименьший …», P17b) */
  rthMinS?: number | null;
  /** сколько раз за полёт было RTH NOW / NO RETURN */
  rthNow?: number;
  modes: string[];
  failsafe: number;
  rescue: number;
  crash: number;
  overload: number;
  /** полёт из телеметрии: связь с бортом пропала в ARM — конец неизвестен (P13c) */
  cut?: boolean;
}

const BATTERY_R = /^батарея: R=([\d.]+) мОм/;

/** Сопротивление батареи за полёт (последнее событие «батарея: R=…»), мОм, или null. */
export function batteryResistance(f: Flight): number | null {
  let r: number | null = null;
  for (const e of f.events) {
    const m = BATTERY_R.exec(e.text);
    if (m) r = Number(m[1]);
  }
  return r;
}

const WEAR = /^ТО: вибрации ([\d.]+) °\/с(?:, регуляторы до (-?\d+) °C)?/;

/**
 * Износ за полёт (P15): вибрации и нагрев регуляторов. Прошивка пишет
 * событие «ТО: вибрации X °/с, регуляторы до Y °C» при DISARM (по каждому
 * такту); старые журналы — RMS разницы сырого и фильтрованного гироскопа
 * по записи QGYRO в ARM (прореживание дисперсию не меняет).
 */
export function flightWear(f: Flight): { vibDps: number | null; escTempC: number | null } {
  let vibDps: number | null = null;
  let escTempC: number | null = null;
  for (const e of f.events) {
    const m = WEAR.exec(e.text);
    if (!m) continue;
    vibDps = Number(m[1]);
    escTempC = m[2] === undefined ? null : Number(m[2]);
  }
  if (vibDps === null) vibDps = gyroVibration(f);
  return { vibDps, escTempC };
}

function gyroVibration(f: Flight): number | null {
  const g = f.series.QGYRO;
  const q = f.series.QSTATE;
  if (!g || !g.count || !g.cols.gyro_roll || !g.cols.gyrof_roll) return null;
  const axes = ["roll", "pitch", "yaw"].map((a) => [g.cols[`gyro_${a}`], g.cols[`gyrof_${a}`]]);
  let sum = 0;
  let n = 0;
  let qi = 0;
  for (let i = 0; i < g.count; i++) {
    if (q && q.count) {
      while (qi + 1 < q.count && q.t[qi + 1] <= g.t[i]) qi++;
      if (!(q.cols.flags[qi] & FLAG.armed)) continue;
    }
    let s = 0;
    for (const [raw, filt] of axes) {
      const d = raw[i] - filt[i];
      s += d * d;
    }
    sum += s;
    n++;
  }
  return n >= 500 ? Math.sqrt(sum / n) : null;
}

const RTH_MIN = /^запас до дома: наименьший ([+-])(\d+):(\d\d)(?: \([^)]*\), RTH NOW: (\d+))?/;

/**
 * Запас до дома за полёт (P17b): коптер с GPS и датчиком тока пишет при
 * DISARM «запас до дома: наименьший -00:40 (…), RTH NOW: 1»; в полёте —
 * «запас до дома: RTH NOW …» / «NO RETURN …» при каждом входе.
 */
export function returnReserve(f: Flight): { rthMinS: number | null; rthNow: number } {
  let rthMinS: number | null = null;
  let summary: number | null = null;
  let rthNow = 0;
  for (const e of f.events) {
    const m = RTH_MIN.exec(e.text);
    if (m) {
      rthMinS = (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
      if (m[4] !== undefined) summary = Number(m[4]);
    } else if (/^запас до дома: (RTH NOW|NO RETURN)/.test(e.text)) rthNow++;
  }
  return { rthMinS, rthNow: summary ?? rthNow };
}

const GPS_TIME = /^GPS время: (\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) UTC$/;

/** Начало записи по событию «GPS время» (мс UTC) или null. */
export function gpsStart(f: Flight): number | null {
  for (const e of f.events) {
    const m = GPS_TIME.exec(e.text);
    if (!m) continue;
    const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
    return Date.UTC(y, mo - 1, d, h, mi, s) - (e.t - f.start) * 1000;
  }
  return null;
}

/** Наибольшее удаление от дома, м: коптер — QNAV (позиция от дома), самолёт — NAV.home_dist_m. */
export function maxDistance(f: Flight): number | null {
  const n = f.series.QNAV;
  if (n && n.count) {
    let best: number | null = null;
    for (let i = 0; i < n.count; i++) {
      if (!(n.cols.flags[i] & 1)) continue; // posValid
      const d = Math.hypot(n.cols.pos_n[i], n.cols.pos_e[i]);
      if (best === null || d > best) best = d;
    }
    return best;
  }
  const p = f.series.NAV;
  if (p && p.count && p.cols.home_dist_m) {
    let best = 0;
    for (let i = 0; i < p.count; i++) best = Math.max(best, p.cols.home_dist_m[i]);
    return best;
  }
  return null;
}

/** Сколько раз начиналось: каждое событие — вход в состояние, не выход. */
function countEvents(f: Flight) {
  let failsafe = 0;
  let rescue = 0;
  let crash = 0;
  let overload = 0;
  let inRescue = false;
  for (const e of f.events) {
    if (e.kind === "failsafe" && !/кончился/.test(e.text)) failsafe++;
    else if (e.kind === "crash") crash++;
    else if (e.text.startsWith("перегрузка:") && !e.text.includes("кончилась")) overload++;
    const r = /^GPS Rescue: (\w+)/.exec(e.text);
    if (r) {
      const on = r[1] !== "IDLE";
      if (on && !inRescue) rescue++;
      inRescue = on;
    }
  }
  return { failsafe, rescue, crash, overload };
}

function planeAltitude(f: Flight): number | null {
  const b = f.series.BARO;
  if (!b || !b.count || !b.cols.alt_m) return null;
  let best = -Infinity;
  for (let i = 0; i < b.count; i++) best = Math.max(best, b.cols.alt_m[i]);
  return best;
}

export interface FileMeta {
  path: string;
  name: string;
  /** время файла, мс */
  modified: number;
}

/** Строка журнала из разобранного полёта. craft — имя борта из Ангара, если в журнале нет craft_name. */
export function entryFromFlight(f: Flight, file: FileMeta, craft = "", s: Summary = summarize(f)): LogEntry {
  const gps = gpsStart(f);
  const named = f.settings.find(([k]) => k === "craft_name")?.[1]?.trim();
  const q = f.series.QSTATE;
  let firstV = 0;
  if (q) for (let i = 0; i < q.count && !firstV; i++) if (q.cols.vbat_v[i] > 1) firstV = q.cols.vbat_v[i];
  return {
    key: noteFromFlight(f, s).key,
    path: file.path,
    file: file.name,
    date: gps ?? file.modified,
    dateSource: gps === null ? "file" : "gps",
    craft: named || craft || f.info.build || f.info.board || "?",
    vehicle: f.vehicle,
    board: f.info.board ?? "",
    number: f.number,
    armedS: s.armedTime,
    durationS: s.duration,
    maxAltM: s.maxAltitude ?? planeAltitude(f),
    maxDistM: maxDistance(f),
    mah: s.mah,
    minVolts: s.minVolts,
    cells: firstV ? cellsFrom(firstV) : null,
    maxAmps: s.maxAmps,
    startVolts: firstV || null,
    irMohm: batteryResistance(f),
    ...flightWear(f),
    ...returnReserve(f),
    modes: s.modes,
    ...countEvents(f),
  };
}

export interface CraftTotal {
  craft: string;
  flights: number;
  armedS: number;
  last: number;
  events: number;
}

export interface Totals {
  flights: number;
  armedS: number;
  longestS: number;
  maxDistM: number | null;
  crafts: CraftTotal[];
}

/** Новые сверху, без повторов одного полёта (файл в папке проекта и в общей). */
export function dedupe(entries: LogEntry[]): LogEntry[] {
  const seen = new Set<string>();
  const out: LogEntry[] = [];
  for (const e of [...entries].sort((a, b) => b.date - a.date)) {
    if (seen.has(e.key)) continue;
    seen.add(e.key);
    out.push(e);
  }
  return out;
}

/** Налёт пилота (всё вместе) и по бортам: больше налёт — выше. */
export function totals(entries: LogEntry[]): Totals {
  const byCraft = new Map<string, CraftTotal>();
  let armedS = 0;
  let longestS = 0;
  let maxDistM: number | null = null;
  for (const e of entries) {
    armedS += e.armedS;
    longestS = Math.max(longestS, e.armedS);
    if (e.maxDistM !== null) maxDistM = Math.max(maxDistM ?? 0, e.maxDistM);
    const c = byCraft.get(e.craft) ?? {
      craft: e.craft,
      flights: 0,
      armedS: 0,
      last: 0,
      events: 0,
    };
    c.flights++;
    c.armedS += e.armedS;
    c.last = Math.max(c.last, e.date);
    c.events += e.failsafe + e.rescue + e.crash + e.overload;
    byCraft.set(e.craft, c);
  }
  return {
    flights: entries.length,
    armedS,
    longestS,
    maxDistM,
    crafts: [...byCraft.values()].sort((a, b) => b.armedS - a.armedS || b.flights - a.flights),
  };
}

/** Часы и минуты налёта: «2 ч 05 мин», «14 мин», «40 с». */
/** Запас до дома, как на OSD: «+03:20», «-00:40». */
export function fmtReserve(s: number): string {
  const a = Math.abs(Math.round(s));
  return `${s < 0 ? "-" : "+"}${String(Math.floor(a / 60) % 100).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

export function fmtFlown(s: number, units = { h: "ч", m: "мин", s: "с" }): string {
  const total = Math.round(s);
  if (total < 60) return `${total} ${units.s}`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return h ? `${h} ${units.h} ${String(m).padStart(2, "0")} ${units.m}` : `${m} ${units.m}`;
}

const csvCell = (v: string | number | null) => {
  if (v === null) return "";
  const s = typeof v === "number" ? String(Math.round(v * 100) / 100) : v;
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV для таблиц (Excel, LibreOffice): заголовок по-английски — он читается программами, не человеком. */
export function toCsv(entries: LogEntry[]): string {
  const head = [
    "date_utc",
    "date_source",
    "craft",
    "vehicle",
    "board",
    "flight",
    "armed_s",
    "duration_s",
    "max_alt_m",
    "max_dist_m",
    "mah",
    "min_volts",
    "cells",
    "max_amps",
    "start_volts",
    "ir_mohm",
    "modes",
    "failsafe",
    "rescue",
    "crash",
    "overload",
    "file",
  ];
  const rows = entries.map((e) =>
    [
      new Date(e.date).toISOString().slice(0, 19).replace("T", " "),
      e.dateSource,
      e.craft,
      e.vehicle,
      e.board,
      e.number,
      e.armedS,
      e.durationS,
      e.maxAltM,
      e.maxDistM,
      e.mah,
      e.minVolts,
      e.cells,
      e.maxAmps,
      e.startVolts ?? null,
      e.irMohm ?? null,
      e.modes.join(" "),
      e.failsafe,
      e.rescue,
      e.crash,
      e.overload,
      e.file,
    ]
      .map(csvCell)
      .join(","),
  );
  return [head.join(","), ...rows].join("\n") + "\n";
}
