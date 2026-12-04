import { describe, expect, it } from "vitest";

import {
  collectGet,
  crc32,
  cruiseAmpsFromLog,
  encodePoint,
  MissionPoint,
  missionCrc,
  missionProblems,
  missionProfile,
  parseMis,
  parseWp,
  planStats,
  uploadCommands,
  uploadResult,
} from "./mission";

const pt = (lat: number, lon: number, alt: number, action: MissionPoint["action"] = "WP", turns = 0, speed = 0, radius = 0): MissionPoint => ({
  lat, lon, alt, action, turns, speed, radius,
});

// Эталоны — test/native/test_mission прошивки (zlib.crc32 по 16 байтам точки).
const FW = [pt(55.75, 37.61, 120, "LOITER", 2, 0, 60), pt(55.751, 37.612, -5, "LAND", 0, 15, 0)];

describe("формат платы", () => {
  it("CRC32 как zlib", () => {
    expect(crc32(new TextEncoder().encode("123456789")).toString(16)).toBe("cbf43926");
  });

  it("CRC миссии совпадает с прошивкой", () => {
    expect(missionCrc(FW.slice(0, 1))).toBe("07c066c5");
    expect(missionCrc(FW)).toBe("5ed1a30e");
  });

  it("точка — 16 байт little-endian, высота со знаком", () => {
    const b = encodePoint(FW[1]);
    expect(b.length).toBe(16);
    const dv = new DataView(b.buffer);
    expect(dv.getInt32(0, true)).toBe(557510000);
    expect(dv.getInt16(8, true)).toBe(-5);
    expect(b[10]).toBe(2);
    expect(b[12]).toBe(15);
  });

  it("строки загрузки", () => {
    expect(uploadCommands(FW)).toEqual([
      "mis clear",
      "mis wp 557500000 376100000 120 1 2 0 60",
      "mis wp 557510000 376120000 -5 2 0 15 0",
      "mis save 2 5ed1a30e",
    ]);
  });

  it("дробные значения — как плата их примет", () => {
    expect(uploadCommands([pt(55.75, 37.61, 99.6, "WP", 0, 14.4, 0)])[1]).toBe("mis wp 557500000 376100000 100 0 0 14 0");
  });
});

describe("ответы платы", () => {
  it("@mis", () => {
    expect(parseMis('@mis {"ok":true,"count":2,"crc":"5ed1a30e","draft":2}')).toEqual({ ok: true, count: 2, crc: "5ed1a30e", draft: 2 });
    expect(parseMis('@mis {"ok":false,"count":0,"crc":"00000000","draft":1,"error":"CRC не сошлась"}')?.error).toBe("CRC не сошлась");
    expect(parseMis("@live {}")).toBeNull();
    expect(parseMis("@mis {битый")).toBeNull();
  });

  it("@wp", () => {
    expect(parseWp("@wp 1 557510000 376120000 -5 2 0 15 0")).toEqual({ index: 1, point: FW[1] });
    expect(parseWp("@wp 1 2 3")).toBeNull();
    expect(parseWp("@wp 0 1 2 3 9 0 0 0")).toBeNull(); // нет такого действия
  });

  it("mis get собирается из консоли", () => {
    const lines = ["Mission: что-то", "@wp 0 557500000 376100000 120 1 2 0 60", "@wp 1 557510000 376120000 -5 2 0 15 0"];
    expect(collectGet(lines)).toBeNull();
    const got = collectGet([...lines, '@mis {"ok":true,"count":2,"crc":"5ed1a30e","draft":0}']);
    expect(got?.points).toEqual(FW);
    expect(missionCrc(got!.points)).toBe(got!.reply.crc);
  });

  it("итог загрузки — второй ответ или первая ошибка", () => {
    const clear = '@mis {"ok":true,"count":0,"crc":"00000000","draft":0}';
    expect(uploadResult([clear])).toBeNull();
    expect(uploadResult([clear, '@mis {"ok":false,"count":0,"crc":"00000000","draft":3,"error":"плохая точка"}'])?.error).toBe("плохая точка");
    expect(uploadResult([clear, '@mis {"ok":true,"count":2,"crc":"5ed1a30e","draft":2}'])?.ok).toBe(true);
  });
});

