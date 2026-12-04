// Вкладка «Симулятор»: наша прошивка, собранная для ПК (SITL), летает в 3D
// прямо в приложении. Борт — коптер (env sitl) или самолёт (env sitl-plane:
// собирается в копии для сборки текущего самолёта с его plane.json, как перед
// прошивкой). Связь с ней — как с платой (порт tcp:), поэтому консоль,
// настройки и живые кадры работают как на железе. Пульт — настоящий (TX12 и
// др. в режиме USB-джойстика), геймпад или клавиатура; F — «выключить пульт»
// (репетиция failsafe), L — бросок самолёта с руки. Борт — любой из ангара
// (P83): у каждого своя копия сборки и свой «флеш» симулятора. Тумблеры и
// крутилки — клавишами (подсказка — по привязкам борта), отказ ARM и этапы
// автовзлёта — плашкой в HUD, концы осей пульта — калибровкой (P82).
import { Gamepad2, Keyboard, Plane, Play, Power, Radio, RotateCcw, Send, Square, Wrench } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api, errorText, isSimPort, onSimFrame, onTaskLog, SimFrame, SitlStatus, SimVehicle } from "../../api";
import { configHash, toFirmwareConfig } from "../../core/project";
import {
  applyEnds,
  AxisEnds,
  bindingKeys,
  clearEnds,
  crashText,
  defaultRadioMap,
  endsUsable,
  extendEnds,
  gamepadChannels,
  gamepadKnobs,
  hudMode,
  knobStart,
  Knobs,
  lastEvent,
  LAUNCH_COMMAND,
  gamepadToggles,
  InputKind,
  keyboardChannels,
  keyboardStep,
  keyboardToggle,
  KeyState,
  neutral,
  padKind,
  pressedEdges,
  RadioMap,
  radioChannels,
  rcCommand,
  SIM_CHANNELS,
  SimEvent,
  speeds,
  switchPosition,
  Toggles,
} from "../../core/sim";
import { buildState, pickCraft, planeDirKey, simCrafts } from "../../core/simCraft";
import { N_, t } from "../../i18n";
import { useApp } from "../../store";
import { Seg } from "../ui";
import { FrameRef, SimCamera, SimScene } from "./SimScene";
import "../../sim.css";

const MAP_KEY = "openplane.sim.radioMap";
const VEHICLE_KEY = "openplane.sim.vehicle";
const CRAFT_KEY = "openplane.sim.craft";

function loadVehicle(): SimVehicle {
  try {
    return localStorage.getItem(VEHICLE_KEY) === "copter" ? "copter" : "plane";
  } catch {
    return "plane";
  }
}

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* не сохранится — не беда */
  }
}

function recalled(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
const CHANNEL_NAMES = [N_("Крен"), N_("Тангаж"), N_("Газ"), N_("Рысканье"), "ARM", "SwB", N_("Режим"), "SwD", "VrA", "VrB"];

function loadMap(): RadioMap {
  try {
    const raw = localStorage.getItem(MAP_KEY);
    const m = raw ? (JSON.parse(raw) as RadioMap) : null;
    if (Array.isArray(m) && m.length === SIM_CHANNELS) return m;
  } catch {
    /* нет хранилища — по умолчанию */
  }
  return defaultRadioMap();
}

function saveMap(m: RadioMap) {
  try {
    localStorage.setItem(MAP_KEY, JSON.stringify(m));
  } catch {
    /* не сохранится — не беда */
  }
}

function firstPad(): Gamepad | null {
  const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) if (p && p.connected) return p;
  return null;
}

/** Сколько держится плашка события прошивки, мс. */
const EVENT_MS = 8000;

interface Hud {
  frame: SimFrame | null;
  event: SimEvent | null;
  ends: AxisEnds | null;
  ch: number[];
  flightS: number;
}

