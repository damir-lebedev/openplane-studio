// Симулятор (SITL): каналы пульта из того, что есть у пилота, и перевод
// положения модели в сцену three.js.
//
// Каналы — как у прошивки по умолчанию (AETR1234, мкс): 0 крен, 1 тангаж,
// 2 газ, 3 рысканье, 4 ARM (CH5), 5 SwB, 6 режим (CH7: ANGLE / ALTHOLD /
// ACRO), 7 SwD, 8–9 крутилки. Источники:
//   • пульт в режиме USB-джойстика (EdgeTX/OpenTX): ось k — канал k, как
//     в микшере пульта; у каждого канала можно выбрать ось/кнопку и реверс;
//   • геймпад (раскладка "standard", Xbox): Mode 2 — левый стик газ/рысканье,
//     правый — тангаж/крен; A — ARM, X/Y/B — ANGLE/ALTHOLD/ACRO;
//   • клавиатура: W/S газ (держится), A/D рысканье, стрелки — крен/тангаж
//     (Shift — полный ход), пробел — ARM, 1/2/3 — режим (SwC), B — SwB,
//     N — SwD, [ ] — крутилка VrA, ; ' — VrB.
// Геймпад: LB — SwB, RB — SwD, крестовина ← → — VrA, ↓ ↑ — VrB.

import { t } from "../i18n";
import { itemLabel } from "./labels";
import type { Binding } from "./manifest";

export const SIM_CHANNELS = 10;
export const MODE_US = { ANGLE: 1000, ALTHOLD: 1500, ACRO: 2000 } as const;
export type SimMode = keyof typeof MODE_US;

export type InputKind = "radio" | "gamepad" | "keyboard";

export interface ChannelSource {
  kind: "axis" | "button" | "none";
  index: number;
  invert: boolean;
  /** концы оси по калибровке (сырые −1..1): пульт может не доходить до ±1 */
  lo?: number;
  hi?: number;
}

/** Пульт как джойстик: источник каждого канала. */
export type RadioMap = ChannelSource[];

export function defaultRadioMap(): RadioMap {
  return Array.from({ length: SIM_CHANNELS }, (_, i) => ({ kind: i < 8 ? "axis" : "none", index: i, invert: false }) as ChannelSource);
}

