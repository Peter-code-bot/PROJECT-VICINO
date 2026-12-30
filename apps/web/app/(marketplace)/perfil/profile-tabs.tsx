"use client";

import { publicProfileName } from "@vicino/shared";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import Image from "next/image";
import { useSessionUI } from "@/components/layout/session-data-provider";
import { cn } from "@/lib/utils";
import { FotoPublicacion } from "@/components/product/foto-publicacion";
import { FotosDeResena } from "@/components/shared/fotos-de-resena";
import { RatingStars } from "@/components/shared/rating-stars";
import { ReviewProductLink } from "@/components/shared/review-product-link";
import { formatDate, primaryCategorySlug } from "@vicino/shared";
import { Grid3X3, Star, GripVertical, Check, X, Loader2, EyeOff, PackageX, Hourglass } from "lucide-react";
import { priceFallbackLabel } from "@/lib/price-mode";
import { precioConUnidad } from "@/lib/precio/unidad-del-precio";
import { ReportMenuButton } from "@/components/moderation/report-menu-button";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import {
  DndContext,
  closestCenter,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  rectSortingStrategy,
  arrayMove,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { toast } from "sonner";
import { avisarError } from "@/lib/avisar-error";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import { conTope } from "@/lib/auth/con-tope";
import { updateProductsOrder } from "./actions";
import { posterUrl } from "@/lib/video-thumbnail";
import { inicialDeNombre } from "@/lib/perfil/inicial-de-nombre";
import { cortarTexto } from "@/lib/cortar-texto";
import { useInfiniteCursor } from "@/hooks/use-infinite-cursor";
import { cargarMasResenas } from "@/lib/perfil/cargar-mas-resenas";
import { RESENAS_POR_PAGINA, type CursorDeResena, type LadoDeResena, type MasResenas } from "@/lib/perfil/resenas";

// --- Subcomponente SortableProductCard ---
// F10: p type derived from ProfileTabsProps["products"] element so the
// shape stays single-sourced with the parent's typed prop (no `any`).
type SortableProduct = ProfileTabsProps["products"][number];

/** Las que nadie mas ve: sin esta marca salen igual que las demas. */
const MARCAS: Record<string, { texto: string; Icono: typeof EyeOff }> = {
  pausado: { texto: "Publicación oculta", Icono: EyeOff },
  agotado: { texto: "Publicación agotada", Icono: PackageX },
};
const EN_REVISION = { texto: "Publicación en revisión", Icono: Hourglass };

const marcaDe = (p: SortableProduct) => (p.is_hidden ? EN_REVISION : MARCAS[p.estatus ?? ""]);
const precioDe = (p: SortableProduct) => precioConUnidad(p.precio, p.unidad_precio, "corta") ?? priceFallbackLabel(p.modo_precio);

function SortableProductCard({ p, isEditing }: { p: SortableProduct; isEditing: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: p.id });
  const marca = marcaDe(p);
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 50 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "relative aspect-square bg-card dark:bg-neutral-800 overflow-hidden rounded-lg group",
        isEditing && !isDragging && "animate-jiggle",
        isDragging && "shadow-xl scale-105 opacity-80"
      )}
      {...(isEditing ? attributes : {})}
      {...(isEditing ? listeners : {})}
    >
      <FotoPublicacion
        src={p.imagen_principal && posterUrl(p.imagen_principal)}
        alt={p.titulo}
        fill
        className={cn("object-cover transition-opacity", !isEditing && "group-hover:opacity-80")}
        sizes="33vw"
        draggable={false}
        hueco={
          <div className="flex h-full w-full flex-col justify-end gap-1 break-words p-2">
            <span className="line-clamp-2 shrink-0 font-heading text-xs font-bold leading-tight text-[color:var(--fg)]">{p.titulo}</span>
            <span className="text-xs font-semibold leading-tight text-[color:var(--fg-muted)]">{precioDe(p)}</span>
          </div>
        }
      />
      
      {!isEditing && p.imagen_principal && (
        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center pointer-events-none">
          <span className="text-white font-heading font-bold text-sm">
            {precioDe(p)}
          </span>
        </div>
      )}

      {marca && (
        <div
          className="absolute left-1.5 top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-[#1E222E] text-white shadow-sm"
          title={marca.texto}
          aria-label={marca.texto}
        >
          <marca.Icono className="h-3.5 w-3.5 text-white" />
        </div>
      )}

      {isEditing && (
        <div className="absolute inset-0 bg-black/10 flex items-center justify-center">
          <div className="h-8 w-8 rounded-full bg-white/80 flex items-center justify-center shadow-sm backdrop-blur-sm">
            <GripVertical className="w-5 h-5 text-[color:var(--fg)]" />
          </div>
        </div>
      )}
    </div>
  );
}
// -----------------------------------------

