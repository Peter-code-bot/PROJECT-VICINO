import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { buscarPorProp, cargarReal, WEB } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION } from "../sin-lanzar";

// Lo que lee la persona cuando se corta la red cargando el muro, el chat, el
// mapa o su registro: texto nuestro, nunca el del navegador.

// Sentry le agrega el servidor al texto del navegador.
const SIN_RED = new TypeError("Failed to fetch (proyecto.supabase.co)");
const EN_INGLES = /failed|fetch|supabase/i;
/** Lo que lanza Next si la página se abrió antes de publicar otra versión. */
const DE_OTRA_VERSION = Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" });

/** El `react` del pintor, con los efectos guardados para correrlos una vez. */
function conEfectos() {
  const pintor = pintorDeCliente();
  const efectos: Array<() => unknown> = [];
  const react = { ...pintor.react, useCallback: (f: unknown) => f, useEffect: (f: () => unknown) => { efectos.push(f); } };
  return { pintor, react, correr: () => efectos.splice(0).forEach((f) => f()) };
}

const reposo = async (ms = 0) => {
  await new Promise((listo) => setTimeout(listo, ms));
  for (let i = 0; i < 5; i++) await new Promise((listo) => setImmediate(listo));
};

for (const [caso, fallo, esperado] of [
  ["sin red se dice en español", SIN_RED, "No se pudo cargar más contenido"],
  ["desde una versión anterior se pide actualizar, porque repetir no sirve", DE_OTRA_VERSION, MENSAJE_OTRA_VERSION],
  ["un aviso nuestro pasa tal cual", new Error("Tu sesión venció. Entra de nuevo."), "Tu sesión venció. Entra de nuevo."],
] as const) {
  test(`cargar mas: ${caso}`, async () => {
    const { useInfiniteCursor } = await cargarReal<typeof import("../../hooks/use-infinite-cursor")>("hooks/use-infinite-cursor.ts", {
      stubs: { react: conEfectos().react },
    });
    const lista = useInfiniteCursor<string, string>({ action: () => Promise.reject(fallo), initialItems: [], initialCursor: "a" });
    assert.deepEqual(await lista.loadMore(), { status: "failed", error: esperado });
  });
}

for (const [caso, fallo, texto, botones] of [
  ["sin red se puede reintentar", SIN_RED, "No se pudo cargar más contenido", ["Reintentar"]],
  // «Actualizar» lo pinta BotonActualizar, que aquí no se despliega.
  ["desde una versión anterior solo queda actualizar", DE_OTRA_VERSION, MENSAJE_OTRA_VERSION, []],
] as const) {
  test(`más productos en Inicio: ${caso}`, async () => {
    const { pintor, react, correr } = conEfectos();
    const useRef = pintor.react.useRef as (inicial: unknown) => unknown;
    let asomar = () => {};
    class IntersectionObserver {
      constructor(aviso: (entradas: object[]) => void) { asomar = () => aviso([{ isIntersecting: true }]); }
      observe() {}
      disconnect() {}
    }
    const { MasProductos } = await cargarReal<{ MasProductos: (props: object) => unknown }>("components/home/mas-productos.tsx", {
      stubs: {
        react: { ...react, useRef: (inicial: unknown) => useRef(inicial ?? {}) },
        "@/app/(marketplace)/actions": { getMoreFeedProducts: () => Promise.reject(fallo) },
        "@/components/product/product-card": { ProductCard: () => null },
      },
      globales: { IntersectionObserver },
    });
    const pantalla = pintor.montar(MasProductos, { initialCursor: "a" });
    pantalla.arbol();
    correr();
    asomar();
    await reposo();
    const [aviso] = buscarPorProp(pantalla.arbol(), "role", "alert");
    assert.ok(textoDe(aviso?.children).includes(texto));
    assert.equal(buscarPorProp(aviso?.children, "mensaje", texto).length, 1);
    assert.deepEqual(pantalla.botones(), botones);
  });
}

test("las operaciones del chat: sin red se dice en español", async () => {
  const { pintor, react, correr } = conEfectos();
  const { useChatOperations } = await cargarReal<{ useChatOperations: (chatId: string, ids: string[]) => { error: string | null } }>("hooks/use-chat-operations.ts", {
    stubs: {
      react,
      "@/lib/chat/leer-operaciones": { leerOperaciones: () => Promise.reject(SIN_RED) },
      "@/app/(marketplace)/chat/actions": {},
    },
    // El siguiente intento, a los 4 s, no es de esta prueba: hooks/use-chat-operations.test.ts.
    globales: { window: { addEventListener: () => undefined, removeEventListener: () => undefined }, setTimeout: () => 0 },
  });
  const pantalla = pintor.montar(() => useChatOperations("chat", []), undefined);
  pantalla.arbol();
  correr();
  await reposo();
  assert.equal((pantalla.arbol() as { error: string | null }).error, "No se pudo comprobar el estado. Reintenta.");
});

