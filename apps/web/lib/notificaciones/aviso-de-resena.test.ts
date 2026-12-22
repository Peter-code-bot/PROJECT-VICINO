/**
 * Tocar «Nueva reseña» abre una pantalla donde esa persona encuentra la reseña.
 *
 * El aviso le llega a quien la recibe, venda o no. Llevaba siempre a /seller/reviews, y a
 * quien no vende esa ruta lo manda al alta de vendedor. Ademas, ese panel solo enseña las
 * reseñas de los clientes: la que un vendedor recibe por algo que compro esta en su perfil.
 *
 * Se monta la pagina de avisos real con su lista real, se toca el aviso y se mira la ruta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../pruebas/cargar-real";

const YO = "00000000-0000-4000-8000-00000000000a";
const AVISO = {
  id: "aviso-1", tipo: "review_reminder", titulo: "Nueva reseña", mensaje: "", leida: false, created_at: null,
  data: { review_id: "r1", sale_id: "v1" },
};

type Respuesta = { data: unknown; error: { code: string } | null };
interface Nodo { type?: unknown; key?: string | null; props?: Record<string, unknown> }

/** El elemento con esa clave. Pinta la lista de avisos al pasar por ella. */
function buscar(nodo: unknown, clave: string): Nodo | undefined {
  if (Array.isArray(nodo)) {
    for (const hijo of nodo) {
      const encontrado = buscar(hijo, clave);
      if (encontrado) return encontrado;
    }
    return undefined;
  }
  const { type, key, props } = (nodo ?? {}) as Nodo;
  if (!props) return undefined;
  if (key === clave) return nodo as Nodo;
  return buscar(typeof type === "function" && "notifications" in props ? type(props) : props.children, clave);
}

async function tocarElAviso(perfil: Respuesta, lado?: string): Promise<{ rutas: string[]; filtros: string[] }> {
  const recibido = lado ? { ...AVISO, data: { ...AVISO.data, review_type: lado } } : AVISO;
  const rutas: string[] = [];
  const filtros: string[] = [];
  const tabla = (nombre: string) => {
    const respuesta = Promise.resolve(nombre === "profiles" ? perfil : { data: [recibido], error: null });
    const consulta: unknown = new Proxy({}, {
      get: (_objetivo, clave) =>
        clave === "then"
          ? respuesta.then.bind(respuesta)
          : (...args: unknown[]) => {
              if (clave === "eq") filtros.push([nombre, ...args].join(" "));
              return consulta;
            },
    });
    return consulta;
  };
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>(
    "app/(marketplace)/notificaciones/page.tsx",
    {
      aislarEntrada: { reales: ["./notification-list"] },
      stubs: {
        react: { useState: (inicial: unknown) => [inicial, () => {}], useEffect: () => {} },
        "next/navigation": { redirect: () => assert.fail("hay sesion"), useRouter: () => ({ push: (ruta: string) => rutas.push(ruta) }) },
        "@/lib/supabase/server": {
          createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: YO } } }) }, from: tabla }),
        },
        "@sentry/nextjs": { captureException: () => assert.fail("la lista si se pudo leer") },
        "@vicino/shared": { formatRelativeTime: () => "" },
        "@/hooks/use-optimistic-mutation": { useOptimisticMutation: () => ({ mutate: async () => {}, isPending: false }) },
        "@/components/layout/notification-unread-provider": { useNotificationUnread: () => ({}) },
        "./actions": { markAsRead: () => {}, markAllAsRead: () => {} },
      },
    },
  );
  const aviso = buscar(await Pagina(), AVISO.id);
  assert.ok(aviso, "el aviso no sale en la lista");
  (aviso.props?.onClick as () => void)();
  return { rutas, filtros };
}

test("quien no vende abre sus reseñas en el perfil, no el alta de vendedor", async () => {
  const respuestas: Respuesta[] = [
    { data: { es_vendedor: false }, error: null },
    { data: { es_vendedor: null }, error: null },
    // No se pudo saber: el perfil lo abre cualquiera.
    { data: null, error: { code: "57014" } },
  ];
  for (const respuesta of respuestas) {
    assert.deepEqual((await tocarElAviso(respuesta)).rutas, ["/perfil?tab=reviews"]);
  }
});

test("quien vende la abre en su panel, que es donde puede responderla", async () => {
  const { rutas, filtros } = await tocarElAviso({ data: { es_vendedor: true }, error: null });
  assert.deepEqual(rutas, ["/seller/reviews"]);
  assert.ok(filtros.includes(`profiles id ${YO}`), "si vende o no se lee de la propia cuenta");
});

test("la que recibe un vendedor por algo que compró abre su perfil: en su panel no está", async () => {
  const vende = { data: { es_vendedor: true }, error: null };
  assert.deepEqual((await tocarElAviso(vende, "seller_to_buyer")).rutas, ["/perfil?tab=reviews"]);
  assert.deepEqual((await tocarElAviso(vende, "buyer_to_seller")).rutas, ["/seller/reviews"]);
});

test("quien dejó de vender abre en su perfil las que recibió como vendedor", async () => {
  const yaNoVende = { data: { es_vendedor: false }, error: null };
  assert.deepEqual((await tocarElAviso(yaNoVende, "buyer_to_seller")).rutas, ["/perfil?tab=reviews"]);
});

test("ese enlace del perfil abre la pestaña Reseñas y no la de Productos", async () => {
  const { ProfileTabs } = await cargarReal<{ ProfileTabs: ComponentType<Record<string, unknown>> }>(
    "app/(marketplace)/perfil/profile-tabs.tsx",
    {
      aislarEntrada: { reales: [] },
      stubs: {
        react: await import("react"),
        "next/navigation": {
          usePathname: () => "/perfil", useRouter: () => ({}), useSearchParams: () => new URLSearchParams("tab=reviews"),
        },
        "@/components/layout/session-data-provider": { useSessionUI: (_clave: string, inicial: unknown) => [inicial, () => {}] },
        "@/lib/utils": { cn: () => "" },
      },
    },
  );
  const html = renderToStaticMarkup(createElement(ProfileTabs, {
    products: [], reviewsAsSeller: [], reviewsAsBuyer: [], isVendedor: false,
    productsPanel: "LOS PRODUCTOS", reviewsPanel: "LAS RESENAS",
  }));
  assert.match(html, /<div>LAS RESENAS<\/div>/);
  assert.match(html, /<div hidden="">LOS PRODUCTOS<\/div>/);
});
