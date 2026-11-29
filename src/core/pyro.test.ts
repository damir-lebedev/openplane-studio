import { describe, expect, it } from "vitest";

import { pyroRuleText, pyroStateText } from "./pyro";
import manifestJson from "./__fixtures__/manifest.json";
import { findBoard, Manifest } from "./manifest";

const manifest = manifestJson as unknown as Manifest;

describe("запал", () => {
  it("состояния прошивки — словами, незнакомое — как есть", () => {
    expect(pyroStateText("hold", 1500)).toBe("тумблер держат — ещё 1,5 с");
    expect(pyroStateText("spent")).toContain("заблокирован");
    expect(pyroStateText("safe")).toContain("опустить");
    expect(pyroStateText("NEW")).toBe("NEW");
    expect(pyroStateText(undefined)).toBe("—");
  });

  it("правило срабатывания: ARM, удержание, failsafe", () => {
    expect(pyroRuleText(1000, 1000, true, 0)).toBe("Импульс 1 с, если держать тумблер 1 с в ARM. При потере связи не срабатывает.");
    expect(pyroRuleText(500, 2000, false, 5000)).toContain("(и без ARM)");
    expect(pyroRuleText(500, 2000, false, 5000)).toContain("дольше 5 с — сработает сам");
  });

  it("выход PYRO — только у платы-носителя H743; функция PYRO требует его", () => {
    expect(findBoard(manifest, "stm32h743-devebox")?.outputs.pyro).toBe(true);
    expect(findBoard(manifest, "esp32-s3")?.outputs.pyro).toBe(false);
    expect(findBoard(manifest, "matek-h743")?.outputs.pyro).toBe(false);
    expect(manifest.features.find((x) => x.id === "PYRO")?.needs).toEqual(["pyro"]);
    const pulse = manifest.params.find((p) => p.name === "PYRO_PULSE_MS");
    expect(pulse?.range).toEqual([50, 5000]);
  });
});
