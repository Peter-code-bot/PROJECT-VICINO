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
