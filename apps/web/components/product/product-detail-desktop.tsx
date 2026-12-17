"use client";

import Link from "@/components/auth/auth-link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { BotonRegresar } from "@/components/ui/boton-regresar";

import { Edit3, Eye, MessageCircle, ShoppingBag } from "lucide-react";
import { FavoriteButton } from "@/components/shared/favorite-button";
import { PriceDisplay } from "@/components/shared/price-display";
import { ReportMenuButton } from "@/components/moderation/report-menu-button";
import { priceFallbackLabel } from "@/lib/price-mode";
import { registrarToqueCompra } from "@/lib/atribucion/compra-panel-captura";
import { AppointmentButton } from "./appointment-button";
import { ProductCoupons, ProductReviews } from "./product-extras";
import { DescriptionBlock } from "./description-block";
import { ListingStatusBanner } from "./listing-status-banner";
import { LocationBanner } from "./location-banner";
import { MetaRow } from "./meta-row";
import { NegociablePill } from "./negociable-pill";
import { PaymentChips } from "./payment-chips";
import { PreviewBanner } from "./preview-banner";
import { ProductGallery } from "./product-gallery";
import { SellerCardMini } from "./seller-card-mini";
import { SpecRow } from "./spec-row";
import { TrustCallout } from "./trust-callout";
import type { ProductDetailData } from "./types";

interface ProductDetailDesktopProps extends ProductDetailData {
  className?: string;
}

