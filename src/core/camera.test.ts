import { describe, expect, it } from "vitest";

import { cameraPwm, closeKeys, dutyFor, keyVolts, parseCameraMsg, parseResistances, runcamOps } from "./camera";
import type { CopterBoard } from "./copterParams";

function board(params: Record<string, string | number>): CopterBoard {
  const p: CopterBoard["params"] = {};
  for (const [name, value] of Object.entries(params)) p[name] = { name, value } as CopterBoard["params"][string];
  return { params: p } as CopterBoard;
}

describe("камера (156)", () => {
  it("резисторы кнопок — как пишет прошивка", () => {
    expect(parseResistances("")).toEqual([450, 270, 150, 68, 0]);
    expect(parseResistances("100, 200,300,400,0")).toEqual([100, 200, 300, 400, 0]);
    expect(parseResistances("1,2,3,4")).toBeNull();
    expect(parseResistances("1,2,3,4,10000")).toBeNull();
    expect(parseResistances("1,2,x,4,5")).toBeNull();
  });

  it("напряжения и скважность — как в прошивке (CameraControl.h)", () => {
    const c = cameraPwm(board({}));
    expect(keyVolts(c, 0)).toBeCloseTo(1.614, 3); // ENTER: 3.3 · 45 / 92
    expect(keyVolts(c, 1)).toBeCloseTo(1.204, 3); // LEFT
    expect(keyVolts(c, 4)).toBe(0);
    expect(keyVolts(c, null)).toBeCloseTo(3.3);
    expect(dutyFor(c, 3.3)).toBe(1);
    const inv = cameraPwm(board({ camera_control_inverted: "ON", camera_control_ref_voltage: 300 }));
    expect(dutyFor(inv, keyVolts(inv, null))).toBeCloseTo(1 - 3 / 3.3);
    expect(closeKeys(c)).toBeNull();
    expect(closeKeys(cameraPwm(board({ camera_control_button_resistance: "450,440,150,68,0" })))).toEqual(["LEFT", "ENTER"]);
  });

  it("ответ @camera и кнопки RunCam по features", () => {
    const s = parseCameraMsg({ cc: true, key: "LEFT", uart: true, state: "READY", ver: 1, features: 0x0b, menu: false });
    expect(s.state).toBe("READY");
    expect(runcamOps(s).map((o) => o.cmd)).toEqual(["wifi", "power"]);
    expect(runcamOps({ ...s, state: "PROBING" })).toEqual([]);
    expect(parseCameraMsg({ state: "???" }).state).toBe("OFF");
  });
});
