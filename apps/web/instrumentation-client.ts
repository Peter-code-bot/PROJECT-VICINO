import * as Sentry from "@sentry/nextjs";
import { SupabaseClient } from "@supabase/supabase-js";
import { supabaseIntegration } from "@supabase/sentry-js-integration";
import { iniciarSentryNativo, empezarRutaNativa } from "./lib/observability/sentry-nativo";
import { antesDeEnviarError } from "./lib/observability/ruido-conocido";
import { esFalloDeRed } from "./lib/net/fallo-de-red";
import {
  integracionSaneoDeReplay,
  opcionesDeReplay,
  transporteConSaneoDeReplay,
} from "./lib/observability/saneo-replay";
import { alQuedarLibre, telefonoModesto } from "./lib/observability/cuando-grabar";
import { frenarReplayHacia, recordarGrabacion, sePuedeGrabar } from "./lib/observability/freno-de-replay";
import { sanitizeBodySupabase } from "./lib/observability/saneo-supabase";
import { sanearBreadcrumb, sanearEvento, sanearSpanEnviado } from "./lib/observability/saneo-ubicacion";
import { asegurarRandomUuid } from "./lib/nuevo-uuid";

// Lo primero, y sin esperar a nada: Next corre este archivo antes de hidratar, y solo
// cuenta lo que termina en el acto (docs de instrumentation-client, «Polyfills»).
asegurarRandomUuid();

// Anti-double-counting gate (D2): when the Next.js bundle runs inside the
// Capacitor Android WebView, we let @sentry/capacitor handle init instead.
// Without this, every JS error would be reported to both vicino-web and
// vicino-android, burning through the 5K/month free quota in days.
const isCapacitor =
  typeof window !== "undefined" &&
  (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
    ?.isNativePlatform?.() === true;

/**
 * La integracion reporta todo `{ error }` de supabase-js, y tres no son fallos de
 * la app. Quien hizo la consulta recibe el error igual.
 * - La que cancelamos nosotros (VICINO-WEB-20 y 21): el latido de presencia al
 *   ocultar la pantalla. Si avisan lo que se corta por tiempo, que aborta con un
 *   TimeoutError como fetchConLimite, y el cerrojo (lock) de la sesion que robo
 *   otra pestaña, que el navegador tambien llama AbortError.
 * - Un corte de red del telefono: supabase-js le antepone "TypeError: ".
 * - La reseña repetida: ya estaba publicada y la pantalla lo dice.
 */
function noEsUnFallo(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    /^AbortError: (?!.*\block\b)/i.test(error.message) ||
    esFalloDeRed(new Error(error.message.replace(/^TypeError: /, ""))) ||
    error.message === 'duplicate key value violates unique constraint "unique_review_per_sale"'
  );
}

type Pista = Parameters<typeof Sentry.captureException>[1];

/** Como llega una metrica de fondo que no contesto en sus 4 a 8 s. */
const METRICA_LENTA = "TimeoutError: VICINO_METRICA_TIMEOUT";

/**
 * La persona no ve nada, y el latido de presencia sale cada 8 s: con mala señal
 * avisaria una y otra vez mientras la web siga abierta (VICINO-WEB-23). Uno por
 * visita ya dice si esas consultas se volvieron lentas.
 *
 * Va sin excepcion a proposito. Con ella, Replay sube la grabacion de la pantalla
 * hasta por una hora. Y `beforeErrorSampling` no sirve para evitarlo: el SDK marca
 * la sesion antes de preguntar y, pasada una hora, un error de verdad llega sin
 * grabacion.
 *
 * Cual fue se lee en su ultima peticion fallida (migas), que lleva la direccion: el
 * contexto de la integracion trae lo que se mando, y dos de las cuatro no mandan nada.
 */
let metricaLentaAvisada = false;
function avisarMetricaLenta(pista: Pista): void {
  if (metricaLentaAvisada) return;
  metricaLentaAvisada = true;
  Sentry.captureMessage(METRICA_LENTA, { ...pista, level: "warning" });
}

/**
 * Lo unico que @supabase/sentry-js-integration lee del SDK (v8.js:156-232 en
 * 0.3.0). Si una version nueva de la integracion usa algo mas, hay que anadirlo
 * aqui: su tipo (index.d.ts) exige las tres funciones.
 */
const sentryParaSupabase = {
  startInactiveSpan: Sentry.startInactiveSpan,
  captureException: (error: unknown, pista?: Pista) => {
    if (noEsUnFallo(error)) return undefined;
    if (error instanceof Error && error.message === METRICA_LENTA) return avisarMetricaLenta(pista);
    return Sentry.captureException(error, pista);
  },
  addBreadcrumb: Sentry.addBreadcrumb,
  SEMANTIC_ATTRIBUTE_SENTRY_OP: Sentry.SEMANTIC_ATTRIBUTE_SENTRY_OP,
  SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN: Sentry.SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN,
};

