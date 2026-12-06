import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const ID = "11111111-1111-4111-8111-111111111111";

test("visible chat entry invokes intent once across StrictMode and repeated visibility events", async () => {
  const hooks: { effect?: () => (() => void); visible?: () => void } = {};
  const requestRef = { current: null };
  let visibilityState = "hidden";
  const calls: unknown[] = [];
  const destinations: string[] = [];
  let finish: (value: { chatId: string }) => void = () => {};
  const pending = new Promise<{ chatId: string }>((resolve) => { finish = resolve; });
  const component = await cargarReal<{ ChatEntry: (props: object) => unknown }>("app/(marketplace)/chat/chat-entry.tsx", {
    stubs: {
      react: {
        useEffect: (fn: () => (() => void)) => { hooks.effect = fn; },
        useRef: () => requestRef,
        useState: () => [false, () => {}],
      },
      "next/navigation": { useRouter: () => ({ replace: (url: string) => { destinations.push(url); } }) },
      "next/link": { default: () => null },
      "./actions": { iniciarConversacion: (input: unknown) => { calls.push(input); return pending; } },
    },
    globales: { document: {
      get visibilityState() { return visibilityState; },
      addEventListener: (_: string, fn: () => void) => { hooks.visible = fn; },
      removeEventListener: () => {},
    } },
  });
  const props = { sellerId: ID, productId: ID, intent: "buy", purchaseKey: ID };
  component.ChatEntry(props); assert.ok(hooks.effect);
  const firstCleanup = hooks.effect();
  assert.equal(calls.length, 0); // hidden/pre-rendered document
  visibilityState = "visible"; assert.ok(hooks.visible); hooks.visible();
  assert.equal(calls.length, 1);
  firstCleanup(); // React development remount
  component.ChatEntry(props); assert.ok(hooks.effect); const cleanup = hooks.effect();
  assert.equal(calls.length, 1);
  assert.ok(hooks.visible); hooks.visible();
  assert.equal(calls.length, 1);
  finish({ chatId: ID }); await pending; await Promise.resolve();
  assert.deepEqual(destinations, [`/chat/${ID}`]);
  assert.deepEqual(calls, [{ sellerId: ID, productId: ID, intencion: "compra", clave: ID }]);
  cleanup();
});
