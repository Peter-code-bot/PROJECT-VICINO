/**
 * La fila de una conversacion de Instagram o Messenger en la lista de /chat, sola
 * y en la bandeja de varias cuentas. La de WhatsApp: fila-de-whatsapp.test.ts, que
 * explica por que sin-server-only va antes que la tarjeta.
 */
import "../vidrio/pruebas/sin-server-only.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ChatItemCard } from "@/app/(marketplace)/chat/chat-item-card";
import type { RedChatItem } from "@/lib/chat-list-data";
import { filaDeRed } from "./fila-externa";

const conversacion = (cambios: Partial<RedChatItem> = {}): RedChatItem => ({
  id: "r-1",
  plataforma: "instagram",
  nombre_perfil: "Ana López",
  usuario_perfil: "ana.lopez",
  perfil_consultado_at: null,
  ultimo_mensaje_texto: "¿Hacen envíos?",
  ultimo_mensaje_at: null,
  no_leidos: 2,
  ...cambios,
});

function pintar(item: RedChatItem, cuenta?: { nombre: string; foto: string | null }): string {
  const fila = filaDeRed(item);
  const tarjeta = createElement(ChatItemCard, { origen: fila.origen, chat: fila, cuenta });
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as AppRouterInstance }, tarjeta));
}

test("la fila lleva quien escribe, de que red, cuando y cuantos faltan por leer", () => {
  assert.deepEqual(filaDeRed(conversacion({ ultimo_mensaje_at: "2026-12-22T10:00:00Z" })), {
    id: "r-1",
    origen: "instagram",
    updated_at: "2026-12-22T10:00:00Z",
    otherUser: { id: "r-1", nombre: "Ana López", foto: null },
    unread: 2,
    productoTitulo: null,
    vistaPrevia: "¿Hacen envíos?",
  });
});

test("sin nombre todavia se dice de que red es; un mensaje sin texto dice que es", () => {
  const fila = filaDeRed(conversacion({ plataforma: "messenger", nombre_perfil: null, usuario_perfil: null, ultimo_mensaje_texto: "[image]" }));
  assert.deepEqual([fila.origen, fila.otherUser?.nombre, fila.vistaPrevia], ["messenger", "Cliente de Messenger", "[Imagen]"]);
});

test("cada red con su etiqueta, su propio hilo y sin menu de eliminar", () => {
  for (const [plataforma, nombre] of [["instagram", "Instagram"], ["messenger", "Messenger"]] as const) {
    const html = pintar(conversacion({ plataforma }));
    assert.match(html, /href="\/chat\/redes\/r-1"/);
    assert.match(html, new RegExp(`>\\s*${nombre}\\s*<`));
    assert.match(html, /¿Hacen envíos\?/);
    assert.doesNotMatch(html, /Opciones del chat|WhatsApp/);
  }
});

test("la etiqueta va con el mensaje: junto al nombre, en un telefono no se leia quien escribe", () => {
  const renglones = pintar(conversacion({ ultimo_mensaje_at: "2026-12-22T10:00:00Z" })).split(/<div class="flex items-center gap-2">/);
  assert.equal(renglones.length, 2);
  assert.match(renglones[0]!, /Ana López/);
  assert.doesNotMatch(renglones[0]!, /Instagram/);
  assert.match(renglones[1]!, /Instagram.*¿Hacen envíos\?/);
});

test("en la bandeja de varias cuentas dice para que cuenta es", () => {
  const html = pintar(conversacion(), { nombre: "Tacos Lupe", foto: null });
  assert.match(html.replace(/<[^>]+>/g, ""), /Para Tacos Lupe · ¿Hacen envíos\?/);
  assert.match(html, /2 no leídos/);
});
