// @vitest-environment jsdom
// Вкладки коптера на фейковой плате: дамп настроек и живые кадры подаются в
// состояние, как их прислала бы прошивка; вызовы Rust подменены — видно,
// какие команды ушли на плату.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CopterLive } from "../../api";
import { blankCopter } from "../../core/copter";
import { applyMessage } from "../../core/copterParams";
import { packLed, parseLed } from "../../core/ledStrip";
import { makeProfile } from "../../core/pilot";
import { dumpedBoard, param } from "../../core/__fixtures__/copterBoard";

const sent: string[] = [];
/** ответы api по имени метода: тест кладёт и сам удаляет */
const replies: Record<string, unknown> = {};

vi.mock("../../api", async (orig) => {
  const real = await orig<typeof import("../../api")>();
  const lists = new Set(["hangarHistory", "devicesList", "portHolders", "firmwareVersions", "hangarList"]);
  const api = new Proxy(
    {},
    {
      get: (_, prop: string) =>
        (...args: unknown[]) => {
          if (prop === "linkCommand" || prop === "linkSend") sent.push(String(args[0]));
          if (prop in replies) return Promise.resolve(replies[prop]);
          return Promise.resolve(lists.has(prop) ? [] : undefined);
        },
    },
  );
  return { ...real, api, inTauri: () => false };
});

const { useApp } = await import("../../store");
const { CopterView } = await import("../CopterView");

function live(patch: Partial<CopterLive> = {}): CopterLive {
  return {
    t: 1,
    arm: false,
    state: "DISARMED",
    mode: "ANGLE",
    rx: "ok",
    ch: [1500, 1500, 1000, 1500, 1900, 1000, 1000, 1000, 1500, 1500, 1500, 1500],
    att: [2, -1, 90],
    alt: 0,
    vz: 0,
    thr: 0,
    v: 24.8,
    cell: 4.13,
    bat: "OK",
    hdg: 90,
    motors: [0, 0, 0, 0],
    block: ["THROTTLE", "NO_ACC_CAL"],
    modes: [0],
    cpu: 30,
    hz: 2000,
    unsaved: false,
    ...patch,
  };
}

function connect() {
  const copter = blankCopter(null, "Квадрик 7\"");
  const board = dumpedBoard([
    param("p_roll"),
    param("i_roll", { default: 80, value: 80 }),
    param("roll_rc_rate", { group: "rates", scope: "rate", default: 20, value: 20 }),
    param("roll_srate", { group: "rates", scope: "rate", default: 67, value: 67 }),
    param("roll_expo", { group: "rates", scope: "rate", default: 50, value: 50 }),
    param("motor_poles", { group: "motors", scope: "master", default: 14, value: 14, from: "table", text: "полюсов у мотора" }),
    param("serialrx_provider", { type: "enum", group: "receiver", scope: "master", options: ["IBUS", "SBUS", "CRSF"], value: "CRSF", default: "CRSF" }),
  ]);
  useApp.setState({
    copters: [copter],
    copterId: copter.id,
    link: { port: "COM7", state: "open", attemptAt: 0 },
    ports: { COM7: { identity: { fw: "openplane", proto: 3, board: "getfun-f405v3-quad", commit: "abc", config: "", plane: "", armed: false, vehicle: "copter" }, at: 0 } },
    copterBoard: board,
    clive: live(),
    cliveAt: Date.now(),
    settings: { copterMode: "pro" },
  });
}

/** Ползунки прошивки (simplified_*) и то, что двигают ползунки «Настройки полёта». */
function sliderParams() {
  const pct = (name: string, group = "pid", scope: "pid" | "master" = "pid") => param(name, { group, scope, min: 0, max: 200, default: 100, value: 100, from: "table" });
  const onOff = (name: string, scope: "pid" | "master") => param(name, { type: "enum", group: "filters", scope, options: ["OFF", "ON"], default: "ON", value: "ON", from: "table" });
  const rate = (name: string, v: number) => param(name, { group: "rates", scope: "rate", default: v, value: v });
  return [
    param("simplified_pids_mode", { type: "enum", options: ["OFF", "RP", "RPY"], default: "RPY", value: "RPY", from: "table" }),
    ...["master_multiplier", "pi_gain", "i_gain", "d_gain", "dmax_gain", "feedforward_gain", "pitch_pi_gain", "pitch_d_gain"].map((n) => pct(`simplified_${n}`)),
    onOff("simplified_gyro_filter", "master"),
    pct("simplified_gyro_filter_multiplier", "filters", "master"),
    onOff("simplified_dterm_filter", "pid"),
    pct("simplified_dterm_filter_multiplier", "filters"),
    ...["roll", "pitch", "yaw"].flatMap((a) => [rate(`${a}_rc_rate`, 18), rate(`${a}_srate`, a === "yaw" ? 60 : 72), rate(`${a}_expo`, 50)]),
    param("angle_limit", { default: 55, value: 55, min: 10, max: 90 }),
  ];
}

function withSliders(margin = { gm: 11.6, pm: 49, hz: 21.3, min: 6 }) {
  act(() =>
    useApp.setState((st) => {
      const b = dumpedBoard([...st.copterBoard.order.map((n) => st.copterBoard.params[n]).filter((p) => !p.name.includes("rate") && !p.name.includes("expo")), ...sliderParams()]);
      return { copterBoard: { ...b, header: { ...b.header!, margin } } };
    }),
  );
}

