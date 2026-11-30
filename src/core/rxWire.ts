// 117 · Провод приёмника: на какую ножку UART, какая полярность и идёт ли
// по нему телеметрия — из serialrx_provider, serialrx_inverted и
// serialrx_halfduplex (как в прошивке: rc/RxLine.h). Картинка карточки
// «Провод приёмника» во вкладке «Приёмник».

import { N_ } from "../i18n";

export interface RxWire {
  /** ножка платы, к которой идёт сигнал приёмника */
  pin: "RX" | "TX";
  /** сигнал инвертирован (SBUS, FPort — так задуманы) */
  inverted: boolean;
  /** по этому же проводу назад идёт телеметрия */
  telemetry: boolean;
  /** второй провод (TX платы → RX приёмника) нужен */
  twoWires: boolean;
  /** что подсказать пилоту (ключ перевода), если есть */
  hint?: string;
}

const NATIVELY_INVERTED = new Set(["SBUS", "FPORT"]);
/** протоколы, где плата отвечает приёмнику тем же UART */
const REPLIES = new Set(["CRSF", "FPORT", "SRXL2"]);

export function rxWire(provider: string, invertedSetting: boolean, halfDuplexSetting: boolean): RxWire {
  const p = provider.toUpperCase();
  // SRXL2 — всегда один провод: прошивка включает полудуплекс сама (rc/RcReceiver.h)
  const halfDuplex = halfDuplexSetting || p === "SRXL2";
  const inverted = NATIVELY_INVERTED.has(p) !== invertedSetting;
  const replies = REPLIES.has(p);
  const wire: RxWire = {
    pin: halfDuplex ? "TX" : "RX",
    inverted,
    telemetry: replies,
    twoWires: replies && !halfDuplex,
  };
  if (p === "FPORT" && !halfDuplex) wire.hint = N_("FPort обычно одним проводом: включите serialrx_halfduplex и подключите приёмник к TX — так дойдёт и телеметрия.");
  else if (p === "FPORT" && inverted) wire.hint = N_("На F405 один провод с инверсией не работает: возьмите неинвертированный выход F.Port приёмника и serialrx_inverted = ON.");
  else if (p === "SBUS" && inverted) wire.hint = N_("На F405 SBUS — на площадку SBUS платы (там инвертор); с неинвертированного выхода приёмника — serialrx_inverted = ON.");
  else if (halfDuplex && !replies) wire.hint = N_("Этот протокол ничего не шлёт приёмнику — один провод на TX не нужен, хватит RX.");
  return wire;
}
