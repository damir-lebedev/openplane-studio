// Огни: выход LIGHT платы-носителя (control/LightController.h прошивки).
// Кнопка «Проверить свет» шлёт плате "light test": 1 с полностью, 1 с
// вполсилы, пауза, две двойные вспышки строба. Живой кадр показывает яркость.

import { CircleCheck, Lightbulb, RotateCcw } from "lucide-react";
import { useState } from "react";

import { api } from "../../../api";
import { lightModeText, lightPatternText } from "../../../core/lights";
import { effectiveParam } from "../../../core/project";
import { t } from "../../../i18n";
import { useApp } from "../../../store";
import { useLive } from "../../live/LiveWidgets";
import { usePassed, when } from "./common";

export function LightsCheck() {
  const manifest = useApp((s) => s.manifest)!;
  const plane = useApp((s) => s.current())!;
  const live = useLive();
  const { record, pass } = usePassed("lights");
  const [asked, setAsked] = useState(false);
  const mode = String(effectiveParam(manifest, plane, "LIGHT_MODE") ?? "").split("::").pop() ?? "";
  const duty = live?.light ?? 0;
  const testing = live?.lightp === "TEST";

  return (
    <>
      <p className="check-lead">
        {t("Лампа или светодиоды на разъёме LIGHT. Нажмите «Проверить свет»: 1 с горит полностью, 1 с вполсилы, затем строб. Проверка — только без ARM.")}
      </p>
      <div className="row lights-check">
        <div className="lamp" style={{ opacity: 0.25 + (0.75 * duty) / 255 }} aria-label={t("яркость {v} %", { v: Math.round((duty * 100) / 255) })}>
          <Lightbulb size={34} />
        </div>
        <div className="hint">
          <div>{t("Режим: {m}", { m: lightModeText(mode) })}</div>
          <div className="mono">
            {live ? t("сейчас: {p}, {v} %", { p: lightPatternText(live.lightp), v: Math.round((duty * 100) / 255) }) : t("нет связи")}
          </div>
        </div>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button
          className="btn primary"
          disabled={!live || live.arm || testing}
          onClick={() => {
            setAsked(true);
            void api.linkCommand("light test");
          }}
        >
          {record ? <RotateCcw size={15} /> : <Lightbulb size={15} />}
          {t("Проверить свет")}
        </button>
        {asked && (
          <button className="btn" onClick={() => pass(t("свет и строб видны"))}>
            <CircleCheck size={15} />
            {t("Горит и мигает")}
          </button>
        )}
        {live?.arm && <span className="hint">{t("сначала DISARM")}</span>}
        {!live && <span className="hint">{t("нужна связь с платой")}</span>}
        {record && <span className="hint">{t("пройдена {when}", { when: when(record.at) })}</span>}
      </div>
    </>
  );
}
