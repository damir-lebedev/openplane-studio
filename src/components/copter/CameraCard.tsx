// 156 · Камера на вкладке «Видео»: провод CC (кнопки ШИМ-ом) и RunCam по UART.
// Шкала напряжений кнопок, «нажать» с платы, кнопки RunCam и жесты стиков.

import { useEffect } from "react";

import {
  CAMERA_KEYS,
  CAMERA_PARAMS,
  CC_GESTURES,
  cameraPwm,
  closeKeys,
  dutyFor,
  FEATURE_5KEY,
  type Gesture,
  keyVolts,
  MCU_VOLTS,
  RUNCAM_GESTURES,
  runcamOps,
} from "../../core/camera";
import { N_, t } from "../../i18n";
import { useApp } from "../../store";
import { ParamList, useCopterBoard, useCopterLink } from "./common";

const STATE_TEXT: Record<string, string> = {
  OFF: N_("UART не назначен"),
  PROBING: N_("ищу камеру…"),
  READY: N_("на связи"),
  NOT_FOUND: N_("камера не ответила"),
};

export function CameraCards() {
  const board = useCopterBoard();
  const { armed, open } = useCopterLink();
  const cmd = useApp((s) => s.copterCommand);
  const known = "camera_control_mode" in board.params;
  useEffect(() => {
    if (open && known) void cmd("camera");
  }, [open, known, cmd]);
  if (!known) return null;

  const state = board.camera ?? null;
  const pwm = cameraPwm(board);
  const close = closeKeys(pwm);
  const camUart = Number(board.params.serial_rcdevice_uart?.value ?? 0);
  const ops = runcamOps(state);
  const error = board.errors.camera;
  const press = (c: string) => void cmd(`camera ${c}`);
  const params = CAMERA_PARAMS.map((n) => board.params[n]).filter(Boolean);

  return (
    <>
      <div className="card wide" data-testid="camera-card">
        <h3>{t("Камера")}</h3>
        <p className="sub">
          {t("Кнопки и меню камеры — с пульта, без ARM. Провод CC — с площадки CC платы на вход OSD камеры; RunCam (Split, Hybrid, Thumb…) — двумя проводами на UART.")}
        </p>
        <div className="camera-grid">
          <section>
            <h4>
              {t("Провод CC")} <span className={`pill${state?.cc ? " ok" : ""}`}>{state ? (state.cc ? t("есть") : t("нет на плате")) : "—"}</span>
            </h4>
            <KeyScale pressed={state?.key ?? "NONE"} />
            {close && <p className="hint warn-text">{t("{a} и {b} ближе 0.15 В — камера может их путать: проверьте резисторы кнопок.", { a: close[0], b: close[1] })}</p>}
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              {CAMERA_KEYS.map((k) => (
                <button key={k} className="btn ghost small" disabled={armed || !state?.cc} onClick={() => press(`key ${k}`)}>
                  {k}
                </button>
              ))}
            </div>
            <p className="hint">
              {t("Покой {v} В (ШИМ {d}%), нажатие держится {ms} мс.", {
                v: keyVolts(pwm, null).toFixed(2),
                d: Math.round(dutyFor(pwm, keyVolts(pwm, null)) * 100),
                ms: pwm.keyDelayMs,
              })}
            </p>
            <Gestures list={CC_GESTURES} />
          </section>
          <section>
            <h4>
              {t("RunCam по UART")}{" "}
              <span className={`pill${state?.state === "READY" ? " ok" : ""}`}>{state ? t(STATE_TEXT[state.state] ?? state.state) : "—"}</span>
            </h4>
            <div className="kv">
              <span>{t("Порт")}</span>
              <span className="mono">{camUart ? `UART${camUart}` : t("нет — вкладка «Порты»")}</span>
              {state?.state === "READY" && (
                <>
                  <span>{t("Протокол")}</span>
                  <span className="mono">
                    {state.ver} · 0x{state.features.toString(16).padStart(4, "0")}
                  </span>
                  <span>{t("Меню камеры")}</span>
                  <span className="mono">{state.menu ? t("открыто") : t("закрыто")}</span>
                </>
              )}
            </div>
            {ops.length > 0 && (
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {ops.map((o) => (
                  <button key={o.cmd} className="btn ghost small" disabled={armed} onClick={() => press(o.cmd)}>
                    {t(o.title)}
                  </button>
                ))}
              </div>
            )}
            <p className="hint">{t("Режимы CAMERA CONTROL 1, 2, 3 на тумблерах — Wi-Fi, питание (запись, работает и с ARM), смена режима; срабатывают при включении тумблера.")}</p>
            {state?.state === "READY" && (state.features & FEATURE_5KEY) !== 0 ? <Gestures list={RUNCAM_GESTURES} /> : null}
            {state?.state === "NOT_FOUND" && <p className="hint warn-text">{t("Камера не ответила: проверьте, что TX платы идёт на RX камеры и наоборот, и что у камеры протокол RunCam Device (не «только CC»).")}</p>}
          </section>
        </div>
        {error && <p className="hint warn-text">{error}</p>}
      </div>
      <ParamList title={t("Настройки камеры")} params={params} />
    </>
  );

  function KeyScale({ pressed }: { pressed: string }) {
    const w = 320;
    const x = (v: number) => 24 + (v / MCU_VOLTS) * (w - 48);
    const marks = [...CAMERA_KEYS.map((k, i) => ({ k, v: keyVolts(pwm, i) })), { k: t("покой"), v: keyVolts(pwm, null) }];
    return (
      <svg viewBox={`0 0 ${w} 58`} className="camera-scale" role="img" aria-label={t("Напряжение кнопок")}>
        <line x1={24} x2={w - 24} y1={30} y2={30} className="axis" />
        {[0, 1, 2, 3].map((v) => (
          <text key={v} x={x(v)} y={54} textAnchor="middle" className="tick">
            {v} {t("В")}
          </text>
        ))}
        {marks.map((m, i) => (
          <g key={m.k} className={m.k === pressed ? "on" : undefined}>
            <line x1={x(m.v)} x2={x(m.v)} y1={22} y2={38} />
            <text x={x(m.v)} y={i % 2 ? 16 : 8} textAnchor="middle">
              {m.k}
            </text>
          </g>
        ))}
      </svg>
    );
  }
}

/** Жесты стиков (Mode 2): левый стик — газ и рыск, правый — тангаж и крен. */
function Gestures({ list }: { list: Gesture[] }) {
  return (
    <div className="camera-gestures">
      {list.map((g) => (
        <figure key={g.id}>
          <svg viewBox="0 0 64 30" role="img" aria-label={t(g.title)}>
            <Stick cx={15} pos={g.pose.left} />
            <Stick cx={49} pos={g.pose.right} arrows={g.id === "arrows"} />
          </svg>
          <figcaption>{t(g.title)}</figcaption>
        </figure>
      ))}
    </div>
  );
}

function Stick({ cx, pos, arrows }: { cx: number; pos: [number, number]; arrows?: boolean }) {
  const r = 11;
  return (
    <g>
      <rect x={cx - r} y={15 - r} width={2 * r} height={2 * r} rx={3} className="gate" />
      {arrows && <path d={`M${cx - 8} 15h16M${cx} 7v16`} className="arrows" />}
      <circle cx={cx + pos[0] * (r - 3)} cy={15 - pos[1] * (r - 3)} r={3} className="knob" />
    </g>
  );
}
