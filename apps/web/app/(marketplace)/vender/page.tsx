import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ProductForm } from "./product-form";
import { decimalesRejillaAproximada } from "@/lib/geo/ubicacion-publica";

export const metadata = {
  title: "Publicar producto",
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
      />
    </div>
  );
}
