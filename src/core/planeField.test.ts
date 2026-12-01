import { describe, expect, it } from "vitest";

import { LiveFrame } from "../api";
import { Flight, Series } from "./blackbox";
import {
  boundModes,
  formatCoord,
  gpsReady,
  gpsSpread,
  gpsStage,
  mavSample,
  mavState,
  probeReport,
  toLocal,
  trackMode,
} from "./planeField";

const live = (over: Partial<LiveFrame> = {}): LiveFrame => ({
  t: 0,
  arm: false,
  mode: "MANUAL",
  rx: "ok",
  ch: [1500, 1500, 1000, 1500, 1000, 1000],
  out: [1500, 1500, 1500, 1500, 1000, 1500, 1500],
  rev: false,
  imu: "ok",
  att: [0, 0, 0],
  baro: "ok",
  mag: "none",
  gps: "ok",
  pitot: "none",
  block: null,
  cal: null,
  feat: [],
  hz: 500,
  ...over,
});

describe("GPS на столе", () => {
  it("метры от центра: 0.00001° широты ≈ 1.11 м, долгота сжата косинусом", () => {
    const [x, y] = toLocal({ lat: 60, lon: 30 }, { lat: 60.00001, lon: 30.00002 });
    expect(y).toBeCloseTo(1.112, 2);
    expect(x).toBeCloseTo(1.112, 2); // cos 60° = 0.5
  });

  it("разброс: центр — среднее, половина точек и самая дальняя", () => {
    const s = gpsSpread([
      { lat: 55, lon: 37, acc: 2 },
      { lat: 55.00002, lon: 37, acc: 2 },
      { lat: 55.00001, lon: 37, acc: 2 },
    ])!;
    expect(s.center.lat).toBeCloseTo(55.00001, 7);
    expect(s.r50).toBeCloseTo(1.11, 1); // радиусы 0; 1,11; 1,11 — медиана 1,11
    expect(s.rMax).toBeCloseTo(1.11, 1);
    expect(gpsSpread([])).toBeNull();
  });

  it("стадии и готовность к RTH", () => {
    expect(gpsStage(null)).toBe("off");
    expect(gpsStage(live({ gps: "none" }))).toBe("none");
    expect(gpsStage(live({ gps: "noresp" }))).toBe("noresp");
    expect(gpsStage(live({ fix: 0, sats: 3 }))).toBe("search");
    expect(gpsStage(live({ fix: 2 }))).toBe("2d");
    expect(gpsReady(live({ fix: 3, sats: 9, pos: [55, 37, 1.5] }))).toBe(true);
    expect(gpsReady(live({ fix: 3, sats: 5, pos: [55, 37, 1.5] }))).toBe(false); // мало спутников
    expect(gpsReady(live({ fix: 3, sats: 9, pos: [55, 37, 12] }))).toBe(false); // точность плохая
    expect(formatCoord(55.75581234, -37.6)).toBe("55.7558123, -37.6000000");
  });
});

describe("MAVLink на TELEM", () => {
  const s = (t: number, hb: number, rx = 0, gcs = 0) => mavSample(live({ t, mav: [hb, rx, gcs] }))!;

  it("старая прошивка — без счётчиков", () => {
    expect(mavSample(live())).toBeNull();
    expect(mavState([])).toBe("old");
  });

  it("HEARTBEAT растут — плата шлёт; стоят 3 с — порт молчит; станция — своим HEARTBEAT", () => {
    expect(mavState([s(0, 5), s(500, 5)])).toBe("wait");
    expect(mavState([s(0, 5), s(1000, 6)])).toBe("sending");
    expect(mavState([s(0, 5), s(1500, 5), s(3000, 5)])).toBe("silent");
    expect(mavState([s(0, 5), s(3000, 8, 4, 1)])).toBe("gcs");
    // окно — последние 3 с: давний рост не считается
    expect(mavState([s(0, 1), s(1000, 5), s(2000, 5), s(4000, 5), s(5000, 5)])).toBe("silent");
  });
});

describe("проба чёрного ящика", () => {
  const series = (name: string, count: number): Series => ({ name, count, t: new Float64Array(count), cols: {}, fields: [] });
  const flight = (start: number, stop: number, over: Partial<Flight> = {}): Flight => ({
    number: 3,
    info: {},
    settings: [],
    events: [],
    end: null,
    series: { IMU: series("IMU", 5000), GPS: series("GPS", 50), MAG: series("MAG", 0) },
    start,
    stop,
    sectors: 10,
    badSectors: 0,
    tornRecords: 0,
    vehicle: "plane",
    ...over,
  });

  it("10 с с данными — пройдена; потоки по частоте, пустые не показаны", () => {
    const r = probeReport(flight(1, 11));
    expect(r.ok).toBe(true);
    expect(r.seconds).toBe(10);
    expect(r.streams).toEqual([
      { name: "IMU", count: 5000, hz: 500 },
      { name: "GPS", count: 50, hz: 5 },
    ]);
  });

  it("короткая, пустая, битая", () => {
    expect(probeReport(flight(0, 4)).problems).toEqual(["запись короче заказанной"]);
    expect(probeReport(flight(0, 10, { series: {} })).problems).toEqual(["в записи нет данных"]);
    expect(probeReport(flight(0, 10, { badSectors: 1, tornRecords: 2 })).problems).toEqual([
      "есть битые сектора — карта сбоит",
      "есть оборванные записи",
    ]);
  });
});

describe("режимы на столе", () => {
  it("режимы из тумблеров проекта, по порядку и без повторов", () => {
    expect(
      boundModes([
        { kind: "modes", channel: "SWC", modes: ["MODE_MANUAL", "MODE_STABILIZE", "MODE_ALT_HOLD"] },
        { kind: "mode", channel: "SWD", mode: "MODE_RTH" },
        { kind: "mode", channel: "SWA", mode: "MODE_STABILIZE" },
        { kind: "feature", channel: "SWB", feature: "FLAPS" },
      ]),
    ).toEqual(["MANUAL", "STABILIZE", "ALT_HOLD", "RTH"]);
  });

  it("STABILIZE: наклон при стиках в центре + ответ рулей = пройдено", () => {
    let tr = trackMode({}, live({ mode: "STABILIZE" }));
    expect(tr.STABILIZE).toMatchObject({ seen: true, answered: false });
    tr = trackMode(tr, live({ mode: "STABILIZE", att: [15, 0, 0], out: [1400, 1600, 1500, 1500, 1000, 1500, 1500] }));
    expect(tr.STABILIZE.answered).toBe(true);
  });

  it("рули двигал пилот стиком — не считается; MANUAL — только «видели»", () => {
    let tr = trackMode({}, live({ mode: "STABILIZE" }));
    tr = trackMode(tr, live({ mode: "STABILIZE", att: [15, 0, 0], ch: [1800, 1500, 1000, 1500], out: [1300, 1700, 1500, 1500, 1000, 1500, 1500] }));
    expect(tr.STABILIZE.answered).toBe(false);
    tr = trackMode(tr, live({ mode: "MANUAL", att: [20, 0, 0], out: [1300, 1700, 1500, 1500, 1000, 1500, 1500] }));
    expect(tr.MANUAL).toMatchObject({ seen: true, answered: false });
  });

  it("наклонили, а рули стоят — не пройдено", () => {
    let tr = trackMode({}, live({ mode: "ALT_HOLD" }));
    tr = trackMode(tr, live({ mode: "ALT_HOLD", att: [0, 20, 0] }));
    expect(tr.ALT_HOLD.answered).toBe(false);
  });
});
