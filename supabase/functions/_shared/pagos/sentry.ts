// Alertas de pagos a Sentry (solo Deno). Version fijada: @sentry/deno@10.75.2
// (`npm view @sentry/deno@10.75.2 version`, 16-dic-2026).
//
// Solo `captureMessage('pagos.alerta')` con el tipo de alerta como tag e ids
// internos (uuid) como extra: nunca codigos, montos con nombre, textos de
// usuarios ni mensajes del proveedor. Sin DSN no se inicia nada.
import * as Sentry from "npm:@sentry/deno@10.75.2";

import { soloIdsInternos } from "./contrato.ts";
import type { Avisar } from "./tipos.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const ALERTA = /^[a-z_]{1,40}$/;

export function iniciarSentry(dsn: string | null): Avisar {
  if (!dsn) return () => {};
  Sentry.init({
    dsn,
    sendDefaultPii: false,
    // Sin integraciones por defecto: nada de breadcrumbs de fetch ni de consola.
    defaultIntegrations: false,
    tracesSampleRate: 0,
  });
  return (alerta, ids) => {
    try {
      Sentry.captureMessage("pagos.alerta", {
        level: "warning",
        tags: { alerta: ALERTA.test(alerta) ? alerta : "desconocida" },
        extra: soloIdsInternos(ids),
      });
      // La funcion puede terminar antes del envio: se espera al fondo.
      const envio = Sentry.flush(2000).catch(() => false);
      if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(envio);
    } catch {
      // Una alerta que no llega a Sentry sigue en pagos_alertas.
    }
  };
}
