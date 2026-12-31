/**
 * La grabacion de pantalla se detiene cuando EMPIEZA el paso hacia /pagar, no
 * cuando esa pantalla ya se pinto (Pago al recibir, B15). Se prueba en
 * instrumentation-client.ts, que es quien la arranca y a quien avisa Next.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { setImmediate as turno } from "node:timers/promises";
import { cargarReal, espia } from "../pruebas/cargar-real";

type Instrumentacion = typeof import("../../instrumentation-client");

const PAGAR = "/pagar/00000000-0000-4000-8000-000000000001";
const SITIO = "https://vicinomarket.com";

interface Visita {
  stop?: () => unknown;
  enLaApp?: boolean;
}

/** Abre la web en /chat/1. La prueba decide cuando baja la grabacion y a donde va la persona. */
async function abrirElChat({ stop = () => Promise.resolve(), enLaApp = false }: Visita = {}) {
  const enEspera: Array<() => void> = [];
  const detenida = espia();
  const addIntegration = espia();
  const avisoDeSentry = espia();
  const avisoNativo = espia();
  const location = { pathname: "/chat/1", search: "", href: `${SITIO}/chat/1` };
  /** Como el del navegador: cambia la direccion en el acto. */
  const escribir = (_estado: unknown, _titulo: string, url?: string | URL | null): void => {
    const { pathname, search, href } = new URL(url ?? "", location.href);
    Object.assign(location, { pathname, search, href });
  };
  const history = { pushState: escribir, replaceState: escribir };
  const window = {
    location,
    history,
    requestIdleCallback: (tarea: () => void) => enEspera.push(tarea),
    ...(enLaApp && { Capacitor: { isNativePlatform: () => true } }),
  };
  mock.timers.enable({ apis: ["setTimeout"] });
  const { onRouterTransitionStart } = await cargarReal<Instrumentacion>("instrumentation-client.ts", {
    stubs: {
      "@sentry/nextjs": {
        init: espia(),
        addIntegration,
        captureRouterTransitionStart: avisoDeSentry,
        makeFetchTransport: () => ({}),
        replayIntegration: () => ({
          stop: () => {
            detenida();
            return stop();
          },
        }),
      },
      "@supabase/sentry-js-integration": { supabaseIntegration: () => ({}) },
      "./lib/observability/sentry-nativo": { iniciarSentryNativo: async () => {}, empezarRutaNativa: avisoNativo },
    },
    globales: { window, document: { readyState: "complete" }, navigator: { deviceMemory: 8 } },
  });
  return {
    ir: onRouterTransitionStart,
    /** Empieza a bajar la grabacion; termina en el siguiente turno. */
    bajarGrabacion: () => {
      mock.timers.tick(3_000);
      enEspera.splice(0).forEach((tarea) => tarea());
    },
    graba: async () => {
      await turno();
      return addIntegration.llamadas.length === 1;
    },
    detenida: () => detenida.llamadas.length,
    /** Next pone la direccion a la que mando el servidor, sin haber avisado que iba ahi. */
    llegar: (direccion: string, paso: "pushState" | "replaceState" = "pushState") => window.history[paso](null, "", direccion),
    direccion: () => location.href,
    avisoDeSentry,
    avisoNativo,
  };
}

async function grabandoElChat(visita: Visita = {}) {
  const chat = await abrirElChat(visita);
  chat.bajarGrabacion();
  assert.equal(await chat.graba(), true, "la grabacion estaba activa");
  return chat;
}

afterEach(() => mock.timers.reset());

test("al empezar el paso del chat a pagar se detiene, sin esperar a que se monte la pagina", async () => {
  for (const direccion of [PAGAR, `${PAGAR}?volver=chat#tarjeta`, `${SITIO}${PAGAR}?volver=chat`, "../pagar/1", "/pagar"]) {
    const chat = await grabandoElChat();
    chat.ir(direccion, "push");
    // La direccion sigue siendo la del chat y nadie ha esperado nada: /pagar no se ha montado.
    assert.equal(chat.detenida(), 1, direccion);
    assert.deepEqual(chat.avisoDeSentry.llamadas, [[direccion, "push"]], "Sentry recibe lo mismo que antes");
    mock.timers.reset();
  }
});

test("al empezar el paso a iniciar sesion para pagar tambien se detiene: de ahi a pagar Next ya no avisa", async () => {
  for (const pantalla of ["/login", "/register"]) {
    const chat = await grabandoElChat();
    chat.ir(`${pantalla}?next=${encodeURIComponent(PAGAR)}`, "push");
    assert.equal(chat.detenida(), 1, pantalla);
    mock.timers.reset();
  }
});

