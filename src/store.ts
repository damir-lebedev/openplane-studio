// Состояние приложения: разделы, ангар, описание прошивки, платы на USB.

import { create } from "zustand";

import { api, AppInfo, CalibFlags, CopterLive, Device, errorText, FcInfo, Identity, inTauri, isMobile, isSimPort, LiveFrame, onBoardEvents, onUpdateProgress, ScanResult, Settings } from "./api";
import { applyMessage, CopterBoard, emptyBoard, ParamValue, setCommand } from "./core/copterParams";
import { blankCopter, copterFromKit, CopterProject, isCopter, newCopterId } from "./core/copter";
import { Proc, ProcKind, PROC_KEY, procLine, procStart } from "./core/live";
import { Manifest } from "./core/manifest";
import { switchLanguage, t } from "./i18n";
import { throttleLatest } from "./core/throttle";
import { appendFlight, sampleFromCopter, sampleFromPlane, TlmFlight, TlmRecorder } from "./core/tlmFlights";
import { findTemplate, fromTemplate } from "./core/templates";
import { checkOnStart, checkSourceOnStart, shouldOffer, shouldOfferSource, SourceState, UpdateState } from "./core/update";
import {
  blankProject,
  FULL_STEPS,
  importFromFirmware,
  newId,
  PlaneProject,
  SIMPLE_STEPS,
  stepIndex,
  StepId,
} from "./core/project";

export type Section = "hangar" | "board" | "copter" | "flights" | "live" | "blackbox" | "cargo" | "sim" | "settings";
export type Mode = "simple" | "full";

export interface PortInfo {
  identity: Identity | null;
  busy?: boolean;
  error?: string;
  at: number;
}

export interface FlashStep {
  id: string;
  title: string;
  status: "wait" | "run" | "ok" | "fail" | "skip";
  detail?: string;
}

export type FlashAction = "kill-monitor" | "bootloader" | "driver" | "retry";

export interface FlashState {
  planeId: string;
  /** прошивка коптера (planeId — id коптера) */
  vehicle?: "copter";
  running: boolean;
  steps: FlashStep[];
  progress: number | null;
  activity: string;
  log: string[];
  error?: { title: string; text: string; action?: FlashAction; holders?: { pid: number; name: string }[] };
  done?: { verified: boolean; text: string };
  /** калибровки на плате до и после прошивки: что пропало, чего нет */
  calib?: { before: CalibFlags | null; after: CalibFlags; lost: string[]; kept: string[]; missing: string[] };
}

export interface LinkInfo {
  port: string | null;
  state: "idle" | "connecting" | "open" | "error";
  error?: string;
  attemptAt: number;
  /** прошивка на плате живых данных не шлёт — старше приложения */
  noLive?: boolean;
}

export interface Toast {
  id: number;
  kind: "ok" | "info" | "warn" | "err";
  text: string;
}

interface AppState {
  ready: boolean;
  section: Section;
  info: AppInfo | null;
  settings: Settings;
  manifest: Manifest | null;
  manifestError: string | null;
  manifestLoading: boolean;
  planes: PlaneProject[];
  currentId: string | null;
  /** коптеры ангара — свой список: их проект и прошивка другие */
  copters: CopterProject[];
  copterId: string | null;
  step: StepId;
  mode: Mode;
  boardTab: "wizard" | "params";
  devices: Device[];
  ports: Record<string, PortInfo>;
  flash: FlashState | null;
  toasts: Toast[];
  focus: string[];
  link: LinkInfo;
  /** порт, от которого отключились вручную: сами не подключаемся, пока плату не переткнут */
  linkHold: string | null;
  live: LiveFrame | null;
  liveAt: number;
  /** живые кадры коптера (у них другие поля) */
  clive: CopterLive | null;
  cliveAt: number;
  /** настройки коптера на плате, что на связи */
  copterBoard: CopterBoard;
  /** MSP: прошивка на плате по портам (Betaflight узнаётся так) */
  fc: Record<string, FcInfo>;
  consoleLines: string[];
  /** сколько строк консоли пришло всего (consoleLines хранит последние) */
  consoleSeq: number;
  scan: ScanResult | null;
  scanAt: number;
  /** калибровка, запущенная из приложения или с пульта, — по тексту консоли */
  proc: Proc | null;
  boardPanel: boolean;
  /** анкета пилота открыта заново из «Настроек» (первый раз — сама, пока нет профиля) */
  onboarding: boolean;
  /** обновление приложения: проверка, загрузка, установка */
  update: UpdateState;
  /** исходники прошивки против GitHub (P60) */
  sourceUpdate: SourceState;

