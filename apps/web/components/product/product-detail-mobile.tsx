"use client";


import { useSearchParams } from "next/navigation";
import { PriceDisplay } from "@/components/shared/price-display";
import { priceFallbackLabel } from "@/lib/price-mode";
import { AppointmentButton } from "./appointment-button";
import { CuandoAtiende } from "./cuando-atiende";
import { ProductCoupons, ProductReviews } from "./product-extras";
import { DescriptionBlock } from "./description-block";
import { GalleryTopBar } from "./gallery-top-bar";
import { ListingStatusBanner } from "./listing-status-banner";
import { LocationBanner } from "./location-banner";
import { MetaRow } from "./meta-row";
import { PaymentChips } from "./payment-chips";
import { PreviewBanner } from "./preview-banner";
import { ProductGalleryCarousel } from "./product-gallery-carousel";
import { SellerCardMini } from "./seller-card-mini";
import { SpecRow } from "./spec-row";
import { StickyCta } from "./sticky-cta";
import { TrustCallout } from "./trust-callout";
import type { ProductDetailData } from "./types";

interface ProductDetailMobileProps extends ProductDetailData {
  className?: string;
}

export function ProductDetailMobile({
  purchaseIntentKey,
  product,
  seller,
  reviews,
  coupons,
  extras,
  user,
  isFavorite,
  isOwner,
  sePuedeCompartir,
  deliveryLabel,
  categoryName,
}: ProductDetailMobileProps) {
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


  return (
    <div className="flex flex-col bg-bg pb-[calc(env(safe-area-inset-bottom)+8rem)]">
      {/* Debajo del header movil, que es sticky (layout de marketplace). */}
      <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-30 flex flex-col md:top-0">
        <ListingStatusBanner isOwner={isOwner} estatus={product.estatus} />
        <PreviewBanner isOwner={isOwner} />
        {/* Los controles de la galeria cuelgan de esta franja fija (alto 0):
            al cargar caen justo sobre la foto y, al hacer scroll, se quedan
            bajo el header en vez de irse con ella, como en la app iOS. */}
        <div className="relative h-0">
          <GalleryTopBar
            productId={product.id}
            productTitle={product.titulo}
            isFavorite={isFavorite}
            isOwner={effectiveIsOwner}
            estatus={product.estatus ?? ""}
            tipo={product.tipo}
            sePuedeCompartir={sePuedeCompartir}
          />
        </div>
      </div>

      <div className="relative">
        <ProductGalleryCarousel
          images={images}
          title={product.titulo}
          savedSizes={product.gallery_sizes}
          productId={product.id}
        />
      </div>

      <div className="flex flex-col gap-5 px-4 py-5">
        <div>
          <MetaRow
            categoria={product.categoria}
            categoryName={categoryName}
            ubicacion={product.ubicacion}
          />
        </div>

        <div>
          <div className="flex flex-col gap-4">
            <h1 className="break-words font-display text-[26px] font-semibold leading-tight text-fg">
              {product.titulo}
            </h1>
            <div className="flex flex-wrap items-center gap-2">
              <PriceDisplay
                amount={product.precio}
                unidad={product.unidad_precio}
                fallback={priceFallbackLabel(product.modo_precio)}
                size="lg"
                className="text-3xl"
              />
              {/* Con palabras y no con el listón: aquí la flecha de regresar va en esa misma esquina de la foto y lo tapaba. */}
              {product.precio_negociable && (
                <span className="rounded-full bg-brand-tint px-3 py-1 text-sm font-semibold text-brand-texto">Negociable</span>
              )}
            </div>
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
            precision={product.location_precision} decimales={product.location_decimales} revision={product.location_revision} layout="mobile" />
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

        <CuandoAtiende product={product} />

        {canShowAppointment ? (
          <div>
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
                appointment_days: product.appointment_days,
              }}
            />
          </div>
        ) : null}

        <div>
          <ProductReviews key={product.id} extras={extras} reviews={reviews} seller={seller} currentUserId={user?.id ?? null} productId={product.id} />
        </div>
      </div>

      <StickyCta
        purchaseIntentKey={purchaseIntentKey}
        productId={product.id}
        sellerId={seller.id}
        isOwner={isOwner}
        hasSession={!!user}
        estatus={product.estatus}
        tipo={product.tipo}
      />

    </div>
  );
}