/** Пульт или геймпад: геймпад браузер узнаёт по раскладке "standard" или имени. */
export function padKind(pad: { id: string; mapping: string }): "radio" | "gamepad" {
  if (/xbox|xinput|dualshock|dualsense|playstation|wireless controller|gamepad/i.test(pad.id)) return "gamepad";
  if (pad.mapping === "standard") return "gamepad";
  return "radio";
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** −1..1 → 1000..2000 мкс. */
export function toUs(v: number): number {
  return Math.round(1500 + 500 * clamp(v, -1, 1));
}

export function neutral(): number[] {
  const ch = new Array(SIM_CHANNELS).fill(1500);
  ch[2] = 1000;
  ch[4] = 1000;
  ch[5] = 1000;
  ch[6] = MODE_US.ANGLE;
  ch[7] = 1000;
  return ch;
}

export interface PadState {
  axes: readonly number[];
  buttons: readonly { pressed: boolean; value: number }[];
}

export function radioChannels(pad: PadState, map: RadioMap): number[] {
  const ch = neutral();
  map.forEach((src, i) => {
    if (i >= SIM_CHANNELS || src.kind === "none") return;
    let v: number;
    if (src.kind === "axis") {
      if (src.index >= pad.axes.length) return;
      v = scaleAxis(pad.axes[src.index], src.lo, src.hi);
    } else {
      const b = pad.buttons[src.index];
      if (!b) return;
      v = b.pressed ? 1 : -1;
    }
    ch[i] = toUs(src.invert ? -v : v);
  });
  return ch;
}

/** Сырое значение оси → −1..1 по откалиброванным концам. */
export function scaleAxis(raw: number, lo?: number, hi?: number): number {
  if (lo === undefined || hi === undefined || hi - lo < 0.2) return raw;
  return clamp(((raw - lo) / (hi - lo)) * 2 - 1, -1, 1);
}

/** Концы осей, пока идёт калибровка: каждая ось — сколько видели min и max. */
export type AxisEnds = { lo: number; hi: number }[];

export function extendEnds(ends: AxisEnds, axes: readonly number[]): AxisEnds {
  return axes.map((v, i) => {
    const e = ends[i];
    return e ? { lo: Math.min(e.lo, v), hi: Math.max(e.hi, v) } : { lo: v, hi: v };
  });
}

/** Ось прошла хотя бы 80 % хода — её концы можно брать. */
export function endsUsable(e: { lo: number; hi: number } | undefined): boolean {
  return !!e && e.hi - e.lo >= 0.8;
}

/** Каналам-осям — их концы из калибровки (оси, которые не двигали, остаются как были). */
export function applyEnds(map: RadioMap, ends: AxisEnds): RadioMap {
  return map.map((src) => {
    if (src.kind !== "axis") return src;
    const e = ends[src.index];
    return endsUsable(e) ? { ...src, lo: e.lo, hi: e.hi } : src;
  });
}

export function clearEnds(map: RadioMap): RadioMap {
  return map.map(({ lo: _lo, hi: _hi, ...src }) => src);
}

/** Тумблеры геймпада и клавиатуры: ARM, режим, SwB, SwD — состояние, а не положение. */
export interface Toggles {
  arm: boolean;
  mode: SimMode;
  swB: boolean;
  swD: boolean;
}

/** Крутилки VrA, VrB: −1..1. */
export type Knobs = [number, number];

/**
 * Начальное положение крутилки по её назначению у борта: предел газа —
 * полностью открыт (посередине он режет газ до 55 %), закрылки — убраны.
 */
export function knobStart(bindings: readonly Binding[] | undefined): Knobs {
  const at = (ch: string): number => {
    const b = bindings?.find((x) => x.channel === ch && x.kind === "knob");
    if (!b || b.kind !== "knob") return 0;
    return b.knob === "THROTTLE_LIMIT" ? 1 : b.knob === "FLAPS" ? -1 : 0;
  };
  return [at("VRA"), at("VRB")];
}

/** Крутилки клавишами или кнопками: полный ход за 2 с. */
export function turnKnobs(k: Knobs, aMinus: boolean, aPlus: boolean, bMinus: boolean, bPlus: boolean, dt: number): Knobs {
  const step = (v: number, minus: boolean, plus: boolean) => clamp(v + ((plus ? 1 : 0) - (minus ? 1 : 0)) * dt, -1, 1);
  return [step(k[0], aMinus, aPlus), step(k[1], bMinus, bPlus)];
}

/** Тумблеры и крутилки — в каналы 5–9 (CH5 ARM, CH6 SwB, CH7 режим, CH8 SwD, CH9–10 крутилки). */
function switchChannels(ch: number[], t: Toggles, knobs: Knobs) {
  ch[4] = t.arm ? 2000 : 1000;
  ch[5] = t.swB ? 2000 : 1000;
  ch[6] = MODE_US[t.mode];
  ch[7] = t.swD ? 2000 : 1000;
  ch[8] = toUs(knobs[0]);
  ch[9] = toUs(knobs[1]);
}

const DEAD = 0.06;
const dead = (v: number) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));

/** Нажатия кнопок с прошлого опроса (фронт). */
export function pressedEdges(now: readonly boolean[], before: readonly boolean[]): number[] {
  const out: number[] = [];
  now.forEach((p, i) => p && !before[i] && out.push(i));
  return out;
}

export function gamepadToggles(t: Toggles, edges: number[]): Toggles {
  let { arm, mode, swB, swD } = t;
  for (const b of edges) {
    if (b === 0 || b === 9) arm = !arm; // A или Start
    else if (b === 2) mode = "ANGLE"; // X
    else if (b === 3) mode = "ALTHOLD"; // Y
    else if (b === 1) mode = "ACRO"; // B
    else if (b === 4) swB = !swB; // LB
    else if (b === 5) swD = !swD; // RB
  }
  return { arm, mode, swB, swD };
}

/** Крутилки крестовиной: ← → — VrA, ↓ ↑ — VrB (кнопки 12–15 раскладки "standard"). */
export function gamepadKnobs(k: Knobs, pad: PadState, dt: number): Knobs {
  const p = (i: number) => !!pad.buttons[i]?.pressed;
  return turnKnobs(k, p(14), p(15), p(13), p(12), dt);
}

