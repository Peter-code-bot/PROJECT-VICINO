import { normalizarUrlResenasGoogle, publicProfileName } from "@vicino/shared";
import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { RatingStars } from "@/components/shared/rating-stars";
import { ReviewForm } from "./review-form";
import { ChevronLeft } from "lucide-react";
import { historialHref, parseHistorialLocation, type HistorialParams } from "@/lib/historial/navigation";
import { tituloAcordado } from "@/lib/historial/titulo-acordado";

export const metadata = {
  title: "Tu reseña",
};

// review_type es un enum de dos valores en la base, no texto libre. Se declara
// aqui como tupla para validar contra ella el parametro que llega por la URL.
const REVIEW_TYPES = ["buyer_to_seller", "seller_to_buyer"] as const;

interface Props {
  searchParams: Promise<HistorialParams>;
}

export default async function ReviewPage({ searchParams }: Props) {
  const params = await searchParams;
  const volverA = (type: unknown) => historialHref(
    parseHistorialLocation({ ...params, tab: params.tab ?? (type === "buyer_to_seller" ? "compras" : "ventas") }),
  );
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");
  // `product` de la URL ya no se exige ni se usa: sale de la propia venta. Con el
  // producto pausado, agotado u oculto el embed llega nulo para el comprador y
  // el enlace de Historial mandaba product=undefined; el INSERT moria con
  // 22P02 y el vendedor no recibia la resena (S08, 27-sep).
  if (typeof params.sale !== "string" || !params.sale) redirect(volverA(params.type));

  // `type` viaja en la URL, asi que puede traer cualquier cosa. Se resuelve
  // contra los dos valores del enum antes de consultar, para que un valor
  // inventado se vaya al historial en vez de llegar al .eq() o al formulario.
  // El aviso de «Venta completada» no lo trae: ahi sale de la venta.
  const pedido = REVIEW_TYPES.find((t) => t === params.type);
  if (params.type !== undefined && !pedido) redirect(volverA(params.type));

  // Verify the sale exists and is completed
  const { data: sale, error: saleError } = await supabase
    .from("sale_confirmations")
    .select("id, buyer_id, seller_id, product_id, status, terms_snapshot, products_services(titulo)")
    .eq("id", params.sale)
    .eq("status", "completed")
    .maybeSingle();

  if (saleError) throw new Error("No se pudo consultar la venta. Intenta de nuevo.");
  if (!sale) redirect(volverA(pedido));

  const reviewType = pedido ?? (sale.buyer_id === user.id ? "buyer_to_seller" : "seller_to_buyer");
  const returnHref = volverA(reviewType);
  const expectedReviewer = reviewType === "buyer_to_seller" ? sale.buyer_id : sale.seller_id;
  if (expectedReviewer !== user.id) redirect(returnHref);

  // Determine reviewed user
  const reviewedId =
    reviewType === "buyer_to_seller" ? sale.seller_id : sale.buyer_id;

  // Check if already reviewed
  const { data: existingReview, error: reviewError } = await supabase
    .from("reviews")
    .select("rating, comentario, fotos, visible")
    .eq("sale_confirmation_id", params.sale)
    .eq("review_type", reviewType)
    .eq("reviewer_id", user.id)
    .maybeSingle();

  if (reviewError) throw new Error("No se pudo comprobar tu reseña. Intenta de nuevo.");

  const { data: reviewedProfile, error: profileError } = await supabase
    .from("profiles")
    .select("nombre, es_vendedor, seller_type, nombre_negocio, google_resenas_url")
    .eq("id", reviewedId)
    .single();
  // Sin el nombre la resena se escribe igual. PGRST116: su perfil ya no se puede ver.
  if (profileError && profileError.code !== "PGRST116") {
    Sentry.captureException(profileError, { tags: { action: "resena_nombre" } });
  }

  // Solo a quien compró, con la misma regla con que el negocio lo guarda. Como en su ficha, sin modo vendedor no hay enlaces.
  const resenaGoogle =
    reviewType === "buyer_to_seller" && reviewedProfile?.es_vendedor && reviewedProfile.google_resenas_url
      ? normalizarUrlResenasGoogle(reviewedProfile.google_resenas_url)
      : null;

  const product = Array.isArray(sale.products_services)
    ? sale.products_services[0]
    : sale.products_services;

  return (
    <div className="w-full min-w-0 max-w-lg mx-auto px-4 pt-[calc(env(safe-area-inset-top)+1.5rem)] pb-[calc(env(safe-area-inset-bottom)+1.5rem)] [overflow-wrap:anywhere]">
      <Link
        href={returnHref}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground min-h-11 mb-2 transition-colors"
      >
        <ChevronLeft className="w-4 h-4" />
        Volver al historial
      </Link>
      <h1 className="text-xl font-bold mb-2">{existingReview ? "Ya escribiste esta reseña" : "Dejar reseña"}</h1>
      <p className="text-sm text-muted-foreground mb-6">
        {existingReview ? "Evaluaste" : "Evalúa"} a <strong>{publicProfileName(reviewedProfile, "Usuario")}</strong> por{" "}
        <strong>{tituloAcordado(sale.terms_snapshot) ?? product?.titulo ?? "una publicación que ya no está visible"}</strong>
      </p>
      {existingReview ? (
        <div className="space-y-3 rounded-xl border border-border/50 bg-card p-4">
          {!existingReview.visible && (
            <p className="text-sm text-muted-foreground">Está oculta: solo tú la ves.</p>
          )}
          <div role="img" aria-label={`${existingReview.rating} de 5 estrellas`}>
            <RatingStars rating={existingReview.rating} size="lg" />
          </div>
          {existingReview.comentario && (
            <p className="text-sm whitespace-pre-wrap">{existingReview.comentario}</p>
          )}
          {!!existingReview.fotos?.length && (
            <div className="flex flex-wrap gap-2">
              {existingReview.fotos.map((foto, i) => (
                // eslint-disable-next-line @next/next/no-img-element -- next/image tira la pagina si la URL es de otro dominio
                <img key={i} src={foto} alt={`Foto ${i + 1} de tu reseña`} loading="lazy" className="h-24 w-24 rounded-xl object-cover" />
              ))}
            </div>
          )}
        </div>
      ) : (
        <ReviewForm
          saleConfirmationId={params.sale}
          productId={sale.product_id}
          reviewedId={reviewedId}
          reviewType={reviewType}
          returnHref={returnHref}
          resenaGoogle={resenaGoogle}
        />
      )}
    </div>
  );
}