const tab = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("профиль пилота: новичок, наборы, «Показать всё»", () => {
  beforeEach(() => {
    sent.length = 0;
    connect();
    useApp.setState({ settings: {} });   // анкеты не было — «Основа» с мастером
  });
  afterEach(cleanup);

  it("новичок не видит профи-вкладок; «Показать всё» открывает все", () => {
    render(<CopterView />);
    expect(screen.getByRole("button", { name: "По шагам" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Настройка полёта" })).toBeTruthy();
    for (const pro of ["PID", "Расходы", "Фильтры", "CLI", "Приёмник"]) expect(screen.queryByRole("button", { name: pro })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Показать всё" }));
    expect(useApp.getState().settings.pilot?.showAll).toBe(true);
    expect(screen.getByRole("button", { name: "PID" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Настройка полёта" })).toBeTruthy();
  });

  it("прежний «Профи» без анкеты — видно всё", () => {
    useApp.setState({ settings: { copterMode: "pro" } });
    render(<CopterView />);
    for (const tab of ["PID", "CLI", "Прочее", "По шагам"]) expect(screen.getByRole("button", { name: tab })).toBeTruthy();
  });

  it("летающий фристайлер: «Основа» и фристайл, без мастера, CLI и GPS", () => {
    const pilot = makeProfile({ experience: "flying", craft: "quad", classes: ["quad5"], goals: ["freestyle"], hasDrone: true });
    useApp.setState({ settings: { pilot } });
    render(<CopterView />);
    for (const tab of ["Приёмник", "Моторы", "PID", "Фильтры", "OSD"]) expect(screen.getByRole("button", { name: tab })).toBeTruthy();
    for (const tab of ["По шагам", "CLI", "GPS"]) expect(screen.queryByRole("button", { name: tab })).toBeNull();
  });

  it("подсказка над первой вкладкой (P06): FAILSAFE в журнале → «Безопасность»; «Понятно» убирает", async () => {
    const pilot = makeProfile({ experience: "flying", craft: "quad", classes: ["quad5"], goals: ["freestyle"], hasDrone: true });
    const note = { key: "f1", armedS: 200, modes: ["ANGLE"], failsafe: true, rescue: false, trainer: false, gps: false, minCellV: 3.6, saturated: 0 };
    useApp.setState({ settings: { pilot, learn: { notes: [note], dismissed: [] } } });
    render(<CopterView />);
    expect(screen.getByText("В последнем полёте был FAILSAFE")).toBeTruthy();
    const card = document.querySelector(".tip-card")!;
    fireEvent.click(card.querySelector(".btn.primary")!);
    expect(screen.getByRole("button", { name: "Безопасность" }).className).toContain(" on");
    expect(document.querySelector(".tip-card")).toBeNull();   // только над первой вкладкой
    fireEvent.click(screen.getByRole("button", { name: "Коптер" }));
    await act(async () => fireEvent.click(screen.getByText("Понятно")));
    expect(useApp.getState().settings.learn!.dismissed).toEqual(["failsafe:f1"]);
    expect(screen.queryByText("В последнем полёте был FAILSAFE")).toBeNull();
  });

  it("«Настройка полёта»: ползунок словами — команды настроек, ни одного имени настройки", () => {
    withSliders();
    const { container } = render(<CopterView />);
    tab("Настройка полёта");
    expect(container.textContent).not.toMatch(/simplified_|_srate|angle_limit|p_roll/);
    expect(screen.getByText("11.6 дБ")).toBeTruthy();
    expect(screen.getByText(/с запасом/)).toBeTruthy();
    const response = screen.getByRole("slider", { name: "Отзывчивость" });
    fireEvent.change(response, { target: { value: "120" } });
    expect(sent).toEqual([]);   // пока тянут — ничего не уходит
    fireEvent.pointerUp(response);
    expect(sent).toEqual(["set simplified_master_multiplier 120"]);
    const speed = screen.getByRole("slider", { name: "Скорость вращения" });
    fireEvent.change(speed, { target: { value: "900" } });
    fireEvent.pointerUp(speed);
    expect(sent.slice(1)).toEqual(["set roll_srate 90", "set pitch_srate 90", "set yaw_srate 75"]);   // рысканье — в той же доле
  });

  it("запас мал — красная полоса и совет сдвинуть назад", () => {
    withSliders({ gm: 4.2, pm: 31, hz: 30, min: 6 });
    const { container } = render(<CopterView />);
    tab("Настройка полёта");
    expect(container.querySelector(".margin-bar.bad")).toBeTruthy();
    expect(screen.getByText(/сдвиньте ползунки назад/)).toBeTruthy();
  });

  it("мастер доходит до «можно лететь» на фейковой плате", () => {
    useApp.setState({ clive: live({ block: [] }) });
    render(<CopterView />);
    // первый шаг — плата (карточки из манифеста; в тесте его нет)
    expect(screen.getByRole("heading", { name: "Плата" })).toBeTruthy();
    const next = () => fireEvent.click(screen.getByRole("button", { name: "Дальше" }));
    const confirm = (text: RegExp) => fireEvent.click(screen.getByLabelText(text));
    next();
    expect(screen.getByRole("heading", { name: "Рама и винты" })).toBeTruthy();
    next();
    confirm(/Стики двигают нужные полосы/);
    next();
    confirm(/Каждый мотор на своём месте/);
    next();
    confirm(/выключил пульт — моторы встали/);
    next();
    confirm(/как у моей батареи/);
    next();
    confirm(/Картинка в очках есть/);
    next();
    expect(screen.getByText("Всё готово — можно лететь!")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Дальше" })).toBeNull();
    expect(useApp.getState().copters[0].wizardDone).toHaveLength(5);
  });

  it("мастер: пока не всё — «осталось» и переход к шагу", () => {
    render(<CopterView />);   // плата не откалибрована, шаги не отмечены
    fireEvent.click(screen.getByRole("button", { name: /Можно лететь/ }));
    expect(screen.getByRole("heading", { name: /Осталось \d+/ })).toBeTruthy();
    expect(screen.getByText("Установка платы откалибрована")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "К шагу" })[0]);
    expect(screen.getByRole("heading", { name: "Рама и винты" })).toBeTruthy();
  });
});

/** Учебные ограничения прошивки (training_*), как на плате из коробки. */
function withTraining(on = "OFF") {
  const safety = (name: string, v: number) => param(name, { group: "safety", scope: "master", default: v, value: v, min: 0, max: 5000, from: "table" });
  act(() =>
    useApp.setState((st) => ({
      copterBoard: dumpedBoard([
        ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
        param("training_limits", { type: "enum", group: "safety", scope: "master", options: ["OFF", "ON"], default: "OFF", value: on, from: "table" }),
        safety("training_max_alt", 50),
        safety("training_max_dist", 150),
        safety("training_max_angle", 30),
        safety("training_max_speed", 40),
      ]),
    })),
  );
}

describe("учебные ограничения (P09)", () => {
  beforeEach(() => {
    sent.length = 0;
    connect();
  });
  afterEach(cleanup);

  it("новичку — в «Настройке полёта» с советом включить; кнопка шлёт training_limits ON", () => {
    useApp.setState({ settings: { pilot: makeProfile({ experience: "new", craft: "quad", classes: ["quad5"], goals: ["freestyle"], hasDrone: true }) } });
    withTraining();
    render(<CopterView />);
    tab("Настройка полёта");
    expect(screen.getByText(/рекомендуем включить/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Включить" }));
    expect(sent).toEqual(["set training_limits ON"]);
  });

  it("включены: набор «Первые полёты» — четыре предела; пилоту без совета, галочка выключает", () => {
    withTraining("ON");
    render(<CopterView />);
    tab("Безопасность");
    expect(screen.getByTestId("training-card")).toBeTruthy();
    expect(screen.queryByText(/рекомендуем включить/)).toBeNull();
    expect(screen.getByRole("button", { name: "Площадка" }).className).toContain("on");
    fireEvent.click(screen.getByRole("button", { name: "Первые полёты" }));
    expect(sent).toEqual(["set training_max_alt 30", "set training_max_dist 80", "set training_max_angle 25", "set training_max_speed 30"]);
    sent.length = 0;
    fireEvent.click(screen.getByRole("checkbox", { name: /включены/ }));
    expect(sent).toEqual(["set training_limits OFF"]);
  });

  it("в полёте за краем — надпись прошивки на картинке", () => {
    withTraining("ON");
    act(() => useApp.setState({ clive: live({ arm: true, alt: 12, train: "FENCE RETURN", gps: { fix: true, sats: 12, lat: 0, lon: 0, spd: 6, home: 160, dir: 90 } }) }));
    render(<CopterView />);
    tab("Безопасность");
    expect(screen.getByText("FENCE RETURN")).toBeTruthy();
  });
});

/** Геозабор (geofence_*), как на плате из коробки. */
function withGeofence(on = "OFF", mapPos = 2164) {
  const safety = (name: string, v: number) => param(name, { group: "safety", scope: "master", default: v, value: v, min: 0, max: 10000, from: "table" });
  act(() =>
    useApp.setState((st) => ({
      copterBoard: dumpedBoard([
        ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
        param("geofence", { type: "enum", group: "safety", scope: "master", options: ["OFF", "ON"], default: "OFF", value: on, from: "table" }),
        safety("geofence_radius", 200),
        safety("geofence_alt", 120),
        param("geofence_no_gps", { type: "enum", group: "safety", scope: "master", options: ["WARN", "RETURN", "LAND"], default: "RETURN", value: "RETURN", from: "table" }),
        param("osd_fence_map_pos", { group: "osd", scope: "master", default: 2164, value: mapPos, min: 0, max: 16383, from: "table" }),
        param("osd_fence_pos", { group: "osd", scope: "master", default: 2326, value: 2326, min: 0, max: 16383, from: "table" }),
      ]),
    })),
  );
}

describe("геозабор (P44)", () => {
  beforeEach(() => {
    sent.length = 0;
    connect();
  });
  afterEach(cleanup);

  it("в «Безопасности»: галочка включает, набор «Площадка» — радиус и потолок", () => {
    withGeofence();
    render(<CopterView />);
    tab("Безопасность");
    expect(screen.getByTestId("geofence-card")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /выключен/ }));
    expect(sent).toEqual(["set geofence ON"]);
    cleanup();
    sent.length = 0;
    withGeofence("ON");
    render(<CopterView />);
    tab("Безопасность");
    fireEvent.click(within(screen.getByTestId("geofence-card")).getByRole("button", { name: "Площадка" }));
    expect(sent).toEqual(["set geofence_radius 150", "set geofence_alt 60"]);
  });

  it("радар как в очках; выключен в очках — кнопка включает", () => {
    withGeofence("ON", 116);
    render(<CopterView />);
    tab("Безопасность");
    expect(screen.getByTestId("geofence-osd").textContent).toContain("^");
    fireEvent.click(screen.getByRole("button", { name: "Показать радар в очках" }));
    expect(sent).toEqual(["set osd_fence_map_pos 2164"]);
  });

  it("в полёте у края — надпись прошивки и до края", () => {
    withGeofence("ON");
    act(() => useApp.setState({ clive: live({ arm: true, alt: 12, fence: { f: 3, m: 4 }, gps: { fix: true, sats: 12, lat: 0, lon: 0, spd: 6, home: 196, dir: 90 } }) }));
    render(<CopterView />);
    tab("Безопасность");
    expect(screen.getByText("FENCE RETURN")).toBeTruthy();
    expect(screen.getByText(/до края 4 м/)).toBeTruthy();
  });

  it("поле многоугольником (P44 б): вставить координаты — строки geozone; дрон внутри — запас до края", async () => {
    withGeofence("ON");
    render(<CopterView />);
    tab("Безопасность");
    const card = within(screen.getByTestId("geozones"));
    fireEvent.click(card.getByRole("button", { name: "+ поле" }));
    fireEvent.click(card.getByRole("button", { name: "Вставить координаты" }));
    fireEvent.change(card.getByRole("textbox", { name: "Координаты точек" }), { target: { value: "56.0000000, 44.0000000\n56.0018000, 44.0000000\n56.0018000, 44.0048000\n56.0000000, 44.0048000" } });
    fireEvent.click(card.getByRole("button", { name: "Взять точки" }));
    expect(card.getByText(/4 точек/)).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Записать на плату" }));
    await waitFor(() => expect(sent).toHaveLength(6));
    expect(sent.slice(0, 3)).toEqual(["geozone 0 clear", "geozone 0 FIELD", "geozone 0 0 56.0000000 44.0000000"]);
    // плата ответила @fence — зона на схеме, дрон в 20 м от южного края
    act(() =>
      useApp.setState((st) => ({
        copterBoard: { ...st.copterBoard, fence: [{ zone: 0, type: "FIELD", pts: [[560000000, 440000000], [560018000, 440000000], [560018000, 440048000], [560000000, 440048000]], problem: null }] },
        clive: live({ gps: { fix: true, sats: 12, lat: 56.00018, lon: 44.0024, spd: 0 } }),
      })),
    );
    expect(screen.getByRole("button", { name: "Поле 1" })).toBeTruthy();
    expect(screen.getByTestId("geozones-margin").textContent).toMatch(/до ближнего края 20 м/);
    expect(screen.getByTestId("geozones-osd").textContent).toContain("^");
  });
});

describe("вкладки коптера", () => {
  beforeEach(() => {
    sent.length = 0;
    connect();
  });
  afterEach(cleanup);

  it("PID: правка уходит на плату командой set, ответ — «не сохранено»", async () => {
    render(<CopterView />);
    tab("PID");
    const inputs = screen.getAllByDisplayValue("40");
    fireEvent.change(inputs[0], { target: { value: "47" } });
    fireEvent.blur(inputs[0]);
    expect(sent).toContain("set p_roll 47");
    act(() => useApp.getState().copterBoard && useApp.setState((s) => ({ copterBoard: { ...s.copterBoard, unsaved: true, edited: ["p_roll"], pending: {} } })));
    expect(screen.getByText(/не сохранены/)).toBeTruthy();
    expect(screen.getByText("Не сохранено: p_roll")).toBeTruthy();   // P65: что именно
    expect(screen.getByRole("button", { name: "PID" }).querySelector(".tab-dot")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(sent).toContain("save");
    act(() => useApp.setState((s) => ({ copterBoard: { ...s.copterBoard, unsaved: false, edited: [], savedAt: Date.now() } })));
    expect(screen.getByText(/Сохранено в плату/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "PID" }).querySelector(".tab-dot")).toBeNull();
  });

  it("поиск по имени BF открывает вкладку и подсвечивает строку", async () => {
    render(<CopterView />);
    const box = screen.getByRole("textbox", { name: "Поиск настроек" });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "motor_poles" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Моторы" }).className).toContain(" on");
    await waitFor(() => expect(document.querySelector(".found")?.getAttribute("data-param")).toBe("motor_poles"));
  });

  it("новичок ищет p_roll — включается набор «Фристайл», открывается PID", async () => {
    useApp.setState({ settings: {} });
    render(<CopterView />);
    const box = screen.getByRole("textbox", { name: "Поиск настроек" });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "p_roll" } });
    fireEvent.click(screen.getAllByRole("option")[0]);
    await waitFor(() => expect(screen.getByRole("button", { name: "PID" }).className).toContain(" on"));
    expect(useApp.getState().settings.pilot?.packs).toContain("freestyle");
    expect(screen.getByRole("button", { name: "По шагам" })).toBeTruthy();   // мастер новичка остаётся
  });

  it("«Я с Betaflight»: вкладка BF ведёт на нашу", () => {
    render(<CopterView />);
    tab("Я с Betaflight");
    expect(screen.getByText("Video Transmitter")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Приёмник" })[1]);
    expect(screen.getByRole("button", { name: "Приёмник" }).className).toContain(" on");
  });

  it("за границы — не отправляется", () => {
    render(<CopterView />);
    tab("PID");
    const input = screen.getAllByDisplayValue("40")[0];
    fireEvent.change(input, { target: { value: "999" } });
    fireEvent.blur(input);
    expect(sent.filter((s) => s.startsWith("set"))).toEqual([]);
  });

  it("моторы: без «пропеллеры сняты» ползунки закрыты; с ним — команда motor", () => {
    vi.useFakeTimers();
    render(<CopterView />);
    tab("Моторы");
    const sliders = screen.getAllByRole("slider");
    expect(sliders).toHaveLength(5);   // 4 мотора и «все»
    expect((sliders[0] as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getAllByRole("slider")[1], { target: { value: "8" } });
    act(() => vi.advanceTimersByTime(900));
    expect(sent).toContain("motor 1 8");
    expect(sent).toContain("motor 0 0");
    fireEvent.click(screen.getByRole("button", { name: "Стоп" }));
    expect(sent).toContain("motor stop");
    vi.useRealTimers();
  });

  it("моторы: направление у DShot — мотор кликом по схеме, команды dshot", () => {
    render(<CopterView />);
    tab("Моторы");
    expect(screen.queryByText("Направление моторов")).toBeNull();   // не DShot — карточки нет
    cleanup();
    act(() => useApp.setState((s) => ({ copterBoard: { ...s.copterBoard, header: { ...s.copterBoard.header!, dshotCommands: true } } })));
    const { container } = render(<CopterView />);
    tab("Моторы");
    expect(screen.getByText("Направление моторов")).toBeTruthy();
    fireEvent.click(container.querySelectorAll(".frame-pick")[1]);   // M2 — передний правый
    expect(screen.getByText(/передний правый/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Обратное" }));
    fireEvent.click(screen.getByRole("button", { name: "Пискнуть" }));
    fireEvent.click(screen.getByRole("button", { name: "Пискнуть всеми" }));
    expect(sent.filter((c) => c.startsWith("dshot"))).toEqual(["dshot 1 8 12", "dshot 1 1", "dshot all 1"]);
  });

  it("моторы: порядок выходов — два щелчка по схеме меняют моторы выходами (motor_output_reordering)", () => {
    act(() =>
      useApp.setState((s) => ({
        copterBoard: dumpedBoard([
          ...s.copterBoard.order.map((n) => s.copterBoard.params[n]),
          param("motor_output_reordering", { type: "string", group: "motors", scope: "master", default: "", value: "", from: "table", text: "порядок выходов" }),
        ]),
      })),
    );
    const { container } = render(<CopterView />);
    tab("Моторы");
    const card = () => container.querySelector('[data-card="output-order"]')!;
    expect(card().textContent).toContain("выход 1");
    expect(card().textContent).not.toContain("По порядку");
    const picks = () => card().querySelectorAll(".frame-pick");
    fireEvent.click(picks()[0]);
    expect(card().textContent).toContain("с которым поменять M1");
    fireEvent.click(picks()[2]);
    expect(sent).toContain("set motor_output_reordering 2,1,0,3,4,5,6,7");
    expect(card().textContent).toContain("выход 3");
    fireEvent.click(screen.getByRole("button", { name: "По порядку" }));
    expect(sent).toContain("set motor_output_reordering 0,1,2,3,4,5,6,7");
  });

  it("моторы: мастер направления — крутит все, щелчок разворачивает, «Сохранить» — dshot all 12", async () => {
    vi.useFakeTimers();
    act(() => useApp.setState((s) => ({ copterBoard: { ...s.copterBoard, header: { ...s.copterBoard.header!, dshotCommands: true } } })));
    const { container } = render(<CopterView />);
    tab("Моторы");
    const start = () => screen.getAllByRole("button", { name: "Начать" }).find((b) => b.closest(".dir-wizard"))!;
    expect((start() as HTMLButtonElement).disabled).toBe(true);   // без «пропеллеры сняты» — нельзя
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(start());
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(sent).toContain("dshot all 7");
    expect(sent).toContain("motor 2 6");   // все крутятся тихо
    fireEvent.click(container.querySelectorAll(".frame-pick")[2]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1500)));
    expect(sent).toContain("dshot 2 8");
    expect(screen.getByText(/M3 обратное/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(sent[sent.length - 1]).toBe("dshot all 12");
    vi.useRealTimers();
  });

  it("PID: launch control (037) — картинка наклона и газа старта, режим словами, живое «ждёт рывка»", () => {
    const lm = param("launch_control_mode", { group: "pid", scope: "pid", type: "enum", options: ["NORMAL", "PITCHONLY", "FULL"], default: "NORMAL", value: "PITCHONLY", from: "table", text: "launch mode" });
    const la = param("launch_angle_limit", { group: "pid", scope: "pid", type: "int", min: 0, max: 80, default: 0, value: 30, from: "table", text: "launch angle" });
    const lt = param("launch_trigger_throttle_percent", { group: "pid", scope: "pid", type: "int", min: 0, max: 90, default: 20, value: 25, from: "table", text: "launch trigger" });
    act(() =>
      useApp.setState((s) => ({
        copterBoard: { ...s.copterBoard, params: { ...s.copterBoard.params, launch_control_mode: lm, launch_angle_limit: la, launch_trigger_throttle_percent: lt } },
        clive: live({ arm: true, launch: "ACTIVE" }),
      })),
    );
    render(<CopterView />);
    tab("PID");
    const card = screen.getByTestId("launch-card");
    expect(within(card).getByTestId("launch-angle").textContent).toBe("30°");
    expect(within(card).getByTestId("launch-trigger").textContent).toContain("25");
    expect(within(card).getByText(/задние моторы/)).toBeTruthy();
    expect(within(card).getByText("ждёт рывка")).toBeTruthy();
    expect(within(card).getByText("launch angle")).toBeTruthy();
  });

  it("моторы: смеситель на упоре (039/040) — столбики по типам, EZ — свои настройки", () => {
    const mt = param("mixer_type", { group: "motors", scope: "master", type: "enum", options: ["LEGACY", "LINEAR", "DYNAMIC", "EZLANDING"], default: "LEGACY", value: "LEGACY", from: "table", text: "mixer" });
    const ezl = param("ez_landing_limit", { group: "motors", scope: "pid", type: "int", min: 0, max: 75, default: 15, value: 15, from: "table", text: "EZ limit" });
    const put = (value: string) =>
      act(() => useApp.setState((s) => ({ copterBoard: { ...s.copterBoard, params: { ...s.copterBoard.params, mixer_type: { ...mt, value }, ez_landing_limit: ezl } } })));
    put("LEGACY");
    const { container } = render(<CopterView />);
    tab("Моторы");
    const card = screen.getByTestId("mixer-card");
    expect(card.querySelector('g.on[data-type="LEGACY"]')).toBeTruthy();
    expect(within(card).getByText(/рысканье уступает первым/)).toBeTruthy();
    expect(within(card).queryByText("EZ limit")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Касание земли" }));
    expect(card.querySelector('g[data-type="LEGACY"]')?.textContent).toContain("разброс 60 %");
    expect(card.querySelector('g[data-type="EZLANDING"]')?.textContent).toContain("разброс 15 %");
    cleanup();
    put("EZLANDING");
    render(<CopterView />);
    tab("Моторы");
    const ez = screen.getByTestId("mixer-card");
    expect(ez.querySelector('g.on[data-type="EZLANDING"]')).toBeTruthy();
    expect(within(ez).getAllByText(/ez_landing_limit|EZ limit/).length).toBeGreaterThan(0);
    expect(container).toBeTruthy();
  });

  it("моторы: EDT регуляторов (091) — подсказка включить и таблица по живому кадру", () => {
    const edt = param("dshot_edt", { group: "motors", scope: "master", type: "enum", options: ["OFF", "ON"], default: "OFF", value: "OFF", from: "table", text: "EDT" });
    const bidir = param("dshot_bidir", { group: "motors", scope: "master", type: "enum", options: ["OFF", "ON"], default: "OFF", value: "ON", from: "table", text: "bidir" });
    act(() =>
      useApp.setState((s) => ({
        copterBoard: { ...s.copterBoard, header: { ...s.copterBoard.header!, dshotCommands: true }, params: { ...s.copterBoard.params, dshot_edt: edt, dshot_bidir: bidir } },
      })),
    );
    render(<CopterView />);
    tab("Моторы");
    expect(screen.getByText(/Включите dshot_edt/)).toBeTruthy();
    cleanup();
    act(() => useApp.setState({ clive: live({ esc: [[45, 16.5, 12, 3], [104, 16.4, 13, 0x40], [46, 15.7, 12, 0], [44, 16.5, null, 0]] }) }));
    render(<CopterView />);
    tab("Моторы");
    expect(screen.getByText("Регуляторы")).toBeTruthy();
    expect(screen.getByText("104 °C").closest("tr")?.className).toContain("warn-text");
    expect(screen.getByText("предупреждение")).toBeTruthy();
    expect(screen.getByText("просадка: проверьте пайку питания")).toBeTruthy();   // M3 на 0.8 В ниже
    expect(screen.getByText("нагрузка 3 из 15")).toBeTruthy();
    expect(screen.queryByText(/Всего .* А по регуляторам/)).toBeNull();   // у M4 нет тока
    expect(screen.queryByText("Расход")).toBeNull();
    cleanup();
    // 092: по проводу TLM — мА·ч и ток с десятыми
    act(() => useApp.setState({ clive: live({ escsrc: "uart", esc: [[38, 16.8, 10.25, null, 120], [39, 16.79, 11.5, null, 131]] }) }));
    render(<CopterView />);
    tab("Моторы");
    expect(screen.getByText("Расход")).toBeTruthy();
    expect(screen.getByText("120 мА·ч")).toBeTruthy();
    expect(screen.getByText("11.5 А")).toBeTruthy();
    expect(screen.getByText(/По проводу телеметрии регуляторов/)).toBeTruthy();
  });

  it("моторы: dynamic idle (041) — график сброса газа, подсказки и живое состояние", () => {
    const min = param("dyn_idle_min_rpm", { group: "motors", scope: "pid", type: "int", min: 0, max: 200, default: 0, value: 0, from: "table", text: "dyn idle min" });
    const bidir = param("dshot_bidir", { group: "motors", scope: "master", type: "enum", options: ["OFF", "ON"], default: "OFF", value: "OFF", from: "table", text: "bidir" });
    const put = (value: number, bd: string) =>
      act(() =>
        useApp.setState((s) => ({
          copterBoard: { ...s.copterBoard, header: { ...s.copterBoard.header!, dshotCommands: true }, params: { ...s.copterBoard.params, dyn_idle_min_rpm: { ...min, value }, dshot_bidir: { ...bidir, value: bd } } },
        })),
      );
    put(0, "OFF");
    render(<CopterView />);
    tab("Моторы");
    let card = screen.getByTestId("dynidle-card");
    expect(card.querySelector('[data-state="off"]')).toBeTruthy();
    expect(card.querySelector('polyline[data-line="on"]')).toBeTruthy();
    expect(within(card).getByText("минимум 3500 об/мин")).toBeTruthy();   // выключен — пример
    expect(within(card).getAllByText(/dyn idle min|dyn_idle_min_rpm/).length).toBeGreaterThan(0);
    cleanup();
    put(30, "OFF");
    render(<CopterView />);
    tab("Моторы");
    card = screen.getByTestId("dynidle-card");
    expect(card.querySelector('[data-state="needBidir"]')).toBeTruthy();
    expect(within(card).getByText("минимум 3000 об/мин")).toBeTruthy();
    cleanup();
    put(30, "ON");
    act(() => useApp.setState({ clive: live({ dynidle: { inc: 0.032, rpm: 2950 } }) }));
    render(<CopterView />);
    tab("Моторы");
    card = screen.getByTestId("dynidle-card");
    expect(card.querySelector('[data-state="raising"]')?.textContent).toContain("самый медленный 2950 об/мин, добавка 3.2 %");
  });

  it("режимы: FPV ANGLE MIX с наклоном камеры и ножки PINIO (165, 167)", () => {
    act(() =>
      useApp.setState((s) => ({
        copterBoard: {
          ...s.copterBoard,
          modes: [...s.copterBoard.modes, [30, "FPV ANGLE MIX", true], [40, "USER1", true], [41, "USER2", true]],
          params: {
            ...s.copterBoard.params,
            fpv_mix_degrees: param("fpv_mix_degrees", { group: "rates", default: 0, value: 30 }),
            pinio_box: param("pinio_box", { group: "modes", type: "string", default: "", value: "41" }),
            pinio_config: param("pinio_config", { group: "modes", type: "string", default: "", value: "" }),
          },
        },
      })),
    );
    render(<CopterView />);
    tab("Режимы");
    const ex = screen.getAllByRole("combobox").find((e) => [...(e as HTMLSelectElement).options].some((o) => o.textContent === "добавить…"));
    fireEvent.change(ex!, { target: { value: "30" } });
    expect(screen.getByRole("heading", { name: "FPV ANGLE MIX" })).toBeTruthy();
    expect(document.querySelector("svg[aria-label=\"Наклон камеры\"]")?.textContent).toBe("30°");
    expect(screen.getByText("Ножки PINIO")).toBeTruthy();
    const selects = [...document.querySelectorAll("select")].filter((e) => [...e.options].some((o) => o.textContent === "никакой"));
    expect(selects[0].value).toBe("41");
    expect(selects[1].value).toBe("");
    fireEvent.change(selects[1], { target: { value: "255" } });
    expect(sent).toContain("set pinio_box 41,255");
  });

  it("режимы: turtle mode — схема моторов от стиков пульта", () => {
    act(() =>
      useApp.setState((s) => ({
        copterBoard: { ...s.copterBoard, header: { ...s.copterBoard.header!, dshotCommands: true }, modes: [...s.copterBoard.modes, [35, "FLIP OVER AFTER CRASH", true]] },
        clive: live({ ch: [2000, 1500, 1000, 1500, 1900, 1000, 1000, 1000, 1500, 1500, 1500, 1500] }),   // крен вправо до упора
      })),
    );
    const { container } = render(<CopterView />);
    tab("Режимы");
    expect(screen.getByText("FLIP OVER AFTER CRASH")).toBeTruthy();
    const props = [...container.querySelectorAll(".turtle .frame-dir")].map((e) => e.textContent);
    expect(props).toEqual(["наоборот", "наоборот", "стоит", "стоит"]);   // правые
    expect(screen.getByText(/закрутились бы моторы/)).toBeTruthy();
  });

  it("подготовка: причины запрета ARM словами", () => {
    render(<CopterView />);
    tab("Подготовка");
    expect(screen.getByText(/не откалибрована установка платы/)).toBeTruthy();
    expect(screen.getByText(/газ не внизу/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Начать" })[0]);
    expect(sent).toContain("i");
  });

  it("калибровка установки мастером: шаги, поза, ответ платы в окне (P62)", () => {
    render(<CopterView />);
    tab("Подготовка");
    fireEvent.click(screen.getAllByRole("button", { name: "Начать" })[2]);
    expect(sent).toContain("o");
    const modal = document.querySelector(".modal") as HTMLElement;
    expect(within(modal).getByText("Жду ответа платы…")).toBeTruthy();
    const push = (...l: string[]) =>
      act(() => useApp.setState((s) => ({ consoleLines: [...s.consoleLines, ...l], consoleSeq: s.consoleSeq + l.length })));
    push("ICM42688: калибровка установки — плата может стоять в самолёте как угодно.", "  Шаг 1/3: поставьте самолёт ровно, как в горизонтальном полёте.", "    засчитано", "  Шаг 2/3: поднимите НОС на 30-60° (крылья ровно) и держите.");
    expect(modal.querySelector("svg[data-pose=noseUp]")).toBeTruthy();
    expect([...modal.querySelectorAll(".calib-steps li")].map((e) => e.className)).toEqual(["done", "active", ""]);
    push("    засчитано", "  Шаг 3/3: нос обратно, опустите ПРАВОЕ крыло на 30-60° и держите.");
    expect(modal.querySelector("svg[data-pose=rightDown]")).toBeTruthy();
    push("ICM42688: поза не дождалась за 30 с — калибровка установки отменена");
    expect(within(modal).getByText(/поза не дождалась/, { selector: ".calib-state" })).toBeTruthy();
    fireEvent.click(within(modal).getByRole("button", { name: "Ещё раз" }));
    expect(sent.filter((k) => k === "o").length).toBe(2);
    expect(within(modal).getByText("Жду ответа платы…")).toBeTruthy();
    push("ICM42688: установка сохранена: X+ Y+ Z+");
    expect(within(modal).getByText(/установка сохранена/, { selector: ".calib-state" })).toBeTruthy();
    fireEvent.click(within(modal).getByRole("button", { name: "Готово" }));
    expect(document.querySelector(".modal")).toBeNull();
  });

  it("перед полётом: список и строка из очков, винты — галочкой (P08)", () => {
    useApp.setState({ clive: live({ full: false, block: ["THROTTLE"] }) });
    render(<CopterView />);
    tab("Подготовка");
    expect(screen.getByText("Перед полётом")).toBeTruthy();
    expect(screen.getByText(/Батарея не полная: 4.13 В/)).toBeTruthy();
    expect(document.querySelector(".preflight-osd .mono")?.textContent).toBe("NOT FULL  RX OK");
    const ask = () => [...document.querySelectorAll(".preflight-item.ask")].map((e) => e.textContent);
    expect(ask()).toEqual([expect.stringMatching(/Failsafe не проверен/), expect.stringMatching(/Винты надеты/)]);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(ask()).toHaveLength(1);
  });

  it("«Датчики»: графики гиро/аксель/баро, давление, нет компаса, старая прошивка без sens (P61)", () => {
    render(<CopterView />);
    tab("Датчики");
    act(() =>
      useApp.setState({
        clive: live({ sens: { ok: true, g: [0.3, -0.2, 0.1], a: [0.01, 0, 0.5], it: 41.2, baro: [101325, 24.5, 142.31] } }),
        cliveAt: Date.now(),
      }),
    );
    expect(document.querySelectorAll(".sensors-chart").length).toBe(3);
    expect(screen.getByText(/1013\.3 гПа · 24\.5 °C/)).toBeTruthy();
    expect(screen.getByText("чип 41 °C")).toBeTruthy();
    expect(screen.getByText("142.31")).toBeTruthy();
    expect(screen.getByText(/полная перегрузка далека от 1 g/)).toBeTruthy();   // |a| = 0.5 на столе
    expect(screen.getByText(/Компаса нет/)).toBeTruthy();
    act(() => useApp.setState({ clive: live(), cliveAt: Date.now() }));
    expect(screen.getByText(/не шлёт показания датчиков/)).toBeTruthy();
  });

  it("«Питание»: шкала банки с порогами, текущая банка, ход тревог и расход ёмкости (127)", () => {
    const power = (name: string, value: number | string, type: "int" | "enum" = "int") =>
      param(name, { group: "power", scope: "master", value, default: value, from: "table", ...(type === "enum" ? { type, options: ["OFF", "ON"] } : {}) });
    useApp.setState({
      copterBoard: dumpedBoard([
        power("vbat_min_cell_voltage", 330),
        power("vbat_warning_cell_voltage", 350),
        power("vbat_full_cell_voltage", 410),
        power("vbat_max_cell_voltage", 430),
        power("force_battery_cell_count", 6),
        power("vbat_cutoff_percent", 70),
        power("bat_capacity", 3000),
        power("use_cbat_alerts", "OFF", "enum"),
      ]),
      clive: live({ v: 21.6, cell: 3.6, mah: 750, amps: 12 }),
      cliveAt: Date.now(),
    });
    render(<CopterView />);
    tab("Питание");
    expect(screen.getByText("Банка: пороги и тревоги")).toBeTruthy();
    expect(document.querySelectorAll(".cell-zone").length).toBe(4);
    expect(document.querySelector(".cell-mark.ok")?.textContent).toBe("3.60");
    expect(screen.getByText(/банка ниже 3\.50 В \(21\.0 В\) дольше 2\.0 с/)).toBeTruthy();
    expect(screen.getByText(/газ за 10 с плавно ограничивается до 70%/)).toBeTruthy();
    expect(screen.getByText("осталось 75% · 750 из 3000 мА·ч")).toBeTruthy();
    expect(screen.getByText(/По расходу не предупреждает/)).toBeTruthy();
  });

  it("два гироскопа: карточка только при «gyros» в кадре, состояние и выбор gyro_to_use (P42)", () => {
    render(<CopterView />);
    tab("Подготовка");
    expect(document.querySelector("[data-card=gyros]")).toBeNull();
    const st = useApp.getState();
    act(() =>
      useApp.setState({
        copterBoard: dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
          param("gyro_to_use", { type: "enum", group: "other", scope: "master", options: ["FIRST", "SECOND", "BOTH"], default: "FIRST", value: "FIRST", from: "table" }),
        ]),
        clive: live({ gyros: [3, 1, 0] }),
      }),
    );
    const card = document.querySelector("[data-card=gyros]") as HTMLElement;
    expect(within(card).getByText("в деле")).toBeTruthy();
    expect(within(card).getByText("в запасе")).toBeTruthy();
    expect(within(card).getByText(/покрутите коптер/)).toBeTruthy();
    expect(card.querySelector("[data-param=gyro_to_use]")).toBeTruthy();
  });

  it("плата на раме: поворот с картинкой, нуль акселерометра, kdrag/amag из кадра, клавиша a (066/068/070)", () => {
    render(<CopterView />);
    tab("Подготовка");
    expect(document.querySelector("[data-card=board-align]")).toBeNull();
    const st = useApp.getState();
    const int = (name: string, value: number, min: number, max: number) =>
      param(name, { type: "int", group: "other", scope: "master", min, max, default: 0, value, from: "table" });
    act(() =>
      useApp.setState({
        copterBoard: dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
          int("align_board_roll", 0, -180, 360),
          int("align_board_pitch", 0, -180, 360),
          int("align_board_yaw", 90, -180, 360),
          param("acc_calibration", { type: "string", group: "other", scope: "master", maxlen: 16, default: "0,0,0,0", value: "179,0,0,1", from: "table" }),
          int("gyro_calib_duration", 125, 50, 3000),
          int("gyro_calib_noise_limit", 48, 0, 200),
          int("gyro_offset_yaw", 0, -1000, 1000),
          int("imu_dcm_kp", 5000, 0, 32000),
          int("imu_dcm_ki", 0, 0, 32000),
        ]),
        clive: live({ kdrag: [0.312, 8], amag: 1 }),
      }),
    );
    const card = document.querySelector("[data-card=board-align]") as HTMLElement;
    expect(within(card).getByText("0° / 0° / 90°")).toBeTruthy();
    expect(within(card).getByText(/179 \/ 0 \/ 0 · горизонт ±5.0°/)).toBeTruthy();
    expect(within(card).getByText(/1.25 с · трясут > 2.9 °\/с — заново/)).toBeTruthy();
    expect(card.querySelector("svg g[transform='rotate(90)']")).toBeTruthy();
    expect(card.querySelector("[data-param=align_board_yaw]")).toBeTruthy();
    expect(card.querySelector("[data-param=imu_dcm_kp]")).toBeNull();   // EKF — Махони не показываем
    expect(screen.getByText("0.312 1/с ±8%")).toBeTruthy();
    expect(screen.getByText("Компас в фильтре")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Начать" })[1]);
    expect(sent).toContain("a");
    tab("Прочее");
    expect(document.querySelector("[data-param=align_board_yaw]")).toBeNull();   // во «Прочем» не дублируется
  });

  it("тренировка failsafe: шаги по живым кадрам, отметка в проекте (P12)", () => {
    useApp.setState({ clive: live({ arm: false }) });
    render(<CopterView />);
    tab("Безопасность");
    fireEvent.click(screen.getByRole("button", { name: "Начать тренировку" }));
    expect(screen.getByText(/Снимите винты/)).toBeTruthy();
    const frames: Partial<CopterLive>[] = [
      { t: 1000, arm: true },
      { t: 1100, arm: true, rx: "lost" },
      { t: 1400, arm: false, rx: "lost" },
      { t: 2000, rx: "ok" },
      { t: 3600, rx: "ok" },
    ];
    for (const f of frames) act(() => useApp.setState({ clive: live(f) }));
    expect(screen.getByText(/Готово: прошивка выключила моторы/)).toBeTruthy();
    expect(screen.getByText("Моторы встали через 300 мс после потери связи.")).toBeTruthy();
    expect(useApp.getState().currentCopter()?.failsafeCheckedAt).toBeTruthy();
  });

  it("найти упавший (P11): готовность кнопками, последняя точка из живого кадра, SD пульта", async () => {
    useApp.setState({ clive: live({ gps: { fix: false, sats: 2, lat: 0, lon: 0, spd: 0, last: [55.75, 37.61] } }) });
    render(<CopterView />);
    tab("Безопасность");
    expect(screen.getByText("Фикс GPS пропал — последняя точка: 55.750000, 37.610000")).toBeTruthy();
    const card = document.querySelector(".find-lost") as HTMLElement;
    const enable = [...card.querySelectorAll("button")].filter((b) => b.textContent === "Включить");
    expect(enable).toHaveLength(2);   // маяк моторами и координаты в очках; пищалка RX_LOST включена
    for (const b of enable) fireEvent.click(b);
    expect(sent).toEqual(expect.arrayContaining(["set dshot_beacon_off_flags 512", `set osd_gps_lat_pos ${0x0800 | 1 | (3 << 5)}`]));
    expect([...card.querySelectorAll("button")].filter((b) => b.textContent === "Включить")).toHaveLength(0);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Точка из журнала пульта/ })));
    expect(screen.getByText(/SD-карта пульта не найдена/)).toBeTruthy();
  });

  it("найти упавший: точка из файла скрипта OpenPlane на пульте (188b+ б)", async () => {
    Object.assign(replies, {
      radioFindSd: ["E:\\"],
      radioReadLogs: [],
      radioReadLastGps: "lat=55.7512345\nlon=37.6100000\nsats=3\nalt=12\ntime=2026-11-19 12:30:05\nfixlost=1\nmodel=Quad7\nslat=55.7500000\nslon=37.6100000\n",
    });
    try {
      render(<CopterView />);
      tab("Безопасность");
      await act(async () => fireEvent.click(screen.getByRole("button", { name: /Точка из журнала пульта/ })));
      expect(screen.getByText("55.751235, 37.610000")).toBeTruthy();
      expect(screen.getByText(/скрипт OpenPlane на пульте, 12:30:05 · спутников: 3 · 137 м от взлёта на север/)).toBeTruthy();
      expect(screen.getByText(/После этой точки GPS потерял фикс — коптер/)).toBeTruthy();
    } finally {
      for (const k of Object.keys(replies)) delete replies[k];
    }
  });

  it("почему не армится: слово как в очках и кнопки «исправить» (P10)", () => {
    useApp.setState({ clive: live({ block: ["THROTTLE", "CLI", "NO_ACC_CAL", "RXLOSS"] }) });
    render(<CopterView />);
    tab("Подготовка");
    // чинить — сверху, обычное на столе (газ) — внизу
    const words = [...document.querySelectorAll(".arm-why-word")].map((e) => e.textContent);
    expect(words).toEqual(["CLI OPEN", "CALIBRATE", "NO RADIO", "THR DOWN"]);
    fireEvent.click(screen.getByRole("button", { name: "Закрыть CLI" }));
    fireEvent.click(screen.getByRole("button", { name: "Откалибровать установку" }));
    fireEvent.click(screen.getByRole("button", { name: "Нуль на ровном" }));
    expect(sent).toEqual(expect.arrayContaining(["exit", "o", "a"]));
    fireEvent.click(screen.getAllByRole("button", { name: "Открыть «Приёмник»" })[0]);
    expect(document.querySelector(".copter-tab.on")?.textContent).toMatch(/Приёмник/);
  });

  it("режимы: первая правка переносит тумблеры прошивки в таблицу", async () => {
    render(<CopterView />);
    tab("Режимы");
    expect(screen.getByText(/тумблеры прошивки/)).toBeTruthy();
    const add = screen.getAllByRole("button", { name: "Диапазон" });
    await act(async () => {
      fireEvent.click(add[add.length - 1]);
    });
    expect(sent.slice(0, 2)).toEqual(["aux 0 0 0 1700 2100 0 0", "aux 1 1 1 900 1300 0 0"]);
    expect(sent[2]).toMatch(/^aux 2 \d+ 0 1700 2100 0 0$/);
  });

  it("подстройки: строка с платы, схема хода ручки, правка, новая и убрать", async () => {
    // AUX1 (1900) в диапазоне 900–2100 — действует; AUX4 (1000) — шаг вниз
    act(() => useApp.setState((st) => ({ copterBoard: applyMessage(st.copterBoard, "adj", { rows: [[0, 0, 900, 2100, 18, 3, 0, 0]] }) })));
    render(<CopterView />);
    tab("Подстройки");
    expect(screen.getByText("действует")).toBeTruthy();
    expect(screen.getByText(/p_roll \d+/)).toBeTruthy();
    const on = document.querySelector(".adj-zone.on");
    expect(on?.parentElement?.textContent).toBe("−1");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "ручкой от центра" }));
    });
    expect(sent[sent.length - 1]).toMatch(/^adjrange 0 0 0 900 2100 18 3 \d+ 20$/);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Подстройка" }));
    });
    expect(sent[sent.length - 1]).toBe("adjrange 1 0 0 900 2100 6 3 0 0");
    await act(async () => {
      fireEvent.click(screen.getByTitle("Убрать подстройку"));
    });
    expect(sent[sent.length - 1]).toBe("adjrange 0 0 0 900 900 0 0 0 0");
  });

  it("LED: светодиоды с платы на раме, новый щелчком, функция и палитра — командами led/color/mode_color", async () => {
    const leds = Array.from({ length: 32 }, (_, i) => packLed(parseLed(i === 0 ? "7,0:N:FB:2" : i === 1 ? "8,15:S:A:0" : "0,0::C:0")!));
    const colors = [[0, 0, 0], [0, 255, 255], [0, 0, 255], [30, 0, 255], [60, 0, 255], [90, 0, 255], [120, 0, 255], [150, 0, 255], [180, 0, 255], [210, 0, 255], [240, 0, 255], [270, 0, 255], [300, 0, 255], [330, 0, 255], [0, 0, 0], [0, 0, 0]];
    const modes = Array.from({ length: 6 }, () => [1, 11, 2, 13, 10, 3]);
    act(() => useApp.setState((st) => ({ copterBoard: applyMessage(st.copterBoard, "led", { leds, colors, modes, special: [6, 10, 1, 0, 0, 2, 3, 6], aux: 0, max: 32 }) })));
    render(<CopterView />);
    tab("LED");
    expect(screen.getByText(/Светодиодов: 2 из 32/)).toBeTruthy();
    expect(document.querySelectorAll(".led-dot")).toHaveLength(2);
    // пустая клетка 0,0 — новый светодиод №3 (следующий по проводу)
    await act(async () => fireEvent.click(document.querySelectorAll(".led-cell")[0]));
    expect(sent[sent.length - 1]).toBe("led 2 0,0:N:F:2");
    // выбрать первый: функция и надстройка
    await act(async () => fireEvent.click(document.querySelectorAll(".led-dot")[0]));
    expect(screen.getByText("Светодиод 1")).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue("Режим полёта"), { target: { value: "A" } });
    expect(sent[sent.length - 1]).toBe("led 0 7,0:N:AB:2");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Тревоги" })));
    expect(sent[sent.length - 1]).toBe("led 0 7,0:N:FBW:2");
    // кисть — цвет 10, клетка таблицы режимов
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "10" })));
    await act(async () => fireEvent.click(screen.getByTitle("mode_color 3 0 1")));
    expect(sent[sent.length - 1]).toBe("mode_color 3 0 10");
    await act(async () => fireEvent.click(screen.getByTitle("Убрать светодиод")));
    expect(sent[sent.length - 1]).toBe("led 0 0,0::C:0");
  });

  it("видео: камера — шкала кнопок CC, нажать с платы, кнопки RunCam по features (156)", async () => {
    act(() =>
      useApp.setState((st) => ({
        copterBoard: {
          ...st.copterBoard,
          params: {
            ...st.copterBoard.params,
            vtx_band: param("vtx_band", { group: "vtx", scope: "master", default: 0, value: 0 }),
            camera_control_mode: param("camera_control_mode", { type: "enum", group: "vtx", scope: "master", options: ["HARDWARE_PWM", "SOFTWARE_PWM", "DAC"], default: "HARDWARE_PWM", value: "HARDWARE_PWM" }),
            camera_control_key_delay: param("camera_control_key_delay", { group: "vtx", scope: "master", default: 180, value: 180 }),
            serial_rcdevice_uart: param("serial_rcdevice_uart", { group: "ports", scope: "master", default: 0, value: 3 }),
          },
          order: [...st.copterBoard.order, "vtx_band", "camera_control_mode", "camera_control_key_delay", "serial_rcdevice_uart"],
        },
      })),
    );
    sent.length = 0;
    render(<CopterView />);
    tab("Видео");
    expect(sent).toContain("camera");
    const card = screen.getByTestId("camera-card");
    expect(card.textContent).toContain("UART3");
    act(() => useApp.setState((st) => ({ copterBoard: applyMessage(st.copterBoard, "camera", { cc: true, key: "NONE", uart: true, state: "READY", ver: 1, features: 0x0b, menu: false }) })));
    expect(screen.getByRole("img", { name: "Напряжение кнопок" }).textContent).toContain("ENTER");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "LEFT" })));
    expect(sent[sent.length - 1]).toBe("camera key LEFT");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Питание / запись" })));
    expect(sent[sent.length - 1]).toBe("camera power");
    expect(screen.queryByRole("button", { name: "Режим" })).toBeNull();   // камера не умеет
    expect(screen.getByRole("img", { name: "Закрыть меню" })).toBeTruthy();   // 5 кнопок — жесты меню
    // настройки камеры — своей карточкой, не в общем списке
    expect(screen.getByText("Настройки камеры")).toBeTruthy();
    act(() => useApp.setState((st) => ({ copterBoard: applyMessage(st.copterBoard, "error", { cmd: "camera", error: "camera: только без ARM" }) })));
    expect(card.textContent).toContain("только без ARM");
  });

  it("приёмник: каналы по порядку AETR и смена порядка", () => {
    render(<CopterView />);
    tab("Приёмник");
    expect(screen.getByText("Газ (T)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "TAER" }));
    expect(sent).toContain("map TAER1234");
  });

  it("приёмник: Spektrum с порядком AETR — подсказка и кнопка TAER1234", () => {
    render(<CopterView />);
    tab("Приёмник");
    expect(screen.queryByText(/нужен порядок TAER/)).toBeNull();
    act(() => useApp.setState((st) => ({ copterBoard: { ...st.copterBoard, params: { ...st.copterBoard.params, serialrx_provider: { ...st.copterBoard.params.serialrx_provider, value: "SPEK2048" } } } })));
    expect(screen.getByText(/нужен порядок TAER/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Поставить TAER1234" }));
    expect(sent).toContain("map TAER1234");
  });

  it("приёмник: связь LQ и RSSI полосами, ниже порога — жёлтая", () => {
    useApp.setState({ clive: live({ lq: 60, rssi: 50, rssisrc: "protocol", dbm: -65 }) });
    render(<CopterView />);
    tab("Приёмник");
    expect(screen.getByText("Связь с пультом")).toBeTruthy();
    expect(screen.getByText("-65 dBm")).toBeTruthy();
    expect(screen.getByText("RSSI: от приёмника (CRSF, dBm)")).toBeTruthy();
    expect(document.querySelectorAll(".link-low")).toHaveLength(1);   // LQ 60 < 80
  });

  it("приёмник: настройка с пульта — шаги, экран пульта, поиск карты", async () => {
    render(<CopterView />);
    tab("Приёмник");
    expect(screen.getByText("Настройка с пульта")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Экран пульта: SYS → Tools → Betaflight setup" })).toBeTruthy();
    expect(document.querySelectorAll(".radio-steps li.ok")).toHaveLength(2);   // CRSF; телеметрия по умолчанию
    fireEvent.click(screen.getByRole("button", { name: /Скачать на SD пульта/ }));
    expect(await screen.findByText(/Карта пульта не найдена/)).toBeTruthy();
  });

  it("приёмник: свой скрипт OpenPlane — из исходников прошивки, без них кнопка неактивна", async () => {
    const settings = useApp.getState().settings;
    useApp.setState({ settings: { ...settings, firmwareSource: undefined } });
    const { unmount } = render(<CopterView />);
    tab("Приёмник");
    expect((screen.getByRole("button", { name: /Скрипт OpenPlane на SD/ }) as HTMLButtonElement).disabled).toBe(true);
    unmount();
    useApp.setState({ settings: { ...settings, firmwareSource: "C:/src/plane" } });
    render(<CopterView />);
    tab("Приёмник");
    const btn = screen.getByRole("button", { name: /Скрипт OpenPlane на SD/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(await screen.findByText(/Карта пульта не найдена/)).toBeTruthy();
    useApp.setState({ settings });
  });

  it("без платы вкладки просят подключить коптер", () => {
    useApp.setState({ link: { port: null, state: "idle", attemptAt: 0 } });
    render(<CopterView />);
    tab("Расходы");
    expect(screen.getByText("Коптер не подключён")).toBeTruthy();
  });

  it("PID и фильтры: ползунки Betaflight с запасом устойчивости", () => {
    withSliders();
    render(<CopterView />);
    tab("PID");
    expect(screen.getByText("Ползунки PID")).toBeTruthy();
    expect(screen.getByText("simplified_d_gain")).toBeTruthy();   // имя BF — мелко
    const d = screen.getByRole("slider", { name: "Демпфирование: D" });
    fireEvent.change(d, { target: { value: "130" } });
    fireEvent.keyUp(d);
    expect(sent).toContain("set simplified_d_gain 130");
    tab("Фильтры");
    expect(screen.getByRole("slider", { name: "Фильтр гироскопа" })).toBeTruthy();
    expect(screen.getByText("11.6 дБ")).toBeTruthy();
  });

  it("фильтры: АЧХ из настроек, газ двигает динамический срез, списки гироскопа и D", () => {
    const TYPES = ["PT1", "BIQUAD", "PT2", "PT3"];
    const fp = (name: string, value: number | string) =>
      param(name, { group: "filters", scope: name.startsWith("dterm") ? "pid" : "master", type: typeof value === "string" ? "enum" : "int", options: typeof value === "string" ? TYPES : undefined, min: 0, max: 1000, value, default: value });
    const vals: [string, number | string][] = [
      ["gyro_lpf1_type", "PT1"], ["gyro_lpf1_static_hz", 250], ["gyro_lpf1_dyn_min_hz", 250], ["gyro_lpf1_dyn_max_hz", 450], ["gyro_lpf1_dyn_expo", 5],
      ["gyro_lpf2_type", "PT1"], ["gyro_lpf2_static_hz", 450], ["gyro_notch1_hz", 0], ["gyro_notch1_cutoff", 0], ["gyro_notch2_hz", 0], ["gyro_notch2_cutoff", 0],
      ["dterm_lpf1_type", "PT1"], ["dterm_lpf1_static_hz", 75], ["dterm_lpf1_dyn_min_hz", 75], ["dterm_lpf1_dyn_max_hz", 150], ["dterm_lpf1_dyn_expo", 5],
      ["dterm_lpf2_type", "PT1"], ["dterm_lpf2_static_hz", 150], ["dterm_notch_hz", 0], ["dterm_notch_cutoff", 0],
    ];
    act(() =>
      useApp.setState((st) => ({
        copterBoard: dumpedBoard([...st.copterBoard.order.map((n) => st.copterBoard.params[n]), ...vals.map(([n, v]) => fp(n, v))]),
      })),
    );
    render(<CopterView />);
    tab("Фильтры");
    const chart = screen.getByTestId("filter-chart");
    expect(chart.querySelectorAll(".filter-curve")).toHaveLength(2);
    expect(screen.getByText(/Гироскоп: срез 3\d\d Гц/)).toBeTruthy();
    fireEvent.change(chart.querySelector("input[type=range]")!, { target: { value: "0" } });
    expect(screen.getByText(/Гироскоп: срез 250 Гц/)).toBeTruthy();
    expect(screen.getByText(/D: срез 75 Гц/)).toBeTruthy();
    // 071: ФЧХ — та же пара кривых, ось в градусах
    fireEvent.click(within(chart).getByText("Запаздывает"));
    expect(chart.querySelectorAll(".filter-curve")).toHaveLength(2);
    expect(within(chart).getByText("90°")).toBeTruthy();
    // запаса без модели с платы нет; с моделью — по трём осям, ниже срез гироскопа — меньше запас
    expect(screen.queryByTestId("loop-margins")).toBeNull();
    const model = { loop: 1000, tau: 0.0315, delay: 0.0024, iy: 0, ax: [[148166, 1601.45, 9263.84, 14.196, 4.724], [148166, 1505.36, 9263.84, 14.196, 4.724], [19214, 687.8, 1429.26, 0, 36.431]] as [number, number, number, number, number][] };
    act(() => useApp.setState((st) => ({ copterBoard: { ...st.copterBoard, header: { ...st.copterBoard.header!, margin: { gm: 8.6, pm: 28, hz: 15.5, min: 6, model } } } })));
    const pm = () => Number(screen.getByTestId("loop-margin-roll").querySelector(".mono")!.textContent!.split("°")[0]);
    expect(screen.getByTestId("loop-margins").querySelectorAll(".loop-margin")).toHaveLength(3);
    const before = pm();
    act(() => useApp.setState((st) => ({ copterBoard: { ...st.copterBoard, params: { ...st.copterBoard.params, gyro_lpf1_static_hz: { ...st.copterBoard.params.gyro_lpf1_static_hz, value: 40 }, gyro_lpf1_dyn_min_hz: { ...st.copterBoard.params.gyro_lpf1_dyn_min_hz, value: 0 } } } })));
    expect(pm()).toBeLessThan(before);
  });

  it("фильтры: живой спектр гироскопа и метки режекторов (060–063)", () => {
    render(<CopterView />);
    tab("Фильтры");
    expect(within(screen.getByTestId("spectrum-chart")).getByText(/Нет живых данных/)).toBeTruthy();
    const db = Array.from({ length: 32 }, (_, k) => (k === 12 ? 50 : 10));
    act(() => useApp.setState({ clive: live({ spec: { bw: 15.625, db, dn: [[188], [188], []], rpm: [150, 152, 149, 151], src: "dshot" } }) }));
    const chart = screen.getByTestId("spectrum-chart");
    expect(chart.querySelectorAll(".spectrum-bar")).toHaveLength(31);
    expect(chart.querySelectorAll(".spectrum-bar.peak")).toHaveLength(1);
    expect(chart.querySelectorAll(".spectrum-notch.dyn")).toHaveLength(1);
    expect(chart.querySelectorAll(".spectrum-notch.rpm").length).toBeGreaterThan(4);
    expect(within(chart).getByText(/Динамические: 188 Гц/)).toBeTruthy();
    expect(within(chart).getByText(/Обороты по DShot, моторы: 150, 152, 149, 151 Гц/)).toBeTruthy();
    expect(within(chart).queryByTestId("rpm-model-correction")).toBeNull();   // старая прошивка — без ms
    act(() => useApp.setState({ clive: live({ spec: { bw: 15.625, db, dn: [[], [], []], rpm: [150, 152, 149, 151], src: "dshot", ms: 0.94 } }) }));
    expect(within(screen.getByTestId("spectrum-chart")).getByTestId("rpm-model-correction").textContent).toMatch(/-6 %/);
    act(() => useApp.setState({ clive: live({ spec: { bw: 15.625, db, dn: [[], [], []], rpm: [150], src: "model", ms: 1.01 } }) }));
    expect(within(screen.getByTestId("spectrum-chart")).queryByTestId("rpm-model-correction")).toBeNull();   // меньше 2 % — не шумим
  });

  it("расходы: кривая и максимум по оси", () => {
    render(<CopterView />);
    tab("Расходы");
    expect(screen.getByText(/до 670 °\/с/)).toBeTruthy();
  });

  it("расходы: стик пульта — точка на кривой и скорость модели; без пульта — виртуальный стик", () => {
    act(() => useApp.setState({ clive: live({ ch: [2000, 1500, 1000, 1500, 1900, 1000, 1000, 1000, 1500, 1500, 1500, 1500] }), cliveAt: Date.now() }));
    render(<CopterView />);
    tab("Расходы");
    const spin = screen.getByTestId("rates-spin");
    expect(within(spin).getByText(/670 °\/с · оборот за 0\.54 с/)).toBeTruthy();   // крен до упора
    const dot = screen.getByTestId("stick-dot-roll");
    expect(Number(dot.getAttribute("cx"))).toBe(360);
    expect(within(spin).getByText(/Двигайте стики пульта/)).toBeTruthy();
    cleanup();

    act(() => useApp.setState({ clive: live({ rx: "lost" }) }));
    render(<CopterView />);
    tab("Расходы");
    const pad = screen.getByRole("slider", { name: "Крен и тангаж" });
    pad.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(pad, { clientX: 75, clientY: 50, pointerId: 1 });
    expect(Number(screen.getByTestId("stick-dot-roll").getAttribute("cx"))).toBe(180);   // полстика
    fireEvent.pointerUp(pad, { pointerId: 1 });
    expect(Number(screen.getByTestId("stick-dot-roll").getAttribute("cx"))).toBe(0);   // пружина в центр
  });

  it("расходы: смена формулы пересчитывает числа, кривая газа", async () => {
    const r = (name: string, value: number | string, extra: Parameters<typeof param>[1] = {}) =>
      param(name, { group: "rates", scope: "rate", default: value, value, min: 0, max: 255, ...extra });
    act(() =>
      useApp.setState((st) => ({
        copterBoard: dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
          r("rates_type", "ACTUAL", { type: "enum", options: ["BETAFLIGHT", "RACEFLIGHT", "KISS", "ACTUAL", "QUICK"] }),
          r("roll_rate_limit", 1998, { min: 200, max: 1998 }),
          r("thr_mid", 50, { max: 100 }),
          r("thr_expo", 0, { max: 100 }),
        ]),
      })),
    );
    render(<CopterView />);
    tab("Расходы");
    expect(screen.getByText("Потолок")).toBeTruthy();
    expect(screen.getByTestId("throttle-chart")).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("rates-type")).getByRole("button", { name: "Betaflight" }));
    await waitFor(() => expect(sent).toContain("set rates_type BETAFLIGHT"));
    await waitFor(() => expect(sent.some((c) => c.startsWith("set roll_expo "))).toBe(true));
    expect(sent.some((c) => c.startsWith("set roll_rc_rate "))).toBe(true);
  });

  it("OSD: галочка показывает элемент, перетаскивание ставит позицию BF", () => {
    act(() =>
      useApp.setState((st) => ({
        copterBoard: dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
          param("osd_vbat_pos", { group: "osd", scope: "master", default: 2433, value: 2433, min: 0, max: 16383 }),
          param("osd_throttle_pos", { group: "osd", scope: "master", default: 65, value: 65, min: 0, max: 16383 }),
          param("osd_stat_max_alt", { type: "enum", group: "osd", scope: "master", options: ["OFF", "ON"], default: "ON", value: "ON" }),
        ]),
      })),
    );
    render(<CopterView />);
    tab("OSD");
    expect(screen.getByText("Статистика после посадки")).toBeTruthy();
    // газ спрятан (65 = x1 y2 без 0x0800) — включили
    fireEvent.click(screen.getAllByRole("checkbox")[1]);
    expect(sent).toContain("set osd_throttle_pos 2113");
    // батарея: x1 y12 → тащим на x10 y1 (экран 300×160: клетка 10×10)
    const scr = document.querySelector(".osd-screen") as HTMLElement;
    scr.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 160, right: 300, bottom: 160, x: 0, y: 0, toJSON: () => ({}) });
    const vbat = screen.getByTitle("Напряжение батареи");
    fireEvent.pointerDown(vbat, { clientX: 15, clientY: 125, pointerId: 1 });
    fireEvent.pointerMove(scr, { clientX: 105, clientY: 15, pointerId: 1 });
    fireEvent.pointerUp(scr, { clientX: 105, clientY: 15, pointerId: 1 });
    expect(sent).toContain("set osd_vbat_pos 2090");
  });

  it("OSD: горизонт — 9 знаков вокруг середины, у края не выезжает за экран", () => {
    act(() =>
      useApp.setState((st) => ({
        copterBoard: dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
          param("osd_ah_pos", { group: "osd", scope: "master", default: 206, value: 206 | 0x0800, min: 0, max: 16383 }),
          param("osd_esc_rpm_pos", { group: "osd", scope: "master", default: 161, value: 161 | 0x0800, min: 0, max: 16383 }),
        ]),
      })),
    );
    render(<CopterView />);
    tab("OSD");
    const ah = screen.getByTitle("Искусственный горизонт");
    expect(ah.querySelectorAll("span.ah")).toHaveLength(9);
    expect(ah.style.left).toBe(`${(10 / 30) * 100}%`);   // середина 14 → левый край 10
    expect(screen.getByTitle("Обороты моторов").style.gridTemplateRows).toBe("repeat(4, 1fr)");
    // тащим середину к левому краю — встаёт на x4 (линия целиком на экране)
    const scr = document.querySelector(".osd-screen") as HTMLElement;
    scr.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 160, right: 300, bottom: 160, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(ah, { clientX: 145, clientY: 65, pointerId: 1 });
    fireEvent.pointerMove(scr, { clientX: 5, clientY: 65, pointerId: 1 });
    fireEvent.pointerUp(scr, { clientX: 5, clientY: 65, pointerId: 1 });
    expect(sent).toContain(`set osd_ah_pos ${4 + 32 * 6 + 0x0800}`);
  });

  it("OSD: видеосистема шлёт настройки, экран очков 53 × 20 и «Разложить по экрану»", async () => {
    act(() =>
      useApp.setState((st) => ({
        copterBoard: dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
          param("osd_vbat_pos", { group: "osd", scope: "master", default: 2433, value: 2433, min: 0, max: 16383 }),
          param("osd_tim_2_pos", { group: "osd", scope: "master", default: 2454, value: 2454, min: 0, max: 16383 }),
          param("osd_displayport_device", { type: "enum", group: "osd", scope: "master", options: ["NONE", "AUTO", "MAX7456", "MSP"], default: "AUTO", value: "AUTO" }),
          param("vcd_video_system", { type: "enum", group: "osd", scope: "master", options: ["AUTO", "PAL", "NTSC", "HD"], default: "AUTO", value: "AUTO" }),
          param("osd_canvas_width", { group: "osd", scope: "master", min: 30, max: 60, default: 53, value: 53 }),
          param("osd_canvas_height", { group: "osd", scope: "master", min: 13, max: 22, default: 20, value: 20 }),
        ]),
        clive: live({ osd: { chip: false, msp: false, c: 30, r: 16, hd: false, port: true, dev: false, devc: false, vtx: false, req: 0 } }),
      })),
    );
    render(<CopterView />);
    tab("OSD");
    const card = screen.getByTestId("osd-output-card");
    // по умолчанию — «Сам разберётся»: очков на проводе ещё нет
    expect(within(card).getByText("Сам разберётся").closest("button")?.className).toContain("selected");
    expect(within(card).getByText(/Ждём очки/)).toBeTruthy();
    expect(screen.getByText("Вывод: тонкая настройка")).toBeTruthy();
    // аналоговый экран: переключатель PAL / NTSC на месте
    expect(screen.queryByTestId("osd-canvas-size")).toBeNull();

    // выбрали HDZero — устройство MSP, HD и её размер; экран в редакторе сразу 50 × 18
    fireEvent.click(within(card).getByText("HDZero"));
    await waitFor(() => expect(sent).toEqual(expect.arrayContaining(["set osd_displayport_device MSP", "set vcd_video_system HD", "set osd_canvas_width 50", "set osd_canvas_height 18"])));
    await waitFor(() => expect(screen.getByTestId("osd-canvas-size").textContent).toContain("Экран 50 × 18"));
    expect(screen.getByTestId("osd-canvas-size").textContent).toContain("размер из настроек");
    expect(within(card).getByText("HDZero").closest("button")?.className).toContain("selected");
    expect(screen.getByTestId("osd-wiring-digital")).toBeTruthy();

    // очки объявились и сообщили свой экран 53 × 20 — он главнее настроек
    act(() => useApp.setState({ clive: live({ osd: { chip: false, msp: true, c: 53, r: 20, hd: true, port: true, dev: true, devc: true, vtx: true, req: 12 } }) }));
    expect(screen.getByTestId("osd-canvas-size").textContent).toContain("Экран 53 × 20");
    expect(screen.getByTestId("osd-canvas-size").textContent).toContain("размер сообщили очки");
    expect(within(card).getByText("Очки на связи: экран 53 × 20 — размер они сообщили сами.")).toBeTruthy();
    expect(within(card).getByText(/Видеопередатчик берёт канал и мощность у полётника/)).toBeTruthy();
    const scr = document.querySelector(".osd-screen") as HTMLElement;
    expect(scr.style.getPropertyValue("--cols")).toBe("53");

    // раскладка аналоговая (левый верхний угол большого экрана) — разложить: углы остаются углами
    expect(screen.getByText("Раскладка сделана под экран 30 × 13, а сейчас экран 53 × 20.")).toBeTruthy();
    fireEvent.click(screen.getByText("Разложить по экрану"));
    await waitFor(() => expect(sent).toEqual(expect.arrayContaining(["set osd_vbat_pos 2657", "set osd_tim_2_pos 3693"])));   // x1 y19 и x45 y19
  });

  it("OSD: меню в очках — тренажёр стрелками, на плату ничего не уходит", () => {
    render(<CopterView />);
    tab("OSD");
    const card = screen.getByTestId("osd-menu-card");
    const scr = card.querySelector(".cms-screen") as HTMLElement;
    expect(scr.querySelector(".cms-row")?.textContent?.trim()).toBe("MENU");
    const before = sent.length;
    fireEvent.keyDown(scr, { key: "ArrowDown" });
    fireEvent.keyDown(scr, { key: "ArrowRight" });
    expect(scr.querySelector(".cms-row")?.textContent?.trim()).toBe("PID  PROFILE 1");
    fireEvent.keyDown(scr, { key: "ArrowRight" });
    expect(screen.getByText(/p_roll \d+ → \d+ — на плату не отправлено/)).toBeTruthy();
    fireEvent.keyDown(scr, { key: "Escape" });
    fireEvent.keyDown(scr, { key: "Escape" });
    expect(screen.getByText("В очках: изменения отменены, меню закрыто.")).toBeTruthy();
    expect(sent.length).toBe(before);
  });

  it("GPS: этап возврата из @live, схема по живому расстоянию, подсказка выбрать GPS-RESCUE", () => {
    useApp.setState({ clive: live({ alt: 25, gps: { fix: true, sats: 14, lat: 0, lon: 0, spd: 7, home: 240, dir: 15 }, rescue: "FLY_HOME" }) });
    render(<CopterView />);
    tab("GPS");
    expect(screen.getByText("летит домой")).toBeTruthy();
    expect(screen.getByText(/240 м до дома/)).toBeTruthy();
    expect(screen.getByText(/failsafe_procedure = AUTO-LAND/)).toBeTruthy();
    expect(document.querySelector(".rescue-path")?.getAttribute("d")).toMatch(/^M40\.0,/);
  });

  it("GPS (P17): «Хватит ли домой» — запас из @live rth, RTH NOW, упор по просадке", () => {
    useApp.setState({ clive: live({ gps: { fix: true, sats: 14, lat: 0, lon: 0, spd: 7, home: 600, dir: 15 } }) });
    const { unmount } = render(<CopterView />);
    tab("GPS");
    const card = () => screen.getByTestId("rth-budget");
    expect(card().textContent).toMatch(/датчик тока и 5 с полёта/);
    unmount();
    useApp.setState({ clive: live({ gps: { fix: true, sats: 14, lat: 0, lon: 0, spd: 7, home: 600, dir: 15 }, rth: ["TURN", -40, 100, 610, 6.2, "V", 3.42] }) });
    render(<CopterView />);
    tab("GPS");
    expect(card().querySelector(".rth-reserve")?.textContent).toBe("-00:40");
    expect(card().textContent).toMatch(/пора домой \(RTH NOW\)/);
    expect(card().textContent).toMatch(/100 с, 610 мА·ч, 6\.2 м\/с по земле/);
    expect(card().textContent).toMatch(/vbat_min_cell_voltage/);
    expect(card().textContent).toMatch(/3\.42 В под нагрузкой/);
  });

  it("GPS (137): карта — дом в центре, путь из @live, линия возврата, геозабор", () => {
    withGeofence("ON");
    render(<CopterView />);
    tab("GPS");
    expect(within(screen.getByTestId("home-map")).getByText("дома ещё нет")).toBeTruthy();
    const g = (n: number, e: number) => ({ fix: true, sats: 14, lat: 55.75, lon: 37.62, spd: 7, home: Math.hypot(n, e), dir: 0, n, e });
    for (let i = 0; i <= 20; ++i) act(() => useApp.setState({ clive: live({ t: 100 + i, state: "ARMED", arm: true, alt: 30, gps: g(5 * i, 2 * i) }) }));
    expect(screen.queryByText("дома ещё нет")).toBeNull();
    expect(screen.getByTestId("home-map-path").getAttribute("d")!.split("L").length).toBe(22);
    expect(screen.getByTestId("home-map-copter")).toBeTruthy();
    expect(screen.getByTestId("home-map-fence")).toBeTruthy();
    expect(screen.queryByTestId("home-map-rescue")).toBeNull();
    act(() => useApp.setState({ clive: live({ t: 200, state: "FAILSAFE", arm: true, alt: 30, rescue: "FLY_HOME", gps: g(100, 40) }) }));
    expect(screen.getByTestId("home-map-rescue")).toBeTruthy();
  });

  it("PID (044): ступенька на модели с платы по трём осям; без модели — карточки нет", () => {
    render(<CopterView />);
    tab("PID");
    expect(screen.queryByTestId("pid-step")).toBeNull();   // старая прошивка: margin без model
    const model = { loop: 1000, tau: 0.0315, delay: 0.0024, iy: 0, ax: [[148166, 1601.45, 9263.84, 14.196, 4.724], [148166, 1505.36, 9263.84, 14.196, 4.724], [19214, 687.8, 1429.26, 0, 36.431]] as [number, number, number, number, number][] };
    act(() => useApp.setState((st) => ({ copterBoard: { ...st.copterBoard, header: { ...st.copterBoard.header!, margin: { gm: 8.6, pm: 28, hz: 15.5, min: 6, model } } } })));
    const card = screen.getByTestId("pid-step");
    expect(card.querySelectorAll("path.tune-line").length).toBe(3);
    expect(within(card).getByText(/Крен/)).toBeTruthy();
    expect(screen.getByTestId("pid-step-roll").textContent).toBe("быстро и без раскачки");
    // P крена вчетверо больше — плата прислала новую модель, картинка говорит «перелёт» или «раскачка»
    const hot = { ...model, ax: [[148166, 6405.8, 9263.84, 0, 4.724], model.ax[1], model.ax[2]] as [number, number, number, number, number][] };
    act(() => useApp.setState((st) => ({ copterBoard: { ...st.copterBoard, header: { ...st.copterBoard.header!, margin: { gm: 2, pm: 10, hz: 40, min: 6, model: hot } } } })));
    expect(screen.getByTestId("pid-step-roll").textContent).not.toBe("быстро и без раскачки");
  });
});

