// Команды Rust-части приложения (src-tauri/src/lib.rs).

import { invoke } from "@tauri-apps/api/core";
import type { OtaStatus } from "./core/wifiFlash";
import type { EscReport } from "./core/escPassthrough";
import { listen, UnlistenFn } from "@tauri-apps/api/event";

import { CopterFirmwareConfig, CopterProject } from "./core/copter";
import { Manifest } from "./core/manifest";
import { FirmwareFingerprint } from "./core/migrate";
import type { PilotProfile } from "./core/pilot";
import type { RadioLog } from "./core/findLost";
import type { PilotLearn } from "./core/tips";
import type { BatteryBook } from "./core/batteries";
import type { MaintBook } from "./core/maintenance";
import type { TlmFlight } from "./core/tlmFlights";
import type { MissionDoc } from "./core/mission";
import type { UpdateAsset, UpdateInfo } from "./core/update";
import { FirmwareConfig, FlashRecord, PlaneProject } from "./core/project";

export interface AppInfo {
  version: string;
  platform: string;
  /** Процессор сборки (Rust `std::env::consts::ARCH`); нет у старых версий */
  arch?: string;
  hangar_dir: string;
  cache_dir: string;
  pio: string | null;
  python: string | null;
  firmware_guess: string | null;
}

export interface SetupStatus {
  pio: string | null;
  python: string | null;
  /** исходники прошивки, скачанные подготовкой */
  source: string | null;
  /** компилятор и ядро STM32 уже скачаны */
  tools: boolean;
  /** на этой системе нужен драйвер режима прошивки (Windows) */
  driver_needed: boolean;
  /** всё нужное привёз установщик — интернет не нужен */
  offline: boolean;
}

export interface SetupReport {
  pio: string;
  source: string;
  warnings: string[];
}

/** Скачанные исходники прошивки против GitHub (P60, src-tauri/src/source.rs: check). */
export interface SourceFreshness {
  /** что взял бы «Взять с GitHub»: последний выпуск или main */
  reference: string;
  local: string;
  remote: string;
  newer: boolean;
  /** на сколько коммитов GitHub впереди; null — сравнить не вышло */
  ahead: number | null;
  /** заголовки новых коммитов, свежие первыми */
  notes: string[];
}

export interface Settings {
  /** коптер, открытый последним */
  currentCopter?: string;
  firmwareSource?: string;
  /** какую версию брать с GitHub: тег выпуска, "main" или пусто — последний выпуск */
  firmwareVersion?: string;
  mode?: "simple" | "full";
  /** прежний переключатель «Новичок/Профи» — читается, пока нет профиля пилота */
  copterMode?: "beginner" | "pro";
  /** профиль пилота из анкеты первого запуска: что видно (наборы) */
  pilot?: PilotProfile;
  currentPlane?: string;
  /** язык интерфейса: "ru", "en"; пусто — по языку системы */
  language?: string;
  /** проверять обновления приложения при запуске (пусто — да) */
  updateCheck?: boolean;
  /** версия, которую попросили пропустить: при запуске не предлагается */
  updateSkip?: string;
  /** коммит исходников прошивки на GitHub, который попросили пропустить (P60) */
  sourceSkip?: string;
  /** заметки об открытых журналах и убранные подсказки (P06, core/tips.ts) */
  learn?: PilotLearn;
  /** батареи пилота и привязка полётов к ним (P14, core/batteries.ts) */
  batteries?: BatteryBook;
  /** ТО бортов: свои интервалы и отметки «Сделано» (P15, core/maintenance.ts) */
  maintenance?: MaintBook;
  /** полёты, записанные Studio по живой телеметрии без чёрного ящика (P13c, core/tlmFlights.ts) */
  tlmFlights?: TlmFlight[];
}

export interface Device {
  kind: "stm32-cdc" | "stm32-dfu" | "fc-usb" | "esp32-usb" | "usb-serial" | "serial";
  port: string | null;
  vid: number | null;
  pid: number | null;
  product: string | null;
  manufacturer: string | null;
  serial: string | null;
  title: string;
}

