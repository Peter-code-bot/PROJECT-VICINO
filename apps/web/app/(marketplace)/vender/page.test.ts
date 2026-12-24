/**
 * Abrir Vender (vender/page.tsx).
 *
 * Si no se podia leer el perfil, la pantalla decia «Tu perfil de vendedor está
 * inactivo» a quien lo tenia activo. Un fallo es un fallo: se lanza, y
 * app/error.tsx lo dice y deja reintentar. Inactivo, solo cuando se leyo.
 *
 * Tambien, que la bienvenida la vea solo quien acaba de terminar el alta para vender, y que
 * la ubicacion que se propone sea la de su ultima publicacion.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const ANA = "30000000-0000-4000-8000-000000000001";
const BIENVENIDA = "Tu cuenta quedó lista. Publica lo primero que quieras vender.";

const ULTIMA = { id: "p9", ubicacion: "La Paz, Puebla" };
const PUNTO = { lat: 19.0312, lng: -98.2297, precision: "aproximada", revision: 3 };

interface Escena { perfil?: Fila[]; fallo?: RespuestaFalsa; busqueda?: Record<string, string | string[]>; publicaciones?: Fila[]; punto?: RespuestaFalsa }

/** Lo que recibe el formulario y lo que se lee en la pagina. */
async function abrir({ perfil = [{ es_vendedor: true }], fallo, busqueda = {}, publicaciones = [], punto = { status: 200, body: PUNTO } }: Escena = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: ANA }, tablas: { profiles: perfil, products_services: publicaciones }, errores: fallo && { profiles: fallo },
    rpc: { ubicacion_de_mi_publicacion: () => punto },
  });
  const reportes = sentryEspia();
  const ProductForm = () => null;
  const { default: Vender } = await cargarReal<{ default: (props: { searchParams: Promise<unknown> }) => Promise<unknown> }>("app/(marketplace)/vender/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { redirect: (destino: string) => assert.fail(`redirige a ${destino}`) },
      "./product-form": { ProductForm },
      "@sentry/nextjs": { ...reportes, getClient: () => ({}) },
    },
  });
  const arbol = await Vender({ searchParams: Promise.resolve(busqueda) });
  const props = buscarElementos(arbol, ProductForm)[0]?.props;
  return { inactivo: props?.sellerInactive, anterior: props?.ubicacionAnterior, texto: textoDe(arbol), peticiones, reportes };
}

test("si no se puede leer el perfil, falla en vez de decir que está inactivo", async () => {
  const fallo = { status: 503, body: { code: "PGRST000", message: "sin conexion con la base", details: null, hint: null } };
  await assert.rejects(abrir({ fallo }), { name: "PostgrestError", code: "PGRST000" });
});

test("dice que está inactivo solo a quien no vende", async () => {
  assert.equal((await abrir({ perfil: [{ es_vendedor: false }] })).inactivo, true);
  assert.equal((await abrir()).inactivo, false);
});

test("la bienvenida la ve quien llega del alta, no quien entra a Vender por otro camino", async () => {
  assert.equal((await abrir({ busqueda: { bienvenida: "1" } })).texto, BIENVENIDA);
  assert.equal((await abrir()).texto, "");
  assert.equal((await abrir({ busqueda: { from: "/perfil" } })).texto, "");
  // Con el perfil inactivo, el formulario ya dice qué falta: no está «lista».
  assert.equal((await abrir({ perfil: [{ es_vendedor: false }], busqueda: { bienvenida: "1" } })).texto, "");
});

test("propone la ubicación de su última publicación, y solo de las suyas", async () => {
  const { anterior, peticiones } = await abrir({ publicaciones: [ULTIMA] });
  assert.deepEqual(anterior, { lat: PUNTO.lat, lng: PUNTO.lng, etiqueta: "La Paz, Puebla" });
  const consulta = new URL(peticiones.find(({ recurso }) => recurso === "products_services")!.url).searchParams;
  assert.equal(consulta.get("creador_id"), `eq.${ANA}`);
  assert.equal(consulta.get("estatus"), "neq.eliminado");
  assert.equal(consulta.get("order"), "created_at.desc");
  assert.deepEqual(peticiones.find(({ recurso }) => recurso === "rpc/ubicacion_de_mi_publicacion")?.cuerpo, { p_product_id: ULTIMA.id });
});

test("la zona que se propone no lleva calle ni número", async () => {
  const { anterior } = await abrir({ publicaciones: [{ ...ULTIMA, ubicacion: "Calle 5 de Mayo 12, Centro, Puebla, 72000" }] });
  assert.equal((anterior as { etiqueta: string }).etiqueta, "Zona seleccionada en el mapa");
});

test("la dirección de un local no se copia a otra publicación, aunque sea corta", async () => {
  const { anterior } = await abrir({
    publicaciones: [{ ...ULTIMA, ubicacion: "Av. Juárez 123, Puebla" }], punto: { status: 200, body: { ...PUNTO, precision: "exacta" } },
  });
  assert.deepEqual(anterior, { lat: PUNTO.lat, lng: PUNTO.lng, etiqueta: "Zona seleccionada en el mapa" });
});

test("sin publicaciones o sin punto no propone nada", async () => {
  assert.equal((await abrir()).anterior, undefined);
  assert.equal((await abrir({ publicaciones: [ULTIMA], punto: { status: 200, body: null } })).anterior, undefined);
  assert.equal((await abrir({ publicaciones: [ULTIMA], punto: { status: 200, body: { ...PUNTO, lat: null, lng: null } } })).anterior, undefined);
});

test("si esa ubicación no se puede leer, se publica igual y el fallo se reporta", async () => {
  const { anterior, inactivo, reportes } = await abrir({ publicaciones: [ULTIMA], punto: { status: 500, body: { code: "XX000", message: "fallo", details: null, hint: null } } });
  assert.equal(anterior, undefined);
  assert.equal(inactivo, false);
  assert.equal(reportes.captureException.llamadas.length, 1);
});
