/**
 * La campana (/notificaciones) cuando la lista no se pudo leer.
 *
 * La pagina solo miraba `data`: una consulta que fallaba —la red cortada, la base
 * sin contestar— llegaba como «sin filas» y la pantalla decia «Sin notificaciones»,
 * que es afirmar algo que no se sabe. Corre la pagina real con supabase-js de
 * verdad y mira lo que pinta: el aviso de fallo que ya usan /buscar y favoritos,
 * con su «Reintentar», y el motivo en Sentry.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Pagina = { default: () => Promise<unknown> };

const aviso = (n: number, leida: boolean): Fila => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  user_id: "u1",
  tipo: "cita_agendada",
  titulo: `Aviso ${n}`,
  mensaje: "Texto",
  data: { appointment_id: "a1" },
  leida,
  created_at: `2026-12-22T12:${String(59 - (n % 60)).padStart(2, "0")}:00Z`,
});

async function abrir(opciones: Pick<OpcionesSupabaseFalso, "tablas" | "errores" | "alPedir">) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: "u1" }, ...opciones });
  const sentry = sentryEspia();
  const { default: Notificaciones } = await cargarReal<Pagina>("app/(marketplace)/notificaciones/page.tsx", {
    stubs: {
      "next/navigation": { redirect: (ruta: string) => { throw new Error(`redirect ${ruta}`); } },
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
    aislarEntrada: { reales: ["@/lib/catalogo/estado-consulta"] },
  });
  const pantalla = await Notificaciones();
  const [lista] = buscarPorProp(pantalla, "esVendedor", false).concat(buscarPorProp(pantalla, "esVendedor", true));
  return {
    texto: textoDe(pantalla),
    // El aviso de fallo, tal como lo recibe CatalogQueryState: que seccion y que clase de fallo.
    fallos: buscarPorProp(pantalla, "section", "tus notificaciones").map((props) => (props.failure as { kind: string }).kind),
    lista: (lista?.notifications as Fila[] | undefined)?.map((fila) => fila.titulo) ?? null,
    aSentry: sentry.captureException.llamadas.map(([, contexto]) => contexto?.tags),
    peticiones,
  };
}

test("si la lista no se pudo leer, no dice «Sin notificaciones»: lo dice y deja reintentar", async () => {
  const pantalla = await abrir({
    tablas: { profiles: [{ es_vendedor: false }] },
    errores: { notifications: { status: 500, body: { code: "57014", details: null, hint: null, message: "canceling statement due to statement timeout" } } },
  });
  assert.doesNotMatch(pantalla.texto, /Sin notificaciones/);
  assert.deepEqual(pantalla.fallos, ["failure"], "sale el aviso de fallo, con su «Reintentar»");
  assert.equal(pantalla.lista, null);
  assert.deepEqual(pantalla.aSentry, [{ surface: "notificaciones" }], "el motivo queda en Sentry");
  assert.doesNotMatch(pantalla.texto, /statement|57014/, "y no llega a la pantalla");
});

test("si la petición a la base se corta, tampoco dice que no hay notificaciones", async () => {
  const pantalla = await abrir({
    tablas: { profiles: [{ es_vendedor: false }] },
    alPedir: ({ recurso }) => {
      if (recurso === "notifications") throw new TypeError("fetch failed");
      return undefined;
    },
  });
  assert.doesNotMatch(pantalla.texto, /Sin notificaciones/);
  assert.deepEqual(pantalla.fallos, ["failure"]);
  assert.equal(pantalla.aSentry.length, 1);
});

test("sin avisos de verdad, sigue diciendo «Sin notificaciones»", async () => {
  const pantalla = await abrir({ tablas: { notifications: [], profiles: [{ es_vendedor: false }] } });
  assert.match(pantalla.texto, /Sin notificaciones/);
  assert.deepEqual(pantalla.fallos, []);
  assert.deepEqual(pantalla.aSentry, []);
});

test("con avisos, pinta la lista y cuenta los que faltan por leer", async () => {
  const pantalla = await abrir({
    tablas: { notifications: [aviso(1, false), aviso(2, true), aviso(3, false)], profiles: [{ es_vendedor: false }] },
  });
  assert.deepEqual(pantalla.lista, ["Aviso 1", "Aviso 2", "Aviso 3"]);
  assert.match(pantalla.texto, /2 sin leer/);
  assert.deepEqual(pantalla.fallos, []);
});

test("que falle la lectura del perfil no esconde los avisos", async () => {
  const pantalla = await abrir({
    tablas: { notifications: [aviso(1, false)] },
    errores: { profiles: { status: 500, body: { code: "57014", details: null, hint: null, message: "timeout" } } },
  });
  assert.deepEqual(pantalla.lista, ["Aviso 1"]);
});
