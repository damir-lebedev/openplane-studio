// @vitest-environment jsdom
// P76b: «Полёты» — миссия самолёта. Фейковая плата отвечает на "mis …" как
// MissionUpload прошивки (строки @mis/@wp приходят в консоль), миссия
// хранится через missionLoad/missionSave (mission.json в ангаре).

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { LiveFrame } from "../../api";
import manifestJson from "../../core/__fixtures__/manifest.json";
import type { Manifest } from "../../core/manifest";
import type { MissionDoc } from "../../core/mission";
import { importFromFirmware, PlaneProject } from "../../core/project";

const sent: string[] = [];
const saved: MissionDoc[] = [];
const board: { doc: MissionDoc | null; reply: (cmd: string) => string[] } = { doc: null, reply: () => [] };

vi.mock("../../api", async (orig) => {
  const real = await orig<typeof import("../../api")>();
  const api = new Proxy(
    {},
    {
      get: (_, prop: string) =>
        (...args: unknown[]) => {
          if (prop === "missionLoad") return Promise.resolve(board.doc);
          if (prop === "missionSave") {
            saved.push(args[1] as MissionDoc);
            return Promise.resolve();
          }
          if (prop === "linkCommand") {
            sent.push(String(args[0]));
            const lines = board.reply(String(args[0]));
            if (lines.length) setTimeout(() => (globalThis as { pushLines?: (l: string[]) => void }).pushLines?.(lines), 0);
          }
          if (prop === "mapTile") return Promise.reject(new Error("нет сети"));
          return Promise.resolve(undefined);
        },
    },
  );
  return { ...real, api };
});

const { useApp } = await import("../../store");
const { MissionView } = await import("../mission/MissionView");
const { missionCrc } = await import("../../core/mission");

const manifest = manifestJson as unknown as Manifest;
const DOC: MissionDoc = {
  version: 1,
  home: [55.749, 37.61],
  points: [
    { lat: 55.75, lon: 37.61, alt: 120, action: "LOITER", turns: 2, speed: 0, radius: 60 },
    { lat: 55.751, lon: 37.612, alt: -5, action: "LAND", turns: 0, speed: 15, radius: 0 },
  ],
};
const CRC = "5ed1a30e"; // эталон test_mission прошивки

function frame(patch: Partial<LiveFrame> = {}): LiveFrame {
  return {
    t: 1, arm: false, mode: "MANUAL", rx: "ok", ch: [], out: [1500, 1500, 1500, 1500, 1000, 1500, 1500], rev: false,
    imu: "ok", baro: "ok", mag: "ok", gps: "none", pitot: "none", block: null, cal: null, feat: [], hz: 500, ...patch,
  };
}

/** Прошивка: MissionUpload — clear/wp/save/get. */
function firmware(stored: MissionDoc["points"]) {
  let draft = 0;
  let mission = stored;
  return (cmd: string): string[] => {
    const mis = (ok: boolean, err?: string) =>
      `@mis {"ok":${ok},"count":${mission.length},"crc":"${missionCrc(mission)}","draft":${draft}${err ? `,"error":"${err}"` : ""}}`;
    if (cmd === "mis clear") return (draft = 0), [mis(true)];
    if (cmd.startsWith("mis wp ")) return draft++, [];
    if (cmd.startsWith("mis save ")) {
      const [, , n, crc] = cmd.split(" ");
      if (Number(n) !== draft) return [mis(false, "не все точки дошли")];
      mission = DOC.points;
      return [crc === missionCrc(mission) ? mis(true) : mis(false, "CRC не сошлась")];
    }
    if (cmd === "mis get")
      return [
        ...mission.map((p, i) => `@wp ${i} ${Math.round(p.lat * 1e7)} ${Math.round(p.lon * 1e7)} ${p.alt} ${["WP", "LOITER", "LAND"].indexOf(p.action)} ${p.turns} ${p.speed} ${p.radius}`),
        mis(true),
      ];
    return [];
  };
}

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 700 });
  (globalThis as { pushLines?: (l: string[]) => void }).pushLines = (l) =>
    useApp.setState((s) => ({ consoleLines: [...s.consoleLines, ...l], consoleSeq: s.consoleSeq + l.length }));
});

beforeEach(() => {
  sent.length = 0;
  saved.length = 0;
  const p: PlaneProject = importFromFirmware(manifest, "Astro", "stm32h743-devebox");
  useApp.setState({ ready: true, manifest, planes: [p], currentId: p.id, consoleLines: [], consoleSeq: 0, toasts: [] });
});
afterEach(() => cleanup());

const toastTexts = () => useApp.getState().toasts.map((x) => x.text);

describe("Полёты: миссия самолёта", () => {
  it("без связи: точки из ангара, расчёт, CRC; загрузить нельзя", async () => {
    board.doc = DOC;
    board.reply = firmware([]);
    act(() => useApp.setState({ live: null }));
    render(<MissionView />);
    await screen.findByText("Миссия «Astro»");
    expect(await screen.findByText(`CRC ${CRC}`)).toBeTruthy();
    expect(screen.getByText("не загружена")).toBeTruthy();
    expect((screen.getByText("Загрузить в плату").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
  });

  it("загрузка: clear, точки, save N crc — плата подтвердила", async () => {
    board.doc = DOC;
    board.reply = firmware([]);
    act(() => useApp.setState({ live: frame(), liveAt: Date.now() }));
    render(<MissionView />);
    await screen.findByText(`CRC ${CRC}`);
    fireEvent.click(screen.getByText("Загрузить в плату"));
    await waitFor(() => expect(toastTexts()).toContain("Миссия в плате: 2 точек"), { timeout: 3000 });
    expect(sent).toEqual(["mis clear", "mis wp 557500000 376100000 120 1 2 0 60", "mis wp 557510000 376120000 -5 2 0 15 0", `mis save 2 ${CRC}`]);
    await waitFor(() => expect(saved.at(-1)?.uploadedCrc).toBe(CRC));
    expect(screen.getByText("в плате")).toBeTruthy();
  });

  it("в ARM не загружаем", async () => {
    board.doc = DOC;
    act(() => useApp.setState({ live: frame({ arm: true }), liveAt: Date.now() }));
    render(<MissionView />);
    await screen.findByText(`CRC ${CRC}`);
    expect((screen.getByText("Загрузить в плату").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("чтение с платы заменяет точки", async () => {
    board.doc = null;
    board.reply = firmware(DOC.points);
    act(() => useApp.setState({ live: frame(), liveAt: Date.now() }));
    render(<MissionView />);
    await screen.findByText("Миссия «Astro»");
    expect(screen.getByText(/Щёлкните по карте/)).toBeTruthy();
    fireEvent.click(screen.getByText("Прочитать с платы"));
    await waitFor(() => expect(toastTexts()).toContain("Прочитано с платы: 2 точек"), { timeout: 3000 });
    expect(sent).toEqual(["mis get"]);
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
    expect(screen.getByText(`CRC ${CRC}`)).toBeTruthy();
  });

  it("правка точки: высота ниже 20 м — предупреждение, сохранение в ангар", async () => {
    board.doc = { ...DOC, points: [{ ...DOC.points[0], action: "WP" }] };
    render(<MissionView />);
    const alt = await screen.findByLabelText("Высота над домом, м");
    fireEvent.change(alt, { target: { value: "10" } });
    expect(await screen.findByText("точка ниже 20 м над домом")).toBeTruthy();
    await waitFor(() => expect(saved.at(-1)?.points[0].alt).toBe(10), { timeout: 2000 });
  });
});
