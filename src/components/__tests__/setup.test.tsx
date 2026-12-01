// @vitest-environment jsdom
// Мастер наладки на фейковой плате: живые кадры подаются в состояние, как их
// прислала бы прошивка (@live), вызовы Rust подменены. Проверяется то, что
// видит и нажимает пилот.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
// @ts-ignore — типов node в проекте нет, тест идёт в vitest
import { readFileSync } from "node:fs";
// @ts-ignore
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LiveFrame } from "../../api";
import manifestJson from "../../core/__fixtures__/manifest.json";
import type { Manifest } from "../../core/manifest";
import { effectiveParam, importFromFirmware, PlaneProject } from "../../core/project";

const sent: string[] = [];

vi.mock("../../api", async (orig) => {
  const real = await orig<typeof import("../../api")>();
  const lists = new Set(["hangarHistory", "devicesList", "portHolders", "firmwareVersions", "hangarList"]);
  const api = new Proxy(
    {},
    {
      get: (_, prop: string) =>
        (...args: unknown[]) => {
          if (prop === "linkCommand" || prop === "linkSend") sent.push(String(args[0]));
          if (prop === "bbDownload") return Promise.resolve("flight3.bbl");
          if (prop === "bbRead") {
            const b = readFileSync(resolve("src/core/__fixtures__/copter_flight_head.bbl"));
            return Promise.resolve(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
          }
          return Promise.resolve(lists.has(prop) ? [] : undefined);
        },
    },
  );
  return { ...real, api, inTauri: () => false };
});

const { useApp } = await import("../../store");
const { SetupStep } = await import("../board/setup/SetupStep");

const manifest = manifestJson as unknown as Manifest;

function frame(patch: Partial<LiveFrame> = {}): LiveFrame {
  return {
    t: 1,
    arm: false,
    mode: "MANUAL",
    rx: "ok",
    ch: [1500, 1500, 1000, 1500, 1000, 1000, 1000, 1500, 1500, 1500],
    out: [1500, 1500, 1500, 1500, 1000, 1500, 1500],
    rev: false,
    imu: "ok",
    att: [0, 0, 0],
    mount: false,
    park: false,
    baro: "ok",
    alt: 0,
    vz: 0,
    mag: "ok",
    hdg: 0,
    magcal: false,
    gps: "none",
    pitot: "none",
    block: null,
    cal: null,
    feat: [],
    hz: 500,
    ...patch,
  };
}

function live(patch: Partial<LiveFrame> = {}) {
  act(() => {
    useApp.setState({ live: frame(patch), liveAt: Date.now() });
  });
}

const plane = () => useApp.getState().current()!;

beforeEach(() => {
  sent.length = 0;
  const p: PlaneProject = importFromFirmware(manifest, "Тест", "stm32h743-devebox");
  useApp.setState({
    ready: true,
    manifest,
    planes: [p],
    currentId: p.id,
    step: "setup",
    mode: "simple",
    link: { port: "COM13", state: "open", attemptAt: 0 },
    ports: {},
    scan: { sensor: [{ a: 0x68, g: "MPU" }, { a: 0x46, g: "BMP581" }], screen: null },
    scanAt: 1,
    proc: null,
  });
  live();
});

afterEach(() => cleanup());

const open = (title: string) => fireEvent.click(screen.getByText(title));

describe("мастер наладки на фейковой плате", () => {
  it("почему ARM не включится — словами и что сделать", () => {
    render(<SetupStep />);
    live({ block: "газ не на минимуме" });
    expect(screen.getByText("ARM не включится:")).toBeTruthy();
    expect(screen.getByText(/Опустите газ до упора/)).toBeTruthy();
  });

  it("датчик на месте и датчик, что молчит, — с адресами", () => {
    render(<SetupStep />);
    live({ mag: "noresp" });
    open("Датчики на месте");
    expect(screen.getByText("работает, на 0x68")).toBeTruthy();
    expect(screen.getByText(/не отвечает на 0x2C/)).toBeTruthy();
  });

  it("огни: «Проверить свет» шлёт light test, кадр показывает узор, «Горит и мигает» — пройдено", () => {
    render(<SetupStep />);
    open("Огни");
    expect(screen.getByText(/строб: двойная вспышка/)).toBeTruthy();
    fireEvent.click(screen.getByText("Проверить свет"));
    expect(sent).toContain("light test");
    live({ light: 255, lightp: "TEST" });
    expect(screen.getByText("сейчас: проверка, 100 %")).toBeTruthy();
    expect((screen.getByText("Проверить свет").closest("button") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Горит и мигает"));
    expect(plane().setup?.lights?.note).toBe("свет и строб видны");
    live({ arm: true, light: 0, lightp: "OFF" });
    expect(screen.getByText("сначала DISARM")).toBeTruthy();
  });

  it("запал: без отметки «лампа» кнопка закрыта, pyro test, сброс блокировки, в ARM — нет", () => {
    render(<SetupStep />);
    open("Запал");
    expect(screen.getByText(/Импульс 1 с, если держать тумблер 1 с в ARM/)).toBeTruthy();
    expect(screen.getByText(/При потере связи не срабатывает/)).toBeTruthy();
    const btn = () => screen.getByText("Проверить запал").closest("button") as HTMLButtonElement;
    expect(btn().disabled).toBe(true);
    fireEvent.click(screen.getByText("Вместо запала подключена лампа"));
    expect(btn().disabled).toBe(false);
    fireEvent.click(btn());
    expect(sent).toContain("pyro test");
    live({ pyro: "test" });
    expect(screen.getByText("сейчас: проверка: ключ открыт")).toBeTruthy();
    expect(btn().disabled).toBe(true);
    fireEvent.click(screen.getByText("Лампа зажглась"));
    expect(plane().setup?.pyro?.note).toBe("лампа зажглась на время импульса");
    live({ pyro: "spent" });
    fireEvent.click(screen.getByText("Снять блокировку"));
    expect(sent).toContain("pyro reset");
    live({ arm: true, pyro: "hold", pyroh: 400 });
    expect(screen.getByText("сейчас: тумблер держат — ещё 0,4 с")).toBeTruthy();
    expect(btn().disabled).toBe(true);
  });

  it("батарея: подгонка под мультиметр и ваттметр пишет BATT_* в проект, «Пискнуть» шлёт beep test", () => {
    render(<SetupStep />);
    open("Батарея и пищалка");
    expect(screen.getByText(/не шлёт напряжение батареи/)).toBeTruthy();   // старая прошивка
    live({ vb: 0.1, vbu: 0.1, cv: 0.5, ia: 0, mah: 0, isens: false });
    expect(screen.getByText("нет батареи")).toBeTruthy();
    live({ vb: 12.3, vbu: 12.3, cv: 0.5, ia: 0, mah: 3, isens: false });
    expect(screen.getByText("12.30 В")).toBeTruthy();
    expect(screen.getByText("3S LiPo, 4.10 В на банку")).toBeTruthy();
    expect(screen.getByText(/датчик тока не настроен · выход 0.500 В/)).toBeTruthy();

    const [voltInput, ampInput] = screen.getAllByRole("spinbutton") as HTMLInputElement[];
    fireEvent.change(voltInput, { target: { value: "12.56" } });
    fireEvent.click(screen.getAllByText("Подогнать")[0]);
    expect(effectiveParam(manifest, plane(), "BATT_VOLT_TRIM")).toBe(1.0211);
    expect(screen.getByText("12.56 В")).toBeTruthy();                       // сразу с новой поправкой

    fireEvent.click(screen.getByText("Поставить ноль"));
    expect(effectiveParam(manifest, plane(), "BATT_AMPS_OFFSET_V")).toBe(0.5);
    live({ vb: 12.3, vbu: 12.3, cv: 0.75, ia: 0, mah: 3, isens: false });
    fireEvent.change(ampInput, { target: { value: "10" } });
    fireEvent.click(screen.getAllByText("Подогнать")[1]);
    expect(effectiveParam(manifest, plane(), "BATT_AMPS_PER_VOLT")).toBe(40);
    expect(screen.getByText("ток 10.0 А · израсходовано 3 мА·ч")).toBeTruthy();

    fireEvent.change(voltInput, { target: { value: "20" } });
    fireEvent.click(screen.getAllByText("Подогнать")[0]);
    expect(screen.getByText(/расхождение больше 20 %/)).toBeTruthy();
    expect(effectiveParam(manifest, plane(), "BATT_VOLT_TRIM")).toBe(1.0211);

    fireEvent.click(screen.getByText("Пискнуть"));
    expect(sent).toContain("beep test");
    live({ vb: 12.3, vbu: 12.3, cv: 0.5, beep: true });
    expect((screen.getByText("Пискнуть").closest("button") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Три писка, напряжение сходится"));
    expect(plane().setup?.battery?.note).toBe("12.56 В, пищалка слышна");
  });

  it("огней нет у платы без выхода LIGHT — карточки нет", () => {
    const p = importFromFirmware(manifest, "Тест", "matek-h743");
    useApp.setState({ planes: [p], currentId: p.id });
    render(<SetupStep />);
    expect(screen.queryByText("Огни")).toBeNull();
  });

  it("GPS: стадии фикса, точка на плане, «GPS готов» — только при 3D и точности", () => {
    useApp.setState({ planes: [{ ...plane(), sensors: { ...plane().sensors, gps: "SENSOR_GPS_UBLOX_M10" } }] });
    render(<SetupStep />);
    live({ gps: "ok", fix: 0, sats: 4 });
    open("GPS");
    expect(screen.getByText("ищет спутники (4)")).toBeTruthy();
    expect((screen.getByText("GPS готов").closest("button") as HTMLButtonElement).disabled).toBe(true);
    live({ gps: "ok", fix: 3, sats: 11, pos: [55.7558123, 37.6173456, 1.5], t: 2 });
    expect(screen.getAllByText("фикс 3D, спутников 11")).toHaveLength(2); // в заголовке карточки и внутри
    expect(screen.getByText("55.7558123, 37.6173456")).toBeTruthy();
    fireEvent.click(screen.getByText("GPS готов"));
    expect(plane().setup?.gps?.note).toBe("3D, спутников 11");
  });

  it("MAVLink: плата шлёт HEARTBEAT, станция ответила — можно отметить", () => {
    render(<SetupStep />);
    open("Телеметрия MAVLink");
    live({ t: 1000, mav: [3, 0, 0] });
    live({ t: 2100, mav: [4, 0, 0] });
    expect(screen.getByText(/Плата шлёт HEARTBEAT раз в секунду/)).toBeTruthy();
    expect((screen.getByText("Станция видит борт").closest("button") as HTMLButtonElement).disabled).toBe(true);
    live({ t: 3100, mav: [5, 12, 1] });
    expect(screen.getByText(/Станция на связи/)).toBeTruthy();
    fireEvent.click(screen.getByText("Станция видит борт"));
    expect(plane().setup?.mavlink).toBeTruthy();
  });

  it("чёрный ящик: bb rec 10 → пишет → дописал → читаем с платы и разбираем", async () => {
    render(<SetupStep />);
    live({ bb: "idle" });
    open("Чёрный ящик");
    fireEvent.click(screen.getByText("Записать 10 с и прочитать"));
    expect(sent).toContain("bb rec 10");
    live({ bb: "rec", bbn: 3, t: 2 });
    expect(screen.getByText(/Пишет полёт #3: осталось/)).toBeTruthy();
    live({ bb: "idle", t: 3 });
    await waitFor(() => expect(screen.getByText(/^Полёт #3: /)).toBeTruthy());
  });

  it("чёрный ящик без SD — сказано словами", () => {
    render(<SetupStep />);
    live({ bb: "off" });
    open("Чёрный ящик");
    fireEvent.click(screen.getByText("Записать 10 с и прочитать"));
    live({ bb: "off", t: 2 });
    expect(screen.getByText(/нет SD-карты или файла журнала/)).toBeTruthy();
  });

  it("режимы: тумблер включил STABILIZE, наклон при стиках в центре — рули ответили", () => {
    render(<SetupStep />);
    open("Режимы на столе");
    live({ mode: "MANUAL", t: 2 });
    live({ mode: "STABILIZE", t: 3 });
    expect(screen.getByText("наклоните — стики в центре")).toBeTruthy();
    live({ mode: "STABILIZE", t: 4, att: [15, 0, 0], out: [1400, 1600, 1500, 1500, 1000, 1500, 1500] });
    expect(screen.getByText("рули отвечают наклону")).toBeTruthy();
  });

  it("потеря связи: пульт выключили — плата увидела — включили — пройдено", () => {
    render(<SetupStep />);
    open("Потеря связи");
    fireEvent.click(screen.getByText("Выключаю пульт"));
    live({ rx: "fs", ch: [1500, 1500, 900, 1500, 1000, 1000, 1000, 1500, 1500, 1500] });
    expect(screen.getByText(/приёмник прислал газ 900 мкс/)).toBeTruthy();
    live({ rx: "ok" });
    expect(screen.getByText(/Failsafe работает/)).toBeTruthy();
    expect(plane().setup?.failsafe?.note).toContain("900");
  });

  it("пульт: канал крена наоборот — одна кнопка переворачивает его в прошивке", () => {
    render(<SetupStep />);
    open("Пульт");
    fireEvent.click(screen.getByText("Начать проверку"));
    expect(screen.getByText("Правый стик ВПРАВО до упора")).toBeTruthy();
    live({ ch: [1000, 1500, 1000, 1500, 1000, 1000, 1000, 1500, 1500, 1500] });
    expect(screen.getByText(/CH1 работает наоборот/)).toBeTruthy();
    fireEvent.click(screen.getByText("Перевернуть канал в прошивке"));
    expect((effectiveParam(manifest, plane(), "CHANNEL_REVERSED") as boolean[])[0]).toBe(true);
    expect(screen.getByText("Правый стик ОТ СЕБЯ (вверх) до упора")).toBeTruthy();
  });

  it("рули: «нет, наоборот» переворачивает ровно этот руль", () => {
    render(<SetupStep />);
    const before = effectiveParam(manifest, plane(), "AILERON_RIGHT_REVERSED");
    open("Рули");
    fireEvent.click(screen.getByText("Начать"));
    live({ ch: [2000, 1500, 1000, 1500, 1000, 1000, 1000, 1500, 1500, 1500] });
    fireEvent.click(screen.getByText("Да, так")); // левый элерон вниз — так
    fireEvent.click(screen.getByText("Нет, наоборот")); // правый — наоборот
    expect(effectiveParam(manifest, plane(), "AILERON_RIGHT_REVERSED")).toBe(!before);
    expect(effectiveParam(manifest, plane(), "AILERON_LEFT_REVERSED")).toBe(false);
  });

  it("калибровка на земле из приложения — команда «act c» и шаги по кадрам платы", () => {
    render(<SetupStep />);
    open("Калибровка на земле");
    fireEvent.click(screen.getAllByText("Начать")[0]);
    expect(sent).toContain("act c");
    live({ cal: "PARK" });
    expect(screen.getByText("Шаг 2 из 2")).toBeTruthy();
  });
});
