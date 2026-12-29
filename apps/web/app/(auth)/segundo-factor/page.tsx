import { redirect } from "next/navigation";
import { totpVerificados } from "@/lib/admin/segundo-factor";
import { loginPara } from "@/lib/auth/acceso-invitado";
import { destinoTrasElCodigo, rutaDelCodigo } from "@/lib/auth/segundo-factor-al-entrar";
import { usuarioOInvitado } from "@/lib/session-auth";
import { createClient } from "@/lib/supabase/server";
import { CodigoDeLaCuenta } from "./codigo-de-la-cuenta";

export const metadata = { title: "Código de tu segundo factor" };

interface Props {
  searchParams: Promise<{ next?: string | string[] }>;
}

/**
 * El código del segundo factor, para cualquier cuenta que lo tenga: al terminar
 * de entrar (lib/auth/segundo-factor-al-entrar.ts) o para quitarlo. No mira
 * roles: quien dejó de ser admin conserva su factor. Configurar uno sigue siendo
 * solo de /admin/segundo-factor.
 */
export default async function CodigoPage({ searchParams }: Props) {
  const destino = destinoTrasElCodigo((await searchParams).next);
  const supabase = await createClient();
  const user = await usuarioOInvitado(supabase);
  if (!user) redirect(loginPara(rutaDelCodigo(destino)));

  const factores = totpVerificados(user.factors);
  if (factores.length === 0) redirect(destino);

  // Sale de la sesión que ya se leyó: no pregunta otra vez a Supabase.
  const { data: nivel } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-auth-page-bg px-4 py-12 text-foreground">
      <div className="w-full max-w-sm rounded-3xl border border-border bg-auth-card p-6">
        <CodigoDeLaCuenta key={user.id} userId={user.id} factores={factores} verificada={nivel?.currentLevel === "aal2"} destino={destino} />
      </div>
    </main>
  );
}
