/**
 * La página de una solicitud de borrado que llegó de Meta: se abre sin sesión y dice cómo va, sin
 * decir de quién es. No está junto a su página porque node toma los corchetes de esa carpeta como
 * un patrón, y al correrla a mano no la encontraría.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Metadata } from "next";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createClient } from "@supabase/supabase-js";
import { requiereSesion } from "../../lib/auth/acceso-invitado";
import { exentaDeConfirmacionLegal } from "../../lib/auth/confirmacion-legal";
import { seccionDeInteraccion } from "../../lib/metricas/interacciones-controles";
import { cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { correElProxy } from "../../lib/pruebas/matcher-de-proxy";
import { fetchConLimite } from "../../lib/supabase/fetch-con-limite";

interface Pagina {
  default(props: { params: Promise<{ codigo: string }> }): Promise<ReactNode>;
  metadata: Metadata;
  dynamic: string;
}

const CODIGO = "0a".repeat(16);
const RUTA = `/borrado-de-datos/${CODIGO}`;
// Ya es 25 en Londres y todavía 24 en Puebla.
const RECIBIDA = "2026-12-25T03:30:00.123456+00:00";

const Enlace = ({ href, className, children }: { href: string; className?: string; children?: ReactNode }) => createElement("a", { href, className }, children);
const textoDe = (html: string): string => html.replace(/<[^>]+>/g, " ").replaceAll("&quot;", '"').replace(/\s+/g, " ").trim();

async function abrir(base: () => Promise<{ data: unknown; error: { code: string; message: string } | null }>, codigo = CODIGO) {
  const llamadas: unknown[][] = [];
  const sentry = sentryEspia();
  const pagina = await cargarReal<Pagina>("app/borrado-de-datos/[codigo]/page.tsx", {
    stubs: {
      "next/link": { default: Enlace },
      "@/lib/supabase/admin": {
        createAdminClient: () => ({
          rpc: async (...llamada: unknown[]) => {
            llamadas.push(llamada);
            return base();
          },
        }),
      },
      "@sentry/nextjs": sentry,
    },
  });
  const html = renderToStaticMarkup(await pagina.default({ params: Promise.resolve({ codigo }) }));
  return { pagina, html, texto: textoDe(html), llamadas, sentry };
}

const conLaSolicitud = (terminada: boolean, ademas: object = {}) => async () => ({
  data: { recibida_at: RECIBIDA, encontrada: true, terminada, ...ademas }, error: null,
});
/** De alguien de quien aquí no había ninguna llave. */
const sinNadaSuyo = (terminada: boolean) => conLaSolicitud(terminada, { encontrada: false });
const nadieLaTiene = async () => ({ data: null, error: null });

test("en proceso: dice cuándo llegó, qué ya se hizo y qué falta", async () => {
  const { html, texto, llamadas, sentry } = await abrir(conLaSolicitud(false));
  assert.deepEqual(llamadas, [["ver_solicitud_de_borrado", { p_codigo: CODIGO }]]);
  assert.match(html, /<h1[^>]*>Recibimos tu solicitud<\/h1>/);
  assert.ok(texto.includes("Llegó el 24 de diciembre de 2026, desde Facebook o Instagram."), texto);
  assert.ok(texto.includes("Ya está hecho Quitamos el acceso que le diste a VICINO, desconectamos las cuentas que tenías conectadas y dejamos de guardar sus mensajes."), texto);
  assert.ok(texto.includes("Falta Borrar lo que VICINO guardó de esas cuentas: sus conversaciones y sus nombres. Cuando terminemos, lo verás en esta página."), texto);
  // Los plazos de /eliminar-cuenta y del Aviso de Privacidad son de otras solicitudes: aquí no se promete ninguno.
  assert.doesNotMatch(texto, /terminada|\bdías?\b|plazo/i);
  assert.deepEqual([...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas], []);
});

