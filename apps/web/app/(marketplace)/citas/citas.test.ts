/**
 * Las citas ya agendadas: la lista y el detalle.
 *
 * Los fallos que esto vigila:
 *  - Con la publicacion en pausa, quien tenia cita leia «Publicación
 *    eliminada»: la base no enseña a terceros lo que no esta publicado.
 *  - Un fallo al leer se pintaba como «Sin citas» o como una cita que no existe.
 *  - Una cita a la que si se fue salia «Vencida», en rojo.
 *  - Una que termina pasada la medianoche salia «Pasada» desde la mañana.
 *  - «Dejar reseña» no salia nunca: esperaba una cita «completada», y nadie la marca asi.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type Peticion, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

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
  id: CITA, product_id: "p1", appointment_date: "2026-12-22", appointment_start: "17:00:00", appointment_end: "18:00:00",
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
  /** Las ventas completadas de esa publicacion entre las dos personas, la mas nueva primero. */
  ventas?: Fila[] | RespuestaFalsa;
  /** Para mirar lo que se pidio y lo que se reporto. */
  peticiones?: Peticion[];
  sentry?: ReturnType<typeof sentryEspia>;
}

async function pintar(ruta: string, { filas = [], error, quien = COMPRADOR, ventas = [], peticiones = [], sentry = sentryEspia() }: Lectura): Promise<string> {
  const { cliente } = crearSupabaseFalso({
    usuario: quien,
    tablas: { appointments: filas, ...(Array.isArray(ventas) && { sale_confirmations: ventas }) },
    errores: { ...(error && { appointments: error }), ...(!Array.isArray(ventas) && { sale_confirmations: ventas }) },
    alPedir: (peticion) => { peticiones.push(peticion); return undefined; },
  });
  const { default: Pagina } = await cargarReal<{ default: (props: { params: Promise<{ id: string }> }) => Promise<ReactElement> }>(ruta, {
    stubs: {
      "next/navigation": {
        redirect: () => assert.fail("no deberia redirigir"),
        notFound: () => { throw new NoExiste(); },
      },
      "next/link": { default: ({ href, children }: { href: string; children?: string }) => createElement("a", { href }, children) },
      "@sentry/nextjs": sentry,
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

/** A donde lleva «Dejar reseña», si sale. */
const resena = async (lectura: Lectura) =>
  /<a href="([^"]+)">Dejar reseña<\/a>/.exec(await detalle(lectura))?.[1]?.replaceAll("&amp;", "&");
const venta = (id: string, ...resenas: string[]): Fila => ({ id, reviews: resenas.map((review_type) => ({ review_type })) });

test("pasada la cita, quien ya tiene la venta confirmada puede dejar su reseña", async () => {
  a("18:01");
  const filas = [cita()];
  const peticiones: Peticion[] = [];
  assert.equal(await resena({ filas, ventas: [venta("v1")], peticiones }), "/historial/review?sale=v1&type=buyer_to_seller");
  assert.equal(await resena({ filas, ventas: [venta("v1")], quien: VENDEDOR }), "/historial/review?sale=v1&type=seller_to_buyer");
  const filtros = new URL(peticiones.find(({ recurso }) => recurso === "sale_confirmations")?.url ?? "").searchParams;
  assert.deepEqual(
    ["product_id", "buyer_id", "seller_id", "status", "order"].map((campo) => filtros.get(campo)),
    ["eq.p1", `eq.${COMPRADOR.id}`, `eq.${VENDEDOR.id}`, "eq.completed", "completed_at.desc"],
  );
  // Con la publicacion en pausa la reseña sigue siendo suya.
  assert.equal(await resena({ filas: [cita({ products_services: null })], ventas: [venta("v1")] }), "/historial/review?sale=v1&type=buyer_to_seller");
});

test("la reseña es de la venta mas nueva que le falta reseñar", async () => {
  a("18:01");
  const filas = [cita()];
  assert.equal(await resena({ filas, ventas: [venta("v2", "seller_to_buyer"), venta("v1", "buyer_to_seller")] }), "/historial/review?sale=v2&type=buyer_to_seller");
  assert.equal(await resena({ filas, ventas: [venta("v2", "buyer_to_seller"), venta("v1")] }), "/historial/review?sale=v1&type=buyer_to_seller");
  // Ya la dejo: la pagina de reseñas lo regresaria al historial.
  assert.equal(await resena({ filas, ventas: [venta("v1", "buyer_to_seller", "seller_to_buyer")] }), undefined);
  assert.equal(await resena({ filas, ventas: [] }), undefined);
});

test("antes de que termine, o si se cancelo, no hay reseña que ofrecer", async () => {
  const ventas = [venta("v1")];
  a("17:30");
  assert.equal(await resena({ filas: [cita()], ventas }), undefined);
  a("18:01");
  assert.equal(await resena({ filas: [cita({ status: "cancelled" })], ventas }), undefined);
  // La completada, a la hora que sea.
  a("09:00");
  assert.match(await resena({ filas: [cita({ status: "completed" })], ventas }) ?? "", /sale=v1/);
});

test("si no se pueden leer las ventas, el detalle sale sin el boton y el fallo se reporta", async () => {
  a("18:01");
  const sentry = sentryEspia();
  assert.equal(await resena({ filas: [cita()], ventas: FALLO, sentry }), undefined);
  assert.equal(sentry.captureException.llamadas.length, 1);
});
