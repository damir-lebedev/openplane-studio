// Симулятор: какой борт ангара летает (P83). Тип борта задаёт сборку
// (самолёт — sitl-plane в копии для сборки этого самолёта, коптер — sitl в
// исходниках), у каждого — свой «флеш» симулятора (sitl/<id>.bin в Rust).
// Без ангара ("") — переключатель «Самолёт/Коптер» и настройки по умолчанию.

import type { SimVehicle } from "../api";
import type { CopterProject } from "./copter";
import type { PlaneProject } from "./project";

export interface SimCraft {
  id: string;
  name: string;
  vehicle: SimVehicle;
  board: string;
  /** шаблон планера самолёта (astro-cargo …); у коптера нет */
  template?: string;
}

/** Борта ангара для симулятора: сначала самолёты, потом коптеры, как в ангаре. */
export function simCrafts(planes: readonly PlaneProject[], copters: readonly CopterProject[]): SimCraft[] {
  return [
    ...planes.map((p) => ({ id: p.id, name: p.name, vehicle: "plane" as const, board: p.board, template: p.airframe?.template })),
    ...copters.map((c) => ({ id: c.id, name: c.name, vehicle: "copter" as const, board: c.board })),
  ];
}

/**
 * Борт по умолчанию: запомненный (если ещё есть; "" — «без ангара» тоже
 * запоминается), иначе текущий самолёт шапки, иначе текущий коптер, иначе первый.
 */
export function pickCraft(
  crafts: readonly SimCraft[],
  remembered: string | null,
  currentPlane: string | null,
  currentCopter: string | null,
): string {
  if (remembered === "") return "";
  const has = (id: string | null) => !!id && crafts.some((c) => c.id === id);
  if (has(remembered)) return remembered!;
  if (has(currentPlane)) return currentPlane!;
  if (has(currentCopter)) return currentCopter!;
  return crafts[0]?.id ?? "";
}

/**
 * Сборка симулятора для этого борта: нет exe — "missing"; самолёт собран с
 * другой конфигурацией (метка сборки ≠ хэш plane.json) — "stale"; иначе "ready".
 * Хэш ещё не посчитан (want = null) — не мешаем запуску.
 */
export function buildState(exe: string | null, built: string | null, want: string | null): "missing" | "stale" | "ready" {
  if (!exe) return "missing";
  if (want && built !== want) return "stale";
  return "ready";
}

/** Ключ localStorage копии для сборки самолёта: своя у каждого борта. */
export const planeDirKey = (id: string) => `openplane.sim.planeDir.${id}`;
