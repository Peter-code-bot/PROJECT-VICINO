/**
 * El aviso de que se cayo una red, arriba de la lista de Mensajes. Que redes se cayeron lo
 * dice el servidor: lib/chat/redes-en-la-lista.test.ts y whatsapp-en-la-lista.test.ts. Que la
 * lista se lo pasa, app/(marketplace)/chat/chat-list.test.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { mensajeParaUsuarioDeRed } from "../../lib/redes/presentacion";
import { CODIGO_HAY_QUE_RECONECTAR, mensajeParaUsuario } from "../../lib/whatsapp/presentacion";

type Pantalla = { AvisoDeReconexion: (props: { caidas: string[] }) => ReturnType<typeof createElement> | null };

/** Sin la memoria de la sesion ni la direccion: si las leyera, aqui no se pintaria. */
async function pintar(...caidas: string[]) {
  const { AvisoDeReconexion } = await cargarReal<Pantalla>("components/chat/aviso-de-reconexion.tsx");
  return renderToStaticMarkup(createElement(AvisoDeReconexion, { caidas }));
}
const textoDe = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("dice que red dejo de funcionar y lleva a «Mis redes»", async () => {
  const html = await pintar("instagram");
  // Tambien lo lee quien ya no puede conectar: que hacer se lo dice «Mis redes».
  assert.equal(textoDe(html), "Tu Instagram dejó de funcionar en VICINO. Ir a «Mis redes»");
  assert.match(html, /^<div role="status"/);
  assert.match(html, /<a [^>]*class="[^"]*\bmin-h-11\b[^"]*"[^>]*href="\/vender\/redes"/);
});

test("quien contesta un chat de esa red lee lo mismo, y que hacer tambien se lo dice «Mis redes»", async () => {
  const alContestar = {
    instagram: mensajeParaUsuarioDeRed("instagram", CODIGO_HAY_QUE_RECONECTAR),
    messenger: mensajeParaUsuarioDeRed("messenger", CODIGO_HAY_QUE_RECONECTAR),
    whatsapp: mensajeParaUsuario(CODIGO_HAY_QUE_RECONECTAR),
  };
  for (const [red, lee] of Object.entries(alContestar)) {
    const aviso = textoDe(await pintar(red)).replace(" Ir a «Mis redes»", "");
    assert.equal(lee, `${aviso} En Mis redes te decimos qué hacer.`);
  }
});

test("si se cayeron varias, las dice todas en la misma linea", async () => {
  assert.match(textoDe(await pintar("instagram", "whatsapp")), /^Tu Instagram y tu WhatsApp dejaron de funcionar en VICINO\./);
  assert.match(textoDe(await pintar("instagram", "messenger", "whatsapp")), /^Tu Instagram, tu Messenger y tu WhatsApp dejaron de funcionar en VICINO\./);
});

test("si no se cayo ninguna, no dice nada", async () => {
  assert.equal(await pintar(), "");
});