export interface ProfileTabsProps {
  // MP#08 #5c-4: product_categories embed opcional (unknown) que llega de
  // perfil/page.tsx y vendedor/[id]/page.tsx. Tipo `unknown` espeja la
  // imprecision de supabase-js para nested embeds; el consumo eventual
  // (5c-4-bis cuando se diseñe el overlay sobre SortableProductCard) pasara
  // por normalizeCardCategories. Render visual diferido a 5c-4-bis.
  products: Array<{
    id: string;
    titulo: string;
    precio: number | null;
    modo_precio?: string | null;
    unidad_precio?: string | null;
    imagen_principal: string | null;
    categoria: string;
    // slug, estatus y ventas_count admiten nulo en products_services. slug es
    // el unico con consecuencia visible: sin el no hay URL de detalle, asi que
    // la tarjeta se pinta sin envolver en Link (ver el map de abajo).
    slug: string | null;
    estatus: string | null;
    /** En revisión: por ahora solo la ve su dueño. En una tienda ajena no llega. */
    is_hidden?: boolean;
    ventas_count: number | null;
    product_categories?: unknown;
  }>;
  reviewsAsSeller: Array<{
    id: string;
    rating: number;
    comentario: string | null;
    fotos?: string[] | null;
    respuesta?: string | null;
    // created_at admite nulo (tiene DEFAULT now(), asi que en la practica nunca
    // lo es, pero el tipo no puede afirmar lo que la base no garantiza). Nulo
    // se pinta como nada: `new Date(null)` es la epoca, o sea que sin el guard
    // saldria un "1 ene 1970" con toda la pinta de fecha buena.
    created_at: string | null;
    review_type: string;
    reviewer_id?: string;
    profiles: { nombre: string; foto: string | null } | { nombre: string; foto: string | null }[] | null;
    products_services:
      | { id: string; titulo: string; categoria: string; slug: string | null; imagen_principal: string | null; product_categories?: unknown }
      | { id: string; titulo: string; categoria: string; slug: string | null; imagen_principal: string | null; product_categories?: unknown }[]
      | null;
  }>;
  reviewsAsBuyer: Array<{
    id: string;
    rating: number;
    comentario: string | null;
    fotos?: string[] | null;
    respuesta?: string | null;
    created_at: string | null;
    review_type: string;
    reviewer_id?: string;
    profiles: { nombre: string; foto: string | null } | { nombre: string; foto: string | null }[] | null;
    products_services:
      | { id: string; titulo: string; categoria: string; slug: string | null; imagen_principal: string | null; product_categories?: unknown }
      | { id: string; titulo: string; categoria: string; slug: string | null; imagen_principal: string | null; product_categories?: unknown }[]
      | null;
  }>;
  /** De quien son las reseñas, cuantas hay y donde sigue cada lista. Sin esto no se ofrece «Ver más». */
  masResenas?: MasResenas;
  isVendedor: boolean;
  /** Id del usuario autenticado. Se usa para esconder el botón "Reportar" en
   *  reseñas escritas por el propio usuario. */
  currentUserId?: string | null;
}

/** Las que hay, y no solo las que ya se cargaron. */
export function cuantasResenas({ reviewsAsSeller, reviewsAsBuyer, masResenas }: Pick<ProfileTabsProps, "reviewsAsSeller" | "reviewsAsBuyer" | "masResenas">) {
  return masResenas?.total ?? reviewsAsSeller.length + reviewsAsBuyer.length;
}

