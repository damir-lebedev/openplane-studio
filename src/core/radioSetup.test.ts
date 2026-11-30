import { describe, expect, it } from "vitest";

import { dumpedBoard, param } from "./__fixtures__/copterBoard";
import { radioReady, radioSetupSteps } from "./radioSetup";

const rx = (provider: string, telemetry?: string, halfDuplex?: string) =>
  dumpedBoard([
    param("serialrx_provider", { type: "enum", group: "receiver", scope: "master", options: ["IBUS", "SBUS", "CRSF", "GHST", "FPORT"], value: provider, default: "CRSF" }),
    ...(telemetry ? [param("crsf_telemetry", { type: "enum", group: "receiver", scope: "master", options: ["OFF", "ON"], value: telemetry, default: "ON" })] : []),
    ...(halfDuplex ? [param("serialrx_halfduplex", { type: "enum", group: "receiver", scope: "master", options: ["OFF", "ON"], value: halfDuplex, default: "OFF" })] : []),
  ]);

describe("настройка с пульта (188)", () => {
  it("CRSF и телеметрия — плата готова, остальное на пульте", () => {
    const steps = radioSetupSteps(rx("CRSF", "ON"));
    expect(steps.map((s) => [s.key, s.ok])).toEqual([
      ["crsf", true],
      ["telemetry", true],
      ["lua", null],
      ["menu", null],
    ]);
    expect(radioReady(rx("CRSF", "ON"))).toBe(true);
  });

  it("телеметрия выключена — кнопка включить; SBUS — без кнопки", () => {
    const off = radioSetupSteps(rx("CRSF", "OFF"));
    expect(off[1].ok).toBe(false);
    expect(off[1].fix).toMatchObject({ name: "crsf_telemetry", value: "ON" });
    const sbus = radioSetupSteps(rx("SBUS", "ON"));
    expect(sbus[0].ok).toBe(false);
    expect(sbus[0].fix).toBeUndefined();
    expect(radioReady(rx("SBUS", "ON"))).toBe(false);
  });

  it("GHST (115b): только одним проводом — иначе кнопка полудуплекса", () => {
    const two = radioSetupSteps(rx("GHST", "ON", "OFF"));
    expect(two[0].ok).toBe(false);
    expect(two[0].fix).toMatchObject({ name: "serialrx_halfduplex", value: "ON" });
    expect(radioReady(rx("GHST", "ON", "ON"))).toBe(true);
    expect(radioSetupSteps(rx("GHST", "ON", "ON"))[0].fix).toBeUndefined();
  });

  it("FPort (115b): одним проводом — готово и без crsf_telemetry; двумя — кнопка полудуплекса", () => {
    const one = radioSetupSteps(rx("FPORT", "OFF", "ON"));
    expect(one[0].ok).toBe(true);
    expect(one[1].ok).toBe(true);   // ответ у FPort идёт всегда
    expect(radioReady(rx("FPORT", "OFF", "ON"))).toBe(true);
    const two = radioSetupSteps(rx("FPORT", "ON", "OFF"));
    expect(two[0].ok).toBe(false);
    expect(two[0].fix).toMatchObject({ name: "serialrx_halfduplex", value: "ON" });
  });
});
