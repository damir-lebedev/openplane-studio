// «Приёмник»: каналы пульта живьём (как вкладка Receiver в BF), порядок
// каналов (map), концы стиков (rxrange) — по движению стиков, настройки
// приёмника, настройка с пульта (Lua-скрипты BF по CRSF).

import { Move } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { num, rcAutoCutoff, rcStepResponse, tabParams } from "../../core/copterParams";
import { linkBars, rssiSourceText } from "../../core/link";
import { rxWire } from "../../core/rxWire";
import { t } from "../../i18n";
import { useApp } from "../../store";
import { Seg } from "../ui";
import { NeedBoard, ParamList, ParamRow, useCopterBoard, useCopterLink, useCopterLive } from "./common";
import { RadioSetupCard } from "./RadioSetup";

const STICKS: Record<string, string> = { A: "Крен (A)", E: "Тангаж (E)", R: "Рысканье (R)", T: "Газ (T)" };
const MAPS = ["AETR1234", "TAER1234"];

/** Подпись канала по порядку (map AETR1234): первые четыре — стики, дальше AUX. */
export function channelName(map: string, i: number): string {
  if (i < 4) return t(STICKS[map[i]] ?? map[i] ?? "?");
  return `AUX${i - 3}`;
}

export function ReceiverTab() {
  return (
    <NeedBoard>
      <ReceiverBody />
    </NeedBoard>
  );
}

/** Каналы пульта живьём — полосами, как вкладка Receiver в BF. */
export function ChannelBars() {
  const board = useCopterBoard();
  const live = useCopterLive();
  const rc = board.rc;
  const map = rc?.map ?? "AETR1234";
  const channels = live?.ch.slice(0, Math.max(8, rc?.channels ?? 8)) ?? [];
  return (
    <>
      {!live && <p className="muted">{t("Жду живые кадры с платы…")}</p>}
      {live && live.rx !== "ok" && <p className="hint warn-text">{live.rx === "fs" ? t("Приёмник сообщает FAILSAFE: пульт выключен или не привязан.") : t("Кадров от приёмника нет: проверьте провода и serialrx_provider.")}</p>}
      <div className="ch-bars">
        {channels.map((us, i) => (
          <div key={i} className="ch-bar">
            <span className="ch-name">{channelName(map, i)}</span>
            <div className="ch-track">
              <div className="ch-mid" />
              <div className="ch-fill" style={{ width: `${Math.max(0, Math.min(100, (us - 1000) / 10))}%` }} />
            </div>
            <span className="mono ch-val">{us}</span>
          </div>
        ))}
      </div>
      <p className="hint">{t("Крен вправо, тангаж от себя (нос вниз), рысканье вправо, газ вверх — полоса вправо, к 2000. Иначе — поменяйте порядок каналов или реверс в пульте.")}</p>
    </>
  );
}

function ReceiverBody() {
  const board = useCopterBoard();
  const cmd = useApp((s) => s.copterCommand);
  const { armed } = useCopterLink();
  const map = board.rc?.map ?? "AETR1234";
  const mapOptions = MAPS.map((m) => ({ value: m, label: m.slice(0, 4) }));
  if (!MAPS.includes(map)) mapOptions.push({ value: "custom", label: map });
  // спутник Spektrum шлёт газ первым (TAER) — как в BF, порядок ставится картой
  const spektrum = /^(SPEK|SRXL2)/.test(String(board.params["serialrx_provider"]?.value ?? ""));

  return (
    <div className="copter-grid">
      <div className="card">
        <h3>{t("Каналы пульта")}</h3>
        <ChannelBars />
      </div>

      <div className="card">
        <h3>{t("Порядок каналов")}</h3>
        <p className="sub">{t("ExpressLRS и FrSky — AETR, Spektrum и старые FlySky — TAER.")}</p>
        <Seg value={MAPS.includes(map) ? map : "custom"} options={mapOptions} onChange={(m) => !armed && m !== "custom" && void cmd(`map ${m}`)} />
        {spektrum && map !== "TAER1234" && (
          <p className="hint warn-text">
            {t("Приёмник Spektrum: газ идёт первым каналом — нужен порядок TAER.")}{" "}
            <button className="link" disabled={armed} onClick={() => void cmd("map TAER1234")}>
              {t("Поставить TAER1234")}
            </button>
          </p>
        )}
        <StickRange />
      </div>

      <LinkCard />

      <RxWireCard />

      <SpektrumBindCard />

      <RcSmoothingCard />

      <RadioSetupCard />

      <div className="wide">
        <ParamList title={t("Приёмник")} params={tabParams(board, "receiver", SMOOTHING)} />
      </div>
    </div>
  );
}

