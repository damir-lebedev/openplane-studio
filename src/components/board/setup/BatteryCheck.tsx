// Батарея и пищалка: показания разъёма B1 против мультиметра и ваттметра,
// проверка пищалки BUZ (control/BatteryMonitor.h и control/Beeper.h прошивки).
// Плата шлёт вольты без поправки (vbu) и выход датчика тока (cv) — поправки
// считаются тут и пишутся в проект (BATT_*), показания с ними видны сразу,
// а на плате — после «Прошить».

import { BatteryMedium, CircleCheck, Crosshair, Gauge, RotateCcw, Volume2 } from "lucide-react";
import { useState } from "react";

import { api } from "../../../api";
import { setParamValue } from "../../../core/params";
import {
  alarmLevel,
  alarmsProblem,
  batteryAlarms,
  batteryCal,
  BattAlarm,
  boardCells,
  cellScale,
  fitAmpsOffset,
  fitAmpsPerVolt,
  fitVoltTrim,
  FitResult,
  lipoCells,
  projectAmps,
  projectVolts,
} from "../../../core/planeBattery";
import { t } from "../../../i18n";
import { useApp } from "../../../store";
import { useLive } from "../../live/LiveWidgets";
import { ParamField } from "../ParamField";
import { usePassed, when } from "./common";

export function BatteryCheck() {
  const manifest = useApp((s) => s.manifest)!;
  const plane = useApp((s) => s.current())!;
  const updatePlane = useApp((s) => s.updatePlane);
  const live = useLive();
  const { record, pass } = usePassed("battery");
  const [meterV, setMeterV] = useState("");
  const [meterA, setMeterA] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [beeped, setBeeped] = useState(false);
  const cal = batteryCal(manifest, plane);
  const supported = live?.vbu !== undefined;
  const rawV = live?.vbu ?? 0;
  const sensorV = live?.cv ?? 0;
  const volts = projectVolts(rawV, cal);
  const amps = projectAmps(sensorV, cal);
  const present = supported && volts >= 2;
  const cells = present ? lipoCells(volts) : null;

  const apply = (name: string, r: FitResult, done: (v: number) => string) => {
    if (!r.ok) {
      setMsg(r.why);
      return;
    }
    updatePlane((p) => setParamValue(manifest, p, name, r.value));
    setMsg(done(r.value));
  };

  return (
    <>
      <p className="check-lead">
        {t("Батарея на разъёме B1, винт снят. Сравните напряжение с мультиметром на балансире или разъёме батареи — плата подгонит себя одной кнопкой. Новые поправки видны тут сразу, на плате — после «Прошить».")}
      </p>
      {!live && <p className="hint">{t("нужна связь с платой")}</p>}
      {live && !supported && <p className="hint">{t("Прошивка на плате не шлёт напряжение батареи — прошейте этот самолёт.")}</p>}

      {supported && (
        <div className="row lights-check">
          <div className={`batt-face${present ? " on" : ""}`}>
            <BatteryMedium size={30} />
          </div>
          <div className="hint">
            <div className="batt-volts mono">{present ? t("{v} В", { v: volts.toFixed(2) }) : t("нет батареи")}</div>
            {present && cells && <div>{t("{s}S LiPo, {c} В на банку", { s: cells, c: (volts / cells).toFixed(2) })}</div>}
            {!present && <div>{t("плата питается от USB: на делителе {v} В", { v: rawV.toFixed(2) })}</div>}
            <div className="mono">
              {amps === null
                ? t("датчик тока не настроен · выход {v} В", { v: sensorV.toFixed(3) })
                : t("ток {a} А · израсходовано {m} мА·ч", { a: amps.toFixed(1), m: Math.round(live?.mah ?? 0) })}
            </div>
          </div>
        </div>
      )}

      {present && (
        <div className="batt-fit">
          <div className="row">
            <Gauge size={15} />
            <span>{t("Мультиметр показывает")}</span>
            <input className="input compact" style={{ width: 80 }} type="number" step={0.01} min={0} value={meterV} onChange={(e) => setMeterV(e.target.value)} />
            <span>{t("В")}</span>
            <button className="btn small" onClick={() => apply("BATT_VOLT_TRIM", fitVoltTrim(rawV, Number(meterV)), (v) => t("поправка напряжения {v} — в проекте", { v }))}>
              {t("Подогнать")}
            </button>
          </div>
          <div className="row">
            <Crosshair size={15} />
            <span>{t("Мотор стоит — это ноль тока")}</span>
            <button
              className="btn small"
              disabled={live!.arm}
              onClick={() => apply("BATT_AMPS_OFFSET_V", fitAmpsOffset(sensorV), (v) => t("ноль датчика {v} В — в проекте", { v }))}
            >
              {t("Поставить ноль")}
            </button>
          </div>
          <div className="row">
            <Gauge size={15} />
            <span>{t("Ваттметр под нагрузкой показывает")}</span>
            <input className="input compact" style={{ width: 80 }} type="number" step={0.1} min={0} value={meterA} onChange={(e) => setMeterA(e.target.value)} />
            <span>{t("А")}</span>
            <button className="btn small" onClick={() => apply("BATT_AMPS_PER_VOLT", fitAmpsPerVolt(sensorV, cal.offsetV, Number(meterA)), (v) => t("датчик тока {v} А/В — в проекте", { v }))}>
              {t("Подогнать")}
            </button>
          </div>
          {msg && <p className="hint">{msg}</p>}
        </div>
      )}

      <LowBattery volts={present ? volts : null} boardCells={live?.cells} boardAlarm={live?.bst} />

      <div className="row" style={{ marginTop: 10 }}>
        <button
          className="btn"
          disabled={!live || live.arm || !!live.beep}
          onClick={() => {
            setBeeped(true);
            void api.linkCommand("beep test");
          }}
        >
          <Volume2 size={15} />
          {t("Пискнуть")}
        </button>
        {beeped && (
          <button className="btn primary" disabled={!present} onClick={() => pass(t("{v} В, пищалка слышна", { v: volts.toFixed(2) }))}>
            {record ? <RotateCcw size={15} /> : <CircleCheck size={15} />}
            {t("Три писка, напряжение сходится")}
          </button>
        )}
        {live?.arm && <span className="hint">{t("сначала DISARM")}</span>}
        {record && <span className="hint">{t("пройдена {when}", { when: when(record.at) })}</span>}
      </div>
    </>
  );
}

