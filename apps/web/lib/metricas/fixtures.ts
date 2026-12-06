import type { BehaviorReport, MetricCell } from "@vicino/shared";

/** Synthetic values used exclusively by isolated tests. No accounts or API. */
export function syntheticBehaviorReport(): BehaviorReport {
  const c = (valor: number): MetricCell => ({ estado: "completo", valor });
  const hidden: MetricCell = { estado: "muestra_insuficiente" };
  const summary = { impresiones: c(20), ctr_explorar: { estado: "completo" as const, valor: 0.75, numerador: 15, denominador: 20 }, conversion_ficha_contacto: { estado: "completo" as const, valor: 0.5, numerador: 10, denominador: 20 }, aperturas: c(20), visitantes: c(15), contactos: c(10), respuestas: hidden, ventas: c(2), unidades: c(6), favoritos_nuevos: c(5) };
  const period = { dias: 7 as const, inicio: "2026-11-16T06:00:00Z", fin: "2026-11-23T06:00:00Z", zona: "America/Mexico_City" as const };
  return {
    version: 1, estado: "completo", corte: "2026-12-02T12:00:00Z", inicio_cobertura: "2026-11-01T06:00:00Z",
    periodo: period, periodo_operativo: period, captura_habilitada: false, panel_habilitado: true, resumen: summary,
    publicaciones: [
      { id: "00000000-0000-4000-8000-000000000001", tipo: "producto", titulo: "Publicación de ejemplo", ...summary },
      { id: "00000000-0000-4000-8000-000000000002", tipo: "servicio", titulo: "Publicación de ejemplo", ...summary },
    ],
    embudo: { estado: "muestra_insuficiente", unidad: "pareja_cuenta_publicacion", ventana_horas: 168, etapas: { impresiones: c(20), aperturas: c(15), contactos: c(10), respuestas: hidden, ventas: hidden } },
    activos_por_accion: c(15), visitas_autenticadas: c(20), vendedores_con_rol: c(8),
    retencion_d7: { estado: "completo", cohortes: [{ dia: "2026-11-16", estado: "completo", numerador: 5, denominador: 10, tasa: 0.5 }, { dia: "2026-11-17", estado: "sin_medicion" }] },
    origen_registros: { estado: "parcial", canales: [{ canal: "whatsapp", medio: "qr", estado: "completo", valor: 5 }, { canal: "desconocido", medio: "desconocido", estado: "muestra_insuficiente" }] },
  };
}