export interface Identity {
  fw: string;
  proto: number;
  board: string;
  commit: string;
  config: string;
  plane: string;
  /** протокол приёмника в прошивке: "iBUS", "SBUS", "CRSF", "GHST", "FPort", "SPEK1024", "SPEK2048" (прошивки до 19.10 — нет) */
  rx?: string;
  armed: boolean;
  /** "copter" — прошивка коптера (у самолёта поля нет) */
  vehicle?: string;
  /** сборка коптера из каталога */
  build?: string;
}

export interface TaskResult {
  ok: boolean;
  code: number;
  tail: string;
  firmware: string | null;
}

export interface ApplyResult {
  ok: boolean;
  errors?: string[];
  changed?: string[];
  board?: string;
}

export interface PortHolder {
  pid: number;
  name: string;
  command: string;
}

export interface DriverStatus {
  present: boolean;
  ok: boolean;
  status: string;
  problem: number | null;
}

export interface LogLine {
  task: string;
  stream: "out" | "err";
  line: string;
}

/** Живое состояние платы — строка "@live {...}" (AppLink.h прошивки). */
export interface LiveFrame {
  t: number;
  arm: boolean;
  mode: string;
  rx: "ok" | "lost" | "fs";
  /** качество связи по радио, % — только CRSF */
  lq?: number;
  ch: number[];
  /** элерон Л, элерон П, руль высоты, руль направления, газ, AUX1, AUX2 — мкс */
  out: [number, number, number, number, number, number, number];
  rev: boolean;
  imu: "ok" | "none" | "noresp" | "check";
  /** крен, тангаж, курс, ° */
  att?: [number, number, number];
  /** установка IMU измерена (три позы) */
  mount?: boolean;
  /** стоянка сохранена (наземная калибровка) */
  park?: boolean;
  baro: "ok" | "none" | "noresp";
  alt?: number;
  vz?: number;
  mag: "ok" | "none" | "noresp";
  hdg?: number;
  magcal?: boolean;
  gps: "ok" | "none" | "noresp";
  fix?: number;
  sats?: number;
  pitot: "ok" | "none" | "noresp";
  ias?: number;
  block: string | null;
  cal: "LEVEL" | "PARK" | null;
  feat: string[];
  /** огни: яркость 0..255 и узор LightController (OFF, STROBE, FIND_ME, TEST…) */
  light?: number;
  lightp?: string;
  /** запал PYRO: состояние PyroController (safe, ready, hold, fire, test, spent) и сколько ещё держать тумблер, мс */
  pyro?: string;
  pyroh?: number;
  /** батарея (control/BatteryMonitor.h): В с поправкой BATT_VOLT_TRIM и без неё, выход датчика тока В,
   * ток А, мА·ч с включения, настроен ли датчик тока; нет полей — старая прошивка или плата без B1 */
  vb?: number;
  vbu?: number;
  cv?: number;
  ia?: number;
  mah?: number;
  isens?: boolean;
  /** низкая батарея (P72): банок на плате (0 — не определено) и тревога OK/WARN/CRIT */
  cells?: number;
  bst?: "OK" | "WARN" | "CRIT";
  /** идёт проверка пищалки ("beep test") */
  beep?: boolean;
  /** GPS при фиксе 2D/3D: широта, долгота, точность по горизонтали, м */
  pos?: [number, number, number];
  /** MAVLink на TELEM: HEARTBEAT ушло, кадров принято, станция на связи (1) */
  mav?: [number, number, number];
  /** миссия AUTO: номер текущей точки (с 1; 0 — не летит по ней) и всего точек */
  wp?: [number, number];
  /** чёрный ящик: нет носителя / ждёт / пишет / дописывает; номер записываемого полёта */
  bb?: "off" | "idle" | "rec" | "stop";
  bbn?: number;
  hz: number;
}

/** Живое состояние коптера — "@live {...}" (CopterLink.h прошивки). */
export interface CopterSpectrum {
  bw: number;
  db: number[];
  dn: number[][];
  rpm: number[];
  src: "dshot" | "model";
  /** Поправка модели оборотов по DShot (090): настоящие / модель; нет — старая прошивка. */
  ms?: number;
}

