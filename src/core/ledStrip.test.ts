import { describe, expect, it } from "vitest";

import { formatLed, fourArmsPreset, hsvToRgb, ledAt, ledCount, LedState, nextLedIndex, packLed, parseLed, parseLedMsg, previewColor, ringPreset, unpackLed } from "./ledStrip";

const PALETTE: [number, number, number][] = [
  [0, 0, 0], [0, 255, 255], [0, 0, 255], [30, 0, 255], [60, 0, 255], [90, 0, 255], [120, 0, 255], [150, 0, 255],
  [180, 0, 255], [210, 0, 255], [240, 0, 255], [270, 0, 255], [300, 0, 255], [330, 0, 255], [0, 0, 0], [0, 0, 0],
];

function state(leds: string[]): LedState {
  const all = Array.from({ length: 32 }, (_, i) => packLed(parseLed(leds[i] ?? "0,0::C:0")!));
  return parseLedMsg({ leds: all, colors: PALETTE, modes: Array.from({ length: 6 }, () => [1, 11, 2, 13, 10, 3]), special: [6, 10, 1, 0, 0, 2, 3, 6], aux: 0, max: 32 })!;
}

const input = { armed: false, mode: 0, battery: 100, rssi: 100, gps: 2 as const, throttle: 0, warning: "" as const, stick: "" as const };

describe("LED-лента (155)", () => {
  it("строка BF туда и обратно, как в прошивке", () => {
    expect(parseLed("7,0:N:FB:2")).toEqual({ x: 7, y: 0, dirs: ["N"], fn: "F", overlays: ["B"], color: 2 });
    expect(formatLed(parseLed("15,15:ESWD:WIA:13")!)).toBe("15,15:ESWD:AIW:13");
    expect(parseLed("16,0::C:0")).toBeNull();
    expect(parseLed("1,1:Q:C:0")).toBeNull();
    expect(parseLed("1,1::C:16")).toBeNull();
  });

  it("число из @led — как packLed прошивки", () => {
    const c = parseLed("15,15:NESWUD:RTYOBVIW:15")!;
    expect(packLed(c)).toBe(15 | (15 << 4) | (63 << 8) | (6 << 14) | (127 << 17) | (15 << 24));
    expect(unpackLed(packLed(c))).toEqual(c);
    expect(formatLed(unpackLed(packLed(parseLed("7,0:N:FB:2")!)))).toBe("7,0:N:FB:2");
  });

  it("HSV с насыщенностью BF: 255 — белый", () => {
    expect(hsvToRgb([0, 0, 255])).toEqual([255, 0, 0]);
    expect(hsvToRgb([120, 0, 255])).toEqual([0, 255, 0]);
    expect(hsvToRgb([0, 255, 255])).toEqual([255, 255, 255]);
    expect(hsvToRgb([60, 0, 255])).toEqual([255, 255, 0]);
  });

  it("число, следующий номер, клетка", () => {
    const st = state(["1,1::C:2", "0,0::C:0", "3,3::A:0"]);
    expect(ledCount(st.leds)).toBe(3);
    expect(nextLedIndex(st.leds)).toBe(3);
    expect(ledAt(st.leds, 3, 3)).toBe(2);
    expect(ledAt(st.leds, 0, 0)).toBe(-1);
  });

  it("предпросмотр как в прошивке: режим по направлению, ARM, батарея, мигание, тревоги", () => {
    const st = state(["0,0:N:F:0", "1,0::A:0", "2,0::L:0", "3,0::CB:2", "4,0:E:CW:6"]);
    expect(previewColor(st, 0, input, 0)).toEqual(PALETTE[1]);          // ACRO, нос — белый
    expect(previewColor(st, 1, input, 0)).toEqual(PALETTE[6]);          // нет ARM — зелёный
    expect(previewColor(st, 1, { ...input, armed: true }, 0)).toEqual(PALETTE[10]);
    expect(previewColor(st, 2, { ...input, battery: 0 }, 0)).toEqual([0, 0, 255]);
    expect(previewColor(st, 3, input, 0)).toEqual(PALETTE[2]);
    expect(previewColor(st, 3, input, 300)).toEqual(PALETTE[0]);        // фон мигания
    expect(previewColor(st, 4, { ...input, warning: "failsafe" }, 0)).toEqual(PALETTE[9]);
  });

  it("шаблоны: 4 луча и кольцо — разные клетки", () => {
    expect(fourArmsPreset().map(formatLed)).toEqual(["4,4:NW:FI:0", "11,4:NE:FI:0", "11,11:ES:AW:0", "4,11:SW:AW:0"]);
    const ring = ringPreset(12);
    expect(new Set(ring.map((l) => `${l.x},${l.y}`)).size).toBe(12);
    expect(ring.every((l) => l.fn === "R")).toBe(true);
  });
});
