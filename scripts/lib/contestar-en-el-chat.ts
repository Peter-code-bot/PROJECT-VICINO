/**
 * Contestar desde el chat como lo hace una tienda: la accion de verdad (apps/web) sobre la base de PGlite, con la sesion
 * de esa tienda y el Meta fingido que se le de. El entorno (banderas, claves) lo pone quien la llama, antes y durante.
 */
import assert from "node:assert/strict";
import { cargarReal, sentryEspia } from "../../apps/web/lib/pruebas/cargar-real";
import { como, llamar, type Base, type ErrorDeLaBase, type Fila, type Red } from "./pglite-redes";

type Acciones = typeof import("../../apps/web/app/(marketplace)/chat/redes/actions") &
  typeof import("../../apps/web/app/(marketplace)/chat/whatsapp/actions");

/** supabase-js no lanza el error de la base: lo devuelve. */
const comoSupabase = (pedido: Promise<unknown>) => pedido.then(
  (data) => ({ data, error: null }),
  ({ code, message }: ErrorDeLaBase) => ({ data: null, error: { code, message } }),
);

/** Las dos lecturas de la cuenta, como las contesta PostgREST. */
const LECTURAS: Record<string, string> = {
  "canales_whatsapp * negocio_id": "select to_jsonb(c) as fila from public.canales_whatsapp c where c.negocio_id = $1",
  "conversaciones_meta canales_meta(*) id": `select jsonb_build_object('canales_meta', to_jsonb(c)) as fila
    from public.conversaciones_meta v left join public.canales_meta c on c.id = v.canal_id where v.id = $1`,
};

const sesionDe = (db: Base, tienda: string, antesDePreparar: () => Promise<unknown>) => ({
  auth: { getUser: async () => ({ data: { user: { id: tienda } } }) },
  rpc: async (funcion: string, argumentos: Fila) => {
    if (funcion.startsWith("preparar")) await antesDePreparar();
    return comoSupabase(llamar(db, "authenticated", tienda, funcion, JSON.parse(JSON.stringify(argumentos)) as Fila));
  },
  from: (tabla: string) => ({ select: (columnas: string) => ({ eq: (columna: string, valor: string) => ({
    maybeSingle: () => {
      const sql = LECTURAS[`${tabla} ${columnas} ${columna}`];
      assert.ok(sql, `una lectura que esta prueba no conoce: ${tabla} ${columnas} ${columna}`);
      return comoSupabase(como<{ fila: Fila }>(db, "authenticated", tienda, sql, [valor]).then(([primera]) => primera?.fila ?? null));
    },
  }) }) }),
});

interface Respuesta {
  tienda: string;
  red: Red;
  conversacion: string;
  meta: typeof fetch;
  /** Lo que pasa cuando ya se pidio la llave y todavia no se prepara el mensaje. */
  antesDePreparar?: () => Promise<unknown>;
}

/** La tienda contesta «Hola» en esa conversacion. `avisos`: lo que llego a Sentry. */
export async function contestarEnElChat(db: Base, { tienda, red, conversacion, meta, antesDePreparar = async () => null }: Respuesta) {
  const sentry = sentryEspia();
  const acciones = await cargarReal<Acciones>(`app/(marketplace)/chat/${red === "whatsapp" ? "whatsapp" : "redes"}/actions.ts`, {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => sesionDe(db, tienda, antesDePreparar) },
      "@/lib/supabase/admin": {
        createAdminClient: () => ({ rpc: (funcion: string, argumentos: Fila) => comoSupabase(llamar(db, "service_role", null, funcion, argumentos)) }),
      },
      "@/lib/rate-limit": { metaEnvioRateLimit: null, whatsappEnvioRateLimit: null, readHeavyRateLimit: null, enforce: async () => ({ ok: true }) },
      "next/server": { after: () => undefined },
      "next/cache": { revalidatePath: () => undefined },
      "@sentry/nextjs": sentry,
    },
    globales: { fetch: meta },
  });
  const responder = red === "whatsapp" ? acciones.responderWhatsApp : acciones.responderRedes;
  const resultado = await responder({ conversacionId: conversacion, texto: "Hola" });
  return { resultado, avisos: [...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas].map(([que]) => String(que)) };
}
