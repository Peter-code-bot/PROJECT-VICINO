/**
 * Buscar con coma o paréntesis sin ubicación guardada. El término iba sin comillas
 * en el filtro .or() de PostgREST. La coma separa condiciones: la consulta fallaba y
 * la página culpaba a la conexión. El paréntesis las cierra: se buscaba solo lo de
 * antes, así que «mesa (usada)» no encontraba nada y «a)» devolvía todo.
 *
 * Corre la página real con supabase-js de verdad, y aquí se lee el filtro que sale
 * como lo lee PostgREST.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { searchParams: Promise<{ q: string }> }) => Promise<unknown> };

/** Columna y patrón de cada condición. Donde algo no encaja, PostgREST rechaza el filtro o deja de leerlo. */
function condicionesDe(or: string): [columna: string, patron: string][] {
  const condicion = /([a-z_]+)\.ilike\.(?:"((?:[^"\\]|\\.)*)"|([^,)]*))(?:,|$)/y;
  const texto = or.slice(1, -1);
  const leidas: [string, string][] = [];
  while (condicion.lastIndex < texto.length) {
    const partes = condicion.exec(texto);
    assert.ok(partes, `PostgREST no lee entero ${or}`);
    leidas.push([partes[1] ?? "", partes[2]?.replace(/\\(.)/g, "$1") ?? partes[3] ?? ""]);
  }
  return leidas;
}

/** Lo que se escribe en el buscador y el patrón de LIKE que debe llegar a la base. */
const BUSQUEDAS: readonly (readonly [texto: string, patron: string])[] = [
  ["mesa, silla", "%m_s_, s_ll_%"],
  ["sillón (usado)", "%s_ll_n (_s_d_)%"],
  ['monitor 24"', '%m_n_t_r 24"%'],
  ["100% algodón", "%100\\% _lg_d_n%"],
  ["cable a\\b", "%c_bl_ _\\\\b%"],
];

for (const [texto, patron] of BUSQUEDAS) {
  test(`buscar «${texto}» llega entero a título y descripción`, async () => {
    const { cliente, peticiones } = crearSupabaseFalso({ usuario: null });
    const { default: Buscar } = await cargarReal<Pagina>("app/(marketplace)/buscar/page.tsx", {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "next/headers": { cookies: async () => ({ get: () => undefined }) },
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/lib/session-auth": { usuarioOInvitado: async () => null },
        "@/lib/university-data": { getViewerUniversity: async () => null, getUniversitySellerIds: async () => [] },
      },
      aislarEntrada: {
        reales: ["@vicino/shared", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/catalogo/estado-consulta", "@/lib/university"],
      },
    });
    await Buscar({ searchParams: Promise.resolve({ q: texto }) });
    const [consulta] = peticiones.filter((peticion) => peticion.recurso === "products_services");
    assert.ok(consulta, "la página consulta el catálogo");
    assert.deepEqual(condicionesDe(new URL(consulta.url).searchParams.get("or") ?? ""), [["titulo", patron], ["descripcion", patron]]);
  });
}
