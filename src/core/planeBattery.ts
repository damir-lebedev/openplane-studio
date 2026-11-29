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
