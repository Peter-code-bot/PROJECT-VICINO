/** «Volver a pedir»: el formulario sale lleno con lo que decía la solicitud, y listo para publicarse como una nueva. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CATEGORIES, createPurchaseRequestSchema } from "@vicino/shared";
import { cargarReal, espia } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../pruebas/supabase-falso";
import type { SolicitudPorRepetir } from "./volver-a-pedir";

const [UNA, OTRA] = CATEGORIES;
const VIEJA: SolicitudPorRepetir = {
  id: "30000000-0000-4000-8000-000000000020", title: "Busco plomero", description: "Gotea el lavabo", budget_estimated: 300, categories: [{ slug: UNA!.slug }],
};
const ZONA: RespuestaFalsa = { status: 200, body: { lat: 19.04, lng: -98.2 } };
const fallo = (code: string): RespuestaFalsa => ({ status: 400, body: { code, message: "sintético", details: null, hint: null } });

async function llenar(cambios: Partial<SolicitudPorRepetir> = {}, zona: RespuestaFalsa | "se corta" = ZONA) {
  const reportarError = espia<[unknown, object]>();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "yo" },
    alPedir: () => { if (zona === "se corta") throw new TypeError("Failed to fetch"); return zona; },
  });
  const { borradorDe } = await cargarReal<typeof import("./volver-a-pedir")>("lib/solicitudes/volver-a-pedir.ts", {
    stubs: { "@/lib/observability/reportar": { reportarError } },
  });
  const borrador = await borradorDe(cliente as unknown as Parameters<typeof borradorDe>[0], { ...VIEJA, ...cambios });
  return { borrador, peticiones, reportes: reportarError.llamadas.map(([, contexto]) => contexto) };
}

test("lleva título, descripción, categoría, presupuesto y zona; la foto se elige otra vez", async () => {
  const { borrador, peticiones } = await llenar();
  assert.deepEqual(borrador, {
    title: "Busco plomero", description: "Gotea el lavabo", budget: "300", expiryHours: 72,
    categories: [{ slug: UNA!.slug, nombre: UNA!.name }], imageFile: null,
    locationData: { lat: 19.04, lng: -98.2, address: "Zona seleccionada en el mapa" },
  });
  assert.deepEqual(peticiones.map(({ recurso, cuerpo }) => [recurso, cuerpo]), [["rpc/zona_de_mi_solicitud", { p_solicitud: VIEJA.id }]], "no escribe nada: publicar es de la persona");
});

test("lo que no se puso sale vacío, y no como «null» ni como $0", async () => {
  const { borrador } = await llenar({ description: null, budget_estimated: null });
  assert.deepEqual([borrador.description, borrador.budget], ["", ""]);
  assert.equal((await llenar({ budget_estimated: 0 })).borrador.budget, "");
});

test("lo que ya no se aceptaría al publicar no se arrastra", async () => {
  const { borrador } = await llenar({ title: "😀".repeat(80), categories: [{ slug: "ya-no-existe" }, { slug: OTRA!.slug }] });
  assert.equal(borrador.title, "😀".repeat(50), "el título cabe, sin partir un dibujo");
  assert.deepEqual(borrador.categories, [{ slug: OTRA!.slug, nombre: OTRA!.name }]);
  const { success } = createPurchaseRequestSchema.safeParse({
    operation_id: "30000000-0000-4000-8000-000000000099", request_title: borrador.title, request_description: borrador.description,
    request_budget: Number(borrador.budget), request_lat: borrador.locationData.lat, request_lng: borrador.locationData.lng,
    category_slugs: borrador.categories.map(({ slug }) => slug), expiry_hours: borrador.expiryHours,
  });
  assert.equal(success, true, "pasa las reglas de una nueva");
});

for (const [caso, zona, reportes] of [
  ["la base todavía no sabe darla", fallo("PGRST202"), 0],
  ["se corta la red", "se corta", 0],
  ["la base falla", fallo("57014"), 1],
  ["no es suya", { status: 200, body: null }, 0],
] as const) {
  test(`si ${caso}, se abre con lo demás y la zona se elige ahí`, async () => {
    const resultado = await llenar({}, zona);
    assert.deepEqual(resultado.borrador.locationData, { lat: 0, lng: 0, address: "" });
    assert.equal(resultado.borrador.title, "Busco plomero");
    assert.equal(resultado.reportes.length, reportes);
  });
}
