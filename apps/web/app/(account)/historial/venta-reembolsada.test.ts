/**
 * Una venta con tarjeta que se devolvió, en el historial de las dos personas: la base la sigue llamando «completed» y
 * aquí se leía «Completada». De la consulta a la pantalla, con los pagos encendidos.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { conFiltros } from "../../../lib/pruebas/con-filtros";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

const YO = "00000000-0000-4000-8000-0000000000a1";
const OTRA = "00000000-0000-4000-8000-0000000000b1";
const FALLO: RespuestaFalsa = {
  status: 500,
  body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null },
};

type Pestana = "ventas" | "compras";
/** Quién es quién: en «Mis ventas» vendo yo, en «Mis compras» compro. */
const partes = (tab: Pestana) => (tab === "ventas" ? { seller_id: YO, buyer_id: OTRA } : { seller_id: OTRA, buyer_id: YO });

const venta = (tab: Pestana, cambios: Fila = {}): Fila => ({
  id: `de-${tab}`, ...partes(tab), status: "completed", modo_cobro: "protegido", precio_acordado: 200, cantidad: 1, terms_snapshot: null,
  created_at: "2026-12-20T18:00:00Z", completed_at: "2026-12-20T19:00:00Z",
  products_services: { id: "p1", titulo: "Pan de hoy", imagen_principal: null }, buyer: null, seller: null, ...cambios,
});
const pago = (tab: Pestana, monto_reembolsado: number): Fila => ({
  sale_confirmation_id: `de-${tab}`, ...partes(tab), monto_capturado: 20_000, monto_reembolsado, cobrada_at: "2026-12-20T19:00:00Z",
});

async function abrir(tab: Pestana, ventas: Fila[], { pagos = [], encendidos = true, errores }: { pagos?: Fila[]; encendidos?: boolean; errores?: Record<string, RespuestaFalsa> } = {}) {
  process.env.NEXT_PUBLIC_PAGOS_HABILITADO = encendidos ? "true" : "";
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: YO },
    tablas: { sale_confirmations: conFiltros(ventas), ordenes_pago: conFiltros(pagos) },
    errores,
  });
  const { default: Pagina } = await cargarReal<{
    default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;
  }>("app/(account)/historial/page.tsx", {
    stubs: {
      "@sentry/nextjs": { ...sentryEspia(), getClient: () => ({}) },
      "next/navigation": { redirect: espia(), useRouter: () => ({ refresh: espia() }), useSearchParams: () => new URLSearchParams({ tab }) },
      "next/link": { default: ({ children }: { children?: unknown }) => children },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  const html = renderToStaticMarkup(await Pagina({ searchParams: Promise.resolve({ tab }) }));
  const texto = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  return {
    texto,
    completadas: /(\S+) COMPLETADAS/.exec(texto)?.[1],
    preguntas: peticiones.filter(({ recurso }) => recurso === "ordenes_pago").length,
  };
}

for (const tab of ["ventas", "compras"] as const) {
  test(`en «Mis ${tab}» una venta devuelta entera lo dice en lugar de «Completada»`, async () => {
    const { texto } = await abrir(tab, [venta(tab)], { pagos: [pago(tab, 20_000)] });
    assert.match(texto, /Pan de hoy Reembolsada/);
    assert.doesNotMatch(texto, /Completada|Se reembolsaron|No pudimos/);
    assert.match(texto, /\$200/);
    assert.match(texto, /Dejar reseña/, "la reseña no cambia");
  });

  test(`en «Mis ${tab}» de una venta devuelta en parte se dice cuánto`, async () => {
    const { texto } = await abrir(tab, [venta(tab)], { pagos: [pago(tab, 5_000)] });
    assert.match(texto, /Completada/);
    assert.match(texto, /Se reembolsaron \$50\./);
    assert.doesNotMatch((await abrir(tab, [venta(tab)], { pagos: [pago(tab, 0)] })).texto, /[Rr]eembols/);
  });

  test(`en «Mis ${tab}», si no se puede saber de una venta con tarjeta, lo dice y la lista sigue`, async () => {
    const { texto } = await abrir(tab, [venta(tab)], { errores: { ordenes_pago: FALLO } });
    assert.match(texto, /No pudimos comprobar si hubo reembolsos\. Reintentar/);
    assert.match(texto, /Pan de hoy/);
  });

  test(`en «Mis ${tab}», con los pagos apagados, dice lo de siempre y no pregunta por ningún pago`, async () => {
    const { texto, preguntas } = await abrir(tab, [venta(tab)], { pagos: [pago(tab, 20_000)], encendidos: false });
    assert.match(texto, /Pan de hoy Completada/);
    assert.equal(preguntas, 0);
  });
}

test("el contador de completadas no cuenta las ventas devueltas enteras; las compras no le restan", async () => {
  const ventas = [venta("ventas"), venta("ventas", { id: "otra" }), venta("compras")];
  assert.equal((await abrir("ventas", ventas, { pagos: [pago("ventas", 20_000), pago("compras", 20_000)] })).completadas, "1");
  assert.equal((await abrir("ventas", ventas, { pagos: [pago("ventas", 5_000)] })).completadas, "2");
});

test("sin saber cuántas se devolvieron, el contador no da un número, y una compra en efectivo no avisa de nada", async () => {
  const enEfectivo = { modo_cobro: "directo" };
  const errores = { ordenes_pago: FALLO };
  const { texto, completadas } = await abrir("ventas", [venta("ventas", enEfectivo)], { errores });
  assert.equal(completadas, "—");
  assert.match(texto, /No pudimos comprobar si hubo reembolsos/);
  assert.doesNotMatch((await abrir("compras", [venta("compras", enEfectivo)], { errores })).texto, /No pudimos/);
});
