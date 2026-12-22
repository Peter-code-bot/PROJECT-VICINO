/**
 * Una consulta que cancelamos nosotros no es un error (VICINO-WEB-20 y WEB-21).
 *
 * @supabase/sentry-js-integration reporta todo `res.error`, y supabase-js
 * devuelve como error tambien la peticion que cortamos con abort(). El latido de
 * presencia lo hace cada vez que la pantalla se oculta: Sentry recibia
 * «AbortError» sin que nada fallara. Lo que se corta por tiempo si es un fallo y
 * se sigue reportando, con su nombre. Una metrica de fondo no: nadie la espera, y
 * deja un solo aviso por visita (VICINO-WEB-23).
 *
 * Tampoco lo son un corte de red del telefono ni la reseña repetida: la pantalla
 * ya lo dice y no hay nada que arreglar.
 *
 * Pasa por el instrumentation-client.ts real, con la integracion y supabase-js
 * reales. DSN sintetico, transporte y fetch de mentira: nada sale a la red.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { before, beforeEach } from "node:test";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";
import { cargarReal } from "../pruebas/cargar-real";

const requerir = createRequire(import.meta.url);

type Evento = {
  exception?: { values?: Array<{ value?: string }> };
  message?: string;
  level?: string;
  contexts?: { supabase?: { body?: object } };
  transaction?: string;
};
type Item = [{ type: string }, Evento];

let errores: string[] = [];
/** Lo que llega como aviso, sin excepcion, con lo que mando la consulta. */
let avisos: Array<Pick<Evento, "level" | "message"> & { mando: string[] }> = [];
/** El motivo con que se corto cada peticion. */
let cortes: string[] = [];
/** Las consultas que mandaron a Sentry su propia medicion de velocidad. */
let mediciones: string[] = [];

before(async () => {
  process.env.NEXT_PUBLIC_SENTRY_DSN = "https://sintetico@sintetico.invalid/2";
  // En Node, "@sentry/nextjs" es el build de servidor y no trae makeFetchTransport.
  (requerir("@sentry/nextjs") as Record<string, unknown>).makeFetchTransport = () => ({
    send: async ([, items]: [unknown, Item[]]) => {
      for (const [cabecera, evento] of items) {
        if (cabecera.type === "event" && evento.exception) errores.push(evento.exception.values?.[0]?.value ?? "sin mensaje");
        if (cabecera.type === "event" && !evento.exception) {
          avisos.push({ level: evento.level, message: evento.message, mando: Object.keys(evento.contexts?.supabase?.body ?? {}) });
        }
        if (cabecera.type === "transaction") mediciones.push(evento.transaction ?? "sin nombre");
      }
      return { statusCode: 200 };
    },
    flush: async () => true,
  });
  await import("../../instrumentation-client");
  // La integracion no toca rpc() hasta la primera lectura con from(). En la app
  // siempre hay una antes del latido; sin esta, la prueba pasaria sin probar nada.
  await supabaseCon(async () => Response.json([])).from("products_services").select("id");
});

beforeEach(() => {
  errores = [];
  avisos = [];
  cortes = [];
  mediciones = [];
});