export function ProfileTabs({ products, reviewsAsSeller, reviewsAsBuyer, masResenas, isVendedor, currentUserId,
  productsPanel, reviewsPanel, reviewCount = cuantasResenas({ reviewsAsSeller, reviewsAsBuyer, masResenas }),
}: ProfileTabsProps & { productsPanel?: ReactNode; reviewsPanel?: ReactNode; reviewCount?: ReactNode }) {
  const profilePath = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const [rememberedTab, setTab] = useSessionUI<"products" | "reviews">(`profile-tab:${profilePath}:${currentUserId ?? "guest"}`, "products");
  // El retorno de una publicacion debe mostrar la cuadricula aunque la
  // sesion recuerde Reseñas. Solo el perfil propio acepta esta intencion.
  const requestedTab = profilePath === "/perfil" ? searchParams.get("tab") : null;
  const tab = requestedTab === "products" || requestedTab === "reviews" ? requestedTab : rememberedTab;

  function selectTab(next: "products" | "reviews") {
    setTab(next);
    if (requestedTab === "products" || requestedTab === "reviews") {
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", next);
      router.replace(`${profilePath}?${params.toString()}`, { scroll: false });
    }
  }
  return <div>
      {/* Tab bar */}
      <div className="mb-4 flex shadow-[inset_0_-1px_0_0_var(--border)]">
        <button
          onClick={() => selectTab("products")}
          className={cn(
            "-mb-px flex flex-1 items-center justify-center gap-2 border-b-2 py-3 text-sm font-semibold transition-colors",
            tab === "products"
              ? "border-[color:var(--fg)] text-[color:var(--fg)]"
              : "border-transparent text-[color:var(--fg-muted)] hover:text-[color:var(--fg)]"
          )}
        >
          <Grid3X3 className="w-4 h-4" />
          Productos
        </button>
        <button
          onClick={() => selectTab("reviews")}
          className={cn(
            "-mb-px flex flex-1 items-center justify-center gap-2 border-b-2 py-3 text-sm font-semibold transition-colors",
            tab === "reviews"
              ? "border-[color:var(--fg)] text-[color:var(--fg)]"
              : "border-transparent text-[color:var(--fg-muted)] hover:text-[color:var(--fg)]"
          )}
        >
          <Star className="w-4 h-4" />
          Reseñas {reviewCount !== null && <>({reviewCount})</>}
        </button>
      </div>

    <div hidden={tab !== "products"}>{productsPanel ?? <ProfileProducts products={products} isVendedor={isVendedor} />}</div>
    <div hidden={tab !== "reviews"}>{reviewsPanel ?? <ProfileReviews reviewsAsSeller={reviewsAsSeller} reviewsAsBuyer={reviewsAsBuyer} masResenas={masResenas} currentUserId={currentUserId} />}</div>
  </div>;
}

