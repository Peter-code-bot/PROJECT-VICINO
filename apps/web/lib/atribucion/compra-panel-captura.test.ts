import assert from "node:assert/strict";
import test from "node:test";
import { claveCompra, chatEntryDestination } from "./chat-entry";
import { buscarElementos, cargarReal } from "../pruebas/cargar-real";

const CHAT = "11111111-1111-4111-8111-111111111111";
const CLAVE = "22222222-2222-4222-8222-222222222222";
const FICHA = "33333333-3333-4333-8333-333333333333";

test("solo una entrada de compra válida y lista añade la clave al destino", () => {
  assert.equal(chatEntryDestination(CHAT, FICHA, "buy", CLAVE), `/chat/${CHAT}`);
  assert.equal(chatEntryDestination(CHAT, FICHA, "buy", CLAVE, true), `/chat/${CHAT}?k=${CLAVE}`);
  assert.equal(chatEntryDestination(CHAT, FICHA, undefined, CLAVE, true), `/chat/${CHAT}?consultaProducto=${FICHA}`);
  assert.equal(chatEntryDestination(CHAT, FICHA, "buy", "malformada", true), `/chat/${CHAT}?consultaProducto=${FICHA}&sinIntencion=1`);
  assert.equal(claveCompra([CLAVE, CLAVE]), null);
});

async function captura(habilitado: boolean, bloqueado = false) {
  let now = 0;
  let falla = false;
  const calls: [string, object][] = [];
  const storage = new Map<string, string>();
  const carga = () => cargarReal<typeof import("./compra-panel-captura")>("lib/atribucion/compra-panel-captura.ts", {
    globales: {
      Date: { now: () => now },
      process: { env: { NEXT_PUBLIC_VICINO_COMPRA_PANEL_ENABLED: String(habilitado) } },
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (bloqueado) throw Error("Storage bloqueado");
          storage.set(key, value);
        },
        removeItem: (key: string) => storage.delete(key),
      },
    },
    stubs: { "@/lib/supabase/client": { createClient: () => ({
      rpc: (name: string, args: object) => ({
        abortSignal: async (signal: AbortSignal) => {
          assert.equal(signal.aborted, false);
          calls.push([name, args]);
          if (falla) throw Error("Sin conexión");
          return { data: true, error: null };
        },
      }),
    }) } },
  });
  return { api: await carga(), recargar: carga, calls, storage,
    expirar: () => { now += 5 * 60_000 + 1; },
    setFalla: (value: boolean) => { falla = value; },
  };
}

test("flag apagado o clave inválida sin RPC; toque válido comparte clave con apertura", async () => {
  const apagada = await captura(false);
  assert.equal(apagada.api.prepararAperturaCompra(CHAT, CLAVE), false);
  await apagada.api.registrarAperturaCompra(CHAT, CLAVE);
  await apagada.api.registrarToqueCompra(FICHA, CLAVE);
  assert.deepEqual(apagada.calls, []);
  const { api, calls } = await captura(true);
  await api.registrarToqueCompra(FICHA, "");
  await api.registrarToqueCompra(FICHA, CLAVE);
  assert.deepEqual(calls, [["registrar_toque_compra_panel", { p_clave: CLAVE, p_producto_id: FICHA }]]);
});

