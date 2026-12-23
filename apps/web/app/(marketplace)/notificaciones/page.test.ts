/**
 * La campana (/notificaciones) cuando la lista no se pudo leer.
 *
 * La pagina solo miraba `data`: una consulta que fallaba —la red cortada, la base
 * sin contestar— llegaba como «sin filas» y la pantalla decia «Sin notificaciones»,
 * que es afirmar algo que no se sabe. Corre la pagina real con supabase-js de
 * verdad y mira lo que pinta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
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
  const avisados: string[] = [];
  const { default: Notificaciones } = await cargarReal<Pagina>("app/(marketplace)/notificaciones/page.tsx", {
    stubs: {
      "next/navigation": { redirect: (ruta: string) => { throw new Error(`redirect ${ruta}`); } },
      "next/link": { default: "a" },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@sentry/nextjs": {
        captureException: (error: { code?: string }, { tags }: { tags: { lectura: string } }) => { avisados.push(`${tags.lectura} ${error.code ?? ""}`.trim()); },
      },
    },
    aislarEntrada: { reales: ["@/lib/notificaciones/mensaje"] },
  });
  const pantalla = await Notificaciones();
  const [lista] = buscarPorProp(pantalla, "esVendedor", false).concat(buscarPorProp(pantalla, "esVendedor", true));
  return {
    texto: textoDe(pantalla),
    enlaces: buscarPorProp(pantalla, "prefetch", false).map((props) => `${textoDe(props.children)} -> ${String(props.href)}`),
    lista: (lista?.notifications as Fila[] | undefined)?.map((fila) => fila.titulo) ?? null,
    mensajes: (lista?.notifications as Fila[] | undefined)?.map((fila) => fila.mensaje) ?? null,
    avisados,
    peticiones,
  };
}

test("si la lista no se pudo leer, no dice «Sin notificaciones»: lo dice y deja reintentar", async () => {
  const pantalla = await abrir({
    tablas: { profiles: [{ es_vendedor: false }] },
    errores: { notifications: { status: 500, body: { code: "57014", details: null, hint: null, message: "canceling statement due to statement timeout" } } },
  });
  assert.doesNotMatch(pantalla.texto, /Sin notificaciones/);
  assert.match(pantalla.texto, /No pudimos cargar tus notificaciones/);
  assert.deepEqual(pantalla.enlaces, ["Reintentar -> /notificaciones"]);
  assert.equal(pantalla.lista, null);
  assert.deepEqual(pantalla.avisados, ["lista 57014"], "alguien se tiene que enterar");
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
  assert.deepEqual(pantalla.enlaces, ["Reintentar -> /notificaciones"]);
  assert.deepEqual(pantalla.avisados, ["lista"]);
});

test("sin avisos de verdad, sigue diciendo «Sin notificaciones»", async () => {
  const pantalla = await abrir({ tablas: { notifications: [], profiles: [{ es_vendedor: false }] } });
  assert.match(pantalla.texto, /Sin notificaciones/);
  assert.deepEqual(pantalla.enlaces, []);
  assert.deepEqual(pantalla.avisados, []);
});

test("con avisos, pinta la lista y cuenta los que faltan por leer", async () => {
  const pantalla = await abrir(base([avisoDe(1, false), avisoDe(2, true), avisoDe(3, false)]));
  assert.deepEqual(pantalla.lista, ["Aviso 1", "Aviso 2", "Aviso 3"]);
  assert.match(pantalla.texto, /2 sin leer/);
  assert.doesNotMatch(pantalla.texto, /No pudimos cargar/);
});

test("el aviso de subir de nivel dice el nombre que ese nivel tiene en pantalla; los demás quedan como están", async () => {
  const deNivel = (new_level: string, mensaje: string): Fila => ({ ...aviso(1, true), tipo: "trust_upgrade", mensaje, data: { old_level: "nuevo", new_level } });
  const pantalla = await abrir({
    tablas: {
      profiles: [{ es_vendedor: true }],
      notifications: [
        deNivel("verificado", "Ahora eres Verificado 🔵"),
        deNivel("confiable", "Ahora eres Confiable 🟢"),
        { ...aviso(3, true), tipo: "trust_upgrade", titulo: "¡Identidad verificada!", mensaje: "Tu identidad ha sido verificada. Ganaste 30 puntos de confianza.", data: { verification_id: "v1" } },
        { ...aviso(4, true), data: null },
      ],
    },
  });
  assert.deepEqual(pantalla.mensajes, [
    "Ahora eres Activo",
    "Ahora eres Confiable 🟢",
    "Tu identidad ha sido verificada. Ganaste 30 puntos de confianza.",
    "Texto",
  ]);
});

test("que falle la lectura del perfil no esconde los avisos", async () => {
  const pantalla = await abrir({
    tablas: { notifications: [aviso(1, false)] },
    errores: { profiles: { status: 500, body: { code: "57014", details: null, hint: null, message: "timeout" } } },
  });
  assert.deepEqual(pantalla.lista, ["Aviso 1"]);
});

/**
 * La lista enseña los 50 avisos más nuevos y no tiene página siguiente. Un aviso
 * sin leer más viejo que esos 50 contaba en la campana pero no salía en ningún
 * lado: no se podía abrir, ni marcar, y «Marcar todo como leído» solo aparece
 * cuando la lista trae alguno sin leer.
 */
