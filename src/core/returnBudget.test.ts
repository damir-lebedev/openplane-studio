import { describe, expect, it } from "vitest";

import type { CopterLive } from "../api";
import { budgetBar, reserveClock, reserveOsdText, returnBudgetOf } from "./returnBudget";

const live = (rth: unknown) => ({ rth }) as unknown as CopterLive;

describe("запас до возврата (P17)", () => {
  it("разбирает rth из живого кадра", () => {
    expect(returnBudgetOf(null)).toBeNull();
    expect(returnBudgetOf(live(undefined))).toBeNull();
    expect(returnBudgetOf(live(["OK", 1]))).toBeNull();
    const v = returnBudgetOf(live(["TURN", -40, 61, 342, 7.5, "V", 3.71]));
    expect(v).toEqual({ verdict: "TURN", reserveS: -40, homeS: 61, homeMah: 342, homeSpeed: 7.5, limit: "V", endCell: 3.71 });
    expect(returnBudgetOf(live(["??", 5, 1, 1, 1, "x", 0]))?.verdict).toBe("OK");
    expect(returnBudgetOf(live(["??", 5, 1, 1, 1, "x", 0]))?.limit).toBe("");
  });

  it("мм:сс со знаком, как на OSD", () => {
    expect(reserveClock(200)).toBe("+03:20");
    expect(reserveClock(-40)).toBe("-00:40");
    expect(reserveClock(0)).toBe("+00:00");
    expect(reserveOsdText(null)).toBe("+03:20");
    expect(reserveOsdText(returnBudgetOf(live(["NORET", 0, 0, 0, 0, "", 0])))).toBe("WIND");
  });

  it("полоска батареи: израсходовано + путь + запас + остаток = 1", () => {
    const v = returnBudgetOf(live(["OK", 160, 60, 342, 7.5, "MAH", 0]));
    const b = budgetBar(v, 300, 1300, 5)!;
    expect(b.used).toBeCloseTo(300 / 1300);
    expect(b.home).toBeCloseTo(342 / 1300);
    expect(b.margin).toBeCloseTo(0.05);
    expect(b.used + b.home + b.reserve + b.margin).toBeCloseTo(1);
    // запаса нет — путь съедает остаток, полоска не вылезает за 1
    const late = budgetBar(v, 1100, 1300, 5)!;
    expect(late.reserve).toBe(0);
    expect(late.used + late.home + late.reserve + late.margin).toBeCloseTo(1);
    expect(budgetBar(v, undefined, 1300, 5)).toBeNull();
    expect(budgetBar(v, 300, 0, 5)).toBeNull();
  });
});
