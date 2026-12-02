import { describe, expect, it } from "vitest";

import { Flight, Series } from "./blackbox";
import {
  demTilesFor,
  distanceM,
  fitView,
  flightTrack,
  groundAt,
  nearestPoint,
  pointAt,
  rampColor,
  screenOf,
  terrainProfile,
  terrarium,
  TILE,
  valueRange,
  videoOffsetGuess,
  videoTimeAt,
  visibleTiles,
  worldPx,
  worldToLatLon,
  zoomView,
} from "./flightMap";

function series(name: string, t: number[], cols: Record<string, number[]>): Series {
  return {
    name,
    count: t.length,
    t: new Float64Array(t),
    cols: Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, new Float32Array(v)])),
    fields: Object.keys(cols),
  };
}

function flight(series_: Record<string, Series>, events: Flight["events"] = []): Flight {
  return {
    number: 1, info: {}, settings: [], events, end: null, series: series_,
    start: 0, stop: 100, sectors: 1, badSectors: 0, tornRecords: 0, vehicle: "copter",
  };
}

// 11 точек на север по 0.0001° (~11 м) раз в секунду, одна точка без фикса и один скачок
const LAT0 = 55.75;
const LON0 = 37.6;
function gps(): Series {
  const t: number[] = [], lat: number[] = [], lon: number[] = [], fix: number[] = [], alt: number[] = [], speed: number[] = [];
  for (let i = 0; i <= 10; i++) {
    t.push(i);
    lat.push(LAT0 + i * 0.0001);
    lon.push(LON0);
    fix.push(3);
    alt.push(150 + i);
    speed.push(11);
  }
  t.splice(3, 0, 2.5); lat.splice(3, 0, 0); lon.splice(3, 0, 0); fix.splice(3, 0, 0); alt.splice(3, 0, 0); speed.splice(3, 0, 0);
  t.splice(6, 0, 4.5); lat.splice(6, 0, LAT0 + 1); lon.splice(6, 0, LON0); fix.splice(6, 0, 3); alt.splice(6, 0, 150); speed.splice(6, 0, 0);
  return series("GPS", t, { lat, lon, fix, alt_m: alt, speed_ms: speed, course: t.map(() => 0) });
}

describe("полёт на карте (P16): трек", () => {
  it("берёт точки с фиксом, без нулей и скачков, считает путь", () => {
    const tr = flightTrack(flight({ GPS: gps() }));
    expect(tr).toHaveLength(11);
    expect(tr.every((p) => p.lat !== 0 && p.lat < LAT0 + 0.5)).toBe(true);
    expect(tr[10].dist).toBeCloseTo(distanceM(LAT0, LON0, LAT0 + 0.001, LON0), 0);
    expect(tr[10].dist).toBeGreaterThan(105);
    expect(tr[10].dist).toBeLessThan(118);
  });

  it("журнал без GPS — пустой трек", () => {
    expect(flightTrack(flight({}))).toEqual([]);
  });

  it("положение в момент — по прямой между точками; до трека — null", () => {
    const tr = flightTrack(flight({ GPS: gps() }));
    expect(pointAt(tr, -1)).toBeNull();
    expect(pointAt(tr, 1.5)!.lat).toBeCloseTo(LAT0 + 0.00015, 5);
    expect(pointAt(tr, 99)!.lat).toBeCloseTo(LAT0 + 0.001, 5);
  });
});

