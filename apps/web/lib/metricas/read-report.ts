import { behaviorReportSchema, type BehaviorReport } from "@vicino/shared";

export type ReportResult = { estado: "desactivado" | "sin_acceso" | "requiere_verificacion" | "error" } | { estado: "disponible"; report: BehaviorReport };
export interface MetricsReadPort {
  authenticated: () => Promise<boolean>;
  authorized: (scope: "vendedor" | "admin") => Promise<boolean>;
  secondFactor: () => Promise<boolean>;
  read: (name: "obtener_metricas_vendedor" | "obtener_metricas_admin", days: 7 | 30) => Promise<{ data: unknown; error: unknown }>;
}

/** No cache shared between accounts; this port must use the current request's
 * user client. Independent role checks precede even an aggregate RPC. */
export async function readBehaviorReport(port: MetricsReadPort, scope: "vendedor" | "admin", days: 7 | 30, enabled: boolean): Promise<ReportResult> {
  if (!enabled) return { estado: "desactivado" };
  try {
    if (!await port.authenticated() || !await port.authorized(scope)) return { estado: "sin_acceso" };
    if (scope === "admin" && !await port.secondFactor()) return { estado: "requiere_verificacion" };
    const result = await port.read(scope === "admin" ? "obtener_metricas_admin" : "obtener_metricas_vendedor", days);
    if (result.error) return { estado: "error" };
    const report = behaviorReportSchema.safeParse(result.data);
    if (!report.success) return { estado: "error" };
    if (!report.data.panel_habilitado) return { estado: "desactivado" };
    return { estado: "disponible", report: report.data };
  } catch { return { estado: "error" }; }
}

/** Si el reporte ya trae las ventas de quien vende. Fuera del piloto, el panel
 * responde "disponible" con esa celda sin medir: ahí la página conserva sus
 * gráficas de ventas en vez de quitar una cifra que ya se podía ver. */
export function reporteTraeVentas(result: ReportResult): boolean {
  return result.estado === "disponible" && result.report.resumen.ventas.estado === "completo";
}

export function metricsPeriod(value: unknown): 7 | 30 { return value === "7" ? 7 : 30; }