function supabaseCon(fetchFalso: typeof fetch) {
  return createClient("https://sintetico.supabase.invalid", "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });
}

/** Una peticion que no contesta hasta que la cortan, como la de un navegador. */
const queEspera: typeof fetch = (_url, init) =>
  new Promise((_responder, fallar) => {
    const cortar = () => {
      cortes.push(String(init?.signal?.reason));
      fallar(init?.signal?.reason);
    };
    if (init?.signal?.aborted) cortar();
    init?.signal?.addEventListener("abort", cortar, { once: true });
  });

test("cancelar el latido no llega a Sentry, y quien lo pidio sigue viendo el error", async () => {
  const solicitud = new AbortController();
  const latido = supabaseCon(queEspera).rpc("actualizar_presencia_panel", { p_orden: 1 }).abortSignal(solicitud.signal);
  setTimeout(() => solicitud.abort(), 5);
  const { error } = await latido;
  assert.match(error?.message ?? "", /^AbortError: /);
  await Sentry.flush(2_000);
  assert.deepEqual(errores, []);
});

// Cada latido, uno cada 8 s, mandaba unos 8 KB: mas de 3 MB por hora con la web abierta.
test("una metrica de fondo no manda su propia medicion de velocidad; una consulta de la pantalla si", async () => {
  const contesta = supabaseCon(async () => Response.json(true));
  await contesta.rpc("actualizar_presencia_panel", { p_orden: 1 });
  await contesta.rpc("registrar_interaccion_panel", { p_evento: "inicio:vista" });
  await contesta.rpc("search_nearby_products_v4", { p_limit: 1 });
  await Sentry.flush(2_000);
  assert.deepEqual(mediciones, ["from(search_nearby_products_v4)"]);
});

test("un corte de red del telefono no llega a Sentry, y quien pregunto sigue viendo el error", async () => {
  // Chrome, Safari, Firefox y el servidor que Sentry agrega al final.
  for (const texto of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "Load failed (sintetico.supabase.invalid)"]) {
    const { error } = await supabaseCon(async () => { throw new TypeError(texto); }).from("products_services").select("id");
    assert.equal(error?.message, `TypeError: ${texto}`);
  }
  await Sentry.flush(2_000);
  assert.deepEqual(errores, []);
});

test("la reseña repetida no llega a Sentry; cualquier otra llave repetida si", async () => {
  const llaveRepetida = (llave: string) => `duplicate key value violates unique constraint "${llave}"`;
  for (const llave of ["unique_review_per_sale", "reviews_pkey"]) {
    const { error } = await supabaseCon(async () => Response.json({ code: "23505", message: llaveRepetida(llave) }, { status: 409 }))
      .from("reviews").insert({ calificacion: 5 });
    assert.equal(error?.code, "23505");
  }
  await Sentry.flush(2_000);
  assert.deepEqual(errores, [llaveRepetida("reviews_pkey")]);
});

test("lo que si es un fallo se sigue reportando: cada tiempo agotado, un error de codigo y el rechazo de la base", async () => {
  // Como los limites de la app. AbortSignal.timeout no mantiene vivo el proceso:
  // Node 22 (el de la CI) terminaba antes de que saltara y cancelaba las pruebas.
  for (const tabla of ["products_services", "profiles"]) {
    const limite = new AbortController();
    setTimeout(() => limite.abort(new DOMException("VICINO_READ_TIMEOUT", "TimeoutError")), 5);
    await supabaseCon(queEspera).from(tabla).select("id").abortSignal(limite.signal);
  }
  await supabaseCon(async () => { throw new TypeError("e.token is undefined"); }).from("products_services").select("id");
  await supabaseCon(async () => Response.json({ code: "42501", message: "permission denied" }, { status: 403 })).from("products_services").select("id");
  await Sentry.flush(2_000);
  // Sentry no garantiza el orden en que entrega los eventos.
  assert.deepEqual(errores.map((mensaje) => mensaje.split(":")[0]).sort(), ["TimeoutError", "TimeoutError", "TypeError", "permission denied"]);
});

test("si otra pestaña robo el cerrojo de la sesion, la lectura fallo y se reporta aunque se llame AbortError", async () => {
  // auth-js (lib/locks.ts) deja salir tal cual el error del navegador, y supabase-js lo recibe al pedir el token.
  const robado = "Lock broken by another request with the 'steal' option.";
  const cliente = createClient("https://sintetico.supabase.invalid", "llave-anonima-sintetica", {
    accessToken: async () => { throw new DOMException(robado, "AbortError"); },
    global: { fetch: async () => Response.json([]) },
  });
  await cliente.from("products_services").select("id");
  await Sentry.flush(2_000);
  assert.deepEqual(errores, [`AbortError: ${robado}`]);
});