export function ProfileProducts({ products, isVendedor }: Pick<ProfileTabsProps, "products" | "isVendedor">) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const isEditing = searchParams.get("edit") === "products" && isVendedor;
  const [isSaving, setIsSaving] = useState(false);

  const [localProducts, setLocalProducts] = useState(products);

  const [previousProducts, setPreviousProducts] = useState(products);
  if (previousProducts !== products) {
    setPreviousProducts(products);
    if (!isEditing) setLocalProducts(products);
  }


  // El aviso y las tarjetas quedan debajo de todo el perfil, con la barra de abajo encima: se llega ya a la vista.
  const avisoRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isEditing) avisoRef.current?.scrollIntoView({ block: "start" });
  }, [isEditing]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } })
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      setLocalProducts((items) => {
        const oldIndex = items.findIndex((i) => i.id === active.id);
        const newIndex = items.findIndex((i) => i.id === over.id);
        return arrayMove(items, oldIndex, newIndex);
      });
    }
  };

  const handleSaveOrder = async () => {
    setIsSaving(true);
    const updates = localProducts.map((p, index) => ({ id: p.id, sort_order: index }));
    let res: Awaited<ReturnType<typeof updateProductsOrder>>;
    try {
      res = await conTope(updateProductsOrder(updates));
    } catch (error) {
      avisarError(avisoDeCorte(error, "No pudimos confirmar si se guardó el orden. Revisa tu conexión y vuelve a tocar «Guardar»."));
      return;
    } finally {
      setIsSaving(false);
    }
    if (res?.error) {
      // Salir de edición aquí dejaba el orden arrastrado pintado en pantalla sin
      // haberse guardado: localProducts es estado local y no se re-sincroniza
      // con la prop, así que el vendedor se iba convencido de que quedó y al
      // recargar volvía el orden viejo. Nos quedamos en edición: su arreglo
      // sigue en pantalla y reintentar es un toque.
      toast.error(res.error);
      return;
    }
    router.push(pathname, { scroll: false });
  };

  const handleCancelEdit = () => {
    setLocalProducts(products); // revert
    router.push(pathname, { scroll: false });
  };

  return (
        <div className="relative">
          {/* Edit Banner */}
          {isEditing && (
            <div ref={avisoRef} className="scroll-mt-[calc(var(--cabecera-alto)+1rem)] mb-4 rounded-xl bg-[color:var(--sidebar-bg)] border border-[color:var(--border)] p-3 flex flex-col sm:flex-row items-center justify-between gap-3 animate-fade-in-up">
              <span className="text-sm font-semibold text-[color:var(--fg)]">
                Estás editando tus productos, ordénalos a tu gusto.
              </span>
              <div className="flex gap-2 w-full sm:w-auto">
                <button
                  onClick={handleCancelEdit}
                  disabled={isSaving}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold bg-transparent border border-[color:var(--border)] text-[color:var(--fg)] hover:bg-[color:var(--bg-elev-2)] disabled:opacity-50"
                >
                  <X className="w-3.5 h-3.5" />
                  Cancelar
                </button>
                <button
                  onClick={handleSaveOrder}
                  disabled={isSaving}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold bg-[color:var(--fg)] text-[color:var(--bg)] shadow-sm hover:opacity-90 disabled:opacity-50"
                >
                  {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  Guardar
                </button>
              </div>
            </div>
          )}

          {localProducts.length > 0 ? (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext items={localProducts.map((p) => p.id)} strategy={rectSortingStrategy}>
                <div 
                  className="grid grid-cols-3 gap-1.5"
                  {...(isEditing ? { "data-no-page-swipe": "true" } : {})}
                >
                  {localProducts.map((p) => (
                    // Sin slug no hay pagina de detalle: la tarjeta se pinta
                    // igual pero sin envolver, en vez de enlazar a /categoria/null.
                    isEditing || !p.slug ? (
                      <SortableProductCard key={p.id} p={p} isEditing={isEditing} />
                    ) : (
                      <Link
                        key={p.id}
                        href={`/${primaryCategorySlug(p.product_categories) ?? p.categoria}/${p.slug}`}
                        data-interaccion="tienda_abrir_ficha"
                        data-interaccion-publicacion={p.id}
                        aria-label={[p.titulo, precioDe(p), marcaDe(p)?.texto].filter(Boolean).join(", ")}
                        className="block" // Wrapped Link so layout matches
                      >
                        <SortableProductCard p={p} isEditing={false} />
                      </Link>
                    )
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          ) : (
            <div className="py-12 text-center">
              <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl product-card-custom">
                <span className="text-2xl">📦</span>
              </div>
              <p className="text-sm text-[color:var(--fg-muted)]">Sin publicaciones</p>
              {isVendedor && (
                <Link
                  href="/vender?from=/perfil"
                  className="mt-3 inline-block text-sm font-semibold text-[color:var(--fg)] hover:opacity-80"
                >
                  Hacer mi primera publicación →
                </Link>
              )}
            </div>
          )}
        </div>
  );
}

export function ProfileReviews({ reviewsAsSeller, reviewsAsBuyer, masResenas, currentUserId }: Pick<ProfileTabsProps, "reviewsAsSeller" | "reviewsAsBuyer" | "masResenas" | "currentUserId">) {
  if (reviewsAsSeller.length + reviewsAsBuyer.length === 0) {
    return (
      <div className="py-12 text-center">
        <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl product-card-custom">
          <Star className="h-6 w-6 text-[color:var(--fg)]" />
        </div>
        <p className="text-sm text-[color:var(--fg-muted)]">Sin reseñas aún</p>
      </div>
    );
  }
  const grupo = (lado: LadoDeResena, resenas: Resena[], siguiente: CursorDeResena | null | undefined) => resenas.length > 0 && (
    <GrupoDeResenas
      // Si cambia la primera pagina (llego una nueva, se oculto otra), la lista empieza de cero.
      key={`${lado}:${resenas.map(({ id }) => id).join()}`}
      lado={lado}
      resenas={resenas}
      persona={masResenas?.persona ?? ""}
      siguiente={siguiente ?? null}
      currentUserId={currentUserId}
    />
  );
  return (
    <div className="space-y-3">
      {grupo("buyer_to_seller", reviewsAsSeller, masResenas?.comoVendedor)}
      {grupo("seller_to_buyer", reviewsAsBuyer, masResenas?.comoComprador)}
    </div>
  );
}

type Resena = ProfileTabsProps["reviewsAsSeller"][number];

export function GrupoDeResenas({ lado, resenas, persona, siguiente, currentUserId }: {
  lado: LadoDeResena; resenas: Resena[]; persona: string; siguiente: CursorDeResena | null; currentUserId?: string | null;
}) {
  const [accion] = useState(() => cargarMasResenas(persona, lado));
  const { items, hasMore, isLoading, error, loadMore } = useInfiniteCursor<Resena, CursorDeResena>({
    action: accion, initialItems: resenas, initialCursor: siguiente, limit: RESENAS_POR_PAGINA, getKey: idDeResena,
  });
  return (
    <>
      {items.map((r) => <TarjetaDeResena key={r.id} r={r} currentUserId={currentUserId} />)}
      {error && <p role="alert" className="text-center text-sm text-[color:var(--fg-muted)]">{error}</p>}
      {hasMore && (
        <div className="flex justify-center pb-2">
          <button
            type="button"
            onClick={loadMore}
            disabled={isLoading}
            aria-label={`${error ? "Reintentar: ver" : "Ver"} más reseñas como ${lado === "buyer_to_seller" ? "vendedor" : "comprador"}`}
            className="inline-flex h-11 items-center gap-2 rounded-full bg-[color:var(--card-2)] px-5 text-sm font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:bg-[color:var(--border)]/20 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]"
          >
            {isLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {error ? "Reintentar" : "Ver más"}
          </button>
        </div>
      )}
    </>
  );
}

const idDeResena = ({ id }: Resena) => id;

export function TarjetaDeResena({ r, currentUserId }: { r: Resena; currentUserId?: string | null }) {
  const reviewer = Array.isArray(r.profiles) ? r.profiles[0] : r.profiles;
  const reviewedProduct = Array.isArray(r.products_services)
    ? r.products_services[0]
    : r.products_services;
  const isOwnReview = currentUserId != null && r.reviewer_id === currentUserId;
  return (
    <div
      className="space-y-2 rounded-xl bg-[color:var(--sidebar-bg)] p-4"
    >
      <div className="flex items-center gap-2">
        <div className="h-7 w-7 shrink-0 overflow-hidden rounded-full bg-[color:var(--bg-elev-2)] shadow-[inset_0_0_0_1px_var(--border)]">
          {reviewer?.foto ? (
            <Image src={reviewer.foto} alt="" width={28} height={28} className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-xs font-bold text-[color:var(--fg-muted)]">
              {inicialDeNombre(publicProfileName(reviewer))}
            </div>
          )}
        </div>
        <span className="min-w-0 truncate text-sm font-semibold text-[color:var(--fg)]">{publicProfileName(reviewer, "Usuario")}</span>
        <RatingStars rating={r.rating} size="sm" />
        <span className="ml-auto text-xs text-[color:var(--fg-dim)]">{r.created_at ? formatDate(r.created_at) : null}</span>
        {currentUserId && !isOwnReview && (
          <ReportMenuButton
            targetType="review"
            targetId={r.id}
            targetLabel={r.comentario ? cortarTexto(r.comentario, 60) : `Reseña de ${publicProfileName(reviewer, "usuario")}`}
            iconSize={14}
            ariaLabel="Reportar reseña"
          />
        )}
      </div>
      {r.comentario && (
        <p className="break-words text-sm text-[color:var(--fg-muted)]">{r.comentario}</p>
      )}
      <FotosDeResena fotos={r.fotos} />
      {r.respuesta && (
        <div className="rounded-lg bg-[color:var(--card-2)] p-3 text-sm">
          <p className="mb-1 text-xs font-medium text-brand-texto">
            {r.review_type === "buyer_to_seller" ? "Respuesta del vendedor" : "Respuesta"}
          </p>
          <p className="whitespace-pre-line break-words text-[color:var(--fg-muted)]">{r.respuesta}</p>
        </div>
      )}
      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="shrink-0 text-[10px] uppercase tracking-wide text-[color:var(--fg-dim)]">
          {r.review_type === "buyer_to_seller" ? "Como vendedor" : "Como comprador"}
        </span>
        <ReviewProductLink product={reviewedProduct ?? null} />
      </div>
    </div>
  );
}
