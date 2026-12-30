import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { publicProfileName } from "@vicino/shared";
import { createClient } from "@/lib/supabase/server";
import { catalogFailure, type CatalogFailure } from "@/lib/catalogo/estado-consulta";
import { resumenNegocio } from "@/lib/lealtad/datos";
import { disponibilidadWallet } from "@/lib/wallet/config";
import { SellerBackButton } from "@/components/layout/seller-back-button";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { ProgramaForm } from "./programa-form";

export const metadata = { title: "Configurar tarjeta de lealtad" };

export default async function EditarLealtadPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/seller/lealtad/editar");

  const { data: perfil, error: falloPerfil } = await supabase
    .from("profiles")
    .select("nombre, nombre_negocio, es_vendedor, seller_type")
    .eq("id", user.id)
    .maybeSingle();
  const negocio = publicProfileName(perfil, "Mi negocio");

  // Sin saber si ya tiene un programa no se abre el formulario: vacío y guardado, reemplaza el que está en uso.
  let programa = null;
  let fallo: CatalogFailure | null = null;
  try {
    if (falloPerfil) throw falloPerfil;
    programa = (await resumenNegocio(supabase)).program;
  } catch (error) {
    fallo = catalogFailure(error);
    Sentry.captureException(error, { tags: { surface: "seller_lealtad_editar", query: falloPerfil ? "profiles" : "loyalty_resumen_negocio" } });
  }

  return (
    <div className="max-w-3xl space-y-4">
      <div>
        <SellerBackButton fallback="/seller/lealtad" />
        <h1 className="text-xl font-bold">{fallo ? "Tarjeta de lealtad" : programa ? "Editar programa" : "Crear programa de lealtad"}</h1>
        <p className="text-sm text-[color:var(--fg-muted)]">
          Un programa por negocio, una recompensa y sellos por compra confirmada. Si cambias las reglas de un
          programa ya publicado, nace una versión nueva y nadie pierde lo acumulado.
        </p>
      </div>
      {fallo ? <CatalogQueryState failure={fallo} section="tu programa" /> : <ProgramaForm negocio={negocio} inicial={programa} carteras={disponibilidadWallet()} />}
    </div>
  );
}