describe("проверки и расчёт", () => {
  it("правила прошивки", () => {
    expect(missionProblems([])).toContain("нет точек");
    expect(missionProblems([pt(55, 37, 100, "LAND"), pt(55.01, 37, 100)])).toContain("посадка — только последней точкой");
    expect(missionProblems([pt(55, 37, 10)])).toContain("точка ниже 20 м над домом");
    expect(missionProblems([pt(55, 37, 100, "LOITER"), pt(55.01, 37, 100)])).toContain("круги без конца — дальше самолёт не полетит");
    expect(missionProblems([pt(55, 37, 100), pt(55.01, 37, 0, "LAND")])).toEqual([]);
  });

  it("длина, время, мА·ч: от дома, круги по радиусу", () => {
    // 0.01° широты ≈ 1112 м
    const s = planStats([pt(55.01, 37, 100), pt(55.02, 37, 100, "LOITER", 2, 0, 50)], [55, 37], { cruiseMs: 14, loiterRadiusM: 60, cruiseAmps: 12 });
    expect(s.legs).toHaveLength(2);
    expect(s.legs[0].distM).toBeCloseTo(1112, -1);
    expect(s.legs[1].distM).toBeCloseTo(1112 + 2 * 2 * Math.PI * 50, -1);
    expect(s.timeS).toBeCloseTo(s.distM / 14, 3);
    expect(s.mah).toBeCloseTo((12 * s.timeS) / 3.6, 3);
    expect(s.endless).toBe(false);
    expect(planStats([pt(55, 37, 100, "LOITER")], null, { cruiseMs: 14, loiterRadiusM: 60, cruiseAmps: null })).toMatchObject({ endless: true, mah: null, distM: 0 });
  });

  it("своя скорость участка", () => {
    const s = planStats([pt(55.01, 37, 100, "WP", 0, 20)], [55, 37], { cruiseMs: 10, loiterRadiusM: 50, cruiseAmps: null });
    expect(s.timeS).toBeCloseTo(s.distM / 20, 3);
  });

  it("ток круиза — по журналу этого самолёта", () => {
    const e = [
      { craft: "Astro", vehicle: "plane", mah: 1000, armedS: 600 },
      { craft: "Astro", vehicle: "plane", mah: 500, armedS: 300 },
      { craft: "Astro", vehicle: "plane", mah: 50, armedS: 20 }, // короткий — не в счёт
      { craft: "Другой", vehicle: "plane", mah: 9000, armedS: 600 },
    ];
    expect(cruiseAmpsFromLog(e, "Astro")).toBe(6);
    expect(cruiseAmpsFromLog(e, "Нет")).toBeNull();
  });

  it("профиль: холм выше маршрута — «под землёй», невысоко — «деревья»", () => {
    // рельеф: дом 100 м, холм 260 м около 55.02, потом 150
    const ground = (lat: number) => (Math.abs(lat - 55.02) < 0.002 ? 260 : lat > 55.03 ? 150 : 100);
    const p = missionProfile([pt(55.01, 37, 120), pt(55.03, 37, 120), pt(55.05, 37, 70), pt(55.06, 37, 0, "LAND")], [55, 37], ground);
    expect(p.points[0]).toMatchObject({ dist: 0, alt: 0, ground: 0 });
    // 1 — холм; 3 — посадка «0 м над домом» там, где земля на 50 м выше дома
    expect(p.below).toEqual([1, 3]);
    expect(p.low).toContain(2); // 150 − 100 = 50 м над домом, самолёт снижается к 70
    expect(p.minClear!.clear).toBeLessThan(0);
    const flat = missionProfile([pt(55.01, 37, 120)], [55, 37], () => null);
    expect(flat.minClear).toBeNull();
  });
});
