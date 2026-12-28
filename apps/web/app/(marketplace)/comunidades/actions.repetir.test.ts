/**
 * Entrar, salir y «Me gusta» mandan como tiene que quedar, y la base hace lo
 * demas en una sola llamada. Si todavia no tiene esas funciones, se usan las que
 * invierten, mirando antes como esta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./actions");
const ID = "00000000-0000-4000-8000-000000000001";
const bien = (body: unknown): RespuestaFalsa => ({ status: 200, body });

const SIN_LA_FUNCION: RespuestaFalsa = { status: 404, body: { code: "PGRST202", message: "Could not find the function", details: null, hint: null } };

/** Una base que solo invierte, o con las funciones nuevas. `alInvertir` corre antes de cada vuelta. */
async function base({ miembro = false, like = false, visible = true, nueva = false, falla = null as RespuestaFalsa | null, alInvertir = () => {} } = {}) {
  const estado = { miembro, like };
  const avisos = { n: 0 };
  const invertir = (que: "miembro" | "like") => {
    alInvertir();
    estado[que] = !estado[que];
  };
  const supabase = crearSupabaseFalso({
    usuario: { id: "u1" },
    rpc: {
      establecer_membresia_comunidad: (cuerpo) => {
        if (falla) return falla;
        if (!nueva) return SIN_LA_FUNCION;
        estado.miembro = (cuerpo as { p_miembro: boolean }).p_miembro;
        return bien({ soy_miembro: estado.miembro, miembros_count: 9, archivada: false });
      },
      establecer_like_publicacion: (cuerpo) => {
        if (falla) return falla;
        if (!nueva) return SIN_LA_FUNCION;
        estado.like = (cuerpo as { p_like: boolean }).p_like;
        return bien({ le_di_like: estado.like, likes_count: Number(estado.like) });
      },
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
      "@sentry/nextjs": { captureException: () => { avisos.n += 1; } },
      "next/headers": { headers: async () => new Headers() },
      "@/lib/supabase/server": { createClient: async () => supabase.cliente },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "192.0.2.1", readHeavyRateLimit: null, writeRateLimit: null },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
    },
  });
  const vueltas = () => supabase.peticiones.filter((p) => p.recurso.startsWith("rpc/alternar")).length;
  const pedidas = () => supabase.peticiones.map((p) => p.recurso.replace("rpc/", ""));
  return { ...acciones, estado, vueltas, pedidas, avisos };
}

for (const quiere of [true, false]) {
  test(`con las funciones nuevas, ${quiere ? "entrar y dar" : "salir y quitar"} «Me gusta» es una sola llamada, y repetirla no lo deshace`, async () => {
    const b = await base({ nueva: true, miembro: !quiere, like: !quiere });
    for (let vez = 0; vez < 2; vez += 1) {
      assert.deepEqual(await b.alternarMembresia(ID, quiere), { data: { soy_miembro: quiere, miembros_count: 9, archivada: false } });
      assert.deepEqual(await b.alternarLike(ID, quiere), { data: { le_di_like: quiere, likes_count: Number(quiere) } });
    }
    assert.deepEqual(b.estado, { miembro: quiere, like: quiere });
    assert.deepEqual(b.pedidas(), ["establecer_membresia_comunidad", "establecer_like_publicacion", "establecer_membresia_comunidad", "establecer_like_publicacion"]);
  });
}

test("si la base dice que no, se dice y no se prueba con las que invierten", async () => {
  const falla = { status: 403, body: { code: "42501", message: "Tu cuenta esta suspendida.", details: null, hint: null } };
  const b = await base({ falla });
  assert.ok("error" in await b.alternarMembresia(ID, true));
  assert.ok("error" in await b.alternarLike(ID, true));
  assert.equal(b.vueltas(), 0);
});

test("que la base todavia no tenga las funciones no es un error que avisar", async () => {
  const b = await base();
  await b.alternarMembresia(ID, true);
  await b.alternarLike(ID, true);
  assert.equal(b.avisos.n, 0);
  assert.deepEqual(b.estado, { miembro: true, like: true });
});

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