describe("память настроек", () => {
  it("«Прочее»: занято N из M и цвет по заполнению", async () => {
    const { FlashCard } = await import("../copter/MiscTabs");
    const { container } = render(<FlashCard flash={[7800, 8192]} />);
    expect(screen.getByText("7.6 из 8.0 КБ")).toBeTruthy();
    expect(container.querySelector(".margin-bar.bad")).toBeTruthy();
  });
});

describe("что подключено (P03) и перегрузка по току (P04)", () => {
  const build = () => {
    const m = (name: string, value: number | string, patch: Partial<Parameters<typeof param>[1]> = {}) =>
      param(name, { group: "copter", scope: "master", from: "build", min: 0, max: 100000, default: value, value, ...patch });
    return [
      m("copter_mass_g", 680),
      m("copter_wheelbase_mm", 225),
      m("prop_diameter_in", 5.1, { type: "float" }),
      m("prop_pitch_in", 4.3, { type: "float" }),
      m("prop_blades", 3),
      m("motor_stator_mm", 22, { type: "float" }),
      m("motor_height_mm", 7, { type: "float" }),
      m("motor_kv", 1950),
      m("battery_cells", 6),
      m("battery_mah", 1300),
      m("battery_chemistry", "LIPO", { type: "enum", options: ["LIPO", "LIHV", "LIION"] }),
      m("battery_c_rating", 0, { from: "table" }),
      m("esc_current_a", 0, { from: "table" }),
      m("esc_burst_current_a", 0, { from: "table" }),
      m("current_limit_a", 0, { from: "table", group: "power" }),
    ];
  };

  beforeEach(() => {
    sent.length = 0;
    connect();
    useApp.setState({ copterBoard: dumpedBoard(build()) });
  });
  afterEach(cleanup);

  it("выбор из каталога уходит на плату, итог считает тягу и висение; регулятор 20 А — «сгорит»", async () => {
    render(<CopterView />);
    tab("Что подключено");
    expect(screen.getByText("Что из этого выходит")).toBeTruthy();
    expect(screen.getByText("Тяговооружённость")).toBeTruthy();
    expect(screen.getByText("Ток регулятора не задан — прошивка не следит за его перегрузкой.")).toBeTruthy();

    // мотор 2810 1300KV из каталога
    const cards = document.querySelectorAll(".parts-card");
    fireEvent.click(cards[0].querySelector("button")!);
    fireEvent.change(screen.getByPlaceholderText("Поиск: 2207, 7\", li-ion…"), { target: { value: "2810" } });
    await act(async () => fireEvent.click(screen.getByText("2810 1300KV")));
    expect(sent).toEqual(expect.arrayContaining(["set motor_stator_mm 28", "set motor_height_mm 10", "set motor_kv 1300"]));
    expect(useApp.getState().currentCopter()!.parts.motors).toBe("2810 1300KV");

    // регулятор 20 А на 5" 2207 — мало
    sent.length = 0;
    act(() =>
      useApp.setState(() => ({
        copterBoard: dumpedBoard(build().map((p) => (p.name === "esc_current_a" ? { ...p, value: 20 } : p.name === "esc_burst_current_a" ? { ...p, value: 25 } : p))),
      })),
    );
    expect(screen.getByText(/мотор тянет больше пикового тока регулятора — сгорит/)).toBeTruthy();

    // P04b: регуляторам 20 А × 4 — предел 80 А одной кнопкой
    await act(async () => fireEvent.click(screen.getByText("Ограничить до 80 А")));
    expect(sent).toContain("set current_limit_a 80");
  });

  it("ограничение тока задано — видно и снимается; CURRENT LIMIT в живых", async () => {
    useApp.setState({
      copterBoard: dumpedBoard(build().map((p) => (p.name === "current_limit_a" ? { ...p, value: 90 } : p))),
      clive: live({ amps: 95, mah: 300, ovl: "LIMIT", mma: 24 }),
      cliveAt: Date.now(),
    });
    render(<CopterView />);
    tab("Что подключено");
    expect(screen.getByText(/Ограничение тока: 90 А/)).toBeTruthy();
    expect(screen.getByText(/· CURRENT LIMIT/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByText("Без ограничения")));
    expect(sent).toContain("set current_limit_a 0");
  });

  it("батарея из каталога: химия в написании платы, C — в battery_c_rating", async () => {
    render(<CopterView />);
    tab("Что подключено");
    const cards = document.querySelectorAll(".parts-card");
    fireEvent.click(cards[2].querySelector("button")!);
    await act(async () => fireEvent.click(screen.getByText("6S1P 21700 Li-ion 4000 мА·ч")));
    expect(sent).toEqual(expect.arrayContaining(["set battery_chemistry LIION", "set battery_c_rating 10", "set battery_mah 4000"]));
  });

  it("«Питание»: перегрузка сейчас и наибольший ток на мотор за полёт", () => {
    useApp.setState({ clive: live({ amps: 160, mah: 300, ovl: "ESC", mma: 52.4 }), cliveAt: Date.now() });
    render(<CopterView />);
    tab("Питание");
    expect(screen.getByText(/ESC OVERLOAD ·/)).toBeTruthy();
    expect(screen.getByText(/до 52.4 А на мотор за полёт/)).toBeTruthy();
  });

  it("«Видео»: без ARM на полной мощности — напоминание и кнопка «Слабее без ARM» (P04b)", async () => {
    const lp = (value: string) =>
      param("vtx_low_power_disarm", { group: "vtx", scope: "master", type: "enum", options: ["OFF", "ON", "UNTIL_FIRST_ARM"], default: "OFF", value });
    useApp.setState({ copterBoard: dumpedBoard([...build(), lp("OFF")]) });
    render(<CopterView />);
    tab("Видео");
    await act(async () => fireEvent.click(screen.getByText("Слабее без ARM")));
    expect(sent).toContain("set vtx_low_power_disarm ON");
    act(() => useApp.setState({ copterBoard: dumpedBoard([...build(), lp("ON")]) }));
    expect(screen.queryByText("Слабее без ARM")).toBeNull();
  });
});