test("terminada: dice que ya se borró y que no falta nada", async () => {
  const { html, texto } = await abrir(conLaSolicitud(true));
  assert.match(html, /<h1[^>]*>Tu solicitud está terminada<\/h1>/);
  assert.ok(texto.includes("Borramos lo que VICINO guardó de las cuentas que tenías conectadas: sus conversaciones y sus nombres."), texto);
  assert.doesNotMatch(texto, /Falta/);
});

test("si no queda nada suyo lo dice, en proceso o terminada, y no asegura que nunca hubo: pudo haberlo quitado antes", async () => {
  for (const terminada of [false, true]) {
    const { html, texto } = await abrir(sinNadaSuyo(terminada));
    assert.ok(html.includes(terminada ? "Tu solicitud está terminada</h1>" : "Recibimos tu solicitud</h1>"), html);
    assert.ok(texto.includes("No encontramos ninguna cuenta tuya conectada a VICINO. Si antes quitaste alguna, lo que guardamos de ella ya se borró."), texto);
    assert.doesNotMatch(texto, /Ya está hecho|Quitamos|desconectamos|Borramos|Falta|que hayas conectado/);
  }
});

test("en todas dice que la cuenta de VICINO es aparte, y da el código y a dónde escribir si algo sigue conectado", async () => {
  for (const base of [conLaSolicitud(false), conLaSolicitud(true), sinNadaSuyo(false), sinNadaSuyo(true)]) {
    const { html, texto } = await abrir(base);
    assert.match(html, /<a href="\/eliminar-cuenta"[^>]*>Eliminar tu cuenta<\/a>/);
    assert.ok(texto.includes(`Escríbenos, también si en VICINO sigue conectada alguna de tus cuentas de Instagram, Messenger o WhatsApp. Danos este código: ${CODIGO}`), texto);
    assert.ok(html.includes(`href="mailto:admin@vicinomarket.com?subject=Solicitud%20de%20borrado%20${CODIGO}"`), html);
  }
});

test("quien solo le escribió a una tienda sabe que esto no borra lo suyo, y qué mandar para que se borre", async () => {
  for (const base of [conLaSolicitud(false), conLaSolicitud(true), sinNadaSuyo(false), nadieLaTiene, () => Promise.reject(new TypeError("x"))]) {
    const { texto } = await abrir(base);
    assert.ok(texto.includes("¿Solo le escribiste a una tienda? Lo que le mandaste por Instagram, Messenger o WhatsApp no se borra con esta solicitud. " +
      "Pídele que borre tu conversación de VICINO, o escríbenos y dinos a qué tienda, por cuál red y con qué usuario o número. " +
      "Quizá te pidamos confirmar que esa cuenta es tuya. Después la borra nuestro equipo."), texto);
  }
});

