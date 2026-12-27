/**
 * Qué cuenta como tocar un botón. Un clic hecho por código no: pero Enter en la caja del chat aprieta «Enviar»
 * así, y quien escribe en una computadora dejaba de contarse.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../../lib/pruebas/cargar-real";

type Oyente = (evento: object) => void;

/** El capturador real en un chat, con sesión. */
async function enElChat() {
  class Nodo {
    accion: string;
    constructor(accion: string) { this.accion = accion; }
    closest(cual: string) { return cual.startsWith("a[href]") ? this : null; }
    matches() { return false; }
    getAttribute(nombre: string) { return nombre === "data-interaccion-control" ? this.accion : null; }
  }
  const oyentes = new Map<string, Oyente>();
  const registradas: string[] = [];
  let entrar: (evento: string, sesion: object) => void = () => {};
  const { InteraccionesSesionCapture } = await cargarReal<{ InteraccionesSesionCapture: () => null }>("components/metricas/interacciones-sesion-capture.tsx", {
    stubs: {
      react: { useEffect: (efecto: () => void) => { efecto(); }, useRef: (current: unknown) => ({ current }) },
      "next/navigation": { usePathname: () => "/chat/c1", useSearchParams: () => new URLSearchParams() },
      "@/lib/supabase/client": {
        createClient: () => ({
          rpc: (nombre: string, datos?: { p_evento: string }) => {
            if (nombre === "registrar_interaccion_panel") registradas.push(datos!.p_evento);
            return { abortSignal: async () => ({ data: true, error: null }) };
          },
          auth: { onAuthStateChange: (oyente: typeof entrar) => { entrar = oyente; return { data: { subscription: { unsubscribe() {} } } }; } },
        }),
      },
    },
    globales: {
      Element: Nodo,
      document: { visibilityState: "visible", querySelector: () => null, addEventListener: (tipo: string, oyente: Oyente) => { oyentes.set(tipo, oyente); } },
      window: new EventTarget(), navigator: { onLine: true },
    },
  });
  InteraccionesSesionCapture();
  entrar("SIGNED_IN", { user: { id: "u1", is_anonymous: false } });
  const boton = new Nodo("enviar_mensaje");
  return {
    clic: (isTrusted: boolean) => oyentes.get("click")!({ type: "click", button: 0, target: boton, isTrusted }),
    /** El navegador manda el formulario justo después del clic que lo provocó. */
    envio: () => oyentes.get("submit")?.({ type: "submit", submitter: boton, isTrusted: true }),
    async contados() {
      for (let i = 0; i < 40; i++) await new Promise((listo) => setImmediate(listo));
      return registradas.filter((evento) => evento === "chat:enviar_mensaje").length;
    },
  };
}

test("tocar «Enviar» cuenta una vez, aunque después llegue el envío del formulario", async () => {
  const chat = await enElChat();
  chat.clic(true);
  chat.envio();
  assert.equal(await chat.contados(), 1);
});

test("mandar con Enter, que aprieta el botón por código, también cuenta una vez", async () => {
  const chat = await enElChat();
  chat.clic(false);
  chat.envio();
  assert.equal(await chat.contados(), 1);
});

test("un clic por código que no manda nada no cuenta, ni hace contar doble el siguiente toque", async () => {
  const chat = await enElChat();
  chat.clic(false);
  assert.equal(await chat.contados(), 0);
  chat.clic(true);
  chat.envio();
  assert.equal(await chat.contados(), 1);
});

