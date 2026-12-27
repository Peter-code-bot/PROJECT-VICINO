/**
 * Una venta con tarjeta que se devolvió, en Mi tienda y en «Mis ventas»: la venta sigue «completed» en la base, y las
 * dos pantallas la seguían contando como vendida. Se cargan las páginas reales con los pagos encendidos.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { conFiltros } from "../../lib/pruebas/con-filtros";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../lib/pruebas/supabase-falso";

const VENDEDORA = "00000000-0000-4000-8000-0000000000b1";
const PERFIL = { trust_level: "nuevo", trust_points: 0, average_rating: 0, reviews_count: 0, total_sales: 7, is_verified: false, is_hidden: false };
const FALLO: RespuestaFalsa = {
  status: 500,
  body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null },
};

const venta = (cambios: Fila = {}): Fila => ({
  id: "v1", product_id: "p1", seller_id: VENDEDORA, status: "completed", modo_cobro: "protegido", precio_acordado: 200, cantidad: 1,
  created_at: "2026-12-20T18:00:00Z", completed_at: "2026-12-20T19:00:00Z", products_services: { titulo: "Pan de prueba" }, buyer: null, ...cambios,
});
const EN_EFECTIVO = venta({ id: "v2", modo_cobro: "directo", precio_acordado: 300 });
const DE_OTRO_MES = venta({ completed_at: "2020-01-10T19:00:00Z" });

/** El pago de la venta v1: se cobraron $200 y se devolvió `monto_reembolsado`. */
const pago = (monto_reembolsado: number, cambios: Fila = {}): Fila => ({
  sale_confirmation_id: "v1", seller_id: VENDEDORA, buyer_id: "00000000-0000-4000-8000-0000000000a1",
  monto_capturado: 20_000, monto_reembolsado, cobrada_at: "2026-12-20T19:00:00Z", ...cambios,
});

interface Base { pagos?: Fila[]; encendidos?: boolean; errores?: Record<string, RespuestaFalsa> }

