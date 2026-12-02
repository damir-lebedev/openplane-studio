// Полёт на карте (P16): трек из журнала над картой (схема, рельеф, снимки),
// маркер аппарата идёт за курсором графиков, щелчок по треку ставит курсор.
// Под картой — профиль: высота аппарата и рельеф под ним (тайлы высот),
// самый низкий просвет. Рядом — видео очков/DVR, идёт вместе с журналом.
// Тайлы приходят из Rust (кэш на диске): что смотрели дома — видно в поле.

import { Film, Locate, Map as MapIcon, Navigation, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api } from "../../api";
import { Flight } from "../../core/blackbox";
import {
  ATTRIBUTION,
  demTilesFor,
  distanceM,
  fitView,
  flightTrack,
  groundAt,
  heightSource,
  LAYER_MAX_Z,
  MapLayer,
  MapView,
  nearestPoint,
  pointAt,
  Profile,
  rampColor,
  screenOf,
  terrainProfile,
  terrarium,
  TILE,
  TrackPoint,
  valueRange,
  videoOffsetGuess,
  videoTimeAt,
  visibleTiles,
  zoomView,
} from "../../core/flightMap";
import { t } from "../../i18n";
import { useBb } from "./bbstore";
import { fitCanvas, formatTime, THEME } from "./draw";
import { EVENT_COLORS } from "./Timeline";

const OPEN_KEY = "openplane.bbmap.open";
const LAYER_KEY = "openplane.bbmap.layer";
const VIDEO_KEY = "openplane.bbvideo.v1";
const MAP_H = 300;
const PROFILE_H = 92;

type ColorBy = "alt" | "speed" | "agl";

// ---- тайлы: общий кэш картинок на всё окно ----

const tileImgs = new Map<string, HTMLImageElement | "loading" | "err">();
const queue: (() => Promise<void>)[] = [];
let running = 0;
/** когда последний тайл не загрузился, мс: плашка «нет сети» — только по свежей ошибке */
let tileErrorAt = 0;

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