test("se detiene antes de avisar del paso a Sentry", async () => {
  let avisos = () => -1;
  let avisosAlDetenerse = -1;
  const chat = await grabandoElChat({
    stop: () => {
      avisosAlDetenerse = avisos();
      return Promise.resolve();
    },
  });
  avisos = () => chat.avisoDeSentry.llamadas.length;
  chat.ir(PAGAR, "push");
  assert.equal(avisosAlDetenerse, 0);
  assert.equal(avisos(), 1);
});

test("si la grabacion termina de bajar a mitad del paso, no arranca", async () => {
  const chat = await abrirElChat();
  chat.bajarGrabacion();
  chat.ir(PAGAR, "push");
  assert.equal(await chat.graba(), false);
});

test("si se arrepiente y va a otra ruta antes de que baje, si arranca", async () => {
  const chat = await abrirElChat();
  chat.ir(PAGAR, "push");
  chat.ir("/chat", "push");
  chat.bajarGrabacion();
  assert.equal(await chat.graba(), true);
});

test("ir a cualquier otra ruta no la detiene", async () => {
  const chat = await grabandoElChat();
  const otras = ["/", "/chat/2", "/vender/pagos", "/pagarx", "/buscar?q=/pagar/1", "?volver=/pagar/1", `${SITIO}/chat/1#/pagar/1`, "/login", "/login?next=%2Fchat%2F1"];
  for (const direccion of otras) chat.ir(direccion, "traverse");
  assert.equal(chat.detenida(), 0);
  assert.deepEqual(chat.avisoDeSentry.llamadas, otras.map((direccion) => [direccion, "traverse"]));
});

test("una direccion rara, o una grabacion que falla al detenerse, no lanza ni le quita el aviso a Sentry", async () => {
  const chat = await grabandoElChat();
  const raras = ["", "http://[", "//", "https://", "%E0%A4%A", undefined, null] as string[];
  for (const direccion of raras) assert.doesNotThrow(() => chat.ir(direccion, "push"), String(direccion));
  assert.equal(chat.detenida(), 0);
  assert.equal(chat.avisoDeSentry.llamadas.length, raras.length);
  mock.timers.reset();

  const fallas = [() => { throw new Error("sintetico"); }, () => Promise.reject(new Error("sintetico")), () => undefined];
  for (const stop of fallas) {
    const falla = await grabandoElChat({ stop });
    assert.doesNotThrow(() => falla.ir(PAGAR, "push"));
    await turno();
    assert.deepEqual([falla.detenida(), falla.avisoDeSentry.llamadas.length], [1, 1]);
    mock.timers.reset();
  }
});

test("en la app nativa, que no graba, el paso se mide igual que antes", async () => {
  const app = await abrirElChat({ enLaApp: true });
  app.ir(PAGAR, "push");
  assert.deepEqual(app.avisoNativo.llamadas, [[PAGAR, "/chat/1"]]);
  assert.equal(app.avisoDeSentry.llamadas.length, 0);
});

test("si el servidor redirige a pagar, se detiene en cuanto cambia la direccion", async () => {
  for (const paso of ["pushState", "replaceState"] as const) {
    for (const direccion of [PAGAR, `${SITIO}${PAGAR}?volver=chat`, `/login?next=${encodeURIComponent(PAGAR)}`]) {
      const chat = await grabandoElChat();
      chat.ir("/chat/2", "push");
      assert.equal(chat.detenida(), 0, "Next aviso de otra ruta");
      chat.llegar(direccion, paso);
      assert.equal(chat.detenida(), 1, `${paso} ${direccion}`);
      assert.equal(chat.direccion(), new URL(direccion, SITIO).href, "la direccion cambia igual");
      mock.timers.reset();
    }
  }
});

test("llegar a cualquier otra ruta no la detiene, y si falla al detenerse la persona cambia de pantalla igual", async () => {
  const chat = await grabandoElChat();
  for (const direccion of ["/chat/2", "/buscar?q=/pagar/1", "#abajo"]) chat.llegar(direccion);
  assert.equal(chat.detenida(), 0);
  mock.timers.reset();

  for (const stop of [() => { throw new Error("sintetico"); }, () => Promise.reject(new Error("sintetico"))]) {
    const falla = await grabandoElChat({ stop });
    assert.doesNotThrow(() => falla.llegar(PAGAR));
    await turno();
    assert.equal(falla.direccion(), `${SITIO}${PAGAR}`);
    mock.timers.reset();
  }
});

test("si redirige a pagar mientras la grabacion baja, no arranca", async () => {
  const chat = await abrirElChat();
  chat.bajarGrabacion();
  chat.llegar(PAGAR);
  assert.equal(await chat.graba(), false);
});