/** 117 · Провод приёмника: ножка, полярность, телеметрия назад — схемой. */
function RxWireCard() {
  const board = useCopterBoard();
  const set = useApp((s) => s.copterSet);
  const { armed } = useCopterLink();
  const inv = board.params["serialrx_inverted"];
  const half = board.params["serialrx_halfduplex"];
  if (!inv || !half) return null;   // прошивка до 117
  const value = (n: string) => String(board.pending[n] ?? board.params[n]?.value ?? "OFF");
  const provider = String(board.params["serialrx_provider"]?.value ?? "");
  const w = rxWire(provider, value("serialrx_inverted") === "ON", value("serialrx_halfduplex") === "ON");
  const onOff = [
    { value: "OFF", label: t("Выкл") },
    { value: "ON", label: t("Вкл") },
  ];
  // сигнал: прямой — покой вверху, инвертированный — внизу
  const wave = w.inverted ? "M0,16 h10 v-12 h8 v12 h6 v-12 h10 v12 h6" : "M0,4 h10 v12 h8 v-12 h6 v12 h10 v-12 h6";
  return (
    <div className="card" data-card="rx-wire">
      <h3>{t("Провод приёмника")}</h3>
      <p className="sub">{t("Куда паять сигнал приёмника и какой он полярности.")}</p>
      <svg viewBox="0 0 300 92" className="rx-wire" role="img" aria-label={t("Провод приёмника")}>
        <rect x="4" y="18" width="84" height="56" rx="6" className="rx-box" />
        <text x="46" y="50" textAnchor="middle" className="rx-label">{provider || "RX"}</text>
        <rect x="212" y="18" width="84" height="56" rx="6" className="rx-box" />
        <text x="254" y="50" textAnchor="middle" className="rx-label">{t("Полётник")}</text>
        <line x1="88" y1="36" x2="212" y2="36" className="rx-line" />
        <text x="206" y="31" textAnchor="end" className="rx-pin">{w.pin}</text>
        <g transform="translate(124,20)" className="rx-wave"><path d={wave} /></g>
        {w.telemetry && !w.twoWires && <text x="150" y="52" textAnchor="middle" className="rx-note">{t("⇄ телеметрия тем же проводом")}</text>}
        {w.twoWires && (
          <>
            <line x1="88" y1="60" x2="212" y2="60" className="rx-line back" />
            <text x="206" y="55" textAnchor="end" className="rx-pin">TX</text>
            <text x="150" y="74" textAnchor="middle" className="rx-note">{t("← телеметрия")}</text>
          </>
        )}
      </svg>
      <p className="hint">{w.inverted ? t("Сигнал инвертирован (так у SBUS и F.Port).") : t("Сигнал прямой.")}</p>
      <div className="row">
        <span className="muted">{t("Обратная полярность")}</span>
        <Seg value={value("serialrx_inverted")} options={onOff} onChange={(v) => !armed && void set("serialrx_inverted", v)} />
      </div>
      <div className="row">
        <span className="muted">{t("Один провод (на TX)")}</span>
        <Seg value={value("serialrx_halfduplex")} options={onOff} onChange={(v) => !armed && void set("serialrx_halfduplex", v)} />
      </div>
      {w.hint && <p className="hint warn-text">{t(w.hint)}</p>}
    </div>
  );
}

