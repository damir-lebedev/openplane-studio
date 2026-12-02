// Запас до возврата (P17): хватит ли батареи долететь домой.
// Прошивка (copter/ReturnBudget.h) считает путь GPS Rescue с ветром из
// фильтра ориентации, ток — от выученного тока висения, просадку — по
// сопротивлению батареи; в живом кадре rth:
// [вердикт, запас с, путь домой с, мА·ч на путь, скорость домой м/с, упор, банка у дома В].

import type { CopterLive } from "../api";
import { N_ } from "../i18n";

export type RthVerdict = "OK" | "TURN" | "NORET";

export interface ReturnBudgetView {
  verdict: RthVerdict;
  /** сколько ещё можно лететь так, как сейчас, и успеть домой (< 0 — уже не хватает) */
  reserveS: number;
  homeS: number;
  homeMah: number;
  homeSpeed: number;
  /** во что упирается: мА·ч (bat_capacity) или просадка (vbat_min_cell_voltage) */
  limit: "MAH" | "V" | "";
  /** банка под нагрузкой у дома, В (0 — не знает) */
  endCell: number;
}

/** Разбор поля rth живого кадра; нет поля — null (нечем считать или старая прошивка). */
export function returnBudgetOf(live: CopterLive | null): ReturnBudgetView | null {
  const r = live?.rth;
  if (!Array.isArray(r) || r.length < 6) return null;
  const verdict = r[0] === "TURN" || r[0] === "NORET" ? r[0] : "OK";
  const limit = r[5] === "MAH" || r[5] === "V" ? r[5] : "";
  return {
    verdict,
    reserveS: Number(r[1]) || 0,
    homeS: Number(r[2]) || 0,
    homeMah: Number(r[3]) || 0,
    homeSpeed: Number(r[4]) || 0,
    limit,
    endCell: Number(r[6]) || 0,
  };
}

/** «+03:20» / «−00:40» — как на OSD (мм:сс со знаком). */
export function reserveClock(seconds: number): string {
  const s = Math.abs(Math.round(seconds));
  const mm = String(Math.floor(s / 60) % 100).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${seconds < 0 ? "-" : "+"}${mm}:${ss}`;
}

/** Строка на OSD: ⌂+03:20 или ⌂WIND (без символа — его рисует вызывающий). */
export function reserveOsdText(v: ReturnBudgetView | null): string {
  if (!v) return "+03:20";
  return v.verdict === "NORET" ? "WIND" : reserveClock(v.reserveS);
}

/** Вердикт словами (ключ перевода). */
export const RTH_VERDICT_TEXT: Record<RthVerdict, string> = {
  OK: N_("хватает — можно лететь дальше"),
  TURN: N_("пора домой (RTH NOW)"),
  NORET: N_("против ветра домой не долететь (NO RETURN)"),
};

/** Во что упирается запас (ключ перевода). */
export const RTH_LIMIT_TEXT: Record<"MAH" | "V", string> = {
  MAH: N_("ёмкость: bat_capacity минус rth_energy_margin"),
  V: N_("просадка: банка под нагрузкой не ниже vbat_min_cell_voltage"),
};

/**
 * Полоска батареи: израсходовано, путь домой, запас, оставить после посадки — доли 0…1.
 * Нужна ёмкость (bat_capacity) и израсходованное (mah); иначе null.
 */
export function budgetBar(
  v: ReturnBudgetView | null,
  usedMah: number | undefined,
  capacityMah: number,
  marginPct: number,
): { used: number; home: number; reserve: number; margin: number } | null {
  if (!v || usedMah === undefined || capacityMah <= 0) return null;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const used = clamp(usedMah / capacityMah);
  const margin = clamp(marginPct / 100);
  const home = clamp(Math.min(v.homeMah / capacityMah, 1 - used));
  const reserve = clamp(1 - used - home - margin);
  return { used, home, reserve, margin: clamp(1 - used - home - reserve) };
}
