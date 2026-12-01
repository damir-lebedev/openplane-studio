// Наладка: проверки P70 кнопками (S57) — GPS, MAVLink на TELEM, проба чёрного
// ящика с SD и режимы на столе. Логика — core/planeField.ts, данные — живой
// кадр прошивки (pos, mav, bb, mode, out, att).

import { CircleCheck, Copy, HardDrive, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { api, errorText } from "../../../api";
import { decodeFlight } from "../../../core/blackbox";
import { itemLabel } from "../../../core/labels";
import {
  boundModes,
  formatCoord,
  GPS_MAX_ACC_M,
  GPS_MIN_SATS,
  gpsReady,
  gpsSpread,
  gpsStage,
  GpsPoint,
  livePoint,
  mavSample,
  MavSample,
  mavState,
  modeStabilizes,
  ModeTrack,
  PROBE_SECONDS,
  probeReport,
  ProbeReport,
  trackMode,
} from "../../../core/planeField";

import { t } from "../../../i18n";
import { useApp } from "../../../store";
import { useLive } from "../../live/LiveWidgets";
import { usePassed, when } from "./common";

const MAX_POINTS = 300;

function Passed({ at }: { at?: string }) {
  return at ? <span className="hint">{t("пройдена {when}", { when: when(at) })}</span> : null;
}

// ---------------- GPS ----------------

export function GpsCheck() {
  const live = useLive();
  const { record, pass } = usePassed("gps");
  const points = useRef<GpsPoint[]>([]);
  const lastT = useRef(0);
  const [, redraw] = useState(0);
  const stage = gpsStage(live);
  const point = livePoint(live);

  useEffect(() => {
    if (!live || !point || live.t === lastT.current) return;
    lastT.current = live.t;
    points.current = [...points.current.slice(-(MAX_POINTS - 1)), point];
    redraw((n) => n + 1);
  }, [live, point]);

  const spread = gpsSpread(points.current);
  const ready = gpsReady(live);
  const stageText: Record<typeof stage, string> = {
    off: t("нет связи"),
    none: t("GPS не выбран в датчиках"),
    noresp: t("GPS не отвечает — провода (TX GPS → RX платы) и скорость порта"),
    search: t("ищет спутники ({n})", { n: live?.sats ?? 0 }),
    "2d": t("фикс 2D, спутников {n} — ждите 3D", { n: live?.sats ?? 0 }),
    "3d": t("фикс 3D, спутников {n}", { n: live?.sats ?? 0 }),
  };

  return (
    <>
      <p className="check-lead">
        {t("На улице, антенной в небо, подальше от стен. Первый фикс — от 1 до 5 минут. Пока самолёт стоит, точка «гуляет» — чем меньше круг, тем точнее возврат домой.")}
      </p>
      <div className="row gps-check">
        <GpsPlot spread={spread} />
        <div className="hint gps-facts">
          <div className={ready ? "ok-text" : undefined}>{stageText[stage]}</div>
          {point && <div className="mono">{t("точность {m} м", { m: point.acc.toFixed(1) })}</div>}
          {spread && spread.pts.length > 5 && (
            <div className="mono">{t("разброс: половина точек в {a} м, самая дальняя {b} м", { a: spread.r50.toFixed(1), b: spread.rMax.toFixed(1) })}</div>
          )}
          {point && (
            <div className="row" style={{ gap: 6 }}>
              <span className="mono">{formatCoord(point.lat, point.lon)}</span>
              <button className="btn small ghost" title={t("Скопировать координаты")} onClick={() => void navigator.clipboard?.writeText(formatCoord(point.lat, point.lon))}>
                <Copy size={13} />
              </button>
            </div>
          )}
          {!ready && stage === "3d" && (
            <div>{t("Для возврата домой нужно не меньше {n} спутников и точность не хуже {m} м.", { n: GPS_MIN_SATS, m: GPS_MAX_ACC_M })}</div>
          )}
        </div>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary" disabled={!ready} onClick={() => pass(t("3D, спутников {n}", { n: live?.sats ?? 0 }))}>
          <CircleCheck size={15} />
          {t("GPS готов")}
        </button>
        <button
          className="btn ghost"
          disabled={points.current.length === 0}
          onClick={() => {
            points.current = [];
            redraw((n) => n + 1);
          }}
        >
          <RotateCcw size={15} />
          {t("Сначала")}
        </button>
        <Passed at={record?.at} />
      </div>
    </>
  );
}

/** Точки вокруг среднего, север вверх, кольца в метрах. */
function GpsPlot({ spread }: { spread: ReturnType<typeof gpsSpread> }) {
  const size = 180;
  const half = size / 2;
  const reach = Math.max(3, (spread?.rMax ?? 0) * 1.2);
  const k = (half - 8) / reach;
  const rings = [1, 2, 5, 10, 20, 50].filter((r) => r <= reach);
  return (
    <svg className="gps-plot" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={t("разброс точки GPS")}>
      <rect x={0} y={0} width={size} height={size} rx={10} className="gps-plot-bg" />
      {rings.map((r) => (
        <g key={r}>
          <circle cx={half} cy={half} r={r * k} className="gps-ring" />
          <text x={half + r * k * 0.71 + 2} y={half - r * k * 0.71 - 2} className="gps-ring-label">
            {t("{m} м", { m: r })}
          </text>
        </g>
      ))}
      <line x1={half - 6} y1={half} x2={half + 6} y2={half} className="gps-cross" />
      <line x1={half} y1={half - 6} x2={half} y2={half + 6} className="gps-cross" />
      <text x={half} y={12} textAnchor="middle" className="gps-north">
        {t("С")}
      </text>
      {spread?.pts.map(([x, y], i) => (
        <circle key={i} cx={half + x * k} cy={half - y * k} r={i === spread.pts.length - 1 ? 4 : 2} className={i === spread.pts.length - 1 ? "gps-dot now" : "gps-dot"} />
      ))}
    </svg>
  );
}

// ---------------- MAVLink ----------------

export function MavlinkCheck() {
  const live = useLive();
  const { record, pass } = usePassed("mavlink");
  const samples = useRef<MavSample[]>([]);
  const sample = mavSample(live);

  useEffect(() => {
    if (!sample) return;
    const last = samples.current[samples.current.length - 1];
    if (last && last.t === sample.t) return;
    samples.current = [...samples.current.filter((s) => sample.t - s.t <= 6000 && s.t <= sample.t), sample];
  }, [sample]);

  // кадр, которого ещё нет в истории (эффект допишет его после отрисовки), — тоже в счёт
  const fresh = sample && samples.current[samples.current.length - 1]?.t !== sample.t ? [...samples.current, sample] : samples.current;
  const state = !live ? null : mavState(sample ? fresh : []);
  const text = {
    old: t("Прошивка на плате не сообщает о MAVLink — прошейте свежую."),
    wait: t("Смотрим, уходят ли HEARTBEAT…"),
    silent: t("HEARTBEAT не уходят: порт TELEM выключен или занят."),
    sending: t("Плата шлёт HEARTBEAT раз в секунду. Теперь станция: радиомодем к разъёму TELEM, второй — к ПК, откройте QGroundControl или Mission Planner."),
    gcs: t("Станция на связи: её HEARTBEAT дошёл до платы — борт виден в QGC/Mission Planner."),
  };

  return (
    <>
      <p className="check-lead">
        {t("MAVLink — телеметрия на землю через радиомодем на разъёме TELEM: карта, высота, батарея и режим в наземной станции.")}
      </p>
      <div className="hint">
        {state ? text[state] : t("нет связи")}
        {sample && <span className="mono">{" · " + t("ушло {hb}, принято {rx}", { hb: sample.hb, rx: sample.rx })}</span>}
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary" disabled={state !== "gcs"} onClick={() => pass(t("станция видит борт"))}>
          <CircleCheck size={15} />
          {t("Станция видит борт")}
        </button>
        <Passed at={record?.at} />
      </div>
    </>
  );
}

// ---------------- чёрный ящик ----------------

type ProbeStep = { kind: "idle" } | { kind: "start"; since: number } | { kind: "rec"; n: number; since: number } | { kind: "read"; n: number } | { kind: "done"; n: number; report: ProbeReport } | { kind: "error"; text: string };

export function BlackBoxProbe() {
  const live = useLive();
  const project = useApp((s) => s.currentId);
  const { record, pass } = usePassed("blackbox");
  const [step, setStep] = useState<ProbeStep>({ kind: "idle" });
  const [now, setNow] = useState(Date.now());

  // Шаги по живому кадру: пишет → дописал → читаем.
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    if (step.kind === "start") {
      if (live.bb === "rec" && live.bbn) setStep({ kind: "rec", n: live.bbn, since: Date.now() });
      else if (live.bb === "off") setStep({ kind: "error", text: t("Ящик выключен: на плате нет SD-карты или файла журнала (tools/blackbox.py sd-prepare).") });
      else if (Date.now() - step.since > 4000) setStep({ kind: "error", text: t("Плата не начала запись: прошивка старая или самолёт заармлен.") });
    } else if (step.kind === "rec" && live.bb === "idle") {
      const n = step.n;
      setStep({ kind: "read", n });
      void readProbe(n);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  const readProbe = async (n: number) => {
    try {
      const path = await api.bbDownload(n, project);
      const report = probeReport(decodeFlight(new Uint8Array(await api.bbRead(path))));
      setStep({ kind: "done", n, report });
      if (report.ok) pass(t("полёт #{n}, {s} с", { n, s: report.seconds.toFixed(1) }));
    } catch (e) {
      setStep({ kind: "error", text: errorText(e) });
    }
  };

  const start = () => {
    setStep({ kind: "start", since: Date.now() });
    void api.linkCommand(`bb rec ${PROBE_SECONDS}`);
  };
  const busy = step.kind === "start" || step.kind === "rec" || step.kind === "read";
  const left = step.kind === "rec" ? Math.max(0, PROBE_SECONDS - Math.floor((now - step.since) / 1000)) : 0;

  return (
    <>
      <p className="check-lead">
        {t("Плата пишет {s} секунд на SD-карту, Studio читает запись обратно и проверяет: всё ли записалось и не сбоит ли карта. Запись сохранится в журналах самолёта.", { s: PROBE_SECONDS })}
      </p>
      <div className="hint">
        {!live && t("нет связи")}
        {live?.bb === undefined && live && t("Прошивка на плате не сообщает о ящике — прошейте свежую.")}
        {step.kind === "start" && t("Включаем запись…")}
        {step.kind === "rec" && t("Пишет полёт #{n}: осталось {s} с", { n: step.n, s: left })}
        {step.kind === "read" && t("Читаем полёт #{n} с карты…", { n: step.n })}
        {step.kind === "error" && <span className="err-text">{step.text}</span>}
      </div>
      {step.kind === "done" && <ProbeResult n={step.n} report={step.report} />}
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary" disabled={!live || live.arm || busy || live.bb === undefined || live.bb === "rec" || live.bb === "stop"} onClick={start}>
          <HardDrive size={15} />
          {t("Записать {s} с и прочитать", { s: PROBE_SECONDS })}
        </button>
        {live?.arm && <span className="hint">{t("сначала DISARM")}</span>}
        <Passed at={record?.at} />
      </div>
    </>
  );
}

function ProbeResult({ n, report }: { n: number; report: ProbeReport }) {
  return (
    <div className={`probe-result ${report.ok ? "ok" : "bad"}`}>
      <div>
        {report.ok
          ? t("Полёт #{n}: {s} с записано и прочитано без ошибок.", { n, s: report.seconds.toFixed(1) })
          : t("Полёт #{n}: {s} с, есть беды.", { n, s: report.seconds.toFixed(1) })}
      </div>
      {report.problems.map((p) => (
        <div key={p} className="err-text">
          {t(p)}
        </div>
      ))}
      {report.streams.length > 0 && (
        <div className="mono probe-streams">{report.streams.map((s) => t("{name} {hz} Гц", { name: s.name, hz: s.hz })).join(" · ")}</div>
      )}
    </div>
  );
}

// ---------------- режимы на столе ----------------

export function ModesCheck() {
  const live = useLive();
  const plane = useApp((s) => s.current())!;
  const { record, pass } = usePassed("modes");
  const [tracks, setTracks] = useState<Record<string, ModeTrack>>({});
  const lastT = useRef(0);
  const modes = boundModes(plane.bindings);

  useEffect(() => {
    if (!live || live.t === lastT.current) return;
    lastT.current = live.t;
    setTracks((tr) => trackMode(tr, live));
  }, [live]);

  const done = (m: string) => !!tracks[m]?.seen && (!modeStabilizes(m) || tracks[m].answered);
  const all = modes.length > 0 && modes.every(done);

  return (
    <>
      <p className="check-lead">
        {t("Винт снят. Щёлкайте тумблерами по очереди: режим должен смениться. В каждом режиме, кроме ручного, стики в центре — наклоните самолёт рукой: рули должны отвечать сами. Направление рулей — в карточке «Рули».")}
      </p>
      {modes.length === 0 && <div className="hint">{t("На тумблерах нет режимов — назначьте их в «Пульте».")}</div>}
      <div className="modes-check">
        {modes.map((m) => {
          const tr = tracks[m];
          const current = live?.mode === m;
          const state = done(m) ? "ok" : tr?.seen ? "seen" : "todo";
          return (
            <div key={m} className={`mode-row ${state}${current ? " now" : ""}`}>
              <span className="mode-dot" />
              <span className="mode-name">{itemLabel("mode", `MODE_${m}`)}</span>
              <span className="hint">
                {state === "ok"
                  ? modeStabilizes(m)
                    ? t("рули отвечают наклону")
                    : t("включается")
                  : state === "seen"
                    ? t("наклоните — стики в центре")
                    : t("включите тумблером")}
              </span>
            </div>
          );
        })}
      </div>
      {live && !modes.includes(live.mode) && <div className="hint">{t("Сейчас: {m} (не с тумблера — потеря связи или автоматика)", { m: live.mode })}</div>}
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary" disabled={!all} onClick={() => pass(modes.join(", "))}>
          <CircleCheck size={15} />
          {t("Режимы работают")}
        </button>
        <button className="btn ghost" disabled={Object.keys(tracks).length === 0} onClick={() => setTracks({})}>
          <RotateCcw size={15} />
          {t("Сначала")}
        </button>
        <Passed at={record?.at} />
      </div>
    </>
  );
}
