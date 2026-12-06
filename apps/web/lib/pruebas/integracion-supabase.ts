/**
 * La integracion real de Supabase para Sentry (@supabase/sentry-js-integration
 * 0.3.0) con un Sentry de mentira y un PostgREST que siempre responde con
 * error. Cada llamada deja lo que de verdad saldria hacia Sentry: el db.body
 * del span y el contexts.supabase del error. Sin red: el fetch es falso.
 *
 * Es el mismo arnes que saneo-supabase.test.ts y saneo-filtros.test.ts llevan
 * copiado dentro; cuando esos cambios entren pueden importar este.
 */
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { supabaseIntegration } from "@supabase/sentry-js-integration";

export type SanitizeBody = (tabla: string, clave: string, valor: unknown) => unknown;

export type Grabacion = {
  spans: (Record<string, unknown> | undefined)[];
  contextos: (Record<string, unknown> | undefined)[];
};

function crearClienteSintetico(fetchFalso: typeof fetch) {
  return createClient("https://sintetico.supabase.invalid", "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });
}

export type ClienteSintetico = ReturnType<typeof crearClienteSintetico>;

export async function conIntegracionReal(
  sanitizeBody: SanitizeBody,
  prueba: (cliente: ClienteSintetico, grabacion: Grabacion) => Promise<void>,
): Promise<void> {
  const grabacion: Grabacion = { spans: [], contextos: [] };
  const sentryFalso = {
    startInactiveSpan(opciones: { attributes?: Record<string, unknown> }) {
      grabacion.spans.push(opciones.attributes);
      return { setAttribute() {}, setStatus() {}, end() {} };
    },
    captureException(_error: unknown, contexto?: { contexts?: Record<string, unknown> }) {
      grabacion.contextos.push(contexto?.contexts);
    },
    addBreadcrumb() {},
    SEMANTIC_ATTRIBUTE_SENTRY_OP: "sentry.op",
    SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN: "sentry.origin",
  };
  const integracion = supabaseIntegration(SupabaseClient, sentryFalso, {
    tracing: true,
    breadcrumbs: false,
    errors: true,
    sanitizeBody,
  }) as { setupOnce: () => void; _restore?: () => void };
  integracion.setupOnce();
  try {
    const fetchFalso: typeof fetch = async () =>
      new Response(JSON.stringify({ code: "42501", message: "sintetico", details: "sintetico", hint: null }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    await prueba(crearClienteSintetico(fetchFalso), grabacion);
  } finally {
    integracion._restore?.();
  }
}

/** El db.body del span y el contexts.supabase.body del error de la ultima llamada. */
export function cuerposDeLaUltima(grabacion: Grabacion): { span: unknown; error: unknown } {
  return {
    span: grabacion.spans.at(-1)?.["db.body"],
    error: (grabacion.contextos.at(-1)?.supabase as { body?: unknown } | undefined)?.body,
  };
}
