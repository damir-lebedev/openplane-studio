// LED-лента WS2812 (155, как `led` / `color` / `mode_color` в BF).
// Прошивка присылает "@led {"leds":[32 числа — packLed ниже],
// "colors":[16 × [h,s,v]], "modes":[6 × 6], "special":[8], "aux", "max"}"
// (copter/LedStrip.h, CopterLink.h); правка — командами CLI `led`, `color`,
// `mode_color`. Насыщенность — как в BF: 0 = чистый цвет, 255 = белый.
// Предпросмотр здесь повторяет правила прошивки (Renderer) упрощённо: те же
// цвета функций и мигание надстроек, чтобы видеть ленту без коптера.

import { N_ } from "../i18n";

export const LED_MAX = 32;
export const LED_GRID = 16;
export const PALETTE_SIZE = 16;

export const DIRECTIONS = ["N", "E", "S", "W", "U", "D"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const DIRECTION_TITLES: Record<Direction, string> = {
  N: N_("нос"),
  E: N_("право"),
  S: N_("хвост"),
  W: N_("лево"),
  U: N_("вверх"),
  D: N_("вниз"),
};

export interface LedFunction {
  code: string;
  title: string;
  hint: string;
}

/** Функция — одна буква (как в BF). */
export const LED_FUNCTIONS: LedFunction[] = [
  { code: "C", title: N_("Свой цвет"), hint: N_("всегда цвет из палитры") },
  { code: "F", title: N_("Режим полёта"), hint: N_("цвет режима по направлению светодиода (таблица ниже)") },
  { code: "A", title: N_("ARM"), hint: N_("зелёный — не заармлен, синий — заармлен") },
  { code: "L", title: N_("Батарея"), hint: N_("от зелёного к красному по остатку") },
  { code: "S", title: N_("Сигнал пульта"), hint: N_("от зелёного к красному по RSSI") },
  { code: "G", title: N_("GPS"), hint: N_("красный — нет спутников, оранжевый — нет фикса, зелёный — фикс") },
  { code: "R", title: N_("Кольцо тяги"), hint: N_("бежит по кругу, пока заармлен; быстрее с газом") },
];

/** Надстройки — любые буквы поверх функции. */
export const LED_OVERLAYS: LedFunction[] = [
  { code: "T", title: N_("Газ"), hint: N_("оттенок сдвигается с газом") },
  { code: "Y", title: N_("Радуга"), hint: N_("оттенок бежит по кругу") },
  { code: "O", title: N_("Бегущий огонь"), hint: N_("огонёк ходит туда-обратно по ленте") },
  { code: "B", title: N_("Мигание"), hint: N_("мигает 2 раза в секунду") },
  { code: "V", title: N_("Видео"), hint: N_("цвет по частоте видеопередатчика") },
  { code: "I", title: N_("Поворотники"), hint: N_("мигает оранжевым, когда стик отклонён в его сторону") },
  { code: "W", title: N_("Тревоги"), hint: N_("мигает: failsafe — голубым, батарея — красным, ARM запрещён — жёлтым") },
];

export const LED_MODES = [N_("ACRO"), N_("HEADFREE"), N_("HORIZON"), N_("ANGLE"), N_("MAG"), N_("ALTHOLD")];
export const SPECIAL_COLORS = [
  N_("не заармлен"),
  N_("заармлен"),
  N_("анимация"),
  N_("фон"),
  N_("фон мигания"),
  N_("GPS: нет спутников"),
  N_("GPS: нет фикса"),
  N_("GPS: фикс"),
];

export interface LedConfig {
  x: number;
  y: number;
  dirs: Direction[];
  fn: string;
  overlays: string[];
  color: number;
}

export type Hsv = [number, number, number];

export interface LedState {
  leds: LedConfig[];
  colors: Hsv[];
  modes: number[][];
  special: number[];
  aux: number;
  max: number;
}

export const EMPTY_LED: LedConfig = { x: 0, y: 0, dirs: [], fn: "C", overlays: [], color: 0 };

export function ledUsed(c: LedConfig): boolean {
  return c.x !== 0 || c.y !== 0 || c.dirs.length > 0 || c.fn !== "C" || c.overlays.length > 0 || c.color !== 0;
}

/** «7,0:N:FB:2» → настройка; null — строка не такая. */
export function parseLed(s: string): LedConfig | null {
  const m = /^(\d+),(\d+):([NESWUD]*):([A-Z]*):(\d+)$/i.exec(s.trim());
  if (!m) return null;
  const x = Number(m[1]);
  const y = Number(m[2]);
  const color = Number(m[5]);
  if (x >= LED_GRID || y >= LED_GRID || color >= PALETTE_SIZE) return null;
  let fn = "C";
  const overlays: string[] = [];
  for (const ch of m[4].toUpperCase()) {
    if (LED_FUNCTIONS.some((f) => f.code === ch)) fn = ch;
    else if (LED_OVERLAYS.some((o) => o.code === ch) && !overlays.includes(ch)) overlays.push(ch);
    else return null;
  }
  const dirs = DIRECTIONS.filter((d) => m[3].toUpperCase().includes(d));
  return { x, y, dirs, fn, overlays: LED_OVERLAYS.map((o) => o.code).filter((c) => overlays.includes(c)), color };
}

/** Настройка → строка BF (направления и надстройки — в порядке прошивки). */
export function formatLed(c: LedConfig): string {
  const dirs = DIRECTIONS.filter((d) => c.dirs.includes(d)).join("");
  const ov = LED_OVERLAYS.map((o) => o.code)
    .filter((o) => c.overlays.includes(o))
    .join("");
  return `${c.x},${c.y}:${dirs}:${c.fn}${ov}:${c.color}`;
}

const FN_CODES = LED_FUNCTIONS.map((f) => f.code);
const OV_CODES = LED_OVERLAYS.map((o) => o.code);

/** Число из "@led" (copter/LedStrip.h packLed): x | y<<4 | направления<<8 | функция<<14 | надстройки<<17 | цвет<<24. */
export function unpackLed(v: number): LedConfig {
  return {
    x: v & 15,
    y: (v >> 4) & 15,
    dirs: DIRECTIONS.filter((_, k) => (v >> (8 + k)) & 1),
    fn: FN_CODES[(v >> 14) & 7] ?? "C",
    overlays: OV_CODES.filter((_, k) => (v >> (17 + k)) & 1),
    color: (v >> 24) & 15,
  };
}

export function packLed(c: LedConfig): number {
  let v = c.x | (c.y << 4) | (Math.max(0, FN_CODES.indexOf(c.fn)) << 14) | (c.color << 24);
  DIRECTIONS.forEach((d, k) => c.dirs.includes(d) && (v |= 1 << (8 + k)));
  OV_CODES.forEach((o, k) => c.overlays.includes(o) && (v |= 1 << (17 + k)));
  return v;
}

export const ledCommand = (i: number, c: LedConfig) => `led ${i} ${formatLed(c)}`;
export const clearLedCommand = (i: number) => `led ${i} 0,0::C:0`;
export const colorCommand = (i: number, [h, s, v]: Hsv) => `color ${i} ${h},${s},${v}`;
export const modeColorCommand = (mode: number, fn: number, color: number) => `mode_color ${mode} ${fn} ${color}`;

/** Ответ "@led". */
export function parseLedMsg(data: unknown): LedState | null {
  const d = data as Partial<Record<keyof LedState, unknown>> | null;
  if (!d || !Array.isArray(d.leds) || !Array.isArray(d.colors)) return null;
  const leds = d.leds.map((v) => (typeof v === "number" ? unpackLed(v) : { ...EMPTY_LED }));
  const colors = (d.colors as unknown[]).map((c) => (Array.isArray(c) && c.length === 3 ? (c.map(Number) as Hsv) : ([0, 0, 0] as Hsv)));
  const modes = Array.isArray(d.modes) ? (d.modes as unknown[]).map((r) => (Array.isArray(r) ? r.map(Number) : [])) : [];
  const special = Array.isArray(d.special) ? (d.special as unknown[]).map(Number) : [];
  return { leds, colors, modes, special, aux: Number(d.aux ?? 0), max: Number(d.max ?? LED_MAX) };
}

/** Сколько светодиодов в ленте: последний настроенный + 1. */
export function ledCount(leds: LedConfig[]): number {
  for (let i = leds.length - 1; i >= 0; i--) if (ledUsed(leds[i])) return i + 1;
  return 0;
}

/** Первый свободный номер (следующий по проводу), −1 — все 32 заняты. */
export function nextLedIndex(leds: LedConfig[]): number {
  const n = ledCount(leds);
  if (n < LED_MAX) return n;
  return leds.findIndex((l) => !ledUsed(l));
}

/** Номер светодиода в клетке x,y (−1 — пусто). */
export function ledAt(leds: LedConfig[], x: number, y: number): number {
  return leds.findIndex((l) => ledUsed(l) && l.x === x && l.y === y);
}

/** HSV (насыщенность как в BF) → [r, g, b] 0..255 — как toRgb в прошивке. */
export function hsvToRgb([h, s, v]: Hsv): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = 255 - s;
  const sector = Math.floor(hue / 60);
  const frac = Math.floor(((hue % 60) * 255) / 60);
  const p = Math.floor((v * (255 - sat)) / 255);
  const q = Math.floor((v * (255 - Math.floor((sat * frac) / 255))) / 255);
  const t = Math.floor((v * (255 - Math.floor((sat * (255 - frac)) / 255))) / 255);
  switch (sector) {
    case 0:
      return [v, t, p];
    case 1:
      return [q, v, p];
    case 2:
      return [p, v, t];
    case 3:
      return [p, q, v];
    case 4:
      return [t, p, v];
    default:
      return [v, p, q];
  }
}

