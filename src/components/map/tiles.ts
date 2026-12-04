// Тайлы карты (P16, P76b): общий кэш картинок на всё окно и высоты рельефа.
// Тайлы приходят из Rust (кэш на диске): что смотрели дома — видно в поле.

import { api } from "../../api";
import { TILE, terrarium } from "../../core/flightMap";

// ---- тайлы: общий кэш картинок на всё окно ----

const tileImgs = new Map<string, HTMLImageElement | "loading" | "err">();
const queue: (() => Promise<void>)[] = [];
let running = 0;
/** когда последний тайл не загрузился, мс: плашка «нет сети» — только по свежей ошибке */
export let tileErrorAt = 0;

function pump() {
  while (running < 6 && queue.length) {
    const job = queue.pop()!; // последние запрошенные — первыми: это то, что на экране сейчас
    running++;
    void job().finally(() => {
      running--;
      pump();
    });
  }
}

export function tileImage(layer: string, z: number, x: number, y: number, onReady: () => void): HTMLImageElement | null {
  const key = `${layer}/${z}/${x}/${y}`;
  const v = tileImgs.get(key);
  if (v instanceof HTMLImageElement) return v;
  if (v) return null;
  tileImgs.set(key, "loading");
  queue.push(async () => {
    try {
      const buf = await api.mapTile(layer, z, x, y);
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([buf]));
      await img.decode();
      tileImgs.set(key, img);
    } catch {
      tileImgs.set(key, "err");
      tileErrorAt = Date.now();
      setTimeout(() => tileImgs.delete(key), 15000); // сеть появится — тайл попросится снова
    }
    onReady();
  });
  pump();
  return null;
}

/** Готовая картинка тайла или его родителя (на 1–4 зума крупнее) — с вырезом. */
export function tileOrParent(layer: string, z: number, x: number, y: number) {
  for (let up = 0; up <= 4 && z - up >= 0; up++) {
    const v = tileImgs.get(`${layer}/${z - up}/${x >> up}/${y >> up}`);
    if (v instanceof HTMLImageElement) {
      const part = TILE >> up;
      return { img: v, sx: (x - ((x >> up) << up)) * part, sy: (y - ((y >> up) << up)) * part, size: part };
    }
  }
  return null;
}

// ---- высоты рельефа ----

export const demTiles = new Map<string, Float32Array>();

export async function loadDem(z: number, x: number, y: number): Promise<Float32Array | null> {
  const key = `${z}/${x}/${y}`;
  const have = demTiles.get(key);
  if (have) return have;
  let out: Float32Array | null = null;
  try {
    const buf = await api.mapTile("dem", z, x, y);
    const bmp = await createImageBitmap(new Blob([buf], { type: "image/png" }), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    const c = document.createElement("canvas");
    c.width = c.height = TILE;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(bmp, 0, 0);
      const d = ctx.getImageData(0, 0, TILE, TILE).data;
      out = new Float32Array(TILE * TILE);
      for (let i = 0; i < out.length; i++) out[i] = terrarium(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
    }
  } catch {
    out = null;
  }
  if (out) demTiles.set(key, out); // неудачу не запоминаем: следующее открытие попробует снова
  return out;
}
