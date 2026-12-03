// Журнал пилота на бумаге и в PDF (P13b): готовая страница .html — итоги налёта,
// налёт по бортам, таблица полётов и строка для подписи. Studio сохраняет её в
// «Загрузки» и открывает в браузере; страница сама зовёт печать — там «Сохранить
// как PDF». Свой PDF не собираем: шрифты с кириллицей в файл встраивает браузер.

import { locale, t } from "../i18n";
import { fmtFlown, LogEntry, totals } from "./logbook";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const units = () => ({ h: t("ч"), m: t("мин"), s: t("с") });

/** «850 м», «1.25 км», нет — «—». */
export function fmtDist(m: number | null): string {
  if (m === null) return "—";
  return m >= 1000 ? `${(m / 1000).toFixed(2)} ${t("км")}` : `${m.toFixed(0)} ${t("м")}`;
}

/** События полёта словами: «FAILSAFE ×2, авария»; ничего — «—». */
export function eventsText(e: LogEntry): string {
  const out: string[] = [];
  const times = (n: number) => (n > 1 ? ` ×${n}` : "");
  if (e.failsafe) out.push(`FAILSAFE${times(e.failsafe)}`);
  if (e.rescue) out.push(`RESCUE${times(e.rescue)}`);
  if (e.crash) out.push(t("авария"));
  if (e.overload) out.push(t("перегрузка"));
  return out.length ? out.join(", ") : "—";
}

const CSS = `
@page { size: A4 landscape; margin: 12mm; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.35 "Segoe UI", system-ui, -apple-system, sans-serif; color: #111; margin: 0; }
h1 { font-size: 16pt; margin: 0 0 2mm; }
.sub { color: #555; margin: 0 0 5mm; }
.totals { display: flex; gap: 8mm; margin: 0 0 5mm; }
.totals div { border: 1px solid #bbb; border-radius: 2mm; padding: 2mm 4mm; }
.totals span { display: block; color: #555; font-size: 9pt; }
.totals b { font-size: 13pt; }
h2 { font-size: 11.5pt; margin: 5mm 0 2mm; }
table { width: 100%; border-collapse: collapse; }
th, td { border-bottom: 1px solid #ccc; padding: 1.2mm 2mm; text-align: left; vertical-align: top; }
th { border-bottom: 1.5px solid #333; font-size: 9pt; color: #333; }
td.n, th.n { text-align: right; white-space: nowrap; }
tr { break-inside: avoid; }
thead { display: table-header-group; }
.muted { color: #777; }
.warn { color: #a40; font-weight: 600; }
.note { color: #666; font-size: 8.5pt; margin-top: 3mm; }
.sign { margin-top: 12mm; display: flex; gap: 20mm; }
.sign div { flex: 1; border-top: 1px solid #333; padding-top: 1mm; color: #555; font-size: 9pt; }
@media screen { body { max-width: 1100px; margin: 10mm auto; padding: 0 6mm; } }
`;

/**
 * Страница журнала для печати. entries — уже отобранные строки (все борта или
 * один), новые сверху; title — подпись («Все борта» или имя борта).
 */
export function logbookHtml(entries: LogEntry[], title: string, now = Date.now()): string {
  const sum = totals(entries);
  const lang = locale();
  const date = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" });
  const u = units();
  const fromFile = entries.some((e) => e.dateSource === "file");
  const fromTlm = entries.some((e) => e.dateSource === "tlm");

  const crafts = sum.crafts
    .map(
      (c) =>
        `<tr><td>${esc(c.craft || "—")}</td><td class="n">${c.flights}</td><td class="n">${esc(fmtFlown(c.armedS, u))}</td>` +
        `<td>${esc(date(c.last))}</td><td class="n">${c.events || "—"}</td></tr>`,
    )
    .join("\n");

  const rows = entries
    .map((e) => {
      const batt = [e.mah ? `${e.mah.toFixed(0)} ${t("мА·ч")}` : "", e.minVolts !== null && e.cells ? `${(e.minVolts / e.cells).toFixed(2)} ${t("В/банка")}` : ""]
        .filter(Boolean)
        .join(" · ");
      const ev = eventsText(e);
      return (
        `<tr><td>${esc(date(e.date))}${e.dateSource === "file" ? ' <span class="muted">≈</span>' : ""}</td>` +
        `<td>${esc(e.craft || "—")} <span class="muted">${e.dateSource === "tlm" ? "TLM" : `#${e.number}`}</span></td>` +
        `<td class="n">${esc(fmtFlown(e.armedS, u))}</td>` +
        `<td class="n">${e.maxAltM === null ? "—" : `${e.maxAltM.toFixed(0)} ${esc(t("м"))}`}</td>` +
        `<td class="n">${esc(fmtDist(e.maxDistM))}</td>` +
        `<td>${esc(batt || "—")}</td>` +
        `<td${ev === "—" ? "" : ' class="warn"'}>${esc(ev)}</td>` +
        `<td>${esc(e.modes.join(" ") || "—")}</td></tr>`
      );
    })
    .join("\n");

  const chip = (label: string, value: string) => `<div><span>${esc(label)}</span><b>${esc(value)}</b></div>`;

  return `<!doctype html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t("Журнал полётов"))} — ${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<h1>${esc(t("Журнал полётов"))} — ${esc(title)}</h1>
<p class="sub">OpenPlane Studio · ${esc(t("напечатано {date}", { date: date(now) }))}</p>
<div class="totals">
${chip(t("Налёт пилота"), fmtFlown(sum.armedS, u))}
${chip(t("Полётов"), String(sum.flights))}
${chip(t("Самый долгий"), fmtFlown(sum.longestS, u))}
${sum.maxDistM !== null ? chip(t("Дальше всего"), fmtDist(sum.maxDistM)) : ""}
</div>
<h2>${esc(t("Налёт по бортам"))}</h2>
<table>
<thead><tr><th>${esc(t("Борт"))}</th><th class="n">${esc(t("Полётов"))}</th><th class="n">${esc(t("Налёт"))}</th><th>${esc(t("Последний полёт"))}</th><th class="n">${esc(t("События"))}</th></tr></thead>
<tbody>
${crafts}
</tbody>
</table>
<h2>${esc(t("Полёты"))}</h2>
<table>
<thead><tr><th>${esc(t("Дата"))}</th><th>${esc(t("Борт"))}</th><th class="n">${esc(t("В воздухе"))}</th><th class="n">${esc(t("Высота"))}</th><th class="n">${esc(t("Удаление"))}</th><th>${esc(t("Батарея"))}</th><th>${esc(t("События"))}</th><th>${esc(t("Режимы"))}</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
${fromFile ? `<p class="note">≈ ${esc(t("На борту не было GPS-времени: дата — когда файл сохранён на ПК"))}</p>` : ""}
${fromTlm ? `<p class="note">TLM — ${esc(t("полёт записан Studio по телеметрии, без чёрного ящика"))}</p>` : ""}
<div class="sign"><div>${esc(t("Пилот"))}</div><div>${esc(t("Подпись"))}</div><div>${esc(t("Дата"))}</div></div>
<script>addEventListener("load", function () { setTimeout(function () { print(); }, 300); });</script>
</body>
</html>
`;
}