  init(): Promise<void>;
  setOnboarding(open: boolean): void;
  /** manual — по кнопке: показать и «у вас последняя», и ошибку */
  checkUpdate(manual: boolean): Promise<void>;
  downloadUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  /** «Позже» (до следующего запуска) или «Пропустить эту версию» */
  dismissUpdate(skip: boolean): Promise<void>;
  showUpdate(): void;
  /** P60: исходники прошивки отстали от GitHub? — при запуске, молча без сети */
  checkSource(): Promise<void>;
  /** скачать свежие исходники той же ссылки и перечитать описание прошивки */
  fetchSource(): Promise<void>;
  /** «Позже» (до следующего запуска) или «Пропустить» (этот коммит) */
  dismissSource(skip: boolean): Promise<void>;
  setSection(section: Section): void;
  saveSettings(patch: Partial<Settings>): Promise<void>;
  refreshInfo(): Promise<void>;
  reloadManifest(): Promise<void>;
  current(): PlaneProject | null;
  selectPlane(id: string | null): void;
  /** "import" — из прошивки как есть, "blank" — с нуля, "tpl:<id>" — по шаблону */
  createPlane(kind: string, name: string): PlaneProject | null;
  duplicatePlane(id: string): void;
  /** самолёт или коптер — папка в ангаре одна */
  removePlane(id: string): Promise<void>;
  updatePlane(update: (p: PlaneProject) => void): void;
  currentCopter(): CopterProject | null;
  selectCopter(id: string | null): void;
  /** kind: "blank" или "kit:<id>" (готовый набор, core/copter.ts) */
  createCopter(kind: string, name: string): CopterProject;
  updateCopter(id: string, update: (p: CopterProject) => void): void;
  /** Ctrl+Z / Ctrl+Y по правкам текущего самолёта */
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  setStep(step: StepId): void;
  nextStep(): void;
  prevStep(): void;
  setMode(mode: Mode): void;
  setBoardTab(tab: "wizard" | "params"): void;
  setFocus(parts: string[]): void;
  pollDevices(): Promise<void>;
  queryPort(port: string, stm32: boolean): Promise<void>;
  setFlash(update: (f: FlashState) => FlashState): void;
  startFlash(state: FlashState): void;
  closeFlash(): void;
  toast(kind: Toast["kind"], text: string): void;
  connect(port: string, stm32: boolean): Promise<void>;
  disconnect(manual?: boolean): Promise<void>;
  command(cmd: string): Promise<void>;
  sendRaw(text: string): Promise<void>;
  requestScan(): Promise<void>;
  startProc(kind: ProcKind): Promise<void>;
  clearProc(): void;
  setBoardPanel(open: boolean): void;
  /** все настройки коптера с платы ("params") */
  copterLoad(): Promise<void>;
  copterSet(name: string, value: ParamValue): Promise<void>;
  /** команда настроек как есть: aux …, map …, profile N, motor … */
  copterCommand(cmd: string): Promise<void>;
  copterSave(): Promise<void>;
  copterRevert(): Promise<void>;
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Отмена правок: по стопке на самолёт. Правки подряд быстрее UNDO_MERGE_MS
// (набор числа в поле) — один шаг.
const UNDO_LIMIT = 100;
/** Строк консоли в памяти: dump коптера (~2 тыс. строк) должен влезать целиком — для «В файл». */
export const CONSOLE_KEEP = 5000;
const UNDO_MERGE_MS = 700;
const undoStacks = new Map<string, PlaneProject[]>();
const redoStacks = new Map<string, PlaneProject[]>();
let lastEdit = { id: "", at: 0 };
let toastSeq = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
/** Живые кадры на телефоне — не чаще раза в столько мс (4 Гц: слабому Android хватает, P51). */
export const LIVE_PHONE_MS = 250;
let eventsBound = false;
/** P13c: запись полётов по телеметрии — по одному на порт (симулятор не пишется) */
const recorders = new Map<string, TlmRecorder>();
let unlistenUpdate: (() => void) | null = null;
let procTimer: ReturnType<typeof setInterval> | null = null;
const querying = new Set<string>();

/** Сколько ждать конца процедуры, пока плата молчит. */
const PROC_TIMEOUT_MS: Record<ProcKind, number> = { gyro: 10000, compass: 30000, mount: 120000, ground: 120000 };

export function stepsFor(mode: Mode): StepId[] {
  return mode === "simple" ? SIMPLE_STEPS : FULL_STEPS;
}

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  section: "hangar",
  info: null,
  settings: {},
  manifest: null,
  manifestError: null,
  manifestLoading: false,
  planes: [],
  currentId: null,
  copters: [],
  copterId: null,
  step: "board",
  mode: "simple",
  boardTab: "wizard",
  devices: [],
  ports: {},
  flash: null,
  toasts: [],
  focus: [],
  link: { port: null, state: "idle", attemptAt: 0 },
  linkHold: null,
  live: null,
  liveAt: 0,
  clive: null,
  cliveAt: 0,
  copterBoard: emptyBoard(),
  fc: {},
  consoleLines: [],
  consoleSeq: 0,
  scan: null,
  scanAt: 0,
  proc: null,
  boardPanel: false,
  onboarding: false,
  update: { phase: "idle" },
  sourceUpdate: { phase: "idle" },

