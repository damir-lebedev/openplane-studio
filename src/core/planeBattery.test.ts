import { describe, expect, it } from "vitest";

import manifestJson from "./__fixtures__/manifest.json";
import { Manifest } from "./manifest";
import { setParamValue } from "./params";
import {
  alarmLevel,
  alarmsProblem,
  batteryAlarms,
  batteryCal,
  boardCells,
  cellScale,
  fitAmpsOffset,
  fitAmpsPerVolt,
  fitVoltTrim,
  lipoCells,
  projectAmps,
  projectVolts,
} from "./planeBattery";
import { importFromFirmware } from "./project";

const manifest = manifestJson as unknown as Manifest;

describe("батарея самолёта", () => {
  it("поправки — из проекта, по умолчанию 1 и без датчика тока", () => {
    const p = importFromFirmware(manifest, "Тест", "stm32h743-devebox");
    expect(batteryCal(manifest, p)).toEqual({ trim: 1, ampsPerVolt: 0, offsetV: 0 });
    setParamValue(manifest, p, "BATT_VOLT_TRIM", 1.0213);
    setParamValue(manifest, p, "BATT_AMPS_PER_VOLT", 40);
    setParamValue(manifest, p, "BATT_AMPS_OFFSET_V", 0.5);
    const cal = batteryCal(manifest, p);
    expect(cal).toEqual({ trim: 1.0213, ampsPerVolt: 40, offsetV: 0.5 });
    expect(projectVolts(12, cal)).toBeCloseTo(12.2556, 3);
    expect(projectAmps(1.0, cal)).toBeCloseTo(20, 5);
    expect(projectAmps(0.3, cal)).toBe(0);
    expect(projectAmps(1.0, { ...cal, ampsPerVolt: 0 })).toBeNull();
  });

  it("множитель под мультиметр и отказ, если расхождение не похоже на поправку", () => {
    expect(fitVoltTrim(12.3, 12.56)).toEqual({ ok: true, value: 1.0211 });
    expect(fitVoltTrim(12.3, 0)).toMatchObject({ ok: false });
    expect(fitVoltTrim(0.1, 12.5)).toMatchObject({ ok: false, why: expect.stringContaining("B1") });
    expect(fitVoltTrim(8, 12.5)).toMatchObject({ ok: false, why: expect.stringContaining("делитель") });
  });

  it("ноль и масштаб датчика тока", () => {
    expect(fitAmpsOffset(0.4996)).toEqual({ ok: true, value: 0.5 });
    expect(fitAmpsOffset(5)).toMatchObject({ ok: false });
    expect(fitAmpsPerVolt(0.75, 0.5, 10)).toEqual({ ok: true, value: 40 });
    expect(fitAmpsPerVolt(0.51, 0.5, 10)).toMatchObject({ ok: false, why: expect.stringContaining("нагрузку") });
    expect(fitAmpsPerVolt(0.53, 0.5, 20)).toMatchObject({ ok: false, why: expect.stringContaining("CURR") });
    expect(fitAmpsPerVolt(0.75, 0.5, 0)).toMatchObject({ ok: false });
  });

  it("банки LiPo по напряжению", () => {
    expect(lipoCells(12.6)).toBe(3);
    expect(lipoCells(16.4)).toBe(4);
    expect(lipoCells(11.1)).toBe(3);
    expect(lipoCells(0.2)).toBeNull();
  });
});

describe("низкая батарея самолёта", () => {
  it("пороги из проекта: по умолчанию 3,5 / 3,3 В, RTH, банки сами", () => {
    const p = importFromFirmware(manifest, "Тест", "stm32h743-devebox");
    expect(batteryAlarms(manifest, p)).toEqual({ cells: 0, warn: 3.5, crit: 3.3, action: "RTH" });
    setParamValue(manifest, p, "BATT_WARN_CELL_V", 3.6);
    setParamValue(manifest, p, "BATT_CRIT_ACTION", "LAND");
    setParamValue(manifest, p, "BATT_CELLS", 4);
    expect(batteryAlarms(manifest, p)).toEqual({ cells: 4, warn: 3.6, crit: 3.3, action: "LAND" });
  });

  it("банки — как на плате, уровень и шкала", () => {
    expect(boardCells(12.6)).toBe(3);
    expect(boardCells(16.8)).toBe(4);
    expect(boardCells(13.2)).toBe(4);
    expect(boardCells(4.35)).toBe(1);
    expect(boardCells(1)).toBe(0);
    expect(boardCells(12.6, 4)).toBe(4);
    const a = { cells: 0, warn: 3.5, crit: 3.3, action: "RTH" as const };
    expect(alarmLevel(3.8, a)).toBe("OK");
    expect(alarmLevel(3.45, a)).toBe("WARN");
    expect(alarmLevel(3.2, a)).toBe("CRIT");
    expect(alarmLevel(3.2, { ...a, crit: 0 })).toBe("WARN");
    expect(cellScale(3.0)).toBe(0);
    expect(cellScale(3.6)).toBeCloseTo(0.5, 5);
    expect(cellScale(5)).toBe(1);
  });

  it("плохие пороги объясняются", () => {
    const a = { cells: 0, warn: 3.5, crit: 3.3, action: "RTH" as const };
    expect(alarmsProblem(a)).toBeNull();
    expect(alarmsProblem({ ...a, crit: 3.6 })).toContain("ниже предупреждения");
    expect(alarmsProblem({ ...a, warn: 0, crit: 0 })).toContain("выключены");
    expect(alarmsProblem({ ...a, crit: 2.9 })).toContain("3,0");
  });
});
