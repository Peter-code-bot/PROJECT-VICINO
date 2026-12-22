import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { SegundoFactor } from "@/components/admin/segundo-factor/segundo-factor";

export const metadata = { title: "Segundo factor — VICINO" };

/**
 * Segundo factor (TOTP) para los admins. El panel de métricas de producto, en
 * los indicadores generales de /admin/estadisticas, exige una sesión aal2
 * (lib/metricas/read-report.server.ts y la RPC obtener_metricas_admin); aquí
 * se inscribe la app de autenticación o se escribe su código, todo en el
 * navegador con supabase-js.
 */
export default async function SegundoFactorPage() {
  // El layout de /admin ya exige el rol, pero no corre en una navegación RSC
  // parcial (lib/auth/require-admin-page.ts): la página lo comprueba ella
  // misma, igual que las demás de /admin. Sin rol, 404.
  await requireAdminPage();

  return (
    <div className="mx-auto w-full max-w-md space-y-6 animate-fade-in">
      <div className="space-y-1">
        <h1 className="text-xl font-bold">Segundo factor</h1>
        <p className="text-sm text-muted-foreground">
          Las métricas de producto piden, además de tu contraseña, un código de tu app de autenticación.
        </p>
      </div>
      <SegundoFactor />
    </div>
  );
}
