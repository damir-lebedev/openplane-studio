// Полёты из телеметрии (P13c): чёрного ящика нет (нет флешки/SD, выключен,
// плата чужая), но Studio на связи с бортом — по USB, радиомодему или
// Wi-Fi — и видит живые кадры. Каждый ARM → DISARM записывается строкой
// журнала пилота: время по часам ПК, налёт, высота, удаление, батарея,
// режимы и события. Если тот же полёт потом приходит чёрным ящиком —
// строка из телеметрии прячется (ящик подробнее).

import type { CopterLive, LiveFrame } from "../api";
import { LogEntry } from "./logbook";
import { cellsFrom } from "./tips";

/** Один живой кадр, приведённый к общему виду для коптера и самолёта. */
export interface TlmSample {
  arm: boolean;
  /** failsafe или связь с пультом пропала */
  fs: boolean;
  mode: string;
  /** высота, м (барометр; ноль — где угодно, берётся разница от ARM) */
  alt: number | null;
  /** удаление от дома по GPS, м */
  dist: number | null;
  volts: number | null;
  amps: number | null;
  /** мА·ч с включения платы */
  mah: number | null;
  /** идёт GPS Rescue / возврат */
  rescue: boolean;
  /** запас до дома, с (P17), и вердикт «пора домой / не хватит» */
  rthS: number | null;
  rthNow: boolean;
}

export interface TlmFlight {
  /** начало (ARM) по часам ПК, мс — оно же ключ */
  start: number;
  end: number;
  vehicle: "copter" | "plane";
  /** id борта в Ангаре и его имя на момент полёта */
  craftId: string;
  craft: string;
  armedS: number;
  maxAltM: number | null;
  maxDistM: number | null;
  mah: number | null;
  minVolts: number | null;
  startVolts: number | null;
  maxAmps: number | null;
  modes: string[];
  failsafe: number;
  rescue: number;
  rthMinS: number | null;
  rthNow: number;
  /** связь с бортом пропала в ARM — конец полёта неизвестен, налёт — до последнего кадра */
  cut: boolean;
}

/** Короче — это проверка моторов на столе, а не полёт. */
export const MIN_FLIGHT_S = 5;
/** Кадров нет дольше — связь потеряна: полёт закрывается последним кадром. */
export const GAP_MS = 5000;
/** Сколько полётов хранить в настройках Studio. */
export const KEEP = 1000;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function sampleFromCopter(d: CopterLive): TlmSample {
  const g = d.gps;
  let dist: number | null = null;
  if (g?.fix) dist = num(g.home) ?? (num(g.n) !== null && num(g.e) !== null ? Math.hypot(g.n!, g.e!) : null);
  const rth = d.rth;
  return {
    arm: !!d.arm,
    fs: d.state === "FAILSAFE" || d.rx !== "ok",
    mode: d.mode ?? "",
    alt: num(d.alt),
    dist,
    volts: num(d.v),
    amps: num(d.amps),
    mah: num(d.mah),
    rescue: !!d.rescue,
    rthS: rth ? num(rth[1]) : null,
    rthNow: !!rth && (rth[0] === "TURN" || rth[0] === "NORET"),
  };
}

export function sampleFromPlane(d: LiveFrame): TlmSample {
  return {
    arm: !!d.arm,
    fs: d.rx !== "ok",
    mode: d.mode ?? "",
    alt: d.baro === "ok" ? num(d.alt) : null,
    dist: null,
    volts: num(d.vb),
    amps: d.isens ? num(d.ia) : null,
    mah: d.isens ? num(d.mah) : null,
    rescue: /RTH|RETURN/i.test(d.mode ?? ""),
    rthS: null,
    rthNow: false,
  };
}

interface Open {
  f: TlmFlight;
  last: number;
  alt0: number | null;
  mah0: number | null;
  mahLast: number | null;
  fs: boolean;
  rescue: boolean;
  rthNow: boolean;
}

/**
 * Следит за кадрами одного борта. feed() возвращает законченный полёт
 * (DISARM или пропуск кадров > GAP_MS), cut() — закрыть по разрыву связи.
 */
export class TlmRecorder {
  private open: Open | null = null;
  /** напряжение до ARM — заряжена ли была батарея */
  private idleVolts: number | null = null;

  constructor(private readonly meta: () => { vehicle: "copter" | "plane"; craftId: string; craft: string }) {}

  get recording(): boolean {
    return this.open !== null;
  }

