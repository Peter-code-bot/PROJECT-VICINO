/**
 * «Mis ventas» del vendedor.
 *
 * Los fallos que esto vigila:
 *  - Una venta de varias piezas enseñaba su total como si fuera el precio de
 *    cada una: «$300 x2» por dos piezas de $150.
 *  - Si fallaba la lectura, decia «Sin ventas aún» a quien si tiene, o volvia a
 *    pedir reseñas ya dejadas.
 *  - «Pendiente» no decía a quién le tocaba confirmar ni llevaba al chat donde
 *    se confirma, y la lista se cortaba en 50 sin decirlo.
 *  - Al cambiarle el nombre a la publicación cambiaba también el de lo ya vendido,
 *    y en «Mis compras» seguía el de la venta.
 *  - Con pago con tarjeta decía que faltaba que confirmara quien compra, y ahí
 *    nadie confirma: falta su pago o su código.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };
const FALLO: RespuestaFalsa = {
  status: 500,
  body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null },
};

const venta = (cambios: Fila = {}): Fila => ({
  id: "v1", product_id: "p1", status: "completed", precio_acordado: 300, cantidad: 1,
  created_at: "2026-12-20T18:00:00Z", completed_at: "2026-12-20T19:00:00Z",
  products_services: { titulo: "Pan de prueba" }, buyer: null, ...cambios,
});

/** De la venta solo llega lo que se pide. */
const comoSePidio = (ventas: Fila[]) => (url: URL): Fila[] => {
  const pedido = url.searchParams.get("select") ?? "";
  return ventas.map((fila) => Object.fromEntries(Object.entries(fila).filter(([columna]) => pedido.includes(columna))));
};

interface Pagina { html: string; /** Las ventas de cada consulta de pagos con tarjeta. */ pagosPedidos: Array<string | null> }

async function abrir(ventas: Fila[], errores: Record<string, RespuestaFalsa> = {}, ordenes: Fila[] = []): Promise<Pagina> {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: VENDEDOR,
    tablas: { sale_confirmations: comoSePidio(ventas), ordenes_pago: ordenes },
    errores,
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/seller/ventas/page.tsx", {
    stubs: {
      "next/navigation": { redirect: () => assert.fail("no deberia redirigir") },
      "next/link": { default: ({ href, children }: { href: string; children?: unknown }) => [`[${href}]`, children] },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  return {
    html: renderToStaticMarkup(await Pagina()),
    pagosPedidos: peticiones.filter(({ recurso }) => recurso === "ordenes_pago").map(({ url }) => new URL(url).searchParams.get("sale_confirmation_id")),
  };
}

const misVentas = async (ventas: Fila[], errores?: Record<string, RespuestaFalsa>): Promise<string> => (await abrir(ventas, errores)).html;

test("una venta de varias piezas dice que es el total", async () => {
  const html = await misVentas([venta({ cantidad: 2 })]);
  assert.match(html, /\$300 total · 2 unidades/);
  assert.doesNotMatch(html, /x2/);
});

test("una venta de una pieza solo lleva su precio", async () => {
  const html = await misVentas([venta()]);
  assert.match(html, />\$300<\/span>/);
});

test("si no se pueden leer las ventas, no dice que no hay ninguna", async () => {
  await assert.rejects(misVentas([], { sale_confirmations: FALLO }), { code: "57014" });
  assert.match(await misVentas([]), /Sin ventas aún/);
});

test("si no se pueden leer las reseñas, no vuelve a pedirlas", async () => {
  await assert.rejects(misVentas([venta()], { reviews: FALLO }), { code: "57014" });
  assert.match(await misVentas([venta()]), /Evaluar/);
});

test("una venta pendiente dice quién falta y abre su chat", async () => {
  const pendiente = { status: "pending_confirmation", completed_at: null, chat_id: "chat-9" };
  const suya = await misVentas([venta({ ...pendiente, seller_confirmed: false })]);
  assert.match(suya, /Falta que la confirmes/);
  assert.match(suya, /\[\/chat\/chat-9\]Abrir chat/);
  const delComprador = await misVentas([venta({ ...pendiente, seller_confirmed: true })]);
  assert.match(delComprador, /Falta que confirme tu comprador/);
  assert.doesNotMatch(await misVentas([venta({ chat_id: null })]), /Falta que|Abrir chat/);
});

/** Lo que dice cada renglón pendiente. */
const faltantes = (html: string) => [...html.matchAll(/<p class="text-xs font-medium[^"]*">([^<]*)<\/p>/g)].map(([, texto]) => texto);

test("con pago con tarjeta dice si falta el pago o el código, y los pregunta todos de una vez", async () => {
  const conTarjeta = { status: "pending_confirmation", completed_at: null, seller_confirmed: true, modo_cobro: "protegido" };
  const ventas = [
    venta({ ...conTarjeta, id: "v1" }), venta({ ...conTarjeta, id: "v2" }), venta({ ...conTarjeta, id: "v3" }),
    venta({ ...conTarjeta, id: "v4", modo_cobro: "directo" }), venta({ id: "v5", modo_cobro: "protegido" }),
  ];
  const ordenes = [["v2", "autorizada"], ["v1", "pendiente_pago"], ["v3", "captura_pendiente"]]
    .map(([sale_confirmation_id, estado]) => ({ sale_confirmation_id, estado }));
  const { html, pagosPedidos } = await abrir(ventas, {}, ordenes);
  assert.deepEqual(faltantes(html), [
    "Falta que tu comprador pague con tarjeta.",
    "El banco ya apartó el monto. Falta el código de tu comprador.",
    "Se paga con tarjeta: sigue el pago en el chat.",
    "Falta que confirme tu comprador.",
  ]);
  assert.equal(html.match(/>Pendiente</g)?.length, 4);
  assert.deepEqual(pagosPedidos, ["in.(v1,v2,v3)"]);

  const sinLeer = await abrir(ventas.slice(0, 1), { ordenes_pago: FALLO });
  assert.deepEqual(faltantes(sinLeer.html), ["Se paga con tarjeta: sigue el pago en el chat."]);
  assert.deepEqual((await abrir(ventas.slice(3))).pagosPedidos, [], "sin ninguna por pagar con tarjeta no se pregunta nada");
});

test("lo vendido conserva el nombre con que se vendió", async () => {
  assert.match(await misVentas([venta({ terms_snapshot: { title: "Pan de ayer" } })]), />Pan de ayer<\/span>/);
  assert.match(await misVentas([venta({ terms_snapshot: null })]), />Pan de prueba<\/span>/);
});

test("con más ventas de las que caben, lo dice", async () => {
  const muchas = (cuantas: number) => Array.from({ length: cuantas }, (_, i) => venta({ id: `v${i}` }));
  assert.match(await misVentas(muchas(60)), /Aquí están tus 50 ventas más recientes/);
  assert.doesNotMatch(await misVentas(muchas(3)), /más recientes/);
});
