/** «Mis solicitudes»: todo lo que pidió esta cuenta, dicho en llano y con la fecha de Puebla. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/database.types";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../pruebas/supabase-falso";
import { misSolicitudes } from "./mis-solicitudes";

const YO = "00000000-0000-4000-8000-0000000000a1";

const fila = (cambios: Fila = {}): Fila => ({
  id: "s1", title: "Busco plomero", description: null, budget_estimated: null, status: "open", expires_at: "2099-01-01T00:00:00Z",
  purchase_request_categories: [], request_responses: [], ...cambios,
});

async function leer(t: TestContext, filas: Fila[], { ahora = "2026-12-29T18:00:00Z", cuantas = 12, error }: { ahora?: string; cuantas?: number; error?: RespuestaFalsa } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(ahora) });
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: YO }, tablas: { purchase_requests: filas }, errores: error && { purchase_requests: error },
  });
  try {
    return { ...await misSolicitudes(cliente as unknown as SupabaseClient<Database>, YO, cuantas), peticiones };
  } finally {
    t.mock.timers.reset();
  }
}

/** Lo que se lee de una sola, y si cuenta como abierta. */
async function comoEsta(t: TestContext, status: string, expires_at: string, ahora?: string) {
  const { solicitudes: [una] } = await leer(t, [fila({ status, expires_at })], { ahora });
  return [una?.comoEsta, una?.abierta];
}

test("cada una dice cómo está", async (t) => {
  assert.deepEqual(await comoEsta(t, "open", "2027-01-03T18:00:00Z"), ["Abierta hasta el 3 de enero", true]);
  assert.deepEqual(await comoEsta(t, "expired", "2026-07-12T18:00:00Z"), ["Venció el 12 de julio", false]);
  assert.deepEqual(await comoEsta(t, "closed", "2099-01-01T00:00:00Z"), ["Cerrada", false], "aunque su fecha no haya llegado");
});

test("pasada de fecha ya venció, aunque la base aún no la marque", async (t) => {
  assert.deepEqual(await comoEsta(t, "open", "2026-12-29T17:59:00Z"), ["Venció el 29 de diciembre", false]);
});

test("el día es el de Puebla y no el del servidor", async (t) => {
  // Las 11 de la noche del 3 de enero, cuando en UTC ya es 4.
  assert.deepEqual(await comoEsta(t, "open", "2027-01-04T05:00:00Z"), ["Abierta hasta el 3 de enero", true]);
});

test("el año solo sale cuando no es este", async (t) => {
  assert.deepEqual(await comoEsta(t, "expired", "2025-12-30T18:00:00Z"), ["Venció el 30 de diciembre de 2025", false]);
  // Las 9 de la noche del 31 en Puebla: en UTC ya es otro año.
  assert.deepEqual(await comoEsta(t, "expired", "2026-12-30T18:00:00Z", "2027-01-01T03:00:00Z"), ["Venció el 30 de diciembre", false]);
});

test("trae las ofertas que se pueden ver y las categorías que siguen", async (t) => {
  const { solicitudes } = await leer(t, [fila({
    description: "Gotea el lavabo", budget_estimated: 300,
    purchase_request_categories: [{ categories: { slug: "servicios-hogar" } }, { categories: null }],
    request_responses: [{ id: "o1", profiles: { id: "v1" } }, { id: "o2", profiles: { id: "v2" } }],
  })]);
  assert.deepEqual(solicitudes, [{
    id: "s1", title: "Busco plomero", description: "Gotea el lavabo", budget_estimated: 300,
    abierta: true, comoEsta: "Abierta hasta el 31 de diciembre", categories: [{ slug: "servicios-hogar" }], ofertas: 2,
  }]);
});

test("pide solo las de esta cuenta, estén como estén, de la más nueva a la más vieja", async (t) => {
  const { peticiones } = await leer(t, []);
  assert.equal(peticiones.length, 1);
  const filtros = new URL(peticiones[0]!.url).searchParams;
  assert.deepEqual([filtros.get("buyer_id"), filtros.get("status"), filtros.get("order"), filtros.get("limit")], [`eq.${YO}`, null, "created_at.desc,id.desc", "13"]);
  assert.match(filtros.get("select") ?? "", /request_responses\(id,profiles!request_responses_seller_id_fkey!inner\(id\)\)/, "sin las ofertas de cuentas que ya no se ven");
});

test("dice si hay más sin enseñar la que sobra", async (t) => {
  const filas = Array.from({ length: 13 }, (_, i) => fila({ id: `s${i}` }));
  const llena = await leer(t, filas);
  assert.deepEqual([llena.solicitudes.length, llena.hayMas], [12, true]);
  const justa = await leer(t, filas.slice(1));
  assert.deepEqual([justa.solicitudes.length, justa.hayMas], [12, false]);
});

test("si no se pudo leer, lo dice: no es lo mismo que no tener ninguna", async (t) => {
  await assert.rejects(leer(t, [], { error: { status: 500, body: { code: "57014", message: "sintético", details: null, hint: null } } }), { code: "57014" });
});
