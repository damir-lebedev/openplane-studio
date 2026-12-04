import * as THREE from "three";
import { describe, expect, it } from "vitest";

import {
  applyEnds,
  bindingKeys,
  clearEnds,
  crashText,
  defaultRadioMap,
  extendEnds,
  gamepadChannels,
  gamepadKnobs,
  gamepadToggles,
  knobStart,
  lastEvent,
  simEvent,
  hudMode,
  keyboardChannels,
  keyboardStep,
  keyboardToggle,
  modeOf,
  nedToScene,
  padKind,
  pressedEdges,
  quatToScene,
  radioChannels,
  rcCommand,
  switchPosition,
} from "./sim";

const pad = (axes: number[], pressed: number[] = []) => ({
  axes,
  buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })),
});

describe("каналы пульта для симулятора", () => {
  it("пульт-джойстик: ось k — канал k, реверс и кнопка вместо оси", () => {
    const map = defaultRadioMap();
    map[1] = { kind: "axis", index: 1, invert: true };
    map[5] = { kind: "button", index: 3, invert: false };
    const ch = radioChannels(pad([1, 0.5, -1, 0, 1, -1, 0, 1], [3]), map);
    expect(ch.slice(0, 8)).toEqual([2000, 1250, 1000, 1500, 2000, 2000, 1500, 2000]);
    expect(ch[8]).toBe(1500); // крутилка без источника — середина
  });

  it("пульт и геймпад различаются по имени и раскладке", () => {
    expect(padKind({ id: "Xbox 360 Controller (XInput STANDARD GAMEPAD)", mapping: "standard" })).toBe("gamepad");
    expect(padKind({ id: "RadioMaster TX12 Joystick (Vendor: 1209 Product: 4f54)", mapping: "" })).toBe("radio");
  });

  it("геймпад Mode 2: левый стик — газ и рысканье, A — ARM, кнопки — режимы", () => {
    let t = { arm: false, mode: "ANGLE" as const, swB: false, swD: false } as Parameters<typeof gamepadToggles>[0];
    t = gamepadToggles(t, pressedEdges([true, false, false, true], [false, false, false, false]));
    expect(t).toEqual({ arm: true, mode: "ALTHOLD", swB: false, swD: false });
    const ch = gamepadChannels(pad([0.03, 1, 0.5, -1]), t);
    expect(ch[2]).toBe(1000); // стик газа вниз
    expect(ch[3]).toBe(1500); // мёртвая зона рысканья
    expect(ch[0]).toBeGreaterThan(1700);
    expect(ch[1]).toBe(2000); // правый стик от себя — тангаж вперёд
    expect(ch[4]).toBe(2000);
    expect(modeOf(ch[6])).toBe("ALTHOLD");
  });

  it("клавиатура: газ держится, ARM сбрасывает газ, стрелки к центру", () => {
    let k = { throttle: 0.4, toggles: { arm: false, mode: "ANGLE" as const, swB: false, swD: false }, knobs: [0, 0] } as Parameters<typeof keyboardStep>[0];
    k = keyboardToggle(k, "Space");
    expect(k.toggles.arm).toBe(true);
    expect(k.throttle).toBe(0);
    k = keyboardStep(k, new Set(["KeyW"]), 1);
    expect(k.throttle).toBeCloseTo(0.5);
    const ch = keyboardChannels(k, new Set(["ArrowUp"]));
    expect(ch[2]).toBe(1500);
    expect(ch[1]).toBe(1800);
    expect(keyboardChannels(k, new Set())[1]).toBe(1500);
    expect(rcCommand([1500, 1000.4])).toBe("sim rc 1500,1000");
  });

  it("клавиатура: Shift — полный ход, B/N — SwB/SwD, [ ] ; ' — крутилки", () => {
    let k = { throttle: 0, toggles: { arm: false, mode: "ALTHOLD" as const, swB: false, swD: false }, knobs: [0, 0] } as Parameters<typeof keyboardStep>[0];
    expect(keyboardChannels(k, new Set(["ArrowRight"]))[0]).toBe(1800);
    expect(keyboardChannels(k, new Set(["ArrowRight", "ShiftLeft"]))[0]).toBe(2000);
    expect(keyboardChannels(k, new Set(["KeyD", "ShiftRight"]))[3]).toBe(2000);
    expect(keyboardChannels(k, new Set(["ArrowDown", "ShiftLeft"]))[1]).toBe(1000);
    k = keyboardToggle(k, "KeyB");
    k = keyboardToggle(k, "KeyN");
    let ch = keyboardChannels(k, new Set());
    expect([ch[5], ch[7]]).toEqual([2000, 2000]);
    k = keyboardToggle(k, "KeyN");
    expect(keyboardChannels(k, new Set())[7]).toBe(1000);
    // крутилки: полный ход за 2 с, держатся
    k = keyboardStep(k, new Set(["BracketRight", "Semicolon"]), 0.5);
    ch = keyboardChannels(k, new Set());
    expect(ch[8]).toBe(1750);
    expect(ch[9]).toBe(1250);
    k = keyboardStep(k, new Set(["BracketRight"]), 5);
    expect(keyboardChannels(k, new Set())[8]).toBe(2000);
  });

  it("геймпад: LB/RB — SwB/SwD, крестовина — крутилки", () => {
    let t = { arm: false, mode: "ALTHOLD" as const, swB: false, swD: false } as Parameters<typeof gamepadToggles>[0];
    t = gamepadToggles(t, [4, 5]);
    expect([t.swB, t.swD]).toEqual([true, true]);
    const knobs = gamepadKnobs([0, 0], pad([0, 0, 0, 0], [15, 13]), 0.5);
    expect(knobs).toEqual([0.5, -0.5]);
    const ch = gamepadChannels(pad([0, 0, 0, 0]), t, knobs);
    expect([ch[5], ch[7], ch[8], ch[9]]).toEqual([2000, 2000, 1750, 1250]);
  });

  it("крутилки с начала: предел газа открыт, закрылки убраны, прочее — середина", () => {
    expect(
      knobStart([
        { kind: "knob", channel: "VRA", knob: "FLAPS" },
        { kind: "knob", channel: "VRB", knob: "THROTTLE_LIMIT" },
      ]),
    ).toEqual([-1, 1]);
    expect(knobStart([{ kind: "knob", channel: "VRB", knob: "MAX_BANK" }])).toEqual([0, 0]);
    expect(knobStart(undefined)).toEqual([0, 0]);
  });

  it("калибровка концов: пульт не доходит до ±1 — после калибровки всё равно 1000..2000", () => {
    const map = defaultRadioMap();
    expect(radioChannels(pad([0, 0, -0.8, 0]), map)[2]).toBe(1100); // газ «внизу» — не 1000
    let ends = extendEnds([], [0, 0, -0.8, 0.1]);
    ends = extendEnds(ends, [0, 0, 0.9, 0.2]);
    const cal = applyEnds(map, ends);
    expect(cal[2]).toMatchObject({ lo: -0.8, hi: 0.9 });
    expect(cal[3].lo).toBeUndefined(); // ось почти не двигали — концы не трогаем
    expect(radioChannels(pad([0, 0, -0.8, 0]), cal)[2]).toBe(1000);
    expect(radioChannels(pad([0, 0, 0.9, 0]), cal)[2]).toBe(2000);
    expect(radioChannels(pad([0, 0, 0.05, 0]), cal)[2]).toBe(1500);
    expect(clearEnds(cal)[2]).toEqual({ kind: "axis", index: 2, invert: false });
  });

  it("клавиши тумблеров — по привязкам борта", () => {
    const keys = bindingKeys(
      [
        { kind: "modes", channel: "SWC", modes: ["MODE_MANUAL", "MODE_STABILIZE", "MODE_AUTO_TAKEOFF"] },
        { kind: "feature", channel: "SWD", feature: "MOTOR_REVERSE" },
        { kind: "knob", channel: "VRB", knob: "THROTTLE_LIMIT" },
      ],
      "keyboard",
    );
    expect(keys.map((k) => k.key)).toEqual(["1/2/3", "N", "; '"]);
    expect(keys[0].what).toBe("Ручной / Стабилизация / Автовзлёт с полосы");
    expect(keys[0].channel).toBe("SwC");
    expect(bindingKeys(undefined, "gamepad")).toEqual([]);
  });
});

