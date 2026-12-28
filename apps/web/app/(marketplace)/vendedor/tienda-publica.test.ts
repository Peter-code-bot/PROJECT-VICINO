/**
 * Lo que ve quien entra a una tienda.
 *
 * El orden: quien vende acomoda su cuadrícula a su gusto y solo ella veía ese
 * orden; en su tienda salía por fecha. Los fallos: si la base no contestaba, la
 * tienda «no existía» (404) o salía vacía, sin publicaciones ni reseñas.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type OpcionesSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { params: Promise<{ id: string }> }) => Promise<unknown> };

const TIENDA = "11111111-1111-4111-8111-111111111111";
const ProfileTabs = () => null;
const ProfileHeader = () => null;
const CatalogQueryState = () => null;
const CAIDA = { status: 503, body: { code: "PGRST002", message: "Could not query the database for the schema cache", details: null, hint: null } };
const PERFIL = { id: TIENDA, nombre: "Ana", es_vendedor: true };

const CONTEOS = { contar_seguidores: () => ({ status: 200, body: [{ seguidores: 3, siguiendo: 2 }] }) };

async function tienda({ perfiles = [PERFIL], ...opciones }: Partial<OpcionesSupabaseFalso> & { perfiles?: object[] } = {}, id = TIENDA) {
  const sentry = sentryEspia();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    tablas: { profiles: perfiles as Record<string, unknown>[], products_services: [{ id: "p1" }], reviews: [{ id: "r1" }], store_follows: [{ id: "s1" }] },
    rpc: CONTEOS,
    ...opciones,
  });
  const { default: Tienda } = await cargarReal<Pagina>("app/(marketplace)/vendedor/[id]/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/navigation": { notFound: () => { throw new Error("404"); } },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/lealtad/datos": { membresiaPropiaEn: async () => null, programaActivoDe: async () => null },
      "@/components/shared/catalog-query-state": { CatalogQueryState },
      "../../perfil/profile-header": { ProfileHeader },
      "../../perfil/profile-tabs": { ProfileTabs },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/perfil/resenas", "@/lib/precio/leer-unidades"] },
  });
  const arbol = await Tienda({ params: Promise.resolve({ id }) });
  const props = (tipo: unknown) => buscarElementos(arbol, tipo)[0]?.props as Record<string, unknown>;
  const aviso = (panel: unknown) => (buscarElementos(panel, CatalogQueryState)[0]?.props as { section?: string } | undefined)?.section;
  const { productsPanel, reviewsPanel, ...pestanas } = props(ProfileTabs);
  return {
    cabecera: props(ProfileHeader), pestanas, peticiones,
    avisos: [aviso(productsPanel), aviso(reviewsPanel)],
    reportados: sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { query?: string }).query),
  };
}

test("las publicaciones salen en el orden que eligió quien vende", async () => {
  const { peticiones } = await tienda();
  const lectura = peticiones.find(({ recurso }) => recurso === "products_services");
  assert.equal(new URL(lectura!.url).searchParams.get("order"), "sort_order.asc,created_at.desc");
});

test("quien vende ve su tienda como la ven los demás: sin lo que está en revisión", async () => {
  const filtro = async (quien: string | null) => {
    const { peticiones } = await tienda({ usuario: quien ? { id: quien } : null });
    const lectura = peticiones.find(({ recurso }) => recurso === "products_services");
    return new URL(lectura!.url).searchParams.get("is_hidden");
  };
  assert.equal(await filtro(TIENDA), "eq.false");
  // A los demás ya se las quita la base; quien modera las sigue viendo.
  assert.equal(await filtro("22222222-2222-4222-8222-222222222222"), null);
  assert.equal(await filtro(null), null);
});

test("sin fallos no hay avisos y los conteos son los de la base", async () => {
  const { avisos, cabecera, pestanas, reportados } = await tienda();
  assert.deepEqual(avisos, [undefined, undefined]);
  assert.deepEqual([cabecera.productCount, cabecera.followersCount, cabecera.followingCount], [1, 3, 2]);
  assert.equal(pestanas.reviewCount, undefined, "las pestañas dicen cuántas reseñas hay");
  assert.equal((pestanas.masResenas as { total: number }).total, 2);
  assert.deepEqual(reportados, []);
});

test("si las publicaciones no cargan se dice, en vez de una tienda vacía", async () => {
  const { avisos, cabecera, reportados } = await tienda({ errores: { products_services: CAIDA } });
  assert.deepEqual(avisos, ["las publicaciones", undefined]);
  assert.equal(cabecera.productCount, "—");
  assert.deepEqual(reportados, ["products_services"]);
});

for (const lado of ["buyer_to_seller", "seller_to_buyer"]) {
  test(`si no cargan las reseñas (${lado}) se dice, y no se cuentan cero`, async () => {
    const { avisos, pestanas, reportados } = await tienda({
      errores: { reviews: (url) => (url.searchParams.get("review_type") === `eq.${lado}` ? CAIDA : undefined) },
    });
    assert.deepEqual(avisos, [undefined, "las reseñas"]);
    assert.equal(pestanas.reviewCount, null);
    assert.deepEqual(reportados, ["reviews"]);
  });
}

test("un conteo de seguidores que no llega no se vuelve cero, y uno que es cero sí se dice", async () => {
  const numeros = async (contestacion: { status: number; body: unknown }) => {
    const { cabecera } = await tienda({ rpc: { contar_seguidores: () => contestacion } });
    return [cabecera.followersCount, cabecera.followingCount];
  };
  assert.deepEqual(await numeros(CAIDA), ["—", "—"]);
  assert.deepEqual(await numeros({ status: 200, body: [{ seguidores: 0, siguiendo: 0 }] }), [0, 0]);
});

test("los dos conteos salen de una llamada; a quién sigue cada quien no se pide", async () => {
  const VISITA = "22222222-2222-4222-8222-222222222222";
  for (const [usuario, lecturas] of [[null, []], [{ id: VISITA }, [[`eq.${VISITA}`, `eq.${TIENDA}`]]]] as const) {
    const { cabecera, peticiones } = await tienda({ usuario });
    assert.deepEqual(peticiones.filter(({ recurso }) => recurso === "rpc/contar_seguidores").map(({ cuerpo }) => cuerpo), [{ p_cuenta: TIENDA }]);
    // De la lista solo se lee si quien visita ya la sigue.
    assert.deepEqual(peticiones.filter(({ recurso }) => recurso === "store_follows")
      .map(({ url }) => ["follower_id", "store_id"].map((columna) => new URL(url).searchParams.get(columna))), lecturas);
    assert.equal(cabecera.isFollowing, usuario !== null);
  }
});

test("si no se sabe si ya la sigue, no se ofrece «Seguir»; el resto de la tienda sale", async () => {
  const usuario = { id: "22222222-2222-4222-8222-222222222222" };
  const caida = await tienda({ usuario, errores: { store_follows: CAIDA } });
  assert.equal(caida.cabecera.isFollowing, null);
  assert.equal(caida.cabecera.productCount, 1);
  assert.deepEqual(caida.reportados, ["store_follows"]);

  const sinSeguir = await tienda({ usuario, tablas: { profiles: [PERFIL] } });
  assert.deepEqual([sinSeguir.cabecera.isFollowing, sinSeguir.reportados], [false, []]);
});

test("si no se puede contar si ya le compró, se reporta", async () => {
  const caida = await tienda({
    usuario: { id: "22222222-2222-4222-8222-222222222222" },
    perfiles: [{ ...PERFIL, google_resenas_url: "https://g.page/r/ejemplo/review" }],
    errores: { sale_confirmations: CAIDA },
  });
  assert.deepEqual(caida.reportados, ["sale_confirmations"]);
});

test("solo es 404 la tienda que no existe; si la base falla, se puede reintentar", async () => {
  await assert.rejects(tienda({ perfiles: [] }), /^Error: 404$/);
  const sinId = { status: 400, body: { code: "22P02", message: "invalid input syntax for type uuid", details: null, hint: null } };
  await assert.rejects(tienda({ errores: { profiles: sinId } }, "hola"), /^Error: 404$/);
  await assert.rejects(tienda({ errores: { profiles: CAIDA } }), /No se pudo leer la tienda/);
});