test("el mapa: sin red se dice en español", async () => {
  const { pintor, react, correr } = conEfectos();
  const { usePublicationMap } = await cargarReal<{ usePublicationMap: (consulta: unknown) => unknown }>("hooks/use-publication-map.ts", {
    stubs: { react },
    globales: { fetch: () => Promise.reject(SIN_RED) },
  });
  const pantalla = pintor.montar(() => usePublicationMap({}), undefined);
  pantalla.arbol();
  correr();
  await reposo(400);
  const visto = JSON.stringify(pantalla.arbol());
  assert.match(visto, /No pudimos actualizar el mapa\./);
  assert.doesNotMatch(visto, EN_INGLES);
});

test("el registro: elegir camino sin red se dice en español", async () => {
  const pintor = pintorDeCliente();
  const { OnboardingOptions } = await cargarReal<{ OnboardingOptions: (p: unknown) => { props: { children: { type: () => unknown } } } }>(
    "app/(onboarding)/bienvenida/onboarding-options.tsx",
    {
      aislarEntrada: { reales: ["@/lib/errores/traducir"] },
      stubs: {
        react: pintor.react,
        "next/navigation": { useRouter: () => ({ push: () => undefined }) },
        "../completar-perfil/onboarding-session": {
          OnboardingSessionProvider: () => null,
          useOnboardingSession: () => ({ ready: true, busy: false, blocked: false, finalPending: false, profile: {}, selectPath: () => Promise.reject(SIN_RED) }),
        },
      },
    },
  );
  const pantalla = pintor.montar(OnboardingOptions({ profile: {} }).props.children.type, undefined);
  const [comprar] = buscarPorProp(pantalla.arbol(), "type", "radio");
  (comprar?.onChange as () => void)();
  const { footer } = (pantalla.arbol() as { props: { footer: { props: { onContinue: () => void } } } }).props;
  footer.props.onContinue();
  await reposo();
  const visto = JSON.stringify(pantalla.arbol());
  assert.match(visto, /No pudimos guardar tu elección\. Intenta de nuevo\./);
  assert.doesNotMatch(visto, EN_INGLES);
});

/** Las pantallas con ese patron que ya se revisaron. Quitar una de aqui no hace falta. */
const REVISADOS = [
  // useOptimisticMutation les entrega el texto en español.
  "app/(marketplace)/chat/[id]/chat-window.tsx",
  "app/(marketplace)/notificaciones/notification-list.tsx",
  "app/seller/listings/listing-actions.tsx",
  "components/appointments/cancel-appointment-button.tsx",
  "components/comunidades/join-button.tsx",
  "components/comunidades/post-card.tsx",
  "components/shared/follow-button.tsx",
  "hooks/use-favorite.ts",
  "hooks/use-optimistic-mutation.ts",
  // Miran el texto para clasificarlo y pintan lo que da traducirError.
  "components/comunidades/eventos/guardar-evento.ts",
  "components/comunidades/post-composer.tsx",
  // Se queda en la consola.
  "hooks/usePushNotifications.ts",
  // Lo arregla otra rama.
  "app/(marketplace)/configuracion/delete-account-section.tsx",
];

test("ninguna otra pantalla pinta el texto de un error sin pasarlo por traducirError", () => {
  const archivos = ["app", "components", "hooks"].flatMap((carpeta) =>
    readdirSync(path.join(WEB, carpeta), { recursive: true, encoding: "utf8" }).map((f) => `${carpeta}/${f.replaceAll("\\", "/")}`),
  );
  const crudos = archivos.filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$|\/api\/|\/admin\//.test(f)).filter((f) =>
    /(\w+) instanceof Error(?:\s*&&\s*\1\.message)?\s*\?\s*\1\.message/.test(readFileSync(path.join(WEB, f), "utf8")),
  );
  assert.ok(crudos.length > 0, "el patron ya no encuentra nada: revisar la prueba");
  assert.deepEqual(crudos.filter((f) => !REVISADOS.includes(f)), []);
});