describe("автопилот: POS HOLD, ALT HOLD и компас (128, 130–132)", () => {
  const auto = (name: string, value: number | string, more = {}) =>
    param(name, { group: "autopilot", scope: "master", default: value, value, min: 0, max: 200, from: "table", ...more });
  const magNum = (name: string, value: number, min: number, max: number) => param(name, { group: "gps", scope: "master", default: value, value, min, max, from: "table" });
  const magParams = () => [
    magNum("mag_zero_x", 0, -30000, 30000),
    magNum("mag_zero_y", 0, -30000, 30000),
    magNum("mag_zero_z", 0, -30000, 30000),
    magNum("mag_scale_x", 1000, 500, 2000),
    magNum("mag_scale_y", 1000, 500, 2000),
    magNum("mag_scale_z", 1000, 500, 2000),
    param("align_mag", { group: "gps", scope: "master", type: "enum", options: ["DEFAULT", "CW0", "CW90", "CW180", "CW270", "CW0FLIP", "CW90FLIP", "CW180FLIP", "CW270FLIP"], default: "DEFAULT", value: "DEFAULT", from: "table" }),
    param("mag_declination", { group: "gps", scope: "master", default: 0, value: 0, min: -1800, max: 1800, units: "0.1°", from: "table" }),
    param("mag_declination_auto", { group: "gps", scope: "master", type: "enum", options: ["OFF", "ON"], default: "ON", value: "ON", from: "table" }),
  ];
  const withAutopilot = () =>
    act(() =>
      useApp.setState((st) => ({
        copterBoard: dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
          auto("alt_hold_adjust_rate", 50, { min: 5 }),
          auto("alt_hold_deadband", 20, { min: 5, max: 50 }),
          auto("pos_hold_adjust_rate", 50, { min: 5 }),
          auto("pos_hold_deadband", 5, { max: 50 }),
          auto("pos_hold_without_mag", "OFF", { type: "enum", options: ["OFF", "ON"] }),
          auto("autopilot_max_angle", 50, { min: 10, max: 70 }),
          auto("autopilot_position_p", 30),
          auto("autopilot_throttle_max", 1700, { min: 1400, max: 2000 }),
          ...magParams(),
        ]),
      })),
    );

  beforeEach(() => {
    sent.length = 0;
    connect();
    useApp.setState({ settings: { copterMode: "pro" } });
  });
  afterEach(cleanup);

  it("«Автопилот»: картинка дрейфа по живым кадрам, чего не хватает, ползунок шлёт set", async () => {
    withAutopilot();
    const gps = { fix: true, sats: 14, lat: 55.75, lon: 37.61, spd: 0, home: 3, dir: 10 };
    const mag = { raw: [20, 0, -45] as [number, number, number], f: 49, cal: true, ok: true, bad: false };
    act(() => useApp.setState({ clive: live({ t: 1000, arm: true, mode: "POS_HOLD", gps, mag, hsrc: "MAG", pos: { n: 3.3, e: 1.4, vn: 0.2, ve: 0, hold: "HOLD", tn: 3, te: 1 } }), cliveAt: Date.now() }));
    render(<CopterView />);
    tab("Автопилот");
    expect(screen.getByTestId("drift-phase").textContent).toBe("держит точку");
    expect(screen.getByTestId("drift-now").textContent).toMatch(/^0\.50 м/);
    expect(screen.getByTestId("drift-copter")).toBeTruthy();
    expect(screen.getByText(/90° · компас/)).toBeTruthy();
    expect(screen.queryByTestId("drift-missing")).toBeNull();
    // новые кадры — новые точки следа
    act(() => useApp.setState({ clive: live({ t: 1300, arm: true, mode: "POS_HOLD", gps, mag, hsrc: "MAG", pos: { n: 3.9, e: 1, vn: 0, ve: 0, hold: "HOLD", tn: 3, te: 1 } }) }));
    expect(screen.getByTestId("drift-now").textContent).toMatch(/^0\.90 м, наибольший 0\.90 м/);
    expect(document.querySelectorAll(".drift-point").length).toBe(2);
    // GPS пропал: прошивка говорит, почему не держит
    act(() => useApp.setState({ clive: live({ t: 1600, arm: true, mode: "ALT_HOLD", mag, posfail: "NO_GPS" }) }));
    expect(screen.getByTestId("drift-phase").textContent).toBe("не держит");
    expect(screen.getByText(/нет годного GPS/)).toBeTruthy();
    // на столе: компас не откалиброван — POS HOLD не возьмётся
    act(() => useApp.setState({ clive: live({ t: 1900, gps, mag: { ...mag, cal: false, ok: false } }) }));
    expect(screen.getByTestId("drift-missing").textContent).toMatch(/компас не откалиброван/);
    // стик газа по alt_hold_*
    expect(screen.getByTestId("thr-hold-text").textContent).toBe("центр ±10 % — держит высоту");
    expect(screen.getByText("до упора вверх — набор 5.0 м/с")).toBeTruthy();
    // ползунок
    const slider = screen.getByLabelText("Наибольший наклон");
    fireEvent.change(slider, { target: { value: "35" } });
    await act(async () => fireEvent.pointerUp(slider));
    expect(sent).toContain("set autopilot_max_angle 35");
  });

  it("старая прошивка без удержания позиции — вкладка говорит обновить", () => {
    render(<CopterView />);
    tab("Автопилот");
    expect(screen.getByText(/прошивка без удержания позиции/)).toBeTruthy();
  });

  it("«Подготовка» → «Компас»: точки на сфере, расчёт и запись калибровки", async () => {
    withAutopilot();
    const { alignMag } = await import("../../core/magCal");
    // датчик стоит CW90, железо рядом сдвигает поле на (12, −7, 4) мкТл
    const frame = (t: number, att: [number, number, number]) => {
      const d = Math.PI / 180;
      const [cr, sr, cp, sp, cy, sy] = [Math.cos(att[0] * d), Math.sin(att[0] * d), Math.cos(att[1] * d), Math.sin(att[1] * d), Math.cos(att[2] * d), Math.sin(att[2] * d)];
      const x2 = cy * 20;
      const y1 = -sy * 20;
      const x = cp * x2 - sp * 45;
      const z1 = sp * x2 + cp * 45;
      const body: [number, number, number] = [x, -(cr * y1 + sr * z1), -(-sr * y1 + cr * z1)];
      // обратное к CW90 — три поворота по 90° (CW270)
      const s = alignMag("CW270", body);
      return live({ t, att, hdg: 0, mag: { raw: [s[0] + 12, s[1] - 7, s[2] + 4], f: 60, cal: false, ok: false, bad: false } });
    };
    act(() => useApp.setState({ clive: frame(1, [0, 0, 0]), cliveAt: Date.now() }));
    render(<CopterView />);
    tab("Подготовка");
    expect(screen.getByTestId("compass-state").textContent).toBe("не откалиброван");
    fireEvent.click(screen.getByText("Калибровать"));
    expect((screen.getByText("Готово — посчитать") as HTMLButtonElement).disabled).toBe(true);
    let t = 2;
    for (let roll = -180; roll < 180; roll += 30) {
      for (let pitch = -75; pitch <= 75; pitch += 25) {
        for (let yaw = 0; yaw < 360; yaw += 60) {
          const f = frame(t++, [roll, pitch, yaw]);
          // как связь: каждый кадр свежий (иначе на медленной машине CI кадры «устаревают» посреди сбора)
          act(() => useApp.setState({ clive: f, cliveAt: Date.now() }));
        }
      }
    }
    expect(screen.getByTestId("compass-progress").textContent).toMatch(/сфера покрыта на ([89]\d|100) %/);
    expect(screen.getByTestId("mag-sphere").querySelectorAll(".mag-dot").length).toBeGreaterThan(100);
    fireEvent.click(screen.getByText("Готово — посчитать"));
    expect(screen.getByTestId("compass-verdict").textContent).toBe("Отлично: точки легли на сферу.");
    expect(screen.getByTestId("compass-align").textContent).toBe("CW90");
    await act(async () => fireEvent.click(screen.getByText("Записать на плату")));
    expect(sent).toEqual(expect.arrayContaining(["set mag_zero_x 120", "set mag_zero_y -70", "set mag_zero_z 40", "set mag_scale_x 1000", "set align_mag CW90"]));
    expect(screen.getByText("Записано")).toBeTruthy();
  }, 30000);   // 432 кадра с отрисовкой: на macOS Intel в CI — 8–9 с

  it("«Компас»: склонение по GPS — значение из живого кадра, ручное — запасное", () => {
    withAutopilot();
    act(() => useApp.setState({ clive: live({ t: 5, hdg: 90, mag: { raw: [20, 0, -45], f: 49, cal: true, ok: true, bad: false, decl: 13.8, dgps: true } }), cliveAt: Date.now() }));
    render(<CopterView />);
    tab("Подготовка");
    expect(screen.getByTestId("compass-decl").textContent).toBe("+13.8° по GPS");
    expect(screen.getByText(/берётся, пока у коптера нет GPS/)).toBeTruthy();
    act(() => useApp.setState({ clive: live({ t: 6, hdg: 90, mag: { raw: [20, 0, -45], f: 49, cal: true, ok: true, bad: false, decl: -2, dgps: false } }), cliveAt: Date.now() }));
    expect(screen.getByTestId("compass-decl").textContent).toBe("-2.0° вручную");
  });

  it("компаса нет — карточка говорит, что делать", () => {
    withAutopilot();
    act(() => useApp.setState({ clive: live({ t: 5 }), cliveAt: Date.now() }));
    render(<CopterView />);
    tab("Подготовка");
    expect(screen.getByTestId("compass-state").textContent).toBe("не найден");
    expect(screen.getByText(/не отвечает — проверьте провода SDA\/SCL/)).toBeTruthy();
    expect(screen.queryByText("Калибровать")).toBeNull();
  });
});

