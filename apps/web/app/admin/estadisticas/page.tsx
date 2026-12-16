import { ActivacionResumen } from "@/components/metricas/activacion-panel";
import { BehaviorPanel } from "@/components/metricas/behavior-panel";
import { InteraccionesSesionPanel } from "@/components/metricas/interacciones-sesion-panel";
import { RecorridoCompraPanel } from "@/components/metricas/recorrido-compra-panel";
import { activacionSchema, type ActivacionPanel } from "@/lib/admin/activacion-panel";
import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { recorridoCompraSchema, type RecorridoCompraPanel as CorteDeCompra } from "@/lib/admin/recorrido-compra-panel";
import { metricsPeriod } from "@/lib/metricas/read-report";
import { interaccionesPanelSchema, interaccionesSeccionesSchema, type InteraccionesPanel, type InteraccionesSecciones } from "@/lib/metricas/interacciones-sesion";
import { loadBehaviorReport } from "@/lib/metricas/read-report.server";

export const metadata = { title: "Estadísticas de administración" };

export default async function AdminEstadisticasPage({ searchParams }: {
  searchParams: Promise<{ periodo?: string }>;
}) {
  const { supabase } = await requireAdminPage();
  const dias = metricsPeriod((await searchParams).periodo);
  const [resultado, compra, interacciones, secciones, comportamiento] = await Promise.all([
    supabase.rpc("obtener_activacion_panel"),
    supabase.rpc("obtener_recorrido_compra_panel"),
    supabase.rpc("obtener_interacciones_panel"),
    supabase.rpc("obtener_interacciones_secciones_panel"),
    loadBehaviorReport("admin", dias),
  ]);
  const analisis = activacionSchema.safeParse(resultado.data);
  let activacion: ActivacionPanel = { estado: "error" };
  if (resultado.error?.code === "PGRST202") activacion = { estado: "sin_medicion" };
  else if (!resultado.error && analisis.success) activacion = analisis.data;
  const corteCompra = recorridoCompraSchema.safeParse(compra.data);
  let recorridoCompra: CorteDeCompra = { estado: "error" };
  if (compra.error?.code === "PGRST202") recorridoCompra = { estado: "sin_medicion" };
  else if (!compra.error && corteCompra.success) recorridoCompra = corteCompra.data;
  const corteInteracciones = interaccionesPanelSchema.safeParse(interacciones.data);
  let interaccionesSesion: InteraccionesPanel = { estado: "error" };
  if (interacciones.error?.code === "PGRST202") interaccionesSesion = { estado: "sin_medicion" };
  else if (!interacciones.error && corteInteracciones.success) interaccionesSesion = corteInteracciones.data;
  const corteSecciones = interaccionesSeccionesSchema.safeParse(secciones.data);
  let interaccionesSecciones: InteraccionesSecciones | undefined;
  if (secciones.error?.code !== "PGRST202") {
    interaccionesSecciones = !secciones.error && corteSecciones.success ? corteSecciones.data : { estado: "error" };
  }

  return (
    <div className="space-y-5">
      <h1 className="font-heading text-2xl font-semibold">Estadísticas</h1>
      <ActivacionResumen dato={activacion} />
      <RecorridoCompraPanel dato={recorridoCompra} />
      <InteraccionesSesionPanel dato={interaccionesSesion} secciones={interaccionesSecciones} />
      <BehaviorPanel result={comportamiento} scope="admin" days={dias} />
    </div>
  );
}
