// @vitest-environment jsdom
// P16: полёт на карте в «Ящике» — карточка есть только при GPS в журнале,
// слои и раскраска переключаются, тайлы и высоты просятся у Rust (фейк:
// нет сети), щелчок по профилю ставит курсор графиков.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const calls: { name: string; args: unknown[] }[] = [];

vi.mock("../../api", async (orig) => {
  const real = await orig<typeof import("../../api")>();
  const api = new Proxy(
    {},
    {
      get: (_, prop: string) =>
        (...args: unknown[]) => {
          calls.push({ name: prop, args });
          return Promise.reject(new Error("нет сети"));
        },
    },
  );
  return { ...real, api };
});

import { Flight, Series } from "../../core/blackbox";
import { FlightMap } from "../blackbox/FlightMap";
import { useBb } from "../blackbox/bbstore";
import { formatTime } from "../blackbox/draw";

beforeAll(() => {
  // jsdom: нет ResizeObserver и размеров — ширина карты фиксированная
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 600 });
});
afterEach(() => {
  cleanup();
  calls.length = 0;
  localStorage.clear();
});

function series(name: string, t: number[], cols: Record<string, number[]>): Series {
  return {
    name,
    count: t.length,
    t: new Float64Array(t),
    cols: Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, new Float32Array(v)])),
    fields: Object.keys(cols),
  };
}

function flight(withGps: boolean): Flight {
  const t = Array.from({ length: 21 }, (_, i) => i);
  const s: Record<string, Series> = {
    BARO: series("BARO", t, { alt_m: t.map((x) => Math.min(20, x * 2)) }),
  };
  if (withGps) {
    s.GPS = series("GPS", t, {
      lat: t.map((x) => 55.75 + x * 0.0001),
      lon: t.map(() => 37.6),
      fix: t.map(() => 3),
      alt_m: t.map(() => 150),
      speed_ms: t.map(() => 11),
      course: t.map(() => 0),
    });
  }
  return {
    number: 3, info: {}, settings: [], events: [{ t: 0, text: "ARM", kind: "arm" }], end: null, series: s,
    start: 0, stop: 20, sectors: 1, badSectors: 0, tornRecords: 0, vehicle: "copter",
  };
}

describe("полёт на карте (P16)", () => {
  it("журнал без GPS — карточки нет", () => {
    const { container } = render(<FlightMap flight={flight(false)} />);
    expect(container.innerHTML).toBe("");
  });

  it("карта с треком: слои, раскраска, без сети — профиль без рельефа", async () => {
    const f = flight(true);
    useBb.getState().open(f, { label: "test" });
    render(<FlightMap flight={f} />);
    expect(screen.getByText("Полёт на карте")).toBeTruthy();
    // ~222 м пути
    expect(screen.getByText(/22\d м/)).toBeTruthy();
    // рельеф не приехал — «над землёй» недоступно, подсказка про сеть
    await waitFor(() => expect(calls.some((c) => c.name === "mapTile" && c.args[0] === "dem")).toBe(true));
    expect((screen.getByText("Над землёй") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Рельеф не загружен/)).toBeTruthy();

    fireEvent.click(screen.getByText("Снимки"));
    expect(localStorage.getItem("openplane.bbmap.layer")).toBe("sat");
    fireEvent.click(screen.getByText("Скорость"));
    expect(screen.getByText("Скорость").className).toBe("on");

    // свернуть и развернуть — запоминается
    fireEvent.click(screen.getByText("Полёт на карте"));
    expect(screen.queryByText("Снимки")).toBeNull();
    expect(localStorage.getItem("openplane.bbmap.open")).toBe("0");
  });

  it("время: 119.8 с — «2:00», не «1:60»", () => {
    expect(formatTime(119.8, 1)).toBe("2:00");
    expect(formatTime(59.96, 0.1)).toBe("1:00.0");
    expect(formatTime(61.25, 0.1)).toBe("1:01.3");
    expect(formatTime(-3.4, 1)).toBe("−3");
  });

  it("щелчок по профилю ставит курсор", () => {
    const f = flight(true);
    useBb.getState().open(f, { label: "test" });
    const { container } = render(<FlightMap flight={f} />);
    const canvas = container.querySelector(".bb-profile canvas") as HTMLCanvasElement;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 92, right: 600, bottom: 92, x: 0, y: 0, toJSON() {} });
    canvas.setPointerCapture = () => undefined;
    // середина области графика: 44 + (600 − 52) / 2
    fireEvent.pointerDown(canvas, { clientX: 44 + 274, clientY: 40, pointerId: 1 });
    expect(useBb.getState().cursor).toBeCloseTo(10, 1);
  });
});