const alarmText = (a: BattAlarm) => (a === "CRIT" ? t("тревога") : a === "WARN" ? t("предупреждение") : t("в норме"));

// Пороги низкой батареи (BATT_*) и шкала: где сейчас банка относительно них.
// Плата добавляет выдержку 5 с и держит тревогу до отключения батареи.
function LowBattery({ volts, boardCells: liveCells, boardAlarm }: { volts: number | null; boardCells?: number; boardAlarm?: BattAlarm }) {
  const manifest = useApp((s) => s.manifest)!;
  const plane = useApp((s) => s.current())!;
  const a = batteryAlarms(manifest, plane);
  const problem = alarmsProblem(a);
  const cells = volts === null ? 0 : liveCells || boardCells(volts, a.cells);
  const cellV = cells > 0 && volts !== null ? volts / cells : null;
  const level = cellV === null ? null : alarmLevel(cellV, a);
  const mark = (v: number, cls: string, label: string) =>
    v > 0 && (
      <div className={`batt-mark ${cls}`} style={{ left: `${cellScale(v) * 100}%` }} title={label}>
        <span>{v.toFixed(2)}</span>
      </div>
    );

  return (
    <div className="batt-low">
      <div className="row">
        <strong>{t("Низкая батарея")}</strong>
        {boardAlarm && (
          <span className={`batt-chip ${boardAlarm.toLowerCase()}`}>{t("плата: {s}", { s: alarmText(boardAlarm) })}</span>
        )}
      </div>
      <div className="batt-scale">
        <div className="batt-zone" />
        {mark(a.crit, "crit", t("тревога"))}
        {mark(a.warn, "warn", t("предупреждение"))}
        {cellV !== null && <div className={`batt-now ${level?.toLowerCase()}`} style={{ left: `${cellScale(cellV) * 100}%` }} />}
      </div>
      <div className="batt-scale-legend mono">
        <span>3.0</span>
        <span>{cellV !== null ? t("{c} В на банку · {s}S", { c: cellV.toFixed(2), s: cells }) : t("В на банку")}</span>
        <span>4.2</span>
      </div>
      <div className="batt-fit">
        <ParamField name="BATT_WARN_CELL_V" label={t("Предупредить ниже, В на банку")} hint={t("двойной писк, OLED, MAVLink")} />
        <ParamField name="BATT_CRIT_CELL_V" label={t("Тревога ниже, В на банку")} hint={t("частый писк и действие ниже")} />
        <ParamField name="BATT_CRIT_ACTION" label={t("При тревоге в воздухе")} hint={t("RTH — домой (без GPS только пищит), LAND — посадка, NONE — только пищит")} />
        <ParamField name="BATT_CELLS" label={t("Банок")} hint={t("0 — плата считает сама при подключении")} />
      </div>
      {problem && <p className="hint warn">{problem}</p>}
      <p className="hint">{t("Ниже порога 5 с подряд — тревога; держится до отключения батареи. Новые пороги на плате — после «Прошить».")}</p>
    </div>
  );
}
