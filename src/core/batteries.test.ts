import { describe, expect, it } from "vitest";

import { addPack, assignFlight, bookStats, emptyBook, guessPack, labelsHtml, nextLabel, packStats, removePack, updatePack } from "./batteries";
import { LogEntry } from "./logbook";

const DAY = 86_400_000;

const flight = (n: number, patch: Partial<LogEntry> = {}): LogEntry => ({
  key: `k${n}`,
  path: `/bb/${n}.opbb`,
  file: `${n}.opbb`,
  date: Date.UTC(2026, 10, 1) + n * DAY,
  dateSource: "gps",
  craft: '7"',
  vehicle: "copter",
  board: "MATEKH743",
  number: n,
  armedS: 300,
  durationS: 320,
  maxAltM: 40,
  maxDistM: 500,
  mah: 1500,
  minVolts: 21,
  cells: 6,
  maxAmps: 60,
  startVolts: 25.1,
  irMohm: 30,
  modes: ["ANGLE"],
  failsafe: 0,
  rescue: 0,
  crash: 0,
  overload: 0,
  ...patch,
});

const pack = { name: "Tattu", cells: 6, capacityMah: 3000, chem: "lipo" as const };

describe("батареи (P14)", () => {
  it("номера наклеек по порядку, правка, удаление снимает привязки", () => {
    let b = addPack(emptyBook(), pack, 1);
    b = addPack(b, { ...pack, name: "CNHL" }, 2);
    expect(b.packs.map((p) => p.label)).toEqual([1, 2]);
    expect(nextLabel(b)).toBe(3);
    const [a, c] = b.packs;
    b = assignFlight(b, "k1", a.id);
    b = assignFlight(b, "k2", c.id);
    b = updatePack(b, a.id, { retired: true });
    expect(b.packs[0].retired).toBe(true);
    b = removePack(b, a.id);
    expect(b.packs.map((p) => p.name)).toEqual(["CNHL"]);
    expect(b.assign).toEqual({ k2: c.id });
    expect(assignFlight(b, "k2", null).assign).toEqual({});
  });

  it("угадывает батарею только когда она одна с таким числом банок", () => {
    let b = addPack(emptyBook(), pack, 1);
    b = addPack(b, { ...pack, cells: 4 }, 2);
    expect(guessPack(b, flight(1))?.cells).toBe(6);
    expect(guessPack(b, flight(1, { cells: null }))).toBeNull();
    b = addPack(b, pack, 3);
    expect(guessPack(b, flight(1))).toBeNull();
    // списанная не мешает
    b = updatePack(b, b.packs[2].id, { retired: true });
    expect(guessPack(b, flight(1))?.label).toBe(1);
  });

  it("циклы, расход в минуту и прогноз полёта", () => {
    const b = addPack(emptyBook(), pack, 1);
    const s = packStats(b.packs[0], [1, 2, 3].map((n) => flight(n)));
    expect(s.flights).toBe(3);
    expect(s.cycles).toBeCloseTo(1.5);
    expect(s.mahPerMin).toBeCloseTo(300);
    expect(s.predictMin).toBeCloseTo((3000 * 0.8) / 300);
    expect(s.minCell).toBeCloseTo(3.5);
    expect(s.status).toBe("ok");
    expect(s.notFull).toBe(0);
    expect(packStats(b.packs[0], []).status).toBe("new");
  });

  it("износ по росту сопротивления: +25 % — присмотреться, +50 % — списать", () => {
    const b = addPack(emptyBook(), pack, 1);
    const ir = (vals: number[]) => packStats(b.packs[0], vals.map((v, i) => flight(i, { irMohm: v })));
    expect(ir([30, 30, 30, 31]).status).toBe("ok");
    const watch = ir([30, 30, 30, 38, 38, 38]);
    expect(watch.irGrowth).toBeCloseTo(38 / 30 - 1);
    expect(watch.status).toBe("watch");
    expect(watch.reasons).toEqual(["ir"]);
    expect(ir([30, 30, 30, 46, 46, 46]).status).toBe("retire");
    // мало точек — роста не знаем
    expect(ir([30, 60]).irGrowth).toBeNull();
  });

  it("переразряд и неполный заряд, циклы химии", () => {
    const b = addPack(emptyBook(), pack, 1);
    const low = [1, 2, 3].map((n) => flight(n, { minVolts: 6 * 3.1, startVolts: 6 * 3.9, irMohm: null }));
    const s = packStats(b.packs[0], low);
    expect(s.overDischarge).toBe(3);
    expect(s.notFull).toBe(3);
    expect(s.status).toBe("watch");
    expect(s.reasons).toEqual(["overdischarge"]);
    const many = Array.from({ length: 300 }, (_, i) => flight(i, { mah: 100, irMohm: null }));
    expect(packStats(b.packs[0], many).status).toBe("retire");
    const liion = addPack(emptyBook(), { ...pack, chem: "liion" }, 1).packs[0];
    expect(packStats(liion, many).status).toBe("ok");
  });

  it("список: хуже — выше, списанные — в конце; полёты по привязке", () => {
    let b = addPack(emptyBook(), pack, 1);
    b = addPack(b, pack, 2);
    b = addPack(b, pack, 3);
    const [p1, p2, p3] = b.packs;
    const fl = [30, 30, 30, 50, 50, 50].map((v, i) => flight(i, { irMohm: v }));
    for (const f of fl) b = assignFlight(b, f.key, p2.id);
    b = assignFlight(b, "k99", p1.id);
    b = updatePack(b, p3.id, { retired: true });
    const all = bookStats(b, [...fl, flight(99)]);
    expect(all.map((s) => [s.pack.label, s.status, s.flights])).toEqual([
      [2, "retire", 6],
      [1, "ok", 1],
      [3, "new", 0],
    ]);
  });

  it("лист наклеек: номер, имя экранировано, банки и ёмкость", () => {
    const b = addPack(emptyBook(), { ...pack, name: "<Tattu>" }, 1);
    const html = labelsHtml(b.packs, "Батареи", () => "LiPo", "мА·ч");
    expect(html).toContain("<b>1</b>");
    expect(html).toContain("&lt;Tattu&gt;");
    expect(html).toContain("6S 3000 мА·ч · LiPo");
    expect(html).toContain("window.print()");
  });
});
