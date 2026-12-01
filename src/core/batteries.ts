// Батареи пилота (P14): номер на наклейке, банки, ёмкость, химия; полёты из
// журнала пилота (core/logbook.ts) привязываются к батарее — отсюда циклы,
// расход, просадка, внутреннее сопротивление по полётам (прошивка коптера
// пишет его в ящик при DISARM, copter/BatteryHealth.h), износ и «пора
// списать», прогноз времени полёта по своей истории.
//
// Сопротивление прошивки «секундное» (окно 3 с), абсолют у разных
// зарядников и плат разный — износ считаем по росту от первых полётов
// батареи, а не по таблице «хорошо/плохо».

import { LogEntry } from "./logbook";

export type Chemistry = "lipo" | "lihv" | "liion";

export interface Battery {
  id: string;
  /** номер на наклейке */
  label: number;
  name: string;
  cells: number;
  capacityMah: number;
  chem: Chemistry;
  /** когда добавлена, мс */
  added: number;
  retired?: boolean;
}

export interface BatteryBook {
  packs: Battery[];
  /** ключ полёта (LogEntry.key) → id батареи */
  assign: Record<string, string>;
}

export const emptyBook = (): BatteryBook => ({ packs: [], assign: {} });

/** Пределы химии: банка под нагрузкой ниже `floor` — переразряд; циклы — «присмотреться» и «списать». */
export const CHEM: Record<Chemistry, { floor: number; full: number; watchCycles: number; retireCycles: number; usable: number }> = {
  lipo: { floor: 3.3, full: 4.15, watchCycles: 200, retireCycles: 300, usable: 0.8 },
  lihv: { floor: 3.4, full: 4.3, watchCycles: 150, retireCycles: 250, usable: 0.8 },
  liion: { floor: 2.9, full: 4.1, watchCycles: 400, retireCycles: 600, usable: 0.85 },
};

/** Рост сопротивления от первых полётов: больше — присмотреться / списать. */
export const IR_WATCH = 0.25;
export const IR_RETIRE = 0.5;

export function nextLabel(book: BatteryBook): number {
  return book.packs.reduce((m, p) => Math.max(m, p.label), 0) + 1;
}

export function addPack(book: BatteryBook, p: Omit<Battery, "id" | "added" | "label"> & { label?: number }, now = Date.now()): BatteryBook {
  const label = p.label ?? nextLabel(book);
  const pack: Battery = { ...p, label, id: `b${now.toString(36)}${label}`, added: now };
  return { ...book, packs: [...book.packs, pack] };
}

