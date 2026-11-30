import { describe, expect, it } from "vitest";
import { EscInfo, escChip, escFirmware, escMismatch, escTarget } from "./escPassthrough";

const esc = (o: Partial<EscInfo>): EscInfo => ({
  index: 0, ok: true, signature: 0xe8b2, mode: 1, main: 0, sub: 21, layout_rev: 208,
  layout: "#G_H_30#", mcu: "#BLHELI$EFM8B21#", name: "Bluejay", ...o,
});

describe("ESC passthrough (094)", () => {
  it("Bluejay, BLHeli_S, ARM и молчащий регулятор — словами", () => {
    expect(escFirmware(esc({}))).toBe("Bluejay 0.21");
    expect(escChip(esc({}))).toBe("EFM8BB2");
    expect(escTarget(esc({}))).toBe("G_H_30");
    expect(escFirmware(esc({ main: 16, sub: 7, layout_rev: 33, name: null }))).toBe("BLHeli_S 16.7");
    expect(escFirmware(esc({ mode: 4, signature: 0x1f06, main: null, sub: null }))).toBe("BLHeli_32 / AM32");
    expect(escChip(esc({ signature: 0x1f06 }))).toBe("0x1F06");
    expect(escFirmware(esc({ ok: false }))).toBe("");
  });

  it("разные прошивки на моторах — заметно", () => {
    const same = { count: 2, escs: [esc({}), esc({ index: 1 })] };
    expect(escMismatch(same)).toBe(false);
    expect(escMismatch({ count: 3, escs: [...same.escs, esc({ index: 2, main: 16, sub: 7, layout_rev: 33, name: null })] })).toBe(true);
    expect(escMismatch({ count: 2, escs: [esc({}), esc({ index: 1, ok: false })] })).toBe(false);
  });
});
