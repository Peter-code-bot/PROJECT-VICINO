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
import { requiereSesion } from "../../lib/auth/acceso-invitado";
import { exentaDeConfirmacionLegal } from "../../lib/auth/confirmacion-legal";
import { seccionDeInteraccion } from "../../lib/metricas/interacciones-controles";
import { cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { correElProxy } from "../../lib/pruebas/matcher-de-proxy";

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

const conLaSolicitud = (terminada: boolean, ademas: object = {}) => async () => ({ data: { recibida_at: RECIBIDA, terminada, ...ademas }, error: null });
const nadieLaTiene = async () => ({ data: null, error: null });

test("en proceso: dice cuándo llegó, qué ya se hizo y qué falta", async () => {
  const { html, texto, llamadas, sentry } = await abrir(conLaSolicitud(false));
  assert.deepEqual(llamadas, [["ver_solicitud_de_borrado", { p_codigo: CODIGO }]]);
  assert.match(html, /<h1[^>]*>Recibimos tu solicitud<\/h1>/);
  assert.ok(texto.includes("Llegó el 24 de diciembre de 2026, desde Facebook o Instagram."), texto);
  assert.ok(texto.includes("Ya está hecho Quitamos el acceso de VICINO a las cuentas que conectaste y dejamos de recibir sus mensajes."), texto);
  // El plazo es el que ya se publica en /eliminar-cuenta y en el Aviso de Privacidad.
  assert.ok(texto.includes("Falta Borrar lo que VICINO guardó de esas cuentas: sus conversaciones y sus nombres. Lo hacemos en un máximo de 30 días."), texto);
  assert.doesNotMatch(texto, /terminada/i);
  assert.deepEqual([...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas], []);
});

test("terminada: dice que ya se borró y que no falta nada", async () => {
  const { html, texto } = await abrir(conLaSolicitud(true));
  assert.match(html, /<h1[^>]*>Tu solicitud está terminada<\/h1>/);
  assert.ok(texto.includes("Borramos lo que VICINO guardó de las cuentas que conectaste: sus conversaciones y sus nombres."), texto);
  assert.doesNotMatch(texto, /Falta|30 días/);
});

test("en las dos dice que la cuenta de VICINO es aparte, y da el código y a dónde escribir", async () => {
  for (const terminada of [false, true]) {
    const { html, texto } = await abrir(conLaSolicitud(terminada));
    assert.match(html, /<a href="\/eliminar-cuenta"[^>]*>Eliminar tu cuenta<\/a>/);
    assert.ok(texto.includes(`Danos este código: ${CODIGO}`), texto);
    assert.ok(html.includes(`href="mailto:admin@vicinomarket.com?subject=Solicitud%20de%20borrado%20${CODIGO}"`), html);
  }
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
    ...[{}, "x", [], { recibida_at: RECIBIDA }, { recibida_at: "ayer", terminada: false }, { recibida_at: null, terminada: true }]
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

test("la app abre esta dirección dentro de sí, sin menú ni barra: siempre hay por dónde volver", async () => {
  for (const base of [conLaSolicitud(false), conLaSolicitud(true), nadieLaTiene, () => Promise.reject(new TypeError("x"))]) {
    const { html } = await abrir(base);
    assert.match(html, /<a href="\/"[^>]*>Volver a VICINO<\/a>/);
  }
});

test("lo que la base contestara de más no se pinta", async () => {
  const { html } = await abrir(conLaSolicitud(false, { usuario_meta_id: "7000000000000001", red: "messenger" }));
  assert.doesNotMatch(html, /7000000000000001|messenger/i);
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
