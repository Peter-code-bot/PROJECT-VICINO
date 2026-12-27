/** La confirmación desde una pantalla abierta: qué cambió, y aceptar sin salir de ella. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../../lib/pruebas/supabase-falso";
import { conTextosLegales, estadoLegal } from "../../../../lib/pruebas/textos-legales";

const ANA = "00000000-0000-4000-8000-00000000000a";

const preguntar = () => new Request("https://vicino.example/api/session/legal");

async function montar(estado: RespuestaFalsa, usuario: { id: string } | null = { id: ANA }, frenada = false) {
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario,
    rpc: { estado_confirmacion_legal: () => estado, confirmar_documentos_cuenta: () => ({ status: 200, body: estadoLegal("7.2", "8.4") }) },
  });
  const ruta = await cargarReal<typeof import("./route")>("app/api/session/legal/route.ts", {
    stubs: {
      ...conTextosLegales({ terminos: ["7.1", "7.2"], aviso: ["8.4"] }),
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": {
        writeRateLimit: null,
        paginaRateLimit: null,
        getClientIp: () => "203.0.113.7",
        enforce: async () => (frenada ? { ok: false, error: "Espera un momento." } : { ok: true }),
      },
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
    },
  });
  return { ...ruta, peticiones, sentry };
}

const leer = async (respuesta: Response) => ({ status: respuesta.status, guardar: respuesta.headers.get("cache-control"), cuerpo: await respuesta.json() });

test("dice qué vale y qué falta confirmar, y no se guarda en ningún lado", async () => {
  const { GET } = await montar({ status: 200, body: estadoLegal("7.2", "8.4", ["terminos"]) });
  assert.deepEqual(await leer(await GET(preguntar())), {
    status: 200,
    guardar: "private, no-store",
    cuerpo: { vigentes: { terminos: "7.2", aviso: "8.4" }, cambiaron: ["terminos"] },
  });
});

test("antes del cambio, o ya confirmado, no hay nada que pedir", async () => {
  const { GET } = await montar({ status: 200, body: estadoLegal("7.1", "8.4") });
  assert.deepEqual((await leer(await GET(preguntar()))).cuerpo, { vigentes: { terminos: "7.1", aviso: "8.4" }, cambiaron: [] });
});

test("un texto que esta web no tiene no se pide", async () => {
  const { GET } = await montar({ status: 200, body: estadoLegal("7.2", "8.5", ["terminos", "aviso"]) });
  assert.deepEqual((await leer(await GET(preguntar()))).cuerpo, { vigentes: { terminos: "7.2", aviso: "8.5" }, cambiaron: [] });
});

test("sin sesión, sin base o con el freno puesto no inventa una respuesta", async () => {
  const invitado = await montar({ status: 200, body: estadoLegal("7.1", "8.4") }, null);
  assert.equal((await invitado.GET(preguntar())).status, 401);
  const frenada = await montar({ status: 200, body: estadoLegal("7.1", "8.4") }, { id: ANA }, true);
  assert.equal((await frenada.GET(preguntar())).status, 429);
  assert.deepEqual([...invitado.peticiones, ...frenada.peticiones], []);
  const caida = await montar({ status: 500, body: { message: "se cortó" } });
  assert.equal((await caida.GET(preguntar())).status, 503);
  assert.equal(caida.sentry.captureException.llamadas.length, 1);
});

const aceptar = (origen: string | null, cuerpo: unknown) => new Request("https://vicino.example/api/session/legal", {
  method: "POST",
  headers: { "Content-Type": "application/json", ...(origen && { origin: origen }) },
  body: typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo),
});
const DATOS = { expectedUserId: ANA, terminosVersion: "7.2", avisoVersion: "8.4", aceptaTerminos: true, acusaAviso: true };

test("acepta por el mismo camino que /confirmar-cuenta", async () => {
  const { POST, peticiones } = await montar({ status: 200, body: null });
  assert.deepEqual(await leer(await POST(aceptar("https://vicino.example", DATOS))), { status: 200, guardar: "private, no-store", cuerpo: { success: true } });
  assert.deepEqual(peticiones.map(({ recurso, cuerpo }) => [recurso, cuerpo]), [["rpc/confirmar_documentos_cuenta", {
    p_terminos_version: "7.2", p_aviso_version: "8.4", p_acepta_terminos: true, p_acusa_aviso: true,
  }]]);
});

test("ni desde otro sitio, ni con datos incompletos, ni con un texto que no se enseñó", async () => {
  const { POST, peticiones } = await montar({ status: 200, body: null });
  for (const origen of ["https://otro.example", null]) assert.equal((await POST(aceptar(origen, DATOS))).status, 403);
  for (const cuerpo of ["no es json", {}, { ...DATOS, terminosVersion: "7.3" }, { ...DATOS, acusaAviso: false }]) {
    const { status, cuerpo: { error } } = await leer(await POST(aceptar("https://vicino.example", cuerpo)));
    assert.equal(status, 409);
    assert.ok(error);
  }
  assert.deepEqual(peticiones, []);
});
