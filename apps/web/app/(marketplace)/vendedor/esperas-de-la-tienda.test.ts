/**
 * La tienda pide a la vez lo que no depende entre si. En fila, cada lectura
 * sumaba su ida y vuelta antes de que quien entra viera algo.
 *
 * Pedir a la vez trae un riesgo: si una falla y la pagina ya no espera a las
 * demas, un rechazo sin atender puede tumbar el proceso de Node.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { medirEsperas } from "../../../lib/pruebas/medir-esperas";
import { crearSupabaseFalso, type OpcionesSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: (props: { params: Promise<{ id: string }> }) => Promise<unknown> };

const TIENDA = "11111111-1111-4111-8111-111111111111";
const VISITA = "22222222-2222-4222-8222-222222222222";
const PROGRAMA = "33333333-3333-4333-8333-333333333333";
const PERFIL = { id: TIENDA, nombre: "Ana", es_vendedor: true, google_resenas_url: "https://g.page/r/ejemplo/review" };
const TABLAS = {
  profiles: [PERFIL],
  products_services: [{ id: "p1" }],
  reviews: [{ id: "r1" }],
  store_follows: [{ id: "s1" }],
  sale_confirmations: [{ id: "v1" }],
  loyalty_programs: [{
    id: PROGRAMA, seller_id: TIENDA, nombre: "Sellos", premio: "Un café", meta_sellos: 8,
    condiciones: null, color: "#4A7970", plantilla: "clasica", status: "activo",
  }],
};
/** Las tarjetas de quien visita: la de esta tienda y la de otra. */
const TARJETAS = [["44444444-4444-4444-8444-444444444444", 9], [PROGRAMA, 5]].map(([programa, meta_canje], n) => ({
  id: `55555555-5555-4555-8555-55555555555${n}`, meta_canje, public_id: `p${n}`, status: "activa",
  sellos_disponibles: 3, sellos_totales: 3, premios_canjeados: 0, created_at: "2026-12-01T10:00:00Z",
  program: { id: programa, nombre: "Sellos", premio: "Un café", meta_sellos: 8, color: "#4A7970", plantilla: "clasica", status: "activo" },
  negocio: { id: TIENDA, nombre: "Ana", foto: null },
}));
const CAIDA = { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null } };
const SIN_TIENDA = { ...TABLAS, profiles: [] };
const TODO_CAIDO = Object.fromEntries(Object.keys(TABLAS).filter((tabla) => tabla !== "profiles").map((tabla) => [tabla, CAIDA]));

const OfertaLealtad = () => null;
const ProfileHeader = () => null;

/** Abre la tienda con sesion; `sesionRota` hace que la consulta a Auth lance. */
async function abrir({ sesionRota = false, ...opciones }: Partial<OpcionesSupabaseFalso> & { sesionRota?: boolean } = {}) {
  const sentry = sentryEspia();
  const { esperas, pedir, correr } = medirEsperas();
  const { cliente } = crearSupabaseFalso({
    usuario: { id: VISITA },
    tablas: TABLAS,
    rpc: { loyalty_mis_tarjetas: () => ({ status: 200, body: TARJETAS }) },
    alPedir: async ({ recurso }) => {
      await pedir(recurso);
      return undefined;
    },
    ...opciones,
  });
  const getUser = async () => {
    await pedir("auth");
    if (sesionRota) throw new Error("Auth no contesta");
    return cliente.auth.getUser();
  };
  const { default: Tienda } = await cargarReal<Pagina>("app/(marketplace)/vendedor/[id]/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/navigation": { notFound: () => { throw new Error("404"); } },
      "@/lib/supabase/server": { createClient: async () => ({ ...cliente, auth: { getUser } }) },
      "@/components/lealtad/oferta-lealtad": { OfertaLealtad },
      "../../perfil/profile-header": { ProfileHeader },
    },
    aislarEntrada: {
      reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/perfil/resenas", "@/lib/lealtad/datos", "@/lib/precio/leer-unidades"],
    },
  });
  const pagina = correr(Tienda({ params: Promise.resolve({ id: TIENDA }) }));
  return {
    esperas, pagina,
    reportados: () => sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { query?: string }).query),
  };
}

