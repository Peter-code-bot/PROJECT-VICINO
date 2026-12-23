/**
 * /comunidades/unirse/[token] dice antes del toque lo que va a pasar: «Unirme» si el enlace da la entrada, «Pedir
 * entrar» si manda una solicitud que alguien de la comunidad revisa.
 *
 * Se carga la página real, con supabase-js de verdad; solo se cambian Next, Sentry y la acción de canjear. Vive aquí y
 * no junto a la página porque su carpeta lleva corchetes, y `node --test` los toma por un patrón.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

// Con la forma de un token (64 hex), sintético: no abre ninguna comunidad.
const TOKEN = "ab12".repeat(16);
const REVISAN = "Para entrar, alguien de la comunidad revisa tu solicitud. Te avisaremos cuando te acepten.";
const DE_SIEMPRE = "Únete para ver lo que comparten sus vecinos.";
const VIGENTE: Fila = {
  estado: "vigente", nombre: "Cholula corre", foto_path: null, categoria_id: "deportes", es_privada: true,
  miembros_count: 12, organizador_nombre: "Ana Ruiz", evento_titulo: null, evento_inicia_at: null, evento_lugar: null,
};
const CADUCADA: Fila = { ...Object.fromEntries(Object.keys(VIGENTE).map((columna) => [columna, null])), estado: "caducada" };

interface Escena {
  fila?: Fila;
  /** Lo que contesta la base; null si el enlace dejó de estar vigente. "falta": todavía no tiene la función. */
  pide?: boolean | null | "falta" | RespuestaFalsa;
  conSesion?: boolean;
}

async function abrir({ fila = VIGENTE, pide = true, conSesion = true }: Escena = {}) {
  const servidor = crearSupabaseFalso({
    usuario: null,
    rpc: {
      vista_invitacion_comunidad: () => ({ status: 200, body: [fila] }),
      ...(pide === "falta" ? {} : {
        invitacion_pide_aprobacion: () => (typeof pide === "object" && pide !== null ? pide : { status: 200, body: pide }),
      }),
    },
  });
  const sesion = crearSupabaseFalso({ usuario: conSesion ? { id: "00000000-0000-4000-8000-000000000001" } : null });
  const sentry = sentryEspia();
  const { default: Pagina } = await cargarReal<{ default: (props: { params: Promise<{ token: string }> }) => Promise<ReactNode> }>(
    "app/(marketplace)/comunidades/unirse/[token]/page.tsx",
    {
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/admin": { createAdminClient: () => servidor.cliente },
        "@/lib/supabase/server": { createClient: async () => sesion.cliente },
        "@/app/(marketplace)/comunidades/acciones-invitaciones": { canjearInvitacion: async () => ({ error: "" }) },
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
    pedidas: servidor.peticiones.map(({ recurso, cuerpo }) => [recurso, cuerpo]),
    avisados: sentry.captureException.llamadas,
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

  const { html, avisados } = await abrir({ pide: { status: 500, body: { code: "XX000", message: "fallo sintetico" } } });
  assert.equal(html, deSiempre);
  assert.deepEqual(avisados.map(([, contexto]) => contexto),
    [{ tags: { action: "invitacion_pide_aprobacion", area: "comunidades" } }]);
  assert.ok(!inspect(avisados, { depth: null }).includes(TOKEN), "el token no sale hacia Sentry");
});
