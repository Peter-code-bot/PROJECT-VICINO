/**
 * La web puede salir antes que la base: «Pasar la comunidad», y lo que se dice de eso antes de salir, solo se enseña si
 * la base ya sabe hacerlo. Se prueba la pregunta y las dos páginas que la hacen.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../pruebas/supabase-falso";

type Modulo = typeof import("./pasar-disponible");
const NO_ESTA: RespuestaFalsa = { status: 404, body: { code: "PGRST202", message: "Could not find the function" } };
const YA_SABE: RespuestaFalsa = { status: 200, body: [] };
const OTRO_FALLO: RespuestaFalsa = { status: 500, body: { code: "57014", message: "canceling statement" } };

async function conLaBase(...respuestas: RespuestaFalsa[]) {
  // Cada carga es un servidor recién encendido: lo que recuerda no pasa de una prueba a otra.
  const { sePuedePasar } = await cargarReal<Modulo>("lib/comunidades/pasar-disponible.ts");
  let turno = 0;
  const supabase = crearSupabaseFalso({
    usuario: { id: "yo" },
    rpc: { buscar_comunidades: () => respuestas[turno++] ?? OTRO_FALLO },
  });
  const cliente = supabase.cliente as unknown as Parameters<Modulo["sePuedePasar"]>[0];
  return { preguntar: () => sePuedePasar(cliente), veces: () => supabase.peticiones.length };
}

test("si la función no está, no; en cuanto llega, sí, y ya no se vuelve a preguntar", async () => {
  const b = await conLaBase(NO_ESTA, YA_SABE);
  assert.deepEqual([await b.preguntar(), await b.preguntar(), await b.preguntar()], [false, true, true]);
  assert.equal(b.veces(), 2);
});

test("otro fallo no quiere decir que falte, y se vuelve a preguntar", async () => {
  const b = await conLaBase(OTRO_FALLO, NO_ESTA);
  assert.deepEqual([await b.preguntar(), await b.preguntar()], [true, false]);
});

const ID = "11111111-1111-4111-8111-111111111111";
const Pieza = () => null;
const PAGINAS = {
  "la comunidad": {
    archivo: "app/(marketplace)/comunidades/[id]/page.tsx",
    pieza: { "@/components/comunidades/detalle-cabecera": { DetalleCabecera: Pieza } },
    prop: "puedoPasarla",
  },
  Administrar: {
    archivo: "app/(marketplace)/comunidades/[id]/administrar/page.tsx",
    pieza: { "@/components/comunidades/admin/admin-panel": { AdminPanel: Pieza } },
    prop: "puedePasarla",
  },
};
const REALES = [
  "@vicino/shared",
  "@/lib/comunidades/tipos",
  "@/lib/comunidades/errores",
  "@/lib/comunidades/group-photo",
  "@/lib/comunidades/eventos/leer-eventos",
  "@/lib/comunidades/eventos/vista-evento",
  "@/lib/comunidades/autores-verificados",
  "@/lib/comunidades/leer-padron",
  "@/lib/comunidades/pasar-disponible",
];
/** Lo demás que leen esas páginas, sin nada que contar. */
const LO_DEMAS = [
  "feed_muro_comunidad", "publicaciones_fijadas_de_comunidad", "eventos_de_comunidad", "eventos_de_publicaciones",
  "identidad_organizador", "invitaciones_de_comunidad", "centro_de_mi_comunidad", "comunidades_limite",
];

async function abrir({ archivo, pieza, prop }: (typeof PAGINAS)[keyof typeof PAGINAS], mi_rol: string, respuesta: RespuestaFalsa) {
  const detalle = { id: ID, nombre: "Vecinos", disponible: true, soy_miembro: true, es_privada: false, mi_rol };
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "yo" },
    rpc: {
      ...Object.fromEntries(LO_DEMAS.map((nombre) => [nombre, () => YA_SABE])),
      detalle_comunidad: () => ({ status: 200, body: [detalle] }),
      buscar_comunidades: () => respuesta,
    },
  });
  const { default: Pagina } = await cargarReal<{ default: (p: object) => Promise<unknown> }>(archivo, {
    aislarEntrada: { reales: REALES },
    stubs: {
      "@sentry/nextjs": sentry,
      "next/navigation": { redirect: (a: string) => { throw new Error(`redirigió a ${a}`); } },
      "@/lib/supabase/server": { createClient: async () => cliente },
      ...pieza,
    },
  });
  const [elemento] = buscarElementos(await Pagina({ params: Promise.resolve({ id: ID }) }), Pieza);
  const visto = {
    puede: elemento?.props?.[prop],
    pregunto: peticiones.some((p) => p.recurso === "rpc/buscar_comunidades"),
    reportes: sentry.captureException.llamadas,
  };
  return { visto, clave: elemento?.key };
}

for (const [donde, pagina] of Object.entries(PAGINAS)) {
  test(`${donde}: a quien la administra, solo si la base ya sabe; y que no sepa no es un fallo`, async () => {
    assert.deepEqual((await abrir(pagina, "owner", YA_SABE)).visto, { puede: true, pregunto: true, reportes: [] });
    assert.deepEqual((await abrir(pagina, "owner", NO_ESTA)).visto, { puede: false, pregunto: true, reportes: [] });
  });

  test(`${donde}: a quien modera ni se le ofrece ni se pregunta`, async () => {
    assert.deepEqual((await abrir(pagina, "moderator", YA_SABE)).visto, { puede: false, pregunto: false, reportes: [] });
  });
}

test("Administrar: quien la recibe con la página abierta la ve completa, porque con otro rol el panel empieza de nuevo", async () => {
  const claves: unknown[] = [];
  for (const mi_rol of ["moderator", "owner"]) claves.push((await abrir(PAGINAS.Administrar, mi_rol, YA_SABE)).clave);
  assert.notEqual(claves[0], claves[1]);
});