function tileImage(layer: string, z: number, x: number, y: number, onReady: () => void): HTMLImageElement | null {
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
function tileOrParent(layer: string, z: number, x: number, y: number) {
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

const demTiles = new Map<string, Float32Array>();

async function loadDem(z: number, x: number, y: number): Promise<Float32Array | null> {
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

/** Профиль под треком: сразу без рельефа, потом — когда приедут тайлы высот. */
function useProfile(flight: Flight, track: TrackPoint[]): Profile {
  const bare = useMemo(() => terrainProfile(flight, track, () => null), [flight, track]);
  const [full, setFull] = useState<Profile | null>(null);
  useEffect(() => {
    let alive = true;
    setFull(null);
    const need = demTilesFor(track).slice(0, 64);
    void Promise.all(need.map((n) => loadDem(n.z, n.x, n.y))).then(() => {
      if (!alive) return;
      const tiles = new Map<string, Float32Array>();
      for (const n of need) {
        const h = demTiles.get(n.key);
        if (h) tiles.set(n.key, h);
      }
      if (tiles.size) setFull(terrainProfile(flight, track, (lat, lon) => groundAt(tiles, lat, lon)));
    });
    return () => {
      alive = false;
    };
  }, [flight, track]);
  return full ?? bare;
}

function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function jumpTo(te: number) {
  const bb = useBb.getState();
  const half = (bb.t1 - bb.t0) / 2;
  if (te < bb.t0 || te > bb.t1) bb.setView(te - half, te + half);
  bb.setCursor(te);
}

function fmtDist(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(2)} ${t("км")}` : `${Math.round(m)} ${t("м")}`;
}

// ---- карта ----

function MapCanvas({ flight, track, layer, values, follow }: {
  flight: Flight;
  track: TrackPoint[];
  layer: MapLayer;
  values: (number | null)[];
  follow: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const w = useWidth(wrap);
  const view = useRef<MapView | null>(null);
  const range = useMemo(() => valueRange(values), [values]);
  const home = useMemo(() => pointAt(track, videoOffsetGuess(flight)) ?? track[0], [flight, track]);
  const marks = useMemo(
    () => flight.events.filter((e) => e.kind === "crash" || e.kind === "failsafe" || e.kind === "guard" || e.kind === "battery"),
    [flight],
  );
  const raf = useRef(0);

  const draw = useCallback(() => {
    const c = canvas.current;
    if (!c || w <= 0) return;
    const ctx = fitCanvas(c, w, MAP_H);
    if (!ctx) return;
    const maxZ = LAYER_MAX_Z[layer];
    if (!view.current) view.current = fitView(track, w, MAP_H, Math.min(18, maxZ));
    const cursor = useBb.getState().cursor;
    const pos = pointAt(track, cursor);
    // следовать: аппарат ушёл к краю — карта за ним
    if (follow && pos) {
      const [sx, sy] = screenOf(view.current, w, MAP_H, pos.lat, pos.lon);
      if (sx < w * 0.15 || sx > w * 0.85 || sy < MAP_H * 0.15 || sy > MAP_H * 0.85) {
        view.current = { ...view.current, cx: view.current.cx + sx - w / 2, cy: view.current.cy + sy - MAP_H / 2 };
      }
    }
    const v = view.current;

    ctx.fillStyle = "#0b131c";
    ctx.fillRect(0, 0, w, MAP_H);
    const redraw = () => {
      cancelAnimationFrame(raf.current);
      raf.current = requestAnimationFrame(draw);
    };
    for (const tl of visibleTiles(v, w, MAP_H)) {
      tileImage(layer, tl.z, tl.x, tl.y, redraw);
      const got = tileOrParent(layer, tl.z, tl.x, tl.y);
      if (got) ctx.drawImage(got.img, got.sx, got.sy, got.size, got.size, Math.round(tl.left), Math.round(tl.top), TILE, TILE);
    }
    if (layer !== "sat") {
      // тёмная вуаль: яркая схема не забивает трек и тёмную тему
      ctx.fillStyle = "rgba(8, 14, 22, 0.28)";
      ctx.fillRect(0, 0, w, MAP_H);
    }

    // трек: тёмная подложка, затем отрезки цветом значения
    const pts = track.map((p) => screenOf(v, w, MAP_H, p.lat, p.lon));
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    ctx.lineWidth = 3;
    for (let i = 1; i < pts.length; i++) {
      const val = values[i];
      ctx.strokeStyle = range && val !== null ? rampColor((val - range[0]) / (range[1] - range[0])) : "#7fd3ff";
      ctx.globalAlpha = track[i].t <= cursor ? 1 : 0.45;
      ctx.beginPath();
      ctx.moveTo(pts[i - 1][0], pts[i - 1][1]);
      ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // события: аварии, failsafe, защиты, батарея
    for (const e of marks) {
      const p = pointAt(track, e.t);
      if (!p) continue;
      const [x, y] = screenOf(v, w, MAP_H, p.lat, p.lon);
      ctx.fillStyle = EVENT_COLORS[e.kind];
      ctx.strokeStyle = "#04131d";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // дом
    const [hx, hy] = screenOf(v, w, MAP_H, home.lat, home.lon);
    ctx.fillStyle = "#0b131c";
    ctx.strokeStyle = "#e7eef6";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(hx, hy, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#e7eef6";
    ctx.font = "bold 10px Inter Variable, Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("H", hx, hy + 0.5);

    // аппарат: стрелка по курсу GPS
    if (pos) {
      const [x, y] = screenOf(v, w, MAP_H, pos.lat, pos.lon);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((pos.course * Math.PI) / 180);
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#04131d";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(7.5, 8);
      ctx.lineTo(0, 4);
      ctx.lineTo(-7.5, 8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // подпись в углу: от дома, скорость
      const text = `${fmtDist(distanceM(home.lat, home.lon, pos.lat, pos.lon))} ${t("от дома")} · ${pos.speed.toFixed(1)} ${t("м/с")} · ${formatTime(cursor, 0.1)}`;
      ctx.font = THEME.mono;
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = "rgba(8, 14, 22, 0.78)";
      ctx.fillRect(w - tw - 16, 8, tw + 10, 18);
      ctx.fillStyle = "#e7eef6";
      ctx.fillText(text, w - 11, 11);
    }

    // масштаб
    const mpp = (156543.034 * Math.cos((home.lat * Math.PI) / 180)) / 2 ** v.z;
    const nice = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].find((m) => m / mpp >= 60) ?? 50000;
    const px = nice / mpp;
    ctx.strokeStyle = "#e7eef6";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(10, MAP_H - 14);
    ctx.lineTo(10, MAP_H - 10);
    ctx.lineTo(10 + px, MAP_H - 10);
    ctx.lineTo(10 + px, MAP_H - 14);
    ctx.stroke();
    ctx.fillStyle = "#e7eef6";
    ctx.font = THEME.font;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(fmtDist(nice), 14, MAP_H - 15);

    // авторство слоя и «нет сети»
    ctx.font = "10px Inter Variable, Segoe UI, sans-serif";
    ctx.textAlign = "right";
    const attr = ATTRIBUTION[layer];
    const aw = ctx.measureText(attr).width;
    ctx.fillStyle = "rgba(8, 14, 22, 0.7)";
    ctx.fillRect(w - aw - 10, MAP_H - 16, aw + 10, 16);
    ctx.fillStyle = "#b8c6d4";
    ctx.fillText(attr, w - 5, MAP_H - 3);
    if (Date.now() - tileErrorAt < 20000) {
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = THEME.font;
      const msg = t("Часть карты не загрузилась: нет сети — видно только то, что уже в кэше");
      ctx.fillStyle = "rgba(8, 14, 22, 0.78)";
      ctx.fillRect(8, 8, ctx.measureText(msg).width + 10, 18);
      ctx.fillStyle = "#ffcf6e";
      ctx.fillText(msg, 13, 11);
    }
  }, [w, layer, track, values, range, follow, home, marks]);

  // новый полёт или слой с другим пределом зума — вписать заново
  useEffect(() => {
    view.current = null;
  }, [track]);
  useEffect(() => {
    if (view.current && view.current.z > LAYER_MAX_Z[layer]) view.current = null;
  }, [layer]);

  useEffect(() => {
    draw();
    const un = useBb.subscribe((s, p) => {
      if (s.cursor !== p.cursor) draw();
    });
    return () => {
      un();
      cancelAnimationFrame(raf.current);
    };
  }, [draw]);

  // мышь: тянуть — сдвиг, колесо/двойной щелчок — зум, щелчок по треку — курсор
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let drag: { x: number; y: number; moved: boolean } | null = null;
    const local = (e: MouseEvent): [number, number] => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const onWheel = (e: WheelEvent) => {
      if (!view.current) return;
      e.preventDefault();
      const [sx, sy] = local(e);
      view.current = zoomView(view.current, w, MAP_H, sx, sy, e.deltaY > 0 ? -1 : 1, LAYER_MAX_Z[layer]);
      draw();
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, moved: false };
      el.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!drag || !view.current) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      view.current = { ...view.current, cx: view.current.cx - dx, cy: view.current.cy - dy };
      drag.x = e.clientX;
      drag.y = e.clientY;
      draw();
    };
    const onUp = (e: PointerEvent) => {
      if (drag && !drag.moved && view.current) {
        const [sx, sy] = local(e);
        const i = nearestPoint(track, view.current, w, MAP_H, sx, sy);
        if (i !== null) jumpTo(track[i].t);
      }
      drag = null;
    };
    const onDbl = (e: MouseEvent) => {
      if (!view.current) return;
      const [sx, sy] = local(e);
      view.current = zoomView(view.current, w, MAP_H, sx, sy, 1, LAYER_MAX_Z[layer]);
      draw();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("dblclick", onDbl);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("dblclick", onDbl);
    };
  }, [draw, track, w, layer]);

  return (
    <div className="bb-map" ref={wrap}>
      <canvas ref={canvas} />
      <button
        className="btn small ghost bb-map-fit"
        title={t("Вписать весь трек")}
        onClick={() => {
          view.current = null;
          draw();
        }}
      >
        <Locate size={14} />
      </button>
    </div>
  );
}

// ---- профиль: высота и рельеф ----

function ProfileStrip({ track, profile }: { track: TrackPoint[]; profile: Profile }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const w = useWidth(wrap);
  const t0 = track[0].t;
  const t1 = track[track.length - 1].t;

  const draw = useCallback(() => {
    const c = canvas.current;
    if (!c || w <= 0 || !profile.points.length) return;
    const ctx = fitCanvas(c, w, PROFILE_H);
    if (!ctx) return;
    const pts = profile.points;
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) {
      lo = Math.min(lo, p.alt, p.ground ?? p.alt);
      hi = Math.max(hi, p.alt, p.ground ?? p.alt);
    }
    const pad = Math.max(3, (hi - lo) * 0.12);
    lo -= pad;
    hi += pad;
    const L = 44, R = 8, T = 6, B = 16;
    const x = (tt: number) => L + ((tt - t0) / Math.max(1e-6, t1 - t0)) * (w - L - R);
    const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (PROFILE_H - T - B);

    ctx.font = THEME.font;
    ctx.fillStyle = THEME.label;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(`${Math.round(hi)} ${t("м")}`, L - 6, y(hi - pad));
    ctx.fillText(`${Math.round(lo)} ${t("м")}`, L - 6, y(lo + pad));
    ctx.strokeStyle = THEME.grid;
    ctx.beginPath();
    ctx.moveTo(L, y(hi - pad));
    ctx.lineTo(w - R, y(hi - pad));
    ctx.moveTo(L, y(lo + pad));
    ctx.lineTo(w - R, y(lo + pad));
    ctx.stroke();

    // рельеф — заливка до низа
    const ground = pts.filter((p) => p.ground !== null);
    if (ground.length > 1) {
      ctx.fillStyle = "rgba(160, 120, 70, 0.45)";
      ctx.strokeStyle = "#b08a58";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x(ground[0].t), PROFILE_H - B);
      for (const p of ground) ctx.lineTo(x(p.t), y(p.ground!));
      ctx.lineTo(x(ground[ground.length - 1].t), PROFILE_H - B);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ground.forEach((p, i) => (i ? ctx.lineTo(x(p.t), y(p.ground!)) : ctx.moveTo(x(p.t), y(p.ground!))));
      ctx.stroke();
    }
    // высота аппарата
    ctx.strokeStyle = "#7fd3ff";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(x(p.t), y(p.alt)) : ctx.moveTo(x(p.t), y(p.alt))));
    ctx.stroke();

    // самый низкий просвет
    const mc = profile.minClear;
    if (mc) {
      const p = pts.find((q) => q.t === mc.t);
      if (p && p.ground !== null) {
        ctx.strokeStyle = mc.clear < 10 ? "#ff6b6b" : "#ffcf6e";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x(p.t), y(p.alt));
        ctx.lineTo(x(p.t), y(p.ground));
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // курсор
    const cur = useBb.getState().cursor;
    if (cur >= t0 && cur <= t1) {
      ctx.strokeStyle = THEME.cursor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x(cur), T);
      ctx.lineTo(x(cur), PROFILE_H - B);
      ctx.stroke();
    }
    ctx.fillStyle = THEME.label;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(formatTime(t0, 1), L, PROFILE_H - 3);
    ctx.textAlign = "right";
    ctx.fillText(formatTime(t1, 1), w - R, PROFILE_H - 3);
  }, [w, profile, t0, t1]);

  useEffect(() => {
    draw();
    return useBb.subscribe((s, p) => {
      if (s.cursor !== p.cursor) draw();
    });
  }, [draw]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let down = false;
    const set = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const k = (e.clientX - r.left - 44) / Math.max(1, r.width - 52);
      jumpTo(t0 + Math.max(0, Math.min(1, k)) * (t1 - t0));
    };
    const onDown = (e: PointerEvent) => {
      down = true;
      el.setPointerCapture(e.pointerId);
      set(e);
    };
    const onMove = (e: PointerEvent) => down && set(e);
    const onUp = () => (down = false);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
    };
  }, [t0, t1]);

  return (
    <div className="bb-profile" ref={wrap}>
      <canvas ref={canvas} />
    </div>
  );
}

// ---- видео очков ----

function loadOffsets(): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(VIDEO_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function VideoPane({ url, name, flight, onClose }: { url: string; name: string; flight: Flight; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const label = useBb((s) => s.source?.label ?? "");
  const key = `${label}#${flight.number}`;
  const [offset, setOffset] = useState(() => loadOffsets()[key] ?? videoOffsetGuess(flight));
  const [outside, setOutside] = useState(false);

  const shift = (d: number) => {
    const next = Math.round((offset + d) * 100) / 100;
    setOffset(next);
    try {
      const all = loadOffsets();
      all[key] = next;
      localStorage.setItem(VIDEO_KEY, JSON.stringify(all));
    } catch {
      // нет хранилища — сдвиг только до закрытия
    }
  };

  useEffect(() => {
    const sync = () => {
      const v = video.current;
      if (!v || !(v.readyState >= 1)) return;
      const bb = useBb.getState();
      const vt = videoTimeAt(bb.cursor, offset, v.duration);
      setOutside(vt === null);
      if (vt === null) {
        if (!v.paused) v.pause();
        return;
      }
      if (bb.playing) {
        v.playbackRate = Math.max(0.0625, Math.min(16, bb.speed));
        if (Math.abs(v.currentTime - vt) > 0.35) v.currentTime = vt;
        if (v.paused) void v.play().catch(() => undefined);
      } else {
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - vt) > 0.03) v.currentTime = vt;
      }
    };
    sync();
    const v = video.current;
    v?.addEventListener("loadedmetadata", sync);
    const un = useBb.subscribe((s, p) => {
      if (s.cursor !== p.cursor || s.playing !== p.playing || s.speed !== p.speed) sync();
    });
    return () => {
      un();
      v?.removeEventListener("loadedmetadata", sync);
    };
  }, [offset, url]);

  return (
    <div className="bb-video">
      <video ref={video} src={url} muted playsInline preload="auto" />
      {outside && <div className="bb-video-out">{t("Видео не покрывает этот момент")}</div>}
      <div className="bb-video-bar">
        <span className="muted ellipsis" title={name}>{name}</span>
        <span className="grow" />
        <span className="hint">{t("начало видео")}</span>
        <button className="btn small ghost" onClick={() => shift(-1)}>−1</button>
        <button className="btn small ghost" onClick={() => shift(-0.1)}>−0.1</button>
        <span className="mono">{formatTime(offset, 0.01)}</span>
        <button className="btn small ghost" onClick={() => shift(0.1)}>+0.1</button>
        <button className="btn small ghost" onClick={() => shift(1)}>+1</button>
        <button className="btn small ghost" onClick={onClose} title={t("Убрать видео")}>
          <X size={13} />
        </button>
      </div>
    </div>
  );
}

