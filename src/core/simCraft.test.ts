import { describe, expect, it } from "vitest";

import type { CopterProject } from "./copter";
import type { PlaneProject } from "./project";
import { buildState, pickCraft, planeDirKey, simCrafts } from "./simCraft";

const plane = (id: string, name: string) => ({ id, name, board: "matek-h743", airframe: { template: "astro-cargo" } }) as unknown as PlaneProject;
const copter = (id: string, name: string) => ({ id, name, board: "matek-h743-quad", vehicle: "copter" }) as unknown as CopterProject;

describe("борт симулятора из ангара (P83)", () => {
  const crafts = simCrafts([plane("p1", "Astro"), plane("p2", "Крыло")], [copter("c1", "Семидюймовый")]);

  it("каталог: самолёты и коптеры с типом сборки", () => {
    expect(crafts.map((c) => [c.id, c.vehicle])).toEqual([
      ["p1", "plane"],
      ["p2", "plane"],
      ["c1", "copter"],
    ]);
    expect(crafts[0].template).toBe("astro-cargo");
    expect(crafts[2].template).toBeUndefined();
  });

  it("по умолчанию — запомненный, иначе текущий самолёт, иначе коптер", () => {
    expect(pickCraft(crafts, "p2", "p1", "c1")).toBe("p2");
    expect(pickCraft(crafts, "удалён", "p1", "c1")).toBe("p1");
    expect(pickCraft(crafts, null, null, "c1")).toBe("c1");
    expect(pickCraft(crafts, null, null, null)).toBe("p1");
    // «без ангара» — выбор пользователя, его не перебиваем
    expect(pickCraft(crafts, "", "p1", "c1")).toBe("");
    expect(pickCraft([], null, "p1", null)).toBe("");
  });

  it("устаревшая сборка: plane.json менялся после сборки", () => {
    expect(buildState(null, null, "h1")).toBe("missing");
    expect(buildState("program.exe", "h1", "h1")).toBe("ready");
    expect(buildState("program.exe", "h0", "h1")).toBe("stale");
    // старая сборка без метки — тоже пересобрать
    expect(buildState("program.exe", null, "h1")).toBe("stale");
    // хэш ещё считается или коптер — запуску не мешаем
    expect(buildState("program.exe", null, null)).toBe("ready");
  });

  it("копия для сборки — своя у каждого самолёта", () => {
    expect(planeDirKey("p1")).not.toBe(planeDirKey("p2"));
  });
});
