import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { createAdminClient } from "@/lib/supabase/admin";
import { contarComunidad } from "@/lib/admin/metricas-comunidad";
import {
  actividadPeriodo,
  actividadSchema,
  presenciaSchema,
  type PresenciaPanel,
} from "@/lib/admin/actividad-panel";
import { avisoSinMarcar, notaDeComunidad } from "@/lib/admin/cuentas-fuera-de-metricas";
import { loadBehaviorReport } from "@/lib/metricas/read-report.server";
import { metricsPeriod } from "@/lib/metricas/read-report";
import { BehaviorPanel } from "@/components/metricas/behavior-panel";
import { HistorialActividad } from "@/components/metricas/historial-actividad";
import { InventarioVentas, PorAtender, ResumenAdmin } from "@/components/metricas/resumen-admin";

export const metadata = { title: "Panel de admin" };

type AdminClient = Awaited<ReturnType<typeof requireAdminPage>>["supabase"];

async function cargarActividad(supabase: AdminClient, periodo: ReturnType<typeof actividadPeriodo>) {
  const [historial, enVivo] = await Promise.all([
    supabase.rpc("obtener_actividad_panel", { p_inicio: periodo.inicio, p_fin: periodo.fin }),
    process.env.VICINO_ADMIN_PRESENCE_ENABLED === "false" ? null : supabase.rpc("obtener_presencia_panel"),
  ]);
  const dias = actividadSchema.safeParse(historial.data);
  const ahora = presenciaSchema.safeParse(enVivo?.data);
  const presencia: PresenciaPanel = enVivo === null ? { estado: "desactivado" }
    : enVivo.error || !ahora.success ? { estado: "error" } : ahora.data;

  if (historial.error || !dias.success) return { estado: "error", presencia, actividad: null } as const;
  return { estado: "disponible", presencia, actividad: dias.data } as const;
}

async function cargarComunidad(supabase: AdminClient) {
  // Usuarios reales: sin las cuentas de public.cuentas_internas (equipo, prueba
  // y demostracion), el mismo criterio de las metricas para terceros.
  const resultado = await contarComunidad(createAdminClient());
  if (resultado.ok) {
    const { usuarios, conModoVendedor, excluidas, sinMarcar } = resultado.conteo;
    return {
      usuarios,
      vendedores: conModoVendedor,
      nota: notaDeComunidad(excluidas) ?? undefined,
      avisoSinMarcar: avisoSinMarcar(sinMarcar),
      aviso: false,
    };
  }

  const [todos, vendedores] = await Promise.all([
    supabase.from("profiles").select("id", { count: "exact", head: true }),
    supabase.from("profiles").select("id", { count: "exact", head: true }).eq("es_vendedor", true),
  ]);
  return {
    usuarios: todos.error ? null : todos.count,
    vendedores: vendedores.error ? null : vendedores.count,
    nota: todos.error ? "No se pudo contar la comunidad." : "Incluye las cuentas internas. El filtro no está disponible.",
    avisoSinMarcar: null,
    aviso: true,
  };
}

export default async function AdminDashboardPage({ searchParams }: {
  searchParams: Promise<{ periodo?: string; vista?: string; desfase?: string }>;
}) {
  // La navegación RSC parcial también tiene que comprobar el rol antes de crear el cliente de servicio.
  const { supabase } = await requireAdminPage();
  const params = await searchParams;
  const ahora = new Date();
  const periodo = actividadPeriodo(params.vista, params.desfase, ahora);
  const diasComportamiento = metricsPeriod(params.periodo);
  const inicioMes = `${actividadPeriodo("mensual", "0", ahora).inicio}T00:00:00-06:00`;

  const [actividad, comunidad, behavior, inventario, todas, mes, verificaciones, disputas, reportes] = await Promise.all([
    cargarActividad(supabase, periodo),
    cargarComunidad(supabase),
    loadBehaviorReport("admin", diasComportamiento),
    supabase.from("products_services").select("id", { count: "exact", head: true }).eq("estatus", "disponible"),
    supabase.from("sale_confirmations").select("precio_acordado", { count: "exact" }).eq("status", "completed"),
    supabase.from("sale_confirmations").select("id", { count: "exact", head: true }).eq("status", "completed").gte("completed_at", inicioMes),
    // NULL también cuenta como pendiente, igual que en verifyDocument.
    supabase.from("seller_verification").select("id", { count: "exact", head: true }).or("status.is.null,status.eq.pending"),
    supabase.from("disputes").select("id", { count: "exact", head: true }).in("status", ["open", "under_review"]),
    supabase.from("reports").select("id", { count: "exact", head: true }).eq("status", "pending"),
  ]);

  // PostgREST limita el número de filas. Evita publicar un total parcial como completo.
  const volumen = todas.data && todas.data.length === todas.count
    ? todas.data.reduce((suma, venta) => suma + Number(venta.precio_acordado), 0)
    : null;

  return (
    <div className="space-y-5 md:space-y-7">
      <ResumenAdmin
        presencia={actividad.presencia}
        cuentas={comunidad.usuarios}
        vendedores={comunidad.vendedores}
        notaComunidad={comunidad.nota}
        ayer={actividad.actividad?.ayer ?? null}
        ventasMes={mes.count}
      />
      {comunidad.aviso && <p role="status" className="text-sm text-muted-foreground">{comunidad.nota}</p>}
      {comunidad.avisoSinMarcar && (
        <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-300">{comunidad.avisoSinMarcar}</p>
      )}
      <PorAtender verificaciones={verificaciones.count} disputas={disputas.count} reportes={reportes.count} />
      <HistorialActividad datos={actividad.actividad} periodo={periodo} estado={actividad.estado} />
      {(behavior.estado === "disponible" || behavior.estado === "error") && (
        <details className="rounded-2xl border border-border/55 bg-card px-3">
          <summary className="min-h-11 cursor-pointer py-3 text-lg font-heading font-semibold">Análisis</summary>
          <div className="pb-4"><BehaviorPanel result={behavior} scope="admin" days={diasComportamiento} /></div>
        </details>
      )}
      <InventarioVentas publicaciones={inventario.count} ventas={todas.count} volumen={volumen} />
    </div>
  );
}
