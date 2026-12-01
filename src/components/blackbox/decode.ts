// Разбор журнала в фоне (core/bbworker.ts): час полёта — десятки МБ, окно не
// должно замирать. Нет воркеров — разбор здесь же.

import { decodeFlight, Flight } from "../../core/blackbox";
import type { WorkerReply } from "../../core/bbworker";

export function decode(buffer: ArrayBuffer): Promise<Flight> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("../../core/bbworker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      resolve(decodeFlight(new Uint8Array(buffer)));
      return;
    }
    worker.onmessage = (e: MessageEvent<WorkerReply>) => {
      worker.terminate();
      if ("error" in e.data) reject(new Error(e.data.error));
      else resolve(e.data.flight);
    };
    worker.onerror = () => {
      worker.terminate();
      try {
        resolve(decodeFlight(new Uint8Array(buffer)));
      } catch (err) {
        reject(err);
      }
    };
    worker.postMessage(buffer, [buffer]);
  });
}
