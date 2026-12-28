/**
 * /eliminar-cuenta es la direccion que se le da a Meta como instrucciones para borrar datos: dice
 * tambien como se borra lo de Instagram, Messenger y WhatsApp, en los dos idiomas de la pagina.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";

type Idioma = "es" | "en";
type Seccion = { MensajesDeOtrasRedes: (props: { idioma: Idioma }) => ReactElement | null };
type Pagina = { default: (props: { searchParams: Promise<object> }) => Promise<ReactElement> };

const BANDERAS = ["NEXT_PUBLIC_VICINO_CONECTAR_REDES", "NEXT_PUBLIC_VICINO_BANDEJA_META", "NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP"];
const prender = (cuales: readonly string[]) => { for (const bandera of BANDERAS) process.env[bandera] = cuales.includes(bandera) ? "1" : "0"; };

async function leer(idioma: Idioma, cuales = BANDERAS) {
  prender(cuales);
  const { MensajesDeOtrasRedes } = await cargarReal<Seccion>("app/(marketplace)/eliminar-cuenta/mensajes-de-otras-redes.tsx");
  const html = renderToStaticMarkup(createElement(MensajesDeOtrasRedes, { idioma }));
  const texto = html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
  return { html, texto };
}

test("dice que pasa con lo de una tienda y que hace quien solo le escribio, sin prometer un plazo", async () => {
  const DICE: Record<Idioma, RegExp[]> = {
    es: [
      /^Mensajes de Instagram, Messenger y WhatsApp /,
      /al eliminar tu cuenta de VICINO se borran también esas conversaciones\. Para borrar una sola, ábrela en Mensajes, toca los tres puntos y elige «Borrar conversación»\./,
      /Para borrar todas las de una red, entra a Configuración, luego a Mis redes, y toca «Quitar y borrar»: con «Desconectar» se quedan un tiempo\. Si no te sale ese botón, escríbenos a admin@vicinomarket\.com\./,
      /aunque no tengas cuenta en VICINO: pídele que borre tu conversación de VICINO, o escríbenos a admin@vicinomarket\.com y dinos a qué tienda, por cuál red y con qué usuario o número\./,
      /Quizá te pidamos confirmar que esa cuenta es tuya\. Después la borra nuestro equipo\./,
      /Lo que está en Instagram, Messenger o WhatsApp sigue ahí/,
    ],
    en: [
      /^Instagram, Messenger and WhatsApp messages /,
      /deleting your VICINO account also deletes those conversations\. To delete just one, open it in Mensajes \(Messages\), tap the three dots and choose "Borrar conversación" \(Delete conversation\)\./,
      /To delete all the conversations from one network, go to Configuración \(Settings\), then to Mis redes \(My networks\), and tap "Quitar y borrar" \(Remove and delete\): with "Desconectar" \(Disconnect\) they stay for a while\./,
      /If you don't see that button, email us at admin@vicinomarket\.com\./,
      /even without a VICINO account: ask it to delete your conversation from VICINO, or email us at admin@vicinomarket\.com and tell us which store, on which network, and your username or phone number\./,
      /We may ask you to confirm that the account is yours\. Then our team will delete it\./,
      /What is in Instagram, Messenger or WhatsApp stays there/,
    ],
  };
  for (const idioma of ["es", "en"] as const) {
    const { html, texto } = await leer(idioma);
    for (const dice of DICE[idioma]) assert.match(texto, dice, idioma);
    assert.doesNotMatch(texto, /\d|plazo|automátic|de inmediato|automatic|immediately|\bdays?\b|\bdías?\b/i, idioma);
    const correos = html.match(/<a href="mailto:admin@vicinomarket\.com\?subject=[^"]+"[^>]*>/g) ?? [];
    assert.equal(correos.length, 2, idioma);
    for (const correo of correos) assert.match(correo, /after:-inset-y-3\.5/, "el dedo le atina");
  }
});

test("sale con cualquiera de las tres prendida; con todo apagado la pagina se queda como estaba", async () => {
  for (const bandera of BANDERAS) assert.notEqual((await leer("es", [bandera])).html, "", bandera);
  for (const idioma of ["es", "en"] as const) assert.equal((await leer(idioma, [])).html, "", idioma);
});

test("la pagina la lleva en los dos idiomas, cada una en el suyo", async () => {
  prender(BANDERAS);
  const MensajesDeOtrasRedes = () => null;
  const pagina = await cargarReal<Pagina>("app/(marketplace)/eliminar-cuenta/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }) },
      "./mensajes-de-otras-redes": { MensajesDeOtrasRedes },
      "../configuracion/delete-account-section": { DeleteAccountSection: () => null },
      "../configuracion/logout-section": { LogoutSection: () => null },
    },
  });
  const arbol = await pagina.default({ searchParams: Promise.resolve({}) });
  const enTarjeta = (id: string) =>
    buscarElementos(arbol, "section").filter(({ props }) => props?.["aria-labelledby"] === id).flatMap((tarjeta) => buscarElementos(tarjeta, MensajesDeOtrasRedes).map(({ props }) => props?.idioma));
  assert.deepEqual([enTarjeta("es-heading"), enTarjeta("en-heading")], [["es"], ["en"]]);
});