if (!isCapacitor) {
  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? "development",
    // Mismo release que el servidor, para que un evento de navegador y uno de
    // servidor del mismo despliegue caigan bajo la misma version.
    release: process.env.NEXT_PUBLIC_RELEASE,
    // ERRORS: capture everything; quota is generous for typical pre-launch.
    sampleRate: 1.0,
    // Conservar muestreo durante verificacion; las cuotas requieren consumo real.
    tracesSampleRate: 1.0,
    // SESSION REPLAY: do NOT record idle sessions; only when an error fires.
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1.0,
    // El href del evento Meta de rrweb y los atributos del DOM de cada
    // grabacion no pasan por ningun gancho de Replay: el unico punto
    // soportado que los ve es el transporte. Este limpia el sobre de Replay
    // (grabacion y replay_event) y manda igual todo lo demas
    // (lib/observability/saneo-replay.ts explica por que).
    transport: transporteConSaneoDeReplay(Sentry.makeFetchTransport),
    integrations: [
      // Replay NO va aqui: se carga despues del arranque (cargarReplay, abajo).
      // NO pasar el namespace `Sentry` entero: un `import * as` usado como VALOR
      // obliga a webpack a dar por usadas todas sus exportaciones y metia el SDK
      // completo (Replay, Feedback, profiling...) en el chunk de arranque.
      supabaseIntegration(SupabaseClient, sentryParaSupabase, {
        tracing: true,
        breadcrumbs: false,
        errors: true,
        // Las metricas de fondo (las RPC *_panel) no se miden: solo el latido, uno
        // cada 8 s, mandaba mas de 3 MB por hora. La unica que una pantalla espera
        // en el navegador es la de «Activos ahora», en el panel de administracion.
        shouldCreateSpan: ({ url }) => !/\/rpc\/\w+_panel$/.test(url.pathname),
        // En el navegador el cuerpo de la escritura viaja en el span (db.body)
        // y en el error: la subida de la verificacion lleva university_name.
        sanitizeBody: sanitizeBodySupabase,
      }),
      // El replay_event (urls visitadas, request.url) no pasa por beforeSend,
      // pero si por los procesadores de las integraciones (prepareEvent).
      integracionSaneoDeReplay(),
    ],
    // Coordenadas fuera de Sentry: /rankings, /mapa y /buscar llevan lat/lng en
    // la URL, y la cache de sesion pide /api/session/home con la cookie de zona
    // en el fragmento. Llegarian en los breadcrumbs, en request.url y en los
    // spans de cada transaccion. Lo mismo la busqueda del panel de admin
    // (/admin/users?q=...). Solo cambia lo que llevan, no que se reporta.
    beforeBreadcrumb: sanearBreadcrumb,
    // Y sin los archivos que baja la pagina: eran dos de cada tres renglones de una carga, y los
    // pagaba el telefono al mandarlos. Se quitan aqui y no con ignoreResourceSpans porque hay que
    // medirlos: el SDK cierra una navegacion en su ultimo renglon, y sin ninguno anota su espera de
    // 1 s aunque la pantalla saliera en 20 ms.
    beforeSendTransaction: (evento) =>
      sanearEvento({ ...evento, spans: evento.spans?.filter(({ op }) => !op?.startsWith("resource.")) }),
    // Los spans que salen sueltos (INP y otros web vitals) no pasan por
    // beforeSendTransaction; los de una transaccion pasan por los dos.
    beforeSendSpan: sanearSpanEnviado,
    // Drop known noise that does not represent real bugs; lo demas, saneado.
    // Es el mismo beforeSend de la app nativa (lib/observability/ruido-conocido.ts).
    beforeSend: antesDeEnviarError,
  });
  if (typeof window !== "undefined" && !telefonoModesto(navigator)) alQuedarLibre(cargarReplay);
} else {
  // Arranca imports del SDK antes de hidratar; el componente es fallback.
  void iniciarSentryNativo().catch(() => {});
}

export function onRouterTransitionStart(url: string, navigationType: "push" | "replace" | "traverse") {
  if (isCapacitor) {
    empezarRutaNativa(url, window.location.pathname);
  } else {
    // Antes que nada: hacia /pagar la grabacion se detiene aqui, no al pintar esa pagina.
    frenarReplayHacia(url);
    Sentry.captureRouterTransitionStart(url, navigationType);
  }
}

/**
 * Session Replay (rrweb) es de lo mas pesado del SDK y no hace falta para
 * arrancar. Antes iba en `integrations` de Sentry.init, o sea dentro del chunk
 * principal que TODOS descargan y evaluan antes de hidratar, incluida la app
 * Android, que ni siquiera usa Replay (alli Sentry lo inicia @sentry/capacitor).
 * Patron de la guia de Replay de Sentry para Next.js: import dinamico +
 * addIntegration. Plan Android 3-oct-2026, Fase 3.1.
 *
 * Al arrancar copia la pantalla entera, y otra vez cada minuto. A un cuarto de la
 * velocidad de una laptop son 0.4 de los 1.9 s que Inicio pasa sin responder al
 * abrir (23-dic-2026): por eso espera, y en un telefono modesto no graba.
 */
async function cargarReplay(): Promise<void> {
  try {
    const { replayIntegration } = await import("@sentry/nextjs");
    // Pago al recibir, B15. Va aqui y no antes: mientras tanto pudo cambiar de pantalla, o ir a medio camino.
    if (!sePuedeGrabar()) return;
    // Marketplace data is PII-heavy (names, addresses, prices, messages).
    // Keep aggressive defaults — D4 in the integration plan. Ademas:
    // beforeAddRecordingEvent limpia los spans y migas propios de Replay, sin
    // cabeceras ni cuerpos de red, y sin compresion del SDK para que el
    // transporte pueda limpiar la grabacion (opcionesDeReplay).
    const grabacion = replayIntegration(opcionesDeReplay());
    recordarGrabacion(grabacion);
    Sentry.addIntegration(grabacion);
  } catch {
    // Sin Replay los errores se siguen reportando; no vale la pena tirar nada.
  }
}
