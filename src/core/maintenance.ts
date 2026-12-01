// ТО по налёту (P15): для каждого борта из журнала пилота — винты, моторы,
// регуляторы, рама. Срок — по часам налёта с последнего обслуживания
// (интервал можно поменять), раньше срока — по журналу: авария после ТО
// (винты, рама), рост вибраций от первых полётов после ТО (винты, моторы),
// перегрев регуляторов. «Сделано» — запись с датой; от неё считается заново.
//
// Вибрации и нагрев — из события ящика «ТО: …» (прошивка коптера при
// DISARM, copter/FlightWear.h), у старых журналов вибрации — по QGYRO
// (core/logbook.ts:flightWear). Абсолют вибраций у разных рам разный —
// сравниваем борт с самим собой.

import { LogEntry } from "./logbook";

export type PartKind = "props" | "motors" | "escs" | "frame";

export const PARTS: PartKind[] = ["props", "motors", "escs", "frame"];

/** Интервал по умолчанию, часы налёта. */
export const DEFAULT_HOURS: Record<PartKind, number> = { props: 3, motors: 10, escs: 20, frame: 10 };

/** Рост вибраций от первых полётов после ТО: винты — раньше, моторы (подшипники) — позже. */
export const VIB_WATCH = 0.3;
export const VIB_DUE = 0.6;
/** Регуляторы: нагрев за полёт, °C. */
export const ESC_WATCH_C = 80;
export const ESC_DUE_C = 100;
/** Доля интервала, после которой — «скоро». */
export const SOON = 0.8;

export interface ServiceRecord {
  craft: string;
  part: PartKind;
  /** когда обслужили, мс */
  date: number;
  note?: string;
}

export interface MaintBook {
  /** свой интервал (часы) для борта и узла; нет — DEFAULT_HOURS */
  hours: Record<string, Partial<Record<PartKind, number>>>;
  done: ServiceRecord[];
}

export const emptyMaint = (): MaintBook => ({ hours: {}, done: [] });

export type PartStatus = "ok" | "soon" | "due";

export interface PartState {
  part: PartKind;
  intervalH: number;
  /** последнее обслуживание, мс; 0 — не было (считается от первого полёта) */
  since: number;
  /** налёт с обслуживания, с */
  flownS: number;
  flights: number;
  /** доля интервала (1 = срок) */
  used: number;
  status: PartStatus;
  /** почему (ключи для перевода в UI): hours, crash, vib, heat */
  reasons: string[];
  /** вибрации: база (первые полёты после ТО) и сейчас, °/с; рост — доля */
  vibBase: number | null;
  vibNow: number | null;
  vibGrowth: number | null;
  /** наибольший нагрев регуляторов с ТО, °C */
  escPeakC: number | null;
  crashes: number;
}

