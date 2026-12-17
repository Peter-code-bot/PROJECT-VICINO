/**
 * Reportes a mano a Sentry (captureException y captureMessage) desde codigo
 * que tambien corre en la app nativa.
 *
 * POR QUE NO @sentry/nextjs A SECAS. En la app, instrumentation-client.ts no
 * inicia @sentry/nextjs (para no contar dos veces cada error) y quien reporta es
 * @sentry/capacitor con @sentry/react 10.43. Son copias distintas de
 * @sentry/core y el carrier de Sentry va por version exacta, asi que alli un
 * captureException de @sentry/nextjs no tiene cliente: devuelve un eventId y
 * tira el evento sin avisar (lo explica capacitor-init.tsx). Asi se perdian en
 * la app los reportes de push, permisos, cuentas, cierre de sesion, subidas,
 * MapKit y el error global.
 *
 * Aqui se reporta con el SDK que este iniciado: @sentry/nextjs si tiene cliente
 * (la web, el servidor, edge) y, si no, el de la app, despues de esperar a que
 * arranque. Los dos tienen el mismo beforeSend (antesDeEnviarError): el ruido
 * conocido fuera y lo demas saneado. En codigo de cliente no se llama a
 * captureException ni captureMessage de @sentry/nextjs directamente: lo vigila
 * una prueba de reportar.test.ts.
 */
import * as Sentry from "@sentry/nextjs";
import { sdkDeLaApp } from "./sentry-nativo";

/** Lo que acompana al reporte. Es lo mismo en los dos SDK. */
export interface ContextoDeReporte {
  level?: "fatal" | "error" | "warning" | "log" | "info" | "debug";
  tags?: Record<string, string | number | boolean | null | undefined>;
  contexts?: Record<string, Record<string, unknown> | undefined>;
  extra?: Record<string, unknown>;
}

type SdkDeLaApp = NonNullable<Awaited<ReturnType<typeof sdkDeLaApp>>>;

function reportar(enLaWeb: () => void, enLaApp: (sdk: SdkDeLaApp) => void): void {
  if (Sentry.getClient()) {
    enLaWeb();
    return;
  }
  // Si el SDK de la app no llego a arrancar, el reporte se pierde, como antes,
  // pero sin reventar a quien reporta.
  void sdkDeLaApp()
    .then((sdk) => {
      if (sdk) enLaApp(sdk);
    })
    .catch(() => {});
}

export function reportarError(error: unknown, contexto?: ContextoDeReporte): void {
  reportar(
    () => Sentry.captureException(error, contexto),
    (sdk) => sdk.captureException(error, contexto),
  );
}

export function reportarMensaje(mensaje: string, contexto?: ContextoDeReporte): void {
  reportar(
    () => Sentry.captureMessage(mensaje, contexto),
    (sdk) => sdk.captureMessage(mensaje, contexto),
  );
}
