import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../pruebas/cargar-real";

type Modulo = typeof import("../../app/(marketplace)/chat/[id]/chat-window");
type Props = Parameters<Modulo["ChatWindow"]>[0];
type Enviar = (chatId: string, texto: string) => Promise<object>;

const nada = () => {};
const PROPS: Props = {
  chatId: "c1",
  currentUserId: "u1",
  isBuyer: true,
  otherUser: null,
  product: null,
  productRevision: 0,
  initialMessages: [],
  initialSaleConfirmations: [],
  deletedAt: null,
};

/**
 * La pantalla del chat con su envio real y memoria entre una vuelta y otra: lo que
 * se guarda al escribir, al enviar o al fallar se ve la siguiente vez que se pinta.
 */
async function abrirChat(enviar: Enviar) {
  const memoria: unknown[] = [];
  let turno = 0;
  const recordar = (crear: () => unknown) => {
    const n = turno++;
    if (!(n in memoria)) memoria[n] = crear();
    return n;
  };
  const valorDe = (v: unknown, previo?: unknown) => (typeof v === "function" ? v(previo) : v);
  const { ChatWindow } = await cargarReal<Modulo>("app/(marketplace)/chat/[id]/chat-window.tsx", {
    stubs: {
      react: {
        useState: (inicial: unknown) => {
          const n = recordar(() => valorDe(inicial));
          return [memoria[n], (v: unknown) => { memoria[n] = valorDe(v, memoria[n]); }];
        },
        useRef: (inicial: unknown) => memoria[recordar(() => ({ current: inicial }))],
        useMemo: (crear: () => unknown) => crear(),
        useCallback: (fn: unknown) => fn,
        useEffect: nada,
        useLayoutEffect: nada,
        useTransition: () => [false, (fn: () => unknown) => void fn()],
      },
      "../actions": { sendMessage: enviar, getMessagesBefore: nada },
      "@/hooks/use-infinite-cursor": { useInfiniteCursor: () => ({ items: [], appendLive: nada, removeItem: nada, setItems: nada, loadMore: nada }) },
      "@/hooks/use-deferred-sales": { useDeferredSales: () => ({ sales: [], status: "ready", updateLive: nada, applySnapshot: nada, failed: false }) },
      "@/hooks/use-chat-operations": { useChatOperations: () => ({ operations: [], history: [], nextCursor: null, refresh: nada }) },
      "@/hooks/use-pagos-de-operaciones": { usePagosDeOperaciones: () => ({ refrescar: nada }) },
      "@/lib/supabase/client": { createClient: () => ({ storage: { from: () => ({ remove: async () => ({}) }) } }) },
      "@/lib/chat/attachments": {
        CHAT_BUCKET: "chat",
        leerAdjuntos: () => [],
        subirAdjuntos: async (_cliente: unknown, _chat: unknown, _cuenta: unknown, fotos: File[]) => fotos.map((f) => ({ path: f.name })),
      },
      "./photo-tray": { PhotoPickerButton: nada, PhotoTray: nada, admitirFotos: (_ya: File[], nuevas: File[]) => ({ fotos: nuevas, aviso: "" }) },
    },
    aislarEntrada: { reales: ["@/hooks/use-optimistic-mutation", "@/lib/chat/sin-texto-del-fallo", "@/lib/utils"] },
  });
  const pintar = () => {
    turno = 0;
    return ChatWindow(PROPS);
  };
  const campo = () => buscarElementos(pintar(), "input")[0]?.props as { value: string; onChange: (e: object) => void };
  return {
    escribir: (value: string) => campo().onChange({ target: { value } }),
    elegir: (fotos: File[]) => (buscarPorProp(pintar(), "vidrio", true).find((p) => p.onElegir)?.onElegir as (f: File[]) => void)(fotos),
    enviar: () => (buscarElementos(pintar(), "form")[0]?.props?.onSubmit as (e: object) => void)({ preventDefault: nada }),
    ver: () => ({ campo: campo().value, fotos: (buscarPorProp(pintar(), "ocupado", false)[0]?.fotos as File[]).length }),
  };
}

const TEXTO = "Hola, ¿todavía lo tienes? Paso por él hoy.";
const FOTO = new File(["x"], "foto.jpg");
const asentar = () => new Promise((listo) => setTimeout(listo, 5));
const rechazado: Enviar = async () => ({ error: "Demasiados mensajes" });
const sinRed: Enviar = async () => {
  throw new TypeError("Failed to fetch");
};

for (const [caso, fallar] of [["el servidor lo rechaza", rechazado], ["se corta la red", sinRed]] as const) {
  test(`si un mensaje de solo texto no sale, vuelve al campo: ${caso}`, async () => {
    const chat = await abrirChat(fallar);
    chat.escribir(TEXTO);
    chat.enviar();
    assert.equal(chat.ver().campo, "", "el campo se vacia al enviar");
    await asentar();
    assert.deepEqual(chat.ver(), { campo: TEXTO, fotos: 0 });
  });
}

test("si el mensaje no sale y ya se estaba escribiendo otro, no se pierde ninguno", async () => {
  const chat = await abrirChat(rechazado);
  chat.escribir(TEXTO);
  chat.enviar();
  chat.escribir("¿Aceptas transferencia?");
  await asentar();
  assert.equal(chat.ver().campo, `${TEXTO} ¿Aceptas transferencia?`);
});

test("si no sale un mensaje con foto, vuelven la foto y el texto", async () => {
  const chat = await abrirChat(rechazado);
  chat.elegir([FOTO]);
  chat.escribir(TEXTO);
  chat.enviar();
  await asentar();
  assert.deepEqual(chat.ver(), { campo: TEXTO, fotos: 1 });
});

test("si no sale una foto sola, lo que ya se estaba escribiendo se queda", async () => {
  const chat = await abrirChat(rechazado);
  chat.elegir([FOTO]);
  chat.enviar();
  chat.escribir(TEXTO);
  await asentar();
  assert.deepEqual(chat.ver(), { campo: TEXTO, fotos: 1 });
});

test("si el mensaje sale, el campo queda vacio", async () => {
  const chat = await abrirChat(async () => ({ data: { id: "m1" } }));
  chat.escribir(TEXTO);
  chat.enviar();
  await asentar();
  assert.deepEqual(chat.ver(), { campo: "", fotos: 0 });
});
