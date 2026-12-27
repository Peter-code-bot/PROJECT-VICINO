import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { estadoEnLaBaseSchema, rutaConfirmacionCuenta, versionesPorConfirmar } from "@/lib/auth/confirmacion-legal";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { avisarSesionSinPerfil, faltaElPerfil } from "@/lib/sesion-sin-perfil";
import { CerrarSesion } from "./cerrar-sesion";
import { ConfirmacionCuenta } from "./confirmacion-cuenta";

export const metadata = { title: "Confirma tu cuenta" };

export default async function ConfirmarCuentaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams;
  const next = destinoAutenticadoSeguro(params.next);
  const destino = next.startsWith("/confirmar-cuenta") ? "/" : next;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(rutaConfirmacionCuenta(destino))}`);
  // Borrar la cuenta no espera a las casillas. Por aqui pasa quien vuelve de
  // identificarse con Google o con Apple para terminar la baja.
  if (destino.split(/[?#]/, 1)[0] === "/eliminar-cuenta") redirect(destino);
  const { data, error } = await supabase.rpc("estado_confirmacion_legal");
  const state = estadoEnLaBaseSchema.safeParse(data);
  if (!error && state.success && state.data.confirmed) redirect(destino);
  // Una cuenta a medio borrar no tiene perfil al que apuntarle la confirmacion:
  // marcar las casillas fallaria siempre. Lo que le falta es terminar la baja.
  if (await faltaElPerfil(supabase, user.id)) {
    avisarSesionSinPerfil("confirmar-cuenta");
    redirect("/eliminar-cuenta");
  }
  const versiones = !error && state.success ? versionesPorConfirmar(state.data) : null;
  if (!error && state.success && !versiones) {
    // Vale un texto que esta web todavía no trae. Quien ya usaba su cuenta sigue: se le pide
    // cuando se le pueda enseñar. El alta de una cuenta nueva sí espera, porque la base no
    // la deja avanzar sin confirmar.
    const { data: perfil } = await supabase.rpc("mi_perfil").select("has_seen_onboarding").maybeSingle();
    if (perfil?.has_seen_onboarding) redirect(destino);
  }
  return <main className="min-h-dvh bg-background px-5 pb-10 pt-[calc(env(safe-area-inset-top)+2rem)] text-foreground">
    <div className="mx-auto w-full max-w-md space-y-6">
      <h1 className="font-heading text-3xl font-bold">Antes de empezar</h1>
      <p className="text-fg-muted">Revisa los documentos de tu cuenta. Esta confirmación también se aplica cuando compras o exploras.</p>
      {!versiones ? <div role="alert" className="space-y-4">
        <p>No pudimos comprobar los documentos actuales. Tu sesión está guardada.</p>
        <Link href={rutaConfirmacionCuenta(destino)} prefetch={false} className="inline-flex min-h-12 items-center rounded-xl bg-brand px-5 font-semibold text-primary-foreground">Reintentar</Link>
        <p><Link href="/terminos" className="underline">Términos</Link> · <Link href="/privacidad" className="underline">Aviso de Privacidad</Link></p>
      </div> : <ConfirmacionCuenta key={user.id} userId={user.id} destino={destino} terminosVersion={versiones.terminos} avisoVersion={versiones.aviso} />}
      <div><CerrarSesion key={user.id} userId={user.id} /></div>
      <Link href="/eliminar-cuenta" className="inline-block text-sm text-fg-muted underline">Eliminación de cuenta y privacidad</Link>
    </div>
  </main>;
}
