// Запал (выход PYRO): состояния PyroController.h прошивки и настройки
// PYRO_* — словами для человека.

import { locale, t } from "../i18n";

const sec = (ms: number) => (Math.round(ms / 100) / 10).toLocaleString(locale());

/** PyroController::State из живого кадра ("pyro", "pyroh" — сколько ещё держать, мс). */
export function pyroStateText(state: string | undefined, holdLeftMs = 0): string {
  switch (state) {
    case "safe":
      return t("закрыт: тумблер сначала опустить");
    case "ready":
      return t("готов: сработает, если держать тумблер");
    case "hold":
      return t("тумблер держат — ещё {s} с", { s: sec(holdLeftMs) });
    case "fire":
      return t("импульс!");
    case "test":
      return t("проверка: ключ открыт");
    case "spent":
      return t("сработал — заблокирован до сброса");
    default:
      return state ?? "—";
  }
}

/** Как сработает: длина импульса, удержание, ARM, failsafe. */
export function pyroRuleText(pulseMs: number, holdMs: number, armedOnly: boolean, failsafeMs: number): string {
  const base = armedOnly
    ? t("Импульс {p} с, если держать тумблер {h} с в ARM.", { p: sec(pulseMs), h: sec(holdMs) })
    : t("Импульс {p} с, если держать тумблер {h} с (и без ARM).", { p: sec(pulseMs), h: sec(holdMs) });
  const fs = failsafeMs > 0
    ? t("При потере связи в ARM дольше {f} с — сработает сам.", { f: sec(failsafeMs) })
    : t("При потере связи не срабатывает.");
  return `${base} ${fs}`;
}
