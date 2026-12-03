import { describe, expect, it } from "vitest";

import { LogEntry } from "./logbook";
import { appendFlight, entryFromTlm, GAP_MS, KEEP, mergeTlm, sameFlight, TlmFlight, TlmRecorder, TlmSample } from "./tlmFlights";

const meta = () => ({ vehicle: "copter" as const, craftId: "q7", craft: "Семёрка" });

const s = (o: Partial<TlmSample> = {}): TlmSample => ({
  arm: false,
  fs: false,
  mode: "ANGLE",
  alt: 0,
  dist: null,
  volts: 25.2,
  amps: 0.5,
  mah: 10,
  rescue: false,
  rthS: null,
  rthNow: false,
  ...o,
});

/** Полёт: стоим, ARM на durS секунд (кадр 10 Гц), DISARM. */
function fly(rec: TlmRecorder, t0: number, durS: number, each: (i: number) => Partial<TlmSample> = () => ({})) {
  const out: TlmFlight[] = [];
  const push = (f: TlmFlight | null) => f && out.push(f);
  push(rec.feed(s({ volts: 25.1 }), t0 - 100));
  const n = durS * 10;
  for (let i = 0; i <= n; i++) push(rec.feed(s({ arm: true, ...each(i) }), t0 + i * 100));
  push(rec.feed(s({ volts: 23 }), t0 + n * 100 + 100));
  return out;
}

describe("TlmRecorder (P13c)", () => {
  it("ARM → DISARM — одна строка: налёт, высота от точки ARM, удаление, мА·ч за полёт, просадка", () => {
    const rec = new TlmRecorder(meta);
    const out = fly(rec, 1_000_000, 60, (i) => ({
      alt: 100 + Math.min(i, 300) * 0.1, // барометр с нулём где-то внизу: от ARM вырос на 30 м
      dist: i * 0.5,
      volts: 24 - i * 0.003,
      amps: i === 200 ? 80 : 20,
      mah: 10 + i * 2,
      mode: i > 300 ? "HORIZON" : "ANGLE",
    }));
    expect(out).toHaveLength(1);
    const f = out[0];
    expect(f.armedS).toBeCloseTo(60.1, 1);
    expect(f.maxAltM).toBeCloseTo(30, 5);
    expect(f.maxDistM).toBe(300);
    expect(f.mah).toBe(1200);
    expect(f.maxAmps).toBe(80);
    expect(f.minVolts).toBeCloseTo(22.2, 5);
    expect(f.startVolts).toBe(25.1);
    expect(f.modes).toEqual(["ANGLE", "HORIZON"]);
    expect(f.craft).toBe("Семёрка");
    expect(f.cut).toBe(false);
  });

  it("короткий ARM на столе — не полёт", () => {
    const rec = new TlmRecorder(meta);
    expect(fly(rec, 0, 3)).toHaveLength(0);
  });

  it("FAILSAFE, RESCUE и RTH NOW считаются по включениям, запас до дома — наименьший", () => {
    const rec = new TlmRecorder(meta);
    const [f] = fly(rec, 0, 30, (i) => ({
      fs: (i > 50 && i < 60) || (i > 100 && i < 110),
      rescue: i > 100 && i < 150,
      rthNow: i > 200 && i < 210,
      rthS: Math.max(0, 300 - i),
    }));
    expect(f.failsafe).toBe(2);
    expect(f.rescue).toBe(1);
    expect(f.rthNow).toBe(1);
    expect(f.rthMinS).toBe(0);
  });

  it("кадры пропали в ARM — полёт закрыт последним кадром и помечен «связь пропала»", () => {
    const rec = new TlmRecorder(meta);
    for (let i = 0; i <= 100; i++) rec.feed(s({ arm: true }), i * 100);
    const done = rec.feed(s({ arm: true }), 100 * 100 + GAP_MS + 1);
    expect(done?.cut).toBe(true);
    expect(done?.armedS).toBe(10);
    expect(rec.recording).toBe(true); // после разрыва — уже новый полёт
  });

  it("cut() при закрытии порта", () => {
    const rec = new TlmRecorder(meta);
    for (let i = 0; i <= 80; i++) rec.feed(s({ arm: true }), i * 100);
    const f = rec.cut();
    expect(f?.cut).toBe(true);
    expect(f?.armedS).toBe(8);
    expect(rec.cut()).toBeNull();
  });

  it("самолёт без датчика тока — мА·ч нет", () => {
    const rec = new TlmRecorder(() => ({ vehicle: "plane", craftId: "p", craft: "Astro" }));
    const [f] = fly(rec, 0, 20, () => ({ mah: null, amps: null, dist: null }));
    expect(f.vehicle).toBe("plane");
    expect(f.mah).toBeNull();
    expect(f.maxAmps).toBeNull();
    expect(f.maxDistM).toBeNull();
  });
});

describe("журнал: строки из телеметрии", () => {
  const flight = (start: number, armedS = 120): TlmFlight => {
    const rec = new TlmRecorder(meta);
    const [f] = fly(rec, start, armedS);
    return f;
  };

  it("entryFromTlm берёт нынешнее имя борта и банки по напряжению", () => {
    const e = entryFromTlm(flight(5000), new Map([["q7", "Семёрка-2"]]));
    expect(e.craft).toBe("Семёрка-2");
    expect(e.dateSource).toBe("tlm");
    expect(e.key).toBe("tlm:5000");
    expect(e.cells).toBe(6);
  });

  it("appendFlight: без повторов и не больше KEEP", () => {
    let list: TlmFlight[] = [];
    for (let i = 0; i < KEEP + 5; i++) list = appendFlight(list, { ...flight(0, 6), start: i });
    expect(list).toHaveLength(KEEP);
    expect(list[0].start).toBe(5);
    expect(appendFlight(list, { ...list[3] })).toHaveLength(KEEP);
  });

  const bb = (o: Partial<LogEntry>): LogEntry => ({ ...entryFromTlm(flight(0)), key: "bb", dateSource: "gps", number: 3, ...o });

  it("тот же полёт из ящика с GPS-временем прячет строку телеметрии", () => {
    const t = entryFromTlm(flight(10 * 60_000));
    expect(sameFlight(bb({ date: 10 * 60_000 - 20_000, durationS: 150 }), t)).toBe(true);
    expect(sameFlight(bb({ date: 30 * 60_000, durationS: 150 }), t)).toBe(false);
    expect(sameFlight(bb({ date: 10 * 60_000, craft: "Другой" }), t)).toBe(false);
    expect(mergeTlm([bb({ date: 10 * 60_000 })], [t])).toHaveLength(1);
  });

  it("ящик со временем файла — по налёту и дате сохранения после полёта", () => {
    const t = entryFromTlm(flight(0, 120));
    expect(sameFlight(bb({ dateSource: "file", date: 3_600_000, armedS: 123 }), t)).toBe(true);
    expect(sameFlight(bb({ dateSource: "file", date: 3_600_000, armedS: 200 }), t)).toBe(false);
    expect(sameFlight(bb({ dateSource: "file", date: -1, armedS: 120 }), t)).toBe(false);
    expect(sameFlight(bb({ dateSource: "file", date: 5 * 86_400_000, armedS: 120 }), t)).toBe(false);
    expect(mergeTlm([], [t])).toHaveLength(1);
  });
});