export const cssColor = (c: Hsv) => {
  const [r, g, b] = hsvToRgb(c);
  return `rgb(${r}, ${g}, ${b})`;
};

/** Состояние коптера для предпросмотра. */
export interface LedPreviewInput {
  armed: boolean;
  mode: number; // 0..5 — строка mode_color
  battery: number; // %
  rssi: number; // %
  gps: 0 | 1 | 2; // нет спутников / нет фикса / фикс
  throttle: number; // 0..1
  warning: "" | "failsafe" | "battery" | "arm";
  stick: "" | Direction;
}

const BLACK: Hsv = [0, 0, 0];
const ORANGE = 3, YELLOW = 4, RED = 2, LIGHT_BLUE = 9;

/** Цвет светодиода i в момент ms (как Renderer прошивки, профиль STATUS). */
export function previewColor(st: LedState, i: number, input: LedPreviewInput, ms: number): Hsv {
  const c = st.leds[i];
  if (!c || !ledUsed(c)) return BLACK;
  const pal = (k: number): Hsv => st.colors[k] ?? BLACK;
  const special = (k: number) => pal(st.special[k] ?? 0);
  const gradient = (pct: number): Hsv => [Math.round((Math.max(0, Math.min(100, pct)) * 120) / 100), 0, 255];
  let col: Hsv;
  switch (c.fn) {
    case "F": {
      const d = Math.max(0, DIRECTIONS.findIndex((x) => c.dirs.includes(x)));
      col = pal(st.modes[input.mode]?.[d] ?? 0);
      break;
    }
    case "A":
      col = special(input.armed ? 1 : 0);
      break;
    case "L":
      col = gradient(input.battery);
      break;
    case "S":
      col = gradient(input.rssi);
      break;
    case "G":
      col = special(5 + input.gps);
      break;
    default:
      col = pal(c.color);
  }
  const blinkOn = Math.floor(ms / 250) % 2 === 0;
  if (c.fn === "R" && input.armed) {
    const ring = st.leds.map((l, k) => (ledUsed(l) && l.fn === "R" ? k : -1)).filter((k) => k >= 0);
    const phase = Math.floor((ms / 1000) * (2 + 18 * input.throttle));
    if ((phase + ring.indexOf(i)) % ring.length % 2) col = special(3);
  }
  const has = (o: string) => c.overlays.includes(o);
  if (has("T")) col = [(col[0] + 360 + Math.round(-60 + 120 * input.throttle)) % 360, col[1], col[2]];
  if (has("Y")) col = [(col[0] + Math.floor((ms * 120) / 1000)) % 360, 0, col[2] || 255];
  if (has("O")) {
    const n = ledCount(st.leds);
    const span = n > 1 ? (n - 1) * 2 : 1;
    const step = Math.floor((ms * span) / 1000) % span;
    const pos = step < n ? step : span - step;
    const dist = Math.abs(pos - i);
    col = [col[0], col[1], dist === 0 ? col[2] : dist === 1 ? col[2] >> 1 : col[2] >> 3];
  }
  if (has("B") && !blinkOn) col = special(4);
  if (has("I") && input.stick && c.dirs.includes(input.stick) && blinkOn) col = pal(ORANGE);
  if (has("W") && input.warning && blinkOn) {
    col = pal(input.warning === "failsafe" ? LIGHT_BLUE : input.warning === "battery" ? RED : YELLOW);
  }
  return col;
}

