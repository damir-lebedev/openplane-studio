// Короткие русские имена режимов, функций и крутилок для карточек. Новый
// режим в прошивке без имени здесь покажется как есть (имя из прошивки).

import { N_, t } from "../i18n";
import { Binding, Manifest } from "./manifest";
import { ItemKind, itemById } from "./rules";

const MODES: Record<string, string> = {
  MODE_MANUAL: N_("Ручной"),
  MODE_STABILIZE: N_("Стабилизация"),
  MODE_AUTO_TAKEOFF: N_("Автовзлёт с полосы"),
  MODE_ALT_HOLD: N_("Удержание высоты"),
  MODE_ACRO: N_("Акро"),
  MODE_CRUISE: N_("Круиз"),
  MODE_LOITER: N_("Круги"),
  MODE_RTH: N_("Домой"),
  MODE_LAUNCH: N_("Автовзлёт с руки"),
  MODE_AUTO_LAND: N_("Автопосадка"),
  MODE_SOARING: N_("Парение"),
  MODE_RESCUE: N_("Спасите"),
  MODE_AUTO: N_("По точкам"),
};

const FEATURES: Record<string, string> = {
  FLAPS: N_("Закрылки"),
  AIRBRAKE: N_("Воздушный тормоз"),
  AUTO_TRIM: N_("Автотриммер"),
  TURN_COORDINATION: N_("Координация разворота"),
  MOTOR_KILL: N_("Мотор выключен"),
  BEEPER: N_("Пищалка «я здесь»"),
  PAYLOAD_DROP: N_("Сброс груза"),
  GEOFENCE: N_("Геозабор"),
  HOME_RESET: N_("Дом здесь"),
  CAMERA_STAB: N_("Стабилизация камеры"),
  MOTOR_REVERSE: N_("Реверс мотора"),
};

const KNOBS: Record<string, string> = {
  STAB_GAIN: N_("Сила стабилизации"),
  MAX_BANK: N_("Предельный крен"),
  CRUISE_SPEED: N_("Скорость круиза"),
  FLAPS: N_("Закрылки плавно"),
  CAMERA_TILT: N_("Наклон камеры"),
  RATES: N_("Чувствительность стиков"),
  LOITER_RADIUS: N_("Радиус кругов"),
  THROTTLE_LIMIT: N_("Предел газа"),
};

export function itemLabel(kind: ItemKind, id: string): string {
  const map = kind === "mode" ? MODES : kind === "feature" ? FEATURES : KNOBS;
  return map[id] ? t(map[id]) : id.replace(/^MODE_/, "");
}

/** «Домой (RTH)». */
export function itemTitle(manifest: Manifest, kind: ItemKind, id: string): string {
  const name = itemById(manifest, kind, id)?.name ?? id.replace(/^MODE_/, "");
  const label = itemLabel(kind, id);
  return label === name ? name : `${label} (${name})`;
}

/** Строка раскладки: «SwC: вверх — Ручной, середина — Стабилизация, вниз — Автовзлёт». */
export function bindingText(_manifest: Manifest, b: Binding): string {
  const ch = b.channel.replace(/^SW/, "Sw").replace(/^VR/, "Vr");
  switch (b.kind) {
    case "modes": {
      const pos = b.modes.length === 3 ? [t("вверх"), t("середина"), t("вниз")] : [t("вверх"), t("вниз")];
      return `${ch}: ${b.modes.map((m, i) => `${pos[i]} — ${itemLabel("mode", m)}`).join(", ")}`;
    }
    case "mode":
      return t("{ch} вниз: {m} поверх любого режима", { ch, m: itemLabel("mode", b.mode) });
    case "feature":
      return t("{ch} вниз: {f}", { ch, f: itemLabel("feature", b.feature) });
    case "knob":
      return `${ch}: ${itemLabel("knob", b.knob).toLowerCase()}`;
  }
}

export function channelTitle(name: string): string {
  return name.replace(/^SW/, "Sw").replace(/^VR/, "Vr");
}

