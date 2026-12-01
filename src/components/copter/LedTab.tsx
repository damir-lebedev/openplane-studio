// «LED»: лента WS2812 на площадке LED платы (155, `led` / `color` /
// `mode_color` как в BF). Рама сверху (нос вверху) сеткой 16×16: щелчок по
// клетке — светодиод (номер — порядок по проводу, линия показывает провод),
// справа — что он показывает: функция, надстройки, направления, цвет.
// Предпросмотр живой: ARM, режим, батарея, тревоги — как это будет на раме.
// Палитра (16 цветов) и цвета режимов — кистью: выбрать цвет, щёлкнуть клетку.

import { Eraser, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { tabParams } from "../../core/copterParams";
import {
  clearLedCommand,
  colorCommand,
  cssColor,
  DIRECTION_TITLES,
  DIRECTIONS,
  EMPTY_LED,
  fourArmsPreset,
  Hsv,
  LED_FUNCTIONS,
  LED_GRID,
  LED_MAX,
  LED_MODES,
  LED_OVERLAYS,
  LedConfig,
  ledAt,
  ledCommand,
  ledCount,
  LedPreviewInput,
  LedState,
  ledUsed,
  modeColorCommand,
  nextLedIndex,
  previewColor,
  ringPreset,
  SPECIAL_COLORS,
} from "../../core/ledStrip";
import { t } from "../../i18n";
import { useApp } from "../../store";
import { CommitRange, NeedBoard, ParamList, useCopterBoard, useCopterLink } from "./common";

export function LedTab() {
  return (
    <NeedBoard>
      <LedBody />
    </NeedBoard>
  );
}

const CELL = 22;

function useTicker(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function LedBody() {
  const board = useCopterBoard();
  const cmd = useApp((s) => s.copterCommand);
  const { armed } = useCopterLink();
  const st = board.led;
  const [sel, setSel] = useState(-1);
  const [brush, setBrush] = useState(2);
  const [input, setInput] = useState<LedPreviewInput>({ armed: false, mode: 3, battery: 80, rssi: 90, gps: 2, throttle: 0.3, warning: "", stick: "" });
  const now = useTicker(100);
  const error = board.errors.led || board.errors.color || board.errors.mode_color;

  if (!st) {
    return (
      <div className="card">
        <h3>{t("LED-лента")}</h3>
        <p className="sub">{t("Прошивка платы не знает про ленту — обновите прошивку.")}</p>
      </div>
    );
  }

  const send = (c: string) => void cmd(c);
  const sendAll = async (rows: LedConfig[]) => {
    for (let i = 0; i < LED_MAX; i++) {
      const want = rows[i];
      const have = st.leds[i];
      if (want ? JSON.stringify(want) !== JSON.stringify(have) : ledUsed(have)) await cmd(want ? ledCommand(i, want) : clearLedCommand(i));
    }
    setSel(-1);
  };
  const count = ledCount(st.leds);
  const selected = sel >= 0 && sel < st.leds.length && ledUsed(st.leds[sel]) ? st.leds[sel] : null;
  const update = (patch: Partial<LedConfig>) => selected && send(ledCommand(sel, { ...selected, ...patch }));

  const clickCell = (x: number, y: number) => {
    if (armed) return;
    const at = ledAt(st.leds, x, y);
    if (at >= 0) {
      setSel(at === sel ? -1 : at);
      return;
    }
    if (selected) {
      update({ x, y });   // выбранный — переносим
      return;
    }
    const i = nextLedIndex(st.leds);
    if (i < 0) return;
    send(ledCommand(i, { ...EMPTY_LED, x, y, fn: "F", dirs: [dirOf(x, y)], color: brush }));
    setSel(i);
  };

  return (
    <div className="modes">
      <div className="card">
        <h3>{t("LED-лента")}</h3>
        <p className="sub" style={{ margin: 0 }}>
          {t("Светодиоды WS2812 на площадку LED платы (питание 5 В, земля, сигнал). Щёлкните клетку рамы — там светодиод; номер — его место по проводу (от платы). Справа — что он показывает. Работает и так, как в Betaflight: строки led/color/mode_color из diff переносятся.")}
        </p>
        {error && <p className="hint warn-text">{error}</p>}
        <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}>
          <button className="btn ghost small" disabled={armed} onClick={() => void sendAll(fourArmsPreset())}>
            {t("Шаблон: 4 луча")}
          </button>
          <button className="btn ghost small" disabled={armed} onClick={() => void sendAll(ringPreset(8))}>
            {t("Шаблон: кольцо из 8")}
          </button>
          <button className="btn ghost small" disabled={armed} onClick={() => void sendAll(ringPreset(12))}>
            {t("Шаблон: кольцо из 12")}
          </button>
          <button className="btn ghost small" disabled={armed || count === 0} onClick={() => void sendAll([])}>
            <Eraser size={14} />
            {t("Стереть все")}
          </button>
        </div>
      </div>

      <div className="led-layout">
        <div className="card">
          <svg className="led-frame" viewBox={`0 0 ${LED_GRID * CELL} ${LED_GRID * CELL}`} role="img" aria-label={t("Рама сверху")}>
            <FrameSketch />
            {Array.from({ length: LED_GRID * LED_GRID }, (_, k) => {
              const x = k % LED_GRID;
              const y = Math.floor(k / LED_GRID);
              return <rect key={k} className="led-cell" x={x * CELL + 1} y={y * CELL + 1} width={CELL - 2} height={CELL - 2} rx={4} onClick={() => clickCell(x, y)} />;
            })}
            <WirePath leds={st.leds} />
            {st.leds.map((l, i) => {
              if (!ledUsed(l)) return null;
              const c = previewColor(st, i, input, now);
              const lit = c[2] > 0;
              return (
                <g key={i} className={`led-dot${i === sel ? " on" : ""}`} onClick={() => clickCell(l.x, l.y)}>
                  <circle cx={l.x * CELL + CELL / 2} cy={l.y * CELL + CELL / 2} r={CELL / 2 - 2} fill={lit ? cssColor(c) : "#1a1f24"} style={lit ? { filter: `drop-shadow(0 0 4px ${cssColor(c)})` } : undefined} />
                  <text x={l.x * CELL + CELL / 2} y={l.y * CELL + CELL / 2 + 3.5}>
                    {i + 1}
                  </text>
                </g>
              );
            })}
          </svg>
          <p className="hint">
            {selected ? t("Щелчок по пустой клетке — перенести выбранный светодиод.") : t("Щелчок по пустой клетке — новый светодиод (следующий по проводу).")}{" "}
            {t("Светодиодов: {n} из {max}.", { n: count, max: LED_MAX })}
          </p>
          <Preview input={input} setInput={setInput} />
        </div>

        <div className="card">
          {selected ? (
            <LedEditor index={sel} led={selected} st={st} disabled={armed} onChange={update} onRemove={() => {
              send(clearLedCommand(sel));
              setSel(-1);
            }} onNew={() => setSel(-1)} />
          ) : (
            <>
              <h3>{t("Светодиод")}</h3>
              <p className="sub">{t("Выберите светодиод на раме или поставьте новый.")}</p>
            </>
          )}
        </div>
      </div>

      <Palette st={st} brush={brush} setBrush={setBrush} disabled={armed} send={send} />
      <ModeColors st={st} brush={brush} disabled={armed} send={send} />
      <ParamList title={t("Настройки ленты")} params={tabParams(board, "led")} />
    </div>
  );
}

/** Направление по месту на раме: ближе к носу — N и т. д. */
function dirOf(x: number, y: number) {
  const dx = x - 7.5;
  const dy = y - 7.5;
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "E" : "W") : dy > 0 ? "S" : "N";
}

