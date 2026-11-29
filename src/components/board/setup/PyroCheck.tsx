// Запал: выход PYRO платы-носителя (control/PyroController.h прошивки).
// «Проверить запал» шлёт плате "pyro test" — один импульс PYRO_PULSE_MS,
// только без ARM. Проверять лампой 12 В вместо запала: кнопка доступна,
// только когда пилот отметил, что запала нет.

import { CircleCheck, Flame, TriangleAlert, Unlock } from "lucide-react";
import { useState } from "react";

import { api } from "../../../api";
import { effectiveParam } from "../../../core/project";
import { pyroRuleText, pyroStateText } from "../../../core/pyro";
import { t } from "../../../i18n";
import { useApp } from "../../../store";
import { useLive } from "../../live/LiveWidgets";
import { usePassed, when } from "./common";

export function PyroCheck() {
  const manifest = useApp((s) => s.manifest)!;
  const plane = useApp((s) => s.current())!;
  const live = useLive();
  const { record, pass } = usePassed("pyro");
  const [lamp, setLamp] = useState(false);
  const [asked, setAsked] = useState(false);
  const num = (name: string, def: number) => Number(effectiveParam(manifest, plane, name) ?? def);
  const armedOnly = String(effectiveParam(manifest, plane, "PYRO_ARMED_ONLY") ?? "true") !== "false";
  const state = live?.pyro;
  const firing = state === "fire" || state === "test";

  return (
    <>
      <p className="check-lead pyro-warn">
        <TriangleAlert size={16} />
        {t("Только с лампой 12 В вместо запала! Перемычку ARM ставить на время проверки и снимать после. Проверка — только без ARM.")}
      </p>
      <div className="row lights-check">
        <div className={`pyro-key${firing ? " on" : ""}`} aria-label={firing ? t("ключ открыт") : t("ключ закрыт")}>
          <Flame size={30} />
        </div>
        <div className="hint">
          <div>{pyroRuleText(num("PYRO_PULSE_MS", 1000), num("PYRO_HOLD_MS", 1000), armedOnly, num("PYRO_FAILSAFE_MS", 0))}</div>
          <div className="mono">{live ? t("сейчас: {s}", { s: pyroStateText(state, live.pyroh) }) : t("нет связи")}</div>
        </div>
      </div>
      <label className="row" style={{ marginTop: 10 }}>
        <input type="checkbox" checked={lamp} onChange={(e) => setLamp(e.target.checked)} />
        {t("Вместо запала подключена лампа")}
      </label>
      <div className="row" style={{ marginTop: 10 }}>
        <button
          className="btn primary"
          disabled={!live || live.arm || !lamp || firing || state === "spent"}
          onClick={() => {
            setAsked(true);
            void api.linkCommand("pyro test");
          }}
        >
          <Flame size={15} />
          {t("Проверить запал")}
        </button>
        {asked && (
          <button className="btn" onClick={() => pass(t("лампа зажглась на время импульса"))}>
            <CircleCheck size={15} />
            {t("Лампа зажглась")}
          </button>
        )}
        {state === "spent" && (
          <button className="btn" disabled={!live || live.arm} onClick={() => void api.linkCommand("pyro reset")}>
            <Unlock size={15} />
            {t("Снять блокировку")}
          </button>
        )}
        {live?.arm && <span className="hint">{t("сначала DISARM")}</span>}
        {!live && <span className="hint">{t("нужна связь с платой")}</span>}
        {record && <span className="hint">{t("пройдена {when}", { when: when(record.at) })}</span>}
      </div>
    </>
  );
}
