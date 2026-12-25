/**
 * Entrar, salir y «Me gusta» mandan como tiene que quedar. Las funciones de la
 * base invierten: con una respuesta perdida, el segundo toque deshacia el primero.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./actions");
const ID = "00000000-0000-4000-8000-000000000001";
const bien = (body: unknown): RespuestaFalsa => ({ status: 200, body });

/** Una base que invierte, como la de verdad. `alInvertir` corre antes de cada vuelta. */
async function base({ miembro = false, like = false, visible = true, alInvertir = () => {} } = {}) {
  const estado = { miembro, like };
  const invertir = (que: "miembro" | "like") => {
    alInvertir();
    estado[que] = !estado[que];
  };
  const supabase = crearSupabaseFalso({
    usuario: { id: "u1" },
    rpc: {
      detalle_comunidad: () => bien(visible ? [{ id: ID, soy_miembro: estado.miembro, miembros_count: 7 }] : []),
      alternar_membresia_comunidad: () => {
        invertir("miembro");
        return bien({ soy_miembro: estado.miembro, miembros_count: 8, archivada: false });
      },
      alternar_like_publicacion: () => {
        invertir("like");
        return bien({ le_di_like: estado.like, likes_count: Number(estado.like) });
      },
    },
  });
  const acciones = await cargarReal<Acciones>("app/(marketplace)/comunidades/actions.ts", {
    stubs: {
      "@sentry/nextjs": { captureException: () => undefined },
      "next/headers": { headers: async () => new Headers() },
      "@/lib/supabase/server": { createClient: async () => supabase.cliente },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "192.0.2.1", readHeavyRateLimit: null, writeRateLimit: null },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
    },
  });
  const vueltas = () => supabase.peticiones.filter((p) => p.recurso.startsWith("rpc/alternar")).length;
  return { ...acciones, estado, vueltas };
}

for (const entrar of [true, false]) {
  test(`repetir «${entrar ? "Únete" : "Salir"}» porque no llego la respuesta no lo deshace`, async () => {
    const b = await base({ miembro: !entrar });
    await b.alternarMembresia(ID, entrar);
    const segunda = await b.alternarMembresia(ID, entrar);
    assert.equal(b.estado.miembro, entrar);
    assert.ok("data" in segunda);
    assert.equal(segunda.data.soy_miembro, entrar);
    assert.equal(segunda.data.miembros_count, 7);
    assert.equal(b.vueltas(), 1);
  });
}

test("si otro toque entro mientras tanto, queda dentro igual", async () => {
  let cruzado = false;
  const b = await base({
    alInvertir: () => {
      if (cruzado) return;
      cruzado = true;
      b.estado.miembro = true;
    },
  });
  const r = await b.alternarMembresia(ID, true);
  assert.ok("data" in r && r.data.soy_miembro);
  assert.equal(b.estado.miembro, true);
});

test("salir de una comunidad que ya no se ve no vuelve a meter a nadie", async () => {
  const b = await base({ visible: false });
  const r = await b.alternarMembresia(ID, false);
  assert.ok("data" in r && !r.data.soy_miembro);
  assert.equal(b.vueltas(), 0);
});

for (const quiere of [true, false]) {
  test(`repetir ${quiere ? "«Me gusta»" : "«Quitar me gusta»"} no lo deshace`, async () => {
    const b = await base({ like: !quiere });
    await b.alternarLike(ID, quiere);
    const segunda = await b.alternarLike(ID, quiere);
    assert.equal(b.estado.like, quiere);
    assert.deepEqual(segunda, { data: { le_di_like: quiere, likes_count: Number(quiere) } });
  });
}
