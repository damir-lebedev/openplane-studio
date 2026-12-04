// Полёты → миссия самолёта (P76b; прошивка — autopilot/Mission.h, режим AUTO).
// Карта P16: щелчок — новая точка в конец, точку можно тащить, правый щелчок —
// дом (место взлёта). Справа — список: действие, высота над домом, круги,
// скорость, радиус. Под картой — профиль над рельефом (тайлы высот):
// красным — ниже земли, жёлтым — ниже деревьев. «Загрузить в плату» —
// "mis clear / wp / save N crc", «Прочитать с платы» — "mis get".
// Миссия хранится в ангаре рядом с plane.json (mission.json).

import { ArrowDown, ArrowUp, Download, Home, Locate, Route, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api, errorText } from "../../api";
import {
  demTilesFor,
  fitView,
  groundAt,
  LAYER_MAX_Z,
  MapLayer,
  MapView,
  screenOf,
  TILE,
  visibleTiles,
  worldToLatLon,
  zoomView,
} from "../../core/flightMap";
import {
  ACTIONS,
  collectGet,
  cruiseAmpsFromLog,
  emptyMission,
  MAX_POINTS,
  MissionAction,
  MissionDoc,
  MissionPoint,
  missionCrc,
  missionProblems,
  missionProfile,
  MissionProfile,
  newPoint,
  planStats,
  TREES_M,
  uploadCommands,
  uploadResult,
} from "../../core/mission";
import { effectiveParam } from "../../core/project";
import { N_, t } from "../../i18n";
import { useApp } from "../../store";
import { fitCanvas, formatTime, THEME } from "../blackbox/draw";
import { useLive } from "../live/LiveWidgets";
import { demTiles, loadDem, tileErrorAt, tileImage, tileOrParent } from "../map/tiles";
import "../../blackbox.css";
import "./mission.css";

const MAP_H = 460;
const PROFILE_H = 120;
const VIEW_KEY = "openplane.mission.view";
const LAYER_KEY = "openplane.bbmap.layer";
const LAYERS: [MapLayer, () => string][] = [
  ["osm", () => t("Схема")],
  ["topo", () => t("Рельеф")],
  ["sat", () => t("Снимки")],
];
const ACTION_LABEL: Record<MissionAction, string> = { WP: N_("Точка"), LOITER: N_("Круги"), LAND: N_("Посадка") };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Строки консоли, пришедшие после seq0. */
function freshLines(seq0: number): string[] {
  const st = useApp.getState();
  return st.consoleLines.slice(-Math.min(st.consoleSeq - seq0, st.consoleLines.length));
}

async function waitLines<T>(seq0: number, pick: (lines: string[]) => T | null, ms: number): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const r = pick(freshLines(seq0));
    if (r || Date.now() > end) return r;
    await sleep(80);
  }
}

function logbookEntries(): { craft: string; vehicle: string; mah: number | null; armedS: number }[] {
  try {
    return Object.values(JSON.parse(localStorage.getItem("openplane.logbook.v3") ?? "{}"));
  } catch {
    return [];
  }
}

