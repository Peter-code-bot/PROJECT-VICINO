import { Suspense } from "react";
import type { Metadata } from "next";
import { LoginForm } from "./login-form";
import { AuthHomeLink } from "@/components/auth/auth-home-link";
import Image from "next/image";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { usuarioOInvitado } from "@/lib/session-auth";
import { cookies } from "next/headers";
import { COOKIE_CIERRE, seCerroPorFuera } from "@/lib/auth/aviso-de-cierre";
import { COOKIE_AGREGANDO_CUENTA, estaAgregandoCuenta } from "@/lib/cuentas/agregando-cuenta";
import { tarjetaDelDestino, tituloDelDestino } from "@/lib/seo/tarjeta-del-destino";

interface LoginPageProps {
  searchParams?: Promise<{ next?: string | string[] }>;
}

export async function generateMetadata({ searchParams }: LoginPageProps): Promise<Metadata> {
  return {
    title: "Iniciar sesión",
    description: "Inicia sesión en VICINO para comprar y vender con confianza",
    ...await tarjetaDelDestino((await searchParams)?.next),
  };
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const supabase = await createClient();
  const user = await usuarioOInvitado(supabase);
  const params = await searchParams;

  // Con sesion solo se entra aqui para AGREGAR otra cuenta (cookie de la hoja
  // de cuentas, ver lib/cuentas/agregando-cuenta.ts). El proxy aplica la misma
  // excepcion; esta es la segunda guarda.
  if (user && !estaAgregandoCuenta((await cookies()).get(COOKIE_AGREGANDO_CUENTA)?.value)) {
    redirect(destinoAutenticadoSeguro(params?.next));
  }
  const cerrada = !user && seCerroPorFuera((await cookies()).get(COOKIE_CIERRE)?.value);
  const regresa = typeof params?.next === "string" && destinoAutenticadoSeguro(params.next) === params.next;
  const publicacion = cerrada ? null : await tituloDelDestino(params?.next);

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12 relative overflow-hidden bg-auth-page-bg">
      {/* Background accents */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute -top-40 -right-40 w-96 h-96 rounded-full bg-primary/5 blur-3xl" />
        <div className="absolute -bottom-40 -left-40 w-96 h-96 rounded-full bg-emerald-trust/5 blur-3xl" />
      </div>

      <div className="w-full max-w-sm relative z-10">
        {/* Card */}
        <div className="p-8 rounded-3xl bg-auth-card shadow-xl shadow-charcoal/5 dark:shadow-none animate-scale-in">
          
          <div className="text-center space-y-3 mb-8">
            <AuthHomeLink className="inline-flex items-center justify-center mb-2" aria-label="Volver a Inicio">
              <Image src="/vicino-logo-light-v2.png" alt="VICINO" width={48} height={48} className="shrink-0 show-in-light" priority />
              <Image src="/vicino-logo-dark.png" alt="VICINO" width={48} height={48} className="shrink-0 show-in-dark" priority />
            </AuthHomeLink>
            <h1 className="text-2xl font-heading font-bold">VICINO</h1>
            <p className="text-sm text-muted-foreground">Tu mercado de confianza</p>
            {cerrada && (
              <p className="text-sm font-medium text-foreground">
                {regresa ? "Tu sesión se cerró. Entra otra vez y regresas a donde estabas." : "Tu sesión se cerró. Entra otra vez para continuar."}
              </p>
            )}
            {publicacion && (
              <p className="break-words text-sm font-medium text-foreground">Entra o crea tu cuenta gratis para ver «{publicacion}».</p>
            )}
          </div>
          
          <Suspense
            fallback={
              <div className="h-64 animate-pulse rounded-2xl bg-muted/40" aria-hidden />
            }
          >
            <LoginForm />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