export function gamepadChannels(pad: PadState, t: Toggles, knobs: Knobs = [0, 0]): number[] {
  const ch = neutral();
  const ax = (i: number) => dead(pad.axes[i] ?? 0);
  ch[0] = toUs(ax(2));
  ch[1] = toUs(-ax(3));
  ch[2] = toUs(-(pad.axes[1] ?? 0)); // газ без мёртвой зоны: стик вниз — 1000
  ch[3] = toUs(ax(0));
  switchChannels(ch, t, knobs);
  return ch;
}

/** Клавиатура: газ и крутилки держатся там, где отпустили; стики — к центру. */
export interface KeyState {
  throttle: number; // 0..1
  toggles: Toggles;
  knobs: Knobs;
}

export function keyboardStep(k: KeyState, down: ReadonlySet<string>, dt: number): KeyState {
  let throttle = k.throttle;
  if (down.has("KeyW")) throttle += 0.5 * dt;
  if (down.has("KeyS")) throttle -= 0.5 * dt;
  const knobs = turnKnobs(k.knobs, down.has("BracketLeft"), down.has("BracketRight"), down.has("Semicolon"), down.has("Quote"), dt);
  return { ...k, throttle: clamp(throttle, 0, 1), knobs };
}

export function keyboardToggle(k: KeyState, code: string): KeyState {
  const t = { ...k.toggles };
  if (code === "Space") t.arm = !t.arm;
  else if (code === "Digit1") t.mode = "ANGLE";
  else if (code === "Digit2") t.mode = "ALTHOLD";
  else if (code === "Digit3") t.mode = "ACRO";
  else if (code === "KeyB") t.swB = !t.swB;
  else if (code === "KeyN") t.swD = !t.swD;
  else return k;
  // ARM — только с газом внизу, как требует прошивка: пробел сам сбрасывает газ
  return { ...k, throttle: t.arm && !k.toggles.arm ? 0 : k.throttle, toggles: t };
}

export function keyboardChannels(k: KeyState, down: ReadonlySet<string>): number[] {
  const ch = neutral();
  const axis = (minus: string, plus: string) => (down.has(plus) ? 1 : 0) - (down.has(minus) ? 1 : 0);
  // клавиша — рывок на весь ход: без Shift — 0.6/0.7 хода, с Shift — полный (бочка, петля)
  const full = down.has("ShiftLeft") || down.has("ShiftRight");
  ch[0] = toUs((full ? 1 : 0.6) * axis("ArrowLeft", "ArrowRight"));
  ch[1] = toUs((full ? 1 : 0.6) * axis("ArrowDown", "ArrowUp"));
  ch[2] = toUs(k.throttle * 2 - 1);
  ch[3] = toUs((full ? 1 : 0.7) * axis("KeyA", "KeyD"));
  switchChannels(ch, k.toggles, k.knobs);
  return ch;
}

/** Клавиши и кнопки геймпада тумблеров и крутилок борта. */
const CONTROL_KEYS: Record<string, { keyboard: string; gamepad: string }> = {
  SWB: { keyboard: "B", gamepad: "LB" },
  SWC: { keyboard: "1/2/3", gamepad: "X/Y/B" },
  SWD: { keyboard: "N", gamepad: "RB" },
  VRA: { keyboard: "[ ]", gamepad: "← →" },
  VRB: { keyboard: "; '", gamepad: "↓ ↑" },
};

/** Что на тумблере: «Ручной / Стабилизация / Автовзлёт с полосы», «Закрылки», «предел газа». */
function bindingWhat(b: Binding): string {
  switch (b.kind) {
    case "modes":
      return b.modes.map((m) => itemLabel("mode", m)).join(" / ");
    case "mode":
      return itemLabel("mode", b.mode);
    case "feature":
      return itemLabel("feature", b.feature);
    case "knob":
      return itemLabel("knob", b.knob);
  }
}

/** Подсказка HUD: какой клавишей (кнопкой) что включается у этого борта. */
export function bindingKeys(bindings: readonly Binding[] | undefined, input: "keyboard" | "gamepad"): { key: string; channel: string; what: string }[] {
  return (bindings ?? [])
    .filter((b) => CONTROL_KEYS[b.channel])
    .map((b) => ({
      key: CONTROL_KEYS[b.channel][input],
      channel: b.channel.replace(/^SW/, "Sw").replace(/^VR/, "Vr"),
      what: bindingWhat(b),
    }));
}

