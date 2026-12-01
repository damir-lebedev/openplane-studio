import { describe, expect, it } from "vitest";

import { LogEntry } from "./logbook";
import { eventsText, fmtDist, logbookHtml } from "./logbookPrint";

let n = 0;
const entry = (patch: Partial<LogEntry> = {}): LogEntry => ({
  key: `k${++n}`,
  path: "",
  file: "",
  date: Date.UTC(2026, 11, 1, 14, 30),
  dateSource: "gps",
  craft: "Семёрка",
  vehicle: "copter",
  board: "",
  number: n,
  armedS: 300,
  durationS: 320,
  maxAltM: 40,
  maxDistM: 500,
  mah: 1200,
  minVolts: 21,
  cells: 6,
  maxAmps: 60,
  startVolts: 25.1,
  irMohm: null,
  modes: ["ANGLE"],
  failsafe: 0,
  rescue: 0,
  crash: 0,
  overload: 0,
  ...patch,
});

describe("журнал для печати и PDF (P13b)", () => {
  it("расстояние и события словами", () => {
    expect(fmtDist(null)).toBe("—");
    expect(fmtDist(850)).toBe("850 м");
    expect(fmtDist(1250)).toBe("1.25 км");
    expect(eventsText(entry())).toBe("—");
    expect(eventsText(entry({ failsafe: 2, crash: 1 }))).toBe("FAILSAFE ×2, авария");
  });

  it("страница: итоги, налёт по бортам, строки полётов, подпись и печать сама", () => {
    const html = logbookHtml(
      [entry({ armedS: 3900, maxDistM: 1250 }), entry({ craft: "Astro <Cargo>", vehicle: "plane", dateSource: "file", rescue: 1, modes: [] })],
      "Все борта",
      Date.UTC(2026, 11, 2),
    );
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain("Журнал полётов — Все борта");
    expect(html).toContain("1 ч 10 мин"); // 3900 + 300 с налёта
    expect(html).toContain("1.25 км");
    // имя борта экранируется — разметку не ломает
    expect(html).toContain("Astro &lt;Cargo&gt;");
    expect(html).not.toContain("Astro <Cargo>");
    // дата файла помечена и объяснена
    expect(html).toContain('<span class="muted">≈</span>');
    expect(html).toContain("На борту не было GPS-времени");
    expect(html).toContain('class="warn">RESCUE<');
    expect(html.match(/<tr><td>/g)).toHaveLength(4); // 2 борта + 2 полёта
    expect(html).toContain("Подпись");
    expect(html).toContain("print()");
    expect(html).toContain("size: A4 landscape");
  });

  it("все даты с GPS — без сноски про дату файла", () => {
    const html = logbookHtml([entry()], "Семёрка");
    expect(html).not.toContain("На борту не было GPS-времени");
  });
});
