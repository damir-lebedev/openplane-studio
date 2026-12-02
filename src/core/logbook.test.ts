// типов Node в проекте нет — как в blackbox.test.ts
// @ts-ignore
import { readFileSync } from "node:fs";
// @ts-ignore
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { summarize } from "./bbanalysis";
import { decodeFlight, Flight, FlightEvent } from "./blackbox";
import {
  batteryResistance,
  dedupe,
  entryFromFlight,
  flightWear,
  fmtFlown,
  fmtReserve,
  gpsStart,
  LogEntry,
  maxDistance,
  returnReserve,
  toCsv,
  totals,
} from "./logbook";

const bytes = new Uint8Array(readFileSync(fileURLToPath(new URL("./__fixtures__/copter_flight_head.bbl", import.meta.url))));
const file = {
  path: "C:/x/flight-1.bbl",
  name: "flight-1.bbl",
  modified: Date.UTC(2026, 10, 30, 18, 0, 0),
};

const withEvents = (f: Flight, events: FlightEvent[]): Flight => ({
  ...f,
  events: [...f.events, ...events],
});

let n = 0;
const entry = (patch: Partial<LogEntry> = {}): LogEntry => ({
  key: `k${++n}`,
  path: "",
  file: "",
  date: 0,
  dateSource: "gps",
  craft: '7"',
  vehicle: "copter",
  board: "",
  number: n,
  armedS: 300,
  durationS: 320,
  maxAltM: 40,
  maxDistM: 500,
  mah: 1200,
  minVolts: 21,
  cells: 6,
  maxAmps: 60,
  startVolts: 25.1,
  irMohm: null,
  modes: ["ANGLE"],
  failsafe: 0,
  rescue: 0,
  crash: 0,
  overload: 0,
  ...patch,
});

