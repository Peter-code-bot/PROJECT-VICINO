/**
 * Un botón de la app puede abrir un chat con un texto ya escrito en la caja. Lo manda la
 * persona, no la app, y el texto no viaja en la dirección ni se guarda en el teléfono.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarPorProp, cargarReal } from "../pruebas/cargar-real";
import { textoDe } from "../pruebas/pintar-cliente";

const QUIEN_OFERTA = "11111111-1111-4111-8111-111111111111";
const YO = "22222222-2222-4222-8222-222222222222";
const CHAT = "77777777-7777-4777-8777-777777777777";

const oferta = (cambios: object) => ({
  id: "o1", seller_id: QUIEN_OFERTA, message_offer: "Te la llevo hoy", price_offer: null, linked_product_id: null, created_at: null,
  profiles: { nombre: "Lupe", avatar_url: null, average_rating: null, reviews_count: null }, ...cambios,
});

/** Una pestaña: los módulos que recuerdan el toque y el borrador son los mismos en todas sus pantallas. */
async function pestana() {
  const guardado = new Map<string, string>();
  const globales = {
    window: {},
    document: { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} },
    localStorage: {
      getItem: (clave: string) => guardado.get(clave) ?? null,
      setItem: (clave: string, valor: string) => { guardado.set(clave, valor); },
      removeItem: (clave: string) => { guardado.delete(clave); },
    },
  };
  const entrada = await cargarReal<typeof import("./entrada-chat")>("lib/chat/entrada-chat.ts", { globales });
  const vista = await cargarReal<typeof import("./view-state")>("lib/chat/view-state.ts", { globales });
  const react = {
    useState: (inicial: unknown) => [inicial, () => {}],
    useRef: (inicial: unknown) => ({ current: inicial }),
    useEffect: (efecto: () => unknown) => void efecto(),
  };
  const deLaPestana = { react, "@/lib/chat/entrada-chat": entrada, "@/lib/chat/view-state": vista };
  const { OffersList } = await cargarReal<{ OffersList: (props: object) => unknown }>("components/solicitudes/offers-list.tsx", {
    globales, stubs: { ...deLaPestana, "next/navigation": { useRouter: () => ({}) } },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/cortar-texto"] },
  });
  const destinos: string[] = [];
  const { ChatEntry } = await cargarReal<{ ChatEntry: (props: object) => unknown }>("app/(marketplace)/chat/chat-entry.tsx", {
    globales,
    stubs: {
      ...deLaPestana,
      "next/navigation": { useRouter: () => ({ replace: (url: string) => { destinos.push(url); } }) },
      "./actions": { iniciarConversacion: async () => ({ chatId: CHAT }) },
      "./confirmar-entrada": { ConfirmarEntrada: () => null },
    },
  });
  const botones = (cambios: object = {}, solicitud: object = {}) => buscarPorProp(OffersList({
    requestId: "s1", requestTitle: "Busco una bici", responses: [oferta(cambios)], isOwner: true, isOpen: true, userHasOffer: false, userId: YO, ...solicitud,
  }), "data-interaccion-control", "aceptar_y_chatear");
  return {
    entrada, vista, guardado, destinos, botones,
    /** El botón de la oferta, como lo ve quien publicó la solicitud. */
    boton: (cambios?: object, solicitud?: object) => {
      const [enlace] = botones(cambios, solicitud);
      assert.ok(enlace, "la oferta tiene su botón");
      return enlace as unknown as { href: string; onClick: () => void; children: unknown; className: string };
    },
    /** Entra a la conversación y devuelve lo que la caja tendrá escrito. */
    entrar: async () => {
      ChatEntry({ sellerId: QUIEN_OFERTA, userId: YO });
      await new Promise((listo) => setImmediate(listo));
      return vista.readChatViewState(YO, CHAT)?.draft;
    },
  };
}

test("«Escribirle» abre el chat con la solicitud y la oferta ya escritas en la caja", async () => {
  const { boton, entrar, destinos, guardado } = await pestana();
  const { href, onClick, children } = boton({ price_offer: 1250 });
  assert.equal(textoDe(children).trim(), "Escribirle");
  assert.equal(href, `/chat?seller=${QUIEN_OFERTA}`, "el texto no va en la dirección");
  onClick();
  assert.doesNotMatch([...guardado.values()].join(), /bici/, "ni se guarda en el teléfono");
  assert.equal(await entrar(), "Hola, vi tu oferta de $1,250 MXN en mi solicitud «Busco una bici» y me interesa.");
  assert.deepEqual(destinos, [`/chat/${CHAT}`]);
});

test("«Escribirle» le sale a quien publicó la solicitud, también ya cerrada, y a nadie más", async () => {
  const { boton, botones } = await pestana();
  assert.equal(boton({}, { isOpen: false }).href, `/chat?seller=${QUIEN_OFERTA}`);
  assert.deepEqual(botones({}, { isOwner: false }), []);
});

test("sin precio, la oferta se nombra por lo que dice, en una línea y recortado", async () => {
  const { boton, entrar } = await pestana();
  boton({ message_offer: `Tengo una\nrodada 26 ${"muy cuidada ".repeat(80)}` }).onClick();
  const texto = await entrar();
  assert.match(String(texto), /^Hola, vi tu oferta «Tengo una rodada 26 .*…» en mi solicitud «Busco una bici» y me interesa\.$/);
  assert.ok(String(texto).length < 200);
});

test("el texto es de ese toque: otro botón hacia la misma persona abre la caja vacía", async () => {
  const { boton, entrada, entrar } = await pestana();
  boton().onClick();
  entrada.enlaceAlChat({ vendedorId: QUIEN_OFERTA }).onClick();
  assert.equal(await entrar(), undefined);
});

test("lo que ya estaba a medias en ese chat no se pisa", async () => {
  const { boton, vista, entrar } = await pestana();
  vista.saveChatViewState(YO, CHAT, { draft: "¿A qué hora", view: { expanded: ["v1"], scrollTop: 40, historyOpen: false, history: { ids: [], cursor: null } } });
  boton().onClick();
  assert.equal(await entrar(), "¿A qué hora");
  assert.equal(vista.readChatViewState(YO, CHAT)?.view?.scrollTop, 40);
});
