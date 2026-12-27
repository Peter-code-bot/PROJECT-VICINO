/**
 * Al elegir su ID de usuario, la app promete «Así podrán encontrarte tus vecinos en
 * VICINO», y buscarlo no traía a nadie. Corren las dos páginas reales; aquí se aplica
 * el filtro que mandan como lo aplica la base.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { searchParams: Promise<{ q: string }> }) => Promise<unknown> };

const cuenta = (username: string, nombre: string, average_rating = 0): Fila => ({
  id: username, username, nombre, avatar_url: null, is_verified: false, average_rating, reviews_count: 0, es_vendedor: false, seller_type: null, nombre_negocio: null,
});
const CUENTAS = [
  cuenta("rosa_flores", "Lucía", 5), cuenta("rosa2", "Marta", 5), cuenta("rosa3", "Elena", 5), cuenta("rosa4", "Carmen", 5),
  cuenta("Rosa", "Barro y Maíz"), cuenta("larosa", "Pedro"), cuenta("U1234567", "Rosario"),
];

/** Los grupos «nombre visible» y «username» del .or(); nada más se manda desde aquí. */
function coincide(or: string, fila: Fila): boolean {
  const patron = (columna: string) => new RegExp(`(?:^|[(,])${columna}\\.imatch\\."([^"]*)"`).exec(or)?.[1];
  return (["username", "nombre"] as const).some((columna) => {
    const buscado = patron(columna);
    return buscado !== undefined && new RegExp(buscado, "i").test(String(fila[columna]));
  });
}

async function buscar(pagina: string, q: string): Promise<string[]> {
  const { cliente } = crearSupabaseFalso({
    usuario: null,
    tablas: { profiles: (url: URL) => CUENTAS.filter((fila) => coincide(url.searchParams.get("or") ?? "", fila)) },
    rpc: { buscar_publicaciones: () => ({ status: 200, body: [{ total: 0, ids: [] }] }) },
  });
  const { default: Buscar } = await cargarReal<Pagina>(pagina, {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      "next/navigation": { redirect: () => undefined },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/session-auth": { usuarioOInvitado: async () => null },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/buscar-publicaciones", "@/lib/perfil/filtro-de-personas", "@/lib/geo/radius", "@/lib/geo/location-storage", "@/lib/geo/orden-por-cercania", "@/lib/catalogo/estado-consulta", "@/lib/university"] },
  });
  const enlaces: string[] = [];
  const recorrer = (nodo: unknown): void => {
    if (Array.isArray(nodo)) return nodo.forEach(recorrer);
    if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return;
    const { href, children } = nodo.props as { href?: unknown; children?: unknown };
    if (typeof href === "string" && href.startsWith("/vendedor/")) enlaces.push(href.slice("/vendedor/".length));
    recorrer(children);
  };
  recorrer(await Buscar({ searchParams: Promise.resolve({ q }) }));
  return enlaces;
}

const BUSCAR = "app/(marketplace)/buscar/page.tsx";
const PERSONAS = "app/(marketplace)/buscar/usuarios/page.tsx";

for (const pagina of [BUSCAR, PERSONAS]) {
  test(`${pagina}: encuentra por el ID, con o sin @, entero o por el principio`, async () => {
    assert.deepEqual(await buscar(pagina, "rosa_flores"), ["rosa_flores"]);
    assert.deepEqual(await buscar(pagina, " @ROSA_flo "), ["rosa_flores"]);
    assert.deepEqual(await buscar(pagina, "flores"), [], "solo por el principio");
    assert.deepEqual(await buscar(pagina, "@rosa_x"), []);
  });
  test(`${pagina}: por el nombre sigue igual, y con la @ solo cuenta el ID`, async () => {
    assert.deepEqual(await buscar(pagina, "barro y"), ["Rosa"]);
    assert.deepEqual(await buscar(pagina, "rosario"), ["U1234567"]);
    assert.deepEqual(await buscar(pagina, "@rosario"), []);
  });
}

test("quien tiene justo ese ID sale primero aunque otras cuentas tengan mejor calificación", async () => {
  assert.deepEqual(await buscar(BUSCAR, "@rosa"), ["Rosa", "rosa_flores", "rosa2", "rosa3"]);
});
