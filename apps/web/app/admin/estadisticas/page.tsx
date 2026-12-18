import { ActivacionResumen } from "@/components/metricas/activacion-panel";
import { BehaviorPanel } from "@/components/metricas/behavior-panel";
import { EstadisticasCategoriasPanel } from "@/components/metricas/estadisticas-categorias-panel";
import { EncabezadoEstadisticas, EstadisticasPanel } from "@/components/metricas/estadisticas-panel";
import { RecorridoCompraPanel } from "@/components/metricas/recorrido-compra-panel";
import { RespuestaConsultasPanel } from "@/components/metricas/respuesta-consultas-panel";
import { activacionSchema, type ActivacionPanel } from "@/lib/admin/activacion-panel";
import { enlaceEstadisticas, seleccionarEstadisticas, subseccionUsaDominio } from "@/lib/admin/estadisticas-catalogo";
import { estadisticasCategoriasSchema } from "@/lib/admin/estadisticas-categorias";
import { estadisticasDominioSchema } from "@/lib/admin/estadisticas-dominio";
import { estadisticasVentasChatSchema } from "@/lib/admin/estadisticas-ventas-chat";
import { respuestaConsultasSchema, type RespuestaConsultasPanel as CorteRespuesta } from "@/lib/admin/respuesta-consultas-panel";
import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { recorridoCompraSchema, type RecorridoCompraPanel as CorteDeCompra } from "@/lib/admin/recorrido-compra-panel";
import { metricsPeriod } from "@/lib/metricas/read-report";
import { interaccionesPanelSchema, interaccionesSeccionesSchema, type InteraccionesSecciones } from "@/lib/metricas/interacciones-sesion";
import { loadBehaviorReport } from "@/lib/metricas/read-report.server";
import { AvisoSegundoFactor } from "@/components/admin/aviso-segundo-factor";

export const metadata = { title: "Estadísticas de administración" };

export default async function AdminEstadisticasPage({ searchParams }: {
  searchParams: Promise<{ periodo?: string; seccion?: string; subseccion?: string }>;
}) {
  const { supabase } = await requireAdminPage();
  const { seccion, subseccion, periodo } = await searchParams;

  if (seccion === "categorias") {
    const resultado = await supabase.rpc("obtener_estadisticas_categorias");
    const categorias = estadisticasCategoriasSchema.safeParse(resultado.data);
    return (
      <div className="space-y-4">
        <EncabezadoEstadisticas titulo="Categorías" regresar={{ href: enlaceEstadisticas(), etiqueta: "Volver a Estadísticas" }} />
        <EstadisticasCategoriasPanel datos={!resultado.error && categorias.success ? categorias.data : undefined}
          error={resultado.error?.code !== "PGRST202" && (Boolean(resultado.error) || !categorias.success)} />
      </div>
    );
  }

  if (seccion === "general" || (!seccion && periodo)) {
    const dias = metricsPeriod(periodo);
    const [resultado, respuestaConsultasRes, compra, comportamiento] = await Promise.all([
      supabase.rpc("obtener_activacion_panel"),
      supabase.rpc("obtener_respuesta_consultas_panel"),
      supabase.rpc("obtener_recorrido_compra_panel"),
      loadBehaviorReport("admin", dias),
    ]);
    const analisis = activacionSchema.safeParse(resultado.data);
    let activacion: ActivacionPanel = { estado: "error" };
    if (resultado.error?.code === "PGRST202") activacion = { estado: "sin_medicion" };
    else if (!resultado.error && analisis.success) activacion = analisis.data;
    const analisisRespuesta = respuestaConsultasSchema.safeParse(respuestaConsultasRes.data);
    let respuestaConsultas: CorteRespuesta = { estado: "error" };
    if (respuestaConsultasRes.error?.code === "PGRST202") respuestaConsultas = { estado: "sin_medicion" };
    else if (!respuestaConsultasRes.error && analisisRespuesta.success) respuestaConsultas = analisisRespuesta.data;
    const corteCompra = recorridoCompraSchema.safeParse(compra.data);
    let recorridoCompra: CorteDeCompra = { estado: "error" };
    if (compra.error?.code === "PGRST202") recorridoCompra = { estado: "sin_medicion" };
    else if (!compra.error && corteCompra.success) recorridoCompra = corteCompra.data;

    return (
      <div className="space-y-5">
        <EncabezadoEstadisticas titulo="Indicadores generales" regresar={{ href: enlaceEstadisticas(), etiqueta: "Volver a Estadísticas" }} />
        <ActivacionResumen dato={activacion} />
        <RespuestaConsultasPanel dato={respuestaConsultas} />
        <RecorridoCompraPanel dato={recorridoCompra} />
        <BehaviorPanel result={comportamiento} scope="admin" days={dias} />
        {/* Sesión en aal1: el panel solo dice que falta el segundo factor y el
            enlace a la pantalla para darlo va justo debajo (fuera del panel). */}
        {comportamiento.estado === "requiere_verificacion" && <AvisoSegundoFactor />}
      </div>
    );
  }

  const { area, grupo } = seleccionarEstadisticas(seccion, subseccion);
  if (!grupo) return <EstadisticasPanel seccion={area?.id} />;

  const [interacciones, confirmaciones, dominioRes] = await Promise.all([
    supabase.rpc("obtener_interacciones_secciones_panel"),
    area?.id === "chat" && grupo.id === "confirmaciones-de-venta"
      ? supabase.rpc("obtener_estadisticas_ventas_chat") : null,
    subseccionUsaDominio(grupo) ? supabase.rpc("obtener_estadisticas_dominio_panel") : null,
  ]);
  const corte = interaccionesSeccionesSchema.safeParse(interacciones.data);
  let dato: InteraccionesSecciones = !interacciones.error && corte.success ? corte.data : { estado: "error" };
  if (interacciones.error?.code === "PGRST202") {
    const anterior = await supabase.rpc("obtener_interacciones_panel");
    const legado = interaccionesPanelSchema.safeParse(anterior.data);
    if (!anterior.error && legado.success && legado.data.estado === "disponible") {
      const { inicio, fin, filas, pantallas } = legado.data;
      dato = {
        estado: "disponible", desde: inicio, hasta: fin,
        secciones: pantallas.map(({ pantalla, personas }) => ({
          seccion: pantalla, personas,
          filas: filas.filter(fila => fila.evento.startsWith(`${pantalla}_`)).map(fila => ({ ...fila, ultima_hora: null })),
        })),
      };
    } else if (anterior.error?.code === "PGRST202") dato = { estado: "sin_medicion" };
    else if (!anterior.error && legado.success) {
      dato = legado.data.estado === "cobertura_parcial" ? { estado: "cobertura_parcial" } : { estado: "sin_medicion" };
    }
  }
  const ventas = estadisticasVentasChatSchema.safeParse(confirmaciones?.data);
  const dominio = estadisticasDominioSchema.safeParse(dominioRes?.data);
  return (
    <EstadisticasPanel seccion={area?.id} subseccion={grupo.id} dato={dato}
      ventas={!confirmaciones?.error && ventas.success ? ventas.data : undefined}
      dominio={!dominioRes?.error && dominio.success ? dominio.data : undefined} />
  );
}