/** 115b · Привязка Spektrum с полётника: спутнику — импульсы при включении питания, SRXL2 — команда. */
function SpektrumBindCard() {
  const board = useCopterBoard();
  const set = useApp((s) => s.copterSet);
  const { armed } = useCopterLink();
  const provider = String(board.params["serialrx_provider"]?.value ?? "");
  const bind = board.params["spektrum_sat_bind"];
  if (!bind || !/^(SPEK|SRXL2)/.test(provider)) return null;   // прошивка до 115b или не Spektrum
  const srxl2 = provider === "SRXL2";
  const now = String(board.pending["spektrum_sat_bind"] ?? bind.value);
  const options = srxl2
    ? [
        { value: "0", label: t("Нет") },
        { value: "1", label: t("Привязать") },
      ]
    : [
        { value: "0", label: t("Нет") },
        { value: "9", label: "DSMX 11 мс" },
        { value: "7", label: "DSMX 22 мс" },
        { value: "5", label: "DSM2 11 мс" },
        { value: "3", label: "DSM2 22 мс" },
      ];
  return (
    <div className="card" data-card="spektrum-bind">
      <h3>{t("Привязка Spektrum")}</h3>
      <p className="sub">
        {srxl2
          ? t("Полётник сам переведёт приёмник SRXL2 в привязку при следующем запуске.")
          : t("Полётник сам переведёт спутник в привязку импульсами по проводу данных — только при включении питания.")}
      </p>
      <Seg value={now === "0" || options.some((o) => o.value === now) ? now : "1"} options={options} onChange={(v) => !armed && void set("spektrum_sat_bind", v)} />
      {now !== "0" && (
        <p className="hint warn-text">
          {srxl2
            ? t("Сохраните, перезапустите плату и включите пульт в режиме привязки. После привязки настройка сама станет 0.")
            : t("Сохраните и выключите питание полностью (батарею и USB), потом включите: спутник замигает — включите пульт в режиме привязки. После привязки настройка сама станет 0.")}
        </p>
      )}
    </div>
  );
}

/** Связь с пультом: LQ и RSSI полосами, пороги OSD чертой. */
function LinkCard() {
  const board = useCopterBoard();
  const live = useCopterLive();
  const bars = linkBars(live, num(board, "osd_link_quality_alarm", 80), num(board, "osd_rssi_alarm", 20));
  return (
    <div className="card">
      <h3>{t("Связь с пультом")}</h3>
      <p className="sub">{t("LQ — сколько пакетов доходит, RSSI — сила сигнала. Черта — порог предупреждения в очках.")}</p>
      {bars.length === 0 && <p className="muted">{live ? t("Приёмник не сообщает качество связи.") : t("Жду живые кадры с платы…")}</p>}
      <div className="ch-bars">
        {bars.map((b) => (
          <div key={b.key} className={`ch-bar link-${b.level}`}>
            <span className="ch-name">{b.key === "lq" ? "LQ" : "RSSI"}</span>
            <div className="ch-track">
              {b.alarm > 0 && <div className="ch-mid" style={{ left: `${b.alarm}%` }} />}
              <div className="ch-fill" style={{ width: `${Math.max(0, Math.min(100, b.value))}%` }} />
            </div>
            <span className="mono ch-val">{b.dbm !== undefined ? `${b.dbm} dBm` : `${b.value}%`}</span>
          </div>
        ))}
      </div>
      {live && <p className="hint">{t("RSSI: {src}", { src: t(rssiSourceText(live.rssisrc)) })}</p>}
    </div>
  );
}

const SMOOTHING = ["rc_smoothing", "rc_smoothing_auto_factor", "rc_smoothing_auto_factor_throttle", "rc_smoothing_setpoint_cutoff", "rc_smoothing_throttle_cutoff", "deadband", "yaw_deadband"];