/** Готовая раскладка «4 луча»: нос — режим, хвост — ARM и тревоги, бока — поворотники. */
export function fourArmsPreset(): LedConfig[] {
  return [
    { x: 4, y: 4, dirs: ["N", "W"], fn: "F", overlays: ["I"], color: 0 },
    { x: 11, y: 4, dirs: ["N", "E"], fn: "F", overlays: ["I"], color: 0 },
    { x: 11, y: 11, dirs: ["S", "E"], fn: "A", overlays: ["W"], color: 0 },
    { x: 4, y: 11, dirs: ["S", "W"], fn: "A", overlays: ["W"], color: 0 },
  ];
}

/** Кольцо из n светодиодов по кругу (под рамой, функция «кольцо тяги»). */
export function ringPreset(n: number): LedConfig[] {
  const out: LedConfig[] = [];
  for (let k = 0; k < n; k++) {
    const a = (2 * Math.PI * k) / n - Math.PI / 2;
    const x = Math.round(7.5 + 6 * Math.cos(a));
    const y = Math.round(7.5 + 6 * Math.sin(a));
    const dir: Direction = Math.abs(Math.cos(a)) > Math.abs(Math.sin(a)) ? (Math.cos(a) > 0 ? "E" : "W") : Math.sin(a) > 0 ? "S" : "N";
    out.push({ x, y, dirs: [dir], fn: "R", overlays: [], color: 10 });
  }
  return out;
}
