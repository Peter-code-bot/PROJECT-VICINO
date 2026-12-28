import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { cargarReal } from "../lib/pruebas/cargar-real";

type Hook = typeof import("./use-chat-unread-count");
interface Canal {
  escucha: Record<string, string>;
  cambio: () => void;
  estado: (estado: string) => void;
}

const YO = "00000000-0000-4000-8000-00000000000a";
const COMPRADOR = `chat-unread-buyer:${YO}`;
const WHATSAPP = `chat-unread-whatsapp:${YO}`;
const esperar = (ms: number) => new Promise((listo) => setTimeout(listo, ms));

/** El hook y el gestor de canales reales; solo Supabase, React y la ruta del conteo son dobles. */
async function montar(bandera: string, redes = "0") {
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP = bandera;
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_META = redes;
  const canales = new Map<string, Canal>();
  const estados: { count: number; pending: boolean }[] = [];
  const ventana = new EventTarget();
  let conteos = 0;
  let desmontar = () => {};
  const supabase = {
    getChannels: () => [],
    removeChannel: async () => "ok",
    realtime: { accessTokenValue: "pase", disconnect: () => {} },
    channel: (nombre: string) => {
      const datos: Canal = { escucha: {}, cambio: () => {}, estado: () => {} };
      canales.set(nombre, datos);
      const canal = {
        on: (_tipo: string, escucha: Record<string, string>, cambio: () => void) => {
          Object.assign(datos, { escucha, cambio });
          return canal;
        },
        subscribe: (estado: (estado: string) => void) => {
          datos.estado = estado;
          return canal;
        },
      };
      return canal;
    },
  };
  const { useChatUnreadCount: contar } = await cargarReal<Hook>("hooks/use-chat-unread-count.ts", {
    stubs: {
      react: {
        useState: (inicial: unknown) => [inicial, (v: unknown) => estados.push(typeof v === "function" ? v(inicial) : v)],
        useRef: (current: unknown) => ({ current }),
        useCallback: (fn: unknown) => fn,
        useEffect: (efecto: () => () => void) => { desmontar = efecto(); },
      },
      "@/lib/supabase/client": { createClient: () => supabase },
      "@/lib/session-events": { invalidateSessionData: () => {} },
      "@/lib/net/segundo-plano": {
        enSegundoPlano: () => async () => {
          conteos++;
          return { count: 4, userId: YO, error: null };
        },
      },
    },
    globales: { window: ventana },
  });
  contar(YO, 0);
  await esperar(20);
  return { canales, estados, ventana, conteos: () => conteos, desmontar: () => desmontar() };
}

test("un mensaje de WhatsApp, o leerlo, vuelve a contar los no leidos; conectarse, tambien", async () => {
  const f = await montar("1");
  const canal = f.canales.get(WHATSAPP);
  assert.equal(canal?.escucha.table, "conversaciones_whatsapp");
  assert.equal(canal?.escucha.filter, `negocio_id=eq.${YO}`);
  canal?.estado("SUBSCRIBED");
  await esperar(350);
  assert.equal(f.conteos(), 1);
  canal?.cambio();
  await esperar(350);
  assert.equal(f.conteos(), 2);
  assert.deepEqual(f.estados.at(-1), { userId: YO, count: 4, pending: false });
});

test("si el canal de WhatsApp falla, el globo del chat sigue como estaba", async () => {
  const f = await montar("1");
  f.canales.get(WHATSAPP)?.estado("CHANNEL_ERROR");
  assert.equal(f.estados.length, 0);
  f.canales.get(COMPRADOR)?.estado("CHANNEL_ERROR");
  assert.equal(f.estados.at(-1)?.pending, true, "el del chat si lo deja pendiente");
});

test("los de Instagram y Messenger se escuchan aparte, y un fallo suyo tampoco deja el globo pendiente", async () => {
  const f = await montar("0", "1");
  const canal = [...f.canales.values()].find((c) => c.escucha.table === "conversaciones_meta");
  assert.equal(canal?.escucha.filter, `negocio_id=eq.${YO}`);
  canal?.estado("CHANNEL_ERROR");
  assert.equal(f.estados.length, 0);
  canal?.cambio();
  await esperar(350);
  assert.equal(f.conteos(), 1);
});

test("si alguien dice que cambio todo, se vuelve a contar; si dice que cambio, no: ese aviso sale de aqui", async () => {
  const f = await montar("1");
  f.canales.get(WHATSAPP)?.estado("SUBSCRIBED");
  await esperar(350);
  const avisar = async (detail?: string) => {
    f.ventana.dispatchEvent(new CustomEvent("vicino:data-invalidated", { detail }));
    await esperar(350);
    return f.conteos();
  };
  assert.deepEqual([f.conteos(), await avisar("/api/session/chats"), await avisar()], [1, 1, 2]);
  f.desmontar();
  assert.equal(getEventListeners(f.ventana, "vicino:data-invalidated").length, 0, "al salir ya no escucha");
});

test("con la bandeja apagada solo se escuchan los chats", async () => {
  const f = await montar("0");
  assert.deepEqual([...f.canales.keys()], [COMPRADOR, `chat-unread-seller:${YO}`]);
});
