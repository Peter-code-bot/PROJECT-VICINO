/** «Personas bloqueadas»: se llega desde Configuración, y un fallo al leer no se cuenta como una lista vacía. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../../lib/pruebas/supabase-falso";

type Pagina = { default: () => Promise<unknown> };

const YO = "10000000-0000-4000-8000-000000000001";
const ANA = "10000000-0000-4000-8000-000000000002";
class Salto extends Error {}

async function abrir({ usuario = { id: YO }, fallo }: { usuario?: { id: string } | null; fallo?: RespuestaFalsa } = {}) {
  const sesion = crearSupabaseFalso({ usuario, tablas: { user_blocks: [{ blocked_id: ANA }] }, errores: fallo ? { user_blocks: fallo } : {} });
  const servicio = crearSupabaseFalso({
    usuario: null,
    tablas: { profiles: [{ id: ANA, nombre: "Ana Torres", foto: null, es_vendedor: false, seller_type: null, nombre_negocio: null, is_hidden: false }] },
  });
  const ListaDeBloqueados = () => null;
  const { default: Bloqueados } = await cargarReal<Pagina>("app/(marketplace)/configuracion/bloqueados/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => sesion.cliente },
      "@/lib/supabase/admin": { createAdminClient: () => servicio.cliente },
      "next/navigation": { redirect: (destino: string) => { throw new Salto(destino); } },
      "./lista-de-bloqueados": { ListaDeBloqueados },
    },
    aislarEntrada: { reales: ["@/lib/moderation/personas-bloqueadas"] },
  });
  return {
    pintar: () => Bloqueados(),
    lista: (arbol: unknown) => buscarElementos(arbol, ListaDeBloqueados)[0]?.props,
    consultas: () => [...sesion.peticiones, ...servicio.peticiones].length,
  };
}

test("enseña a quién bloqueaste", async () => {
  const { pintar, lista } = await abrir();
  const arbol = await pintar();
  assert.match(textoDe(arbol), /Personas bloqueadas/);
  assert.deepEqual(lista(arbol), { personas: [{ id: ANA, nombre: "Ana Torres", foto: null }] });
  // Aquí queda el foco al desbloquear a la última.
  assert.deepEqual(buscarPorProp(arbol, "id", "bloqueados-titulo").map(({ tabIndex }) => tabIndex), [-1]);
});

test("sin sesión manda a entrar y vuelve aquí, sin leer nada", async () => {
  const { pintar, consultas } = await abrir({ usuario: null });
  await assert.rejects(pintar(), (salto: unknown) => salto instanceof Salto && salto.message === "/login?next=/configuracion/bloqueados");
  assert.equal(consultas(), 0);
});

test("si no se pudo leer lo dice y ofrece reintentar, sin enseñar una lista vacía", async () => {
  const { pintar, lista } = await abrir({ fallo: { status: 503, body: { code: "PGRST000", message: "sin conexion con la base" } } });
  const arbol = await pintar();
  assert.equal(lista(arbol), undefined);
  assert.match(textoDe(arbol), /No pudimos cargar tu lista/);
  const [reintentar] = buscarPorProp(arbol, "href", "/configuracion/bloqueados");
  assert.equal(textoDe(reintentar?.children), "Reintentar");
  assert.equal(reintentar?.prefetch, false, "precargarla guardaría el fallo");
});

test("Configuración tiene la fila que lleva hasta aquí", async () => {
  const { cliente } = crearSupabaseFalso({ usuario: { id: YO } });
  const { default: Configuracion } = await cargarReal<{ default: (props: object) => Promise<unknown> }>("app/(marketplace)/configuracion/page.tsx", {
    stubs: { "@/lib/supabase/server": { createClient: async () => cliente }, "@/lib/pagos/flag": { pagosHabilitado: () => false } },
    aislarEntrada: { reales: [] },
  });
  const [fila] = buscarPorProp(await Configuracion({ searchParams: Promise.resolve({}) }), "href", "/configuracion/bloqueados");
  assert.equal(textoDe(fila?.children), "Personas bloqueadas");
});
