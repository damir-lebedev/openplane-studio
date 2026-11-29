// Батарея самолёта: подгонка показаний платы под мультиметр и ваттметр
// (control/BatteryMonitor.h прошивки). Плата шлёт в живом кадре вольты без
// поправки (vbu) и выход датчика тока (cv) — поправки считаются здесь, и
// показания «как будет после прошивки» видны сразу.

import { t } from "../i18n";
import { Manifest } from "./manifest";
import { effectiveParam, PlaneProject } from "./project";

export const TRIM_RANGE: [number, number] = [0.8, 1.2];
/** Слишком малый сигнал датчика — масштаб по нему не считать, В. */
export const MIN_SENSOR_SWING_V = 0.02;

export interface BatteryCal {
  trim: number;
  ampsPerVolt: number;
  offsetV: number;
}

export function batteryCal(manifest: Manifest, project: PlaneProject): BatteryCal {
  const num = (name: string, def: number) => {
    const v = Number(effectiveParam(manifest, project, name));
    return Number.isFinite(v) ? v : def;
  };
  return { trim: num("BATT_VOLT_TRIM", 1), ampsPerVolt: num("BATT_AMPS_PER_VOLT", 0), offsetV: num("BATT_AMPS_OFFSET_V", 0) };
}

const round = (v: number, digits: number) => Number(v.toFixed(digits));

/** Вольты батареи с поправкой проекта. */
export function projectVolts(rawV: number, cal: BatteryCal): number {
  return rawV * cal.trim;
}

/** Ток с поправками проекта; датчика нет — null. */
export function projectAmps(sensorV: number, cal: BatteryCal): number | null {
  if (cal.ampsPerVolt <= 0) return null;
  return Math.max(0, (sensorV - cal.offsetV) * cal.ampsPerVolt);
}

export type FitResult = { ok: true; value: number } | { ok: false; why: string };

/** Множитель под мультиметр: мультиметр / показание без поправки. */
export function fitVoltTrim(rawV: number, meterV: number): FitResult {
  if (!(meterV > 0)) return { ok: false, why: t("введите, что показывает мультиметр") };
  if (!(rawV >= 2)) return { ok: false, why: t("плата не видит батарею — проверьте разъём B1") };
  const trim = meterV / rawV;
  if (trim < TRIM_RANGE[0] || trim > TRIM_RANGE[1]) {
    return {
      ok: false,
      why: t("расхождение больше 20 % — это не поправка, а не тот делитель или плохой контакт: плата {b} В, мультиметр {m} В", {
        b: rawV.toFixed(2),
        m: meterV.toFixed(2),
      }),
    };
  }
  return { ok: true, value: round(trim, 4) };
}

/** Ноль датчика тока: его выход при стоящем моторе. */
export function fitAmpsOffset(sensorV: number): FitResult {
  if (!(sensorV >= 0) || sensorV > 3.3) return { ok: false, why: t("нет показаний датчика тока") };
  return { ok: true, value: round(sensorV, 3) };
}

/** Ампер на вольт: ток по ваттметру / (выход датчика − ноль). */
export function fitAmpsPerVolt(sensorV: number, offsetV: number, meterA: number): FitResult {
  if (!(meterA > 0)) return { ok: false, why: t("введите ток по ваттметру или клещам") };
  const swing = sensorV - offsetV;
  if (swing < MIN_SENSOR_SWING_V) {
    return { ok: false, why: t("датчик почти не изменился — дайте мотору нагрузку (винт снят, газ 30–50 %) или сначала поставьте ноль") };
  }
  const v = meterA / swing;
  if (v > 400) return { ok: false, why: t("больше 400 А на вольт — похоже, датчик не подключён к CURR") };
  return { ok: true, value: round(v, 2) };
}

/** Число банок LiPo по напряжению (3,3–4,35 В на банку); не угадать — null. */
export function lipoCells(volts: number): number | null {
  if (!(volts >= 3)) return null;
  for (let s = 1; s <= 12; s++) {
    if (volts >= 3.3 * s && volts <= 4.35 * s) return s;
  }
  return null;
}

// --- Низкая батарея (P72): пороги BATT_WARN_CELL_V / BATT_CRIT_CELL_V ---

export type BattAlarm = "OK" | "WARN" | "CRIT";
export type CritAction = "NONE" | "RTH" | "LAND";

export interface BatteryAlarms {
  /** 0 — плата сама считает банки при подключении */
  cells: number;
  warn: number;
  crit: number;
  action: CritAction;
}

export function batteryAlarms(manifest: Manifest, project: PlaneProject): BatteryAlarms {
  const num = (name: string, def: number) => {
    const v = Number(effectiveParam(manifest, project, name));
    return Number.isFinite(v) ? v : def;
  };
  const act = String(effectiveParam(manifest, project, "BATT_CRIT_ACTION") ?? "RTH").split("::").pop();
  return {
    cells: num("BATT_CELLS", 0),
    warn: num("BATT_WARN_CELL_V", 3.5),
    crit: num("BATT_CRIT_CELL_V", 3.3),
    action: act === "NONE" || act === "LAND" ? act : "RTH",
  };
}

/** Банки так же, как плата (BatteryMonitor::detectCells): ceil(V / 4,35). */
export function boardCells(volts: number, setting = 0): number {
  if (setting > 0) return setting;
  if (!(volts >= 2)) return 0;
  return Math.min(12, Math.max(1, Math.ceil(volts / 4.35 - 1e-9)));
}

/** Куда попадает напряжение банки по порогам (без выдержки 5 с — она на плате). */
export function alarmLevel(cellV: number, a: BatteryAlarms): BattAlarm {
  if (a.crit > 0 && cellV < a.crit) return "CRIT";
  if (a.warn > 0 && cellV < a.warn) return "WARN";
  return "OK";
}

/** Что не так с порогами; всё хорошо — null. */
export function alarmsProblem(a: BatteryAlarms): string | null {
  if (a.warn <= 0 && a.crit <= 0) return t("оба порога выключены — плата не предупредит о пустой батарее");
  if (a.warn > 0 && a.crit > 0 && a.crit >= a.warn) {
    return t("тревога ({c} В) должна быть ниже предупреждения ({w} В)", { c: a.crit.toFixed(2), w: a.warn.toFixed(2) });
  }
  if (a.crit > 0 && a.crit < 3.0) return t("тревога ниже 3,0 В на банку — LiPo уже портится");
  return null;
}

/** Место напряжения на шкале 3,0–4,2 В на банку, 0..1. */
export function cellScale(cellV: number): number {
  return Math.min(1, Math.max(0, (cellV - 3.0) / 1.2));
}
