/**
 * /comunidades/unirse/[token] dice antes del toque lo que va a pasar: «Unirme» si el enlace da la entrada, «Pedir
 * entrar» si manda una solicitud que alguien de la comunidad revisa. A quien ya es parte se lo dice y le da la entrada,
 * sin canjear nada.
 *
 * Se carga la página real, con supabase-js de verdad; solo se cambian Next, Sentry y la acción de canjear. Vive aquí y
 * no junto a la página porque su carpeta lleva corchetes, y `node --test` los toma por un patrón.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

// Con la forma de un token (64 hex), sintético: no abre ninguna comunidad.
const TOKEN = "ab12".repeat(16);
/** Otro enlace que empieza igual. */
const PARECIDO = `${TOKEN.slice(0, 32)}${"cd34".repeat(8)}`;
const COMUNIDAD = "00000000-0000-4000-8000-0000000000c1";
const OTRA = "00000000-0000-4000-8000-0000000000c2";
const REVISAN = "Para entrar, alguien de la comunidad revisa tu solicitud. Te avisaremos cuando te acepten.";
const DE_SIEMPRE = "Únete para ver lo que comparten sus vecinos.";
const VIGENTE: Fila = {
  estado: "vigente", nombre: "Cholula corre", foto_path: null, categoria_id: "deportes", es_privada: true,
  miembros_count: 12, organizador_nombre: "Ana Ruiz", evento_titulo: null, evento_inicia_at: null, evento_lugar: null,
};
const sinDatos = (estado: string): Fila => ({ ...Object.fromEntries(Object.keys(VIGENTE).map((columna) => [columna, null])), estado });
const CADUCADA = sinDatos("caducada");
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo sintetico" } };

interface Escena {
  fila?: Fila;
  /** Lo que contesta la base; null si el enlace dejó de estar vigente. "falta": todavía no tiene la función. */
  pide?: boolean | null | "falta" | RespuestaFalsa;
  conSesion?: boolean;
  /** Lo que la base le contesta a quien mira cuando pregunta si es parte de la comunidad. */
  yaEsParte?: boolean | RespuestaFalsa;
  /** Los enlaces que la base encuentra, o su error. */
  enlaces?: Fila[] | RespuestaFalsa;
}

const ENLACES: Fila[] = [{ community_id: OTRA, token: PARECIDO }, { community_id: COMUNIDAD, token: TOKEN }];

async function abrir({ fila = VIGENTE, pide = true, conSesion = true, yaEsParte = false, enlaces = ENLACES }: Escena = {}) {
  const servidor = crearSupabaseFalso({
    usuario: null,
    ...(Array.isArray(enlaces) ? { tablas: { community_invites: enlaces } } : { errores: { community_invites: enlaces } }),
    rpc: {
      vista_invitacion_comunidad: () => ({ status: 200, body: [fila] }),
      ...(pide === "falta" ? {} : {
        invitacion_pide_aprobacion: () => (typeof pide === "object" && pide !== null ? pide : { status: 200, body: pide }),
      }),
    },
  });
  const sesion = crearSupabaseFalso({
    usuario: conSesion ? { id: "00000000-0000-4000-8000-000000000001" } : null,
    rpc: { es_miembro_de_comunidad: () => (typeof yaEsParte === "object" ? yaEsParte : { status: 200, body: yaEsParte }) },
  });
  const sentry = sentryEspia();
  const canjes = espia();
  const { default: Pagina } = await cargarReal<{ default: (props: { params: Promise<{ token: string }> }) => Promise<ReactNode> }>(
    "app/(marketplace)/comunidades/unirse/[token]/page.tsx",
    {
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/admin": { createAdminClient: () => servidor.cliente },
        "@/lib/supabase/server": { createClient: async () => sesion.cliente },
        "@/app/(marketplace)/comunidades/acciones-invitaciones": { canjearInvitacion: canjes },
        "next/navigation": { useRouter: () => ({ push: () => {} }) },
        "next/link": {
          default: ({ href, children }: { href: string; children?: ReactNode }) => createElement("a", { href }, children),
        },
      },
    },
  );
  const html = renderToStaticMarkup(await Pagina({ params: Promise.resolve({ token: TOKEN }) }));
  return {
    html,
    /** Lo que se puede tocar, en orden. */
    acciones: [...html.matchAll(/<(?:button|a)\b[^>]*>(.*?)<\/(?:button|a)>/g)].map(([, dentro]) => dentro!.replace(/<[^>]*>/g, "").trim()),
    pedidas: servidor.peticiones.filter(({ recurso }) => recurso.startsWith("rpc/")).map(({ recurso, cuerpo }) => [recurso, cuerpo]),
    avisados: sentry.captureException.llamadas,
    /** A dónde lleva cada enlace de la página. */
    destinos: [...html.matchAll(/<a href="([^"]*)"/g)].map(([, destino]) => destino),
    enlacesPedidos: servidor.peticiones.filter(({ recurso }) => recurso === "community_invites"),
    conSuSesion: sesion.peticiones.map(({ metodo, recurso, cuerpo }) => [metodo, recurso, cuerpo]),
    direcciones: [...servidor.peticiones, ...sesion.peticiones].map(({ url }) => url),
    canjes: canjes.llamadas,
  };
}