export interface CopterLive {
  t: number;
  arm: boolean;
  state: "DISARMED" | "ARMED" | "FAILSAFE";
  mode: string;
  rx: "ok" | "lost" | "fs";
  lq?: number;
  /** сила сигнала пульта, % (copter/Rssi.h), и откуда она */
  rssi?: number;
  rssisrc?: "channel" | "frames" | "protocol";
  /** уровень сигнала, dBm — только CRSF */
  dbm?: number;
  /** имя модели пульта EdgeTX — присылает Lua-скрипт OpenPlane (MSP через CRSF) */
  tx?: string;
  ch: number[];
  /** крен, тангаж, рысканье, ° */
  att: [number, number, number];
  /** chirp (измерение коптера): идёт ли свип, ось (или следующая), частота, номер свипа, чем кончился прошлый */
  chirp?: { on: boolean; axis: number; hz: number; run: number; end: string };
  /** фильтр ориентации MEKF: найденное смещение гироскопа, °/с (крен, тангаж, рысканье) */
  gbias?: [number, number, number];
  /** и вера акселерометру, % (100 — висит спокойно или стоит, 0 — манёвр) */
  atrust?: number;
  /** сопротивление винтов по оценке фильтра, 1/с, и его неуверенность, % */
  kdrag?: [number, number];
  /** 1 — компас в фильтре ориентации */
  amag?: number;
  /** два гироскопа (copter/GyroSelect.h): маска живых, маска взятых в контур, оси второго 0 — не проверены, 1 — совпали, 2 — нет */
  gyros?: [number, number, number];
  /** вкладка «Датчики» (P61): гироскоп отвечает, гироскоп °/с и акселерометр g в осях рамы (до фильтров),
   * температура чипа °C, барометр [давление Па, температура °C, высота над морем м] */
  sens?: { ok: boolean; g: [number, number, number]; a: [number, number, number]; it?: number; baro?: [number, number, number] };
  alt: number;
  vz: number;
  thr: number;
  v: number;
  bat?: string;
  /** батарею подключили полной (vbat_full_cell_voltage); нет — нет батареи или старая прошивка */
  full?: boolean;
  cell?: number;
  amps?: number;
  mah?: number;
  /** перегрузка по току сейчас (copter/EscGuard.h): "ESC", "BATT" или "" */
  ovl?: "ESC" | "BATT" | "LIMIT" | "";
  /** наибольший ток на мотор за полёт, А */
  mma?: number;
  /** запас до возврата (P17, copter/ReturnBudget.h): [вердикт OK|TURN|NORET, запас с, путь домой с,
   * мА·ч на путь, скорость домой м/с, упор MAH|V|"", банка у дома В]; нет — нечем считать */
  rth?: [string, number, number, number, number, string, number];
  /** EDT регуляторов (dshot_edt): [°C, В, А, статус] по моторам, null — не приходило;
   * по проводу TLM (092) — [°C, В, А, null, мА·ч] */
  esc?: (number | null)[][];
  /** "uart" — строки esc пришли по проводу телеметрии регуляторов (serial_esc_uart) */
  escsrc?: string;
  vtx?: { on: boolean; mhz: number; mw: number; pit: boolean; cap: number };
  /**
   * Куда рисуется OSD: чип на плате и/или очки по MSP DisplayPort; экран c × r
   * (hd — большой экран очков); port — на плате есть UART для очков, dev — по нему
   * сейчас спрашивают, devc — размер экрана очки сообщили сами, vtx — на порту
   * видеопередатчик, который берёт канал у полётника; req — запросов всего.
   */
  osd?: { chip: boolean; msp: boolean; c: number; r: number; hd: boolean; port: boolean; dev: boolean; devc: boolean; vtx: boolean; req: number };
  hdg: number;
  /** откуда курс: MAG — компас, GPS — выучен по полёту, NONE — только гироскоп */
  hsrc?: "MAG" | "GPS" | "NONE";
  /** компас: сырое поле (мкТл, оси датчика), модуль после калибровки, откалиброван, верим ли, расходится ли с полётом */
  mag?: { raw: [number, number, number]; f: number; cal: boolean; ok: boolean; bad: boolean; decl?: number; dgps?: boolean };
  /** оценка положения (от дома, м) и скорости; удержание позиции: этап (HOLD, BRAKE, MOVE) и точка */
  pos?: { n: number; e: number; vn: number; ve: number; hold?: string; tn?: number; te?: number };
  /** POS HOLD включён, но не держит: NO_GPS, NO_HEADING, DRIFT */
  posfail?: string;
  /** частота кадров приёмника, Гц, и срезы сглаживания стиков и газа (0 — выключено) */
  rxhz?: number;
  rcsp?: number;
  rcth?: number;
  /** GPS Rescue: этап (CLIMB, FLY_HOME, DESCEND, LAND, ABORT) и почему прервался */
  rescue?: string;
  rescueFail?: string;
  /** домой вслепую (GPS подменён или заглушён, P43 в): этап (CLIMB, FLY_HOME, LAND), место по своим датчикам от дома, м, и его неуверенность, м */
  blind?: { phase: string; n: number; e: number; err: number };
  /** учебные ограничения держат: ALT LIMIT, FENCE, FENCE RETURN, SPEED LIMIT */
  train?: string;
  /** геозабор (P44, только когда включён): f — биты (1 у края, 2 ведёт назад, 4 у потолка, 8 нет GPS, 16 садится, 32 за краем), m — до края, м */
  fence?: { f: number; m: number };
  /** launch control (037): ACTIVE — ждёт рывка газом на земле, TRIGGERED — стартовал (до газа вниз на земле) */
  launch?: "ACTIVE" | "TRIGGERED";
  /** dynamic idle (041, только когда включён): inc — добавка к холостым, доля; rpm — самый медленный мотор, об/мин (0 — нет оборотов DShot) */
  dynidle?: { inc: number; rpm: number };
  /** спектр гироскопа (060–063): ширина полосы, Гц; полосы 0, bw, 2bw… в дБ над 0.01 °/с (сумма осей);
   *  центры динамических режекторов по осям; обороты моторов, Гц (DShot — каждый, модель — один) */
  spec?: CopterSpectrum;
  gps?: { fix: boolean; sats: number; lat: number; lon: number; spd: number; home?: number; dir?: number; /** где коптер от дома, м: на север и на восток */ n?: number; e?: number; /** фикс пропал — последняя точка с фиксом */ last?: [number, number]; /** доверие GPS 0…100 (проверка подмены) */ trust?: number; /** подмена: JUMP, VELOCITY, WIND, ALTITUDE, RECEIVER — GPS выключен из навигации */ spoof?: string };
  /** команда моторов 0…1 (−1 — стоит, turtle mode) */
  motors: number[];
  /** заармлен в turtle mode: моторы крутятся наоборот */
  turtle?: boolean;
  /** причины запрета ARM — коды BF (RXLOSS, ANGLE, CLI…) */
  block: string[];
  /** включённые режимы — номера BF */
  modes: number[];
  cpu: number;
  hz: number;
  unsaved: boolean;
}