describe("события прошивки в HUD", () => {
  it("отказ ARM — без хвоста про тумблер, автовзлёт — как есть", () => {
    expect(simEvent("ArmingManager: ARM отклонён — нет калибровки шасси (горизонт и стоянка) (выключите тумблер ARM и попробуйте снова)")).toEqual({
      text: "ARM отклонён: нет калибровки шасси (горизонт и стоянка)",
      warn: true,
    });
    expect(simEvent("Автовзлёт: скорость — отрыв")).toEqual({ text: "Автовзлёт: скорость — отрыв", warn: false });
    expect(simEvent("Автовзлёт ПРЕРВАН: крен")?.warn).toBe(true);
    expect(simEvent("ArmingManager: ARM")).toBeNull();
    expect(lastEvent(["Автовзлёт: набор высоты", "IMU ok", "x"])?.text).toBe("Автовзлёт: набор высоты");
    expect(lastEvent(["IMU ok"])).toBeNull();
  });
});

describe("сцена симулятора", () => {
  it("NED → three: север вглубь (−z), восток вправо, вверх — +y", () => {
    expect(nedToScene([10, 2, -5])).toEqual([2, 5, -10]);
  });

  it("кватернион: нос модели (−z) смотрит туда же, куда нос рамы в NED", () => {
    // рысканье 90° (нос на восток), затем тангаж 20° вверх
    const yaw = Math.PI / 4, pitch = (20 * Math.PI) / 360;
    const qYaw = [Math.cos(yaw), 0, 0, Math.sin(yaw)];
    const qPitch = [Math.cos(pitch), 0, Math.sin(pitch), 0];
    const mul = (a: number[], b: number[]) => [
      a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
      a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
      a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
      a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
    ];
    const q = mul(qYaw, qPitch);
    const [x, y, z, w] = quatToScene(q);
    const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(x, y, z, w));
    // на восток (+x) и вверх (+y) на 20°
    expect(nose.x).toBeCloseTo(Math.cos((20 * Math.PI) / 180), 5);
    expect(nose.y).toBeCloseTo(Math.sin((20 * Math.PI) / 180), 5);
    expect(nose.z).toBeCloseTo(0, 5);
    // правый борт после рысканья 90° — на юг (+z)
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion(x, y, z, w));
    expect(right.z).toBeCloseTo(1, 5);
  });
});