test("también en inglés, corta: lo mismo que arriba, y desde el principio se puede bajar a ella", async () => {
  const casos: Array<[Parameters<typeof abrir>[0], RegExp, RegExp?]> = [
    [conLaSolicitud(false), /We received your request\. We removed the access.*We still have to delete what VICINO saved from them\./, /complete/],
    [conLaSolicitud(true), /Your request is complete\. We deleted what VICINO had saved/, /still have to/],
    [sinNadaSuyo(false), /We received your request\. We found no account of yours.*already deleted\./, /We (?:removed|deleted|still)|complete/],
    [sinNadaSuyo(true), /Your request is complete\. We found no account of yours.*already deleted\./, /We (?:removed|deleted|still)/],
    [nadieLaTiene, /We couldn(?:'|&#x27;)t find this request\./, /We (?:received|removed|deleted)|request is complete/],
    [() => Promise.reject(new TypeError("x")), /We couldn(?:'|&#x27;)t look up your request\./, /We (?:received|removed|deleted|found)|request is complete/],
  ];
  for (const [base, dice, noDice] of casos) {
    const { html } = await abrir(base);
    assert.match(html, /<a href="#english"/);
    const [, seccion = ""] = /<section id="english" lang="en"[^>]*>([\s\S]*)<\/section>/.exec(html) ?? [];
    const texto = textoDe(seccion);
    assert.match(texto, dice);
    if (noDice) assert.doesNotMatch(texto, noDice);
    assert.match(texto, /If you only messaged a store on Instagram, Messenger or WhatsApp, ask it to delete your conversation from VICINO, or ask us at admin@vicinomarket\.com/);
    assert.match(texto, /Tell us which store, which network, and your username or phone number\. We may ask you to confirm that the account is yours\. Then our team will delete it\./);
    // Como en español: con una solicitud, tambien que hacer si algo suyo sigue conectado, y el correo ya lleva su codigo.
    const conCodigo = html.includes(CODIGO);
    assert.equal(texto.includes("If one of your accounts is still connected to VICINO, email us and include your request code."), conCodigo);
    assert.equal(seccion.includes(`?subject=Solicitud%20de%20borrado%20${CODIGO}"`), conCodigo);
    assert.match(seccion, /<a href="\/eliminar-cuenta"/);
    assert.doesNotMatch(texto, /\bdays?\b|deadline/i);
    assert.ok(texto.length < 750, `corta: ${texto.length} letras`);
  }
});

test("el dedo le atina a cada enlace, también a los que van dentro de una frase", async () => {
  const { html } = await abrir(conLaSolicitud(false));
  const enlaces = html.match(/<a [^>]*>/g) ?? [];
  assert.equal(enlaces.length, 6);
  for (const enlace of enlaces) assert.match(enlace, /min-h-11|after:-inset-y-3\.5/);
});

test("no la encontramos: con un código que nadie tiene", async () => {
  const { html, texto, llamadas, sentry } = await abrir(nadieLaTiene);
  assert.equal(llamadas.length, 1);
  assert.match(html, /<h1[^>]*>No encontramos esta solicitud<\/h1>/);
  assert.ok(texto.includes("Revisa que la dirección esté completa, tal como te la dieron en Facebook o Instagram."), texto);
  assert.ok(html.includes('href="mailto:admin@vicinomarket.com"'), html);
  assert.doesNotMatch(texto, /Recibimos|Quitamos|Borramos|terminada/);
  assert.deepEqual(sentry.captureException.llamadas, []);
});

test("un código con otra forma no llega a la base, ni se repite en la página", async () => {
  const esperada = (await abrir(nadieLaTiene)).html;
  for (const raro of [
    CODIGO.toUpperCase(), CODIGO.slice(1), `${CODIGO}0`, `${CODIGO}\n`, `${CODIGO}%0A`, "llama-al-numero-de-aqui", "%3Cscript%3E", "<script>", "'; --", "", "a".repeat(100_000),
  ]) {
    const { html, llamadas, sentry } = await abrir(conLaSolicitud(true), raro);
    assert.deepEqual([llamadas, sentry.captureException.llamadas], [[], []], raro.slice(0, 40));
    assert.equal(html, esperada, raro.slice(0, 40));
  }
});

test("si la base no contesta, no dice que no existe: que se intente después, y el equipo se entera sin el código", async () => {
  const fallas: Array<[() => Promise<{ data: unknown; error: { code: string; message: string } | null }>, string]> = [
    [async () => ({ data: null, error: { code: "PGRST202", message: `no hay función para ${CODIGO}` } }), "PGRST202"],
    [async () => ({ data: null, error: { code: "", message: "fetch failed" } }), "sin_respuesta"],
    [() => Promise.reject(new TypeError(CODIGO)), "TypeError"],
    ...[
      {}, "x", [], { recibida_at: RECIBIDA, terminada: false }, { recibida_at: RECIBIDA, encontrada: true },
      { recibida_at: "ayer", encontrada: true, terminada: false }, { recibida_at: null, encontrada: true, terminada: true },
    ]
      .map((data): [() => Promise<{ data: unknown; error: null }>, string] => [async () => ({ data, error: null }), "forma_inesperada"]),
  ];
  for (const [base, codigo] of fallas) {
    const { html, texto, sentry } = await abrir(base);
    assert.match(html, /<h1[^>]*>No pudimos consultar tu solicitud<\/h1>/, codigo);
    assert.ok(texto.includes("El problema está de nuestro lado, no en tu conexión. Esto no cambia tu solicitud: vuelve a intentarlo en unos minutos."), texto);
    assert.doesNotMatch(texto, /No encontramos|Quitamos|Borramos|terminada/);
    const [error, contexto] = sentry.captureException.llamadas[0] ?? [];
    assert.equal(sentry.captureException.llamadas.length, 1);
    assert.deepEqual(contexto, { tags: { action: "solicitud-de-borrado", codigo } });
    assert.ok(error instanceof Error && !`${error.message} ${error.stack}`.includes(CODIGO));
  }
});

test("si la base se queda colgada, la página no: a los quince segundos dice que no pudo", { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sitio = "https://sintetico.supabase.invalid";
  let pedida = false;
  const colgada: typeof fetch = (_url, init) => {
    pedida = true;
    return new Promise((_responder, fallar) => { init?.signal?.addEventListener("abort", () => fallar(init.signal?.reason), { once: true }); });
  };
  const cliente = createClient(sitio, "llave-sintetica", { accessToken: async () => "token-sintetico", global: { fetch: fetchConLimite(colgada, sitio) } });
  const abriendo = abrir(async () => cliente.rpc("ver_solicitud_de_borrado", { p_codigo: CODIGO }));
  while (!pedida) await new Promise((seguir) => setImmediate(seguir));
  t.mock.timers.tick(15_000);
  const { html, sentry } = await abriendo;
  assert.match(html, /<h1[^>]*>No pudimos consultar tu solicitud<\/h1>/);
  assert.deepEqual(sentry.captureException.llamadas.map(([, contexto]) => contexto), [{ tags: { action: "solicitud-de-borrado", codigo: "sin_respuesta" } }]);
});

test("la app abre esta dirección dentro de sí, sin menú ni barra: siempre hay por dónde volver", async () => {
  for (const base of [conLaSolicitud(false), conLaSolicitud(true), nadieLaTiene, () => Promise.reject(new TypeError("x"))]) {
    const { html } = await abrir(base);
    assert.match(html, /<a href="\/"[^>]*>Volver a VICINO<\/a>/);
  }
});

test("lo que la base contestara de más no se pinta", async () => {
  const deMas = await abrir(conLaSolicitud(false, { usuario_meta_id: "7000000000000001", red: "messenger" }));
  assert.equal(deMas.html, (await abrir(conLaSolicitud(false))).html);
});

test("se abre sin sesión y sin haber confirmado los documentos; sola, sin código, tampoco pide entrar", () => {
  for (const ruta of [RUTA, `${RUTA}/`, `${RUTA}?ref=x`, "/borrado-de-datos"]) {
    assert.equal(requiereSesion(ruta), false, ruta);
    assert.equal(exentaDeConfirmacionLegal(ruta), true, ruta);
  }
  for (const parecida of [`/borrado-de-datosx/${CODIGO}`, `/x${RUTA}`, `/borrado/${CODIGO}`]) assert.equal(requiereSesion(parecida), true, parecida);
  // Pasa por el proxy: ahí está el freno por IP.
  assert.equal(correElProxy(RUTA), true);
  // Son dos tramos, como una publicación: las visitas no se cuentan como si lo fuera.
  assert.equal(seccionDeInteraccion(RUTA, null), null);
});

test("ni los buscadores ni otro sitio se llevan la dirección, y se pinta en cada visita", async () => {
  const { pagina } = await abrir(nadieLaTiene);
  const { title, ...lodemas } = pagina.metadata;
  assert.equal(title, "Solicitud de borrado");
  assert.deepEqual(lodemas, { robots: { index: false, follow: false }, referrer: "no-referrer", alternates: { canonical: null } });
  assert.equal(pagina.dynamic, "force-dynamic");
});