async function abrir(archivo: string, ventas: Fila[], { pagos = [], encendidos = true, errores }: Base = {}) {
  process.env.NEXT_PUBLIC_PAGOS_HABILITADO = encendidos ? "true" : "";
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: VENDEDORA },
    tablas: {
      profiles: [PERFIL],
      // «Mes Actual» pide desde cierta fecha: así la prueba no depende de qué día es hoy.
      sale_confirmations: (url) => conFiltros(url.searchParams.has("completed_at") ? ventas.filter((v) => v !== DE_OTRO_MES) : ventas)(url),
      ordenes_pago: conFiltros(pagos),
    },
    errores,
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>(archivo, {
    stubs: {
      "@sentry/nextjs": { ...sentryEspia(), getClient: () => ({}) },
      "next/navigation": { redirect: espia(), useRouter: () => ({}) },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  const html = renderToStaticMarkup(await Pagina());
  return {
    texto: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
    preguntas: peticiones.filter(({ recurso }) => recurso === "ordenes_pago").length,
  };
}

const miTienda = (ventas: Fila[], base?: Base) => abrir("app/seller/page.tsx", ventas, base);
const misVentas = (ventas: Fila[], base?: Base) => abrir("app/seller/ventas/page.tsx", ventas, base);
const vendido = ({ texto }: { texto: string }) => /Vendido y confirmado\s+(\$[\d,.]+)/.exec(texto)?.[1];
/** Lo que dice «Histórico», hasta donde empieza lo que sigue. */
const totales = ({ texto }: { texto: string }) => /Ventas totales (.+?) Nivel de Confianza/.exec(texto)?.[1];
const SIN_TOTAL = "No pudimos calcular tu total. Recarga la página en un momento. Actualizar";

test("Mes Actual: una venta devuelta entera no suma, y de una devuelta en parte suma lo que quedó", async () => {
  assert.equal(vendido(await miTienda([venta()], { pagos: [pago(0)] })), "$200");
  assert.equal(vendido(await miTienda([venta()], { pagos: [pago(20_000)] })), "$0");
  assert.equal(vendido(await miTienda([venta()], { pagos: [pago(5_050)] })), "$149.50");
});

test("Mes Actual: devolver una venta no toca las demás del mes", async () => {
  assert.equal(vendido(await miTienda([venta(), EN_EFECTIVO], { pagos: [pago(20_000)] })), "$300");
  assert.equal(vendido(await miTienda([venta(), EN_EFECTIVO], { pagos: [pago(20_000, { sale_confirmation_id: "del-mes-pasado" })] })), "$500");
});

test("Ventas totales: una venta devuelta entera no cuenta, sea del mes que sea; una devuelta en parte sí", async () => {
  assert.equal(totales(await miTienda([venta()], { pagos: [pago(0)] })), "7");
  assert.equal(totales(await miTienda([venta()], { pagos: [pago(20_000)] })), "6");
  assert.equal(totales(await miTienda([DE_OTRO_MES], { pagos: [pago(20_000)] })), "6");
  assert.equal(totales(await miTienda([venta()], { pagos: [pago(5_050)] })), "7");
});

test("si no se puede saber qué se devolvió, el panel sigue en pie y no dice un total", async () => {
  const errores = { ordenes_pago: FALLO };
  const tienda = await miTienda([venta(), EN_EFECTIVO], { errores });
  assert.ok(tienda.texto.includes(`Vendido y confirmado ${SIN_TOTAL} Inventario`), tienda.texto);
  assert.equal(totales(tienda), SIN_TOTAL);
  const delMesNo = await miTienda([DE_OTRO_MES, EN_EFECTIVO], { errores });
  assert.deepEqual([vendido(delMesNo), totales(delMesNo)], ["$300", SIN_TOTAL], "cada total depende de sus ventas");
  const sinTarjeta = await miTienda([EN_EFECTIVO], { errores });
  assert.deepEqual([vendido(sinTarjeta), totales(sinTarjeta)], ["$300", "7"], "sin ventas con tarjeta, los totales no dependen de eso");
});

test("Mis ventas: una venta devuelta entera lo dice en lugar de «Completada»", async () => {
  const { texto } = await misVentas([venta()], { pagos: [pago(20_000)] });
  assert.match(texto, /Reembolsada \$200/);
  assert.doesNotMatch(texto, /Completada|Se reembolsaron|No pudimos/);
  assert.match(texto, /Evaluar/, "la reseña no cambia");
});

test("Mis ventas: de una venta devuelta en parte se dice cuánto", async () => {
  assert.match((await misVentas([venta()], { pagos: [pago(5_000)] })).texto, /Se reembolsaron \$50\. Completada \$200/);
  assert.doesNotMatch((await misVentas([venta()], { pagos: [pago(0)] })).texto, /[Rr]eembols/);
});

test("Mis ventas: si no se puede saber de una venta con tarjeta, lo dice y la lista sigue", async () => {
  const errores = { ordenes_pago: FALLO };
  const { texto } = await misVentas([venta()], { errores });
  assert.match(texto, /No pudimos comprobar si hubo reembolsos\. Recarga la página en un momento\. Actualizar/);
  assert.match(texto, /Pan de prueba/);
  const sinDudas = [EN_EFECTIVO, venta({ id: "v3", status: "pending_confirmation", completed_at: null })];
  assert.doesNotMatch((await misVentas(sinDudas, { errores })).texto, /No pudimos/, "ninguna de estas pudo devolverse");
});

test("con los pagos apagados las dos dicen lo de siempre y no preguntan por ningún pago", async () => {
  const apagado = { pagos: [pago(20_000)], encendidos: false, errores: { ordenes_pago: FALLO } };
  const tienda = await miTienda([venta()], apagado);
  assert.deepEqual([vendido(tienda), totales(tienda), tienda.preguntas], ["$200", "7", 0]);
  const lista = await misVentas([venta()], apagado);
  assert.match(lista.texto, /Completada \$200/);
  assert.equal(lista.preguntas, 0);
});