async function montarEscenario(pathname: string, { fallaInicioCategoria = false } = {}) {
  class Nodo {
    attrs: Record<string, string | null>;
    matchSelector: string[];
    sinInteracciones: boolean;
    constructor(attrs: Record<string, string | null>, matchSelector: string[] = [], sinInteracciones = false) {
      this.attrs = attrs;
      this.matchSelector = matchSelector;
      this.sinInteracciones = sinInteracciones;
    }
    closest(cual: string) {
      if (cual === "[data-sin-interacciones]") return this.sinInteracciones ? this : null;
      if (cual.startsWith("a[href]")) return this.matchSelector.includes("control") ? this : null;
      return null;
    }
    matches(sel: string) {
      return this.matchSelector.includes(sel);
    }
    getAttribute(nombre: string) {
      return this.attrs[nombre] ?? null;
    }
  }
  const oyentes = new Map<string, Oyente>();
  const llamadas: { nombre: string; args: Record<string, unknown> }[] = [];
  let entrar: (evento: string, sesion: object) => void = () => {};
  let falloYaEmitido = false;
  const { InteraccionesSesionCapture } = await cargarReal<{ InteraccionesSesionCapture: () => null }>("components/metricas/interacciones-sesion-capture.tsx", {
    stubs: {
      react: { useEffect: (efecto: () => void) => { efecto(); }, useRef: (current: unknown) => ({ current }) },
      "next/navigation": { usePathname: () => pathname, useSearchParams: () => new URLSearchParams() },
      "@/lib/supabase/client": {
        createClient: () => ({
          rpc: (nombre: string, args?: Record<string, unknown>) => {
            if (nombre !== "puede_capturar_interacciones_panel") {
              llamadas.push({ nombre, args: args ?? {} });
            }
            if (fallaInicioCategoria && nombre === "registrar_categoria_inicio_panel" && !falloYaEmitido) {
              falloYaEmitido = true;
              return { abortSignal: async () => ({ data: null, error: { code: "PGRST202" } }) };
            }
            return { abortSignal: async () => ({ data: true, error: null }) };
          },
          auth: { onAuthStateChange: (oyente: typeof entrar) => { entrar = oyente; return { data: { subscription: { unsubscribe() {} } } }; } },
        }),
      },
    },
    globales: {
      Element: Nodo,
      document: {
        visibilityState: "visible",
        body: {},
        querySelector: () => null,
        querySelectorAll: (sel: string) => (sel === "[data-interaccion-tienda]" && pathname.startsWith("/vendedor/")
          ? [{ dataset: { interaccionTienda: pathname.split("/")[2] } }]
          : []),
        addEventListener: (tipo: string, oyente: Oyente) => { oyentes.set(tipo, oyente); },
      },
      MutationObserver: class { observe() {} disconnect() {} },
      window: new EventTarget(), navigator: { onLine: true },
    },
  });
  InteraccionesSesionCapture();
  entrar("SIGNED_IN", { user: { id: "u1", is_anonymous: false } });
  const drenar = async () => {
    for (let i = 0; i < 60; i++) await new Promise((listo) => setImmediate(listo));
  };
  return { Nodo, oyentes, llamadas, drenar };
}

test("Enter en búsqueda con texto registra buscar:ejecutar_busqueda una vez y vacío no registra", async () => {
  const esc = await montarEscenario("/buscar");
  const formConTexto = new esc.Nodo({ "data-interaccion-submit": "ejecutar_busqueda" });
  const formVacio = new esc.Nodo({});
  esc.oyentes.get("submit")?.({ type: "submit", target: formConTexto, submitter: null, isTrusted: true });
  esc.oyentes.get("submit")?.({ type: "submit", target: formVacio, submitter: null, isTrusted: true });
  await esc.drenar();
  const registradas = esc.llamadas.filter(l => l.nombre === "registrar_interaccion_panel" && l.args.p_evento === "buscar:ejecutar_busqueda");
  assert.equal(registradas.length, 1);
});

test("Inicio usa registrar_categoria_inicio_panel para catálogo, excluye universidad y hace fallback en PGRST202", async () => {
  const esc = await montarEscenario("/", { fallaInicioCategoria: true });
  const catRopa = new esc.Nodo({ "data-interaccion": "inicio_categoria", "data-interaccion-inicio-categoria": "ropa" }, ["control"]);
  const catUni = new esc.Nodo({ "data-interaccion": "inicio_categoria", "data-interaccion-inicio-categoria": "universidad" }, ["control"]);
  const catHogar = new esc.Nodo({ "data-interaccion": "inicio_categoria", "data-interaccion-inicio-categoria": "hogar" }, ["control"]);
  esc.oyentes.get("click")?.({ type: "click", button: 0, target: catRopa, isTrusted: true });
  esc.oyentes.get("click")?.({ type: "click", button: 0, target: catUni, isTrusted: true });
  esc.oyentes.get("click")?.({ type: "click", button: 0, target: catHogar, isTrusted: true });
  await esc.drenar();
  const inicioRpc = esc.llamadas.filter(l => l.nombre === "registrar_categoria_inicio_panel");
  const generalInicio = esc.llamadas.filter(l => l.nombre === "registrar_interaccion_panel" && l.args.p_evento === "inicio_categoria");
  assert.equal(inicioRpc.length, 1);
  assert.equal(inicioRpc[0]?.args.p_categoria, "ropa");
  assert.equal(generalInicio.length, 3);
  assert.equal(generalInicio[0]?.args.p_evento_id, inicioRpc[0]?.args.p_evento_id);
});

test("Enlaces externos dentro de data-sin-interacciones (dueño) no se registran", async () => {
  const esc = await montarEscenario("/vendedor/tienda");
  const chipDueno = new esc.Nodo({ "data-interaccion-control": "abrir_enlace_externo" }, ["control"], true);
  const chipVisitante = new esc.Nodo({ "data-interaccion-control": "abrir_enlace_externo" }, ["control"], false);
  esc.oyentes.get("click")?.({ type: "click", button: 0, target: chipDueno, isTrusted: true });
  esc.oyentes.get("click")?.({ type: "click", button: 0, target: chipVisitante, isTrusted: true });
  await esc.drenar();
  assert.equal(esc.llamadas.filter(l => l.args.p_evento === "tienda:abrir_enlace_externo").length, 1);
});
