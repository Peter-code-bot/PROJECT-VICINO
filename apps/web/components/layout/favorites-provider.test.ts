/** El corazón de cada publicación cuando no se pudo leer qué hay en favoritos: manda lo que sepa la pantalla. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type OpcionesSupabaseFalso } from "../../lib/pruebas/supabase-falso";

const ANA = "00000000-0000-4000-8000-00000000000a";
const CAIDA = { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null } };
type Favoritos = ReturnType<typeof import("./favorites-provider").useFavorites>;

/** El marco de la app: con qué arranca el proveedor de favoritos y qué se reporta. */
async function marco(errores: OpcionesSupabaseFalso["errores"] = {}) {
  const FavoritesProvider = () => null;
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({
    usuario: { id: ANA },
    tablas: { favorites: [{ producto_id: "p1", usuario_id: ANA }], user_roles: [], notifications: [] },
    errores,
    rpc: {
      avisos_legales_pendientes: () => ({ status: 200, body: [] }),
      mi_perfil: () => ({ status: 200, body: [{ nombre: "Ana", has_seen_onboarding: true }] }),
      mis_chats_sin_leer: () => ({ status: 200, body: [{ chats: 0, mensajes: 0 }] }),
    },
  });
  const { default: Marco } = await cargarReal<{ default: (p: { children: null }) => Promise<unknown> }>("app/(marketplace)/layout.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "next/headers": { cookies: async () => ({ get: () => undefined }), headers: async () => new Headers({ "x-vicino-legal-confirmed": ANA }) },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/components/layout/favorites-provider": { FavoritesProvider },
    },
    aislarEntrada: { reales: ["react", "@vicino/shared", "@/lib/navigation/rutas-legales", "@/lib/auth/confirmacion-legal", "@/lib/chat/nucleos/no-leidos"] },
  });
  const [proveedor] = buscarElementos(await Marco({ children: null }), FavoritesProvider);
  return {
    ids: proveedor?.props?.initialIds,
    reportes: sentry.captureException.llamadas.map(([, contexto]) => (contexto as { tags: { query: string } }).tags.query),
  };
}

test("el marco distingue «no guarda nada» de «no se pudo leer», y reporta lo que falle", async () => {
  assert.deepEqual(await marco(), { ids: ["p1"], reportes: [] });
  assert.deepEqual(await marco({ favorites: CAIDA }), { ids: null, reportes: ["favorites"] });
  assert.deepEqual(await marco({ user_roles: CAIDA, notifications: CAIDA }), { ids: ["p1"], reportes: ["user_roles", "notifications"] });
});

async function proveedor(props: { initialIds: string[] | null; children: null }) {
  const pintor = pintorDeCliente();
  const { FavoritesProvider } = await cargarReal<{ FavoritesProvider: (p: typeof props) => unknown }>("components/layout/favorites-provider.tsx", {
    stubs: {
      react: {
        ...pintor.react,
        createContext: () => ({ Provider: "proveedor" }),
        useCallback: (funcion: unknown) => funcion,
        useMemo: (crear: () => unknown) => crear(),
      },
    },
  });
  const pintado = pintor.montar(FavoritesProvider, props);
  return () => {
    pintado.arbol(); // Lo que cambia al pintar se ve en la siguiente.
    return (buscarElementos(pintado.arbol(), "proveedor")[0]?.props as { value: Favoritos }).value;
  };
}

test("sin la lista, cada corazón se queda con lo que diga su pantalla, y cuando llega manda ella", async () => {
  const props: { initialIds: string[] | null; children: null } = { initialIds: null, children: null };
  const favoritos = await proveedor(props);
  assert.equal(favoritos().ready, false);
  props.initialIds = ["p1"];
  assert.deepEqual([favoritos().ready, favoritos().has("p1"), favoritos().has("p2")], [true, true, false]);
  favoritos().setFavorite("p2", true);
  assert.equal(favoritos().has("p2"), true);
});

test("quien no guarda nada sí tiene lista: vacía", async () => {
  const favoritos = await proveedor({ initialIds: [], children: null });
  assert.deepEqual([favoritos().ready, favoritos().has("p1")], [true, false]);
});
