import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { RatingStars } from "@/components/shared/rating-stars";
import { formatDate } from "@vicino/shared";
import { ReviewTabs } from "./review-tabs";

export const metadata = { title: "Reseñas" };

export default async function ReviewsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Ninguna depende de otra: se piden a la vez.
  const [
    { data: received, error: receivedError },
    { data: given, error: givenError },
    { data: completedSales, error: salesError },
    { data: givenBySale, error: givenBySaleError },
  ] = await Promise.all([
    // Reviews received as seller
    supabase
      .from("reviews")
      .select("id, rating, comentario, fotos, respuesta, respuesta_fecha, created_at, sale_confirmations(terms_snapshot), profiles!reviewer_id(nombre, es_vendedor, seller_type, nombre_negocio), products_services!product_id(id, titulo, categoria, slug, imagen_principal, product_categories(is_primary, categories(slug)))")
      .eq("reviewed_id", user.id)
      .eq("review_type", "buyer_to_seller")
      .eq("visible", true)
      .order("created_at", { ascending: false }),
    // Reviews given as seller
    supabase
      .from("reviews")
      .select("id, rating, comentario, fotos, created_at, sale_confirmations(terms_snapshot), profiles!reviewed_id(nombre, es_vendedor, seller_type, nombre_negocio), products_services!product_id(id, titulo, categoria, slug, imagen_principal, product_categories(is_primary, categories(slug)))")
      .eq("reviewer_id", user.id)
      .eq("review_type", "seller_to_buyer")
      .order("created_at", { ascending: false }),
    // Pending: completed sales without seller_to_buyer review
    supabase
      .from("sale_confirmations")
      .select("id, product_id, terms_snapshot, products_services(titulo), buyer:profiles!buyer_id(nombre, es_vendedor, seller_type, nombre_negocio)")
      .eq("seller_id", user.id)
      .eq("status", "completed"),
    supabase
      .from("reviews")
      .select("sale_confirmation_id")
      .eq("reviewer_id", user.id)
      .eq("review_type", "seller_to_buyer"),
  ]);
  const reviewedSaleIds = new Set(givenBySale?.map((r) => r.sale_confirmation_id) ?? []);

  const pending = completedSales?.filter((s) => !reviewedSaleIds.has(s.id)) ?? [];

  // Basta una: con cualquiera de ellas caida, alguna pestaña diria un cero que no
  // es, o en «Pendientes» saldrian ventas que ya se calificaron.
  const readError = receivedError ?? givenError ?? salesError ?? givenBySaleError;
  if (readError) Sentry.captureException(readError, { tags: { surface: "resenas-de-quien-vende" } });

  return (
    <div className="space-y-6 min-w-0">
      <h1 className="text-xl font-bold truncate">Reseñas</h1>
      {readError ? (
        <CatalogQueryState failure={catalogFailure(readError)} section="tus reseñas" />
      ) : (
        <ReviewTabs
          received={received ?? []}
          given={given ?? []}
          pending={pending}
          currentUserId={user.id}
        />
      )}
    </div>
  );
}
