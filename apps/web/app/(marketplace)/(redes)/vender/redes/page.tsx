import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { publicProfileName } from "@vicino/shared";
import { createClient } from "@/lib/supabase/server";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { conectoAlguna, conexionesDe, leerLasSuyas, puedeConectar } from "@/lib/redes/conexiones";
import { MisRedes } from "./mis-redes";

export const metadata = CONECTAR_REDES_ACTIVO ? { title: "Mis redes" } : {};

/** Vale también para lo que se pide desde aquí: soltar una cuenta habla varias veces con Meta, y no debe cortarse a la mitad. */
export const maxDuration = 60;

/**
 * Donde quien vende conecta su Instagram, su Messenger y su WhatsApp para contestar
 * desde Mensajes. Conectar pide la bandera encendida y que el equipo haya habilitado a la
 * tienda (puedeConectar). Sin eso solo entra quien ya conectó alguna por su cuenta, a verla,
 * comprobarla, soltarla o quitarla; para cualquier otra persona es un 404, igual que «Cobros
 * con tarjeta».
 */
export default async function MisRedesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    if (!CONECTAR_REDES_ACTIVO) notFound();
    redirect("/login?next=/vender/redes");
  }

  // Un fallo se lanza (app/error.tsx deja reintentar): un 404 diría que la pantalla no existe.
  const [{ data: perfil }, sePuedeConectar] = await Promise.all([
    supabase
      .from("profiles")
      .select("es_vendedor, nombre, seller_type, nombre_negocio")
      .eq("id", user.id)
      .maybeSingle()
      .throwOnError(),
    puedeConectar(supabase),
  ]);
  if (!perfil) notFound();
  if (!sePuedeConectar && !(await conectoAlguna(supabase, user.id))) notFound();
  const todas = conexionesDe(await leerLasSuyas(supabase, user.id));
  const redes = sePuedeConectar ? todas : todas.filter(({ estado }) => estado !== "no_conectado");
  const loQueHace = redes.some(({ paraQuitar }) => paraQuitar) ? "revisas, desconectas o quitas" : "revisas o desconectas";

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
          {sePuedeConectar
            ? "Recibe y contesta en Mensajes lo que te escriben en otras redes."
            : `Por ahora no se pueden conectar más redes. Aquí ${loQueHace} las que ya tienes.`}
        </p>
      </div>
      <MisRedes key={user.id} redes={redes} tienda={publicProfileName(perfil)} sePuedeConectar={sePuedeConectar} />
    </div>
  );
}
