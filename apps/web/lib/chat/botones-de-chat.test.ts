/**
 * Los botones de la app que abren una conversación.
 *
 * Cada uno se pinta de verdad y se toca: si deja de anotar el toque, quien lo
 * use verá una pregunta de más antes de llegar a su chat.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../pruebas/cargar-real";

const VENDEDOR = "11111111-1111-4111-8111-111111111111";
const COMPRADOR = "22222222-2222-4222-8222-222222222222";
const FICHA = "33333333-3333-4333-8333-333333333333";
const CLAVE = "44444444-4444-4444-8444-444444444444";

const ESCRIBIR = `/chat?seller=${VENDEDOR}`;
const PREGUNTAR = `/chat?seller=${VENDEDOR}&product=${FICHA}`;
const COMPRAR = `/chat?seller=${VENDEDOR}&product=${FICHA}&intent=buy&k=${CLAVE}`;

const ficha = (estatus: string) => ({
  purchaseIntentKey: CLAVE, productId: FICHA, sellerId: VENDEDOR, isOwner: false, hasSession: true, estatus,
  product: { id: FICHA, estatus }, seller: { id: VENDEDOR }, user: { id: COMPRADOR },
});

const BOTONES: { archivo: string; componente: string; props: object; enlaces: string[] }[] = [
  { archivo: "components/product/sticky-cta.tsx", componente: "StickyCta", props: ficha("disponible"), enlaces: [PREGUNTAR, COMPRAR] },
  { archivo: "components/product/sticky-cta.tsx", componente: "StickyCta", props: ficha("pausado"), enlaces: [PREGUNTAR] },
  { archivo: "components/product/product-detail-desktop.tsx", componente: "ProductDetailDesktop", props: ficha("disponible"), enlaces: [COMPRAR, PREGUNTAR] },
  { archivo: "components/product/product-detail-desktop.tsx", componente: "ProductDetailDesktop", props: ficha("pausado"), enlaces: [PREGUNTAR] },
  {
    archivo: "components/home/store-post.tsx", componente: "StorePost", enlaces: [PREGUNTAR],
    props: { id: FICHA, storeId: VENDEDOR, href: null, store: "Panadería", letter: "P", tier: "nuevo", cat: "", when: "", title: "", price: 1, rating: 0, count: 0, imgLabel: "" },
  },
  {
    archivo: "components/comunidades/post-card.tsx", componente: "PostCard", enlaces: [ESCRIBIR],
    props: { currentUserId: COMPRADOR, post: { id: FICHA, community_id: FICHA, author_id: VENDEDOR, author_nombre: "Lupe", cuerpo: "Hola", created_at: "2026-12-21T12:00:00Z", imagenes: [], likes_count: 0, comentarios_count: 0 } },
  },
  {
    archivo: "app/(marketplace)/perfil/profile-header.tsx", componente: "ProfileHeader", enlaces: [ESCRIBIR],
    props: { isPublic: true, currentUserId: COMPRADOR, productCount: 0, profile: { id: VENDEDOR, nombre: "Lupe", es_vendedor: true } },
  },
  {
    archivo: "components/solicitudes/offers-list.tsx", componente: "OffersList", enlaces: [ESCRIBIR],
    props: { requestId: FICHA, requestTitle: "Busco una bici", isOwner: true, isOpen: true, userHasOffer: false, userId: COMPRADOR, responses: [{ id: FICHA, seller_id: VENDEDOR, message_offer: "Lo tengo", price_offer: null, linked_product_id: null, created_at: null, profiles: { nombre: "Lupe", avatar_url: null, average_rating: null, reviews_count: null } }] },
  },
  { archivo: "components/appointments/escribir-button.tsx", componente: "EscribirButton", props: { personaId: VENDEDOR }, enlaces: [ESCRIBIR] },
];

for (const { archivo, componente, props, enlaces } of BOTONES) {
  test(`${componente}: ${enlaces.length} enlace(s) que abren el chat sin preguntar, toque o clic central`, async () => {
    const datos = new Map<string, string>();
    const globales = { localStorage: {
      getItem: (clave: string) => datos.get(clave) ?? null,
      setItem: (clave: string, valor: string) => { datos.set(clave, valor); },
      removeItem: (clave: string) => { datos.delete(clave); },
    } };
    const Link = () => null;
    const modulo = await cargarReal<Record<string, (props: object) => unknown>>(archivo, {
      globales,
      aislarEntrada: { reales: ["@/lib/chat/entrada-chat", "@/lib/comunidades/media", "@/lib/cortar-texto", "@/lib/perfil/confianza", "@/lib/utils", "@vicino/shared"] },
      stubs: {
        react: {
          useState: (inicial: unknown) => [inicial, () => {}],
          useEffect: () => {},
          useMemo: (calcular: () => unknown) => calcular(),
          useRef: (inicial: unknown) => ({ current: inicial }),
        },
        "next/link": { default: Link },
        "@/components/auth/auth-link": { default: Link },
        "next/navigation": { usePathname: () => "/ficha", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) },
        "@/hooks/use-optimistic-mutation": { useOptimisticMutation: () => ({ isPending: false, mutate: () => {} }) },
      },
    });
    const { tomarToque } = await cargarReal<typeof import("./entrada-chat")>("lib/chat/entrada-chat.ts", { globales });
    const Componente = modulo[componente];
    assert.ok(Componente);
    const alChat = buscarElementos(Componente(props), Link).filter(({ props }) => String(props?.href).startsWith("/chat?seller="));
    assert.deepEqual(alChat.map(({ props }) => props?.href), enlaces);

    for (const { props } of alChat) {
      assert.equal(props?.prefetch, false);
      const destino = new URL(String(props?.href), "https://vicino.invalid").searchParams;
      const entrada = {
        sellerId: destino.get("seller") ?? "",
        productId: destino.get("product") ?? undefined,
        clave: destino.get("k") ?? undefined,
      };
      const { onClick, onAuxClick } = props ?? {};
      assert.ok(typeof onClick === "function" && typeof onAuxClick === "function");
      assert.equal(tomarToque(entrada), false);
      onClick();
      assert.equal(tomarToque(entrada), true);
      onAuxClick({ button: 1, currentTarget: { pathname: "/chat" } });
      assert.equal(tomarToque(entrada), true);
    }
  });
}
