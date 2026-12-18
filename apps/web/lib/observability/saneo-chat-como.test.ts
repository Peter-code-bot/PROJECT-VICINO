/**
 * Un error de POST /api/chat/como no puede llevarse a Sentry el token de la
 * cuenta dormida (Authorization), la cookie de la cuenta activa ni el texto del
 * mensaje (el cuerpo). Fija lo que sanearEvento ya hace hoy con cualquier
 * peticion: sin cabeceras con credenciales, sin cookies y sin cuerpo.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sanearEvento, type EventoSaneable } from "./saneo-ubicacion";

const CHAT = "10000000-0000-4000-8000-000000000001";
/** Tres partes base64url, con la forma de un JWT. Sinteticos. */
const TOKEN = "cabecera-sintetica.carga-de-b.firma-de-b";
const VALOR_COOKIE = "base64-cookie-sintetica-de-a";
const COOKIE = `sb-sintetico-auth-token=${VALOR_COOKIE}`;
const TEXTO = "Te veo en la esquina de 5 de Mayo a las siete";

function eventoDeLaRuta(data: unknown): EventoSaneable {
  return {
    request: {
      url: "https://vicinomarket.com/api/chat/como",
      method: "POST",
      headers: {
        host: "vicinomarket.com",
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
        cookie: COOKIE,
      },
      cookies: { "sb-sintetico-auth-token": VALOR_COOKIE },
      data,
    },
  };
}

test("un evento de /api/chat/como sale sin token, sin cookie y sin el texto", () => {
  const cuerpo = { accion: "enviar", chatId: CHAT, texto: TEXTO };
  for (const data of [JSON.stringify(cuerpo), cuerpo]) {
    const saneado = JSON.stringify(sanearEvento(eventoDeLaRuta(data)));
    for (const huella of [TOKEN, "firma-de-b", "Bearer", COOKIE, VALOR_COOKIE, TEXTO, "5 de Mayo"]) {
      assert.ok(!saneado.includes(huella), `quedo ${huella} en ${saneado}`);
    }
    // Lo que sirve para diagnosticar se queda.
    assert.ok(saneado.includes("/api/chat/como"));
    assert.ok(saneado.includes("POST"));
  }
});