describe("порты (P63)", () => {
  beforeEach(() => {
    sent.length = 0;
    connect();
  });
  afterEach(cleanup);

  function withPorts(uarts?: [number, number, number][], extra: ReturnType<typeof param>[] = []) {
    const port = (name: string, def: number) => param(name, { group: "ports", scope: "master", min: 0, max: 8, default: def, value: def, from: "table", profiles: undefined });
    act(() =>
      useApp.setState((st) => {
        const b = dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
          port("serial_rx_uart", 2),
          port("serial_gps_uart", 0),
          port("serial_msp_uart", 4),
          port("serial_esc_uart", 5),
          port("serial_vtx_uart", 0),
          ...extra,
        ]);
        return { copterBoard: { ...b, header: { ...b.header!, uarts } } };
      }),
    );
  }

  it("UART карточками; GPS на занятый MSP-порт — сначала освободить, потом занять; строки serial как в BF", async () => {
    withPorts([
      [1, 1, 1],
      [2, 1, 1],
      [4, 1, 1],
      [5, 1, 0],
    ]);
    render(<CopterView />);
    tab("Порты");
    const selects = screen.getAllByRole("combobox") as HTMLSelectElement[];
    expect(selects.map((s) => s.value)).toEqual(["", "rx", "msp", "esc"]);
    // у UART5 нет TX: SmartAudio не выбрать
    const vtxOnU5 = within(selects[3]).getByRole("option", { name: /SmartAudio/ }) as HTMLOptionElement;
    expect(vtxOnU5.disabled).toBe(true);
    expect(screen.getByText(/serial 1 64 115200 57600 0 115200/)).toBeTruthy();
    fireEvent.change(selects[2], { target: { value: "gps" } });
    await waitFor(() => expect(sent).toEqual(["set serial_msp_uart 0", "set serial_gps_uart 4"]));
  });

  it("телеметрия ESC (092): настройки провода — когда роль назначена", () => {
    const half = param("esc_sensor_halfduplex", { group: "ports", scope: "master", type: "enum", options: ["OFF", "ON"], default: "OFF", value: "OFF", from: "table", text: "halfduplex" });
    const offset = param("esc_sensor_current_offset", { group: "ports", scope: "master", min: 0, max: 16000, default: 0, value: 0, from: "table", text: "offset" });
    withPorts([[5, 1, 0]], [half, offset]);
    render(<CopterView />);
    tab("Порты");
    expect(screen.getByRole("heading", { name: "Телеметрия ESC" })).toBeTruthy();
    expect(screen.getByText(/current_meter = ESC/)).toBeTruthy();
    expect(screen.getAllByText(/esc_sensor_current_offset|offset/).length).toBeGreaterThan(0);
  });

  it("старая прошивка без списка UART — просит обновить", () => {
    withPorts(undefined);
    render(<CopterView />);
    tab("Порты");
    expect(screen.getByText(/не сообщает свои UART/)).toBeTruthy();
  });
});