const VISTA = ["rpc/vista_invitacion_comunidad", { p_token: TOKEN }];
const PREGUNTA = ["rpc/invitacion_pide_aprobacion", { p_token: TOKEN }];

test("si el enlace pide aprobación, el botón dice «Pedir entrar» y se explica quién revisa", async () => {
  const { html, acciones, pedidas, avisados } = await abrir();
  assert.deepEqual(acciones, ["Pedir entrar"]);
  assert.ok(html.includes(REVISAN), html);
  assert.ok(!html.includes(DE_SIEMPRE));
  assert.deepEqual(pedidas, [VISTA, PREGUNTA]);
  assert.deepEqual(avisados, []);
});

test("sin sesión se lee lo mismo antes de crear la cuenta", async () => {
  const { html, acciones } = await abrir({ conSesion: false });
  assert.deepEqual(acciones, ["Crear cuenta", "Ya tengo cuenta"]);
  assert.ok(html.includes(REVISAN), html);
});

test("si el enlace da la entrada, sigue diciendo «Unirme»", async () => {
  const { html, acciones } = await abrir({ pide: false });
  assert.deepEqual(acciones, ["Unirme"]);
  assert.ok(html.includes(DE_SIEMPRE), html);
  assert.ok(!html.includes(REVISAN));
});

test("de una comunidad pública no hace falta preguntarlo", async () => {
  const { html, acciones, pedidas } = await abrir({ fila: { ...VIGENTE, es_privada: false } });
  assert.deepEqual(acciones, ["Unirme"]);
  assert.ok(html.includes(DE_SIEMPRE), html);
  assert.deepEqual(pedidas, [VISTA]);
});

test("con un enlace que ya no está vigente no se pregunta, y la página dice lo de siempre", async () => {
  const { html, acciones, pedidas } = await abrir({ fila: CADUCADA });
  assert.ok(html.includes("Este enlace ya caducó"), html);
  assert.deepEqual(acciones, ["Unirme"]);
  assert.deepEqual(pedidas, [VISTA]);
});

test("si la base todavía no lo sabe, o no lo contesta, la página se queda como estaba", async () => {
  const { html: deSiempre } = await abrir({ pide: false });
  for (const pide of ["falta", null] as const) {
    const { html, avisados } = await abrir({ pide });
    assert.equal(html, deSiempre, String(pide));
    assert.deepEqual(avisados, [], String(pide));
  }

  const { html, avisados } = await abrir({ pide: FALLO });
  assert.equal(html, deSiempre);
  assert.deepEqual(avisados.map(([, contexto]) => contexto),
    [{ tags: { action: "invitacion_pide_aprobacion", area: "comunidades" } }]);
  assert.ok(!inspect(avisados, { depth: null }).includes(TOKEN), "el token no sale hacia Sentry");
});

const YA_ES_PARTE = "Ya eres parte de esta comunidad";

