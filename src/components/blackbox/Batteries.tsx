// Батареи пилота (P14) в журнале полётов: реестр с номерами для наклеек,
// по каждой — полёты, циклы, сопротивление по полётам (график), просадка,
// прогноз времени полёта и «пора списать». Расчёт — core/batteries.ts,
// хранится в настройках Studio (settings.batteries).

import { BatteryFull, Link2, Plus, Printer, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";

import { api, errorText } from "../../api";
import { addPack, assignFlight, BatteryBook, bookStats, Chemistry, guessPack, labelsHtml, PackStats, removePack, updatePack } from "../../core/batteries";
import { fmtFlown, LogEntry } from "../../core/logbook";
import { t } from "../../i18n";
import { useApp } from "../../store";

export const chemName = (c: Chemistry) => ({ lipo: "LiPo", lihv: "LiHV", liion: "Li-ion" })[c];

const units = () => ({ h: t("ч"), m: t("мин"), s: t("с") });

const STATUS: Record<PackStats["status"], { cls: string; text: () => string }> = {
  new: { cls: "", text: () => t("новая") },
  ok: { cls: "ok", text: () => t("в порядке") },
  watch: { cls: "warn", text: () => t("присмотреться") },
  retire: { cls: "err", text: () => t("пора списать") },
};

const REASON: Record<string, () => string> = {
  ir: () => t("сопротивление выросло"),
  cycles: () => t("много циклов"),
  overdischarge: () => t("часто садили ниже предела"),
};

/** Сопротивление по полётам — линия, база (первые полёты) — пунктир. */
function IrSpark({ s }: { s: PackStats }) {
  if (s.ir.length < 2) return null;
  const w = 150;
  const h = 34;
  const vals = s.ir.map((x) => x.mohm);
  const lo = Math.min(...vals, s.irBase ?? Infinity) * 0.9;
  const hi = Math.max(...vals) * 1.05;
  const y = (v: number) => h - 2 - ((v - lo) / (hi - lo || 1)) * (h - 4);
  const x = (i: number) => 2 + (i / (vals.length - 1)) * (w - 4);
  return (
    <svg className="bt-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-label={t("Сопротивление по полётам")}>
      {s.irBase !== null && <line x1={0} x2={w} y1={y(s.irBase)} y2={y(s.irBase)} className="base" />}
      <polyline points={vals.map((v, i) => `${x(i)},${y(v)}`).join(" ")} className={STATUS[s.status].cls} />
    </svg>
  );
}

function PackCard({ s, onChange, book }: { s: PackStats; book: BatteryBook; onChange: (b: BatteryBook) => void }) {
  const p = s.pack;
  const st = STATUS[s.status];
  return (
    <div className={`bt-card ${p.retired ? "retired" : ""}`}>
      <div className="bt-head">
        <b className="bt-label">{p.label}</b>
        <div className="bt-title">
          <b>{p.name || t("Батарея")}</b>
          <span>
            {p.cells}S {p.capacityMah} {t("мА·ч")} · {chemName(p.chem)}
          </span>
        </div>
        {p.retired ? <i className="badge">{t("списана")}</i> : <i className={`badge ${st.cls}`}>{st.text()}</i>}
      </div>
      {s.reasons.length > 0 && !p.retired && <p className="bt-why">{s.reasons.map((r) => REASON[r]?.() ?? r).join(" · ")}</p>}
      <div className="bt-grid">
        <span>{t("Полётов")}</span>
        <b>{s.flights}</b>
        <span>{t("Налёт")}</span>
        <b>{fmtFlown(s.armedS, units())}</b>
        <span>{t("Циклов")}</span>
        <b title={t("Сумма расхода / ёмкость")}>{s.cycles.toFixed(1)}</b>
        <span>{t("Сопротивление")}</span>
        <b>
          {s.irNow === null ? "—" : `${s.irNow.toFixed(1)} ${t("мОм")}`}
          {s.irGrowth !== null && (
            <small className="muted">
              {" "}
              {s.irGrowth >= 0 ? "+" : ""}
              {(s.irGrowth * 100).toFixed(0)} %
            </small>
          )}
        </b>
        <span>{t("Мин. банка")}</span>
        <b>{s.minCell === null ? "—" : `${s.minCell.toFixed(2)} ${t("В")}`}</b>
        <span>{t("Полёт")}</span>
        <b title={t("По своей истории: расход в минуту и {p} % ёмкости", { p: 80 })}>
          {s.predictMin === null ? "—" : `≈ ${s.predictMin.toFixed(0)} ${t("мин")}`}
          {s.mahPerMin !== null && (
            <small className="muted">
              {" "}
              · {s.mahPerMin.toFixed(0)} {t("мА·ч/мин")}
            </small>
          )}
        </b>
      </div>
      <IrSpark s={s} />
      {(s.overDischarge > 0 || s.notFull > 0) && (
        <p className="bt-note">
          {s.overDischarge > 0 && t("ниже предела химии: {n}", { n: s.overDischarge })}
          {s.overDischarge > 0 && s.notFull > 0 && " · "}
          {s.notFull > 0 && t("взлёт не с полной: {n}", { n: s.notFull })}
        </p>
      )}
      <div className="bt-actions">
        <button className="btn small ghost" onClick={() => onChange(updatePack(book, p.id, { retired: !p.retired }))}>
          {p.retired ? t("Вернуть") : t("Списать")}
        </button>
        <button
          className="btn small ghost"
          title={t("Удалить из списка (полёты останутся в журнале)")}
          onClick={() => confirm(t("Удалить батарею №{n}? Полёты останутся в журнале.", { n: p.label })) && onChange(removePack(book, p.id))}
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}

function AddPack({ book, onChange, onDone }: { book: BatteryBook; onChange: (b: BatteryBook) => void; onDone: () => void }) {
  const last = book.packs[book.packs.length - 1];
  const [name, setName] = useState(last?.name ?? "");
  const [cells, setCells] = useState(last?.cells ?? 6);
  const [cap, setCap] = useState(last?.capacityMah ?? 1300);
  const [chem, setChem] = useState<Chemistry>(last?.chem ?? "lipo");
  const [count, setCount] = useState(1);
  const save = () => {
    let b = book;
    for (let i = 0; i < count; i++) b = addPack(b, { name: name.trim(), cells, capacityMah: cap, chem }, Date.now() + i);
    onChange(b);
    onDone();
  };
  return (
    <div className="bt-add">
      <label>
        {t("Название")}
        <input value={name} placeholder="Tattu R-Line" onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        {t("Банок")}
        <input type="number" min={1} max={12} value={cells} onChange={(e) => setCells(Math.max(1, Math.min(12, Number(e.target.value) || 1)))} />
      </label>
      <label>
        {t("Ёмкость, мА·ч")}
        <input type="number" min={100} max={50000} step={50} value={cap} onChange={(e) => setCap(Math.max(0, Number(e.target.value) || 0))} />
      </label>
      <label>
        {t("Химия")}
        <select value={chem} onChange={(e) => setChem(e.target.value as Chemistry)}>
          {(["lipo", "lihv", "liion"] as Chemistry[]).map((c) => (
            <option key={c} value={c}>
              {chemName(c)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("Сколько штук")}
        <input type="number" min={1} max={20} value={count} onChange={(e) => setCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} />
      </label>
      <button className="btn small primary" disabled={!cap} onClick={save}>
        {t("Добавить")}
      </button>
      <button className="btn small ghost" onClick={onDone}>
        {t("Отмена")}
      </button>
    </div>
  );
}

export function Batteries({ entries, book, onChange }: { entries: LogEntry[]; book: BatteryBook; onChange: (b: BatteryBook) => void }) {
  const toast = useApp((s) => s.toast);
  const [adding, setAdding] = useState(false);
  const stats = useMemo(() => bookStats(book, entries), [book, entries]);
  const guessed = useMemo(() => entries.filter((e) => !book.assign[e.key] && guessPack(book, e)), [book, entries]);

  const linkGuessed = () => {
    let b = book;
    for (const e of guessed) b = assignFlight(b, e.key, guessPack(book, e)!.id);
    onChange(b);
  };

  const printLabels = async () => {
    try {
      const packs = book.packs.filter((p) => !p.retired);
      const path = await api.printExport("openplane-battery-labels.html", labelsHtml(packs, t("Наклейки на батареи"), chemName, t("мА·ч")));
      toast("ok", t("Наклейки открыты в браузере: печать. Файл: {path}", { path }));
    } catch (e) {
      toast("err", errorText(e));
    }
  };

  return (
    <div className="bt-book">
      <div className="bt-bar">
        <button className="btn small" onClick={() => setAdding(true)} disabled={adding}>
          <Plus size={13} /> {t("Батарея")}
        </button>
        {book.packs.some((p) => !p.retired) && (
          <button className="btn small" onClick={() => void printLabels()} title={t("Лист с крупными номерами — вырезать и наклеить на батареи")}>
            <Printer size={13} /> {t("Наклейки")}
          </button>
        )}
        {guessed.length > 0 && (
          <button className="btn small" onClick={linkGuessed} title={t("Полёты без батареи, где подходит ровно одна батарея по числу банок")}>
            <Link2 size={13} /> {t("Привязать угаданные: {n}", { n: guessed.length })}
          </button>
        )}
      </div>
      {adding && <AddPack book={book} onChange={onChange} onDone={() => setAdding(false)} />}
      {!book.packs.length && !adding && (
        <p className="hint">
          <BatteryFull size={13} /> {t("Добавьте свои батареи и наклейте номера. В журнале у каждого полёта выберите батарею — здесь появятся циклы, просадка, сопротивление по полётам и когда батарею пора списать.")}
        </p>
      )}
      <div className="bt-cards">
        {stats.map((s) => (
          <PackCard key={s.pack.id} s={s} book={book} onChange={onChange} />
        ))}
      </div>
    </div>
  );
}
