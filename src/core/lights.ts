// Огни (выход LIGHT): режимы Config::LIGHT_MODE и узоры LightController.h
// прошивки — словами для человека.

import { t } from "../i18n";

/** Config::LightMode → описание. */
export function lightModeText(mode: string): string {
  switch (mode) {
    case "OFF":
      return t("не горят");
    case "ON":
      return t("горят постоянно");
    case "DIM":
      return t("горят вполсилы");
    case "STROBE":
      return t("строб: двойная вспышка раз в секунду");
    case "STATUS":
      return t("по состоянию: DISARM — вспышка, ARM — горят, автопилот — мигают");
    default:
      return mode || "—";
  }
}

/** LightController::Pattern из живого кадра ("lightp") → что сейчас делает свет. */
export function lightPatternText(pattern: string | undefined): string {
  switch (pattern) {
    case "OFF":
      return t("выключен");
    case "ON":
      return t("горит");
    case "DIM":
      return t("вполсилы");
    case "STROBE":
      return t("строб");
    case "STATUS":
      return t("по состоянию");
    case "FIND_ME":
      return t("«найди меня»");
    case "FAILSAFE":
      return t("потеря связи — строб");
    case "TEST":
      return t("проверка");
    default:
      return pattern ?? "—";
  }
}