  feed(s: TlmSample, now: number): TlmFlight | null {
    let done: TlmFlight | null = null;
    if (this.open && now - this.open.last > GAP_MS) done = this.close(true);
    if (!s.arm) {
      if (this.open) done = this.close(false, now) ?? done;
      if (s.volts !== null && s.volts > 1) this.idleVolts = s.volts;
      return done;
    }
    if (!this.open) {
      const m = this.meta();
      this.open = {
        f: {
          start: now,
          end: now,
          vehicle: m.vehicle,
          craftId: m.craftId,
          craft: m.craft,
          armedS: 0,
          maxAltM: null,
          maxDistM: null,
          mah: null,
          minVolts: null,
          startVolts: this.idleVolts ?? (s.volts !== null && s.volts > 1 ? s.volts : null),
          maxAmps: null,
          modes: [],
          failsafe: 0,
          rescue: 0,
          rthMinS: null,
          rthNow: 0,
          cut: false,
        },
        last: now,
        alt0: s.alt,
        mah0: s.mah,
        mahLast: s.mah,
        fs: false,
        rescue: false,
        rthNow: false,
      };
    }
    const o = this.open;
    const f = o.f;
    o.last = now;
    f.end = now;
    if (s.alt !== null) {
      if (o.alt0 === null) o.alt0 = s.alt;
      f.maxAltM = Math.max(f.maxAltM ?? 0, s.alt - o.alt0);
    }
    if (s.dist !== null) f.maxDistM = Math.max(f.maxDistM ?? 0, s.dist);
    if (s.volts !== null && s.volts > 1) f.minVolts = Math.min(f.minVolts ?? Infinity, s.volts);
    if (s.amps !== null) f.maxAmps = Math.max(f.maxAmps ?? 0, s.amps);
    if (s.mah !== null) {
      if (o.mah0 === null) o.mah0 = s.mah;
      o.mahLast = s.mah;
    }
    if (s.mode && !f.modes.includes(s.mode)) f.modes.push(s.mode);
    if (s.fs && !o.fs) f.failsafe++;
    if (s.rescue && !o.rescue) f.rescue++;
    if (s.rthNow && !o.rthNow) f.rthNow++;
    if (s.rthS !== null) f.rthMinS = Math.min(f.rthMinS ?? Infinity, s.rthS);
    o.fs = s.fs;
    o.rescue = s.rescue;
    o.rthNow = s.rthNow;
    return done;
  }

  /** Связь пропала: открытый полёт закрывается последним кадром. */
  cut(): TlmFlight | null {
    return this.open ? this.close(true) : null;
  }

  private close(cut: boolean, now?: number): TlmFlight | null {
    const o = this.open!;
    this.open = null;
    const f = o.f;
    if (now !== undefined) f.end = now;
    f.cut = cut;
    f.armedS = (f.end - f.start) / 1000;
    if (o.mah0 !== null && o.mahLast !== null && o.mahLast > o.mah0) f.mah = o.mahLast - o.mah0;
    return f.armedS >= MIN_FLIGHT_S ? f : null;
  }
}

/** Добавить полёт к сохранённым: новые в конце, не больше KEEP, без повторов по началу. */
export function appendFlight(list: TlmFlight[] | undefined, f: TlmFlight): TlmFlight[] {
  const out = (list ?? []).filter((x) => x.start !== f.start);
  out.push(f);
  return out.length > KEEP ? out.slice(out.length - KEEP) : out;
}

export const tlmKey = (f: { start: number }) => `tlm:${f.start}`;

/** Строка журнала пилота. names — нынешние имена бортов Ангара (борт могли переименовать). */
export function entryFromTlm(f: TlmFlight, names?: Map<string, string>): LogEntry {
  return {
    key: tlmKey(f),
    path: "",
    file: "",
    date: f.start,
    dateSource: "tlm",
    craft: names?.get(f.craftId) || f.craft || "?",
    vehicle: f.vehicle,
    board: "",
    number: 0,
    armedS: f.armedS,
    durationS: f.armedS,
    maxAltM: f.maxAltM,
    maxDistM: f.maxDistM,
    mah: f.mah,
    minVolts: f.minVolts,
    cells: f.startVolts ? cellsFrom(f.startVolts) : f.minVolts ? cellsFrom(f.minVolts) : null,
    maxAmps: f.maxAmps,
    startVolts: f.startVolts,
    irMohm: null,
    rthMinS: f.rthMinS,
    rthNow: f.rthNow,
    modes: f.modes,
    failsafe: f.failsafe,
    rescue: f.rescue,
    crash: 0,
    overload: 0,
    cut: f.cut,
  };
}

/**
 * Тот же полёт пришёл чёрным ящиком? Ящик с GPS-временем — по пересечению
 * времени (± 30 с); ящик со временем файла (сохранён позже, на ПК) — тот же
 * борт, налёт совпадает (± 5 %, не меньше 2 с), файл сохранён после
 * полёта и не позже чем через 3 дня.
 */
export function sameFlight(bb: LogEntry, t: LogEntry): boolean {
  if (bb.craft !== t.craft) return false;
  const slack = 30_000;
  if (bb.dateSource === "gps") {
    return bb.date <= t.date + t.durationS * 1000 + slack && t.date <= bb.date + bb.durationS * 1000 + slack;
  }
  if (bb.dateSource !== "file") return false;
  const tol = Math.max(2, t.armedS * 0.05);
  return Math.abs(bb.armedS - t.armedS) <= tol && bb.date >= t.date && bb.date - t.date < 3 * 86_400_000;
}

/** Ящик + телеметрия: строки телеметрии, для которых есть ящик, прячутся. */
export function mergeTlm(bb: LogEntry[], tlm: LogEntry[]): LogEntry[] {
  return [...bb, ...tlm.filter((t) => !bb.some((b) => sameFlight(b, t)))];
}
