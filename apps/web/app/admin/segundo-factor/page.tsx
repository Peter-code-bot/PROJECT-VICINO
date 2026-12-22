import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { SegundoFactor } from "@/components/admin/segundo-factor/segundo-factor";
import { rutaDeVuelta } from "@/lib/admin/segundo-factor";

export const metadata = { title: "Segundo factor — VICINO" };

interface Props {
  searchParams: Promise<{ volver?: string | string[] }>;
}

/**
 * Segundo factor (TOTP) para los admins. Exigen una sesión aal2 el panel de
 * métricas de producto, en los indicadores generales de /admin/estadisticas
 * (lib/metricas/read-report.server.ts y la RPC obtener_metricas_admin), y, con
 * su interruptor prendido, las acciones delicadas del panel
 * (lib/admin/exigir-segundo-factor.ts). Aquí se inscribe la app de autenticación
 * o se escribe su código, todo en el navegador con supabase-js, y se vuelve a la
 * página que lo pidió.
 */
export default async function SegundoFactorPage({ searchParams }: Props) {
  // El layout de /admin ya exige el rol, pero no corre en una navegación RSC
  // parcial (lib/auth/require-admin-page.ts): la página lo comprueba ella
  // misma, igual que las demás de /admin. Sin rol, 404.
  await requireAdminPage();

  const { volver } = await searchParams;

  return (
    <div className="mx-auto w-full max-w-md space-y-6 animate-fade-in">
      <div className="space-y-1">
        <h1 className="text-xl font-bold">Segundo factor</h1>
        <p className="text-sm text-muted-foreground">
          Las métricas de producto piden, además de tu contraseña, un código de tu app de autenticación. También lo
          pueden pedir algunas acciones: roles, suspensiones, denuncias y disputas.
        </p>
      </div>
      <SegundoFactor destino={rutaDeVuelta(volver)} />
    </div>
  );
}
