import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { AltaPagos } from "./alta-pagos";

export const metadata = { title: "Cobros con tarjeta — VICINO" };

/**
 * Alta del vendedor en Pago al recibir. Solo existe con la bandera encendida y
 * para quien un admin habilito en el piloto: para cualquier otra persona es un
 * 404, sin delatar que la pantalla existe.
 */
export default async function PagosVendedorPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  if (!pagosHabilitado()) notFound();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/vender/pagos");

  // La RLS solo deja ver la fila propia; el filtro por user_id es explicito igual.
  const { data: cuenta, error } = await supabase
    .from("pagos_cuentas_vendedor")
    .select("habilitado_piloto")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error || !cuenta?.habilitado_piloto) notFound();

  // Solo se mira si el proveedor nos regreso aqui (volver) o si el enlace de
  // alta vencio (reintentar); el estado siempre lo lee el servidor.
  const { volver, reintentar } = await searchParams;

  return (
    <div className="mx-auto max-w-lg space-y-6 px-4 py-8 animate-fade-in-up">
      <div className="space-y-2">
        <Link
          href="/configuracion"
          className="inline-flex min-h-12 items-center gap-1 text-sm text-[color:var(--fg-muted)]"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
          Configuración
        </Link>
        <h1 className="font-heading text-2xl font-bold text-[color:var(--fg)]">Cobros con tarjeta</h1>
      </div>
      <AltaPagos volviendoDelProveedor={volver === "1"} enlaceVencido={reintentar === "1"} />
    </div>
  );
}
