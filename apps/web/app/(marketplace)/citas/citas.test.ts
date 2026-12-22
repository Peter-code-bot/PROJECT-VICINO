/**
 * Las citas ya agendadas: la lista y el detalle.
 *
 * Los fallos que esto vigila:
 *  - Con la publicacion en pausa, quien tenia cita leia «Publicación
 *    eliminada»: la base no enseña a terceros lo que no esta publicado.
 *  - Un fallo al leer se pintaba como «Sin citas» o como una cita que no existe.
 *  - Una cita a la que si se fue salia «Vencida», en rojo.
 *  - Una que termina pasada la medianoche salia «Pasada» desde la mañana.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

process.env.TZ = "UTC";

const COMPRADOR = { id: "00000000-0000-4000-8000-0000000000a1" };
const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };
const CITA = "00000000-0000-4000-8000-0000000000d1";

const conError = (status: number, code: string): RespuestaFalsa =>
  ({ status, body: { code, message: `error sintetico ${code}`, details: null, hint: null } });
const FALLO = conError(500, "57014");

class NoExiste extends Error {}

const persona = (id: string, nombre: string) => ({ id, nombre, foto: null, es_vendedor: false, seller_type: null, nombre_negocio: null });

const cita = (cambios: Fila = {}): Fila => ({
  id: CITA, appointment_date: "2026-12-22", appointment_start: "17:00:00", appointment_end: "18:00:00",
  status: "confirmed", notes: null, buyer_id: COMPRADOR.id, seller_id: VENDEDOR.id, created_at: "2026-12-20T18:00:00Z",
  products_services: {
    id: "p1", titulo: "Corte de prueba", imagen_principal: null, precio: 100, modo_precio: "precio",
    categoria: "belleza", slug: "corte", ubicacion: "Calle Inventada 000", product_categories: [],
  },
  buyer: persona(COMPRADOR.id, "Compradora de prueba"),
  seller: persona(VENDEDOR.id, "Vendedora de prueba"),
  ...cambios,
});

/** El 22 de diciembre a esa hora de Puebla (UTC-6 todo el año). */
const a = (hora: string) => mock.timers.setTime(new Date(`2026-12-22T${hora}:00-06:00`).getTime());

beforeEach(() => mock.timers.enable({ apis: ["Date"] }));
afterEach(() => mock.timers.reset());

interface Lectura {
  filas?: Fila[];
  error?: RespuestaFalsa;
  quien?: { id: string };
}

async function pintar(ruta: string, { filas = [], error, quien = COMPRADOR }: Lectura): Promise<string> {
  const { cliente } = crearSupabaseFalso({
    usuario: quien,
    tablas: { appointments: filas },
    errores: error ? { appointments: error } : {},
  });
  const { default: Pagina } = await cargarReal<{ default: (props: { params: Promise<{ id: string }> }) => Promise<ReactElement> }>(ruta, {
    stubs: {
      "next/navigation": {
        redirect: () => assert.fail("no deberia redirigir"),
        notFound: () => { throw new NoExiste(); },
      },
      "next/link": { default: ({ children }: { children?: unknown }) => children },
      "@/components/appointments/cancel-appointment-button": { CancelAppointmentButton: () => "[cancelar]" },
      "@/components/product/foto-publicacion": { FotoPublicacion: ({ src, hueco }: { src: string | null; hueco: unknown }) => [`[foto ${src}]`, hueco] },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  return renderToStaticMarkup(await Pagina({ params: Promise.resolve({ id: CITA }) }));
}

const lista = (lectura: Lectura) => pintar("app/(marketplace)/citas/page.tsx", lectura);
const detalle = (lectura: Lectura) => pintar("app/(marketplace)/citas/[id]/page.tsx", lectura);

test("al terminar su hora, la cita sale como pasada, no como vencida", async () => {
  a("18:01");
  const html = await detalle({ filas: [cita()] });
  assert.match(html, /Pasada/);
  assert.doesNotMatch(html, /Próxima|Vencida|destructive|\[cancelar\]/);
});

test("con la publicacion en pausa, no dice que se elimino", async () => {
  a("09:00");
  const enPausa = [cita({ products_services: null })];
  const comprador = await detalle({ filas: enPausa });
  assert.doesNotMatch(comprador, /eliminada/);
  assert.match(comprador, /Esta publicación ya no está visible\. Escríbele al vendedor para confirmar el lugar\./);
  // El aviso tiene que leerse: se atenua el icono, no el texto.
  assert.doesNotMatch(comprador, /opacity-60"><div/);
  assert.match(await lista({ filas: enPausa }), /Publicación que ya no está visible/);
  // A quien vende, o si la cita ya paso o se cancelo, no hay lugar que confirmar.
  const cancelada = [cita({ products_services: null, status: "cancelled" })];
  assert.doesNotMatch(await detalle({ filas: enPausa, quien: VENDEDOR }), /Escríbele/);
  assert.doesNotMatch(await detalle({ filas: cancelada }), /Escríbele/);
  a("18:01");
  assert.doesNotMatch(await detalle({ filas: enPausa }), /Escríbele/);
});

test("si no se pueden leer las citas, no dice que no hay ninguna", async () => {
  a("09:00");
  await assert.rejects(lista({ error: FALLO }), { code: "57014" });
  assert.match(await lista({}), /Sin citas próximas/);
});

test("si no se puede leer una cita, no dice que no existe", async () => {
  a("09:00");
  // Un Error de verdad: a Sentry, un objeto suelto le llega sin titulo.
  await assert.rejects(detalle({ error: FALLO }), { name: "PostgrestError", code: "57014" });
  await assert.rejects(detalle({}), NoExiste);
  // Un id que no es uuid en la direccion: eso si es una pagina que no existe.
  await assert.rejects(detalle({ error: conError(400, "22P02") }), NoExiste);
});

test("una cita que termina pasada la medianoche no sale como pasada antes de tiempo", async () => {
  const noche = [cita({ appointment_start: "23:30:00", appointment_end: "00:30:00" })];
  a("09:00");
  const html = await detalle({ filas: noche });
  assert.match(html, /Próxima/);
  assert.match(html, /\(60 min\)/);
  mock.timers.setTime(new Date("2026-12-23T00:29:00-06:00").getTime());
  assert.match(await detalle({ filas: noche }), /Próxima/);
  mock.timers.setTime(new Date("2026-12-23T00:31:00-06:00").getTime());
  assert.match(await detalle({ filas: noche }), /Pasada/);
});

test("si la foto ya no existe, el detalle ensena su hueco y no la imagen rota", async () => {
  a("09:00");
  const publicacion = { ...(cita().products_services as Fila), imagen_principal: "https://fotos.test/pozol.jpg" };
  const html = await detalle({ filas: [cita({ products_services: publicacion })] });
  // Que FotoPublicacion cambia una foto por la otra lo prueba su propio archivo.
  assert.match(html, /\[foto https:\/\/fotos\.test\/pozol\.jpg\]<svg[^>]*lucide-calendar/);
});
