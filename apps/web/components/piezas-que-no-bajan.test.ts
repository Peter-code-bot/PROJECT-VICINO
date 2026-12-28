/**
 * Las piezas que se bajan aparte: si el archivo no llega, en su lugar queda un aviso con «Reintentar» y lo demás de
 * la página sigue ahí. React guarda el primer fallo de una pieza diferida y, sin esto, la página entera cambia por la
 * de error, con lo que la persona llevaba escrito.
 *
 * Desde apps/web:
 *   node --import tsx --test components/piezas-que-no-bajan.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../lib/pruebas/cargar-real";

type Bajar = () => Promise<ComponentType | { default: ComponentType }>;

const PESTANA = "@/components/home/pestana-diferida";
const MAPA = "No pudimos cargar el mapa. Revisa tu conexión e intenta de nuevo";

const truena = (): never => { throw new Error("ChunkLoadError"); };
/** Un módulo cuyo archivo no baja: truena al leerle la pieza, se llame como se llame. */
const noBaja = () => ({
  get default() { return truena(); },
  get ProductMediaCropper() { return truena(); },
  get AnalyticsCharts() { return truena(); },
});

for (const [archivo, piezas, reales = []] of [
  ["app/(marketplace)/vender/product-form.tsx", {
    "@/components/map/delivery-map": `${MAPA}.`,
    "@/components/product/product-media-cropper": "No pudimos cargar el editor de fotos. Revisa tu conexión e intenta de nuevo.",
  }, ["@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/media/product-media-policy"]],
  ["components/solicitudes/create-request-drawer.tsx", { "@/components/map/delivery-map": `${MAPA}.` }, ["@vicino/shared"]],
  ["components/map/location-picker.tsx", { "./apple-map-container": `${MAPA}, o busca tu dirección arriba.` }],
  ["components/comunidades/admin/centro-map.tsx", { "@/components/map/apple-map-container": `${MAPA}, o usa tu ubicación actual.` }],
  ["components/comunidades/admin/mover-centro-sheet.tsx", { "./centro-map": `${MAPA}, o usa tu ubicación actual.` }],
  ["app/seller/analytics/graficas-diferidas.tsx", { "./analytics-charts": "No pudimos cargar tus gráficas. Revisa tu conexión e intenta de nuevo." }],
] as [string, Record<string, string>, string[]?][]) {
  test(`${archivo}: lo que no baja deja un aviso con «Reintentar» en su lugar`, async () => {
    const pedidas: Bajar[] = [];
    const reportes: unknown[] = [];
    await cargarReal(archivo, {
      stubs: {
        "next/dynamic": { default: (bajar: Bajar) => { pedidas.push(bajar); return () => null; } },
        "@/lib/observability/reportar": { reportarError: (...reporte: unknown[]) => { reportes.push(reporte); } },
        ...Object.fromEntries(Object.keys(piezas).map((pieza) => [pieza, noBaja()])),
      },
      aislarEntrada: { reales: ["react", PESTANA, ...reales] },
    });
    const avisos = await Promise.all(pedidas.map(async (bajar) => {
      const pieza = await bajar();
      return renderToStaticMarkup(createElement("default" in pieza ? pieza.default : pieza));
    }));
    assert.equal(avisos.length, Object.keys(piezas).length);
    for (const [i, dice] of Object.values(piezas).entries()) {
      assert.ok(avisos[i]!.startsWith('<div role="alert"'), avisos[i]);
      assert.ok(avisos[i]!.includes(`<p>${dice}</p>`), avisos[i]);
      assert.match(avisos[i]!, /<button[^>]*>Reintentar<\/button>/);
    }
    assert.equal(reportes.length, avisos.length, "y se reporta");
  });
}