describe("треки моторами (176c)", () => {
  beforeEach(() => {
    sent.length = 0;
    connect();
    act(() =>
      useApp.setState((st) => ({
        copterBoard: dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]),
          param("beeper_melody", { type: "string", group: "beeper", scope: "master", value: "", default: "", from: "table" }),
          param("beeper_melody_motors", { type: "enum", group: "beeper", scope: "master", options: ["OFF", "ON", "korobeiniki", "scale", "custom"], value: "OFF", default: "OFF", from: "table" }),
        ]),
      })),
    );
  });
  afterEach(cleanup);

  it("кнопка трека — music play, «Стоп моторам» — music off, предупреждение про винты", async () => {
    render(<CopterView />);
    tab("Пищалка");
    expect(screen.getByText(/только без винтов/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Коробейники" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Стоп моторам" })));
    expect(sent).toEqual(["music play korobeiniki", "music off"]);
    expect(screen.getByRole("button", { name: "Свой трек" })).toBeTruthy();
  });
});

describe("провод приёмника (117)", () => {
  beforeEach(() => {
    sent.length = 0;
    connect();
    const onOff = { type: "enum" as const, group: "rx", scope: "master" as const, options: ["OFF", "ON"], value: "OFF", default: "OFF", from: "table" as const };
    act(() =>
      useApp.setState((st) => ({
        copterBoard: dumpedBoard([
          ...st.copterBoard.order.map((n) => st.copterBoard.params[n]).filter((p) => p.name !== "serialrx_provider"),
          param("serialrx_provider", { type: "enum", group: "rx", scope: "master", options: ["IBUS", "SBUS", "CRSF", "GHST", "FPORT"], value: "FPORT", default: "IBUS", from: "table" }),
          param("serialrx_inverted", onOff),
          param("serialrx_halfduplex", onOff),
        ]),
      })),
    );
  });
  afterEach(cleanup);

  it("FPort на два провода — подсказка про один провод, переключатель шлёт set", async () => {
    render(<CopterView />);
    tab("Приёмник");
    const card = document.querySelector('[data-card="rx-wire"]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(within(card).getByText(/serialrx_halfduplex/)).toBeTruthy();
    expect(within(card).getByText(/инвертирован/)).toBeTruthy();
    const onButtons = within(card).getAllByRole("button", { name: "Вкл" });
    await act(async () => fireEvent.click(onButtons[1]));
    expect(sent).toContain("set serialrx_halfduplex ON");
  });

  it("Spektrum (115b): карточка привязки — спутнику импульсы, SRXL2 — команда", async () => {
    const withProvider = (value: string) =>
      act(() =>
        useApp.setState((st) => ({
          copterBoard: dumpedBoard([
            ...st.copterBoard.order.map((n) => st.copterBoard.params[n]).filter((p) => p.name !== "serialrx_provider" && p.name !== "spektrum_sat_bind"),
            param("serialrx_provider", { type: "enum", group: "rx", scope: "master", options: ["IBUS", "SBUS", "CRSF", "GHST", "FPORT", "SPEK1024", "SPEK2048", "SRXL2"], value, default: "IBUS", from: "table" }),
            param("spektrum_sat_bind", { type: "int", group: "rx", scope: "master", min: 0, max: 10, value: 0, default: 0, from: "table" }),
          ]),
        })),
      );
    render(<CopterView />);
    tab("Приёмник");
    expect(document.querySelector('[data-card="spektrum-bind"]')).toBeNull();   // FPort — не Spektrum
    withProvider("SPEK2048");
    let card = document.querySelector('[data-card="spektrum-bind"]') as HTMLElement;
    expect(within(card).getByText(/импульсами/)).toBeTruthy();
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "DSMX 11 мс" })));
    expect(sent).toContain("set spektrum_sat_bind 9");
    expect(within(card).getByText(/выключите питание полностью/)).toBeTruthy();
    withProvider("SRXL2");
    card = document.querySelector('[data-card="spektrum-bind"]') as HTMLElement;
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Привязать" })));
    expect(sent).toContain("set spektrum_sat_bind 1");
  });
});