// ---- карточка ----

const LAYERS: [MapLayer, () => string][] = [
  ["topo", () => t("Рельеф")],
  ["osm", () => t("Схема")],
  ["sat", () => t("Снимки")],
];

function MapCard({ flight, track }: { flight: Flight; track: TrackPoint[] }) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "0");
  const [layer, setLayer] = useState<MapLayer>(() => {
    const v = localStorage.getItem(LAYER_KEY);
    return v === "osm" || v === "sat" || v === "topo" ? v : "topo";
  });
  const [colorBy, setColorBy] = useState<ColorBy>("alt");
  const [follow, setFollow] = useState(true);
  const [video, setVideo] = useState<{ url: string; name: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const profile = useProfile(flight, track);

  useEffect(() => () => {
    if (video) URL.revokeObjectURL(video.url);
  }, [video]);

  const values = useMemo<(number | null)[]>(() => {
    if (colorBy === "speed") return track.map((p) => p.speed);
    const h = heightSource(flight, track);
    if (colorBy === "alt") return track.map((p) => h.at(p.t));
    const byT = new Map(profile.points.map((p) => [p.t, p.ground === null ? null : p.alt - p.ground]));
    return track.map((p) => byT.get(p.t) ?? null);
  }, [colorBy, flight, track, profile]);
  const range = useMemo(() => valueRange(values), [values]);
  const hasGround = profile.points.some((p) => p.ground !== null);

  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(OPEN_KEY, open ? "0" : "1");
    } catch {
      // не страшно
    }
  };
  const pickLayer = (l: MapLayer) => {
    setLayer(l);
    try {
      localStorage.setItem(LAYER_KEY, l);
    } catch {
      // не страшно
    }
  };
  const unit = colorBy === "speed" ? t("м/с") : t("м");
  const last = track[track.length - 1];

  return (
    <div className="bb-card bb-mapcard">
      <div className="bb-card-head">
        <button className="bb-card-head clickable" onClick={toggle} style={{ width: "auto" }}>
          <MapIcon size={14} /> <span>{t("Полёт на карте")}</span>
          <span className="hint">{fmtDist(last.dist)}</span>
        </button>
        {open && (
          <div className="bb-map-tools">
            <div className="seg" role="group">
              {LAYERS.map(([id, label]) => (
                <button key={id} className={layer === id ? "on" : ""} onClick={() => pickLayer(id)}>
                  {label()}
                </button>
              ))}
            </div>
            <div className="seg" role="group" title={t("Цвет трека")}>
              <button className={colorBy === "alt" ? "on" : ""} onClick={() => setColorBy("alt")}>{t("Высота")}</button>
              <button className={colorBy === "speed" ? "on" : ""} onClick={() => setColorBy("speed")}>{t("Скорость")}</button>
              <button
                className={colorBy === "agl" ? "on" : ""}
                disabled={!hasGround}
                onClick={() => setColorBy("agl")}
                title={hasGround ? t("Высота над рельефом под аппаратом") : t("Нет высот рельефа: нужна сеть один раз")}
              >
                {t("Над землёй")}
              </button>
            </div>
            {range && (
              <span className="bb-map-legend">
                <span className="mono">{Math.round(range[0])}</span>
                <i />
                <span className="mono">{Math.round(range[1])} {unit}</span>
              </span>
            )}
            <button className={`btn small ghost${follow ? " on" : ""}`} onClick={() => setFollow(!follow)} title={t("Карта идёт за аппаратом")}>
              <Navigation size={13} /> {t("Следить")}
            </button>
            <button className="btn small ghost" onClick={() => file.current?.click()} title={t("Видео очков или DVR — идёт вместе с журналом")}>
              <Film size={13} /> {t("Видео")}
            </button>
            <input
              ref={file}
              type="file"
              accept="video/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) setVideo({ url: URL.createObjectURL(f), name: f.name });
                e.target.value = "";
              }}
            />
          </div>
        )}
      </div>
      {open && (
        <>
          <div className={`bb-map-row${video ? " with-video" : ""}`}>
            <MapCanvas flight={flight} track={track} layer={layer} values={values} follow={follow} />
            {video && <VideoPane url={video.url} name={video.name} flight={flight} onClose={() => setVideo(null)} />}
          </div>
          <ProfileStrip track={track} profile={profile} />
          <div className="bb-map-foot hint">
            {hasGround
              ? profile.minClear && profile.minClear.clear < 0
                ? t("Трек уходит ниже рельефа (на {m} м в {time}): высота или карта врут — проверьте барометр и место взлёта", {
                    m: Math.round(-profile.minClear.clear),
                    time: formatTime(profile.minClear.t, 0.1),
                  })
                : profile.minClear
                ? t("Самый низкий просвет над рельефом: {m} м на {time} (рельеф ~30 м сетка: лес и дома не видны)", {
                    m: Math.round(profile.minClear.clear),
                    time: formatTime(profile.minClear.t, 0.1),
                  })
                : t("Высота — от места взлёта; рельеф — по тайлам высот")
              : t("Рельеф не загружен (нет сети) — только высота от места взлёта")}
          </div>
        </>
      )}
    </div>
  );
}

/** Карта полёта, если в журнале есть хотя бы две точки GPS с фиксом. */
export function FlightMap({ flight }: { flight: Flight }) {
  const track = useMemo(() => flightTrack(flight), [flight]);
  if (track.length < 2) return null;
  return <MapCard flight={flight} track={track} />;
}