function fmtDist(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} ${t("км")}` : `${Math.round(m)} ${t("м")}`;
}

const num = (v: unknown, dflt: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : dflt);

/** Метров в пикселе карты на широте lat. */
const mPerPx = (lat: number, z: number) => (40075016.7 * Math.cos((lat * Math.PI) / 180)) / (TILE * 2 ** z);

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

// ---------------- карта ----------------

function MissionMap({ doc, change, selected, select, layer, loiterR }: {
  doc: MissionDoc;
  change: (f: (d: MissionDoc) => MissionDoc) => void;
  selected: number | null;
  select: (i: number | null) => void;
  layer: MapLayer;
  loiterR: number;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const w = useWidth(wrap);
  const view = useRef<MapView | null>(null);
  const raf = useRef(0);
  const live = useLive();
  const pts = doc.points;
  const home = doc.home ?? null;
  const docRef = useRef(doc);
  docRef.current = doc;

  const fit = useCallback(() => {
    const all = [...pts.map((p) => ({ lat: p.lat, lon: p.lon })), ...(home ? [{ lat: home[0], lon: home[1] }] : [])];
    if (!all.length && live?.pos) all.push({ lat: live.pos[0], lon: live.pos[1] });
    if (all.length) {
      const v = fitView(all, w, MAP_H, Math.min(17, LAYER_MAX_Z[layer]), 60);
      view.current = all.length === 1 ? { ...v, z: Math.min(v.z, 16), ...centerAt(all[0], Math.min(v.z, 16)) } : v;
    } else {
      try {
        view.current = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null") ?? fitView([], w, MAP_H);
      } catch {
        view.current = fitView([], w, MAP_H);
      }
    }
  }, [pts, home, live?.pos, w, layer]);

  const draw = useCallback(() => {
    const c = canvas.current;
    if (!c || w <= 0) return;
    const ctx = fitCanvas(c, w, MAP_H);
    if (!ctx) return;
    if (!view.current) fit();
    const v = view.current!;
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
      ctx.fillStyle = "rgba(8, 14, 22, 0.28)";
      ctx.fillRect(0, 0, w, MAP_H);
    }
    const at = (lat: number, lon: number) => screenOf(v, w, MAP_H, lat, lon);
    const cur = live?.wp && live.wp[0] > 0 ? live.wp[0] - 1 : null;

    // маршрут: от дома пунктиром, дальше сплошной
    const xy = pts.map((p) => at(p.lat, p.lon));
    ctx.lineJoin = ctx.lineCap = "round";
    if (home && xy.length) {
      const [hx, hy] = at(home[0], home[1]);
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = "rgba(127, 211, 255, 0.7)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(xy[0][0], xy[0][1]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const [width, color] of [[6, "rgba(0,0,0,0.55)"], [3, "#7fd3ff"]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      xy.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    }
    // стрелки направления посередине участков
    ctx.fillStyle = "#7fd3ff";
    for (let i = 1; i < xy.length; i++) {
      const [x0, y0] = xy[i - 1];
      const [x1, y1] = xy[i];
      if (Math.hypot(x1 - x0, y1 - y0) < 40) continue;
      const a = Math.atan2(y1 - y0, x1 - x0);
      ctx.save();
      ctx.translate((x0 + x1) / 2, (y0 + y1) / 2);
      ctx.rotate(a);
      ctx.beginPath();
      ctx.moveTo(6, 0);
      ctx.lineTo(-5, -5);
      ctx.lineTo(-5, 5);
      ctx.fill();
      ctx.restore();
    }
    // круги LOITER — настоящим радиусом
    pts.forEach((p, i) => {
      if (p.action !== "LOITER") return;
      const r = (p.radius || loiterR) / mPerPx(p.lat, v.z);
      ctx.strokeStyle = "rgba(255, 200, 90, 0.85)";
      ctx.lineWidth = 2;
      ctx.setLineDash(p.turns ? [] : [4, 4]);
      ctx.beginPath();
      ctx.arc(xy[i][0], xy[i][1], r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    });
    // дом
    if (home) {
      const [hx, hy] = at(home[0], home[1]);
      ctx.fillStyle = "#3ecf8e";
      ctx.strokeStyle = "#08131c";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(hx, hy - 11);
      ctx.lineTo(hx + 10, hy - 2);
      ctx.lineTo(hx + 7, hy - 2);
      ctx.lineTo(hx + 7, hy + 8);
      ctx.lineTo(hx - 7, hy + 8);
      ctx.lineTo(hx - 7, hy - 2);
      ctx.lineTo(hx - 10, hy - 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    // точки
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold 11px Inter Variable, Segoe UI, sans-serif";
    pts.forEach((p, i) => {
      const [x, y] = xy[i];
      const fill = p.action === "LAND" ? "#ff7a59" : p.action === "LOITER" ? "#ffc85a" : "#2fa8e0";
      if (i === cur) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(x, y, 17, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = fill;
      ctx.strokeStyle = i === selected ? "#ffffff" : "#08131c";
      ctx.lineWidth = i === selected ? 3 : 2;
      ctx.beginPath();
      ctx.arc(x, y, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#08131c";
      ctx.fillText(p.action === "LAND" ? "L" : String(i + 1), x, y + 0.5);
      ctx.fillStyle = "#e7eef6";
      ctx.font = THEME.mono;
      ctx.fillText(`${p.alt} ${t("м")}`, x, y + 21);
      ctx.font = "bold 11px Inter Variable, Segoe UI, sans-serif";
    });
    // самолёт по GPS
    if (live?.pos) {
      const [px, py] = at(live.pos[0], live.pos[1]);
      const yaw = ((live.att?.[2] ?? live.hdg ?? 0) * Math.PI) / 180;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(yaw);
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#08131c";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -12);
      ctx.lineTo(8, 9);
      ctx.lineTo(0, 5);
      ctx.lineTo(-8, 9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    if (Date.now() - tileErrorAt < 20000) {
      ctx.fillStyle = "rgba(8, 14, 22, 0.78)";
      ctx.fillRect(8, 8, 260, 22);
      ctx.fillStyle = "#ffc85a";
      ctx.font = THEME.font;
      ctx.fillText(t("Нет сети: видны только скачанные раньше тайлы"), 14, 23);
    }
  }, [w, layer, pts, home, selected, live, loiterR, fit]);

  useEffect(() => {
    draw();
  }, [draw]);

  // мышь: тащить точку, двигать карту, щелчок — новая точка, правый — дом
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let drag: { x: number; y: number; moved: boolean; point: number | null } | null = null;
    const local = (e: MouseEvent): [number, number] => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const latLonAt = (sx: number, sy: number): [number, number] => {
      const v = view.current!;
      return worldToLatLon(v.cx + sx - w / 2, v.cy + sy - MAP_H / 2, v.z);
    };
    const hit = (sx: number, sy: number): number | null => {
      const v = view.current;
      if (!v) return null;
      let best: number | null = null;
      let bestD = 14;
      docRef.current.points.forEach((p, i) => {
        const [x, y] = screenOf(v, w, MAP_H, p.lat, p.lon);
        const d = Math.hypot(x - sx, y - sy);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      return best;
    };
    const saveView = () => localStorage.setItem(VIEW_KEY, JSON.stringify(view.current));
    const onWheel = (e: WheelEvent) => {
      if (!view.current) return;
      e.preventDefault();
      const [sx, sy] = local(e);
      view.current = zoomView(view.current, w, MAP_H, sx, sy, e.deltaY > 0 ? -1 : 1, LAYER_MAX_Z[layer]);
      saveView();
      draw();
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const [sx, sy] = local(e);
      const point = hit(sx, sy);
      drag = { x: e.clientX, y: e.clientY, moved: false, point };
      if (point !== null) select(point);
      el.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!drag || !view.current) {
        el.style.cursor = view.current && hit(...local(e)) !== null ? "pointer" : "";
        return;
      }
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      if (drag.point !== null) {
        const [lat, lon] = latLonAt(...local(e));
        const i = drag.point;
        change((d) => ({ ...d, points: d.points.map((p, k) => (k === i ? { ...p, lat, lon } : p)) }));
        return;
      }
      view.current = { ...view.current, cx: view.current.cx - dx, cy: view.current.cy - dy };
      drag.x = e.clientX;
      drag.y = e.clientY;
      draw();
    };
    const onUp = (e: PointerEvent) => {
      if (drag && !drag.moved && drag.point === null && view.current) {
        const [lat, lon] = latLonAt(...local(e));
        const n = docRef.current.points.length;
        if (n < MAX_POINTS) {
          change((d) => {
            const last = d.points[d.points.length - 1];
            // после посадки точек не бывает: новая встаёт перед ней
            if (last?.action === "LAND") return { ...d, points: [...d.points.slice(0, -1), newPoint(lat, lon, d.points[d.points.length - 2] ?? last), last] };
            return { ...d, points: [...d.points, newPoint(lat, lon, last)] };
          });
          const last = docRef.current.points[n - 1];
          select(last?.action === "LAND" ? n - 1 : n);
        }
      }
      if (drag?.moved && drag.point === null) saveView();
      drag = null;
    };
    const onContext = (e: MouseEvent) => {
      e.preventDefault();
      if (!view.current) return;
      const [lat, lon] = latLonAt(...local(e));
      change((d) => ({ ...d, home: [lat, lon] }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("contextmenu", onContext);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("contextmenu", onContext);
    };
  }, [draw, w, layer, change, select]);

  return (
    <div className="bb-map mission-map" ref={wrap} style={{ height: MAP_H }}>
      <canvas ref={canvas} data-testid="mission-map" />
      <button
        className="btn small ghost bb-map-fit"
        title={t("Показать весь маршрут")}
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

function centerAt(p: { lat: number; lon: number }, z: number): { cx: number; cy: number } {
  const v = fitView([p], 1, 1, z, 0);
  return { cx: v.cx, cy: v.cy };
}

// ---------------- профиль ----------------

function ProfileStrip({ profile, selected }: { profile: MissionProfile; selected: number | null }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const w = useWidth(wrap);
  useEffect(() => {
    const c = canvas.current;
    if (!c || w <= 0) return;
    const ctx = fitCanvas(c, w, PROFILE_H);
    if (!ctx) return;
    ctx.clearRect(0, 0, w, PROFILE_H);
    const P = profile.points;
    if (P.length < 2) return;
    const total = P[P.length - 1].dist || 1;
    let lo = 0;
    let hi = 10;
    for (const p of P) {
      lo = Math.min(lo, p.alt, p.ground ?? 0);
      hi = Math.max(hi, p.alt, p.ground ?? 0);
    }
    hi += (hi - lo) * 0.1;
    const L = 40;
    const X = (d: number) => L + (d / total) * (w - L - 8);
    const Y = (h: number) => 8 + (1 - (h - lo) / (hi - lo)) * (PROFILE_H - 24);
    ctx.font = THEME.mono;
    ctx.fillStyle = THEME.label;
    ctx.fillText(`${Math.round(hi)} ${t("м")}`, 2, 14);
    ctx.fillText(`${Math.round(lo)}`, 2, PROFILE_H - 16);
    // выбранный участок
    if (selected !== null) {
      const seg = P.filter((p) => p.to === selected);
      if (seg.length) {
        ctx.fillStyle = "rgba(127, 211, 255, 0.08)";
        ctx.fillRect(X(seg[0].dist), 0, X(seg[seg.length - 1].dist) - X(seg[0].dist), PROFILE_H - 16);
      }
    }
    // рельеф
    if (P.some((p) => p.ground !== null)) {
      ctx.fillStyle = "rgba(120, 95, 60, 0.55)";
      ctx.beginPath();
      ctx.moveTo(X(P[0].dist), Y(lo));
      for (const p of P) ctx.lineTo(X(p.dist), Y(p.ground ?? lo));
      ctx.lineTo(X(P[P.length - 1].dist), Y(lo));
      ctx.closePath();
      ctx.fill();
      // полоса деревьев над рельефом
      ctx.strokeStyle = "rgba(90, 160, 90, 0.45)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      P.forEach((p, i) => (p.ground === null ? null : i ? ctx.lineTo(X(p.dist), Y(p.ground + TREES_M)) : ctx.moveTo(X(p.dist), Y(p.ground + TREES_M))));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // самолёт: цвет по запасу
    ctx.lineWidth = 2.5;
    for (let i = 1; i < P.length; i++) {
      const p = P[i];
      const clear = p.ground === null ? null : p.alt - p.ground;
      ctx.strokeStyle = clear === null ? "#7fd3ff" : clear < 0 ? "#ff5c5c" : clear < TREES_M ? "#ffc85a" : "#7fd3ff";
      ctx.beginPath();
      ctx.moveTo(X(P[i - 1].dist), Y(P[i - 1].alt));
      ctx.lineTo(X(p.dist), Y(p.alt));
      ctx.stroke();
    }
    ctx.fillStyle = THEME.label;
    ctx.fillText("0", L, PROFILE_H - 3);
    const end = fmtDist(total);
    ctx.fillText(end, w - 8 - ctx.measureText(end).width, PROFILE_H - 3);
  }, [profile, w, selected]);
  return (
    <div ref={wrap} className="mission-profile">
      <canvas ref={canvas} />
    </div>
  );
}

// ---------------- список точек ----------------

function PointRow({ p, i, n, sel, onSelect, set, remove, move, legM }: {
  p: MissionPoint;
  i: number;
  n: number;
  sel: boolean;
  onSelect: () => void;
  set: (patch: Partial<MissionPoint>) => void;
  remove: () => void;
  move: (d: -1 | 1) => void;
  legM: number | null;
}) {
  const numIn = (value: number, onValue: (v: number) => void, title: string, min: number, max: number, placeholder?: string) => (
    <input
      type="number"
      className="mission-num"
      title={title}
      aria-label={title}
      min={min}
      max={max}
      value={value || (placeholder ? "" : 0)}
      placeholder={placeholder}
      onChange={(e) => onValue(Math.max(min, Math.min(max, Math.round(Number(e.target.value) || 0))))}
    />
  );
  return (
    <div className={`mission-row${sel ? " sel" : ""}`} onClick={onSelect}>
      <span className={`mission-badge a-${p.action}`}>{p.action === "LAND" ? "L" : i + 1}</span>
      <select value={p.action} aria-label={t("Действие")} onChange={(e) => {
        const action = e.target.value as MissionAction;
        // посадка — на землю: высота 0 над домом (выше — глиссада начнётся раньше)
        set(action === "LAND" ? { action, alt: Math.min(p.alt, 0) } : { action });
      }}>
        {ACTIONS.map((a) => (
          <option key={a} value={a} disabled={a === "LAND" && i !== n - 1}>
            {t(ACTION_LABEL[a])}
          </option>
        ))}
      </select>
      <label className="mission-field">
        {numIn(p.alt, (v) => set({ alt: v }), t("Высота над домом, м"), -1000, 10000)}
        <span>{t("м")}</span>
      </label>
      <label className="mission-field">
        {numIn(p.speed, (v) => set({ speed: v }), t("Скорость участка, м/с (пусто — круизная)"), 0, 255, t("круиз"))}
        <span>{t("м/с")}</span>
      </label>
      <span className="mission-leg mono">{legM !== null ? fmtDist(legM) : ""}</span>
      <span className="mission-row-tools">
        <button className="btn small ghost" disabled={i === 0} title={t("Выше")} onClick={(e) => (e.stopPropagation(), move(-1))}>
          <ArrowUp size={13} />
        </button>
        <button className="btn small ghost" disabled={i === n - 1} title={t("Ниже")} onClick={(e) => (e.stopPropagation(), move(1))}>
          <ArrowDown size={13} />
        </button>
        <button className="btn small ghost" title={t("Удалить точку")} onClick={(e) => (e.stopPropagation(), remove())}>
          <X size={13} />
        </button>
      </span>
      {p.action === "LOITER" && (
        <div className="mission-row-sub">
          <label className="mission-field">
            {numIn(p.turns, (v) => set({ turns: v }), t("Кругов (0 — без конца)"), 0, 255, "∞")}
            <span>{t("кр.")}</span>
          </label>
          <label className="mission-field">
            {numIn(p.radius, (v) => set({ radius: v }), t("Радиус круга, м (пусто — LOITER_RADIUS_M)"), 0, 10000, "R")}
            <span>{t("м")}</span>
          </label>
        </div>
      )}
    </div>
  );
}

// ---------------- экран ----------------

export function MissionView() {
  const plane = useApp((s) => s.current());
  const manifest = useApp((s) => s.manifest);
  const toast = useApp((s) => s.toast);
  const live = useLive();
  const [doc, setDoc] = useState<MissionDoc | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState<"up" | "get" | null>(null);
  const [layer, setLayer] = useState<MapLayer>(() => (localStorage.getItem(LAYER_KEY) as MapLayer) || "osm");
  const [demRev, setDemRev] = useState(0);
  const saveTimer = useRef(0);
  const planeId = plane?.id ?? null;

  useEffect(() => {
    setDoc(null);
    setSelected(null);
    if (!planeId) return;
    let alive = true;
    api
      .missionLoad(planeId)
      .then((d) => alive && setDoc(d && Array.isArray(d.points) ? d : emptyMission()))
      .catch(() => alive && setDoc(emptyMission()));
    return () => {
      alive = false;
    };
  }, [planeId]);

  const change = useCallback(
    (f: (d: MissionDoc) => MissionDoc) => {
      setDoc((d) => {
        if (!d || !planeId) return d;
        const next = f(d);
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => void api.missionSave(planeId, next).catch((e) => toast("err", errorText(e))), 400);
        return next;
      });
    },
    [planeId, toast],
  );

  const cruiseMs = manifest && plane ? num(effectiveParam(manifest, plane, "CRUISE_AIRSPEED_MS"), 14) : 14;
  const loiterR = manifest && plane ? num(effectiveParam(manifest, plane, "LOITER_RADIUS_M"), 50) : 50;
  const logAmps = useMemo(() => (plane ? cruiseAmpsFromLog(logbookEntries(), plane.name) : null), [plane]);
  const amps = doc?.cruiseAmps ?? logAmps;
  const points = doc?.points ?? [];
  const home = doc?.home ?? (live?.pos ? ([live.pos[0], live.pos[1]] as [number, number]) : null);
  const stats = useMemo(() => planStats(points, home, { cruiseMs, loiterRadiusM: loiterR, cruiseAmps: amps }), [points, home, cruiseMs, loiterR, amps]);
  const problems = useMemo(() => missionProblems(points), [points]);
  const crc = useMemo(() => missionCrc(points), [points]);

  // высоты рельефа под маршрутом
  const pathPts = useMemo(() => {
    const out: { lat: number; lon: number }[] = [];
    let prev = home ? { lat: home[0], lon: home[1] } : points[0];
    for (const p of points) {
      if (!prev) break;
      for (let k = 0; k <= 20; k++) out.push({ lat: prev.lat + ((p.lat - prev.lat) * k) / 20, lon: prev.lon + ((p.lon - prev.lon) * k) / 20 });
      prev = p;
    }
    return out;
  }, [points, home]);
  useEffect(() => {
    let alive = true;
    const need = demTilesFor(pathPts).filter((n) => !demTiles.has(n.key)).slice(0, 48);
    if (!need.length) return;
    void Promise.all(need.map((n) => loadDem(n.z, n.x, n.y))).then(() => alive && setDemRev((r) => r + 1));
    return () => {
      alive = false;
    };
  }, [pathPts]);
  const profile = useMemo(
    () => missionProfile(points, home, (lat, lon) => groundAt(demTiles, lat, lon)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [points, home, demRev],
  );

  if (!plane) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <h1>{t("Полёты")}</h1>
            <p>{t("Выберите самолёт в ангаре — у каждого своя миссия.")}</p>
          </div>
        </div>
      </div>
    );
  }

  const linked = !!live;
  const upload = async () => {
    if (!doc) return;
    setBusy("up");
    try {
      const seq0 = useApp.getState().consoleSeq;
      for (const c of uploadCommands(doc.points)) {
        await api.linkCommand(c);
        await sleep(30);
      }
      const r = await waitLines(seq0, uploadResult, 3000);
      if (!r) toast("err", t("Плата не ответила на загрузку миссии"));
      else if (!r.ok) toast("err", t("Плата не приняла миссию: {e}", { e: r.error ?? "?" }));
      else if (r.crc !== crc) toast("err", t("В плате другая миссия (CRC {a} вместо {b})", { a: r.crc, b: crc }));
      else {
        change((d) => ({ ...d, uploadedCrc: crc }));
        toast("ok", t("Миссия в плате: {n} точек", { n: r.count }));
      }
    } catch (e) {
      toast("err", errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const readBack = async () => {
    setBusy("get");
    try {
      const seq0 = useApp.getState().consoleSeq;
      await api.linkCommand("mis get");
      const got = await waitLines(seq0, collectGet, 3000);
      if (!got) toast("err", t("Плата не ответила: прошивка без режима AUTO?"));
      else if (!got.points.length) toast("info", t("В плате нет миссии"));
      else if (missionCrc(got.points) !== got.reply.crc) toast("err", t("Миссия пришла не целиком — прочитайте ещё раз"));
      else {
        change((d) => ({ ...d, points: got.points, uploadedCrc: got.reply.crc }));
        setSelected(null);
        toast("ok", t("Прочитано с платы: {n} точек", { n: got.points.length }));
      }
    } catch (e) {
      toast("err", errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const setPoint = (i: number, patch: Partial<MissionPoint>) =>
    change((d) => ({ ...d, points: d.points.map((p, k) => (k === i ? { ...p, ...patch } : p)) }));
  const movePoint = (i: number, dir: -1 | 1) =>
    change((d) => {
      const a = d.points.slice();
      const j = i + dir;
      if (j < 0 || j >= a.length) return d;
      [a[i], a[j]] = [a[j], a[i]];
      setSelected(j);
      return { ...d, points: a };
    });
  const pct = stats.mah !== null && doc?.packMah ? Math.round((stats.mah / doc.packMah) * 100) : null;
  const inBoard = doc?.uploadedCrc ? (doc.uploadedCrc === crc ? "same" : "changed") : null;
  const curWp = live?.wp && live.wp[0] > 0 ? live.wp[0] : null;

  return (
    <div className="page mission-page">
      <div className="page-head">
        <div>
          <h1>
            <Route size={22} style={{ verticalAlign: "-3px", marginRight: 8 }} />
            {t("Миссия «{name}»", { name: plane.name })}
          </h1>
          <p>{t("Щелчок по карте — новая точка, точку можно тащить, правый щелчок — дом (место взлёта). Летит в режиме AUTO.")}</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn" disabled={!linked || !!busy} onClick={() => void readBack()} title={linked ? "" : t("Подключите плату")}>
            <Download size={16} />
            {t("Прочитать с платы")}
          </button>
          <button
            className="btn primary"
            disabled={!linked || !!busy || problems.length > 0 || !!live?.arm}
            onClick={() => void upload()}
            title={!linked ? t("Подключите плату") : live?.arm ? t("В ARM миссию не меняем") : problems.join(", ")}
          >
            <Upload size={16} />
            {busy === "up" ? t("Загружаю…") : t("Загрузить в плату")}
          </button>
        </div>
      </div>

      <div className="mission-stats">
        <div>
          <b>{points.length}</b>
          <span>{t("точек из {n}", { n: MAX_POINTS })}</span>
        </div>
        <div>
          <b>{fmtDist(stats.distM)}</b>
          <span>{home ? t("от дома") : t("от первой точки")}</span>
        </div>
        <div>
          <b>
            {formatTime(stats.timeS)}
            {stats.endless ? " + ∞" : ""}
          </b>
          <span>{t("при {v} м/с", { v: cruiseMs })}</span>
        </div>
        <div>
          <b className={pct !== null && pct > 80 ? "bad" : pct !== null && pct > 60 ? "warn" : ""}>
            {stats.mah !== null ? `${Math.round(stats.mah)} ${t("мА·ч")}` : "—"}
            {pct !== null ? ` · ${pct} %` : ""}
          </b>
          <span>
            {t("ток")}{" "}
            <input
              type="number"
              className="mission-num"
              aria-label={t("Ток в круизе, А")}
              title={logAmps !== null ? t("По журналу: {a} А", { a: logAmps }) : t("Ток в круизе, А (журналов этого самолёта нет)")}
              value={amps ?? ""}
              placeholder="А"
              onChange={(e) => change((d) => ({ ...d, cruiseAmps: Number(e.target.value) > 0 ? Number(e.target.value) : null }))}
            />{" "}
            {t("А, батарея")}{" "}
            <input
              type="number"
              className="mission-num"
              aria-label={t("Ёмкость батареи, мА·ч")}
              value={doc?.packMah ?? ""}
              placeholder={t("мА·ч")}
              onChange={(e) => change((d) => ({ ...d, packMah: Number(e.target.value) > 0 ? Number(e.target.value) : null }))}
            />
          </span>
        </div>
        <div>
          <b className={inBoard === "same" ? "ok" : inBoard === "changed" ? "warn" : ""}>
            {inBoard === "same" ? t("в плате") : inBoard === "changed" ? t("изменена") : t("не загружена")}
          </b>
          <span className="mono">
            CRC {crc}
            {curWp ? ` · ${t("летит к {i}", { i: curWp })}` : ""}
          </span>
        </div>
      </div>

      {problems.length > 0 && points.length > 0 && (
        <div className="issue warning" style={{ marginBottom: 10 }}>
          {problems.map((p) => t(p)).join(" · ")}
        </div>
      )}

      <div className="mission-grid">
        <div className="card mission-mapcard">
          <div className="bb-map-tools" style={{ marginBottom: 8 }}>
            <div className="seg" role="group">
              {LAYERS.map(([id, label]) => (
                <button
                  key={id}
                  className={layer === id ? "on" : ""}
                  onClick={() => {
                    setLayer(id);
                    localStorage.setItem(LAYER_KEY, id);
                  }}
                >
                  {label()}
                </button>
              ))}
            </div>
            {live?.pos && (
              <button className="btn small ghost" onClick={() => change((d) => ({ ...d, home: [live.pos![0], live.pos![1]] }))} title={t("Дом — где сейчас самолёт по GPS")}>
                <Home size={13} /> {t("Дом по GPS")}
              </button>
            )}
          </div>
          {doc && <MissionMap doc={doc} change={change} selected={selected} select={setSelected} layer={layer} loiterR={loiterR} />}
          <div className="mission-profile-head">
            <span>{t("Профиль над рельефом")}</span>
            {profile.minClear ? (
              <span className={profile.minClear.clear < 0 ? "bad" : profile.minClear.clear < TREES_M ? "warn" : "ok"}>
                {profile.minClear.clear < 0
                  ? t("ниже земли на участке к точке {i}", { i: profile.minClear.to + 1 })
                  : profile.minClear.clear < TREES_M
                    ? t("запас {m} м у точки {i} — деревья и дома выше?", { m: Math.round(profile.minClear.clear), i: profile.minClear.to + 1 })
                    : t("наименьший запас {m} м", { m: Math.round(profile.minClear.clear) })}
              </span>
            ) : (
              <span className="hint">{points.length ? t("нет высот рельефа: нужна сеть один раз") : ""}</span>
            )}
          </div>
          <ProfileStrip profile={profile} selected={selected} />
        </div>

        <div className="card mission-list">
          <div className="mission-list-head">
            <h3>{t("Точки")}</h3>
            {points.length > 0 && (
              <button
                className="btn small ghost"
                onClick={() => {
                  if (window.confirm(t("Удалить все точки миссии?"))) {
                    change((d) => ({ ...d, points: [] }));
                    setSelected(null);
                  }
                }}
              >
                <Trash2 size={13} /> {t("Очистить")}
              </button>
            )}
          </div>
          {!points.length && <p className="hint">{t("Щёлкните по карте, чтобы поставить первую точку. Последней можно поставить посадку.")}</p>}
          {points.map((p, i) => (
            <PointRow
              key={i}
              p={p}
              i={i}
              n={points.length}
              sel={selected === i}
              onSelect={() => setSelected(i)}
              set={(patch) => setPoint(i, patch)}
              remove={() => {
                change((d) => ({ ...d, points: d.points.filter((_, k) => k !== i) }));
                setSelected(null);
              }}
              move={(dir) => movePoint(i, dir)}
              legM={stats.legs[i] && (i > 0 || home) ? stats.legs[i].distM : null}
            />
          ))}
          {points.length > 0 && points[points.length - 1].action !== "LAND" && (
            <p className="hint">{t("После последней точки самолёт летит домой (RTH). Посадку ставят последней точкой.")}</p>
          )}
          <p className="hint">
            {t("Высота — над домом. Круизная скорость {v} м/с и радиус круга {r} м — из настроек самолёта.", { v: cruiseMs, r: loiterR })}
          </p>
        </div>
      </div>
    </div>
  );
}