/** Сглаживание стиков: частота кадров, срезы и как стик доходит до моторов. */
function RcSmoothingCard() {
  const board = useCopterBoard();
  const live = useCopterLive();
  const params = SMOOTHING.map((n) => board.params[n]).filter(Boolean);
  if (params.length === 0) return null;
  const on = String(board.params.rc_smoothing?.value ?? "ON") === "ON";
  const frameHz = live?.rxhz && live.rxhz > 1 ? live.rxhz : 250;
  const manual = num(board, "rc_smoothing_setpoint_cutoff", 0);
  const cutoff = on ? (live?.rcsp ?? (manual || rcAutoCutoff(frameHz, num(board, "rc_smoothing_auto_factor", 30)))) : 0;
  const pts = rcStepResponse(frameHz, cutoff);
  const W = 420, H = 130, L = 8, B = 18;
  const x = (ms: number) => L + ((W - 2 * L) * ms) / 40;
  const y = (v: number) => H - B - (H - B - 8) * v;
  const line = (k: "raw" | "smooth") => pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  return (
    <div className="card">
      <h3>{t("Сглаживание стиков")}</h3>
      <div className="kv">
        <span>{t("Кадры приёмника")}</span>
        <span className="mono">{live?.rxhz ? `${Math.round(live.rxhz)} ${t("Гц")}` : t("нет данных — считаю 250 Гц")}</span>
        <span>{t("Срез стиков · газа")}</span>
        <span className="mono">{on ? `${Math.round(cutoff)} · ${Math.round(live?.rcth ?? cutoff)} ${t("Гц")}` : t("выключено")}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="rescue-svg" role="img" aria-label={t("Стик рывком: кадры и после сглаживания")}>
        <line x1={L} x2={W - L} y1={y(0)} y2={y(0)} className="rescue-ground" />
        <path d={line("raw")} className="rc-raw" />
        <path d={line("smooth")} className="rescue-path" />
        <text x={x(1)} y={H - 4} className="rescue-label">0</text>
        <text x={x(40)} y={H - 4} textAnchor="end" className="rescue-label">40 {t("мс")}</text>
      </svg>
      <p className="hint">{t("Серым — стик, как его присылает приёмник (ступеньки на каждом кадре); голубым — что получат моторы. Больше rc_smoothing_auto_factor — плавнее, но позже.")}</p>
      {params.map((p) => (
        <ParamRow key={p.name} p={p} />
      ))}
    </div>
  );
}

/** Концы стиков: подвигать стики по кругу до упора — записать rxrange. */
function StickRange() {
  const live = useCopterLive();
  const rc = useApp((s) => s.copterBoard.rc);
  const cmd = useApp((s) => s.copterCommand);
  const { armed } = useCopterLink();
  const [recording, setRecording] = useState(false);
  const seen = useRef<[number, number][]>([]);
  const [, redraw] = useState(0);

  useEffect(() => {
    if (!recording || !live) return;
    for (let i = 0; i < 4; i++) {
      const us = live.ch[i];
      const r = seen.current[i] ?? [us, us];
      seen.current[i] = [Math.min(r[0], us), Math.max(r[1], us)];
    }
    redraw((n) => n + 1);
  }, [recording, live]);

  const map = rc?.map ?? "AETR1234";
  const ok = seen.current.length === 4 && seen.current.every(([lo, hi]) => hi - lo > 600);
  const finish = async () => {
    setRecording(false);
    // rxrange — по стикам A, E, R, T (порядок BF), а каналы — по map
    for (const [stick, letter] of ["A", "E", "R", "T"].entries()) {
      const ch = map.indexOf(letter);
      const r = seen.current[ch];
      if (r) await cmd(`rxrange ${stick} ${r[0]} ${r[1]}`);
    }
  };

  return (
    <div style={{ marginTop: 16 }}>
      <h4>{t("Концы стиков")}</h4>
      <p className="hint">
        {t("Сейчас:")}{" "}
        <span className="mono">{rc ? rc.rxrange.map((r, i) => `${"AERT"[i]} ${r[0]}–${r[1]}`).join(" · ") : "—"}</span>
      </p>
      {!recording ? (
        <button className="btn" disabled={armed || !live} onClick={() => ((seen.current = []), setRecording(true))}>
          <Move size={15} />
          {t("Записать по стикам")}
        </button>
      ) : (
        <>
          <p className="hint">{t("Обведите оба стика по кругу до упора несколько раз, затем «Готово».")}</p>
          <div className="mono hint">
            {seen.current.map((r, i) => (
              <div key={i}>
                {channelName(map, i)}: {r[0]}–{r[1]}
              </div>
            ))}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={!ok} onClick={() => void finish()}>
              {t("Готово")}
            </button>
            <button className="btn ghost" onClick={() => setRecording(false)}>
              {t("Отмена")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