// ---------------- события прошивки — плашкой в HUD ----------------

export interface SimEvent {
  text: string;
  warn: boolean;
}

/**
 * Строка консоли прошивки → событие для HUD (отказ ARM, этапы автовзлёта,
 * отмена калибровки шасси); остальное — null. Текст прошивки — как есть.
 */
export function simEvent(line: string): SimEvent | null {
  const s = line.trim();
  const refused = /^ArmingManager: ARM отклонён — (.*?)(?: \(выключите[^)]*\))?$/.exec(s);
  if (refused) return { text: t("ARM отклонён: {why}", { why: refused[1] }), warn: true };
  if (s.startsWith("Автовзлёт")) return { text: s, warn: /ПРЕРВАН|отменён/.test(s) };
  if (s.startsWith("Калибровка самолёта отменена")) return { text: s, warn: true };
  return null;
}

/** Последнее событие среди новых строк консоли (или null). */
export function lastEvent(lines: readonly string[]): SimEvent | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const e = simEvent(lines[i]);
    if (e) return e;
  }
  return null;
}

// ---------------- самолёт (src/sitl_plane/main.cpp) ----------------
//
// Каналы те же (AETR, CH5 ARM, CH7 — SwC на три положения), поэтому
// клавиатура и геймпад работают без изменений: 1/2/3 — SwC вверх/середина/вниз,
// а что там за режимы — решают привязки самолёта (Controls.h из plane.json).
// Стрелки — элероны и руль высоты, A/D — руль направления.

/** Положение SwC (CH7) по команде клавиатуры/геймпада: 1 вверх, 2 середина, 3 вниз. */
export function switchPosition(us: number): 1 | 2 | 3 {
  return us < 1300 ? 1 : us < 1700 ? 2 : 3;
}

/** Бросок с руки: самолёт разгоняют до ~11 м/с на высоте плеча. */
export const LAUNCH_COMMAND = "sim launch";

/** Режим для HUD: самолёт присылает его сам, у коптера — по каналу 7. */
export function hudMode(frame: { mode?: string } | null, liveMode: string | undefined, ch7: number): string {
  if (frame?.mode) return frame.mode;
  return liveMode ?? modeOf(ch7);
}

/** Строка симулятору (src/sitl/main.cpp): каналы пульта. */
export function rcCommand(ch: number[]): string {
  return `sim rc ${ch.map((v) => Math.round(v)).join(",")}`;
}

export function modeOf(us: number): SimMode {
  return us < 1300 ? "ANGLE" : us < 1700 ? "ALTHOLD" : "ACRO";
}

// ---------------- сцена ----------------

/** NED (север, восток, вниз) → three.js (x восток, y вверх, z юг). */
export function nedToScene(p: readonly number[]): [number, number, number] {
  return [p[1], -p[2], -p[0]];
}

/**
 * Кватернион рамы FRD→NED → three.js (модель: нос −z, право +x, верх +y).
 * Обе системы переводятся одним поворотом M (x=E, y=−D, z=−N; у рамы
 * x=право, y=−низ, z=−нос), так что R' = M·R·Mᵀ: векторная часть
 * поворачивается тем же M, скаляр остаётся. Возвращает x, y, z, w (порядок three).
 */
export function quatToScene(q: readonly number[]): [number, number, number, number] {
  const [w, x, y, z] = q;
  return [y, -z, -x, w];
}

/** Скорость над землёй и вертикальная, м/с. */
export function speeds(vel: readonly number[]): { ground: number; climb: number } {
  return { ground: Math.hypot(vel[0], vel[1]), climb: -vel[2] };
}

/** Почему разбился самолёт симулятора — строкой для плашки HUD. */
export function crashText(kind: string, value: number | undefined): string {
  const v = Math.abs(value ?? 0);
  switch (kind) {
    case "bank":
      return t("Авария: крыло в землю (крен {deg}°)", { deg: v.toFixed(0) });
    case "hard":
      return t("Авария: жёсткое касание, {v} м/с вниз", { v: v.toFixed(1) });
    case "prop":
      return t("Авария: винт в землю");
    case "nose":
      return t("Авария: носом в землю (тангаж −{deg}°)", { deg: v.toFixed(0) });
    default:
      return t("Авария");
  }
}