/** Что за прошивка на плате: MSP (Betaflight, INAV) или MAVLink HEARTBEAT (ArduPilot, PX4). */
export interface FcInfo {
  variant?: string;
  version?: string;
  id?: string;
  target?: string;
  board?: string;
  manufacturer?: string;
  /** MAV_TYPE из HEARTBEAT (ArduPilot/PX4): 1 — самолёт, 2 — квадрокоптер… */
  vehicle?: number;
}

/** Снимок самолёта на прошивку (Hangar/<id>/history). Старые — без plane. */
export interface Snapshot {
  file: string;
  record?: FlashRecord;
  config?: FirmwareConfig;
  plane?: PlaneProject;
  /** калибровки на плате до прошивки и после */
  calib?: { before: CalibFlags | null; after: CalibFlags | null };
  /** отпечаток прошивки, которой прошит самолёт: по нему видно, что поменялось в новой */
  firmware?: FirmwareFingerprint;
}

export interface CalibFlags {
  mount?: boolean;
  park?: boolean;
  magcal?: boolean;
}

export interface ScanResult {
  sensor?: { a: number; g: string }[];
  /** шина внешнего разъёма, если она у платы отдельная (Matek H743) */
  ext?: { a: number; g: string }[];
  /** вторая шина (имя ключа — с тех пор, как она была только под экран) */
  screen?: { a: number; g: string }[] | null;
  /** пины шин по тем же ключам: "PB11/PB10" */
  names?: Partial<Record<"sensor" | "screen" | "ext", string>>;
  error?: string;
}

