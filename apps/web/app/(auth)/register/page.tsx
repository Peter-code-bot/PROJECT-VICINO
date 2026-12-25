import { Suspense } from "react";
import type { Metadata } from "next";
import { RegisterForm } from "./register-form";
import { AuthHomeLink } from "@/components/auth/auth-home-link";
import Image from "next/image";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { vieneAVender } from "@/lib/auth/viene-a-vender";
import { tituloDelDestino } from "@/lib/seo/tarjeta-del-destino";
import { usuarioOInvitado } from "@/lib/session-auth";
import { cookies } from "next/headers";
import { COOKIE_AGREGANDO_CUENTA, estaAgregandoCuenta } from "@/lib/cuentas/agregando-cuenta";

interface RegisterPageProps {
  searchParams?: Promise<{ next?: string | string[] }>;
}

const DE_SIEMPRE: Metadata = {
  title: "Crear cuenta",
  description: "Crea tu cuenta en VICINO y empieza a comprar y vender",
};

const PARA_VENDER = "Publica gratis lo que vendes o el servicio que das. Te escribe por el chat gente de tu zona.";

/** El enlace para invitar a quien vende se manda por WhatsApp: su tarjeta es lo primero que lee. */
export async function generateMetadata({ searchParams }: RegisterPageProps): Promise<Metadata> {
  if (!vieneAVender((await searchParams)?.next)) return DE_SIEMPRE;
  return {
    title: "Crea tu cuenta para vender",
    description: PARA_VENDER,
    // Reemplaza entero al del layout: por eso repite la imagen.
    openGraph: {
      title: "Vende en VICINO",
      description: PARA_VENDER,
      siteName: "VICINO",
      locale: "es_MX",
      type: "website",
      images: [{ url: "/og-image.jpg", width: 1200, height: 630, alt: "VICINO" }],
    },
  };
}

export default async function RegisterPage({ searchParams }: RegisterPageProps) {
  const supabase = await createClient();
  const user = await usuarioOInvitado(supabase);
  const params = await searchParams;

  // Con sesion solo se entra aqui para AGREGAR otra cuenta (cookie de la hoja
  // de cuentas, ver lib/cuentas/agregando-cuenta.ts). El proxy aplica la misma
  // excepcion; esta es la segunda guarda.
  if (user && !estaAgregandoCuenta((await cookies()).get(COOKIE_AGREGANDO_CUENTA)?.value)) {
    redirect(destinoAutenticadoSeguro(params?.next));
  }
  const publicacion = await tituloDelDestino(params?.next);

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12 relative overflow-hidden bg-auth-page-bg">
      {/* Background accents */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute -top-40 -left-40 w-96 h-96 rounded-full bg-primary/5 blur-3xl" />
        <div className="absolute -bottom-40 -right-40 w-96 h-96 rounded-full bg-gold/5 blur-3xl" />
      </div>

      <div className="w-full max-w-sm relative z-10">
        {/* Card */}
        <div className="p-8 rounded-3xl bg-auth-card border border-border/40 shadow-xl shadow-charcoal/5 dark:shadow-none animate-scale-in">
          
          {/* Solo el logo. El titulo se movio dentro de RegisterForm porque
              depende de en que paso esta la persona, y esto es un componente de
              servidor que no se entera del cambio. */}
          <div className="text-center mb-6">
            <AuthHomeLink className="inline-flex items-center justify-center" aria-label="Volver a Inicio">
              <Image src="/vicino-logo-light-v2.png" alt="VICINO" width={48} height={48} className="shrink-0 show-in-light" priority />
              <Image src="/vicino-logo-dark.png" alt="VICINO" width={48} height={48} className="shrink-0 show-in-dark" priority />
            </AuthHomeLink>
            {publicacion && (
              <p className="mt-3 break-words text-sm font-medium text-foreground">Crea tu cuenta gratis para ver «{publicacion}».</p>
            )}
          </div>

          {/* Mismo limite que /login. Hace falta desde que el formulario lee
              ?next= con useSearchParams: sin el, el build falla al prerenderizar
              esta pagina, que es estatica. Lo atrapo el build, no el tipado. */}
          <Suspense
            fallback={<div className="h-[500px] animate-pulse rounded-2xl bg-muted/40" />}
          >
            <RegisterForm />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
