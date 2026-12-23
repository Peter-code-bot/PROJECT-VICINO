/**
 * Abrir Vender (vender/page.tsx).
 *
 * Si no se podia leer el perfil, la pantalla decia «Tu perfil de vendedor está
 * inactivo» a quien lo tenia activo. Un fallo es un fallo: se lanza, y
 * app/error.tsx lo dice y deja reintentar. Inactivo, solo cuando se leyo.
 *
 * Tambien, que la bienvenida la vea solo quien acaba de terminar el alta para vender.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const ANA = "30000000-0000-4000-8000-000000000001";
const BIENVENIDA = "Tu cuenta quedó lista. Publica lo primero que quieras vender.";

interface Escena { perfil?: Fila[]; fallo?: RespuestaFalsa; busqueda?: Record<string, string | string[]> }

/** Lo que recibe el formulario y lo que se lee en la pagina. */
async function abrir({ perfil = [{ es_vendedor: true }], fallo, busqueda = {} }: Escena = {}) {
  const { cliente } = crearSupabaseFalso({ usuario: { id: ANA }, tablas: { profiles: perfil }, errores: fallo && { profiles: fallo } });
  const ProductForm = () => null;
  const { default: Vender } = await cargarReal<{ default: (props: { searchParams: Promise<unknown> }) => Promise<unknown> }>("app/(marketplace)/vender/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { redirect: (destino: string) => assert.fail(`redirige a ${destino}`) },
      "./product-form": { ProductForm },
    },
  });
  const arbol = await Vender({ searchParams: Promise.resolve(busqueda) });
  return { inactivo: buscarElementos(arbol, ProductForm)[0]?.props?.sellerInactive, texto: textoDe(arbol) };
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