/** Un modulo de metricas real, con sesion, la pantalla visible, la red colgada y un reloj que adelanta la prueba. */
async function montar<T>(ruta: string) {
  const unTurno = () => new Promise((seguir) => setImmediate(seguir));
  const programados = new Map<number, { hacer: () => void; ms: number }>();
  let siguiente = 0;
  let entrar: (evento: string, sesion: object) => void = () => {};
  const base = supabaseCon(queEspera);
  const cliente = {
    rpc: base.rpc.bind(base),
    auth: { onAuthStateChange: (oyente: typeof entrar) => { entrar = oyente; return { data: { subscription: { unsubscribe() {} } } }; } },
  };
  const pantalla = Object.assign(new EventTarget(), { visibilityState: "visible", querySelector: () => null });
  const modulo = await cargarReal<T>(ruta, {
    stubs: {
      react: {
        useEffect: (efecto: () => void) => { efecto(); },
        useRef: (current: unknown) => ({ current }),
        useState: (inicial: unknown) => [inicial, () => {}],
      },
      "next/navigation": { usePathname: () => "/", useSearchParams: () => new URLSearchParams() },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => false } },
      "@/lib/supabase/client": { createClient: () => cliente },
      "./info-metrica": { InfoMetrica: () => null },
    },
    globales: {
      document: pantalla,
      window: new EventTarget(),
      navigator: { onLine: true },
      process: { env: { NEXT_PUBLIC_VICINO_COMPRA_PANEL_ENABLED: "true" } },
      setTimeout: (hacer: () => void, ms: number) => { programados.set(++siguiente, { hacer, ms }); return siguiente; },
      clearTimeout: (id: number) => { programados.delete(id); },
    },
  });
  return {
    modulo,
    pantalla,
    entrar: () => entrar("SIGNED_IN", { user: { id: "u1", is_anonymous: false } }),
    async pasar(ms: number) {
      for (const [id, tarea] of [...programados]) {
        if (tarea.ms === ms && programados.delete(id)) tarea.hacer();
      }
      for (let i = 0; i < 20; i++) await unTurno();
    },
  };
}

test("el latido que se corta al ocultar la pantalla no avisa", async () => {
  const { modulo, pantalla, entrar, pasar } = await montar<{ PresenciaPanelCapture: () => null }>("components/metricas/presencia-panel-capture.tsx");
  modulo.PresenciaPanelCapture();
  entrar();
  await pasar(0);
  pantalla.visibilityState = "hidden";
  pantalla.dispatchEvent(new Event("visibilitychange"));
  await pasar(0);
  await Sentry.flush(2_000);
  assert.deepEqual(errores, []);
});

const UUID = "22222222-2222-4222-8222-222222222222";
const LIMITES: Array<[que: string, ruta: string, empezar: (modulo: never) => unknown, espera: number | null, limite: number]> = [
  ["el latido de presencia", "components/metricas/presencia-panel-capture.tsx", (m: { PresenciaPanelCapture: () => null }) => m.PresenciaPanelCapture(), 0, 6_000],
  ["una interaccion", "components/metricas/interacciones-sesion-capture.tsx", (m: { InteraccionesSesionCapture: () => null }) => m.InteraccionesSesionCapture(), 0, 5_000],
  ["el panel de «Activos ahora»", "components/metricas/presencia-panel.tsx", (m: { PresenciaPanel: (p: object) => unknown }) => m.PresenciaPanel({ inicial: { estado: "disponible", total: 1 } }), 4_000, 8_000],
  ["el toque de Comprar", "lib/atribucion/compra-panel-captura.ts", (m: { registrarToqueCompra: (p: string, k: string) => unknown }) => m.registrarToqueCompra(UUID, UUID), null, 4_000],
];

// El latido sale cada 8 s: con mala señal mandaba un error tras otro mientras la web
// estuviera abierta (VICINO-WEB-23). Sin excepcion, Replay no graba ni marca la sesion.
test("las cuatro metricas que no contestan a tiempo se cortan, y dejan un solo aviso por visita, sin excepcion", async () => {
  for (const [que, ruta, empezar, espera, limite] of LIMITES) {
    const { modulo, entrar, pasar } = await montar<never>(ruta);
    void empezar(modulo);
    entrar();
    if (espera !== null) await pasar(espera);
    cortes = [];
    await pasar(limite);
    assert.deepEqual(cortes, ["TimeoutError: VICINO_METRICA_TIMEOUT"], `${que}, a los ${limite / 1_000} s`);
  }
  await Sentry.flush(2_000);
  assert.deepEqual(errores, []);
  // El primero en cortarse es el latido: el aviso lleva lo que mando.
  assert.deepEqual(avisos, [{ level: "warning", message: "TimeoutError: VICINO_METRICA_TIMEOUT", mando: ["p_sesion_id", "p_orden", "p_en_primer_plano"] }]);
});
