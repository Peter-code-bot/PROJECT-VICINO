/**
 * Lo que cambia en el muro de una comunidad se ve arriba, en su cabecera, sin recargar: cuantas publicaciones tiene y
 * cuando fue la ultima. Corren la cabecera y el muro reales; la pagina de la prueba es un EventTarget.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import type { EnvioDeMuro } from "./post-composer";

const ID = "00000000-0000-4000-8000-000000000001";
const OTRA = "00000000-0000-4000-8000-000000000002";
const ANTES = "2026-12-01T12:00:00Z";
const HOY = "2026-12-28T12:00:00Z";
const AL_DIA = "@/lib/comunidades/muro-al-dia";
const DETALLE = {
  id: ID, nombre: "Vecinos", descripcion: null, disponible: true, es_privada: false, soy_miembro: true, mi_rol: "member",
  solicitud_pendiente: false, puedo_entrar: true, miembros_count: 4, publicaciones_count: 1, ultima_publicacion_at: ANTES, categoria_id: null,
};
const POST = { id: "p1", community_id: ID, author_id: "yo", cuerpo: "Hola", imagenes: [], created_at: ANTES };

async function comunidad(communityId = ID) {
  const window = new EventTarget();
  const deCabecera = pintorDeCliente();
  const { react, correr } = conEfectos(deCabecera.react);
  const { DetalleCabecera } = await cargarReal<{ DetalleCabecera: (p: object) => unknown }>("components/comunidades/detalle-cabecera.tsx", {
    aislarEntrada: { reales: [AL_DIA, "@/lib/comunidades/tipos"] },
    globales: { window },
    stubs: { react, "@vicino/shared": { formatRelativeTime: (cuando: string) => cuando, communityCategoryName: () => "" } },
  });
  const deMuro = pintorDeCliente();
  const { MuroComunidad } = await cargarReal<{ MuroComunidad: (p: object) => unknown }>("components/comunidades/muro-comunidad.tsx", {
    aislarEntrada: { reales: [AL_DIA, "@/hooks/use-infinite-cursor"] },
    globales: { window },
    stubs: {
      react: { ...deMuro.react, useCallback: (fn: unknown) => fn, useMemo: (crear: () => unknown) => crear() },
      "@/app/(marketplace)/comunidades/actions": { publicarEnComunidad: async () => ({ data: { id: "p2", created_at: HOY } }) },
    },
  });
  const muro = deMuro.montar(MuroComunidad, {
    communityId, initialPosts: [POST], initialCursor: null, currentUser: { id: "yo", nombre: "Ana", foto: null }, puedoPublicar: true,
  });
  let cabecera = deCabecera.montar(DetalleCabecera, { detalle: DETALLE });
  const pintar = () => {
    const arbol = cabecera.arbol();
    correr();
    return arbol;
  };
  pintar();
  return {
    dice: () => textoDe(pintar()).match(/[0-9]+ publicaci(?:ón|ones)|Activa [0-9TZ:-]+/g),
    publicar: async () => {
      const caja = buscarPorProp(muro.arbol(), "accionInteraccion", "publicar_post_comunidad")[0];
      await (caja?.onEnviar as (e: EnvioDeMuro) => Promise<unknown>)({ texto: "Yo", imagenes: [], clave: "k" });
    },
    borrar: () => (buscarPorProp(muro.arbol(), "post", POST)[0]?.onBorrada as (id: string) => void)("p1"),
    /** La pagina se vuelve a pedir: la base ya conto lo nuevo. */
    llega: (cambios: object) => { cabecera = deCabecera.montar(DetalleCabecera, { detalle: { ...DETALLE, ...cambios } }); },
  };
}

test("al publicar, la cabecera cuenta la nueva y dice que acaba de haber una", async () => {
  const c = await comunidad();
  assert.deepEqual(c.dice(), ["1 publicación", `Activa ${ANTES}`]);
  await c.publicar();
  assert.deepEqual(c.dice(), ["2 publicaciones", `Activa ${HOY}`]);
  await c.publicar();
  assert.deepEqual(c.dice(), ["2 publicaciones", `Activa ${HOY}`], "repetir el mismo envio no la cuenta dos veces");
});

test("al borrar una, la descuenta", async () => {
  const c = await comunidad();
  c.borrar();
  assert.equal(c.dice()?.[0], "0 publicaciones");
});

test("cuando la pagina trae la cuenta nueva, no se suma encima", async () => {
  const c = await comunidad();
  await c.publicar();
  c.llega({ publicaciones_count: 2, ultima_publicacion_at: HOY });
  assert.deepEqual(c.dice(), ["2 publicaciones", `Activa ${HOY}`]);
});

test("lo de otra comunidad no le cambia la cuenta", async () => {
  const c = await comunidad(OTRA);
  await c.publicar();
  assert.equal(c.dice()?.[0], "1 publicación");
});