export function updatePack(book: BatteryBook, id: string, patch: Partial<Omit<Battery, "id">>): BatteryBook {
  return { ...book, packs: book.packs.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
}

/** Удалить батарею и её привязки (полёты остаются в журнале). */
export function removePack(book: BatteryBook, id: string): BatteryBook {
  const assign: Record<string, string> = {};
  for (const [k, v] of Object.entries(book.assign)) if (v !== id) assign[k] = v;
  return { packs: book.packs.filter((p) => p.id !== id), assign };
}

/** Привязать полёт к батарее (null — отвязать). */
export function assignFlight(book: BatteryBook, key: string, id: string | null): BatteryBook {
  const assign = { ...book.assign };
  if (id) assign[key] = id;
  else delete assign[key];
  return { ...book, assign };
}

/**
 * Какая батарея скорее всего была в полёте, если не привязана: единственная
 * действующая с тем же числом банок. Несколько одинаковых — не угадываем.
 */
export function guessPack(book: BatteryBook, e: LogEntry): Battery | null {
  if (!e.cells) return null;
  const same = book.packs.filter((p) => !p.retired && p.cells === e.cells);
  return same.length === 1 ? same[0] : null;
}

export type PackStatus = "new" | "ok" | "watch" | "retire";

export interface PackStats {
  pack: Battery;
  flights: number;
  armedS: number;
  mahTotal: number;
  /** полных циклов по мА·ч (сумма расхода / ёмкость) */
  cycles: number;
  /** сопротивление по полётам, старые → новые */
  ir: { date: number; mohm: number }[];
  irBase: number | null;
  irNow: number | null;
  /** рост сопротивления от первых полётов, доля (0.3 = +30 %) */
  irGrowth: number | null;
  /** самая низкая банка под нагрузкой, В */
  minCell: number | null;
  /** полётов с банкой ниже предела химии */
  overDischarge: number;
  /** полётов, начатых не с полной батареи */
  notFull: number;
  /** расход, мА·ч в минуту (медиана полётов дольше минуты) */
  mahPerMin: number | null;
  /** прогноз полёта до «usable» ёмкости, мин */
  predictMin: number | null;
  last: number;
  status: PackStatus;
  /** почему такой статус (ключи для перевода в UI) */
  reasons: string[];
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Полёты одной батареи (уже без повторов — dedupe). */
export function flightsOf(book: BatteryBook, entries: LogEntry[], id: string): LogEntry[] {
  return entries.filter((e) => book.assign[e.key] === id);
}

export function packStats(pack: Battery, flights: LogEntry[]): PackStats {
  const chem = CHEM[pack.chem];
  const sorted = [...flights].sort((a, b) => a.date - b.date);
  let armedS = 0;
  let mahTotal = 0;
  let minCell: number | null = null;
  let overDischarge = 0;
  let notFull = 0;
  const rates: number[] = [];
  const ir: { date: number; mohm: number }[] = [];
  for (const e of sorted) {
    armedS += e.armedS;
    if (e.mah) mahTotal += e.mah;
    if (e.mah && e.armedS >= 60) rates.push(e.mah / (e.armedS / 60));
    if (e.minVolts !== null && e.minVolts > 1) {
      const cell = e.minVolts / pack.cells;
      minCell = minCell === null ? cell : Math.min(minCell, cell);
      if (cell < chem.floor) overDischarge++;
    }
    if (e.startVolts && e.startVolts / pack.cells < chem.full - 0.1) notFull++;
    if (e.irMohm && e.irMohm > 0) ir.push({ date: e.date, mohm: e.irMohm });
  }
  const irBase = ir.length >= 2 ? median(ir.slice(0, 3).map((x) => x.mohm)) : null;
  const irNow = ir.length ? median(ir.slice(-3).map((x) => x.mohm)) : null;
  const irGrowth = irBase && irNow !== null && ir.length >= 4 ? irNow / irBase - 1 : null;
  const cycles = pack.capacityMah > 0 ? mahTotal / pack.capacityMah : 0;
  const mahPerMin = median(rates);
  const predictMin = mahPerMin ? (pack.capacityMah * chem.usable) / mahPerMin : null;

  const reasons: string[] = [];
  let status: PackStatus = flights.length ? "ok" : "new";
  const worse = (s: PackStatus, why: string) => {
    reasons.push(why);
    const rank = { new: 0, ok: 1, watch: 2, retire: 3 };
    if (rank[s] > rank[status]) status = s;
  };
  if (irGrowth !== null && irGrowth >= IR_RETIRE) worse("retire", "ir");
  else if (irGrowth !== null && irGrowth >= IR_WATCH) worse("watch", "ir");
  const count = Math.max(flights.length, cycles);
  if (count >= chem.retireCycles) worse("retire", "cycles");
  else if (count >= chem.watchCycles) worse("watch", "cycles");
  if (overDischarge >= 3) worse("watch", "overdischarge");

  return {
    pack,
    flights: flights.length,
    armedS,
    mahTotal,
    cycles,
    ir,
    irBase,
    irNow,
    irGrowth,
    minCell,
    overDischarge,
    notFull,
    mahPerMin,
    predictMin,
    last: sorted.length ? sorted[sorted.length - 1].date : 0,
    status,
    reasons,
  };
}

/** Все батареи: действующие (хуже — выше), затем списанные. */
export function bookStats(book: BatteryBook, entries: LogEntry[]): PackStats[] {
  const rank = { retire: 0, watch: 1, ok: 2, new: 3 };
  return book.packs
    .map((p) => packStats(p, flightsOf(book, entries, p.id)))
    .sort((a, b) => Number(!!a.pack.retired) - Number(!!b.pack.retired) || rank[a.status] - rank[b.status] || a.pack.label - b.pack.label);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Лист наклеек для печати: крупный номер, имя, «4S 1500 мА·ч», химия —
 * вырезать и наклеить на батарею. Страница сама зовёт печать (как журнал).
 */
export function labelsHtml(packs: Battery[], title: string, chemName: (c: Chemistry) => string, mah: string): string {
  const cards = packs
    .map(
      (p) =>
        `<div class="l"><b>${p.label}</b><div><i>${esc(p.name || "OpenPlane")}</i><span>${p.cells}S ${p.capacityMah} ${esc(mah)} · ${esc(chemName(p.chem))}</span></div></div>`,
    )
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { size: A4; margin: 10mm; }
body { font: 10pt "Segoe UI", system-ui, sans-serif; margin: 0; }
.g { display: grid; grid-template-columns: repeat(3, 60mm); gap: 4mm; }
.l { display: flex; align-items: center; gap: 3mm; height: 22mm; padding: 2mm 3mm; border: 0.4mm dashed #777; border-radius: 2mm; break-inside: avoid; }
.l b { font-size: 30pt; line-height: 1; min-width: 14mm; text-align: center; }
.l i { display: block; font-style: normal; font-weight: 600; font-size: 10.5pt; }
.l span { color: #333; font-size: 9pt; }
</style></head><body><div class="g">${cards}</div><script>window.onload = () => window.print();</script></body></html>`;
}
