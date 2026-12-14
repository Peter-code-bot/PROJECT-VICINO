import Link from "next/link";
import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { createAdminClient } from "@/lib/supabase/admin";
import { contarComunidad } from "@/lib/admin/metricas-comunidad";
import { formatPrice } from "@vicino/shared";
import { Users, Package, Handshake, TrendingUp, AlertCircle, ShieldAlert } from "lucide-react";
import { loadBehaviorReport } from "@/lib/metricas/read-report.server";
import { metricsPeriod } from "@/lib/metricas/read-report";
import { BehaviorPanel } from "@/components/metricas/behavior-panel";
import { AvisoSegundoFactor } from "@/components/admin/aviso-segundo-factor";

export const metadata = { title: "Panel Admin — VICINO" };

export default async function AdminDashboardPage({ searchParams }: { searchParams: Promise<{ periodo?: string }> }) {
  // El contador de la comunidad lee correos con el cliente de servicio, asi
  // que esta pagina comprueba el rol ella misma antes de crearlo: el guard del
  // layout no corre en una navegacion RSC parcial (lib/supabase/admin.ts).
  // requireAdminPage() exige el rol de admin, asi que aqui ya no hace falta
  // volver a preguntarlo para mostrar las transacciones.
  const { supabase } = await requireAdminPage();
  const days = metricsPeriod((await searchParams).periodo);
  const behavior = await loadBehaviorReport("admin", days);

  // Usuarios reales: sin las cuentas de prueba que existen y se conservan
  // pero no son gente (lib/admin/cuentas-fuera-de-metricas.ts). Si el
  // criterio no se puede aplicar, se muestra el total sin filtrar y se dice
  // con un aviso que no se confunde con la nota normal.
  const comunidad = await contarComunidad(createAdminClient());
  let totalUsers: number | null;
  let totalSellers: number | null;
  let notaComunidad: string | null;
  if (comunidad.ok) {
    const { excluidas } = comunidad.conteo;
    totalUsers = comunidad.conteo.usuarios;
    totalSellers = comunidad.conteo.vendedores;
    notaComunidad =
      excluidas === 0
        ? null
        : excluidas === 1
          ? "Sin contar 1 cuenta de prueba"
          : `Sin contar ${excluidas} cuentas de prueba`;
  } else {
    const [todos, vendedores] = await Promise.all([
      supabase.from("profiles").select("id", { count: "exact", head: true }),
      supabase.from("profiles").select("id", { count: "exact", head: true }).eq("es_vendedor", true),
    ]);
    totalUsers = todos.error ? null : todos.count;
    totalSellers = vendedores.error ? null : vendedores.count;
    notaComunidad =
      totalUsers === null
        ? "No se pudo contar la comunidad"
        : "Incluye cuentas de prueba: no se pudo aplicar el filtro";
  }

  const { count: activeProducts } = await supabase
    .from("products_services")
    .select("id", { count: "exact", head: true })
    .eq("estatus", "disponible");

  const { data: allSales } = await supabase
    .from("sale_confirmations")
    .select("precio_acordado")
    .eq("status", "completed");

  const totalSales = allSales?.length ?? 0;
  const totalValue = allSales?.reduce((s, r) => s + Number(r.precio_acordado), 0) ?? 0;

  // This month
  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);

  const { data: monthlySales } = await supabase
    .from("sale_confirmations")
    .select("precio_acordado")
    .eq("status", "completed")
    .gte("completed_at", startOfMonth.toISOString());

  const monthCount = monthlySales?.length ?? 0;

  // Pending verifications
  const { count: pendingVerifications } = await supabase
    .from("seller_verification")
    .select("id", { count: "exact", head: true })
    // NULL cuenta como pendiente, igual que en verifyDocument y en la policy:
    // si no, poner la fila en NULL la sacaba de la cola con su nota negativa.
    .or("status.is.null,status.eq.pending");

  // Open disputes
  const { count: openDisputes } = await supabase
    .from("disputes")
    .select("id", { count: "exact", head: true })
    .in("status", ["open", "under_review"]);

  return (
    <div className="space-y-8 animate-fade-in">
      {behavior.estado === "requiere_verificacion" ? (
        // Sesión en aal1: el panel solo dice que falta el segundo factor, y el
        // enlace a la pantalla para darlo va justo debajo (fuera del panel).
        <div className="space-y-3">
          <BehaviorPanel result={behavior} scope="admin" days={days} />
          <AvisoSegundoFactor />
        </div>
      ) : (
        <BehaviorPanel result={behavior} scope="admin" days={days} />
      )}
      <div>
        <h1 className="text-2xl font-heading font-bold mb-1">Métricas Generales</h1>
        <p className="text-sm text-muted-foreground">Un resumen de la actividad de la plataforma en tiempo real.</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 stagger">
        <div className="relative overflow-hidden rounded-2xl border border-border/50 bg-card p-5 shadow-sm group hover:border-primary/30 transition-colors">
          <div className="flex items-center gap-3 mb-3">
            <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400">
              <Users className="h-5 w-5" />
            </div>
            <span className="text-sm font-medium text-muted-foreground">Comunidad</span>
          </div>
          <p className="text-3xl font-heading font-bold mb-1">{totalUsers ?? "—"}</p>
          <p className="text-sm font-medium text-blue-600/80 dark:text-blue-400/80">{totalSellers ?? "—"} vendedores activos</p>
          {notaComunidad && (
            <p
              className={
                comunidad.ok
                  ? "mt-1 text-xs text-muted-foreground"
                  : "mt-1 text-xs font-medium text-amber-700 dark:text-amber-300"
              }
            >
              {notaComunidad}
            </p>
          )}
          <div className="absolute right-0 bottom-0 opacity-5 group-hover:opacity-10 transition-opacity translate-x-1/4 translate-y-1/4">
            <Users className="w-24 h-24" />
          </div>
        </div>

        <div className="relative overflow-hidden rounded-2xl border border-border/50 bg-card p-5 shadow-sm group hover:border-primary/30 transition-colors">
          <div className="flex items-center gap-3 mb-3">
            <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
              <Package className="h-5 w-5" />
            </div>
            <span className="text-sm font-medium text-muted-foreground">Inventario</span>
          </div>
          <p className="text-3xl font-heading font-bold mb-1">{activeProducts ?? 0}</p>
          <p className="text-sm font-medium text-primary/80">Publicaciones disponibles</p>
          <div className="absolute right-0 bottom-0 opacity-5 group-hover:opacity-10 transition-opacity translate-x-1/4 translate-y-1/4">
            <Package className="w-24 h-24" />
          </div>
        </div>

        <div className="relative overflow-hidden rounded-2xl border border-border/50 bg-card p-5 shadow-sm group hover:border-primary/30 transition-colors">
          <div className="flex items-center gap-3 mb-3">
            <div className="p-2.5 rounded-xl bg-emerald-trust/10 text-emerald-trust">
              <Handshake className="h-5 w-5" />
            </div>
            <span className="text-sm font-medium text-muted-foreground">Transacciones</span>
          </div>
          <p className="text-3xl font-heading font-bold mb-1 tabular-nums">{totalSales}</p>
          <p className="text-sm font-medium text-emerald-trust/80">{formatPrice(totalValue)} vol. histórico</p>
          <div className="absolute right-0 bottom-0 opacity-5 group-hover:opacity-10 transition-opacity translate-x-1/4 translate-y-1/4">
            <Handshake className="w-24 h-24" />
          </div>
        </div>

        <div className="relative overflow-hidden rounded-2xl border border-border/50 bg-card p-5 shadow-sm group hover:border-primary/30 transition-colors">
          <div className="flex items-center gap-3 mb-3">
            <div className="p-2.5 rounded-xl bg-purple-50 dark:bg-purple-900/20 text-purple-600 dark:text-purple-400">
              <TrendingUp className="h-5 w-5" />
            </div>
            <span className="text-sm font-medium text-muted-foreground">Rendimiento Mes</span>
          </div>
          <p className="text-3xl font-heading font-bold mb-1 tabular-nums">{monthCount}</p>
          <p className="text-sm font-medium text-purple-600/80 dark:text-purple-400/80">Ventas completadas</p>
          <div className="absolute right-0 bottom-0 opacity-5 group-hover:opacity-10 transition-opacity translate-x-1/4 translate-y-1/4">
            <TrendingUp className="w-24 h-24" />
          </div>
        </div>
      </div>

      {/* Alerts */}
      {((pendingVerifications ?? 0) > 0 || (openDisputes ?? 0) > 0) && (
        <div className="space-y-4 pt-4 border-t border-border/40">
          <h2 className="font-heading font-semibold text-lg">Acción Requerida</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(pendingVerifications ?? 0) > 0 && (
              <Link
                href="/admin/verifications"
                className="group flex items-center gap-4 rounded-2xl border border-amber-200/50 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-800/50 p-4 transition-all hover:shadow-md hover:bg-amber-100 dark:hover:bg-amber-900/40"
              >
                <div className="w-10 h-10 rounded-full bg-amber-200 dark:bg-amber-800 flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5 text-amber-700 dark:text-amber-200" />
                </div>
                <div>
                  <h3 className="font-semibold text-amber-900 dark:text-amber-100 flex items-center gap-2">
                    Verificaciones Pendientes
                    <span className="px-2 py-0.5 rounded-full bg-amber-200 text-amber-900 text-xs">{pendingVerifications}</span>
                  </h3>
                  <p className="text-sm text-amber-700 dark:text-amber-300 group-hover:underline">Revisar solicitudes →</p>
                </div>
              </Link>
            )}
            
            {(openDisputes ?? 0) > 0 && (
              <Link
                href="/admin/disputes"
                className="group flex items-center gap-4 rounded-2xl border border-red-200/50 bg-red-50 dark:bg-red-900/20 dark:border-red-800/50 p-4 transition-all hover:shadow-md hover:bg-red-100 dark:hover:bg-red-900/40"
              >
                <div className="w-10 h-10 rounded-full bg-red-200 dark:bg-red-800 flex items-center justify-center shrink-0">
                  <AlertCircle className="w-5 h-5 text-red-700 dark:text-red-200" />
                </div>
                <div>
                  <h3 className="font-semibold text-red-900 dark:text-red-100 flex items-center gap-2">
                    Disputas Abiertas
                    <span className="px-2 py-0.5 rounded-full bg-red-200 text-red-900 text-xs">{openDisputes}</span>
                  </h3>
                  <p className="text-sm text-red-700 dark:text-red-300 group-hover:underline">Resolver conflictos →</p>
                </div>
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
