// @vitest-environment jsdom
// P13: журнал пилота в «Ящике» — полёты из папок Ангара строкой, налёт по
// бортам, повтор одного полёта в двух папках — одна строка, CSV, открытие.
// Rust — фейк, журнал — настоящий (core/__fixtures__).

// типов Node в проекте нет — как в blackbox.test.ts; в jsdom import.meta.url не file:, путь — от корня проекта
// @ts-ignore
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const bytes = new Uint8Array(readFileSync("src/core/__fixtures__/copter_flight_head.bbl"));
const calls: { name: string; args: unknown[] }[] = [];

const projectFile = { path: "C:/Hangar/quad-7/blackbox/flight_001_1764600000.bbl", name: "flight_001_1764600000.bbl", bytes: bytes.length, modified: 2_000_000 };
const commonFile = { path: "C:/OpenPlane/Blackbox/flight_001_1764500000.bbl", name: "flight_001_1764500000.bbl", bytes: bytes.length, modified: 1_000_000 };

vi.mock("../../api", async (orig) => {
  const real = await orig<typeof import("../../api")>();
  const api = new Proxy(
    {},
    {
      get: (_, prop: string) =>
        (...args: unknown[]) => {
          calls.push({ name: prop, args });
          if (prop === "bbFiles") return Promise.resolve(args[0] === "quad-7" ? [projectFile, commonFile] : [commonFile]);
          if (prop === "bbRead") return Promise.resolve(bytes.slice().buffer);
          if (prop === "textExport") return Promise.resolve("C:/Downloads/logbook.csv");
          if (prop === "printExport") return Promise.resolve("C:/Downloads/logbook.html");
          if (prop === "settingsSave") return Promise.resolve();
          return Promise.resolve(undefined);
        },
    },
  );
  return { ...real, api, inTauri: () => true };
});

const { useApp } = await import("../../store");
const { Logbook } = await import("../blackbox/Logbook");
const { blankCopter } = await import("../../core/copter");
const { TlmRecorder } = await import("../../core/tlmFlights");

afterEach(() => {
  cleanup();
  calls.length = 0;
  localStorage.clear();
});

