// Регуляторы через полётник (ESC passthrough, 094): что вернула команда
// escs_read (src-tauri/src/escs.rs) — словами для карточки «Моторы».

export interface EscInfo {
  index: number;
  ok: boolean;
  signature: number;
  /** 1 — SiLabs (BLHeli_S, Bluejay), 2 — Atmel, 4 — ARM (BLHeli_32, AM32). */
  mode: number;
  main: number | null;
  sub: number | null;
  layout_rev: number | null;
  layout: string | null;
  mcu: string | null;
  name: string | null;
}

export interface EscReport {
  count: number;
  escs: EscInfo[];
}

const CHIPS: Record<number, string> = {
  0xe8b1: "EFM8BB1",
  0xe8b2: "EFM8BB2",
  0xe8b5: "EFM8BB51",
  0xf330: "C8051F330",
  0xf390: "C8051F390",
  0xf850: "C8051F850",
};

export const hex4 = (n: number) => "0x" + n.toString(16).toUpperCase().padStart(4, "0");

/** Чип регулятора: известный SiLabs — по имени, остальные — подписью. */
export function escChip(e: EscInfo): string {
  return CHIPS[e.signature] ?? hex4(e.signature);
}

/** Прошивка: Bluejay (ревизия раскладки от 200 или имя), BLHeli_S, иначе по режиму. */
export function escFirmware(e: EscInfo): string {
  if (!e.ok) return "";
  if (e.mode === 1 && e.main !== null && e.sub !== null) {
    const bluejay = (e.layout_rev ?? 0) >= 200 || /bluejay/i.test(e.name ?? "");
    return bluejay ? `Bluejay ${e.main}.${e.sub}` : `BLHeli_S ${e.main}.${e.sub}`;
  }
  if (e.mode === 1) return "BLHeli_S / Bluejay";
  if (e.mode === 2) return "BLHeli (Atmel)";
  if (e.mode === 4) return "BLHeli_32 / AM32";
  return "?";
}

/** Цель (раскладка платы регулятора) без решёток: «#G_H_30#» → «G_H_30». */
export function escTarget(e: EscInfo): string {
  return (e.layout ?? "").replace(/#/g, "").trim();
}

/** Прошивки или цели на моторах разные — стоит выровнять (иначе моторы ведут себя по-разному). */
export function escMismatch(r: EscReport): boolean {
  const ok = r.escs.filter((e) => e.ok);
  return new Set(ok.map((e) => `${escFirmware(e)}|${escTarget(e)}`)).size > 1;
}