/** Кадр симулятора — "@sim {...}" (src/sitl/main.cpp прошивки), ~30 Гц. */
export interface SimFrame {
  /** время модели, с */
  t: number;
  /** положение: север, восток, вниз, м (от точки старта) */
  pos: [number, number, number];
  /** ориентация: кватернион рама FRD → Земля NED (w, x, y, z) */
  q: [number, number, number, number];
  /** скорость NED, м/с */
  vel: [number, number, number];
  arm: boolean;
  /** стоит или лежит на земле */
  gnd: boolean;
  volts: number;
  amps: number;
  /** ветер: север, восток, м/с */
  wind: [number, number];
  /** симулятор получает каналы пульта */
  rc: boolean;
  /** команды моторов 0..1 и обороты, Гц */
  m: number[];
  hz: number[];
  /** самолёт (src/sitl_plane/main.cpp); нет — коптер */
  veh?: "plane";
  /** самолёт: элероны, руль высоты, руль направления (−1..1), закрылки */
  srv?: [number, number, number, number];
  /** самолёт: воздушная скорость, м/с */
  as?: number;
  /** самолёт: режим автопилота, как его называет прошивка */
  mode?: string;
  /** самолёт: шасси модели — хвостовое или носовое колесо (LANDING_GEAR) */
  gear?: "tail" | "nose";
  /** самолёт разбит (стоит, пока не "sim reset"): крыло, жёсткое касание, винт, нос */
  crash?: "bank" | "hard" | "prop" | "nose";
  /** к аварии: крен/тангаж, °, или скорость, м/с */
  crashv?: number;
}

/** Борт симулятора: коптер (env sitl) или самолёт (env sitl-plane). */
export type SimVehicle = "copter" | "plane";

export interface SitlStatus {
  exe: string | null;
  running: boolean;
  port: string;
  /** хэш конфигурации, с которой собран симулятор (метка сборки); нет — null */
  config: string | null;
}

/** Порт симулятора ("tcp:127.0.0.1:5761"), а не COM. */
export const isSimPort = (port: string | null | undefined) => !!port && port.startsWith("tcp:");

export interface LinkStatus {
  port: string;
  state: "open" | "closed" | "error";
  error: string | null;
}

export const STX = "\u0002";

export const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Studio на телефоне (Android): нет PlatformIO, Python и симулятора — то, что требует ПК, не показываем. */
export const isMobile = () => typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

