import { describe, expect, it } from "vitest";
import { RECEIVERS, receiverSilentHint, receiverTitle, receiverWiring } from "./labels";

describe("приёмники", () => {
  it("GHST есть в списке, с проводкой на TX (полудуплекс) или RX и своей подсказкой", () => {
    expect(RECEIVERS.map((r) => r.id)).toEqual(["IBUS", "SBUS", "CRSF", "GHST", "FPORT", "SPEK2048", "SPEK1024", "SRXL2"]);
    expect(receiverTitle("GHST")).toBe("GHST / Ghost");
    expect(receiverWiring("GHST", "PA10", "PA9")).toContain("PA10");
    expect(receiverWiring("GHST", "PA10", "PA9")).toContain("PA9");
    expect(receiverWiring("GHST", "PA10", "PA9")).toContain("serialrx_halfduplex");
    expect(receiverSilentHint("GHST")).toContain("Ghost");
  });

  it("FPort и Spektrum: проводка на RX, у спутника — 3.3 В", () => {
    expect(receiverTitle("FPORT")).toBe("FPort");
    expect(receiverWiring("FPORT", "PA10", "PA9")).toContain("PA10");
    expect(receiverWiring("SPEK2048", "PA10", "PA9")).toContain("3.3");
    expect(receiverWiring("SPEK1024", "PA10", "PA9")).toContain("PA10");
    expect(receiverSilentHint("FPORT")).toContain("F.Port");
    expect(receiverSilentHint("SPEK2048")).toContain("SPEK1024");
  });
});
