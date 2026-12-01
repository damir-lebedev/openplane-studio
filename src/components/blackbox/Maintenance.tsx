// ТО по налёту (P15) в журнале полётов: по каждому борту — винты, моторы,
// регуляторы, рама; сколько налетали с обслуживания из интервала, «пора»
// раньше срока по аварии, росту вибраций и нагреву регуляторов. Расчёт —
// core/maintenance.ts, хранится в настройках Studio (settings.maintenance).

import { Check, RotateCcw, Wrench } from "lucide-react";

import { fmtFlown } from "../../core/logbook";
import { CraftMaint, lastDone, markDone, MaintBook, PartKind, PartState, PARTS, setPartHours, undoDone } from "../../core/maintenance";
import { locale, t } from "../../i18n";

const units = () => ({ h: t("ч"), m: t("мин"), s: t("с") });

const PART: Record<PartKind, { name: () => string; what: () => string }> = {
  props: { name: () => t("Винты"), what: () => t("Сколы, трещины, балансировка; после аварии — заменить") },
  motors: { name: () => t("Моторы"), what: () => t("Люфт и шум подшипников, вал, магниты, затяжка винтов крепления") },
  escs: { name: () => t("Регуляторы"), what: () => t("Пайка, конденсатор, следы перегрева, обдув") },
  frame: { name: () => t("Рама и крепёж"), what: () => t("Трещины лучей, винты рамы, стойки, демпферы полётника, антенны") },
};

const STATUS: Record<PartState["status"], { cls: string; text: () => string }> = {
  ok: { cls: "ok", text: () => t("в порядке") },
  soon: { cls: "warn", text: () => t("скоро") },
  due: { cls: "err", text: () => t("пора") },
};

function reasonText(p: PartState): string[] {
  return p.reasons.map((r) => {
    if (r === "hours") return t("налёт {used} % интервала", { used: Math.round(p.used * 100) });
    if (r === "crash") return t("авария после ТО: {n}", { n: p.crashes });
    if (r === "vib") return t("вибрации +{p} % от первых полётов после ТО", { p: Math.round((p.vibGrowth ?? 0) * 100) });
    if (r === "heat") return t("регуляторы грелись до {c} °C", { c: p.escPeakC ?? 0 });
    return r;
  });
}

/** Вибрации по полётам: рост — повод смотреть винты и моторы. */
function VibSpark({ c }: { c: CraftMaint }) {
  if (c.vib.length < 2) return null;
  const w = 300;
  const h = 40;
  const vals = c.vib.map((v) => v.dps);
  const lo = Math.min(...vals) * 0.9;
  const hi = Math.max(...vals) * 1.05;
  const y = (v: number) => h - 2 - ((v - lo) / (hi - lo || 1)) * (h - 4);
  const x = (i: number) => 2 + (i / (vals.length - 1)) * (w - 4);
  const props = c.parts.find((p) => p.part === "props")!;
  return (
    <div className="mt-vib">
      <span>
        {t("Вибрации по полётам")}: <b>{vals[vals.length - 1].toFixed(1)}</b> {t("°/с")}
      </span>
      <svg className="bt-spark" width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-label={t("Вибрации по полётам")}>
        {props.vibBase !== null && <line x1={0} x2={w} y1={y(props.vibBase)} y2={y(props.vibBase)} className="base" />}
        <polyline points={vals.map((v, i) => `${x(i)},${y(v)}`).join(" ")} className={STATUS[props.status].cls} />
      </svg>
    </div>
  );
}

function PartRow({ craft, p, book, onChange }: { craft: string; p: PartState; book: MaintBook; onChange: (b: MaintBook) => void }) {
  const st = STATUS[p.status];
  const last = lastDone(book, craft, p.part);
  const fmtDay = (ms: number) => new Date(ms).toLocaleDateString(locale(), { dateStyle: "medium" });
  return (
    <div className={`mt-part ${st.cls}`}>
      <div className="mt-part-head">
        <b title={PART[p.part].what()}>{PART[p.part].name()}</b>
        <i className={`badge ${st.cls}`}>{st.text()}</i>
      </div>
      <div className="mt-bar" title={t("Налёт с обслуживания из интервала")}>
        <i style={{ width: `${Math.min(100, p.used * 100)}%` }} />
      </div>
      <div className="mt-part-info">
        <span>
          {fmtFlown(p.flownS, units())} {t("из")}{" "}
          <input
            type="number"
            min={0.5}
            max={500}
            step={0.5}
            value={p.intervalH}
            title={t("Интервал обслуживания, часы налёта")}
            onChange={(e) => onChange(setPartHours(book, craft, p.part, Number(e.target.value) || null))}
          />{" "}
          {t("ч")} · {t("полётов {n}", { n: p.flights })}
        </span>
        <span className="muted">
          {last ? t("ТО: {date}", { date: fmtDay(last.date) }) : t("ТО не отмечали — считаю с первого полёта")}
          {last && (
            <button className="link" title={t("Убрать эту отметку")} onClick={() => onChange(undoDone(book, last))}>
              <RotateCcw size={11} />
            </button>
          )}
        </span>
      </div>
      {p.reasons.length > 0 && p.status !== "ok" && <p className="bt-why">{reasonText(p).join(" · ")}</p>}
      <div className="mt-part-foot">
        <small className="muted">{PART[p.part].what()}</small>
        <button className="btn small" onClick={() => onChange(markDone(book, craft, [p.part]))} title={t("Отметить: обслужил сегодня")}>
          <Check size={13} /> {t("Сделано")}
        </button>
      </div>
    </div>
  );
}

export function Maintenance({ list, book, onChange }: { list: CraftMaint[]; book: MaintBook; onChange: (b: MaintBook) => void }) {
  if (!list.length)
    return (
      <p className="hint">
        <Wrench size={13} /> {t("Здесь будет ТО бортов: налёт винтов, моторов, регуляторов и рамы с последнего обслуживания — по журналам полётов.")}
      </p>
    );
  return (
    <div className="mt-book">
      <p className="hint">
        <Wrench size={13} />{" "}
        {t(
          "Срок — по налёту с последнего «Сделано». Раньше срока подскажут журналы: авария, рост вибраций (винты, моторы), нагрев регуляторов — если прошивка их пишет.",
        )}
      </p>
      {list.map((c) => {
        const st = STATUS[c.worst];
        return (
          <div key={c.craft} className="bt-card mt-card">
            <div className="bt-head">
              <div className="bt-title">
                <b>{c.craft}</b>
                <span>
                  {fmtFlown(c.flownS, units())} · {t("полётов {n}", { n: c.flights })}
                </span>
              </div>
              <i className={`badge ${st.cls}`}>{st.text()}</i>
              <button className="btn small ghost" title={t("Перебрал всё: отметить все узлы сегодняшним днём")} onClick={() => onChange(markDone(book, c.craft, PARTS))}>
                <Wrench size={13} /> {t("Всё обслужено")}
              </button>
            </div>
            <VibSpark c={c} />
            <div className="mt-parts">
              {c.parts.map((p) => (
                <PartRow key={p.part} craft={c.craft} p={p} book={book} onChange={onChange} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