describe("полёт на карте: проекция и тайлы", () => {
  it("Меркатор туда и обратно; ноль — центр мира", () => {
    expect(worldPx(0, 0, 0)).toEqual([128, 128]);
    const [x, y] = worldPx(LAT0, LON0, 15);
    const [lat, lon] = worldToLatLon(x, y, 15);
    expect(lat).toBeCloseTo(LAT0, 9);
    expect(lon).toBeCloseTo(LON0, 9);
  });

  it("вписать трек: всё на экране, зум наибольший из возможных", () => {
    const tr = flightTrack(flight({ GPS: gps() }));
    const v = fitView(tr, 600, 300);
    for (const p of tr) {
      const [sx, sy] = screenOf(v, 600, 300, p.lat, p.lon);
      expect(sx).toBeGreaterThanOrEqual(0);
      expect(sy).toBeGreaterThanOrEqual(0);
      expect(sx).toBeLessThanOrEqual(600);
      expect(sy).toBeLessThanOrEqual(300);
    }
    const closer = { ...v, z: v.z + 1, cx: v.cx * 2, cy: v.cy * 2 };
    const [, y0] = screenOf(closer, 600, 300, tr[0].lat, tr[0].lon);
    const [, y1] = screenOf(closer, 600, 300, tr[10].lat, tr[10].lon);
    expect(Math.abs(y1 - y0)).toBeGreaterThan(300 - 56);
  });

  it("зум колесом держит точку под мышью", () => {
    const v = { z: 14, cx: 1000.5, cy: 2000.25 };
    const z = zoomView(v, 400, 200, 50, 30, 1, 18);
    expect(z.z).toBe(15);
    const before = worldToLatLon(v.cx + 50 - 200, v.cy + 30 - 100, 14);
    const after = worldToLatLon(z.cx + 50 - 200, z.cy + 30 - 100, 15);
    expect(after[0]).toBeCloseTo(before[0], 9);
    expect(after[1]).toBeCloseTo(before[1], 9);
    expect(zoomView({ ...v, z: 18 }, 400, 200, 0, 0, 1, 18).z).toBe(18);
  });

  it("видимые тайлы закрывают окно, x — по кругу через 180°", () => {
    const tiles = visibleTiles({ z: 2, cx: 10, cy: 512 }, 300, 200);
    expect(tiles.some((t) => t.x === 3)).toBe(true); // слева от нуля — последний столбец
    expect(Math.min(...tiles.map((t) => t.left))).toBeLessThanOrEqual(0);
    expect(Math.max(...tiles.map((t) => t.left + TILE))).toBeGreaterThanOrEqual(300);
    expect(visibleTiles({ z: 1, cx: 256, cy: -300 }, 100, 100)).toEqual([]);
  });

  it("щелчок рядом с треком — ближайшая точка, далеко — ничего", () => {
    const tr = flightTrack(flight({ GPS: gps() }));
    const v = fitView(tr, 600, 300);
    const [sx, sy] = screenOf(v, 600, 300, tr[4].lat, tr[4].lon);
    expect(nearestPoint(tr, v, 600, 300, sx + 2, sy - 1)).toBe(4);
    expect(nearestPoint(tr, v, 600, 300, sx + 100, sy)).toBeNull();
  });

  it("раскраска: шкала без выбросов, цвет от синего к красному", () => {
    expect(valueRange([null, 5, 5])).toEqual([5, 6]);
    const r = valueRange([...Array.from({ length: 100 }, (_, i) => i), 10000])!;
    expect(r[1]).toBeLessThan(200);
    expect(rampColor(0)).toBe("hsl(220 85% 55%)");
    expect(rampColor(1)).toBe("hsl(0 85% 55%)");
    expect(rampColor(NaN)).toBe("hsl(220 85% 55%)");
  });
});

describe("полёт на карте: рельеф и видео", () => {
  it("Terrarium: высота из цвета", () => {
    expect(terrarium(128, 0, 0)).toBe(0);
    expect(terrarium(128, 200, 128)).toBe(200.5);
    expect(terrarium(127, 255, 0)).toBe(-1);
  });

  it("профиль: высота от взлёта по барометру, просвет над рельефом", () => {
    const g = gps();
    // коптер поднимается на 30 м за 3 с после ARM в 1 с, рельеф растёт к северу на 2 м на точку
    const qt = Array.from({ length: 101 }, (_, i) => i * 0.1);
    const qs = series("QSTATE", qt, { alt_m: qt.map((t) => (t < 1 ? 0 : Math.min(30, (t - 1) * 10))) });
    const f = flight({ GPS: g, QSTATE: qs }, [{ t: 1, text: "ARM", kind: "arm" }]);
    const tr = flightTrack(f);
    const ground = (lat: number) => 100 + Math.round((lat - LAT0) / 0.0001) * 2;
    const p = terrainProfile(f, tr, ground);
    expect(p.startGround).toBe(102); // место взлёта — точка в момент ARM
    const last = p.points[p.points.length - 1];
    expect(last.alt).toBeCloseTo(132, 3);
    expect(last.ground).toBe(120);
    expect(p.minClear!.clear).toBeCloseTo(8, 3); // t = 2: 102 + 10 − 104
    expect(p.minClear!.t).toBe(2);
  });

  it("профиль без рельефа (нет тайлов) — просвета нет, высоты есть", () => {
    const f = flight({ GPS: gps() });
    const p = terrainProfile(f, flightTrack(f), () => null);
    expect(p.minClear).toBeNull();
    expect(p.points[10].alt).toBeCloseTo(10, 3); // GPS: от первой точки
  });

  it("тайлы высот под треком и билинейная высота", () => {
    const tr = flightTrack(flight({ GPS: gps() }));
    const need = demTilesFor(tr);
    expect(need.length).toBeGreaterThanOrEqual(1);
    const h = new Float32Array(TILE * TILE).fill(250);
    const tiles = new Map(need.map((n) => [n.key, h]));
    expect(groundAt(tiles, LAT0, LON0)).toBeCloseTo(250, 3);
    expect(groundAt(new Map(), LAT0, LON0)).toBeNull();
  });

  it("видео: начало — ARM, вне ролика — null", () => {
    const f = flight({}, [{ t: 12.5, text: "ARM", kind: "arm" }]);
    expect(videoOffsetGuess(f)).toBe(12.5);
    expect(videoOffsetGuess(flight({}))).toBe(0);
    expect(videoTimeAt(20, 12.5, 60)).toBe(7.5);
    expect(videoTimeAt(10, 12.5, 60)).toBeNull();
    expect(videoTimeAt(80, 12.5, 60)).toBeNull();
    expect(videoTimeAt(80, 12.5, NaN)).toBe(67.5);
  });
});