export const api = {
  appInfo: () => invoke<AppInfo>("app_info"),
  updateCheck: () => invoke<UpdateInfo>("update_check"),
  /** Диски, похожие на SD-карту пульта EdgeTX (пульт — USB-накопителем). */
  radioFindSd: () => invoke<string[]>("radio_find_sd"),
  radioReadLogs: (sd: string) => invoke<RadioLog[]>("radio_read_logs", { sd }),
  radioReadLastGps: (sd: string) => invoke<string | null>("radio_read_last_gps", { sd }),
  openMap: (url: string) => invoke<void>("open_map", { url }),
  /** Lua-скрипты Betaflight (последний выпуск с GitHub) — в SCRIPTS на карте. */
  radioInstallLua: (sd: string) => invoke<{ version: string; files: number }>("radio_install_lua", { sd }),
  /** Свой Lua-скрипт OpenPlane (tools/edgetx исходников прошивки) — на SD пульта; число файлов. */
  radioInstallOplane: (source: string, sd: string) => invoke<number>("radio_install_oplane", { source, sd }),
  /** путь к скачанному и проверенному установщику (ход — onUpdateProgress) */
  updateDownload: (asset: UpdateAsset) => invoke<string>("update_download", { asset }),
  /** true — установщик запущен и приложение закрывается (Windows) */
  updateInstall: (path: string) => invoke<boolean>("update_install", { path }),
  updateCleanup: () => invoke<void>("update_cleanup"),
  settingsLoad: () => invoke<Settings>("settings_load"),
  settingsSave: (settings: Settings) => invoke<void>("settings_save", { settings }),
  hangarList: () => invoke<(PlaneProject | CopterProject)[]>("hangar_list"),
  hangarSave: (plane: PlaneProject | CopterProject) => invoke<void>("hangar_save", { plane }),
  hangarRemove: (id: string) => invoke<void>("hangar_remove", { id }),
  hangarSnapshot: (id: string, label: string, data: unknown) => invoke<string>("hangar_snapshot", { id, label, data }),
  hangarHistory: (id: string) => invoke<Snapshot[]>("hangar_history", { id }),
  /** миссия самолёта (P76b): mission.json рядом с plane.json; нет — null */
  missionLoad: (id: string) => invoke<MissionDoc | null>("hangar_mission_load", { id }),
  missionSave: (id: string, mission: MissionDoc) => invoke<void>("hangar_mission_save", { id, mission }),
  firmwareDescribe: (source: string) => invoke<Manifest>("firmware_describe", { source }),
  firmwareCommit: (source: string) => invoke<string | null>("firmware_commit", { source }),
  /** version — тег выпуска (v1.2.0) или "main"; без него — main */
  firmwareFetchGithub: (version?: string) =>
    invoke<{ dir: string; reference: string; commit: string; fresh: boolean }>("firmware_fetch_github", { version: version ?? null }),
  firmwareVersions: () => invoke<string[]>("firmware_versions"),
  /** P60: скачанные приложением исходники отстали от GitHub? Своя git-копия — null. */
  firmwareSourceCheck: (source: string) => invoke<SourceFreshness | null>("firmware_source_check", { source }),
  firmwarePrepare: (source: string, planeId: string) =>
    invoke<{ dir: string; copied: number; removed: number }>("firmware_prepare", { source, planeId }),
  firmwareApply: (source: string, dir: string, config: FirmwareConfig | CopterFirmwareConfig) =>
    invoke<ApplyResult>("firmware_apply", { source, dir, config }),
  firmwareBuild: (dir: string, env: string) => invoke<TaskResult>("firmware_build", { dir, env }),
  /** ПК: собранный firmware.bin → «Загрузки»/name (для телефона), папка открывается; путь. */
  firmwareExportBin: (dir: string, env: string, name: string) => invoke<string>("firmware_export_bin", { dir, env, name }),
  firmwareUpload: (dir: string, env: string, port: string | null) =>
    invoke<TaskResult>("firmware_upload", { dir, env, port }),
  /** tools/bf_board.py из исходников (строки журнала — task-log с task = "bfboard") */
  bfBoard: (source: string, args: string[]) => invoke<TaskResult>("bf_board", { source, args }),
  pathExists: (path: string) => invoke<boolean>("path_exists", { path }),
  textRead: (path: string) => invoke<string>("text_read", { path }),
  /** текст в «Загрузки»/<name>.txt (занято — «name (2).txt»); путь файла */
  textExport: (name: string, text: string) => invoke<string>("text_export", { name, text }),
  /** страница .html в «Загрузки» и в браузер — печать и PDF; возвращает путь */
  printExport: (name: string, html: string) => invoke<string>("print_export", { name, html }),
  /** тайл карты (osm/topo/sat/dem) из кэша или из сети; offline — только кэш */
  mapTile: (source: string, z: number, x: number, y: number, offline = false) =>
    invoke<ArrayBuffer>("map_tile", { source, z, x, y, offline }),
  mapCacheSize: () => invoke<number>("map_cache_size"),
  devicesList: () => invoke<Device[]>("devices_list"),
  boardIdentity: (port: string, stm32: boolean) => invoke<Identity | null>("board_identity", { port, stm32 }),
  boardBootloader: (port: string) => invoke<void>("board_bootloader", { port }),
  /** Телефон (USB-OTG): прошить готовый .bin. `port` — плата с нашей прошивкой
   *  (уйдёт в загрузчик по 'D'), null — плата уже в DFU; `chip` — f405/h743 для проверки.
   *  Байты идут телом запроса, без JSON. Прогресс — onFlashProgress. */
  flashBin: (image: Uint8Array, port: string | null, chip?: string | null) =>
    invoke<FlashedBin>("firmware_flash_bin", image, { headers: { port: port ?? "", chip: chip ?? "" } }),
  /** Готовый `firmware-<env>.bin` последнего релиза Studio (P49), байтами.
   *  Телефон качает Kotlin-плагином: у github.com нет CORS для fetch из окна. */
  releaseBin: (env: string) => invoke<ArrayBuffer>("firmware_release_bin", { env }),
  /** Самолёт на ESP32 по WiFi (P50): паспорт и окно прошивки платы (`GET /ota`). */
  wifiStatus: (host?: string) => invoke<OtaStatus>("firmware_wifi_status", { host: host ?? null }),
  /** Образ по WiFi: байты (телефон) или путь к firmware.bin сборки (ПК). Прогресс — onFlashProgress ("upload"). */
  wifiFlash: (image: Uint8Array | null, opts: { path?: string; name?: string; host?: string }) =>
    invoke<null>("firmware_wifi_flash", image ?? new Uint8Array(0), { headers: { path: opts.path ?? "", name: opts.name ?? "", host: opts.host ?? "" } }),
  /** Ждать, пока плата после прошивки снова ответит в своей сети. */
  wifiWait: (timeoutS?: number, host?: string) => invoke<OtaStatus>("firmware_wifi_wait", { host: host ?? null, timeoutS: timeoutS ?? null }),
  /** Телефон: подключиться к точке платы (окно Android); true — подключено, false — ПК (подключается сам пользователь). */
  wifiJoin: (ssid: string, password: string) => invoke<boolean>("wifi_join", { ssid, password }),
  wifiRelease: () => invoke<null>("wifi_release"),
  portHolders: () => invoke<PortHolder[]>("port_holders"),
  portHoldersKill: (pids: number[]) => invoke<number>("port_holders_kill", { pids }),
  dfuDriverStatus: () => invoke<DriverStatus>("dfu_driver_status"),
  dfuDriverInstall: () => invoke<{ ok: boolean; code: number; message: string }>("dfu_driver_install"),
  platformioInstall: (lang?: string) => invoke<string>("platformio_install", { lang: lang ?? null }),
  setupStatus: () => invoke<SetupStatus>("setup_status"),
  /** Подготовка компьютера; строки — task-log с task = "setup". */
  setupRun: (options: { tools: boolean; driver: boolean; lang?: string }) => invoke<SetupReport>("setup_run", { options }),
  linkStart: (port: string, stm32: boolean) => invoke<void>("link_start", { port, stm32 }),
  linkStop: () => invoke<void>("link_stop"),
  linkSend: (text: string) => invoke<void>("link_send", { text }),
  /** Команда ПК: STX, строка, перевод строки. */
  linkCommand: (command: string) => invoke<void>("link_send", { text: `${STX}${command}\n` }),
  linkPort: () => invoke<string | null>("link_port"),
  /** Чёрный ящик: полёты на плате (по связи). */
  bbList: () => invoke<BoardFlights>("blackbox_list"),
  /** Регуляторы через полётник (ESC passthrough); плата после этого перезагружается. */
  escsRead: () => invoke<EscReport>("escs_read"),
  /** Выгрузить полёт в папку проекта; путь к .bbl. */
  bbDownload: (flight: number, project: string | null) => invoke<string>("blackbox_download", { flight, project }),
  bbFiles: (project: string | null) => invoke<LogFile[]>("blackbox_files", { project }),
  bbRead: (path: string) => invoke<ArrayBuffer>("blackbox_read", { path }),
  /** Симулятор (SITL) борта vehicle в копии исходников dir: собран ли, запущен ли. */
  sitlStatus: (dir: string, vehicle: SimVehicle = "copter") => invoke<SitlStatus>("sitl_status", { dir, vehicle }),
  /** Запустить; имя порта — для linkStart. Запущен другой борт — он останавливается. */
  sitlStart: (dir: string, vehicle: SimVehicle = "copter", craft: string | null = null) =>
    invoke<string>("sitl_start", { dir, vehicle, craft }),
  sitlStop: () => invoke<void>("sitl_stop"),
  /** Стереть настройки симулятора этого борта (craft — id из ангара; останавливает его). */
  sitlReset: (vehicle: SimVehicle = "copter", craft: string | null = null) => invoke<void>("sitl_reset", { vehicle, craft }),
  /** pio run -e sitl (самолёт — sitl-plane); строки — task-log с task = "build". */
  sitlBuild: (dir: string, vehicle: SimVehicle = "copter") => invoke<boolean>("sitl_build", { dir, vehicle }),
};

