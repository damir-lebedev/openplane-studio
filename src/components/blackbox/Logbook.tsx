// Журнал пилота и бортов (P13): все сохранённые полёты из Ангара — строкой
// таблицы, налёт пилота и каждого борта, экспорт CSV и печать / PDF (P13b,
// страница — core/logbookPrint.ts, открывается в браузере). Разбор — в фоне по
// одному файлу; готовые строки кэшируются в localStorage (ключ — путь,
// размер и время файла), так что второй раз журнал открывается сразу.
// P14: у полёта — своя батарея (выбор в строке), вкладка «Батареи» —
// реестр, износ и прогноз (Batteries.tsx, хранится в настройках Studio).
// P13c: полёты, которые Studio записала по живой телеметрии (без ящика), —
// строками с пометкой TLM; тот же полёт из ящика их прячет.

import { BatteryFull, BookOpen, Download, MapPin, Mountain, Printer, Radio, Timer, Wrench, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { api, errorText, inTauri, LogFile } from "../../api";
import { assignFlight, BatteryBook, emptyBook, guessPack } from "../../core/batteries";
import { dedupe, entryFromFlight, fmtFlown, fmtReserve, LogEntry, toCsv, totals } from "../../core/logbook";
import { fmtDist, logbookHtml } from "../../core/logbookPrint";
import { dueCount, emptyMaint, MaintBook, maintenance } from "../../core/maintenance";
import { entryFromTlm, mergeTlm, tlmKey } from "../../core/tlmFlights";
import { locale, t } from "../../i18n";
import { useApp } from "../../store";
import { Batteries } from "./Batteries";
import { decode } from "./decode";
import { Maintenance } from "./Maintenance";

// v2 — в строке сопротивление батареи и напряжение перед полётом (P14);
// v3 — вибрации и нагрев регуляторов за полёт (P15)
const CACHE = "openplane.logbook.v3";

type Cache = Record<string, LogEntry>;

function loadCache(): Cache {
  try {
    return JSON.parse(localStorage.getItem(CACHE) ?? "{}") as Cache;
  } catch {
    return {};
  }
}

function saveCache(c: Cache) {
  try {
    localStorage.setItem(CACHE, JSON.stringify(c));
  } catch {
    /* кэш — только ускорение */
  }
}

const cacheKey = (f: LogFile) => `${f.path}|${f.bytes}|${f.modified}`;

/** Папка проекта в Ангаре: …/<id>/blackbox/<файл> → id. */
const projectOf = (path: string) => /[\\/]([\w-]+)[\\/]blackbox[\\/][^\\/]+$/i.exec(path)?.[1] ?? null;

const units = () => ({ h: t("ч"), m: t("мин"), s: t("с") });

/** Батарея полёта: привязанная, «угаданная» (единственная с теми же банками — со знаком ?) или пусто. */
function PackPick({ entry, book, onChange }: { entry: LogEntry; book: BatteryBook; onChange: (b: BatteryBook) => void }) {
  const id = book.assign[entry.key] ?? "";
  const guess = id ? null : guessPack(book, entry);
  const packs = book.packs.filter((p) => !p.retired || p.id === id);
  if (!packs.length) return <span className="muted">—</span>;
  return (
    <select
      className={`lb-pack ${id ? "" : "unset"}`}
      value={id}
      title={guess ? t("Похоже, батарея №{n} — выберите, чтобы привязать", { n: guess.label }) : t("Батарея этого полёта")}
      onChange={(ev) => onChange(assignFlight(book, entry.key, ev.target.value || null))}
    >
      <option value="">{guess ? `${guess.label}?` : "—"}</option>
      {packs.map((p) => (
        <option key={p.id} value={p.id}>
          {p.label}
          {p.name ? ` · ${p.name}` : ""}
        </option>
      ))}
    </select>
  );
}

export function Logbook({ onOpen }: { onOpen: (path: string, name: string) => void }) {
  const copters = useApp((s) => s.copters);
  const planes = useApp((s) => s.planes);
  const toast = useApp((s) => s.toast);
  const saved = useApp((s) => s.settings.batteries);
  const saveSettings = useApp((s) => s.saveSettings);
  const book: BatteryBook = saved ?? emptyBook();
  const setBook = (b: BatteryBook) => void saveSettings({ batteries: b });
  const savedMaint = useApp((s) => s.settings.maintenance);
  const maint: MaintBook = savedMaint ?? emptyMaint();
  const setMaint = (b: MaintBook) => void saveSettings({ maintenance: b });
  const [view, setView] = useState<"flights" | "packs" | "maint">("flights");
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of [...copters, ...planes]) m.set(p.id, p.name);
    return m;
  }, [copters, planes]);
  const ids = useMemo(() => [...names.keys()].sort().join(","), [names]);

  const [files, setFiles] = useState<LogFile[] | null>(null);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [pending, setPending] = useState(0);
  const [craft, setCraft] = useState<string | null>(null);

  // все папки: каждый борт Ангара и общая
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    const list = ids ? ids.split(",") : [];
    void Promise.all([api.bbFiles(null), ...list.map((id) => api.bbFiles(id))]).then(
      (lists) => {
        if (!alive) return;
        const byPath = new Map<string, LogFile>();
        for (const l of lists) for (const f of l) byPath.set(f.path, f);
        setFiles([...byPath.values()]);
      },
      () => alive && setFiles([]),
    );
    return () => {
      alive = false;
    };
  }, [ids]);

  // строки: из кэша сразу, остальное — разбором по одному
  useEffect(() => {
    if (!files) return;
    let alive = true;
    const cache = loadCache();
    const ready: LogEntry[] = [];
    const todo: LogFile[] = [];
    const next: Cache = {};
    for (const f of files) {
      const hit = cache[cacheKey(f)];
      if (hit) {
        ready.push(hit);
        next[cacheKey(f)] = hit;
      } else todo.push(f);
    }
    setEntries(ready);
    setPending(todo.length);
    saveCache(next); // удалённые файлы уходят из кэша
    void (async () => {
      for (const f of todo) {
        if (!alive) return;
        try {
          const flight = await decode(await api.bbRead(f.path));
          if (!Object.keys(flight.series).length) throw new Error("empty");
          const id = projectOf(f.path);
          const e = entryFromFlight(flight, { path: f.path, name: f.name, modified: f.modified }, (id && names.get(id)) || "");
          next[cacheKey(f)] = e;
          saveCache(next);
          if (alive) setEntries((list) => [...list, e]);
        } catch {
          /* битый или пустой журнал — в журнал пилота не идёт */
        }
        if (alive) setPending((n) => n - 1);
      }
    })();
    return () => {
      alive = false;
    };
  }, [files, names]);

  const tlmSaved = useApp((s) => s.settings.tlmFlights);
  const tlm = useMemo(() => (tlmSaved ?? []).map((f) => entryFromTlm(f, names)), [tlmSaved, names]);
  const all = useMemo(() => dedupe(mergeTlm(entries, tlm)), [entries, tlm]);
  const dropTlm = (key: string) => void saveSettings({ tlmFlights: (tlmSaved ?? []).filter((f) => tlmKey(f) !== key) });
  const openRow = (e: LogEntry) => {
    if (e.dateSource === "tlm") toast("info", t("Полёт записан по телеметрии — файла чёрного ящика у него нет"));
    else onOpen(e.path, e.file);
  };
  const sum = useMemo(() => totals(all), [all]);
  const service = useMemo(() => maintenance(maint, all), [maint, all]);
  const due = dueCount(service);
  const shown = craft ? all.filter((e) => e.craft === craft) : all;

  const exportCsv = async () => {
    try {
      const path = await api.textExport(`openplane-logbook-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(shown));
      toast("ok", t("Сохранено: {path}", { path }));
    } catch (e) {
      toast("err", errorText(e));
    }
  };

  const exportPdf = async () => {
    try {
      const title = craft ?? t("Все борта");
      const path = await api.printExport(`openplane-logbook-${new Date().toISOString().slice(0, 10)}.html`, logbookHtml(shown, title));
      toast("ok", t("Журнал открыт в браузере: печать или «Сохранить как PDF». Файл: {path}", { path }));
    } catch (e) {
      toast("err", errorText(e));
    }
  };

  if (!inTauri()) return null;
  const fmtDate = (ms: number) =>
    new Date(ms).toLocaleString(locale(), {
      dateStyle: "medium",
      timeStyle: "short",
    });

  return (
    <div className="bb-logbook">
      <div className="section-title">
        <BookOpen size={14} /> {t("Журнал полётов")}
        {pending > 0 && <small>{t("разбираю журналы: осталось {n}", { n: pending })}</small>}
        <span className="grow" />
        <div className="seg" role="group">
          <button className={view === "flights" ? "on" : ""} onClick={() => setView("flights")}>
            {t("Полёты")}
          </button>
          <button className={view === "packs" ? "on" : ""} onClick={() => setView("packs")}>
            <BatteryFull size={13} /> {t("Батареи")}
          </button>
          <button className={view === "maint" ? "on" : ""} onClick={() => setView("maint")} title={due ? t("Пора обслужить: {n}", { n: due }) : t("ТО бортов по налёту")}>
            <Wrench size={13} /> {t("ТО")}
            {due > 0 && <em className="lb-due">{due}</em>}
          </button>
        </div>
        {view === "flights" && shown.length > 0 && (
          <button className="btn small" onClick={() => void exportCsv()} title={t("Таблица для Excel / LibreOffice — в «Загрузки»")}>
            <Download size={13} /> CSV
          </button>
        )}
        {view === "flights" && shown.length > 0 && (
          <button className="btn small" onClick={() => void exportPdf()} title={t("Страница журнала для печати — откроется в браузере, там «Сохранить как PDF»")}>
            <Printer size={13} /> PDF
          </button>
        )}
      </div>
      {view === "packs" && <Batteries entries={all} book={book} onChange={setBook} />}
      {view === "maint" && <Maintenance list={service} book={maint} onChange={setMaint} />}
      {view === "flights" && !all.length && !pending && <p className="hint">{t("Здесь будет журнал: каждый скачанный с платы полёт — строкой, налёт пилота и каждого борта.")}</p>}
      {view === "flights" && all.length > 0 && (
        <>
          <div className="bb-chips lb-totals">
            <div className="bb-chip">
              <span>{t("Налёт пилота")}</span>
              <b>{fmtFlown(sum.armedS, units())}</b>
            </div>
            <div className="bb-chip">
              <span>{t("Полётов")}</span>
              <b>{sum.flights}</b>
            </div>
            <div className="bb-chip">
              <span>{t("Самый долгий")}</span>
              <b>{fmtFlown(sum.longestS, units())}</b>
            </div>
            {sum.maxDistM !== null && (
              <div className="bb-chip">
                <span>{t("Дальше всего")}</span>
                <b>{fmtDist(sum.maxDistM)}</b>
              </div>
            )}
          </div>
          <div className="lb-crafts">
            <button className={`lb-craft ${craft === null ? "on" : ""}`} onClick={() => setCraft(null)}>
              <b>{t("Все борта")}</b>
              <span>{fmtFlown(sum.armedS, units())}</span>
            </button>
            {sum.crafts.map((c) => (
              <button key={c.craft} className={`lb-craft ${craft === c.craft ? "on" : ""}`} onClick={() => setCraft(craft === c.craft ? null : c.craft)}>
                <b>{c.craft}</b>
                <span>
                  {fmtFlown(c.armedS, units())} · {t("полётов {n}", { n: c.flights })}
                  {c.events > 0 && <em className="warn"> · {t("событий {n}", { n: c.events })}</em>}
                </span>
              </button>
            ))}
          </div>
          <div className="lb-table">
            <div className="lb-row lb-head">
              <span>{t("Дата")}</span>
              <span>{t("Борт")}</span>
              <span>
                <Timer size={12} /> {t("В воздухе")}
              </span>
              <span>
                <Mountain size={12} /> {t("Высота")}
              </span>
              <span>
                <MapPin size={12} /> {t("Удаление")}
              </span>
              <span>{t("Батарея")}</span>
              <span>№</span>
              <span>{t("События")}</span>
            </div>
            {shown.map((e) => (
              <div
                key={e.key}
                className="lb-row"
                role="button"
                tabIndex={0}
                onClick={() => openRow(e)}
                onKeyDown={(ev) => ev.key === "Enter" && openRow(e)}
                title={e.dateSource === "tlm" ? t("Записано Studio по телеметрии, без чёрного ящика") : e.file}
              >
                <span>
                  {fmtDate(e.date)}
                  {e.dateSource === "file" && (
                    <small className="muted" title={t("На борту не было GPS-времени: дата — когда файл сохранён на ПК")}>
                      {" "}
                      ≈
                    </small>
                  )}
                </span>
                <span className="lb-name">
                  {e.craft}{" "}
                  {e.dateSource === "tlm" ? (
                    <>
                      <small className="muted lb-tlm">
                        <Radio size={11} /> TLM
                      </small>
                      <button
                        className="lb-drop"
                        title={t("Убрать из журнала (например, проверка моторов на столе)")}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          dropTlm(e.key);
                        }}
                      >
                        <X size={11} />
                      </button>
                    </>
                  ) : (
                    <small className="muted">#{e.number}</small>
                  )}
                </span>
                <span>{fmtFlown(e.armedS, units())}</span>
                <span>{e.maxAltM === null ? "—" : `${e.maxAltM.toFixed(0)} ${t("м")}`}</span>
                <span>{fmtDist(e.maxDistM)}</span>
                <span>
                  {e.mah ? `${e.mah.toFixed(0)} ${t("мА·ч")}` : "—"}
                  {e.minVolts !== null && e.cells ? (
                    <small className="muted">
                      {" "}
                      · {(e.minVolts / e.cells).toFixed(2)} {t("В/банка")}
                    </small>
                  ) : null}
                  {e.irMohm ? (
                    <small className="muted">
                      {" "}
                      · {e.irMohm.toFixed(0)} {t("мОм")}
                    </small>
                  ) : null}
                  {e.rthMinS != null ? (
                    <small className="muted" title={t("Наименьший запас до дома за полёт: сколько ещё можно было лететь и вернуться")}>
                      {" "}
                      · ⌂{fmtReserve(e.rthMinS)}
                    </small>
                  ) : null}
                </span>
                <span onClick={(ev) => ev.stopPropagation()} onKeyDown={(ev) => ev.stopPropagation()}>
                  <PackPick entry={e} book={book} onChange={setBook} />
                </span>
                <span className="lb-events">
                  {e.failsafe > 0 && <i className="badge err">FAILSAFE{e.failsafe > 1 ? ` ×${e.failsafe}` : ""}</i>}
                  {e.rescue > 0 && <i className="badge warn">RESCUE{e.rescue > 1 ? ` ×${e.rescue}` : ""}</i>}
                  {e.crash > 0 && <i className="badge err">{t("авария")}</i>}
                  {e.overload > 0 && <i className="badge warn">{t("перегрузка")}</i>}
                  {e.cut && (
                    <i className="badge warn" title={t("Связь с бортом пропала в воздухе: налёт — до последнего кадра телеметрии")}>
                      {t("связь пропала")}
                    </i>
                  )}
                  {(e.rthNow ?? 0) > 0 && (
                    <i className="badge warn" title={t("Запас до дома кончался: батареи на возврат было впритык или ветер не пускал")}>
                      RTH NOW{(e.rthNow ?? 0) > 1 ? ` ×${e.rthNow}` : ""}
                    </i>
                  )}
                  {!e.failsafe && !e.rescue && !e.crash && !e.overload && !e.rthNow && !e.cut && <span className="muted">—</span>}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
