import { describe, expect, it } from "vitest";
import { RECEIVERS, receiverSilentHint, receiverTitle, receiverWiring } from "./labels";

describe("приёмники", () => {
  it("GHST есть в списке, с проводкой на RX и своей подсказкой", () => {
    expect(RECEIVERS.map((r) => r.id)).toEqual(["IBUS", "SBUS", "CRSF", "GHST"]);
    expect(receiverTitle("GHST")).toBe("GHST / Ghost");
    expect(receiverWiring("GHST", "PA10", "PA9")).toContain("PA10");
    expect(receiverWiring("GHST", "PA10", "PA9")).not.toContain("PA9");
    expect(receiverSilentHint("GHST")).toContain("Ghost");
  });
});
