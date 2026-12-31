export const LIMITE_LECTURA_MS = 15_000;
/** La confirmacion legal se lee antes de responder cada pagina con sesion: mientras dura no se ve nada. */
const LIMITE_CONFIRMACION_MS = 5_000;
/** Lo que la pagina espera y puede salir sin ello: por que se cobra cada precio, que era lo guardado, que cambio legal viene. */
const LIMITE_DE_LO_QUE_ACOMPANA_MS = 3_000;
/** El motivo del corte cuando el proceso estuvo suspendido con la lectura a medias. */
export const LECTURA_SUSPENDIDA = "VICINO_READ_SUSPENDED";
/** Un proceso ocupado retrasa un reloj milisegundos; uno suspendido, lo que tarde en despertar. */
const HUECO_DE_SUSPENSION_MS = 5_000;

/**
 * Mira el reloj cada segundo y recuerda si el proceso se salto un tramo. Mirarlo
 * solo al final no basta: si despierta a los 18 s, el corte de los 15 parece
 * apenas atrasado; si despierta antes, ni eso.
 */
function vigilarSuspension(): { huboSuspension: () => boolean; parar: () => void } {
  let ultimaVez = Date.now();
  let suspendido = false;
  const mirar = () => {
    const ahora = Date.now();
    suspendido ||= ahora - ultimaVez > HUECO_DE_SUSPENSION_MS;
    ultimaVez = ahora;
    return suspendido;
  };
  const pulso = setInterval(mirar, 1_000);
  return { huboSuspension: mirar, parar: () => clearInterval(pulso) };
}

// Manifiesto de solo lectura: cuerpo efectivo STABLE de 20260826400000,
// firma antigua retirada en 20260826410000. Solo SELECT, funciones integradas,
// auth.uid y PostGIS; no mutaciones. Las demas RPC quedan excluidas.
// La confirmacion legal es la de 20261011120000: solo SELECT y RAISE. Las de la
// lista de chats son las de 20261227000600: STABLE y solo SELECT.
// unidades_de_precio es la de 20261228000200: un SELECT. buscar_publicaciones,
// la de 20261229000100: STABLE y solo SELECT; contar_seguidores, la de 20261229000500, y
// contar_ofertas, la de 20261229000700: igual. titulos_de_mis_guardados, la de
// 20261229001600: STABLE y un SELECT. zona_de_mi_solicitud, la de 20261231000100: igual.
// ver_solicitud_de_borrado, la de 20261229000300: STABLE y un SELECT; sin el corte,
// su pagina no llega a decir que no pudo consultarla.
// avisos_legales_pendientes, la de 20260826380000: STABLE y un SELECT. La esperan en
// cada pagina el marco de la app y el de «Mi tienda», y los dos salen igual sin ella.
const RPC_CONFIRMACION = "/rest/v1/rpc/estado_confirmacion_legal";
const RPC_UNIDADES = "/rest/v1/rpc/unidades_de_precio";
const RPC_GUARDADOS = "/rest/v1/rpc/titulos_de_mis_guardados";
const RPC_AVISOS_LEGALES = "/rest/v1/rpc/avisos_legales_pendientes";
const RPC_ZONA = "/rest/v1/rpc/zona_de_mi_solicitud";
const LIMITE_PROPIO_MS = new Map([
  [RPC_CONFIRMACION, LIMITE_CONFIRMACION_MS], [RPC_UNIDADES, LIMITE_DE_LO_QUE_ACOMPANA_MS], [RPC_GUARDADOS, LIMITE_DE_LO_QUE_ACOMPANA_MS],
  [RPC_ZONA, LIMITE_DE_LO_QUE_ACOMPANA_MS], [RPC_AVISOS_LEGALES, LIMITE_DE_LO_QUE_ACOMPANA_MS],
]);
const RPC_LECTURA = new Set([RPC_CONFIRMACION, RPC_UNIDADES, RPC_GUARDADOS, RPC_ZONA, RPC_AVISOS_LEGALES, "/rest/v1/rpc/buscar_publicaciones", "/rest/v1/rpc/contar_ofertas", "/rest/v1/rpc/contar_seguidores", "/rest/v1/rpc/search_nearby_products_v4", "/rest/v1/rpc/search_map_publications_v1", "/rest/v1/rpc/search_map_publications_v2", "/rest/v1/rpc/registration_email_exists", "/rest/v1/rpc/home_guest_requests_preview", "/rest/v1/rpc/home_guest_communities_preview", "/rest/v1/rpc/home_guest_posts_preview", "/rest/v1/rpc/mi_perfil", "/rest/v1/rpc/mis_chats", "/rest/v1/rpc/mis_chats_sin_leer", "/rest/v1/rpc/ver_solicitud_de_borrado"]);

/** Por que se corto una señal. Chrome trae `reason` desde el 98; antes, el error de siempre al cancelar. */
const motivoDe = (senal: AbortSignal | null | undefined): unknown =>
  senal?.reason ?? new DOMException("The operation was aborted.", "AbortError");

/** Adaptador PostgREST: bufferiza JSON, no sirve para Storage ni streaming.
 * El presupuesto incluye cuerpo y cabeceras, pero no la obtencion previa del
 * token por Supabase. Abort no implica rollback; no limita escrituras.
 */
export function fetchConLimite(original: typeof fetch, supabaseUrl: string): typeof fetch {
  const origin = new URL(supabaseUrl).origin;
  return async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request ? request.url : String(input), origin);
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    if (url.origin === origin && method === "POST"
      && (url.pathname === "/rest/v1/rpc/actualizar_presencia_panel" || url.pathname === "/rest/v1/rpc/registrar_interaccion_panel")) {
      // El WebView puede suspender la página al salir o al seguir un enlace.
      return original(input, { ...init, keepalive: true });
    }
    const selected = url.origin === origin && (
      ((method === "GET" || method === "HEAD") && /^\/rest\/v1\/[^/]+$/.test(url.pathname) && url.pathname !== "/rest/v1/rpc") ||
      ((method === "GET" || method === "HEAD" || method === "POST") && RPC_LECTURA.has(url.pathname))
    );
    if (!selected) return original(input, init);

    const caller = init?.signal !== undefined ? init.signal : request?.signal;
    if (caller?.aborted) throw motivoDe(caller);
    const controller = new AbortController();
    // Aparte de la señal: un WebView viejo la corta sin guardar por que (VICINO-WEB-2B).
    let motivo: unknown;
    const cortar = (porque: unknown) => {
      motivo ??= porque;
      controller.abort(porque);
    };
    const cancel = () => cortar(motivoDe(caller));
    caller?.addEventListener("abort", cancel, { once: true });
    const vigia = vigilarSuspension();
    const timer = setTimeout(() => {
      cortar(new DOMException(vigia.huboSuspension() ? LECTURA_SUSPENDIDA : "VICINO_READ_TIMEOUT", "TimeoutError"));
    }, LIMITE_PROPIO_MS.get(url.pathname) ?? LIMITE_LECTURA_MS);
    try {
      const response = await original(input, { ...init, signal: controller.signal });
      const bytes = await response.arrayBuffer();
      if (controller.signal.aborted) throw motivo;
      return new Response(method === "HEAD" || [204, 205, 304].includes(response.status) ? null : bytes, {
        status: response.status, statusText: response.statusText, headers: response.headers,
      });
    } catch (error) {
      if (controller.signal.aborted) throw motivo;
      throw error;
    } finally {
      clearTimeout(timer);
      vigia.parar();
      caller?.removeEventListener("abort", cancel);
    }
  };
}