export interface CraftMaint {
  craft: string;
  flownS: number;
  flights: number;
  parts: PartState[];
  /** вибрации по полётам, старые → новые (график) */
  vib: { date: number; dps: number }[];
  worst: PartStatus;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const RANK: Record<PartStatus, number> = { ok: 0, soon: 1, due: 2 };

export function intervalOf(book: MaintBook, craft: string, part: PartKind): number {
  const h = book.hours[craft]?.[part];
  return h && h > 0 ? h : DEFAULT_HOURS[part];
}

export function setPartHours(book: MaintBook, craft: string, part: PartKind, hours: number | null): MaintBook {
  const mine = { ...book.hours[craft] };
  if (hours && hours > 0 && hours !== DEFAULT_HOURS[part]) mine[part] = hours;
  else delete mine[part];
  const all = { ...book.hours, [craft]: mine };
  if (!Object.keys(mine).length) delete all[craft];
  return { ...book, hours: all };
}

/** Отметить обслуживание (несколько узлов сразу — «перебрал всё»). */
export function markDone(book: MaintBook, craft: string, parts: PartKind[], date = Date.now(), note?: string): MaintBook {
  const add = parts.map((part) => ({ craft, part, date, ...(note ? { note } : {}) }));
  return { ...book, done: [...book.done, ...add] };
}

/** Убрать запись (отметили по ошибке). */
export function undoDone(book: MaintBook, rec: ServiceRecord): MaintBook {
  return { ...book, done: book.done.filter((r) => !(r.craft === rec.craft && r.part === rec.part && r.date === rec.date)) };
}

export function lastDone(book: MaintBook, craft: string, part: PartKind): ServiceRecord | null {
  let best: ServiceRecord | null = null;
  for (const r of book.done) if (r.craft === craft && r.part === part && (!best || r.date > best.date)) best = r;
  return best;
}

export function partState(book: MaintBook, craft: string, part: PartKind, flights: LogEntry[]): PartState {
  const rec = lastDone(book, craft, part);
  const since = rec?.date ?? 0;
  const after = flights.filter((e) => e.date > since).sort((a, b) => a.date - b.date);
  const intervalH = intervalOf(book, craft, part);
  let flownS = 0;
  let crashes = 0;
  let escPeakC: number | null = null;
  const vibs: number[] = [];
  for (const e of after) {
    flownS += e.armedS;
    crashes += e.crash;
    if (e.escTempC !== undefined && e.escTempC !== null) escPeakC = Math.max(escPeakC ?? -Infinity, e.escTempC);
    if (e.vibDps && e.vibDps > 0) vibs.push(e.vibDps);
  }
  const vibBase = vibs.length >= 4 ? median(vibs.slice(0, 3)) : null;
  const vibNow = vibs.length ? median(vibs.slice(-3)) : null;
  const vibGrowth = vibBase && vibNow !== null && vibs.length >= 6 ? vibNow / vibBase - 1 : null;
  const used = flownS / 3600 / intervalH;

  const reasons: string[] = [];
  let status: PartStatus = "ok";
  const worse = (s: PartStatus, why: string) => {
    if (!reasons.includes(why)) reasons.push(why);
    if (RANK[s] > RANK[status]) status = s;
  };
  if (used >= 1) worse("due", "hours");
  else if (used >= SOON) worse("soon", "hours");
  if (crashes > 0 && (part === "props" || part === "frame")) worse("due", "crash");
  if (crashes > 0 && part === "motors") worse("soon", "crash");
  if (vibGrowth !== null && (part === "props" || part === "motors")) {
    // винты бьют первыми: им «срок» уже на VIB_WATCH, моторам — на VIB_DUE
    if (part === "props" ? vibGrowth >= VIB_WATCH : vibGrowth >= VIB_DUE) worse("due", "vib");
    else if (part === "motors" && vibGrowth >= VIB_WATCH) worse("soon", "vib");
  }
  if (part === "escs" && escPeakC !== null) {
    if (escPeakC >= ESC_DUE_C) worse("due", "heat");
    else if (escPeakC >= ESC_WATCH_C) worse("soon", "heat");
  }
  return { part, intervalH, since, flownS, flights: after.length, used, status, reasons, vibBase, vibNow, vibGrowth, escPeakC, crashes };
}

/** Все борта журнала: хуже — выше, затем больше налёт. */
export function maintenance(book: MaintBook, entries: LogEntry[]): CraftMaint[] {
  const byCraft = new Map<string, LogEntry[]>();
  for (const e of entries) {
    const l = byCraft.get(e.craft) ?? [];
    l.push(e);
    byCraft.set(e.craft, l);
  }
  const out: CraftMaint[] = [];
  for (const [craft, list] of byCraft) {
    const parts = PARTS.map((p) => partState(book, craft, p, list));
    const worst = parts.reduce<PartStatus>((w, p) => (RANK[p.status] > RANK[w] ? p.status : w), "ok");
    const vib = list
      .filter((e) => e.vibDps && e.vibDps > 0)
      .sort((a, b) => a.date - b.date)
      .map((e) => ({ date: e.date, dps: e.vibDps! }));
    out.push({ craft, flownS: list.reduce((s, e) => s + e.armedS, 0), flights: list.length, parts, vib, worst });
  }
  return out.sort((a, b) => RANK[b.worst] - RANK[a.worst] || b.flownS - a.flownS);
}

/** Сколько узлов пора обслужить (значок на кнопке «ТО»). */
export function dueCount(list: CraftMaint[]): number {
  return list.reduce((n, c) => n + c.parts.filter((p) => p.status === "due").length, 0);
}