function FrameSketch() {
  const s = LED_GRID * CELL;
  return (
    <g className="led-sketch" pointerEvents="none">
      <line x1={s * 0.2} y1={s * 0.2} x2={s * 0.8} y2={s * 0.8} />
      <line x1={s * 0.8} y1={s * 0.2} x2={s * 0.2} y2={s * 0.8} />
      <rect x={s * 0.4} y={s * 0.36} width={s * 0.2} height={s * 0.28} rx={6} />
      {[0.2, 0.8].map((a) => [0.2, 0.8].map((b) => <circle key={`${a}${b}`} cx={s * a} cy={s * b} r={s * 0.13} />))}
      <path d={`M ${s / 2 - 10} ${s * 0.33} L ${s / 2} ${s * 0.27} L ${s / 2 + 10} ${s * 0.33}`} />
    </g>
  );
}

function WirePath({ leds }: { leds: LedConfig[] }) {
  const pts = leds
    .slice(0, ledCount(leds))
    .filter(ledUsed)
    .map((l) => `${l.x * CELL + CELL / 2},${l.y * CELL + CELL / 2}`);
  if (pts.length < 2) return null;
  return <polyline className="led-wire" points={pts.join(" ")} pointerEvents="none" />;
}

function Toggle({ on, title, hint, disabled, onClick }: { on: boolean; title: string; hint?: string; disabled: boolean; onClick: () => void }) {
  return (
    <button className={`btn small ${on ? "" : "ghost"}`} title={hint} disabled={disabled} onClick={onClick}>
      {title}
    </button>
  );
}