describe("журнал пилота (P13)", () => {
  it("строка из настоящего журнала: налёт, высота, батарея; без GPS — дата файла", () => {
    const f = decodeFlight(bytes);
    const s = summarize(f);
    const e = entryFromFlight(f, file, "Мой квадрик");
    expect(e.dateSource).toBe("file");
    expect(e.date).toBe(file.modified);
    expect(e.armedS).toBeCloseTo(s.armedTime);
    expect(e.maxAltM).toBe(s.maxAltitude);
    expect(e.vehicle).toBe("copter");
    expect(e.craft).toBe(f.settings.find(([k]) => k === "craft_name")?.[1] || "Мой квадрик");
    expect(e.failsafe + e.crash).toBeGreaterThanOrEqual(0);
  });

  it("дата — из события «GPS время» за вычетом времени от начала записи", () => {
    const f0 = decodeFlight(bytes);
    const f = withEvents(f0, [
      {
        t: f0.start + 12,
        text: "GPS время: 2026-12-01 14:30:05 UTC",
        kind: "gps",
      },
    ]);
    expect(gpsStart(f)).toBe(Date.UTC(2026, 11, 1, 14, 29, 53));
    const e = entryFromFlight(f, file);
    expect(e.dateSource).toBe("gps");
    expect(new Date(e.date).toISOString()).toBe("2026-12-01T14:29:53.000Z");
  });

  it("износ за полёт (P15): событие «ТО: …» точнее записи; без события — вибрации по QGYRO в ARM", () => {
    const f0 = decodeFlight(bytes);
    const raw = flightWear({ ...f0, events: [] });
    expect(raw.escTempC).toBeNull();
    if (raw.vibDps !== null) expect(raw.vibDps).toBeGreaterThan(0);
    const f = withEvents({ ...f0, events: [] }, [{ t: f0.start + 60, text: "ТО: вибрации 12.4 °/с, регуляторы до 71 °C", kind: "other" }]);
    expect(flightWear(f)).toEqual({ vibDps: 12.4, escTempC: 71 });
    const e = entryFromFlight(f, file);
    expect(e.vibDps).toBe(12.4);
    expect(e.escTempC).toBe(71);
    const noTemp = withEvents({ ...f0, events: [] }, [{ t: f0.start + 60, text: "ТО: вибрации 8.0 °/с", kind: "other" }]);
    expect(flightWear(noTemp)).toEqual({ vibDps: 8, escTempC: null });
  });

  it("запас до дома (P17b): наименьший — из итога при DISARM, RTH NOW — по итогу или по событиям", () => {
    const f0 = decodeFlight(bytes);
    expect(returnReserve({ ...f0, events: [] })).toEqual({ rthMinS: null, rthNow: 0 });
    const ev = (dt: number, text: string): FlightEvent => ({ t: f0.start + dt, text, kind: "other" });
    const f = withEvents({ ...f0, events: [] }, [
      ev(40, "запас до дома: RTH NOW -00:12 — не хватает 60 мА·ч, на возврат 700 мА·ч за 130 с (ёмкость)"),
      ev(45, "запас до дома: снова есть +00:15"),
      ev(90, "запас до дома: наименьший -01:05 (-310 мА·ч), RTH NOW: 2"),
    ]);
    expect(returnReserve(f)).toEqual({ rthMinS: -65, rthNow: 2 });
    const e = entryFromFlight(f, file);
    expect(e.rthMinS).toBe(-65);
    expect(e.rthNow).toBe(2);
    // запись оборвалась до DISARM — считаем по событиям
    const cut = withEvents({ ...f0, events: [] }, [ev(40, "запас до дома: NO RETURN — против ветра не долететь (33.0 м/с относительно воздуха)")]);
    expect(returnReserve(cut)).toEqual({ rthMinS: null, rthNow: 1 });
    const ok = withEvents({ ...f0, events: [] }, [ev(90, "запас до дома: наименьший +03:20 (450 мА·ч), RTH NOW: 0")]);
    expect(returnReserve(ok)).toEqual({ rthMinS: 200, rthNow: 0 });
    expect(fmtReserve(-65)).toBe("-01:05");
    expect(fmtReserve(200)).toBe("+03:20");
  });

  it("сопротивление батареи — из события при DISARM (последнее за запись), напряжение перед полётом", () => {
    const f0 = decodeFlight(bytes);
    expect(batteryResistance({ ...f0, events: [] })).toBeNull();
    const f = withEvents({ ...f0, events: [] }, [
      { t: f0.start + 60, text: "батарея: R=24.0 мОм (4.0 на банку), 610 мА·ч", kind: "battery" },
      { t: f0.start + 200, text: "батарея: R=25.6 мОм (4.3 на банку), 1320 мА·ч", kind: "battery" },
    ]);
    const e = entryFromFlight(f, file);
    expect(e.irMohm).toBe(25.6);
    expect(e.startVolts === null || e.startVolts > 1).toBe(true);
    expect(toCsv([e]).split("\n")[0]).toContain("start_volts,ir_mohm");
  });

  it("события: вход в failsafe/rescue/перегрузку считается, выход — нет", () => {
    const f0 = decodeFlight(bytes);
    const ev = (text: string, kind: FlightEvent["kind"] = "other"): FlightEvent => ({ t: f0.start, text, kind });
    const f = withEvents({ ...f0, events: [] }, [
      ev("FAILSAFE: нет связи — выравнивание и снижение", "failsafe"),
      ev("FAILSAFE: кончился", "failsafe"),
      ev("GPS Rescue: CLIMB", "gps"),
      ev("GPS Rescue: FLY_HOME", "gps"),
      ev("GPS Rescue: IDLE", "gps"),
      ev("GPS Rescue: CLIMB", "gps"),
      ev("перегрузка: регулятор, до 40.0 А на мотор"),
      ev("перегрузка: кончилась"),
      ev("авария: переворот", "crash"),
    ]);
    const e = entryFromFlight(f, file);
    expect([e.failsafe, e.rescue, e.overload, e.crash]).toEqual([1, 2, 1, 1]);
  });

  it("удаление от дома — по точкам с верной позицией", () => {
    const f0 = decodeFlight(bytes);
    const cols = {
      flags: new Float32Array([1, 0, 1]),
      pos_n: new Float32Array([30, 900, 0]),
      pos_e: new Float32Array([40, 0, -10]),
    };
    const f = {
      ...f0,
      series: {
        ...f0.series,
        QNAV: {
          name: "QNAV",
          count: 3,
          t: new Float64Array(3),
          cols,
          fields: Object.keys(cols),
        },
      },
    };
    expect(maxDistance(f)).toBe(50);
    expect(maxDistance({ ...f0, series: {} })).toBeNull();
  });

  it("итоги по бортам, повтор одного полёта — одна строка, CSV", () => {
    const a = entry({ craft: '7"', date: 1000, armedS: 600 });
    const b = entry({
      craft: "Wing",
      date: 3000,
      armedS: 900,
      maxDistM: 4200,
      rescue: 1,
    });
    const c = entry({ craft: '7"', date: 2000, armedS: 300, crash: 1 });
    const list = dedupe([a, b, c, { ...a, path: "другая папка" }]);
    expect(list.map((e) => e.date)).toEqual([3000, 2000, 1000]);
    const t = totals(list);
    expect(t.flights).toBe(3);
    expect(t.armedS).toBe(1800);
    expect(t.longestS).toBe(900);
    expect(t.maxDistM).toBe(4200);
    expect(t.crafts.map((x) => [x.craft, x.flights, x.armedS, x.events])).toEqual([
      ['7"', 2, 900, 1],
      ["Wing", 1, 900, 1],
    ]);
    const csv = toCsv(list).split("\n");
    expect(csv[0]).toMatch(/^date_utc,date_source,craft,/);
    expect(csv[1]).toContain("Wing");
    expect(csv[2]).toContain('"7"""'); // кавычка в имени экранирована
    expect(csv).toHaveLength(5);
  });

  it("налёт словами", () => {
    expect(fmtFlown(40)).toBe("40 с");
    expect(fmtFlown(14 * 60 + 20)).toBe("14 мин");
    expect(fmtFlown(2 * 3600 + 5 * 60)).toBe("2 ч 05 мин");
  });
});
