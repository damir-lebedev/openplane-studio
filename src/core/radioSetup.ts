// «Настройка с пульта» (188): PID, расходы, VTX из Lua-скриптов Betaflight на
// EdgeTX — прошивка отвечает на их MSP через CRSF (plane: copter/CrsfMsp.h)
// и GHST (115b, copter/GhstTelemetry.h: тот же провод, полудуплекс), FPort
// (115b, copter/RxTelemetry.h FportMsp: кусками в окна телеметрии).
// Здесь — что для этого должно быть на плате, по шагам.

import { N_ } from "../i18n";
import { CopterBoard } from "./copterParams";

export interface RadioStep {
  key: "crsf" | "telemetry" | "lua" | "menu";
  /** null — проверить нельзя (на стороне пульта) */
  ok: boolean | null;
  title: string;
  hint: string;
  /** одна настройка исправляет шаг */
  fix?: { name: string; value: string; label: string };
}

const val = (b: CopterBoard, name: string) => String(b.params[name]?.value ?? "").toUpperCase();

export function radioSetupSteps(b: CopterBoard): RadioStep[] {
  const provider = val(b, "serialrx_provider");
  const ghost = provider === "GHST";
  const fport = provider === "FPORT";
  const oneWire = val(b, "serialrx_halfduplex") === "ON";
  const crsf = provider === "CRSF" || ((ghost || fport) && oneWire);
  // у FPort ответ идёт всегда, crsf_telemetry — только CRSF и GHST
  const telemetry = fport || val(b, "crsf_telemetry") !== "OFF";
  return [
    {
      key: "crsf",
      ok: crsf,
      title: N_("Приёмник по CRSF, GHST или FPort"),
      hint: ghost
        ? oneWire
          ? N_("ImmersionRC Ghost — запросы и ответы идут тем же проводом, что и стики (на TX платы). Телеметрия — в режимах Normal, Race, Long Range, Race250.")
          : N_("Ghost отвечает пульту только по одному проводу: сигнальный — на TX платы и serialrx_halfduplex = ON.")
        : fport
          ? oneWire
            ? N_("FrSky F.Port — запросы с пульта и ответы идут тем же проводом, что и стики (на TX платы), по 6 байт в окно телеметрии: страницы грузятся медленнее, чем по CRSF.")
            : N_("F.Port отвечает пульту только по одному проводу: на TX платы и serialrx_halfduplex = ON.")
          : crsf
            ? N_("ExpressLRS или Crossfire — запросы с пульта идут тем же проводом, что и стики.")
            : N_("Настройка с пульта работает с CRSF (ExpressLRS, Crossfire), GHST (Ghost) и FPort (FrSky). С SBUS и IBUS обратного канала нет."),
      fix: (ghost || fport) && !oneWire ? { name: "serialrx_halfduplex", value: "ON", label: N_("Один провод (полудуплекс)") } : undefined,
    },
    {
      key: "telemetry",
      ok: telemetry,
      title: N_("Телеметрия в пульт"),
      hint: telemetry
        ? N_("Ответы идут вместо кадров телеметрии. В ELRS Lua «Telem Ratio» 1:2–1:8 — страницы грузятся быстрее.")
        : N_("Без телеметрии полётник не отвечает пульту: страницы в Lua не загрузятся."),
      fix: telemetry ? undefined : { name: "crsf_telemetry", value: "ON", label: N_("Включить телеметрию") },
    },
    {
      key: "lua",
      ok: null,
      title: N_("Lua-скрипты Betaflight на SD пульта"),
      hint: N_("Пульт по USB — режим «USB Storage (SD)». Скрипты кладутся в SCRIPTS/TOOLS, свои файлы на карте остаются."),
    },
    {
      key: "menu",
      ok: null,
      title: N_("На пульте: SYS → Tools → Betaflight setup"),
      hint: N_("PID, расходы, фильтры, VTX — изменения сохраняются кнопкой «Save» в меню скрипта; без ARM. VTX Administrator в ELRS Lua тоже работает."),
    },
  ];
}

/** Всё на плате готово (остальное — на пульте). */
export const radioReady = (b: CopterBoard) => radioSetupSteps(b).every((s) => s.ok !== false);