/** Этап прошивки с телефона: bootloader → erase → write → verify → done, доля 0..1. */
export interface FlashProgress {
  phase: "bootloader" | "erase" | "write" | "verify" | "done" | "upload";
  fraction: number;
}

export interface FlashedBin {
  chip: string;
  bytes: number;
  seconds: number;
}

export function onFlashProgress(handler: (p: FlashProgress) => void): Promise<UnlistenFn> {
  return listen<FlashProgress>("flash-progress", (e) => handler(e.payload));
}

export function onSimFrame(handler: (frame: SimFrame) => void): Promise<UnlistenFn> {
  return listen<{ port: string; data: SimFrame }>("board-sim", (e) => handler(e.payload.data));
}

export interface BoardFlight {
  n: number;
  sectors: number;
  kb: number;
  seconds: number;
  start: number;
}

export interface BoardFlights {
  state: { state?: string; free_kb?: number; total_kb?: number; flights?: number; rate_bps?: number };
  flights: BoardFlight[];
}

export interface LogFile {
  path: string;
  name: string;
  bytes: number;
  modified: number;
}

export function onBlackboxProgress(handler: (p: { flight: number; done: number; total: number }) => void): Promise<UnlistenFn> {
  return listen<{ flight: number; done: number; total: number }>("blackbox-progress", (e) => handler(e.payload));
}

