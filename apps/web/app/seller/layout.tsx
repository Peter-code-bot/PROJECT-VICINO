import { publicProfileName } from "@vicino/shared";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { SellerSidebar } from "@/components/layout/seller-sidebar";
import { SellerMobileDrawer } from "@/components/layout/seller-mobile-drawer";
import { CambioLegalEnPantalla } from "@/components/legal/cambio-legal-en-pantalla";
import { SellerBadge } from "@/components/shared/seller-badge";
import type { TrustLevel } from "@vicino/shared";
import Link from "next/link";
import { Glass } from "glisse";
import { Store, Home } from "lucide-react";

export default async function SellerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login?next=/seller");

  const [{ data: profile }, { data: avisosLegales }] = await Promise.all([
    supabase
      .from("profiles")
      .select("nombre_negocio, nombre, trust_level, es_vendedor, seller_type").throwOnError()
      .eq("id", user.id)
      .single(),
    // Los cambios legales anunciados. Si no se pueden leer, el cambio se pide igual
    // al entrar a otra pagina.
    supabase.rpc("avisos_legales_pendientes"),
  ]);

  // Phase 9 defense-in-depth: middleware already gates this route on
  // es_vendedor, but the layout-level redirect is a backstop in case
  // middleware is bypassed (e.g., direct server-side render in dev).
  if (!profile?.es_vendedor) {
    // Ruta dedicada del alta, no la pantalla generica de editar perfil.
    redirect("/empezar-a-vender");
  }

  const storeName =
    publicProfileName(profile, "Mi Tienda Local");

  return (
    <>
    {/* Fuera del envoltorio: con su animacion, el aviso quedaria debajo de una ventana abierta. */}
    {avisosLegales && avisosLegales.length > 0 && (
      <CambioLegalEnPantalla key={user.id} userId={user.id} avisos={avisosLegales} />
    )}
    <div className="w-full px-4 sm:px-6 md:px-8 lg:px-12 py-8 md:pt-[max(2.5rem,env(safe-area-inset-top))] md:pb-10 animate-fade-in">
      {/* Header. En movil flota en vidrio y queda fijo bajo el area segura
          (antes eran pastillas blancas sin safe-area, bajo la barra de estado).
          Circulos [☰] y [🏠] de 44 px y la capsula con el nombre de la tienda,
          en el vidrio de glisse (spec Liquid Glass, elemento 5): tres capas,
          el tope por pantalla (aqui no hay barra inferior). */}
      <div className="sticky top-[calc(env(safe-area-inset-top)+0.5rem)] z-30 md:static flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8 min-w-0">
        <div className="flex items-center gap-3 md:gap-4 min-w-0">
          <div className="shrink-0 flex items-center">
            <SellerMobileDrawer storeName={storeName} vendedorId={user.id} />
          </div>
          <Link 
            href="/" 
            className="flex items-center gap-2 group shrink-0"
            title="Volver al Inicio"
            aria-label="Volver al Inicio"
          >
            <Glass className="regresar flex h-11 w-11 shrink-0 items-center justify-center rounded-full">
              <Home className="w-5 h-5" aria-hidden="true" />
            </Glass>
            <span className="font-heading font-bold text-xl leading-none hidden sm:block text-fg">
              Inicio
            </span>
          </Link>
          <span className="text-muted-foreground/40 font-light text-2xl hidden sm:block shrink-0">/</span>

          <Glass className="flex h-11 items-center gap-2 sm:gap-3 px-4 rounded-full min-w-0 flex-1 sm:flex-none overflow-hidden">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Store className="w-4 h-4 text-foreground shrink-0" aria-hidden="true" />
              <span className="font-semibold text-sm truncate">{storeName}</span>
            </div>
          </Glass>
        </div>
      </div>

      <div className="flex flex-col md:flex-row gap-8 lg:gap-12">
        {/* Sidebar — desktop only */}
        <aside className="hidden md:block w-full md:w-56 lg:w-64 shrink-0">
          <div className="sticky top-24">
            <SellerSidebar vendedorId={user.id} />
          </div>
        </aside>

        {/* Content */}
        <main className="flex-1 min-w-0 overflow-x-clip min-h-[calc(100vh-14rem)] bg-transparent md:bg-card md:rounded-3xl md:border md:border-border/40 md:shadow-[0_8px_30px_rgb(26,26,46,0.04)] md:p-8 lg:p-10">
          {children}
        </main>
      </div>
    </div>
    </>
  );
}
