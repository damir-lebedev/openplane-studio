import { describe, expect, it } from "vitest";

import { lightModeText, lightPatternText } from "./lights";
import manifestJson from "./__fixtures__/manifest.json";
import { findBoard, Manifest } from "./manifest";

const manifest = manifestJson as unknown as Manifest;

describe("огни", () => {
  it("режимы и узоры прошивки — словами, незнакомое — как есть", () => {
    expect(lightModeText("STROBE")).toContain("строб");
    expect(lightModeText("STATUS")).toContain("автопилот");
    expect(lightModeText("NEW")).toBe("NEW");
    expect(lightPatternText("FIND_ME")).toBe("«найди меня»");
    expect(lightPatternText("FAILSAFE")).toContain("потеря связи");
    expect(lightPatternText(undefined)).toBe("—");
  });

  it("выход LIGHT — у платы-носителя H743 и ESP32-S3, у Matek нет", () => {
    expect(findBoard(manifest, "stm32h743-devebox")?.outputs.light).toBe(true);
    expect(findBoard(manifest, "esp32-s3")?.outputs.light).toBe(true);
    expect(findBoard(manifest, "matek-h743")?.outputs.light).toBe(false);
  });

  it("функция LIGHTS из прошивки требует выход огней", () => {
    const f = manifest.features.find((x) => x.id === "LIGHTS");
    expect(f?.needs).toEqual(["light"]);
    expect(manifest.params.find((p) => p.name === "LIGHT_MODE")?.options).toContain("STROBE");
  });
});