function LedEditor({ index, led, st, disabled, onChange, onRemove, onNew }: { index: number; led: LedConfig; st: LedState; disabled: boolean; onChange: (p: Partial<LedConfig>) => void; onRemove: () => void; onNew: () => void }) {
  const fn = LED_FUNCTIONS.find((f) => f.code === led.fn);
  const usesColor = led.fn === "C" || led.fn === "R";
  return (
    <>
      <div className="mode-head">
        <h3 style={{ margin: 0 }}>{t("Светодиод {n}", { n: index + 1 })}</h3>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn ghost small" title={t("Поставить новый")} onClick={onNew}>
            <Plus size={14} />
          </button>
          <button className="btn ghost small" disabled={disabled} title={t("Убрать светодиод")} onClick={onRemove}>
            <Trash2 size={14} />
          </button>
        </div>
      </div>
      <label className="hint">{t("Что показывает")}</label>
      <select className="select" style={{ width: "100%" }} disabled={disabled} value={led.fn} onChange={(e) => onChange({ fn: e.target.value })}>
        {LED_FUNCTIONS.map((f) => (
          <option key={f.code} value={f.code}>
            {t(f.title)}
          </option>
        ))}
      </select>
      {fn && <p className="hint">{t(fn.hint)}</p>}
      <label className="hint">{t("Поверх")}</label>
      <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
        {LED_OVERLAYS.map((o) => (
          <Toggle key={o.code} on={led.overlays.includes(o.code)} title={t(o.title)} hint={t(o.hint)} disabled={disabled} onClick={() => onChange({ overlays: led.overlays.includes(o.code) ? led.overlays.filter((x) => x !== o.code) : [...led.overlays, o.code] })} />
        ))}
      </div>
      <label className="hint">{t("Куда смотрит (для режима полёта и поворотников)")}</label>
      <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
        {DIRECTIONS.map((d) => (
          <Toggle key={d} on={led.dirs.includes(d)} title={`${d} · ${t(DIRECTION_TITLES[d])}`} disabled={disabled} onClick={() => onChange({ dirs: led.dirs.includes(d) ? led.dirs.filter((x) => x !== d) : [...led.dirs, d] })} />
        ))}
      </div>
      {usesColor && (
        <>
          <label className="hint">{t("Цвет")}</label>
          <div className="led-swatches">
            {st.colors.map((c, k) => (
              <button key={k} className={`led-swatch${k === led.color ? " on" : ""}`} style={{ background: cssColor(c) }} disabled={disabled} title={`${k}`} onClick={() => onChange({ color: k })} />
            ))}
          </div>
        </>
      )}
      <p className="hint mono">{`led ${index} ${led.x},${led.y}`}</p>
    </>
  );
}

function Preview({ input, setInput }: { input: LedPreviewInput; setInput: (i: LedPreviewInput) => void }) {
  const set = (p: Partial<LedPreviewInput>) => setInput({ ...input, ...p });
  return (
    <div className="led-preview">
      <h4>{t("Предпросмотр")}</h4>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <Toggle on={input.armed} title={t("ARM")} disabled={false} onClick={() => set({ armed: !input.armed })} />
        <select className="select" value={input.mode} onChange={(e) => set({ mode: Number(e.target.value) })}>
          {LED_MODES.map((m, k) => (
            <option key={m} value={k}>
              {t(m)}
            </option>
          ))}
        </select>
        <select className="select" value={input.warning} onChange={(e) => set({ warning: e.target.value as LedPreviewInput["warning"] })}>
          <option value="">{t("без тревог")}</option>
          <option value="failsafe">{t("failsafe")}</option>
          <option value="battery">{t("батарея садится")}</option>
          <option value="arm">{t("ARM запрещён")}</option>
        </select>
        <select className="select" value={input.stick} onChange={(e) => set({ stick: e.target.value as LedPreviewInput["stick"] })}>
          <option value="">{t("стики в центре")}</option>
          {(["N", "S", "W", "E"] as const).map((d) => (
            <option key={d} value={d}>
              {t("стик: {d}", { d: t(DIRECTION_TITLES[d]) })}
            </option>
          ))}
        </select>
        <select className="select" value={input.gps} onChange={(e) => set({ gps: Number(e.target.value) as 0 | 1 | 2 })}>
          {[t("GPS: нет спутников"), t("GPS: нет фикса"), t("GPS: фикс")].map((g, k) => (
            <option key={k} value={k}>
              {g}
            </option>
          ))}
        </select>
      </div>
      <div className="row" style={{ gap: 8, marginTop: 6 }}>
        <span className="hint">{t("Батарея {p} %", { p: input.battery })}</span>
        <input type="range" className="grow" min={0} max={100} value={input.battery} onChange={(e) => set({ battery: Number(e.target.value) })} />
        <span className="hint">{t("Газ {p} %", { p: Math.round(input.throttle * 100) })}</span>
        <input type="range" className="grow" min={0} max={100} value={Math.round(input.throttle * 100)} onChange={(e) => set({ throttle: Number(e.target.value) / 100 })} />
      </div>
    </div>
  );
}

