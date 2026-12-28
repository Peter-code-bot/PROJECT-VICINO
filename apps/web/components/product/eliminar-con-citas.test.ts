/**
 * Eliminar un servicio no cancela sus citas: la pregunta dice cuántas quedan, para que nadie se quede esperando.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";

type Modulo = typeof import("./delete-listing-dialog");

const cita = (appointment_start: string, appointment_date = "2999-01-07") => ({ appointment_date, appointment_start, appointment_end: "23:00:00" });

async function pregunta(citas: Array<ReturnType<typeof cita>>, { falla = false, abierta = true } = {}) {
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const supabase = crearSupabaseFalso({
    usuario: { id: "v1" }, tablas: { appointments: citas }, errores: falla ? { appointments: { status: 500, body: { message: "sin red" } } } : {},
  });
  const { DeleteListingDialog } = await cargarReal<Modulo>("components/product/delete-listing-dialog.tsx", {
    aislarEntrada: { reales: ["@/lib/next-navigation-error", "@/app/(marketplace)/vender/citas-que-quedan"] },
    stubs: {
      react,
      "@/app/(marketplace)/vender/actions": { deleteProduct: async () => undefined },
      "@/lib/supabase/client": { createClient: () => supabase.cliente },
      "@/lib/observability/reportar": { reportarError: () => {} },
    },
  });
  const hoja = pintor.montar(DeleteListingDialog, { productId: "p1", open: abierta, onOpenChange: () => {} });
  hoja.arbol();
  correr();
  await new Promise((seguir) => setTimeout(seguir, 20));
  return { texto: textoDe(hoja.arbol()), pedidas: supabase.peticiones.map(({ url }) => decodeURIComponent(url)) };
}

test("dice cuántas citas quedan por venir y que no se cancelan solas", async () => {
  const { texto, pedidas } = await pregunta([cita("10:00:00"), cita("12:00:00"), cita("10:00:00", "2020-01-07")]);
  assert.match(texto, /Tienes 2 citas por venir\. Se quedan apartadas: si no puedes atenderlas, cancélalas en «Mis citas»\./);
  assert.match(texto, /Esta acción no se puede deshacer/);
  assert.match(pedidas.join(" "), /product_id=eq\.p1&status=eq\.confirmed/);
});

test("sin citas por venir pregunta lo de siempre", async () => {
  const { texto } = await pregunta([cita("10:00:00", "2020-01-07")]);
  assert.doesNotMatch(texto, /cita/);
  assert.match(texto, /¿Eliminar esta publicación\?/);
});

test("si no se pudieron leer, no estorba: se puede eliminar igual", async () => {
  assert.doesNotMatch((await pregunta([cita("10:00:00")], { falla: true })).texto, /cita/);
});

test("cerrada no pide nada", async () => {
  assert.deepEqual((await pregunta([cita("10:00:00")], { abierta: false })).pedidas, []);
});
