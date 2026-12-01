// 156 · Управление камерой (прошивка: copter/CameraControl.h).
//
// Провод CC: в камере пять кнопок — резисторы на землю, подтянутые
// внутренним резистором к опорному напряжению; полётник «нажимает» ШИМ-ом:
// U = Vref·Rкнопки/(Rкнопки + Rвнутр). Настройки camera_control_* — как в BF.
// RunCam Device по UART: режимы CAMERA CONTROL 1–3 и меню камеры стиками.
// Ответ платы "@camera {cc, key, uart, state, ver, features, menu}".

import { N_ } from "../i18n";
import type { CopterBoard } from "./copterParams";

export const CAMERA_KEYS = ["ENTER", "LEFT", "UP", "RIGHT", "DOWN"] as const;
export type CameraKey = (typeof CAMERA_KEYS)[number];

export const MCU_VOLTS = 3.3;
export const BUTTON_RES_DEFAULT = "450,270,150,68,0";

/** Настройки вкладки «Видео», которые рисует карточка камеры. */
export const CAMERA_PARAMS = [
  "camera_control_mode",
  "camera_control_ref_voltage",
  "camera_control_key_delay",
  "camera_control_internal_resistance",
  "camera_control_button_resistance",
  "camera_control_inverted",
  "rcdevice_init_dev_attempts",
  "rcdevice_init_dev_attempt_interval",
];

export interface CameraPwm {
  refVoltage: number; // ×10 мВ
  internalResistance: number; // ×100 Ом
  buttonResistance: number[]; // ×100 Ом, по CAMERA_KEYS
  inverted: boolean;
  keyDelayMs: number;
}

/** "a,b,c,d,e" (0..9999) → числа; не так написано — null (как в прошивке). */
export function parseResistances(text: string): number[] | null {
  const parts = (text.trim() || BUTTON_RES_DEFAULT).split(",").map((s) => s.trim());
  if (parts.length !== 5) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const v = Number(p);
    if (v > 9999) return null;
    out.push(v);
  }
  return out;
}

export function cameraPwm(b: CopterBoard): CameraPwm {
  const v = (name: string, def: number) => {
    const n = Number(b.params[name]?.value);
    return Number.isFinite(n) ? n : def;
  };
  return {
    refVoltage: v("camera_control_ref_voltage", 330),
    internalResistance: v("camera_control_internal_resistance", 470),
    buttonResistance: parseResistances(String(b.params.camera_control_button_resistance?.value ?? "")) ?? parseResistances(BUTTON_RES_DEFAULT)!,
    inverted: String(b.params.camera_control_inverted?.value ?? "OFF").toUpperCase() === "ON",
    keyDelayMs: v("camera_control_key_delay", 180),
  };
}

/** Напряжение на входе камеры, В: кнопка i нажата (null — покой). */
export function keyVolts(c: CameraPwm, key: number | null): number {
  const vref = c.refVoltage / 100;
  if (key === null) return vref;
  const rb = c.buttonResistance[key] ?? 0;
  const total = rb + c.internalResistance;
  return total > 0 ? (vref * rb) / total : 0;
}

/** Скважность ШИМ 0..1 (с инверсией), как dutyForVolts в прошивке. */
export function dutyFor(c: CameraPwm, volts: number): number {
  const d = Math.min(1, Math.max(0, volts / MCU_VOLTS));
  return c.inverted ? 1 - d : d;
}

/** Две кнопки ближе 0.15 В — камера может их путать (АЦП камеры шумит). */
export function closeKeys(c: CameraPwm, margin = 0.15): [string, string] | null {
  const levels: { k: string; v: number }[] = [...CAMERA_KEYS.map((k, i) => ({ k: k as string, v: keyVolts(c, i) })), { k: "idle", v: keyVolts(c, null) }];
  levels.sort((a, b) => a.v - b.v);
  for (let i = 1; i < levels.length; i++) if (levels[i].v - levels[i - 1].v < margin) return [levels[i - 1].k, levels[i].k];
  return null;
}

// ---------------- RunCam Device ----------------

export interface CameraState {
  cc: boolean;
  key: string;
  uart: boolean;
  state: "OFF" | "PROBING" | "READY" | "NOT_FOUND";
  ver: number;
  features: number;
  menu: boolean;
}

export function parseCameraMsg(data: unknown): CameraState {
  const d = (data ?? {}) as Record<string, unknown>;
  const state = String(d.state ?? "OFF");
  return {
    cc: !!d.cc,
    key: String(d.key ?? "NONE"),
    uart: !!d.uart,
    state: (["OFF", "PROBING", "READY", "NOT_FOUND"].includes(state) ? state : "OFF") as CameraState["state"],
    ver: Number(d.ver ?? 0),
    features: Number(d.features ?? 0),
    menu: !!d.menu,
  };
}

/** Кнопки камеры RunCam: команда платы, бит features, подпись. */
export const RUNCAM_OPS: { cmd: string; bit: number; title: string; box?: number }[] = [
  { cmd: "wifi", bit: 1 << 1, title: N_("Wi-Fi"), box: 32 },
  { cmd: "power", bit: 1 << 0, title: N_("Питание / запись"), box: 33 },
  { cmd: "mode", bit: 1 << 2, title: N_("Режим"), box: 34 },
  { cmd: "rec", bit: 1 << 6, title: N_("Начать запись") },
  { cmd: "stop", bit: 1 << 7, title: N_("Остановить запись") },
];
export const FEATURE_5KEY = 1 << 3;

export function runcamOps(s: CameraState | null) {
  return RUNCAM_OPS.filter((o) => s && s.state === "READY" && (s.features & o.bit) !== 0);
}

// ---------------- жесты стиков (Mode 2: левый — газ/рыск, правый — тангаж/крен) ----------------

/** Положение стика: x −1…1 (влево…вправо), y −1…1 (вниз…вверх). */
export interface StickPose {
  left: [number, number];
  right: [number, number];
}

export interface Gesture {
  id: string;
  title: string;
  pose: StickPose;
}


/** Провод CC: жесты как в прошивке (PwmKeys::gesture), только без ARM. */
export const CC_GESTURES: Gesture[] = [
  { id: "enter", title: N_("ENTER"), pose: { left: [1, 0], right: [0, 0] } },
  { id: "left", title: N_("LEFT"), pose: { left: [0, 0], right: [-1, 0] } },
  { id: "right", title: N_("RIGHT"), pose: { left: [0, 0], right: [1, 0] } },
  { id: "up", title: N_("UP"), pose: { left: [0, 0], right: [0, 1] } },
  { id: "down", title: N_("DOWN"), pose: { left: [0, 0], right: [0, -1] } },
  { id: "menu", title: N_("UP 2 с — меню"), pose: { left: [0, -1], right: [0, 1] } },
];

/** RunCam по UART: открыть меню, кнопки в меню, закрыть. */
export const RUNCAM_GESTURES: Gesture[] = [
  { id: "open", title: N_("Открыть меню / SET"), pose: { left: [1, 0], right: [0, 0] } },
  { id: "arrows", title: N_("Стрелки — правый стик"), pose: { left: [0, 0], right: [0, 0] } },
  { id: "close", title: N_("Закрыть меню"), pose: { left: [-1, 0], right: [0, 0] } },
];
