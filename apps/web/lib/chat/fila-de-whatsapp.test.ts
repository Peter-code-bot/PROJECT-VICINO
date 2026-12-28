/**
 * La fila de una conversacion de WhatsApp en la lista de /chat: lo que arma
 * filaDeWhatsApp y lo que pinta ChatItemCard con ella, sola y en la bandeja
 * de varias cuentas.
 *
 * sin-server-only va antes que la tarjeta por lo mismo que en
 * fila-de-chat.test.ts: ChatItemCard importa sus acciones de servidor.
 */
import "../vidrio/pruebas/sin-server-only.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ChatItemCard } from "@/app/(marketplace)/chat/chat-item-card";
import type { WhatsAppChatItem } from "@/lib/chat-list-data";
import { filaDeWhatsApp } from "./fila-de-whatsapp";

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

const conversacion = (cambios: Partial<WhatsAppChatItem> = {}): WhatsAppChatItem => ({
  id: "w-1",
  wa_id: "5212220000001",
  nombre_perfil: "Juan Perez",
  usuario_perfil: null,
  ultimo_mensaje_texto: "¿Siguen abiertos?",
  // Sin fecha: la hora relativa no entra en la vista previa.
  ultimo_mensaje_at: null,
  no_leidos: 2,
  ...cambios,
});

function pintar(item: WhatsAppChatItem, cuenta?: { nombre: string; foto: string | null }): string {
  const tarjeta = createElement(ChatItemCard, { origen: "whatsapp", chat: filaDeWhatsApp(item), cuenta });
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: ROUTER }, tarjeta));
}

/** El texto de la vista previa, el unico <p> de la tarjeta. */
function vistaPrevia(html: string): string {
  const parrafos = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)];
  assert.equal(parrafos.length, 1, "la tarjeta tiene un solo <p>: la vista previa");
  return parrafos[0]![1]!.replace(/<[^>]+>/g, "");
}

test("la fila lleva el nombre del perfil, la fecha y los no leidos de la conversacion", () => {
  assert.deepEqual(filaDeWhatsApp(conversacion({ ultimo_mensaje_at: "2026-12-01T10:00:00Z" })), {
    id: "w-1",
    origen: "whatsapp",
    updated_at: "2026-12-01T10:00:00Z",
    otherUser: { id: "w-1", nombre: "Juan Perez", foto: null },
    unread: 2,
    productoTitulo: null,
    vistaPrevia: "¿Siguen abiertos?",
  });
});

test("sin nombre de perfil va el numero; un mensaje sin texto dice su tipo en espanol", () => {
  const fila = filaDeWhatsApp(conversacion({ nombre_perfil: null, ultimo_mensaje_texto: "[image]" }));
  assert.equal(fila.otherUser?.nombre, "+5212220000001");
  assert.equal(fila.vistaPrevia, "[Imagen]");
  assert.equal(filaDeWhatsApp(conversacion({ ultimo_mensaje_texto: null })).vistaPrevia, "Sin mensajes todavía");
});

test("sin numero va el nombre de usuario con arroba", () => {
  const sinNumero = { wa_id: null, nombre_perfil: null, usuario_perfil: "juan.mx" };
  assert.match(pintar(conversacion(sinNumero)), />\s*@juan\.mx\s*</);
  assert.equal(filaDeWhatsApp(conversacion({ ...sinNumero, nombre_perfil: "Juan Perez" })).otherUser?.nombre, "Juan Perez");
  assert.equal(filaDeWhatsApp(conversacion({ ...sinNumero, usuario_perfil: null })).otherUser?.nombre, "Cliente de WhatsApp");
});

test("en la lista de una cuenta: etiqueta WhatsApp, su propio hilo y sin menu de eliminar", () => {
  const html = pintar(conversacion());
  assert.equal(vistaPrevia(html), "¿Siguen abiertos?");
  assert.match(html, /href="\/chat\/whatsapp\/w-1"/);
  assert.match(html, />\s*WhatsApp\s*</);
  assert.doesNotMatch(html, /Opciones del chat/);
});

test("en la bandeja de varias cuentas dice para que cuenta es y conserva la etiqueta WhatsApp", () => {
  const html = pintar(conversacion(), CUENTA);
  assert.equal(vistaPrevia(html), "Para Tacos Lupe · ¿Siguen abiertos?");
  assert.match(html, /href="\/chat\/whatsapp\/w-1"/);
  assert.match(html, />\s*WhatsApp\s*</);
  assert.doesNotMatch(html, /Opciones del chat/);
  assert.match(html, /2 no leídos/);
});