function Palette({ st, brush, setBrush, disabled, send }: { st: LedState; brush: number; setBrush: (k: number) => void; disabled: boolean; send: (c: string) => void }) {
  const c = st.colors[brush] ?? ([0, 0, 0] as Hsv);
  const set = (k: 0 | 1 | 2, v: number) => {
    const next = [...c] as Hsv;
    next[k] = v;
    send(colorCommand(brush, next));
  };
  return (
    <div className="card">
      <h3>{t("Палитра")}</h3>
      <p className="sub">{t("16 цветов ленты (color в BF). Выбранный — кисть: им красятся цвета режимов ниже.")}</p>
      <div className="led-swatches">
        {st.colors.map((col, k) => (
          <button key={k} className={`led-swatch big${k === brush ? " on" : ""}`} style={{ background: cssColor(col) }} title={`${k}`} onClick={() => setBrush(k)}>
            {k}
          </button>
        ))}
      </div>
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        <span className="hint" style={{ minWidth: 90 }}>{t("Оттенок {v}°", { v: c[0] })}</span>
        <CommitRange value={c[0]} min={0} max={359} step={1} disabled={disabled} label={t("Оттенок")} onCommit={(v) => set(0, v)} />
      </div>
      <div className="row" style={{ gap: 8 }}>
        <span className="hint" style={{ minWidth: 90 }}>{t("Белизна {v}", { v: c[1] })}</span>
        <CommitRange value={c[1]} min={0} max={255} step={1} disabled={disabled} label={t("Белизна")} onCommit={(v) => set(1, v)} />
      </div>
      <div className="row" style={{ gap: 8 }}>
        <span className="hint" style={{ minWidth: 90 }}>{t("Яркость {v}", { v: c[2] })}</span>
        <CommitRange value={c[2]} min={0} max={255} step={1} disabled={disabled} label={t("Яркость")} onCommit={(v) => set(2, v)} />
      </div>
    </div>
  );
}

function ModeColors({ st, brush, disabled, send }: { st: LedState; brush: number; disabled: boolean; send: (c: string) => void }) {
  const cell = (mode: number, fn: number, value: number) => (
    <button key={fn} className="led-swatch" style={{ background: cssColor(st.colors[value] ?? [0, 0, 0]) }} disabled={disabled} title={`mode_color ${mode} ${fn} ${value}`} onClick={() => send(modeColorCommand(mode, fn, brush))} />
  );
  return (
    <div className="card">
      <h3>{t("Цвета режимов")}</h3>
      <p className="sub">{t("Для светодиодов «Режим полёта»: цвет по направлению светодиода. Щёлкните клетку — она станет цветом кисти из палитры.")}</p>
      <table className="led-modes">
        <thead>
          <tr>
            <th />
            {DIRECTIONS.map((d) => (
              <th key={d} title={t(DIRECTION_TITLES[d])}>
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {LED_MODES.map((m, k) => (
            <tr key={m}>
              <th>{t(m)}</th>
              {DIRECTIONS.map((_, d) => (
                <td key={d}>{cell(k, d, st.modes[k]?.[d] ?? 0)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <h4>{t("Особые цвета")}</h4>
      <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
        {SPECIAL_COLORS.map((name, k) => (
          <span key={name} className="row" style={{ gap: 4 }}>
            {cell(6, k, st.special[k] ?? 0)}
            <span className="hint">{t(name)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
