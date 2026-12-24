import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { publicProfileName } from "@vicino/shared";
import { createClient } from "@/lib/supabase/server";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { conexionesDe, leerCanales } from "@/lib/redes/conexiones";
import { MisRedes } from "./mis-redes";

export const metadata = CONECTAR_REDES_ACTIVO ? { title: "Mis redes" } : {};

/**
 * Donde quien vende conecta su Instagram, su Messenger y su WhatsApp para contestar
 * desde Mensajes. Solo existe con la bandera encendida y para quien vende: para
 * cualquier otra persona es un 404, igual que «Cobros con tarjeta».
 */
export default async function MisRedesPage() {
  if (!CONECTAR_REDES_ACTIVO) notFound();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/vender/redes");

  // Un fallo se lanza (app/error.tsx deja reintentar): un 404 diría que la pantalla no existe.
  const { data: perfil } = await supabase
    .from("profiles")
    .select("es_vendedor, nombre, seller_type, nombre_negocio")
    .eq("id", user.id)
    .maybeSingle()
    .throwOnError();
  if (perfil?.es_vendedor !== true) notFound();
  const redes = conexionesDe(await leerCanales(supabase, user.id));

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
        <h1 className="font-heading text-2xl font-bold text-[color:var(--fg)]">Mis redes</h1>
        <p className="text-sm text-[color:var(--fg-muted)]">
          Recibe y contesta en Mensajes lo que te escriben en otras redes.
        </p>
      </div>
      <MisRedes key={user.id} redes={redes} tienda={publicProfileName(perfil)} />
    </div>
  );
}
