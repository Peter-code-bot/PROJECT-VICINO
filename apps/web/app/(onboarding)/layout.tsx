import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { HuecoDePantalla } from "@/components/layout/hueco-de-pantalla";
import { OnboardingViewport } from "@/components/onboarding/onboarding-shell";
import { estadoEnLaBaseSchema, rutaConfirmacionCuenta } from "@/lib/auth/confirmacion-legal";
import { CABECERA_RUTA } from "@/lib/navigation/rutas-legales";
import { createClient } from "@/lib/supabase/server";

/**
 * La puerta deja pasar si vale un texto que esta web todavía no trae. Pero la base no guarda
 * ningún paso del alta sin confirmarlo: mejor llevar a la persona a /confirmar-cuenta, que lo
 * explica. A quien ya terminó su alta no, porque esa pantalla la mandaría de vuelta aquí.
 */
async function faltaConfirmarEnElAlta(): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("estado_confirmacion_legal");
  const estado = estadoEnLaBaseSchema.safeParse(data);
  if (!estado.success || estado.data.confirmed) return false;
  const { data: perfil } = await supabase.rpc("mi_perfil").select("has_seen_onboarding").maybeSingle();
  return perfil?.has_seen_onboarding === false;
}

export default async function OnboardingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (await faltaConfirmarEnElAlta()) {
    redirect(rutaConfirmacionCuenta((await headers()).get(CABECERA_RUTA)));
  }
  // Si una de estas páginas redirige (regresar con el alta ya terminada), Next la quita y no pinta nada hasta que llega la otra.
  return <OnboardingViewport><HuecoDePantalla>{children}</HuecoDePantalla></OnboardingViewport>;
}