const minuto = (n: number) => `2026-12-22T${String(23 - Math.floor(n / 60)).padStart(2, "0")}:${String(59 - (n % 60)).padStart(2, "0")}:00+00:00`;
const avisoDe = (n: number, leida: boolean): Fila => ({ ...aviso(n, leida), created_at: minuto(n) });

/** Contesta como la base: aplica los filtros y el orden que pide la página. */
function base(todas: Fila[]): Pick<OpcionesSupabaseFalso, "tablas" | "alPedir"> {
  return {
    // El recuento (HEAD) sale de aquí: son las que están sin leer.
    tablas: { notifications: todas.filter((fila) => fila.leida === false), profiles: [{ es_vendedor: false }] },
    alPedir: ({ metodo, recurso, url }) => {
      if (recurso !== "notifications" || metodo !== "GET") return undefined;
      const consulta = new URL(url).searchParams;
      const tope = consulta.get("created_at");
      const filas = todas
        .filter((fila) => consulta.get("leida") !== "eq.false" || fila.leida === false)
        .filter((fila) => !tope?.startsWith("lte.") || String(fila.created_at) <= tope.slice(4))
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, Number(consulta.get("limit") ?? 1000));
      return { status: 200, body: filas };
    },
  };
}

test("un aviso sin leer más viejo que los 50 de la lista también sale, para poder abrirlo y marcarlo", async () => {
  const nuevos = Array.from({ length: 50 }, (_, i) => avisoDe(i, true));
  const viejos = [avisoDe(70, false), avisoDe(80, true), avisoDe(90, false)];
  const pantalla = await abrir(base([...nuevos, ...viejos]));

  assert.equal(pantalla.lista?.length, 52);
  assert.deepEqual(pantalla.lista?.slice(0, 50), nuevos.map((fila) => fila.titulo), "los 50 más nuevos, en su orden");
  assert.deepEqual(pantalla.lista?.slice(50), ["Aviso 70", "Aviso 90"], "y detrás, los que faltan por leer");
  assert.match(pantalla.texto, /2 sin leer/);
});

test("la cabecera cuenta todos los que faltan por leer, como la campana, no solo los de la lista", async () => {
  const pantalla = await abrir(base(Array.from({ length: 130 }, (_, i) => avisoDe(i, false))));
  assert.match(pantalla.texto, /130 sin leer/);
  const largo = pantalla.lista?.length ?? 0;
  assert.ok(largo > 50 && largo <= 100, `la lista sigue teniendo tope (trae ${largo})`);
  assert.equal(new Set(pantalla.lista).size, largo, "sin repetir ninguno");
});

test("con todo a la vista no se pide nada más a la base", async () => {
  const pantalla = await abrir(base([avisoDe(1, false), avisoDe(2, true)]));
  assert.deepEqual(pantalla.lista, ["Aviso 1", "Aviso 2"]);
  assert.equal(pantalla.peticiones.filter(({ recurso, metodo }) => recurso === "notifications" && metodo === "GET").length, 1);
});

test("si los más viejos no se pudieron leer, la lista de los 50 sale igual y la cabecera dice la verdad", async () => {
  const todas = [...Array.from({ length: 50 }, (_, i) => avisoDe(i, true)), avisoDe(70, false)];
  const caso = base(todas);
  const pantalla = await abrir({
    ...caso,
    alPedir: (peticion) => {
      if (peticion.recurso === "notifications" && peticion.metodo === "GET" && peticion.url.includes("leida=eq.false")) {
        return { status: 500, body: { code: "57014", details: null, hint: null, message: "timeout" } };
      }
      return caso.alPedir?.(peticion);
    },
  });
  assert.equal(pantalla.lista?.length, 50);
  assert.match(pantalla.texto, /1 sin leer/);
  assert.deepEqual(pantalla.avisados, ["rezagados 57014"]);
});

test("si el recuento falla, los más viejos sin leer salen igual y la cabecera cuenta los que están a la vista", async () => {
  const caso = base([...Array.from({ length: 50 }, (_, i) => avisoDe(i, true)), avisoDe(70, false)]);
  const pantalla = await abrir({
    ...caso,
    alPedir: (peticion) => (peticion.metodo === "HEAD" ? { status: 500, body: null } : caso.alPedir?.(peticion)),
  });
  assert.equal(pantalla.lista?.at(-1), "Aviso 70");
  assert.match(pantalla.texto, /1 sin leer/);
});

test("todo lo que lee y cuenta es de la propia cuenta, y sin los mensajes, que se cuentan en el chat", async () => {
  const pantalla = await abrir(base([...Array.from({ length: 50 }, (_, i) => avisoDe(i, true)), avisoDe(70, false)]));
  const pedido = pantalla.peticiones
    .filter(({ recurso }) => recurso === "notifications")
    .map(({ metodo, url }) => {
      const filtros = new URL(url).searchParams;
      return `${metodo} ${filtros.get("user_id")} ${filtros.get("tipo")} ${filtros.get("leida") ?? "leidas o no"}`;
    });
  assert.deepEqual(pedido.sort(), [
    "GET eq.u1 neq.message eq.false",
    "GET eq.u1 neq.message leidas o no",
    "HEAD eq.u1 neq.message eq.false",
  ]);
});
