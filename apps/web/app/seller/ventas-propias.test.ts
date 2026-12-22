/**
 * Las ventas que un vendedor ve de su propia tienda (/seller y /seller/analytics).
 *
 * Dos fallos que esto vigila:
 *  - Con el panel de comportamiento encendido, las gráficas de ventas se
 *    quitaban a TODOS los vendedores, aunque el reporte solo trae las ventas de
 *    quienes están en el piloto. El resto se quedaba sin una cifra que ya tenía.
 *  - Los días y el mes se cortaban con la hora del servidor (UTC): una venta de
 *    las 21:00 en Puebla salía al día siguiente, y «Mes Actual» empezaba a las
 *    18:00 del último día del mes anterior.
 *
 * Se cargan las páginas reales. TZ=UTC reproduce el servidor de producción: en
 * un equipo con hora de México el segundo fallo no se ve.
 */
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { buscarElementos, cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../lib/pruebas/supabase-falso";
import { syntheticBehaviorReport } from "../../lib/metricas/fixtures";
import type { ReportResult } from "../../lib/metricas/read-report";

process.env.TZ = "UTC";

const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };

const venta = (completed_at: string, titulo: string): Fila =>
  ({ completed_at, precio_acordado: 100, products_services: { titulo } });

async function abrirEstadisticas(behavior: ReportResult, ventas: Fila[]) {
  const { cliente } = crearSupabaseFalso({
    usuario: VENDEDOR,
    tablas: { sale_confirmations: ventas, profiles: [{}] },
    rpc: { clics_enlaces_negocio_por_canal: () => ({ status: 200, body: [] }) },
  });
  const AnalyticsCharts = () => null;
  const { default: AnalyticsPage } = await cargarReal<{
    default: (props: { searchParams: Promise<{ periodo?: string }> }) => Promise<unknown>;
  }>("app/seller/analytics/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "next/dynamic": { default: () => AnalyticsCharts },
      "next/navigation": { redirect: espia() },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/metricas/read-report.server": { loadBehaviorReport: async () => behavior },
      "@/components/metricas/behavior-panel": { BehaviorPanel: () => null },
    },
  });
  const arbol = await AnalyticsPage({ searchParams: Promise.resolve({}) });
  return buscarElementos(arbol, AnalyticsCharts).map((elemento) => elemento.props);
}

/** El reporte de una cuenta fuera del piloto: «disponible», con las ventas sin medir. */
function reporteSinVentas(): ReportResult {
  const report = syntheticBehaviorReport();
  return { estado: "disponible", report: { ...report, resumen: { ...report.resumen, ventas: { estado: "sin_medicion" } } } };
}

const UNA_VENTA = [venta("2026-12-10T18:00:00+00:00", "Pan de muerto")];
const SIN_VENTAS_EN_EL_REPORTE: Array<[string, ReportResult]> = [
  ["panel apagado", { estado: "desactivado" }],
  ["cuenta fuera del piloto", reporteSinVentas()],
  ["reporte con error", { estado: "error" }],
  ["reporte sin acceso", { estado: "sin_acceso" }],
];

for (const [caso, behavior] of SIN_VENTAS_EN_EL_REPORTE) {
  test(`${caso}: el vendedor conserva las gráficas de sus ventas`, async () => {
    assert.deepEqual(await abrirEstadisticas(behavior, UNA_VENTA), [
      { dailyData: [{ date: "2026-12-10", ventas: 1 }], topProducts: [{ name: "Pan de muerto", ventas: 1 }] },
    ]);
  });
}

test("si el reporte ya trae las ventas, no se repiten en las gráficas", async () => {
  assert.deepEqual(await abrirEstadisticas({ estado: "disponible", report: syntheticBehaviorReport() }, UNA_VENTA), []);
});

test("las ventas se agrupan por día de Puebla, no por día UTC", async () => {
  const [graficas] = await abrirEstadisticas({ estado: "desactivado" }, [
    venta("2026-12-09T18:00:00+00:00", "Pan"), // 9-dic, 12:00
    venta("2026-12-10T03:00:00+00:00", "Pan"), // 9-dic, 21:00
    venta("2026-12-10T06:00:00+00:00", "Pan"), // 10-dic, 00:00
  ]);
  assert.deepEqual(graficas?.dailyData, [{ date: "2026-12-09", ventas: 2 }, { date: "2026-12-10", ventas: 1 }]);
});

/** Desde qué instante pide /seller las ventas de «Mes Actual». */
async function inicioDeMesActual(ahora: string): Promise<string> {
  mock.timers.enable({ apis: ["Date"], now: new Date(ahora) });
  try {
    const { cliente, peticiones } = crearSupabaseFalso({
      usuario: VENDEDOR,
      tablas: { profiles: [{ trust_level: "nuevo", trust_points: 0, average_rating: 0, reviews_count: 0, total_sales: 0 }] },
    });
    const { default: SellerOverviewPage } = await cargarReal<{ default: () => Promise<unknown> }>("app/seller/page.tsx", {
      aislarEntrada: { reales: ["@vicino/shared", "@/lib/rankings/periodos"] },
      stubs: {
        "next/navigation": { redirect: espia() },
        "@/lib/supabase/server": { createClient: async () => cliente },
      },
    });
    await SellerOverviewPage();
    const filtro = peticiones.map(({ url }) => new URL(url).searchParams.get("completed_at") ?? "").find(Boolean) ?? "";
    assert.match(filtro, /^gte\./, "la página ya no pide las ventas desde una fecha");
    return new Date(filtro.slice("gte.".length)).toISOString();
  } finally {
    mock.timers.reset();
  }
}

test("«Mes Actual» empieza a las 00:00 del día 1 en Puebla", async () => {
  assert.equal(await inicioDeMesActual("2026-12-15T18:00:00Z"), "2026-12-01T06:00:00.000Z");
});

test("«Mes Actual» no se reinicia a las 18:00 del último día del mes", async () => {
  // 30-nov, 20:00 en Puebla; en UTC ya es 1-dic.
  assert.equal(await inicioDeMesActual("2026-12-01T02:00:00Z"), "2026-11-01T06:00:00.000Z");
});