test("ambos botones autenticados capturan la misma clave y los enlaces de invitado o contacto conservan su navegación", async () => {
  const calls: unknown[][] = [];
  const Link = () => null;
  const componentes = [
    ["sticky-cta", "StickyCta"],
    ["product-detail-desktop", "ProductDetailDesktop"],
  ] as const;
  for (const [archivo, componente] of componentes) {
    const mod = await cargarReal<Record<string, (props: object) => unknown>>(`components/product/${archivo}.tsx`, {
      aislarEntrada: { reales: ["@/lib/chat/entrada-chat"] },
      stubs: {
        "@/components/auth/auth-link": { default: Link },
        "@/lib/atribucion/compra-panel-captura": { registrarToqueCompra: (...args: unknown[]) => { calls.push(args); } },
        "@/lib/price-mode": { priceFallbackLabel: () => "" },
        "next/navigation": { usePathname: () => "/ficha", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) },
      },
    });
    const render = mod[componente];
    assert.ok(render);
    const comun = { purchaseIntentKey: CLAVE, productId: FICHA, sellerId: CHAT, isOwner: false,
      product: { id: FICHA, estatus: "disponible" }, seller: { id: CHAT } };
    const enlaces = buscarElementos(render({ ...comun, hasSession: true, user: { id: CLAVE } }), Link);
    const compra = enlaces.find(({ props }) => String(props?.href).includes("intent=buy"));
    const contacto = enlaces.find(({ props }) => String(props?.href).startsWith("/chat?") && !String(props?.href).includes("intent=buy"));
    assert.ok(contacto);
    assert.equal(compra?.props?.href, `/chat?seller=${CHAT}&product=${FICHA}&intent=buy&k=${CLAVE}`);
    assert.equal(compra?.props?.prefetch, false);
    const click = compra?.props?.onClick;
    const auxClick = compra?.props?.onAuxClick;
    assert.ok(typeof click === "function");
    assert.ok(typeof auxClick === "function");
    click();
    auxClick({ button: 1, currentTarget: { pathname: "/chat" } });
    auxClick({ button: 1, currentTarget: { pathname: "/login" } });
    auxClick({ button: 2, currentTarget: { pathname: "/chat" } });
    const invitados = buscarElementos(render({ ...comun, hasSession: false, user: null }), Link);
    assert.ok(invitados.some(({ props }) => String(props?.href).startsWith("/login?next=") && !props?.onClick));
    assert.ok(invitados.every(({ props }) => !props?.onClick && !props?.onAuxClick));
  }
  assert.deepEqual(calls, Array(4).fill([FICHA, CLAVE]));
});

test("apertura exige un resultado de ChatEntry de la misma sesión y tolera reintentos", async () => {
  const { api, recargar, calls, storage, expirar, setFalla } = await captura(true);
  await api.registrarAperturaCompra(CHAT, CLAVE); // ruta directa
  assert.equal(api.prepararAperturaCompra(CHAT, CLAVE), true);
  await api.registrarAperturaCompra(FICHA, CLAVE);
  await api.registrarAperturaCompra(CHAT, FICHA);
  assert.deepEqual(calls, []);

  setFalla(true);
  await Promise.all([api.registrarAperturaCompra(CHAT, CLAVE), api.registrarAperturaCompra(CHAT, CLAVE)]);
  assert.equal(calls.length, 1);
  setFalla(false);
  const recargada = await recargar();
  await recargada.registrarAperturaCompra(CHAT, CLAVE);
  await recargada.registrarAperturaCompra(CHAT, CLAVE);
  assert.deepEqual(calls, Array(2).fill(["registrar_chat_compra_panel", { p_clave: CLAVE, p_chat_id: CHAT }]));
  assert.equal(storage.size, 0);

  recargada.prepararAperturaCompra(CHAT, CLAVE);
  expirar();
  await recargada.registrarAperturaCompra(CHAT, CLAVE);
  assert.equal(calls.length, 2);
  assert.equal(storage.size, 0);
});

test("un WebView sin almacenamiento conserva la apertura durante la navegación interna", async () => {
  const { api, calls } = await captura(true, true);
  assert.equal(api.prepararAperturaCompra(CHAT, CLAVE), true);
  await api.registrarAperturaCompra(CHAT, CLAVE);
  await api.registrarAperturaCompra(CHAT, CLAVE);
  assert.deepEqual(calls, [["registrar_chat_compra_panel", { p_clave: CLAVE, p_chat_id: CHAT }]]);
});

test("montar captura en un documento oculto no registra hasta que sea visible", async () => {
  let efecto: (() => () => void) | undefined;
  let evento: (() => void) | undefined;
  let visibilityState = "hidden";
  const calls: unknown[][] = [];
  const { CapturaCompra } = await cargarReal<typeof import("../../app/(marketplace)/chat/[id]/captura-compra")>(
    "app/(marketplace)/chat/[id]/captura-compra.tsx", {
      stubs: {
        react: { useEffect: (fn: () => () => void) => { efecto = fn; } },
        "@/lib/atribucion/compra-panel-captura": { registrarAperturaCompra: (...args: unknown[]) => { calls.push(args); } },
      },
      globales: { document: {
        get visibilityState() { return visibilityState; },
        addEventListener: (_: string, fn: () => void) => { evento = fn; },
        removeEventListener: (_: string, fn: () => void) => { assert.equal(evento, fn); evento = undefined; },
      } },
    });
  CapturaCompra({ chatId: CHAT, clave: CLAVE });
  assert.ok(efecto);
  const cleanup = efecto();
  assert.deepEqual(calls, []);
  visibilityState = "visible";
  assert.ok(evento);
  evento();
  assert.deepEqual(calls, [[CHAT, CLAVE]]);
  cleanup();
  assert.equal(evento, undefined);
});