/** Los rechazos sin atender que deja `trabajo`, contando los que llegan despues de que termine. */
async function rechazosSinAtender(trabajo: () => Promise<unknown>): Promise<unknown[]> {
  const sueltos: unknown[] = [];
  const anotar = (razon: unknown) => { sueltos.push(razon); };
  process.on("unhandledRejection", anotar);
  try {
    await trabajo();
    for (let i = 0; i < 50; i++) await new Promise((seguir) => setImmediate(seguir));
  } finally {
    process.off("unhandledRejection", anotar);
  }
  return sueltos;
}

test("la tienda completa abre con tres esperas seguidas, no una por lectura", async () => {
  const { esperas, pagina } = await abrir();
  const arbol = await pagina;
  assert.deepEqual(esperas, [
    ["auth", "profiles"],
    ["loyalty_programs", "products_services", "reviews", "reviews", "rpc/contar_seguidores", "sale_confirmations", "store_follows"],
    ["rpc/loyalty_mis_tarjetas", "rpc/unidades_de_precio"],
  ]);
  const [cabecera] = buscarElementos(arbol, ProfileHeader);
  assert.equal(cabecera?.props?.isFollowing, true);
  assert.equal((cabecera?.props?.enlacesNegocio as { props: Record<string, unknown> }).props.mostrarResenasGoogle, true);
  const [oferta] = buscarElementos(arbol, OfertaLealtad);
  assert.deepEqual(oferta?.props?.membresia, TARJETAS[1], "la de este programa, con la meta que se le cobra");
});

test("una tienda que no existe no pide nada más, y es 404 aunque la sesión falle", async () => {
  for (const sesionRota of [false, true]) {
    const { esperas, pagina, reportados } = await abrir({ tablas: SIN_TIENDA, sesionRota });
    await assert.rejects(pagina, /^Error: 404$/);
    assert.deepEqual(esperas, [["auth", "profiles"]]);
    assert.deepEqual(reportados(), []);
  }
});

test("un fallo de lealtad se reporta y no se pinta; el resto de la tienda sigue", async () => {
  const { pagina, reportados } = await abrir({ errores: { loyalty_programs: CAIDA } });
  const arbol = await pagina;
  assert.equal(buscarElementos(arbol, OfertaLealtad).length, 0);
  assert.equal(buscarElementos(arbol, ProfileHeader)[0]?.props?.productCount, 1);
  assert.deepEqual(reportados(), ["loyalty_programs"]);
});

test("si falla la membresía, la tarjeta sale igual y se reporta", async () => {
  const { pagina, reportados } = await abrir({ rpc: { loyalty_mis_tarjetas: () => CAIDA } });
  const [oferta] = buscarElementos(await pagina, OfertaLealtad);
  assert.equal(oferta?.props?.membresia, null);
  assert.deepEqual(reportados(), ["loyalty_programs"]);
});

test("ninguna lectura que falla queda sin atender cuando otra falla antes", async () => {
  const casos: Array<[Parameters<typeof abrir>[0], RegExp | null]> = [
    [{ errores: { ...TODO_CAIDO, profiles: CAIDA }, sesionRota: true }, /No se pudo leer la tienda/],
    [{ tablas: SIN_TIENDA, errores: TODO_CAIDO, sesionRota: true }, /^Error: 404$/],
    [{ errores: TODO_CAIDO, sesionRota: true }, /Auth no contesta/],
    [{ errores: TODO_CAIDO }, null],
  ];
  for (const [opciones, falla] of casos) {
    const sueltos = await rechazosSinAtender(async () => {
      const { pagina } = await abrir(opciones);
      if (falla) await assert.rejects(pagina, falla);
      else await pagina;
    });
    assert.deepEqual(sueltos, []);
  }
});