export function ProductDetailDesktop({
  purchaseIntentKey,
  product,
  seller,
  reviews,
  coupons,
  extras,
  user,
  isFavorite,
  isOwner,
  deliveryLabel,
  categoryName,
}: ProductDetailDesktopProps) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const isVisitorPreview = searchParams.get("preview") === "visitor";
  const effectiveIsOwner = isOwner && !isVisitorPreview;


  const images =
    product.galeria_imagenes && product.galeria_imagenes.length > 0
      ? product.galeria_imagenes
      : product.imagen_principal
        ? [product.imagen_principal]
        : [];


  const canShowAppointment =
    !!product.allow_appointments && !!user && !effectiveIsOwner && product.estatus === "disponible";


  const previewUrl = `${pathname}?preview=visitor`;
  // `next`, no `redirect`: ver la nota en sticky-cta.tsx. Nadie leia
  // ?redirect=, asi que el comprador perdia el producto al iniciar sesion.
  const loginRedirect = `/login?next=${encodeURIComponent(pathname)}`;
  // `k` es la clave de idempotencia que nace en el Server Component de la
  // ficha y que este detalle comparte con el de movil (StickyCta): pulsar aqui
  // o alli produce UN solo aviso, no dos. Un enlace sin `k` —uno viejo, o uno
  // truncado al reenviarlo— abre la conversacion pero no afirma una compra.
  const buyHref = `/chat?seller=${seller.id}&product=${product.id}&intent=buy&k=${purchaseIntentKey}`;
  const contactHref = `/chat?seller=${seller.id}&product=${product.id}`;

  return (
    <div className="flex flex-col gap-10">
      {effectiveIsOwner && searchParams.get("from") === "publication" && (
        <BotonRegresar aria-label="Volver a Mi perfil" onClick={() => router.replace("/perfil?tab=products")} />
      )}
      <div className="sticky top-0 z-30 flex flex-col">
        <ListingStatusBanner isOwner={isOwner} estatus={product.estatus} />
        <PreviewBanner isOwner={isOwner} />
      </div>

      <div className="grid grid-cols-1 gap-10 px-4 md:px-0 lg:grid-cols-[1.1fr_1fr]">
        <div className="relative overflow-hidden rounded-[var(--r-lg)]">
          <ProductGallery
            images={images}
            title={product.titulo}
            isOwner={effectiveIsOwner}
            productId={product.id}
            savedSizes={product.gallery_sizes}
          />
          {product.precio_negociable && <NegociablePill />}
        </div>

        <div className="flex flex-col gap-5 lg:sticky lg:top-24 lg:self-start">
          <div>
            <MetaRow
              categoria={product.categoria}
              categoryName={categoryName}
              ubicacion={product.ubicacion}
              sellerLat={seller.ubicacion_lat ?? null}
              sellerLng={seller.ubicacion_lng ?? null}
            />
          </div>

          <div>
            <div className="flex items-start gap-2">
              <h1 className="flex-1 font-display text-3xl font-semibold leading-tight text-fg">
                {product.titulo}
              </h1>
              {user && !effectiveIsOwner ? (
                <ReportMenuButton
                  targetType="listing"
                  targetId={product.id}
                  targetLabel={product.titulo}
                  ariaLabel="Reportar este producto"
                />
              ) : null}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <PriceDisplay
                amount={product.precio}
                fallback={priceFallbackLabel(product.modo_precio)}
                size="lg"
                className="text-4xl"
              />
            </div>
          </div>

          <div>
            <SpecRow
              estado={product.estado}
              color={product.color}
              deliveryLabel={deliveryLabel}
              createdAt={product.created_at}
              tipo={product.tipo}
            />
          </div>

          <div>
            <SellerCardMini seller={seller} />
          </div>

          <div>
            <LocationBanner ubicacion={product.ubicacion} productId={product.id} version={product.updated_at} available={product.location_map_available ?? false}
            precision={product.location_precision} decimales={product.location_decimales} revision={product.location_revision} layout="desktop" />
          </div>

          {product.descripcion?.trim() ? (
            <div>
              <DescriptionBlock descripcion={product.descripcion} />
            </div>
          ) : null}

          <div>
            <PaymentChips
              metodosPagoAceptados={seller.metodos_pago_aceptados ?? null}
            />
          </div>

          <div>
            <TrustCallout />
          </div>

          <div>
            <ProductCoupons extras={extras} coupons={coupons} />
          </div>

          <div>
            <div className="flex flex-col gap-2 pt-2">
              {effectiveIsOwner ? (
                <>
                  <Link
                    href={previewUrl}
                    className="inline-flex items-center justify-center gap-2 rounded-2xl bg-card-2 px-4 py-4 text-base font-semibold text-fg shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:bg-card"
                  >
                    <Eye className="h-5 w-5" />
                    Ver como visitante
                  </Link>
                  <Link
                    href={`/vender/${product.id}/editar`}
                    className="inline-flex items-center justify-center gap-2 rounded-2xl bg-brand px-4 py-4 text-base font-semibold text-white transition-transform active:scale-95"
                  >
                    <Edit3 className="h-5 w-5" />
                    Editar producto
                  </Link>
                </>
              ) : product.estatus && product.estatus !== "disponible" ? (
                <>
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    className="inline-flex items-center justify-center gap-2 rounded-2xl bg-muted px-4 py-4 text-base font-semibold text-muted-foreground cursor-not-allowed opacity-80"
                  >
                    <ShoppingBag className="h-5 w-5" />
                    {product.estatus === "pausado" ? "Publicación pausada" : "No disponible"}
                  </button>
                  <div className="flex gap-2">
                    {user ? (
                      <Link
                        href={contactHref}
                        data-interaccion-control="mensaje"
                        data-interaccion-publicacion={product.id}
                        prefetch={false}
                        className="inline-flex flex-1 items-center justify-center gap-2 rounded-2xl bg-card-2 px-4 py-3 text-sm font-semibold text-brand-hi shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] transition-colors hover:bg-brand-tint"
                      >
                        <MessageCircle className="h-4 w-4" />
                        Contactar Vendedor
                      </Link>
                    ) : (
                      <Link
                        href={loginRedirect}
                        className="inline-flex flex-1 items-center justify-center gap-2 rounded-2xl bg-card-2 px-4 py-3 text-sm font-semibold text-fg transition-colors hover:bg-card"
                      >
                        <MessageCircle className="h-4 w-4" />
                        Inicia sesión para contactar
                      </Link>
                    )}
                    <FavoriteButton
                      productId={product.id}
                      initialFavorite={isFavorite}
                    />
                  </div>
                </>
              ) : !user ? (
                <Link
                  href={loginRedirect}
                  className="inline-flex items-center justify-center gap-2 rounded-2xl bg-brand px-4 py-4 text-base font-semibold text-white transition-transform active:scale-95"
                >
                  <ShoppingBag className="h-5 w-5" />
                  Quiero comprarlo
                </Link>
              ) : (
                <>
                  <Link
                    href={buyHref}
                    data-interaccion-control="comprar"
                    data-interaccion-publicacion={product.id}
                    onClick={() => { if (!isOwner) void registrarToqueCompra(product.id, purchaseIntentKey); }}
                    onAuxClick={(event) => {
                      if (event.button === 1 && !isOwner && event.currentTarget.pathname === "/chat") {
                        void registrarToqueCompra(product.id, purchaseIntentKey);
                      }
                    }}
                    // Esa URL abre la conversacion Y registra la intencion de
                    // compra al renderizarse en el servidor: una precarga
                    // jamas debe ejecutarla.
                    prefetch={false}
                    className="inline-flex items-center justify-center gap-2 rounded-2xl bg-brand px-4 py-4 text-base font-semibold text-white transition-transform active:scale-95"
                  >
                    <ShoppingBag className="h-5 w-5" />
                    Quiero comprarlo
                  </Link>
                  {canShowAppointment ? (
                    <AppointmentButton
                      product={{
                        id: product.id,
                        titulo: product.titulo,
                        creador_id: product.creador_id,
                        appointment_start_time:
                          product.appointment_start_time ?? "09:00",
                        appointment_end_time:
                          product.appointment_end_time ?? "18:00",
                        appointment_duration_minutes:
                          product.appointment_duration_minutes ?? 60,
                      }}
                    />
                  ) : null}
                  <div className="flex gap-2">
                    <Link
                      href={contactHref}
                      data-interaccion-control="mensaje"
                      data-interaccion-publicacion={product.id}
                      // Esa URL abre una conversacion al renderizarse en el
                      // servidor: una precarga jamas debe ejecutarla.
                      prefetch={false}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-2xl bg-card-2 px-4 py-3 text-sm font-semibold text-brand-hi shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] transition-colors hover:bg-brand-tint"
                    >
                      <MessageCircle className="h-4 w-4" />
                      Contactar Vendedor
                    </Link>
                    <FavoriteButton
                      productId={product.id}
                      initialFavorite={isFavorite}
                      size="lg"
                      variant="standalone"
                      className="h-12 w-12 rounded-2xl bg-card-2 shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="px-4 md:px-0">
        <ProductReviews key={product.id} extras={extras} reviews={reviews} seller={seller} currentUserId={user?.id ?? null} productId={product.id} side="right" />
      </div>

    </div>
  );
}