test("a quien ya es parte se lo dice, con un botón para entrar, aunque el enlace pida aprobación", async () => {
  const { html, acciones, destinos, avisados } = await abrir({ yaEsParte: true });
  assert.deepEqual([acciones, destinos], [["Entrar a la comunidad"], [`/comunidades/${COMUNIDAD}`]]);
  assert.ok(html.includes(YA_ES_PARTE) && html.includes("Cholula corre"), html);
  assert.ok(!html.includes(REVISAN) && !html.includes("Te invitaron"), html);
  assert.deepEqual(avisados, []);
});

test("también si el enlace ya caducó, se apagó o se usó todas las veces: entrar no depende de él", async () => {
  const enlaceRoto = (pagina: string) => pagina.includes("lucide-link-2-off");
  for (const estado of ["caducada", "revocada", "agotada"]) {
    assert.ok(enlaceRoto((await abrir({ fila: sinDatos(estado) })).html), estado);
    const { html, acciones, destinos } = await abrir({ fila: sinDatos(estado), yaEsParte: true });
    assert.deepEqual([acciones, destinos], [["Entrar a la comunidad"], [`/comunidades/${COMUNIDAD}`]], estado);
    assert.ok(html.includes(YA_ES_PARTE) && !html.includes("Pide uno nuevo") && !html.includes("Este enlace"), html);
    assert.ok(!enlaceRoto(html), "sin el dibujo de enlace roto");
  }
});

test("se pregunta con la sesión de quien mira, de la comunidad de ese enlace, y abrir la página no canjea nada", async () => {
  const { conSuSesion, enlacesPedidos, canjes } = await abrir({ yaEsParte: true });
  assert.deepEqual(conSuSesion, [["POST", "rpc/es_miembro_de_comunidad", { p_community_id: COMUNIDAD }]]);
  assert.deepEqual(enlacesPedidos.map(({ metodo }) => metodo), ["GET"]);
  assert.deepEqual(canjes, []);
});

test("el token entero no viaja en ninguna dirección: cuando mucho, sus primeros 8 caracteres", async () => {
  const { direcciones } = await abrir({ yaEsParte: true });
  assert.ok(direcciones.length > 0);
  for (const direccion of direcciones) assert.ok(!direccion.includes(TOKEN.slice(0, 9)), direccion);
});

test("sin sesión, sin enlace o con la comunidad cerrada no hay nada que preguntar", async () => {
  const casos: Array<[Escena, string[]]> = [
    [{ conSesion: false }, ["Crear cuenta", "Ya tengo cuenta"]],
    [{ fila: sinDatos("no_disponible") }, ["Ver comunidades cerca"]],
    [{ fila: sinDatos("no_existe") }, ["Ver comunidades cerca"]],
  ];
  for (const [escena, quedan] of casos) {
    const { html, acciones, enlacesPedidos, conSuSesion } = await abrir({ ...escena, yaEsParte: true });
    assert.deepEqual([acciones, enlacesPedidos, conSuSesion], [quedan, [], []]);
    assert.ok(!html.includes(YA_ES_PARTE), html);
  }
});

test("si no se pudo saber si ya es parte, la página se queda como para cualquiera", async () => {
  const { html: deSiempre } = await abrir();
  assert.ok(!deSiempre.includes(COMUNIDAD), "a quien no es parte no le llega el id");
  const tags = { action: "invitacion_ya_es_parte", area: "comunidades" };
  for (const escena of [{ enlaces: FALLO }, { yaEsParte: FALLO }]) {
    const { html, avisados } = await abrir({ yaEsParte: true, ...escena });
    assert.equal(html, deSiempre);
    assert.deepEqual(avisados.map(([, contexto]) => contexto), [{ tags }]);
    assert.ok(!inspect(avisados, { depth: null }).includes(TOKEN), "el token no sale hacia Sentry");
  }
  const { html, conSuSesion, avisados } = await abrir({ yaEsParte: true, enlaces: ENLACES.slice(0, 1) });
  assert.deepEqual([html, conSuSesion, avisados], [deSiempre, [], []], "el parecido no cuenta");
});
