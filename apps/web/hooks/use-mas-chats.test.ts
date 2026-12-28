/**
 * Los chats de una etiqueta (useChatsDeClientes) son de la cuenta que los pidió. Si en la
 * misma pestaña entra otra que tiene a los mismos clientes, empieza sin nada: ni mientras
 * carga ni si falla sale un chat de la anterior. El gancho y la consulta son los de verdad;
 * la prueba decide cuándo le contesta la base a cada cuenta.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type RespuestaFalsa } from "../lib/pruebas/supabase-falso";

type Gancho = typeof import("./use-mas-chats");

const YO = "00000000-0000-4000-8000-0000000000a1";
const OTRA = "00000000-0000-4000-8000-0000000000b1";
const CLIENTES = ["00000000-0000-4000-a000-000000000001", "00000000-0000-4000-a000-000000000002"];
const NO_LLEGARON = "No pudimos cargar más chats. Inténtalo de nuevo.";

/** La base como la ve una cuenta: cada petición espera a que la prueba la conteste. */
function baseDe(id: string) {
  const enCamino: ((respuesta: RespuestaFalsa) => void)[] = [];
  const { cliente } = crearSupabaseFalso({
    usuario: { id },
    alPedir: ({ cuerpo }) => {
      assert.deepEqual((cuerpo as { p_clientes: string[] }).p_clientes, CLIENTES);
      return new Promise<RespuestaFalsa>((contestar) => { enCamino.push(contestar); });
    },
  });
  return { cliente, enCamino };
}

async function abrir() {
  const bases: Record<string, ReturnType<typeof baseDe>> = { [YO]: baseDe(YO), [OTRA]: baseDe(OTRA) };
  // La cuenta con sesión y su lista de chats: cada lectura de la lista es un objeto nuevo.
  let [cuenta, lista] = [YO, {}];
  const pintor = pintorDeCliente();
  const efectos = conEfectos(pintor.react);
  const { useChatsDeClientes } = await cargarReal<Gancho>("hooks/use-mas-chats.ts", {
    stubs: {
      react: efectos.react,
      "@sentry/nextjs": { ...sentryEspia(), getClient: () => ({}) },
      "@/lib/supabase/client": { createClient: () => bases[cuenta]!.cliente },
    },
  });
  const vista = pintor.montar(() => useChatsDeClientes(cuenta, CLIENTES, lista), {});
  const pintar = () => vista.arbol() as unknown as ReturnType<Gancho["useChatsDeClientes"]>;
  const respirar = async () => { for (let i = 0; i < 20; i++) await new Promise((listo) => setImmediate(listo)); };
  /** La base contesta lo último que pidió esa cuenta. */
  const contesta = async (de: string, respuesta: RespuestaFalsa) => {
    await respirar();
    bases[de]!.enCamino.pop()!(respuesta);
    await respirar();
  };
  return {
    respirar,
    /** Lo que se ve en esa pintada; después corren sus efectos, como en React. */
    ver: () => {
      const { chats, cargando, error } = pintar();
      efectos.correr();
      return { chats: chats.map(({ id }) => id), cargando, error };
    },
    entra: (userId: string) => { [cuenta, lista] = [userId, {}]; },
    seRelee: () => { lista = {}; },
    reintentar: () => pintar().verMas(),
    llegan: (de: string, ...ids: string[]) => contesta(de, { status: 200, body: { de, chats: ids.map((id) => ({ id, messages: [] })), siguiente: null } }),
    falla: (de: string) => contesta(de, { status: 500, body: { code: "XX000", details: null, hint: null, message: "fallo sintetico" } }),
  };
}

test("si entra otra cuenta con los mismos clientes, no sale nada de la anterior: ni mientras carga ni si falla", async () => {
  const pantalla = await abrir();
  assert.deepEqual(pantalla.ver(), { chats: [], cargando: true, error: null });
  await pantalla.llegan(YO, "mio 1", "mio 2");
  assert.deepEqual(pantalla.ver(), { chats: ["mio 1", "mio 2"], cargando: false, error: null });

  pantalla.seRelee();
  pantalla.ver();
  pantalla.entra(OTRA);
  assert.deepEqual(pantalla.ver(), { chats: [], cargando: true, error: null }, "desde la primera pintada");
  await pantalla.llegan(YO, "mio 1", "mio 2", "mio 3");
  assert.deepEqual(pantalla.ver(), { chats: [], cargando: true, error: null }, "lo que la anterior dejó en camino tampoco");
  await pantalla.falla(OTRA);
  assert.deepEqual(pantalla.ver(), { chats: [], cargando: false, error: NO_LLEGARON }, "si falla");

  pantalla.reintentar();
  assert.deepEqual(pantalla.ver(), { chats: [], cargando: true, error: null }, "al reintentar");
  await pantalla.llegan(OTRA, "suyo");
  assert.deepEqual(pantalla.ver(), { chats: ["suyo"], cargando: false, error: null });
});

test("una lectura que llega tarde no pisa a la más nueva", async () => {
  const pantalla = await abrir();
  pantalla.ver();
  await pantalla.respirar();
  pantalla.seRelee();
  pantalla.ver();
  await pantalla.llegan(YO, "nuevo");
  await pantalla.llegan(YO, "viejo");
  assert.deepEqual(pantalla.ver(), { chats: ["nuevo"], cargando: false, error: null });
});

test("con la misma cuenta, si una lectura nueva falla se queda lo que ya se veía", async () => {
  const pantalla = await abrir();
  pantalla.ver();
  await pantalla.llegan(YO, "mio");
  pantalla.seRelee();
  assert.deepEqual(pantalla.ver(), { chats: ["mio"], cargando: false, error: null });
  await pantalla.falla(YO);
  assert.deepEqual(pantalla.ver(), { chats: ["mio"], cargando: false, error: NO_LLEGARON });
  pantalla.reintentar();
  assert.deepEqual(pantalla.ver(), { chats: ["mio"], cargando: true, error: null });
});