/** Протоколы приёмника (Config::RX_PROTOCOL). */
export const RECEIVERS: { id: string; title: string; desc: string }[] = [
  { id: "IBUS", title: "iBUS", desc: N_("FlySky: приёмники FS-iA6B, FS-iA10B (пульты FS-i6, FS-i6X)") },
  { id: "SBUS", title: "SBUS", desc: N_("FrSky, Futaba, RadioMaster, Jumper и другие — выход SBUS приёмника") },
  { id: "CRSF", title: "CRSF / ExpressLRS", desc: N_("ExpressLRS, TBS Crossfire и Tracer") },
  { id: "GHST", title: "GHST / Ghost", desc: N_("ImmersionRC Ghost: приёмники Atto, Zepto, Hybrid") },
  { id: "FPORT", title: "FPort", desc: N_("FrSky F.Port: R-XSR, RXSR, Archer — стики и телеметрия одним проводом") },
  { id: "SPEK2048", title: "Spektrum DSMX", desc: N_("Спутник Spektrum DSMX / DSM2 2048 (11 мс)") },
  { id: "SPEK1024", title: "Spektrum DSM2", desc: N_("Старый спутник Spektrum DSM2 1024 (22 мс)") },
  { id: "SRXL2", title: "Spektrum SRXL2", desc: N_("Spektrum SPM4651T, SPM4650 и другие с SRXL2 — стики и телеметрия одним проводом") },
];

export function receiverTitle(id: string): string {
  return RECEIVERS.find((r) => r.id === id)?.title ?? id;
}

/** Как подключить приёмник: провода на пины платы. */
export function receiverWiring(id: string, rx: string, tx: string): string {
  if (id === "SBUS") return t("Провод с выхода SBUS приёмника — на {rx}, питание 5 В. Инвертор не нужен: сигнал переворачивает сам UART платы.", { rx });
  if (id === "CRSF") return t("TX приёмника — на {rx}, RX приёмника — на {tx}, питание 5 В. Скорость 420000 — как у ExpressLRS по умолчанию.", { rx, tx });
  if (id === "GHST") return t("Сигнальный провод Ghost — на {tx} и serialrx_halfduplex = ON, питание 5 В: тем же проводом идут стики, телеметрия в пульт и настройка с пульта. Только стики — можно на {rx}.", { rx, tx });
  if (id === "FPORT") return t("Провод F.Port приёмника — на {rx}, питание 5 В. Сигнал инвертированный, его переворачивает сам UART платы. Телеметрия и настройка с пульта (Lua) — одним проводом на {tx} и serialrx_halfduplex = ON.", { rx, tx });
  if (id === "SRXL2") return t("Сигнальный провод SRXL2 — на {tx} (прошивка сама включает один провод), питание 3.3 В у SPM4651T. Порядок каналов Spektrum — TAER. Привязка — кнопкой ниже.", { tx });
  if (id === "SPEK1024" || id === "SPEK2048") return t("Данные спутника — на {rx}, питание только 3.3 В (от 5 В спутник сгорит). Привязка — через основной приёмник Spektrum или с полётника (spektrum_sat_bind). Порядок каналов Spektrum — TAER: прошивка переставит сама.", { rx });
  return t("Провод с разъёма iBUS приёмника (у FS-iA6B — «iBUS servo») — на {rx}, питание 5 В.", { rx });
}

/** Кадров от приёмника нет — что проверить. */
export function receiverSilentHint(id: string): string {
  if (id === "SBUS") return t("Кадров от приёмника нет — проверьте провод SBUS и питание; в настройках приёмника выход должен быть SBUS, а не PPM.");
  if (id === "CRSF") return t("Кадров от приёмника нет — проверьте, что TX приёмника идёт на RX платы, и питание; ExpressLRS: приёмник привязан к передатчику (одна binding phrase и версия).");
  if (id === "GHST") return t("Кадров от приёмника нет — проверьте сигнальный провод Ghost (на TX платы при serialrx_halfduplex = ON, иначе на RX) и питание; приёмник привязан к модулю (светодиод горит ровно).");
  if (id === "FPORT") return t("Кадров от приёмника нет — проверьте провод F.Port и питание; в приёмнике должна стоять прошивка FPort (не SBUS/SmartPort), а инвертированный выход — на RX платы.");
  if (id === "SPEK1024" || id === "SPEK2048") return t("Кадров от спутника нет — проверьте провод данных и питание 3.3 В; DSMX — SPEK2048, старый DSM2 22 мс — SPEK1024; спутник привязан (светодиод горит ровно).");
  if (id === "SRXL2") return t("Кадров от приёмника нет — сигнальный провод SRXL2 должен идти на TX платы, приёмник — привязан к пульту (светодиод горит ровно); после смены протокола передёрните питание.");
  return t("Кадров от приёмника нет — проверьте провод iBUS и питание приёмника.");
}