  async init() {
    if (!inTauri()) {
      set({ ready: true, manifestError: t("Приложение запущено не в окне Tauri: нет доступа к системе") });
      return;
    }
    try {
      const [info, settings, hangar] = await Promise.all([api.appInfo(), api.settingsLoad(), api.hangarList()]);
      hangar.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const planes = hangar.filter((p): p is PlaneProject => !isCopter(p));
      const copters = hangar.filter(isCopter);
      // Язык не выбирали: ангар уже с самолётами — им пользовались по-русски, не удивляем.
      await switchLanguage(settings.language ?? (planes.length ? "ru" : undefined));
      const firmwareSource = settings.firmwareSource || info.firmware_guess || undefined;
      const currentId = planes.some((p) => p.id === settings.currentPlane) ? settings.currentPlane! : planes[0]?.id ?? null;
      const copterId = copters.some((c) => c.id === settings.currentCopter) ? settings.currentCopter! : copters[0]?.id ?? null;
      set({
        info,
        settings: { ...settings, firmwareSource },
        planes,
        currentId,
        copters,
        copterId,
        mode: settings.mode ?? "simple",
        section: planes.length ? "board" : "hangar",
        ready: true,
      });
      if (firmwareSource && firmwareSource !== settings.firmwareSource) {
        await api.settingsSave({ ...settings, firmwareSource });
      }
      await get().reloadManifest();
      // Обновления — чуть погодя, чтобы не мешать запуску; без сети — молча.
      if (checkOnStart(get().settings)) setTimeout(() => void get().checkUpdate(false), 4000);
      // P60: новые платы и исправления появляются в main раньше выпуска приложения
      if (checkSourceOnStart(get().settings, isMobile())) setTimeout(() => void get().checkSource(), 6000);
    } catch (e) {
      set({ ready: true, manifestError: errorText(e) });
    }
    const saveTlmFlight = (f: TlmFlight) => void get().saveSettings({ tlmFlights: appendFlight(get().settings.tlmFlights, f) });
    if (!eventsBound) {
      eventsBound = true;
      // Телефону — 4 перерисовки в секунду вместо каждого кадра платы (P51); компьютеру — все.
      const liveMs = isMobile() ? LIVE_PHONE_MS : 0;
      const setClive = throttleLatest((data: CopterLive) => set({ clive: data, cliveAt: Date.now() }), liveMs);
      const setLive = throttleLatest((data: LiveFrame) => set({ live: data, liveAt: Date.now() }), liveMs);
      void onBoardEvents({
        live: (port, data) => {
          const copter = "motors" in (data as object) && "state" in (data as object);
          if (copter) setClive(data as unknown as CopterLive);
          else setLive(data);
          if (isSimPort(port)) return;
          let rec = recorders.get(port);
          if (!rec) {
            rec = new TlmRecorder(() => {
              const s = get();
              const p = copter ? s.currentCopter() : s.planes.find((x) => x.id === s.currentId) ?? null;
              return { vehicle: copter ? "copter" : "plane", craftId: p?.id ?? "", craft: p?.name ?? "" };
            });
            recorders.set(port, rec);
          }
          const done = rec.feed(copter ? sampleFromCopter(data as unknown as CopterLive) : sampleFromPlane(data), Date.now());
          if (done) saveTlmFlight(done);
        },
        msg: (_port, kind, data) => set((s) => ({ copterBoard: applyMessage(s.copterBoard, kind, data) })),
        fc: (port, data) => set((s) => ({ fc: { ...s.fc, [port]: data } })),
        id: (port, identity) => {
          set((s) => ({ ports: { ...s.ports, [port]: { identity, at: Date.now() } } }));
          if (identity.vehicle === "copter") {
            const copter = get().copters.find((c) => !!identity.config && c.lastFlash?.configHash === identity.config);
            if (copter && (copter.id !== get().copterId || get().section !== "copter") && !get().flash) {
              get().toast("info", t("Подключена плата с «{name}»", { name: copter.name }));
            }
            return;
          }
          const match = get().planes.find((p) => p.lastFlash?.configHash === identity.config || (identity.plane && p.name === identity.plane));
          if (match && match.id !== get().currentId && !get().flash) {
            get().toast("info", t("Подключена плата с «{name}»", { name: match.name }));
          }
        },
        scan: (_port, data) => set({ scan: data, scanAt: Date.now() }),
        line: (_port, line) =>
          set((s) => {
            const lines = s.consoleLines.length > CONSOLE_KEEP + 500 ? s.consoleLines.slice(-CONSOLE_KEEP) : s.consoleLines.slice();
            lines.push(line);
            let proc = s.proc;
            // Калибровку на земле запустили с пульта (SwB 3 раза) — мастер тоже её покажет.
            if ((!proc || proc.state !== "run") && /^Калибровка самолёта \(/.test(line.trim())) proc = procStart("ground");
            else if (proc) proc = procLine(proc, line);
            return { consoleLines: lines, consoleSeq: s.consoleSeq + 1, proc };
          }),
        noLive: (port) => set((s) => (s.link.port === port ? { link: { ...s.link, noLive: true } } : {})),
        link: (st) => {
          if (st.state !== "open")
            for (const [port, rec] of recorders) {
              const done = rec.cut();
              if (done) saveTlmFlight(done);
              recorders.delete(port);
            }
          set((s) => ({
            link: { ...s.link, port: st.state === "open" ? st.port : s.link.port, state: st.state === "open" ? "open" : st.state === "error" ? "error" : "idle", error: st.error ?? undefined },
            live: st.state === "open" ? s.live : null,
            clive: st.state === "open" ? s.clive : null,
            copterBoard: st.state === "open" ? s.copterBoard : emptyBoard(),
            proc: st.state !== "open" && s.proc?.state === "run" ? { ...s.proc, state: "fail", text: t("связь с платой пропала") } : s.proc,
          }));
        },
      });
    }
    if (!pollTimer) {
      pollTimer = setInterval(() => void get().pollDevices(), 2000);
      void get().pollDevices();
    }
  },

  setSection(section) {
    set({ section });
  },

  setOnboarding(open) {
    set({ onboarding: open });
  },

  async checkUpdate(manual) {
    const phase = get().update.phase;
    if (phase === "checking" || phase === "downloading" || phase === "installing") return;
    set({ update: { phase: "checking", manual } });
    try {
      const info = await api.updateCheck();
      if (!info.newer) {
        set({ update: { phase: "none", info, manual } });
        void api.updateCleanup().catch(() => undefined); // установщики прошлых обновлений
        return;
      }
      const offer = shouldOffer(info, get().settings, manual);
      set({ update: { phase: "available", info, manual, hidden: !offer } });
    } catch (e) {
      set({ update: { phase: "error", error: errorText(e), manual, hidden: !manual } });
    }
  },

  async downloadUpdate() {
    const info = get().update.info;
    if (!info?.asset || get().update.phase === "downloading") return;
    if (!unlistenUpdate) {
      unlistenUpdate = await onUpdateProgress((p) =>
        set((s) => (s.update.phase === "downloading" ? { update: { ...s.update, done: p.done, total: p.total || s.update.total } } : {})),
      );
    }
    set({ update: { phase: "downloading", info, done: 0, total: info.asset.size, startedAt: Date.now() } });
    try {
      const path = await api.updateDownload(info.asset);
      set({ update: { phase: "ready", info, path, done: info.asset.size, total: info.asset.size } });
    } catch (e) {
      set({ update: { phase: "error", info, error: errorText(e), manual: true } });
    }
  },

  async installUpdate() {
    const { path, info } = get().update;
    if (!path || !info) return;
    if (get().flash?.running) {
      get().toast("warn", t("Сначала дождитесь конца прошивки — потом обновление"));
      return;
    }
    set({ update: { ...get().update, phase: "installing" } });
    try {
      const closing = await api.updateInstall(path);
      if (!closing) {
        set({ update: { ...get().update, phase: "ready" } });
        get().toast("info", t("Перетащите OpenPlane Studio в «Программы» и запустите заново"));
      }
    } catch (e) {
      set({ update: { phase: "error", info, error: errorText(e), manual: true } });
    }
  },

  async dismissUpdate(skip) {
    const info = get().update.info;
    set((s) => ({ update: { ...s.update, hidden: true } }));
    if (skip && info) await get().saveSettings({ updateSkip: info.version });
  },

  showUpdate() {
    set((s) => ({ update: { ...s.update, hidden: false } }));
  },

  async checkSource() {
    const source = get().settings.firmwareSource;
    if (!source || get().sourceUpdate.phase === "checking" || get().sourceUpdate.phase === "fetching") return;
    set({ sourceUpdate: { phase: "checking" } });
    try {
      const info = await api.firmwareSourceCheck(source);
      if (!info) {
        set({ sourceUpdate: { phase: "none" } });
        return;
      }
      const offer = shouldOfferSource(info, get().settings);
      set({ sourceUpdate: { phase: info.newer ? "available" : "none", info, hidden: !offer } });
    } catch (e) {
      // без сети или лимит API GitHub — не мешаем, есть кнопка в «Настройках»
      set({ sourceUpdate: { phase: "error", error: errorText(e), hidden: true } });
    }
  },

  async fetchSource() {
    const info = get().sourceUpdate.info;
    if (!info || get().sourceUpdate.phase === "fetching") return;
    if (get().flash?.running) {
      get().toast("warn", t("Сначала дождитесь конца прошивки — потом обновление"));
      return;
    }
    set({ sourceUpdate: { phase: "fetching", info } });
    try {
      const got = await api.firmwareFetchGithub(info.reference);
      await get().saveSettings({ firmwareSource: got.dir }); // перечитает описание прошивки
      set({ sourceUpdate: { phase: "done", info } });
      get().toast("info", t("Исходники прошивки обновлены: {v}", { v: `${got.reference} · ${got.commit.slice(0, 7)}` }));
    } catch (e) {
      set({ sourceUpdate: { phase: "error", info, error: errorText(e) } });
    }
  },

  async dismissSource(skip) {
    const info = get().sourceUpdate.info;
    set((s) => ({ sourceUpdate: { ...s.sourceUpdate, hidden: true } }));
    if (skip && info) await get().saveSettings({ sourceSkip: info.remote });
  },

  async saveSettings(patch) {
    if ("language" in patch) await switchLanguage(patch.language);
    const settings = { ...get().settings, ...patch };
    set({ settings });
    await api.settingsSave(settings);
    if ("firmwareSource" in patch) await get().reloadManifest();
  },

  async refreshInfo() {
    try {
      set({ info: await api.appInfo() });
    } catch {
      /* останется прежнее */
    }
  },

  async reloadManifest() {
    const source = get().settings.firmwareSource;
    if (!source) {
      // телефон не читает исходники (нужен Python) — снимок описания, вшитый в приложение
      // при сборке (`npm run manifest:phone`); отдельный кусок, ПК его не грузит
      if (isMobile()) {
        const { default: bundled } = await import("./assets/firmware-manifest.json");
        set({ manifest: bundled as unknown as Manifest, manifestError: null });
        return;
      }
      set({ manifest: null, manifestError: t("Не указана папка с исходниками прошивки — откройте «Настройки»") });
      return;
    }
    set({ manifestLoading: true });
    try {
      const manifest = await api.firmwareDescribe(source);
      set({ manifest, manifestError: null, manifestLoading: false });
    } catch (e) {
      set({ manifest: null, manifestError: errorText(e), manifestLoading: false });
    }
  },

  current() {
    const { planes, currentId } = get();
    return planes.find((p) => p.id === currentId) ?? null;
  },

  selectPlane(id) {
    const plane = get().planes.find((p) => p.id === id);
    const steps = stepsFor(get().mode);
    let step: StepId = "board";
    if (plane) {
      const reached = steps.filter((s) => stepIndex(s) <= stepIndex(plane.reached));
      step = plane.reached === "review" || plane.reached === "setup" ? "review" : reached[reached.length - 1] ?? "board";
    }
    set({ currentId: id, step, boardTab: "wizard" });
    void api.settingsSave({ ...get().settings, currentPlane: id ?? undefined });
    set((s) => ({ settings: { ...s.settings, currentPlane: id ?? undefined } }));
  },

  createPlane(kind, name) {
    const manifest = get().manifest;
    if (!manifest) return null;
    const tpl = kind.startsWith("tpl:") ? findTemplate(kind.slice(4)) : undefined;
    const plane = tpl ? fromTemplate(manifest, tpl, name) : kind === "import" ? importFromFirmware(manifest, name) : blankProject(manifest, name);
    set((s) => ({ planes: [plane, ...s.planes] }));
    void api.hangarSave(plane);
    get().selectPlane(plane.id);
    set({ step: kind === "import" ? "review" : "board", section: "board" });
    return plane;
  },

  duplicatePlane(id) {
    const now = new Date().toISOString();
    const copter = get().copters.find((c) => c.id === id);
    if (copter) {
      const copy: CopterProject = {
        ...structuredClone(copter),
        id: newCopterId(),
        name: t("{name} (копия)", { name: copter.name }),
        createdAt: now,
        updatedAt: now,
        lastFlash: undefined,
        setupWrittenAt: undefined,
        history: [],
      };
      set((s) => ({ copters: [copy, ...s.copters] }));
      void api.hangarSave(copy);
      return;
    }
    const src = get().planes.find((p) => p.id === id);
    if (!src) return;
    const copy: PlaneProject = {
      ...structuredClone(src),
      id: newId(),
      name: t("{name} (копия)", { name: src.name }),
      createdAt: now,
      updatedAt: now,
      lastFlash: undefined,
      history: [],
    };
    set((s) => ({ planes: [copy, ...s.planes] }));
    void api.hangarSave(copy);
  },

  async removePlane(id) {
    await api.hangarRemove(id);
    set((s) => ({
      planes: s.planes.filter((p) => p.id !== id),
      currentId: s.currentId === id ? null : s.currentId,
      copters: s.copters.filter((c) => c.id !== id),
      copterId: s.copterId === id ? null : s.copterId,
      section: s.section === "copter" && s.copterId === id ? "hangar" : s.section,
    }));
  },

  currentCopter() {
    const { copters, copterId } = get();
    return copters.find((c) => c.id === copterId) ?? null;
  },

  selectCopter(id) {
    set((s) => ({ copterId: id, settings: { ...s.settings, currentCopter: id ?? undefined } }));
    void api.settingsSave(get().settings);
  },

  createCopter(kind, name) {
    const manifest = get().manifest;
    const copter = kind.startsWith("kit:") ? copterFromKit(manifest, kind.slice(4), name) : blankCopter(manifest, name);
    set((s) => ({ copters: [copter, ...s.copters] }));
    void api.hangarSave(copter);
    get().selectCopter(copter.id);
    set({ section: "copter" });
    return copter;
  },

  updateCopter(id, update) {
    let saved: CopterProject | null = null;
    set((s) => ({
      copters: s.copters.map((c) => {
        if (c.id !== id) return c;
        const next = structuredClone(c);
        update(next);
        next.updatedAt = new Date().toISOString();
        saved = next;
        return next;
      }),
    }));
    if (saved) persistPlane(saved);
  },

  updatePlane(update) {
    const id = get().currentId;
    if (!id) return;
    let saved: PlaneProject | null = null;
    let before: PlaneProject | null = null;
    set((s) => ({
      planes: s.planes.map((p) => {
        if (p.id !== id) return p;
        const next = structuredClone(p);
        update(next);
        next.updatedAt = new Date().toISOString();
        saved = next;
        before = p;
        return next;
      }),
    }));
    if (!saved || !before) return;
    const now = Date.now();
    const stack = undoStacks.get(id) ?? [];
    if (!(lastEdit.id === id && now - lastEdit.at < UNDO_MERGE_MS && stack.length)) {
      stack.push(before);
      if (stack.length > UNDO_LIMIT) stack.shift();
    }
    undoStacks.set(id, stack);
    redoStacks.set(id, []);
    lastEdit = { id, at: now };
    persistPlane(saved);
  },

  undo() {
    stepHistory(undoStacks, redoStacks);
  },

  redo() {
    stepHistory(redoStacks, undoStacks);
  },

  canUndo() {
    const id = get().currentId;
    return !!id && (undoStacks.get(id)?.length ?? 0) > 0;
  },

  canRedo() {
    const id = get().currentId;
    return !!id && (redoStacks.get(id)?.length ?? 0) > 0;
  },

  setStep(step) {
    // Шаг только полного режима (безопасность, система, пульт) — включить полный.
    if (!stepsFor(get().mode).includes(step)) {
      set({ mode: "full" });
      void get().saveSettings({ mode: "full" });
    }
    set({ step, boardTab: "wizard", focus: [] });
  },

  nextStep() {
    const steps = stepsFor(get().mode);
    const i = steps.indexOf(get().step);
    const next = steps[Math.min(i + 1, steps.length - 1)];
    const plane = get().current();
    if (plane && stepIndex(next) > stepIndex(plane.reached)) {
      get().updatePlane((p) => (p.reached = next));
    }
    get().setStep(next);
  },

  prevStep() {
    const steps = stepsFor(get().mode);
    const i = steps.indexOf(get().step);
    get().setStep(steps[Math.max(i - 1, 0)]);
  },

  setMode(mode) {
    const steps = stepsFor(mode);
    let step = get().step;
    if (!steps.includes(step)) {
      // шаг полного режима → ближайший шаг простого перед ним
      step = steps.filter((s) => stepIndex(s) <= stepIndex(step)).pop() ?? "board";
    }
    set({ mode, step, boardTab: mode === "simple" ? "wizard" : get().boardTab });
    void get().saveSettings({ mode });
  },

  setBoardTab(boardTab) {
    set({ boardTab });
  },

  setFocus(focus) {
    set({ focus });
  },

  async pollDevices() {
    if (get().flash?.running) return; // во время прошивки порты не трогаем
    try {
      const devices = await api.devicesList();
      const ports = { ...get().ports };
      const present = new Set(devices.map((d) => d.port).filter(Boolean) as string[]);
      // симулятор (порт tcp:) — не USB-устройство: его связь опрос устройств не трогает
      const simLink = isSimPort(get().link.port) && get().link.state !== "idle";
      if (simLink) present.add(get().link.port!);
      for (const port of Object.keys(ports)) if (!present.has(port)) delete ports[port];
      set({ devices, ports });
      // Полётник на STM32 (наша прошивка, Betaflight, INAV) или ArduPilot/PX4 — подключаемся сами и держим связь.
      const cdc = devices.find((d) => (d.kind === "stm32-cdc" || d.kind === "fc-usb") && d.port);
      const link = get().link;
      if (get().linkHold && !present.has(get().linkHold!)) set({ linkHold: null });
      if (cdc?.port) {
        const sameOpen = link.port === cdc.port && (link.state === "open" || link.state === "connecting");
        const cooling = link.state === "error" && Date.now() - link.attemptAt < 5000;
        const held = get().linkHold === cdc.port;
        if (!sameOpen && !cooling && !held && !simLink) void get().connect(cdc.port, true);
      } else if (link.state === "open" && link.port && !present.has(link.port)) {
        set({ link: { port: null, state: "idle", attemptAt: 0 }, live: null, clive: null, copterBoard: emptyBoard() });
      }
      // Связь есть, а паспорта нет (плата ещё загружалась, когда спросили) — спросить снова.
      const now = get().link;
      if (now.state === "open" && now.port && !get().ports[now.port]?.identity) void api.linkCommand("id").catch(() => {});
    } catch {
      /* список устройств недоступен — попробуем в следующий раз */
    }
  },

  async queryPort(port, stm32) {
    querying.add(port);
    try {
      const identity = await api.boardIdentity(port, stm32);
      set((s) => ({ ports: { ...s.ports, [port]: { identity, at: Date.now() } } }));
      if (identity?.plane) {
        const match = get().planes.find(
          (p) => p.lastFlash?.configHash === identity.config || p.name === identity.plane,
        );
        if (match && match.id !== get().currentId && !get().flash) {
          get().toast("info", t("Подключена плата с «{name}»", { name: match.name }));
        }
      }
    } catch (e) {
      const text = errorText(e);
      set((s) => ({
        ports: { ...s.ports, [port]: { identity: null, busy: text.startsWith("PORT_BUSY"), error: text, at: Date.now() } },
      }));
    } finally {
      querying.delete(port);
    }
  },

  setFlash(update) {
    const f = get().flash;
    if (f) set({ flash: update(f) });
  },

  startFlash(state) {
    set({ flash: state });
  },

  closeFlash() {
    if (get().flash?.running) return;
    // Паспорта портов устарели (плата перепрошита), кроме того, что связь
    // уже спросила заново; на всякий случай — спросить ещё раз.
    const { link } = get();
    const held = link.state === "open" ? link.port : null;
    set((s) => ({ flash: null, ports: held && s.ports[held] ? { [held]: s.ports[held] } : {} }));
    if (held) void api.linkCommand("id").catch(() => {});
    void get().pollDevices();
  },

  async connect(port, stm32) {
    set({ link: { port, state: "connecting", attemptAt: Date.now() }, linkHold: null });
    try {
      await api.linkStart(port, stm32);
      set((s) => ({ link: { ...s.link, port, state: "open" }, ports: { ...s.ports, [port]: { ...(s.ports[port] ?? { identity: null }), busy: false, error: undefined, at: Date.now() } } }));
    } catch (e) {
      const text = errorText(e);
      set((s) => ({
        link: { port, state: "error", error: text, attemptAt: Date.now() },
        ports: { ...s.ports, [port]: { identity: s.ports[port]?.identity ?? null, busy: text.startsWith("PORT_BUSY"), error: text, at: Date.now() } },
      }));
    }
  },

  async disconnect(manual = false) {
    const port = get().link.port;
    await api.linkStop().catch(() => {});
    set({ link: { port: null, state: "idle", attemptAt: Date.now() }, live: null, clive: null, copterBoard: emptyBoard(), linkHold: manual ? port : get().linkHold });
  },

  async command(cmd) {
    await api.linkCommand(cmd);
  },

  async sendRaw(text) {
    await api.linkSend(text);
  },

  async requestScan() {
    set({ scan: null });
    await api.linkCommand("scan");
  },

  async startProc(kind) {
    set({ proc: procStart(kind) });
    try {
      await api.linkCommand(`act ${PROC_KEY[kind]}`);
    } catch (e) {
      set({ proc: { ...procStart(kind), state: "fail", text: errorText(e) } });
      return;
    }
    if (!procTimer) {
      procTimer = setInterval(() => {
        const p = get().proc;
        if (!p || p.state !== "run") return;
        // Калибровка на земле идёт сама, пока плата шлёт кадры; блокирующие — по таймауту.
        if (Date.now() - p.startedAt > PROC_TIMEOUT_MS[p.kind]) {
          set({ proc: { ...p, state: "fail", text: t("плата не ответила — она на связи?") } });
        }
      }, 1000);
    }
  },

  clearProc() {
    set({ proc: null });
  },

  setBoardPanel(open) {
    set({ boardPanel: open });
  },

  async copterLoad() {
    set((s) => ({ copterBoard: { ...emptyBoard(), loading: true, motorTest: s.copterBoard.motorTest } }));
    await api.linkCommand("params");
    // плата не ответила (старая прошивка или занята) — не крутить «загружаю» вечно
    setTimeout(() => {
      const b = get().copterBoard;
      if (b.loading && !b.header) set({ copterBoard: { ...b, loading: false, errors: { ...b.errors, params: t("плата не ответила на params") } } });
    }, 5000);
  },

  async copterSet(name, value) {
    set((s) => ({ copterBoard: { ...s.copterBoard, pending: { ...s.copterBoard.pending, [name]: value } } }));
    await api.linkCommand(setCommand(name, value));
  },

  async copterCommand(cmd) {
    await api.linkCommand(cmd);
  },

  async copterSave() {
    await api.linkCommand("save");
  },

  async copterRevert() {
    await api.linkCommand("revert");
    // после revert значения на плате прежние — перечитать
    setTimeout(() => void get().copterLoad(), 300);
  },

  toast(kind, text) {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 5000);
  },
}));

