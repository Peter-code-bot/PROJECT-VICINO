import { redirect } from "next/navigation";
import { PUBLIC_LOCATION_FALLBACK } from "@vicino/shared";
import { createClient } from "@/lib/supabase/server";
import { ProductForm, type UbicacionAnterior } from "./product-form";
import { etiquetaPublicaAproximada } from "@/lib/geo/escritura-ubicacion";
import { decimalesRejillaAproximada } from "@/lib/geo/ubicacion-publica";
import { reportarError } from "@/lib/observability/reportar";

export const metadata = {
  title: "Nueva publicación",
};

export default async function VenderPage({ searchParams }: { searchParams: Promise<{ bienvenida?: string | string[] }> }) {
  const { bienvenida } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login?next=/vender");
  }

  const ubicacionAnterior = leerUbicacionAnterior(supabase, user.id);
  // Un fallo se lanza (app/error.tsx deja reintentar): sin leer el perfil no se
  // puede decir que esté inactivo.
  const { data: profile } = await supabase
    .from("profiles")
    .select("es_vendedor")
    .eq("id", user.id)
    .single()
    .throwOnError();

  return (
    <div className="mx-auto max-w-2xl px-4 py-6 md:py-10 animate-fade-in-up">
      {/* Quien acaba de terminar el alta para vender: lo manda aquí finalizarOnboarding. */}
      {bienvenida === "1" && profile.es_vendedor && (
        <p className="mb-4 font-medium text-[color:var(--fg)]">Tu cuenta quedó lista. Publica lo primero que quieras vender.</p>
      )}
      <ProductForm
        userId={user.id}
        sellerInactive={!profile.es_vendedor}
        decimalesAproximada={decimalesRejillaAproximada(process.env.VICINO_MAPA_RPC)}
        ubicacionAnterior={await ubicacionAnterior}
      />
    </div>
  );
}

/** La de su última publicación, para proponerla. Es una comodidad: si no se puede leer, se publica igual. */
async function leerUbicacionAnterior(
  supabase: Awaited<ReturnType<typeof createClient>>, userId: string,
): Promise<UbicacionAnterior | undefined> {
  const { data: ultima, error } = await supabase
    .from("products_services")
    .select("id, ubicacion")
    .eq("creador_id", userId)
    .neq("estatus", "eliminado")
    .not("ubicacion", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) reportarError(error, { tags: { action: "vender", step: "ultima_publicacion" } });
  if (!ultima) return undefined;

  const { data, error: sinPunto } = await supabase.rpc("ubicacion_de_mi_publicacion", { p_product_id: ultima.id });
  if (sinPunto) reportarError(sinPunto, { tags: { action: "vender", step: "ubicacion_anterior" } });
  const punto = data as { lat?: unknown; lng?: unknown; precision?: unknown } | null;
  if (typeof punto?.lat !== "number" || typeof punto.lng !== "number") return undefined;
  // La de un local puede llevar la calle; la que se propone se publica como zona.
  const etiqueta = punto.precision === "aproximada" ? etiquetaPublicaAproximada(ultima.ubicacion) : PUBLIC_LOCATION_FALLBACK;
  return { lat: punto.lat, lng: punto.lng, etiqueta: etiqueta ?? "" };
}