describe("журнал пилота (P13)", () => {
  it("полёт из двух папок — одна строка, борт по папке проекта, CSV и открытие", async () => {
    const quad = { ...blankCopter(null, "Семёрка"), id: "quad-7" };
    useApp.setState({ copters: [quad], planes: [] });
    const open = vi.fn();
    render(<Logbook onOpen={open} />);

    await waitFor(() => expect(screen.getAllByText("Семёрка").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByText(/осталось/)).toBeNull());
    expect(screen.getByText("Налёт пилота")).toBeTruthy();
    expect(document.querySelectorAll(".lb-row:not(.lb-head)")).toHaveLength(1);
    // оба файла разобраны и легли в кэш — второй раз без разбора
    expect(calls.filter((c) => c.name === "bbRead")).toHaveLength(2);
    expect(Object.keys(JSON.parse(localStorage.getItem("openplane.logbook.v3") ?? "{}"))).toHaveLength(2);

    fireEvent.click(screen.getByText("CSV"));
    await waitFor(() => expect(calls.some((c) => c.name === "textExport")).toBe(true));
    const [name, csv] = calls.find((c) => c.name === "textExport")!.args as [string, string];
    expect(name).toMatch(/^openplane-logbook-\d{4}-\d\d-\d\d\.csv$/);
    expect(csv.split("\n")[1]).toContain("Семёрка");

    // P13b: страница для печати / PDF — в браузер
    fireEvent.click(screen.getByText("PDF"));
    await waitFor(() => expect(calls.some((c) => c.name === "printExport")).toBe(true));
    const [page, html] = calls.find((c) => c.name === "printExport")!.args as [string, string];
    expect(page).toMatch(/^openplane-logbook-\d{4}-\d\d-\d\d\.html$/);
    expect(html).toContain("Семёрка");
    expect(html).toContain("Все борта");

    fireEvent.click(document.querySelector(".lb-row:not(.lb-head)")!);
    expect(open).toHaveBeenCalledWith(projectFile.path, projectFile.name);

    cleanup();
    calls.length = 0;
    render(<Logbook onOpen={open} />);
    await waitFor(() => expect(screen.getAllByText("Семёрка").length).toBeGreaterThan(0));
    expect(calls.filter((c) => c.name === "bbRead")).toHaveLength(0);
  });

  it("P14: батарея — добавить, привязать полёт в строке, карточка с полётом и наклейки", async () => {
    const quad = { ...blankCopter(null, "Семёрка"), id: "quad-7" };
    useApp.setState({ copters: [quad], planes: [], settings: {} });
    render(<Logbook onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText(/осталось/)).toBeNull());
    await waitFor(() => expect(document.querySelectorAll(".lb-row:not(.lb-head)")).toHaveLength(1));

    fireEvent.click(screen.getByText("Батареи"));
    expect(screen.getByText(/Добавьте свои батареи/)).toBeTruthy();
    fireEvent.click(screen.getByText("Батарея"));
    fireEvent.change(screen.getByPlaceholderText("Tattu R-Line"), { target: { value: "CNHL" } });
    fireEvent.click(screen.getByText("Добавить"));
    await waitFor(() => expect(useApp.getState().settings.batteries?.packs).toHaveLength(1));
    const pack = useApp.getState().settings.batteries!.packs[0];
    expect(pack.label).toBe(1);
    expect(screen.getByText("новая")).toBeTruthy();

    fireEvent.click(screen.getByText("Наклейки"));
    await waitFor(() => expect(calls.some((c) => c.name === "printExport")).toBe(true));
    const [, html] = calls.find((c) => c.name === "printExport")!.args as [string, string];
    expect(html).toContain("CNHL");

    // привязка в строке журнала; выбор не открывает полёт
    fireEvent.click(screen.getByText("Полёты"));
    const pick = document.querySelector(".lb-pack") as HTMLSelectElement;
    fireEvent.change(pick, { target: { value: pack.id } });
    const key = Object.keys(useApp.getState().settings.batteries!.assign)[0];
    expect(useApp.getState().settings.batteries!.assign[key]).toBe(pack.id);

    fireEvent.click(screen.getByText("Батареи"));
    expect(screen.getByText("в порядке")).toBeTruthy();
    expect(calls.some((c) => c.name === "settingsSave")).toBe(true);
  });

  it("P15: ТО борта — четыре узла с налётом, свой интервал, «Сделано» и отмена", async () => {
    const quad = { ...blankCopter(null, "Семёрка"), id: "quad-7" };
    useApp.setState({ copters: [quad], planes: [], settings: {} });
    render(<Logbook onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText(/осталось/)).toBeNull());
    await waitFor(() => expect(document.querySelectorAll(".lb-row:not(.lb-head)")).toHaveLength(1));

    fireEvent.click(screen.getByText("ТО"));
    expect(document.querySelectorAll(".mt-part")).toHaveLength(4);
    for (const n of ["Винты", "Моторы", "Регуляторы", "Рама и крепёж"]) expect(screen.getByText(n)).toBeTruthy();
    expect(screen.getAllByText(/ТО не отмечали/)).toHaveLength(4);

    // винтам интервал 0.5 ч вместо 3 — запись в настройки
    const hours = document.querySelectorAll(".mt-part-info input")[0] as HTMLInputElement;
    expect(hours.value).toBe("3");
    fireEvent.change(hours, { target: { value: "0.5" } });
    await waitFor(() => expect(useApp.getState().settings.maintenance?.hours).toBeTruthy());
    expect(Object.values(useApp.getState().settings.maintenance!.hours)[0]).toEqual({ props: 0.5 });

    fireEvent.click(screen.getAllByText("Сделано")[0]);
    await waitFor(() => expect(useApp.getState().settings.maintenance?.done).toHaveLength(1));
    expect(useApp.getState().settings.maintenance!.done[0].part).toBe("props");
    expect(screen.getAllByText(/ТО не отмечали/)).toHaveLength(3);
    fireEvent.click(screen.getByTitle("Убрать эту отметку"));
    await waitFor(() => expect(useApp.getState().settings.maintenance?.done).toHaveLength(0));

    fireEvent.click(screen.getByText("Всё обслужено"));
    await waitFor(() => expect(useApp.getState().settings.maintenance?.done).toHaveLength(4));
    expect(screen.queryAllByText(/ТО не отмечали/)).toHaveLength(0);
  });
  it("P13c: полёт из телеметрии — строкой TLM рядом с ящиком, «связь пропала», убрать из журнала", async () => {
    const quad = { ...blankCopter(null, "Семёрка"), id: "quad-7" };
    const rec = new TlmRecorder(() => ({ vehicle: "copter", craftId: "quad-7", craft: "старое имя" }));
    const t0 = 5e12; // позже любого ящика — не тот же полёт
    for (let i = 0; i <= 900; i++) rec.feed({ arm: true, fs: false, mode: "ANGLE", alt: i / 10, dist: i, volts: 24, amps: 20, mah: i, rescue: false, rthS: null, rthNow: false }, t0 + i * 100);
    const f = rec.cut()!;
    useApp.setState({ copters: [quad], planes: [], settings: { tlmFlights: [f] } });
    const open = vi.fn();
    render(<Logbook onOpen={open} />);
    await waitFor(() => expect(document.querySelectorAll(".lb-row:not(.lb-head)")).toHaveLength(2));
    expect(screen.getByText("TLM")).toBeTruthy();
    expect(screen.getByText("связь пропала")).toBeTruthy();
    fireEvent.click(screen.getByText("TLM"));
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector(".lb-drop")!);
    await waitFor(() => expect(useApp.getState().settings.tlmFlights).toHaveLength(0));
    await waitFor(() => expect(document.querySelectorAll(".lb-row:not(.lb-head)")).toHaveLength(1));
  });
});