describe("самолёт в симуляторе", () => {
  it("1/2/3 клавиатуры — SwC вверх/середина/вниз (режимы решают привязки самолёта)", () => {
    let k = { throttle: 0, toggles: { arm: false, mode: "ALTHOLD" as const, swB: false, swD: false }, knobs: [0, 0] } as Parameters<typeof keyboardToggle>[0];
    expect(switchPosition(keyboardChannels(k, new Set())[6])).toBe(2);
    k = keyboardToggle(k, "Digit1");
    expect(switchPosition(keyboardChannels(k, new Set())[6])).toBe(1);
    k = keyboardToggle(k, "Digit3");
    expect(switchPosition(keyboardChannels(k, new Set())[6])).toBe(3);
  });

  it("режим в HUD: самолёт присылает свой, коптер — по каналу 7 или живому кадру", () => {
    expect(hudMode({ mode: "FAILSAFE_RTH" }, "ANGLE", 1000)).toBe("FAILSAFE_RTH");
    expect(hudMode({}, "HORIZON", 1000)).toBe("HORIZON");
    expect(hudMode(null, undefined, 2000)).toBe("ACRO");
  });

  it("кватернион самолёта (крен, тангаж, курс как в src/sitl_plane) ложится в сцену", () => {
    // как sendSimFrame(): ZYX из крена φ, тангажа θ, курса ψ
    const euler = (roll: number, pitch: number, heading: number) => {
      const [f, t, p] = [roll / 2, pitch / 2, heading / 2];
      return [
        Math.cos(f) * Math.cos(t) * Math.cos(p) + Math.sin(f) * Math.sin(t) * Math.sin(p),
        Math.sin(f) * Math.cos(t) * Math.cos(p) - Math.cos(f) * Math.sin(t) * Math.sin(p),
        Math.cos(f) * Math.sin(t) * Math.cos(p) + Math.sin(f) * Math.cos(t) * Math.sin(p),
        Math.cos(f) * Math.cos(t) * Math.sin(p) - Math.sin(f) * Math.sin(t) * Math.cos(p),
      ];
    };
    const toScene = (q: number[]) => {
      const [x, y, z, w] = quatToScene(q);
      return new THREE.Quaternion(x, y, z, w);
    };
    // крен 30° вправо: правое крыло (+x) уходит вниз
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(toScene(euler(Math.PI / 6, 0, 0)));
    expect(right.y).toBeCloseTo(-0.5, 5);
    // тангаж 20° вверх: нос (−z) поднимается
    const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(toScene(euler(0, (20 * Math.PI) / 180, 0)));
    expect(nose.y).toBeCloseTo(Math.sin((20 * Math.PI) / 180), 5);
    // курс 90° (восток): нос смотрит на +x сцены
    const east = new THREE.Vector3(0, 0, -1).applyQuaternion(toScene(euler(0, 0, Math.PI / 2)));
    expect(east.x).toBeCloseTo(1, 5);
  });
});

describe("авария самолёта (P79)", () => {
  it("причина — по коду из кадра @sim, с числом", () => {
    expect(crashText("bank", 129.7)).toBe("Авария: крыло в землю (крен 130°)");
    expect(crashText("hard", -4.26)).toBe("Авария: жёсткое касание, 4.3 м/с вниз");
    expect(crashText("prop", 12)).toBe("Авария: винт в землю");
    expect(crashText("nose", -15)).toBe("Авария: носом в землю (тангаж −15°)");
    expect(crashText("что-то новое", undefined)).toBe("Авария");
  });
});