/** Сохранить самолёт (коптер) в ангар через 0,4 с после последней правки. */
function persistPlane(plane: PlaneProject | CopterProject) {
  clearTimeout(saveTimers.get(plane.id));
  saveTimers.set(
    plane.id,
    setTimeout(() => {
      api.hangarSave(plane).catch((e) => useApp.getState().toast("err", t("Не сохранилось: {e}", { e: errorText(e) })));
    }, 400),
  );
}

/** Шаг по истории правок: из одной стопки — в самолёт, нынешнее — в другую. */
function stepHistory(from: Map<string, PlaneProject[]>, to: Map<string, PlaneProject[]>) {
  const { currentId, planes } = useApp.getState();
  if (!currentId) return;
  const stack = from.get(currentId);
  const target = stack?.pop();
  const now = planes.find((p) => p.id === currentId);
  if (!target || !now) return;
  const other = to.get(currentId) ?? [];
  other.push(now);
  to.set(currentId, other);
  lastEdit = { id: "", at: 0 };
  // История прошивок и наладка — не правки: остаются нынешними.
  const restored: PlaneProject = { ...target, history: now.history, lastFlash: now.lastFlash, setup: now.setup, updatedAt: new Date().toISOString() };
  useApp.setState({ planes: planes.map((p) => (p.id === currentId ? restored : p)) });
  persistPlane(restored);
}
