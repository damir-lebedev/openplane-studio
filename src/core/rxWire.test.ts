import { describe, expect, it } from "vitest";
import { rxWire } from "./rxWire";

describe("rxWire", () => {
  it("SBUS — на RX, инвертирован; serialrx_inverted — прямой", () => {
    expect(rxWire("SBUS", false, false)).toMatchObject({ pin: "RX", inverted: true, telemetry: false, twoWires: false });
    const plain = rxWire("SBUS", true, false);
    expect(plain.inverted).toBe(false);
    expect(plain.hint).toBeUndefined();
  });

  it("FPort одним проводом на TX — с телеметрией", () => {
    const w = rxWire("FPORT", true, true);
    expect(w).toMatchObject({ pin: "TX", inverted: false, telemetry: true, twoWires: false });
    expect(w.hint).toBeUndefined();
    expect(rxWire("FPORT", false, false).hint).toMatch(/serialrx_halfduplex/);
    expect(rxWire("FPORT", false, true).hint).toMatch(/serialrx_inverted = ON/);
  });

  it("CRSF — два провода, прямой; через инвертор — по настройке", () => {
    expect(rxWire("CRSF", false, false)).toMatchObject({ pin: "RX", inverted: false, telemetry: true, twoWires: true });
    expect(rxWire("CRSF", true, false).inverted).toBe(true);
    expect(rxWire("CRSF", false, true).twoWires).toBe(false);
  });

  it("SRXL2 (115b) — всегда один провод на TX, телеметрия тем же проводом", () => {
    expect(rxWire("SRXL2", false, false)).toMatchObject({ pin: "TX", inverted: false, telemetry: true, twoWires: false });
    expect(rxWire("SRXL2", false, false).hint).toBeUndefined();
  });

  it("протоколу без ответа полудуплекс не нужен", () => {
    expect(rxWire("IBUS", false, true).hint).toMatch(/RX/);
    expect(rxWire("IBUS", false, false).hint).toBeUndefined();
  });
});
