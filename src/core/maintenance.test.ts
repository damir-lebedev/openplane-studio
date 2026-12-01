import { describe, expect, it } from "vitest";

import { LogEntry } from "./logbook";
import { DEFAULT_HOURS, dueCount, emptyMaint, lastDone, maintenance, markDone, partState, setPartHours, undoDone } from "./maintenance";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 1);

const flight = (n: number, patch: Partial<LogEntry> = {}): LogEntry => ({
  key: `k${n}`,
  path: `/bb/${n}.opbb`,
  file: `${n}.opbb`,
  date: T0 + n * DAY,
  dateSource: "gps",
  craft: '7"',
  vehicle: "copter",
  board: "MATEKH743",
  number: n,
  armedS: 600,
  durationS: 620,
  maxAltM: 40,
  maxDistM: 500,
  mah: 1500,
  minVolts: 21,
  cells: 6,
  maxAmps: 60,
  startVolts: 25.1,
  irMohm: 30,
  vibDps: 10,
  escTempC: 55,
  modes: ["ANGLE"],
  failsafe: 0,
  rescue: 0,
  crash: 0,
  overload: 0,
  ...patch,
});

const many = (count: number, patch: (i: number) => Partial<LogEntry> = () => ({})) => Array.from({ length: count }, (_, i) => flight(i, patch(i)));

describe("ТО по налёту (P15)", () => {
  it("срок по часам: 80 % — скоро, 100 % — пора; «Сделано» обнуляет", () => {
    const book = emptyMaint();
    // 10 мин полёта: винтам 3 ч = 18 полётов
    expect(partState(book, '7"', "props", many(10)).status).toBe("ok");
    const soon = partState(book, '7"', "props", many(15));
    expect(soon.status).toBe("soon");
    expect(soon.reasons).toEqual(["hours"]);
    expect(soon.used).toBeCloseTo(15 / 18);
    expect(partState(book, '7"', "props", many(18)).status).toBe("due");
    const done = markDone(book, '7"', ["props"], T0 + 17.5 * DAY);
    const after = partState(done, '7"', "props", many(20));
    expect(after.flights).toBe(2);
    expect(after.status).toBe("ok");
    expect(after.since).toBe(T0 + 17.5 * DAY);
    // моторам 10 ч — ещё далеко
    expect(partState(book, '7"', "motors", many(18)).status).toBe("ok");
  });

  it("свой интервал: только отличный от умолчания, пустой — назад к умолчанию", () => {
    let book = setPartHours(emptyMaint(), '7"', "props", 1);
    expect(partState(book, '7"', "props", many(6)).status).toBe("due");
    book = setPartHours(book, '7"', "props", DEFAULT_HOURS.props);
    expect(book.hours).toEqual({});
    book = setPartHours(setPartHours(book, "5", "escs", 30), "5", "escs", null);
    expect(book.hours).toEqual({});
  });

  it("авария после ТО — винты и рама «пора», моторы «скоро»; после ТО — снова норма", () => {
    const fl = many(3, (i) => ({ crash: i === 1 ? 1 : 0 }));
    const book = emptyMaint();
    expect(partState(book, '7"', "props", fl).reasons).toContain("crash");
    expect(partState(book, '7"', "frame", fl).status).toBe("due");
    expect(partState(book, '7"', "motors", fl).status).toBe("soon");
    expect(partState(book, '7"', "escs", fl).status).toBe("ok");
    const fixed = markDone(book, '7"', ["props", "frame"], T0 + 1.5 * DAY);
    expect(partState(fixed, '7"', "props", fl).status).toBe("ok");
    expect(partState(fixed, '7"', "frame", fl).crashes).toBe(0);
  });

  it("вибрации: рост от первых полётов после ТО — винты раньше моторов", () => {
    const vib = (vals: number[]) => vals.map((v, i) => flight(i, { vibDps: v, armedS: 60 }));
    const book = emptyMaint();
    const calm = vib([10, 10, 10, 11, 10, 10]);
    expect(partState(book, '7"', "props", calm).vibGrowth).toBeCloseTo(0);
    const plus40 = vib([10, 10, 10, 14, 14, 14]);
    expect(partState(book, '7"', "props", plus40).status).toBe("due");
    expect(partState(book, '7"', "props", plus40).reasons).toEqual(["vib"]);
    expect(partState(book, '7"', "motors", plus40).status).toBe("soon");
    const plus70 = vib([10, 10, 10, 17, 17, 17]);
    expect(partState(book, '7"', "motors", plus70).status).toBe("due");
    // мало полётов — не судим
    expect(partState(book, '7"', "props", vib([10, 10, 20])).vibGrowth).toBeNull();
    // новые винты: база — после замены
    const swapped = markDone(book, '7"', ["props"], T0 + 2.5 * DAY);
    const fl = vib([10, 10, 10, 14, 14, 14, 14, 14, 14]);
    expect(partState(swapped, '7"', "props", fl).vibGrowth).toBeCloseTo(0);
  });

  it("регуляторы: нагрев 80 °C — скоро, 100 °C — пора; нет телеметрии — только часы", () => {
    const book = emptyMaint();
    expect(partState(book, '7"', "escs", many(2, (i) => ({ escTempC: i ? 85 : 60 }))).status).toBe("soon");
    const hot = partState(book, '7"', "escs", many(2, () => ({ escTempC: 104 })));
    expect(hot.status).toBe("due");
    expect(hot.escPeakC).toBe(104);
    const none = partState(book, '7"', "escs", many(2, () => ({ escTempC: null })));
    expect(none.escPeakC).toBeNull();
    expect(none.status).toBe("ok");
  });

  it("по бортам: хуже — выше, значок — число узлов «пора», отмена записи", () => {
    const list = [...many(20), flight(100, { craft: "Tiny", crash: 1 })];
    const book = emptyMaint();
    const m = maintenance(book, list);
    expect(m.map((c) => c.craft)).toEqual(['7"', "Tiny"]);
    expect(m[0].worst).toBe("due");
    expect(m[0].vib).toHaveLength(20);
    expect(m[1].parts.find((p) => p.part === "props")!.status).toBe("due");
    expect(dueCount(m)).toBe(3); // 7": винты (часы); Tiny: винты и рама (авария)
    const done = markDone(book, "Tiny", ["props", "frame"], T0 + 200 * DAY, "новые винты");
    expect(lastDone(done, "Tiny", "props")!.note).toBe("новые винты");
    expect(dueCount(maintenance(done, list))).toBe(1);
    const undone = undoDone(done, lastDone(done, "Tiny", "frame")!);
    expect(undone.done).toHaveLength(1);
  });
});
