/**
 * El selector de entrega al editar una publicación con una opción anterior a
 * 20260411000003.
 *
 * «pickup», «envio» y «ambos» ya no están entre las opciones, pero quedan
 * guardadas. El navegador dejaba elegida la primera y cambiar solo el precio
 * guardaba «Punto de encuentro seguro» sin que nadie lo hubiera elegido.
 *
 * Aquí se pinta el formulario real. La acción no toca la columna cuando el
 * valor llega vacío: eso lo prueba scripts/test-product-optional-actions.cjs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import type { ProductInitialValues } from "./product-form";

const formulario = cargarReal<{ ProductForm: ComponentType<Record<string, unknown>> }>("app/(marketplace)/vender/product-form.tsx", {
  stubs: { "next/dynamic": { default: () => () => null } },
  aislarEntrada: {
    reales: ["./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "react", "@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
  },
});

interface Opcion { valor: string; texto: string; marcada: boolean }

/** Las opciones del selector y la que el navegador deja elegida: la marcada o, si no hay, la primera. */
async function alAbrir(guardada: Pick<ProductInitialValues, "tipo" | "tipo_entrega">): Promise<{ opciones: Opcion[]; elegida: Opcion | undefined }> {
  const { ProductForm } = await formulario;
  const html = renderToStaticMarkup(createElement(ProductForm, {
    userId: "v1", mode: "edit", decimalesAproximada: 2,
    initialValues: { id: "p1", titulo: "Pan de prueba", descripcion: "", precio: 25, categories: [], ubicacion: null, galeria_imagenes: [], ...guardada },
  }));
  const selector = /<select name="tipo_entrega"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1];
  assert.ok(selector, "el formulario trae el selector de entrega");
  const opciones = [...selector.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map(([, atributos = "", texto = ""]) => ({
    valor: /value="([^"]*)"/.exec(atributos)?.[1] ?? texto, texto, marcada: atributos.includes("selected"),
  }));
  return { opciones, elegida: opciones.find((opcion) => opcion.marcada) ?? opciones[0] };
}

for (const [tipo, tipo_entrega, texto] of [
  ["producto", "ambos", "Recoger en punto local o envío"],
  ["producto", "envio", "Envío disponible"],
  ["servicio", "pickup", "Recoger en punto local"],
] as const) {
  test(`«${tipo_entrega}» se ve con su nombre y, si nadie elige otra, no se cambia`, async () => {
    assert.deepEqual((await alAbrir({ tipo, tipo_entrega })).elegida, { valor: "", texto, marcada: true });
  });
}

test("una entrega que se sigue ofreciendo abre elegida, sin una opción de más", async () => {
  const { opciones, elegida } = await alAbrir({ tipo: "servicio", tipo_entrega: "acordar_chat" });
  assert.deepEqual(elegida, { valor: "acordar_chat", texto: "Acordar por chat", marcada: true });
  assert.ok(opciones.every((opcion) => opcion.valor !== ""));
});