export function SimView() {
  const settings = useApp((s) => s.settings);
  const link = useApp((s) => s.link);
  const clive = useApp((s) => s.clive);
  const connect = useApp((s) => s.connect);
  const disconnect = useApp((s) => s.disconnect);
  const setSection = useApp((s) => s.setSection);
  const toast = useApp((s) => s.toast);
  const manifest = useApp((s) => s.manifest);
  const planes = useApp((s) => s.planes);
  const currentId = useApp((s) => s.currentId);
  const copters = useApp((s) => s.copters);
  const copterId = useApp((s) => s.copterId);
  const source = settings.firmwareSource ?? "";
  // борт: из ангара (по умолчанию — текущий) или «без ангара» ("") с выбором вида
  const crafts = useMemo(() => simCrafts(planes, copters), [planes, copters]);
  const [chosen, setChosen] = useState<string | null>(() => recalled(CRAFT_KEY));
  const craftId = pickCraft(crafts, chosen, currentId, copterId);
  const craft = crafts.find((c) => c.id === craftId) ?? null;
  const [bareVehicle, setBareVehicle] = useState<SimVehicle>(loadVehicle);
  const vehicle: SimVehicle = craft ? craft.vehicle : bareVehicle;
  const plane = craft?.vehicle === "plane" ? planes.find((p) => p.id === craft.id) ?? null : null;
  // самолёт собирается в своей копии для сборки (там его plane.json); коптер и «без ангара» — в исходниках
  const [dirTick, setDirTick] = useState(0);
  const dir = useMemo(() => (plane ? recalled(planeDirKey(plane.id)) : source), [plane, source, dirTick]);
  // хэш конфигурации самолёта сейчас — сравнить с меткой сборки
  const [want, setWant] = useState<string | null>(null);

  const [status, setStatus] = useState<SitlStatus | null>(null);
  const [building, setBuilding] = useState(false);
  const [starting, setStarting] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [camera, setCamera] = useState<SimCamera>("chase");
  const [inputChoice, setInputChoice] = useState<InputKind | "auto">("auto");
  const [padName, setPadName] = useState<string | null>(null);
  const [radioMap, setRadioMap] = useState<RadioMap>(loadMap);
  const [mapOpen, setMapOpen] = useState(false);
  const [wind, setWind] = useState("0");
  const [hud, setHud] = useState<Hud>({ frame: null, event: null, ends: null, ch: neutral(), flightS: 0 });

  const running = isSimPort(link.port) && link.state === "open";
  const frameRef = useRef<FrameRef>({ frame: null, at: 0, resets: 0 });
  const chRef = useRef<number[]>(neutral());
  const padAxes = useRef<number[]>([]);
  const keys = useRef(new Set<string>());
  // клавиатура — ALTHOLD: газ 50 % держит высоту (в ANGLE клавишами 5" улетает на сотни метров)
  // у самолёта то же положение — SwC посередине (по умолчанию STABILIZE)
  const keyState = useRef<KeyState>({ throttle: 0, toggles: { arm: false, mode: "ALTHOLD", swB: false, swD: false }, knobs: [0, 0] });
  const [rcOff, setRcOff] = useState(false);
  const rcOffRef = useRef(false);
  rcOffRef.current = rcOff;
  const padToggles = useRef<Toggles>({ arm: false, mode: "ALTHOLD", swB: false, swD: false });
  const padKnobs = useRef<Knobs>([0, 0]);
  const padButtons = useRef<boolean[]>([]);
  const flight = useRef({ s: 0, last: 0 });
  // события прошивки из консоли (отказ ARM, автовзлёт) и калибровка концов осей пульта
  const eventRef = useRef<{ seq: number; event: SimEvent | null; at: number }>({ seq: useApp.getState().consoleSeq, event: null, at: 0 });
  const endsRef = useRef<AxisEnds | null>(null);
  // крутилки — в положение по назначению у борта (предел газа открыт, закрылки убраны)
  const bindings = plane?.bindings;
  useEffect(() => {
    const k = knobStart(bindings);
    keyState.current = { ...keyState.current, knobs: k };
    padKnobs.current = k;
  }, [bindings]);

  const refreshStatus = useCallback(async () => {
    if (!dir) return setStatus(null);
    try {
      setStatus(await api.sitlStatus(dir, vehicle));
    } catch {
      setStatus(null);
    }
  }, [dir, vehicle]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    let live = true;
    setWant(null);
    if (!plane || !manifest || !source) return;
    void (async () => {
      try {
        const commit = await api.firmwareCommit(source);
        const hash = await configHash(toFirmwareConfig(manifest, plane), commit);
        if (live) setWant(hash);
      } catch {
        /* не посчитали — не мешаем запуску */
      }
    })();
    return () => {
      live = false;
    };
  }, [plane, manifest, source]);

  const state = buildState(status?.exe ?? null, status?.config ?? null, want);
  const built = state !== "missing";

  // кадры модели — мимо стора (30 Гц), HUD — 10 раз в секунду
  useEffect(() => {
    let off: (() => void) | undefined;
    void onSimFrame((f) => {
      frameRef.current.frame = f;
      frameRef.current.at = performance.now();
    }).then((u) => (off = u));
    const hudTimer = setInterval(() => {
      const f = frameRef.current.frame;
      const now = performance.now();
      if (f?.arm && !f.gnd && flight.current.last) flight.current.s += (now - flight.current.last) / 1000;
      flight.current.last = now;
      const { consoleLines, consoleSeq } = useApp.getState();
      const ev = eventRef.current;
      if (consoleSeq !== ev.seq) {
        const fresh = consoleLines.slice(-Math.min(consoleSeq - ev.seq, consoleLines.length));
        const e = lastEvent(fresh);
        if (e) Object.assign(ev, { event: e, at: now });
        ev.seq = consoleSeq;
      }
      if (ev.event && now - ev.at > EVENT_MS) ev.event = null;
      setHud({ frame: f, event: ev.event, ends: endsRef.current, ch: chRef.current.slice(), flightS: flight.current.s });
    }, 100);
    return () => {
      off?.();
      clearInterval(hudTimer);
    };
  }, []);

  useEffect(() => {
    let off: (() => void) | undefined;
    void onTaskLog((l) => l.task === "build" && setLog((prev) => [...prev.slice(-300), l.line])).then((u) => (off = u));
    return () => off?.();
  }, []);

  // клавиатура: пока открыта вкладка, кроме полей ввода
  useEffect(() => {
    const typing = () => {
      const el = document.activeElement;
      return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
    };
    const down = (e: KeyboardEvent) => {
      if (typing() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === "KeyC" && !e.repeat) {
        setCamera((c) => (c === "chase" ? "fpv" : c === "fpv" ? "ground" : "chase"));
        return;
      }
      if (e.code === "KeyR" && !e.repeat) {
        void api.linkCommand("sim reset").catch(() => {});
        frameRef.current.resets++;
        return;
      }
      if (e.code === "KeyF" && !e.repeat) {
        setRcOff((v) => !v);
        return;
      }
      if (e.code === "KeyL" && !e.repeat) {
        void api.linkCommand(LAUNCH_COMMAND).catch(() => {});
        return;
      }
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
      if (!e.repeat) keyState.current = keyboardToggle(keyState.current, e.code);
      keys.current.add(e.code);
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.code);
    const blur = () => keys.current.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  // пульт 50 Гц: что выбрано (или что подключено), — в симулятор
  const inputRef = useRef<{ choice: InputKind | "auto"; map: RadioMap }>({ choice: inputChoice, map: radioMap });
  inputRef.current = { choice: inputChoice, map: radioMap };
  const [activeInput, setActiveInput] = useState<InputKind>("keyboard");
  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    let lastKind: InputKind | null = null;
    let lastPad: string | null = null;
    const timer = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const pad = firstPad();
      const { choice, map } = inputRef.current;
      const kind: InputKind = choice !== "auto" ? choice : pad ? padKind(pad) : "keyboard";
      let ch: number[];
      if ((kind === "radio" || kind === "gamepad") && pad) {
        padAxes.current = Array.from(pad.axes);
        if (endsRef.current) endsRef.current = extendEnds(endsRef.current, padAxes.current);
        if (kind === "radio") ch = radioChannels(pad, map);
        else {
          const pressed = pad.buttons.map((b) => b.pressed);
          padToggles.current = gamepadToggles(padToggles.current, pressedEdges(pressed, padButtons.current));
          padButtons.current = pressed;
          padKnobs.current = gamepadKnobs(padKnobs.current, pad, dt);
          ch = gamepadChannels(pad, padToggles.current, padKnobs.current);
        }
      } else {
        keyState.current = keyboardStep(keyState.current, keys.current, dt);
        ch = keyboardChannels(keyState.current, keys.current);
      }
      chRef.current = ch;
      if (kind !== lastKind) setActiveInput((lastKind = kind));
      const name = pad?.id ?? null;
      if (name !== lastPad) setPadName((lastPad = name));
      // «пульт выключен»: каналы не идут — через 0,3 с прошивка видит потерю связи
      if (!rcOffRef.current) void api.linkCommand(rcCommand(ch)).catch(() => {});
    }, 20);
    return () => clearInterval(timer);
  }, [running]);

  function chooseVehicle(v: SimVehicle) {
    setBareVehicle(v);
    remember(VEHICLE_KEY, v);
  }

  function chooseCraft(id: string) {
    setChosen(id);
    remember(CRAFT_KEY, id);
    setError(null);
    setLog([]);
  }

  /** Самолёт из ангара: копия для сборки с его plane.json (как перед прошивкой). */
  async function preparePlane(): Promise<string> {
    if (!plane || !manifest) return source;
    const commit = await api.firmwareCommit(source);
    const config = toFirmwareConfig(manifest, plane);
    config.project = { plane: plane.name, configHash: await configHash(config, commit), commit, boardEnv: plane.board };
    const prepared = await api.firmwarePrepare(source, plane.id);
    const applied = await api.firmwareApply(source, prepared.dir, config);
    if (!applied.ok) throw new Error((applied.errors ?? []).join("\n") || t("Конфигурация не записалась"));
    remember(planeDirKey(plane.id), prepared.dir);
    setDirTick((n) => n + 1);
    return prepared.dir;
  }

  async function build() {
    if (!source) return;
    setBuilding(true);
    setError(null);
    setLog([]);
    try {
      const where = plane ? await preparePlane() : source;
      const ok = await api.sitlBuild(where, vehicle);
      if (!ok) setError(t("Сборка не удалась — смотрите вывод ниже"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBuilding(false);
      void refreshStatus();
    }
  }

  async function start() {
    if (!dir) return;
    setStarting(true);
    setError(null);
    try {
      const port = await api.sitlStart(dir, vehicle, craft?.id ?? null);
      await connect(port, true);
      frameRef.current.resets++;
      flight.current.s = 0;
      setRcOff(false);
    } catch (e) {
      const text = errorText(e);
      if (text.startsWith("SITL_NOT_BUILT")) void refreshStatus();
      else setError(text);
    } finally {
      setStarting(false);
    }
  }

  async function stop() {
    await api.sitlStop().catch(() => {});
    await disconnect(true);
    frameRef.current.frame = null;
  }

  async function resetSettings() {
    await api.sitlReset(vehicle, craft?.id ?? null).catch((e) => toast("err", errorText(e)));
    await disconnect(true);
    frameRef.current.frame = null;
    toast("info", t("Настройки симулятора стёрты — как новая плата"));
  }

  function setWindSpeed(v: string) {
    setWind(v);
    const w = Number(v);
    void api.linkCommand(`sim wind 0 ${w} ${(w * 0.35).toFixed(1)}`).catch(() => {});
  }

  function saveRadioMap(m: RadioMap) {
    setRadioMap(m);
    saveMap(m);
  }

  function backToStart() {
    void api.linkCommand("sim reset").catch(() => {});
    frameRef.current.resets++;
    flight.current.s = 0;
  }

  const f = hud.frame;
  const sp = f ? speeds(f.vel) : { ground: 0, climb: 0 };
  const alt = f ? -f.pos[2] : 0;
  const armSwitch = hud.ch[4] > 1500;
  const isPlane = f ? f.veh === "plane" : vehicle === "plane";
  const mode = hudMode(f, clive?.mode, hud.ch[6]);
  const hint = !f
    ? null
    : rcOff
      ? t("Пульт выключен (F): прошивка в failsafe. F — включить")
      : !f.rc
        ? t("Нет сигнала пульта")
        : f.arm
          ? null
          : armSwitch
            ? hud.event?.warn
              ? null
              : t("ARM не дан: газ вниз, затем снова ARM")
            : isPlane
              ? activeInput === "keyboard"
                ? t("Пробел — ARM, W/S — газ, стрелки — элероны и руль высоты, A/D — руль направления, Shift — полный ход, L — бросок с руки, F — выключить пульт, C — камера, R — на полосу")
                : activeInput === "gamepad"
                  ? t("Газ вниз, A — ARM; L — бросок с руки, F — выключить пульт, C — камера, R — на полосу")
                  : t("Газ вниз и ARM (CH5); SwC — режимы самолёта; L — бросок с руки, F — выключить пульт, R — на полосу")
              : activeInput === "keyboard"
                ? t("Пробел — ARM, W/S — газ, A/D — рысканье, стрелки — наклон, Shift — полный ход, 1/2/3 — режим, C — камера, R — на старт")
                : activeInput === "gamepad"
                  ? t("Газ вниз, A — ARM; X/Y/B — ANGLE/ALTHOLD/ACRO; C — камера, R — на старт")
                  : t("Газ вниз и тумблер ARM (CH5); C — камера, R — на старт");
  // клавиши тумблеров борта: у самолёта — по его привязкам, у коптера — только SwB/SwD/крутилки как есть
  const keysHelp = isPlane && activeInput !== "radio" ? bindingKeys(plane?.bindings, activeInput) : [];

  const inputOptions = useMemo(
    () => [
      { value: "auto" as const, label: t("Авто") },
      { value: "radio" as const, label: t("Пульт") },
      { value: "gamepad" as const, label: t("Геймпад") },
      { value: "keyboard" as const, label: t("Клавиатура") },
    ],
    [],
  );

  if (!source) {
    return (
      <div className="sim sim-empty">
        <div className="sim-card">
          <h2>{t("Симулятор")}</h2>
          <p>{t("Симулятор собирается из исходников прошивки. Укажите их в «Настройках».")}</p>
          <button className="btn primary" onClick={() => setSection("settings")}>
            {t("Открыть настройки")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="sim">
      <div className="sim-bar">
        <div className="sim-title">
          <Gamepad2 size={18} />
          <b>{t("Симулятор")}</b>
          <span className={`sim-dot ${running ? "on" : ""}`} />
          <span className="muted">{running ? t("прошивка летает на ПК") : t("остановлен")}</span>
        </div>
        {running ? (
          <>
            <Seg
              value={camera}
              onChange={setCamera}
              options={[
                { value: "chase", label: t("Сзади") },
                { value: "fpv", label: "FPV" },
                { value: "ground", label: t("С земли") },
              ]}
            />
            <Seg value={inputChoice} onChange={setInputChoice} options={inputOptions} />
            <label className="sim-wind" title={t("Ветер с запада, м/с, с порывами")}>
              {t("Ветер")}
              <select value={wind} onChange={(e) => setWindSpeed(e.target.value)}>
                {["0", "3", "6", "10"].map((v) => (
                  <option key={v} value={v}>
                    {v} {t("м/с")}
                  </option>
                ))}
              </select>
            </label>
            {isPlane && (
              <button className="btn small" onClick={() => void api.linkCommand(LAUNCH_COMMAND).catch(() => {})} title={t("Бросок с руки (L)")}>
                <Send size={14} /> {t("Бросок")}
              </button>
            )}
            <button
              className={`btn small ${rcOff ? "danger" : "ghost"}`}
              onClick={() => setRcOff(!rcOff)}
              title={t("Репетиция failsafe: каналы перестают идти, как при выключенном пульте (F)")}
            >
              <Power size={14} /> {rcOff ? t("Включить пульт") : t("Выключить пульт")}
            </button>
            <button className="btn small" onClick={backToStart} title={isPlane ? t("Самолёт — на полосу (R)") : t("Коптер — на площадку (R)")}>
              <RotateCcw size={14} /> {t("На старт")}
            </button>
            <button className="btn small ghost" onClick={() => void stop()}>
              <Square size={14} /> {t("Остановить")}
            </button>
          </>
        ) : null}
      </div>

      <div className="sim-stage">
        {running ? (
          <>
            <SimScene frameRef={frameRef} camera={camera} vehicle={isPlane ? "plane" : "copter"} />
            <div className="sim-hud">
              <div className="sim-hud-left">
                {craft && <span className="sim-badge src">{craft.name}</span>}
                <span className={`sim-badge ${f?.arm ? "arm" : ""}`}>{f?.arm ? "ARMED" : "DISARMED"}</span>
                <span className="sim-badge mode">
                  {mode}
                  {isPlane ? ` · SwC ${switchPosition(hud.ch[6])}` : ""}
                </span>
                <span className="sim-badge src">
                  {activeInput === "radio" ? <Radio size={13} /> : activeInput === "gamepad" ? <Gamepad2 size={13} /> : <Keyboard size={13} />}
                  {activeInput === "keyboard" ? t("Клавиатура") : padName ?? ""}
                </span>
              </div>
              <div className="sim-hud-right">
                <div>
                  <small>{t("Высота")}</small>
                  <b>{alt.toFixed(1)}</b> {t("м")}
                </div>
                <div>
                  <small>{t("Скорость")}</small>
                  <b>{(sp.ground * 3.6).toFixed(0)}</b> {t("км/ч")}
                </div>
                {isPlane && (
                  <div>
                    <small>{t("Воздушная")}</small>
                    <b>{f?.as !== undefined ? (f.as * 3.6).toFixed(0) : "—"}</b> {t("км/ч")}
                  </div>
                )}
                <div>
                  <small>{t("Вертикальная")}</small>
                  <b>{sp.climb.toFixed(1)}</b> {t("м/с")}
                </div>
                <div>
                  <small>{t("Газ")}</small>
                  <b>{Math.round((hud.ch[2] - 1000) / 10)}</b> %
                </div>
                <div>
                  <small>{t("Батарея")}</small>
                  <b>{f ? f.volts.toFixed(1) : "—"}</b> {t("В")} · {f ? f.amps.toFixed(0) : "—"} {t("А")}
                </div>
                <div>
                  <small>{t("Полёт")}</small>
                  <b>
                    {Math.floor(hud.flightS / 60)}:{String(Math.floor(hud.flightS % 60)).padStart(2, "0")}
                  </b>
                </div>
              </div>
              {camera === "fpv" && <div className="sim-cross" />}
              <div className="sim-sticks">
                <Stick x={hud.ch[3]} y={hud.ch[2]} />
                <Stick x={hud.ch[0]} y={hud.ch[1]} />
              </div>
              {keysHelp.length > 0 && (
                <div className="sim-keys">
                  {keysHelp.map((k) => (
                    <div key={k.channel}>
                      <kbd>{k.key}</kbd> <span className="muted">{k.channel}</span> {k.what}
                    </div>
                  ))}
                </div>
              )}
              {hud.event && !f?.crash && <div className={`sim-event ${hud.event.warn ? "warn" : ""}`}>{hud.event.text}</div>}
              {hint && !f?.crash && <div className="sim-hint">{hint}</div>}
            </div>
            {f?.crash && (
              <div className="sim-crash">
                <b>{crashText(f.crash, f.crashv)}</b>
                <button className="btn small primary" onClick={backToStart}>
                  <RotateCcw size={14} /> {t("На полосу (R)")}
                </button>
              </div>
            )}
            {activeInput === "radio" && (
              <button className="btn small sim-map-btn" onClick={() => setMapOpen(!mapOpen)}>
                <Wrench size={14} /> {t("Каналы пульта")}
              </button>
            )}
            {mapOpen && activeInput === "radio" && (
              <RadioMapPanel
                map={radioMap}
                axes={padAxes.current}
                ch={hud.ch}
                ends={hud.ends}
                onChange={saveRadioMap}
                onCalibrate={(on) => {
                  if (on) endsRef.current = [];
                  else {
                    if (endsRef.current) saveRadioMap(applyEnds(radioMap, endsRef.current));
                    endsRef.current = null;
                  }
                }}
                onClose={() => {
                  endsRef.current = null;
                  setMapOpen(false);
                }}
              />
            )}
          </>
        ) : (
          <div className="sim-empty">
            <div className="sim-card">
              <h2>{t("Наша прошивка летает прямо здесь")}</h2>
              <label className="sim-craft">
                {t("Борт")}
                <select value={craftId} onChange={(e) => chooseCraft(e.target.value)}>
                  {crafts.some((c) => c.vehicle === "plane") && (
                    <optgroup label={t("Самолёты")}>
                      {crafts
                        .filter((c) => c.vehicle === "plane")
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} · {c.board}
                          </option>
                        ))}
                    </optgroup>
                  )}
                  {crafts.some((c) => c.vehicle === "copter") && (
                    <optgroup label={t("Коптеры")}>
                      {crafts
                        .filter((c) => c.vehicle === "copter")
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} · {c.board}
                          </option>
                        ))}
                    </optgroup>
                  )}
                  <option value="">{t("Без ангара — настройки по умолчанию")}</option>
                </select>
              </label>
              {!craft && (
                <Seg
                  value={vehicle}
                  onChange={chooseVehicle}
                  options={[
                    { value: "plane" as const, label: t("Самолёт") },
                    { value: "copter" as const, label: t("Коптер") },
                  ]}
                />
              )}
              {vehicle === "plane" ? (
                <>
                  <p>
                    {t(
                      "Прошивка самолёта, собранная для компьютера: те же режимы, автопилот, возврат домой и failsafe, что на плате, а вместо датчиков — модель полёта. Репетиция первого полёта до поля: STABILIZE → CRUISE → RTH → выключить пульт → посадка.",
                    )}
                  </p>
                  <p className="muted">
                    {plane ? (
                      <>
                        <Plane size={13} /> {t("Настройки — самолёта «{name}» из ангара (как при прошивке).", { name: plane.name })}
                      </>
                    ) : (
                      t("Без ангара — настройки прошивки по умолчанию.")
                    )}
                  </p>
                </>
              ) : (
                <>
                  <p>
                    {t(
                      "Прошивка коптера, собранная для компьютера: те же PID, фильтры, режимы и защиты, что на плате, а вместо датчиков — модель полёта. Настройки, консоль и живые данные работают как с настоящей платой.",
                    )}
                  </p>
                  {craft && (
                    <p className="muted">
                      {t("Коптер «{name}»: свои настройки симулятора; масса, винт и мотор — настройкой copter_build в консоли.", { name: craft.name })}
                    </p>
                  )}
                </>
              )}
              <p className="muted">
                {t("Управление: пульт по USB (режим джойстика), геймпад или клавиатура.")}
              </p>
              {error && <div className="sim-error">{error}</div>}
              {state === "stale" && !building && (
                <div className="sim-error">{t("Пересоберите: настройки самолёта менялись после сборки симулятора.")}</div>
              )}
              <div className="sim-actions">
                {built ? (
                  <button className={`btn ${state === "ready" ? "primary" : "ghost"}`} disabled={starting || building} onClick={() => void start()}>
                    <Play size={15} /> {starting ? t("Запускаю…") : t("Запустить симулятор")}
                  </button>
                ) : null}
                <button className={`btn ${state === "ready" ? "ghost" : "primary"}`} disabled={building || starting} onClick={() => void build()}>
                  <Wrench size={15} /> {building ? t("Собираю…") : built ? t("Пересобрать") : t("Собрать симулятор")}
                </button>
                {built ? (
                  <button className="btn ghost" disabled={building || starting} onClick={() => void resetSettings()}>
                    {t("Стереть настройки симулятора")}
                  </button>
                ) : null}
              </div>
              {!built && !building && (
                <p className="muted">
                  {vehicle === "plane"
                    ? t("Сборка около минуты; после правок самолёта в ангаре — «Пересобрать». Нужен компилятор C++ для компьютера (MinGW).")
                    : t("Сборка один раз, около минуты; нужен компилятор C++ для компьютера (MinGW).")}
                </p>
              )}
              {log.length > 0 && <pre className="sim-log">{log.slice(-14).join("\n")}</pre>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Stick({ x, y }: { x: number; y: number }) {
  const px = ((x - 1000) / 1000) * 100;
  const py = 100 - ((y - 1000) / 1000) * 100;
  return (
    <div className="sim-stick">
      <span style={{ left: `${Math.min(100, Math.max(0, px))}%`, top: `${Math.min(100, Math.max(0, py))}%` }} />
    </div>
  );
}

function RadioMapPanel({
  map,
  axes,
  ch,
  ends,
  onChange,
  onCalibrate,
  onClose,
}: {
  map: RadioMap;
  axes: number[];
  ch: number[];
  /** концы осей, пока идёт калибровка; null — не идёт */
  ends: AxisEnds | null;
  onChange: (m: RadioMap) => void;
  onCalibrate: (on: boolean) => void;
  onClose: () => void;
}) {
  const calibrating = ends !== null;
  const calibrated = map.some((s) => s.lo !== undefined);
  const set = (i: number, patch: Partial<RadioMap[number]>) => onChange(map.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  return (
    <div className="sim-map">
      <div className="sim-map-head">
        <b>{t("Каналы пульта")}</b>
        <span className="muted">
          {calibrating
            ? t("Проведите все стики, тумблеры и крутилки до упоров в обе стороны, затем «Запомнить концы»")
            : t("Подвигайте стиком — полоска канала должна ехать в ту же сторону")}
        </span>
        <button className="btn small ghost" onClick={onClose}>
          {t("Готово")}
        </button>
      </div>
      {map.slice(0, 8).map((src, i) => (
        <div key={i} className="sim-map-row">
          <span className="sim-map-name">
            CH{i + 1} · {t(CHANNEL_NAMES[i])}
          </span>
          <select
            value={src.kind === "none" ? "none" : `${src.kind}:${src.index}`}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "none") set(i, { kind: "none" });
              else {
                const [kind, idx] = v.split(":");
                set(i, { kind: kind as "axis" | "button", index: Number(idx) });
              }
            }}
          >
            <option value="none">{t("нет")}</option>
            {Array.from({ length: Math.max(8, axes.length) }, (_, k) => (
              <option key={`a${k}`} value={`axis:${k}`}>
                {t("Ось")} {k + 1}
              </option>
            ))}
            {Array.from({ length: 16 }, (_, k) => (
              <option key={`b${k}`} value={`button:${k}`}>
                {t("Кнопка")} {k + 1}
              </option>
            ))}
          </select>
          <label className="sim-map-inv">
            <input type="checkbox" checked={src.invert} onChange={(e) => set(i, { invert: e.target.checked })} />
            {t("реверс")}
          </label>
          <div className="sim-map-bar">
            {calibrating && src.kind === "axis" && ends?.[src.index] && (
              <i
                className={endsUsable(ends[src.index]) ? "ok" : ""}
                style={{ left: `${(ends[src.index].lo + 1) * 50}%`, width: `${(ends[src.index].hi - ends[src.index].lo) * 50}%` }}
              />
            )}
            <span style={{ width: `${Math.min(100, Math.max(0, (ch[i] - 1000) / 10))}%` }} />
          </div>
          <span className="sim-map-us">
            {ch[i]} <small>{Math.round((ch[i] - 1500) / 5)}%</small>
          </span>
        </div>
      ))}
      <div className="sim-map-foot">
        <button className={`btn small ${calibrating ? "primary" : ""}`} onClick={() => onCalibrate(!calibrating)}>
          {calibrating ? t("Запомнить концы") : t("Калибровать концы")}
        </button>
        {calibrated && !calibrating && (
          <button className="btn small ghost" onClick={() => onChange(clearEnds(map))}>
            {t("Сбросить концы")}
          </button>
        )}
        <button className="btn small ghost" onClick={() => onChange(defaultRadioMap())}>
          {t("По умолчанию")}
        </button>
      </div>
    </div>
  );
}