export function onBoardEvents(handlers: {
  live: (port: string, data: LiveFrame) => void;
  id: (port: string, data: Identity) => void;
  scan: (port: string, data: ScanResult) => void;
  line: (port: string, line: string) => void;
  link: (status: LinkStatus) => void;
  /** прошивка на плате не умеет живые данные (старше приложения) */
  noLive: (port: string) => void;
  /** ответ коптера на команду настроек: params, param, rc, modes, set, save… */
  msg: (port: string, kind: string, data: unknown) => void;
  /** MSP: что за прошивка на плате */
  fc: (port: string, data: FcInfo) => void;
}): Promise<UnlistenFn[]> {
  return Promise.all([
    listen<{ port: string; kind: string; data: unknown }>("board-msg", (e) => handlers.msg(e.payload.port, e.payload.kind, e.payload.data)),
    listen<{ port: string; data: FcInfo }>("board-fc", (e) => handlers.fc(e.payload.port, e.payload.data)),
    listen<{ port: string; data: LiveFrame }>("board-live", (e) => handlers.live(e.payload.port, e.payload.data)),
    listen<{ port: string; data: Identity }>("board-id", (e) => handlers.id(e.payload.port, e.payload.data)),
    listen<{ port: string; data: ScanResult }>("board-scan", (e) => handlers.scan(e.payload.port, e.payload.data)),
    listen<{ port: string; line: string }>("board-line", (e) => handlers.line(e.payload.port, e.payload.line)),
    listen<LinkStatus>("board-link", (e) => handlers.link(e.payload)),
    listen<{ port: string }>("board-nolive", (e) => handlers.noLive(e.payload.port)),
  ]);
}

export function onUpdateProgress(handler: (p: { done: number; total: number }) => void): Promise<UnlistenFn> {
  return listen<{ done: number; total: number }>("update-progress", (e) => handler(e.payload));
}

export function onTaskLog(handler: (line: LogLine) => void): Promise<UnlistenFn> {
  return listen<LogLine>("task-log", (e) => handler(e.payload));
}

export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}
