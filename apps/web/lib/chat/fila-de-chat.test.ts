/**
 * La fila de un chat en la lista de /chat: lo que arma filaDeChat con la fila
 * de PostgREST y lo que pinta ChatItemCard con ella.
 *
 * Un titulo de producto vacio cuenta como sin titulo: la vista previa dice
 * «Chat general», con cuenta («Para <cuenta> · Chat general») y sin ella. Con
 * `??`, la fila con cuenta pintaba «Para <cuenta> · » sin nada despues.
 *
 * ChatItemCard importa sus acciones de servidor, que cargan "server-only", y
 * ese paquete fuera de Next no existe: sin-server-only lo resuelve a un modulo
 * vacio, como en components/vidrio/vidrio.test.tsx. Va antes que la tarjeta.
 */
import "../vidrio/pruebas/sin-server-only.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ChatItemCard } from "@/app/(marketplace)/chat/chat-item-card";
import { filaDeChat } from "./fila-de-chat";
import type { ChatDeLista } from "./lista-core";

const LUPE = "bbbbbbbb-0000-4000-8000-000000000002";
const JUAN = "dddddddd-0000-4000-8000-000000000004";
const CUENTA = { nombre: "Tacos Lupe", foto: null };

/** useRouter pide el router de la app montado; la tarjeta solo lo usa al ocultar. */
const ROUTER: AppRouterInstance = {
  back() {},
  forward() {},
  refresh() {},
  push() {},
  replace() {},
  prefetch() {},
  bfcacheId: "prueba",
};

const perfil = (id: string, nombre: string) => ({
  id,
  nombre,
  foto: null,
  es_vendedor: false,
  seller_type: null,
  nombre_negocio: null,
});

/** Un chat de Juan (comprador) con Lupe (vendedora), como lo devuelve PostgREST. */
function chatCon(ultimo_producto: { titulo: string } | null, ultimo_mensaje: string | null = null): ChatDeLista {
  return {
    id: "c-1",
    // Sin fecha: la hora relativa no entra en la vista previa.
    updated_at: null,
    no_leidos_comprador: 0,
    no_leidos_vendedor: 1,
    oculto_para_comprador: false,
    oculto_para_vendedor: false,
    comprador: perfil(JUAN, "Juan Perez"),
    vendedor: perfil(LUPE, "Tacos Lupe"),
    ultimo_producto,
    ultimo_mensaje,
  } as unknown as ChatDeLista;
}

type Cuenta = { nombre: string; foto: string | null };

/** La fila vista por Lupe. */
function pintar(chat: ChatDeLista, cuenta?: Cuenta): string {
  const tarjeta = createElement(ChatItemCard, { chat: filaDeChat(chat, LUPE), cuenta });
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: ROUTER }, tarjeta));
}

const parrafosDe = (html: string) => [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)];

/** El texto de la vista previa, el unico <p> de la tarjeta sin mensajes. */
function vistaPrevia(producto: { titulo: string } | null, cuenta?: Cuenta): string {
  const parrafos = parrafosDe(pintar(chatCon(producto), cuenta));
  assert.equal(parrafos.length, 1, "la tarjeta tiene un solo <p>: la vista previa");
  return parrafos[0]![1]!.replace(/<[^>]+>/g, "");
}

test("con cuenta, un titulo vacio dice «Chat general» y no deja «Para <cuenta> · » solo", () => {
  assert.equal(vistaPrevia({ titulo: "" }, CUENTA), "Para Tacos Lupe · Chat general");
});

test("con cuenta, sin producto dice «Chat general»; con titulo, el titulo", () => {
  assert.equal(vistaPrevia(null, CUENTA), "Para Tacos Lupe · Chat general");
  assert.equal(vistaPrevia({ titulo: "Orden de tacos al pastor" }, CUENTA), "Para Tacos Lupe · Orden de tacos al pastor");
});

test("sin cuenta rige la misma regla: titulo vacio o sin producto es «Chat general»", () => {
  assert.equal(vistaPrevia({ titulo: "" }), "Chat general");
  assert.equal(vistaPrevia(null), "Chat general");
  assert.equal(vistaPrevia({ titulo: "Orden de tacos al pastor" }), "Orden de tacos al pastor");
});

test("el ultimo mensaje va en su propio renglon, recortado, debajo de la publicacion", () => {
  for (const cuenta of [undefined, CUENTA]) {
    const html = pintar(chatCon({ titulo: "Orden de tacos" }, "¿Siguen abiertos?"), cuenta);
    const parrafos = parrafosDe(html);
    assert.deepEqual(
      parrafos.map(([, dentro]) => dentro!.replace(/<[^>]+>/g, "")),
      [cuenta ? "Para Tacos Lupe · Orden de tacos" : "Orden de tacos", "Último mensaje: ¿Siguen abiertos?"],
    );
    assert.match(parrafos[1]![0], /class="truncate /);
    assert.match(parrafos[1]![0], /<span class="sr-only">Último mensaje: <\/span>/);
  }
});

test("las etiquetas del cliente salen en la fila, con cuenta y sin ella, y nunca en un atributo", () => {
  const conEtiquetas = { ...chatCon({ titulo: "Orden de tacos" }), etiquetas: ["Mayoreo", "Vecina", "Apartado"] };
  for (const cuenta of [undefined, CUENTA]) {
    const html = pintar(conEtiquetas, cuenta);
    assert.match(html, /Etiquetas: Mayoreo, Vecina, Apartado<\/span>/);
    assert.match(html, /\+1<\/span>/);
    assert.doesNotMatch(html, /<[^>]*Mayoreo[^>]*>/);
  }
});

test("el mensaje sale una sola vez y nunca en un atributo, que si llega a los registros de clics", () => {
  const html = pintar(chatCon({ titulo: "Orden de tacos" }, "¿Siguen abiertos?"));
  assert.equal(html.split("¿Siguen abiertos?").length, 2);
  assert.doesNotMatch(html, /<[^>]*Siguen abiertos[^>]*>/);
});
