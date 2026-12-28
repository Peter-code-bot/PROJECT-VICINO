/**
 * Las ventas que un vendedor ve de su propia tienda (/seller y /seller/analytics).
 *
 * Los fallos que esto vigila:
 *  - Con el panel de comportamiento encendido, las gráficas de ventas se
 *    quitaban a TODOS los vendedores, aunque el reporte solo trae las ventas de
 *    quienes están en el piloto. El resto se quedaba sin una cifra que ya tenía.
 *  - Los días y el mes se cortaban con la hora del servidor (UTC): una venta de
 *    las 21:00 en Puebla salía al día siguiente, y «Mes Actual» empezaba a las
 *    18:00 del último día del mes anterior. «Últimos 30 días» empezaba a la
 *    hora en que se abría la página y dejaba el primer día incompleto.
 *  - Dos publicaciones con el mismo título se sumaban como una.
 *  - Un fallo al leer se pintaba como «Sin ventas» o «Todavía no tienes enlaces».
 *
 * Se cargan las páginas reales. TZ=UTC reproduce el servidor de producción: en
 * un equipo con hora de México el fallo de los días no se ve.
 */
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type Peticion, type RespuestaFalsa } from "../../lib/pruebas/supabase-falso";
import { syntheticBehaviorReport } from "../../lib/metricas/fixtures";
import type { ReportResult } from "../../lib/metricas/read-report";

process.env.TZ = "UTC";

const VENDEDOR = { id: "00000000-0000-4000-8000-0000000000b1" };

const venta = (completed_at: string, titulo: string, product_id = titulo): Fila =>
  ({ completed_at, product_id, products_services: { titulo } });

/** Desde qué instante se pidieron las ventas. */
function desdeCuando(peticiones: Peticion[]): string {
  const filtro = peticiones.map(({ url }) => new URL(url).searchParams.get("completed_at") ?? "").find(Boolean) ?? "";
  assert.match(filtro, /^gte\./, "la página ya no pide las ventas desde una fecha");
  return new Date(filtro.slice("gte.".length)).toISOString();
}

/** Como PostgREST: el tramo que se pide, y nunca mas de mil filas. */
const porTramos = (filas: Fila[]) => (url: URL) => filas.slice(Number(url.searchParams.get("offset") ?? 0)).slice(0, 1000);

async function estadisticas(
  behavior: ReportResult, ventas: Fila[], errores: Record<string, RespuestaFalsa> = {},
  { clics = {}, perfil = {}, visitas = { canales: {}, publicaciones: [] }, publicaciones = [] }:
    { clics?: Record<string, number>; perfil?: Fila; visitas?: unknown; publicaciones?: Fila[] } = {},
) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: VENDEDOR,
    tablas: {
      sale_confirmations: porTramos(ventas), profiles: [perfil], products_services: publicaciones,
      clics_enlaces_negocio: ({ searchParams }) =>
        Array.from({ length: clics[(searchParams.get("canal") ?? "").replace("eq.", "")] ?? 0 }, (_, i) => ({ id: String(i) })),
    },
    errores,
    rpc: { mis_visitas_por_canal: () => errores.mis_visitas_por_canal ?? { status: 200, body: visitas } },
  });
  const AnalyticsCharts = () => null;
  const sentry = sentryEspia();
  const { default: AnalyticsPage } = await cargarReal<{
    default: (props: { searchParams: Promise<{ periodo?: string }> }) => Promise<ReactElement>;
  }>("app/seller/analytics/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "./graficas-diferidas": { GraficasDiferidas: AnalyticsCharts },
      "next/navigation": { redirect: espia() },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/metricas/read-report.server": { loadBehaviorReport: async () => behavior },
      "@/components/metricas/behavior-panel": { BehaviorPanel: () => null },
    },
  });
  const arbol = await AnalyticsPage({ searchParams: Promise.resolve({}) });
  return {
    graficas: buscarElementos(arbol, AnalyticsCharts).map((elemento) => elemento.props),
    html: renderToStaticMarkup(arbol),
    peticiones,
    reportes: sentry.captureException.llamadas.map(([, opciones]) => opciones?.tags),
  };
}

/** Las gráficas vistas el 21-dic a las 20:00 en Puebla; en UTC ya es 22-dic. */
async function abrirEstadisticas(behavior: ReportResult, ventas: Fila[]) {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T02:00:00Z") });
  try {
    return (await estadisticas(behavior, ventas)).graficas;
  } finally {
    mock.timers.reset();
  }
}

type Dia = { date: string; ventas: number };
const diasConVentas = (graficas?: Record<string, unknown>) => (graficas?.dailyData as Dia[]).filter(({ ventas }) => ventas > 0);

/** Un reporte «disponible» sin las ventas, como el que recibía quien vende fuera del piloto hasta 20261223120000. */
function reporteSinVentas(): ReportResult {
  const report = syntheticBehaviorReport();
  return { estado: "disponible", report: { ...report, resumen: { ...report.resumen, ventas: { estado: "sin_medicion" } } } };
}

const UNA_VENTA = [venta("2026-12-10T18:00:00+00:00", "Pan de muerto")];
const SIN_VENTAS_EN_EL_REPORTE: Array<[string, ReportResult]> = [
  ["panel apagado", { estado: "desactivado" }],
  ["reporte sin las ventas", reporteSinVentas()],
  ["reporte con error", { estado: "error" }],
  ["reporte sin acceso", { estado: "sin_acceso" }],
];

for (const [caso, behavior] of SIN_VENTAS_EN_EL_REPORTE) {
  test(`${caso}: el vendedor conserva las gráficas de sus ventas`, async () => {
    const [graficas, ...otras] = await abrirEstadisticas(behavior, UNA_VENTA);
    assert.deepEqual(diasConVentas(graficas), [{ date: "2026-12-10", ventas: 1 }]);
    assert.deepEqual(graficas?.topProducts, [{ id: "Pan de muerto", name: "Pan de muerto", ventas: 1 }]);
    assert.deepEqual(otras, []);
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
  assert.deepEqual(diasConVentas(graficas), [{ date: "2026-12-09", ventas: 2 }, { date: "2026-12-10", ventas: 1 }]);
});

test("los días sin ventas salen en cero: la línea no une solo los días con ventas", async () => {
  const [graficas] = await abrirEstadisticas({ estado: "desactivado" }, UNA_VENTA);
  const dias = graficas?.dailyData as Dia[];
  assert.equal(dias.length, 30);
  assert.deepEqual([dias[0], dias.at(-1)], [{ date: "2026-11-22", ventas: 0 }, { date: "2026-12-21", ventas: 0 }]);
  assert.deepEqual(dias.map(({ date }) => date), dias.map(({ date }) => date).sort());
  assert.equal(new Set(dias.map(({ date }) => date)).size, 30);
});

test("sin ninguna venta no sale una línea en cero: la pantalla dice que no hubo", async () => {
  const [graficas] = await abrirEstadisticas({ estado: "desactivado" }, []);
  assert.deepEqual(graficas?.dailyData, []);
});

test("dos publicaciones con el mismo título no se suman como una", async () => {
  const [graficas] = await abrirEstadisticas({ estado: "desactivado" }, [
    venta("2026-12-09T18:00:00+00:00", "Pan", "pan-de-ayer"),
    venta("2026-12-09T19:00:00+00:00", "Pan", "pan-de-hoy"),
    venta("2026-12-10T18:00:00+00:00", "Pan", "pan-de-hoy"),
  ]);
  assert.deepEqual(graficas?.topProducts, [
    { id: "pan-de-hoy", name: "Pan", ventas: 2 },
    { id: "pan-de-ayer", name: "Pan", ventas: 1 },
  ]);
});

async function cargarGraficas() {
  const piezas = ["LineChart", "Line", "BarChart", "Bar", "XAxis", "YAxis", "CartesianGrid", "Tooltip", "ResponsiveContainer"];
  const recharts = Object.fromEntries(piezas.map((pieza) => [pieza, () => null]));
  const { AnalyticsCharts } = await cargarReal<{ AnalyticsCharts: (props: object) => ReactElement }>(
    "app/seller/analytics/analytics-charts.tsx",
    { stubs: { recharts } },
  );
  return { recharts, AnalyticsCharts };
}

test("las fechas se leen «22 dic», también en un equipo con hora de Puebla", async () => {
  process.env.TZ = "America/Mexico_City";
  try {
    const { recharts, AnalyticsCharts } = await cargarGraficas();
    const arbol = AnalyticsCharts({ dailyData: [{ date: "2026-12-22", ventas: 1 }], topProducts: [] });
    const eje = buscarElementos(arbol, recharts.XAxis)[0]?.props;
    const recuadro = buscarElementos(arbol, recharts.Tooltip)[0]?.props;
    assert.equal((eje?.tickFormatter as (valor: unknown) => string)("2026-12-22"), "22 dic");
    assert.equal((recuadro?.labelFormatter as (valor: unknown) => string)("2026-12-01"), "1 dic");
  } finally {
    process.env.TZ = "UTC";
  }
});

test("la gráfica no confunde dos productos con el mismo título", async () => {
  const { recharts, AnalyticsCharts } = await cargarGraficas();
  const productos: Array<Record<string, unknown>> = [
    { id: "pan-de-hoy", name: "Pan", ventas: 2 },
    { id: "pan-de-ayer", name: "Pan", ventas: 1 },
  ];
  const arbol = AnalyticsCharts({ dailyData: [], topProducts: productos });
  const eje = buscarElementos(arbol, recharts.YAxis)[0]?.props;
  const recuadro = buscarElementos(arbol, recharts.Tooltip)[0]?.props;
  // recharts busca la fila del recuadro por esta clave: si se repite, enseña la cifra del primero.
  const claves = productos.map((producto) => producto[String(eje?.dataKey)]);
  assert.equal(new Set(claves).size, 2);
  const titulos = (formato: unknown) => claves.map((clave) => (formato as (valor: unknown) => string)(clave));
  assert.deepEqual(titulos(eje?.tickFormatter), ["Pan", "Pan"]);
  assert.deepEqual(titulos(recuadro?.labelFormatter), ["Pan", "Pan"]);
});

test("los 30 días empiezan a las 00:00 de Puebla, no a la hora en que se abre la página", async () => {
  // 21-dic, 20:00 en Puebla; en UTC ya es 22-dic. Con hoy, 30 días: desde el 22-nov.
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T02:00:00Z") });
  try {
    assert.equal(desdeCuando((await estadisticas({ estado: "desactivado" }, [])).peticiones), "2026-11-22T06:00:00.000Z");
  } finally {
    mock.timers.reset();
  }
});

const FALLO: RespuestaFalsa = {
  status: 500,
  body: { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null },
};

test("si no se pueden leer las ventas, lo dice en vez de pintar las gráficas vacías", async () => {
  const { graficas, html, reportes } = await estadisticas({ estado: "desactivado" }, [], { sale_confirmations: FALLO });
  assert.deepEqual(graficas, []);
  assert.match(html, /role="status"[^>]*>No pudimos cargar tus ventas ahora\. Recarga la página en un momento\.</);
  assert.deepEqual(reportes, [{ surface: "seller-analytics", query: "sale_confirmations" }]);
});

test("si no se pueden leer los enlaces, no dice que no hay ninguno", async () => {
  const { graficas, html, reportes } = await estadisticas({ estado: "desactivado" }, UNA_VENTA, { profiles: FALLO });
  assert.equal(graficas.length, 1);
  assert.doesNotMatch(html, /Todavía no tienes enlaces/);
  assert.match(html, /role="status"[^>]*>No pudimos cargar tus enlaces ahora\. Recarga la página en un momento\.</);
  assert.deepEqual(reportes, [{ surface: "seller-analytics", query: "profiles" }]);
});

test("si no se pueden leer los clics, lo dice y lo reporta", async () => {
  const { graficas, html, reportes } = await estadisticas({ estado: "desactivado" }, UNA_VENTA, { clics_enlaces_negocio: FALLO }, { perfil: { whatsapp_numero: "522221234567" } });
  assert.equal(graficas.length, 1);
  assert.match(html, /role="status"[^>]*>No pudimos cargar los clics ahora\. Recarga la página en un momento\.</);
  assert.match(html, /aria-label="No disponible"/, "una cifra que no se leyo no sale como cero");
  assert.deepEqual(reportes, [{ surface: "seller-analytics", query: "clics_enlaces_negocio" }]);
});

test("con mas de mil ventas en 30 dias se cuentan todas", async () => {
  const muchas = Array.from({ length: 2345 }, (_, i) => venta(i < 2000 ? "2026-12-09T18:00:00+00:00" : "2026-12-10T18:00:00+00:00", "Pan"));
  const [graficas] = await abrirEstadisticas({ estado: "desactivado" }, muchas);
  assert.deepEqual(diasConVentas(graficas), [{ date: "2026-12-09", ventas: 2000 }, { date: "2026-12-10", ventas: 345 }]);
  assert.deepEqual(graficas?.topProducts, [{ id: "Pan", name: "Pan", ventas: 2345 }]);
});

test("si falla un tramo de las ventas, lo dice en vez de enseñar las de los otros", async () => {
  const muchas = Array.from({ length: 1500 }, () => UNA_VENTA[0]!);
  const { cliente } = crearSupabaseFalso({
    usuario: VENDEDOR,
    tablas: { sale_confirmations: porTramos(muchas) },
    errores: { sale_confirmations: (url) => (url.searchParams.get("offset") === "1000" ? FALLO : undefined) },
  });
  const { ventasDesde } = await cargarReal<typeof import("./analytics/lecturas")>("app/seller/analytics/lecturas.ts", {});
  const { data, error } = await ventasDesde(cliente as never, VENDEDOR.id, "2026-11-22T00:00:00-06:00");
  assert.equal(data, null);
  assert.equal(error?.code, "57014");
});

test("los clics salen de la base ya contados, por canal, y de los mismos 30 dias completos que las ventas", async () => {
  // 21-dic, 20:00 en Puebla; en UTC ya es 22-dic.
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T02:00:00Z") });
  try {
    const { html, peticiones } = await estadisticas({ estado: "desactivado" }, [], {}, {
      clics: { whatsapp: 1204, tiktok: 3 }, perfil: { whatsapp_numero: "522221234567", instagram_usuario: "mi.tienda" },
    });
    assert.deepEqual([...html.matchAll(/leading-none">(\d+)<\/p><p[^>]*>([^<]+)</g)].map(([, cifra, canal]) => [canal, cifra]),
      [["Instagram", "0"], ["WhatsApp", "1204"], ["TikTok", "3"]]);
    const deClics = peticiones.filter(({ recurso }) => recurso === "clics_enlaces_negocio").map(({ url }) => new URL(url).searchParams);
    assert.ok(deClics.length > 0);
    for (const filtros of deClics) {
      assert.equal(filtros.get("vendedor_id"), `eq.${VENDEDOR.id}`);
      assert.equal(new Date((filtros.get("created_at") ?? "").replace("gte.", "")).toISOString(), "2026-11-22T06:00:00.000Z");
      assert.equal(filtros.get("limit"), "1", "se pide la cuenta, no los clics");
    }
  } finally {
    mock.timers.reset();
  }
});

const texto = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

test("dice de dónde llegó la gente en palabras de todos los días, de los mismos 30 días", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T02:00:00Z") });
  try {
    const { html, peticiones, reportes } = await estadisticas({ estado: "desactivado" }, [], {}, { visitas: {
      canales: { instagram: 12, impreso: 1, otro: 3 },
      publicaciones: [
        { id: "p1", titulo: "Pan de muerto", canales: { impreso: 1, instagram: 9 } },
        { id: "p2", titulo: "Flores", canales: { instagram: 3, otro: 3 } },
      ],
    } });
    const dicho = texto(html).replaceAll("|", "");
    assert.match(dicho, /De Instagram: 12De lo impreso: 1De otro lugar: 3/);
    assert.match(dicho, /Pan de muerto: Instagram 9, Impreso 1Flores: Instagram 3, Otro 3/);
    assert.doesNotMatch(dicho, /De Facebook|De WhatsApp|Todavía no contamos|utm|canal/);
    assert.deepEqual(peticiones.find(({ recurso }) => recurso === "rpc/mis_visitas_por_canal")?.cuerpo, { p_desde: "2026-11-22" });
    assert.deepEqual(reportes, []);
  } finally {
    mock.timers.reset();
  }
});

test("sin visitas por enlace no dice que nadie vino, y sí dónde sacar uno; si no se pueden leer, lo dice y lo reporta", async () => {
  assert.match((await estadisticas({ estado: "desactivado" }, [])).html, /Todavía no contamos visitas por tus enlaces[^<]*«Enlace y QR»/);
  for (const [fallos, visitas] of [[{ mis_visitas_por_canal: FALLO }, undefined], [{}, { canales: null }]] as const) {
    const { html, reportes } = await estadisticas({ estado: "desactivado" }, [], fallos, { visitas });
    assert.doesNotMatch(html, /Todavía no contamos/);
    assert.match(html, /role="status"[^>]*>No pudimos cargar de dónde llegaron ahora\. Recarga la página en un momento\.</);
    assert.deepEqual(reportes, [{ surface: "seller-analytics", query: "mis_visitas_por_canal" }]);
  }
});

const COMPLETA: Fila = {
  id: "bien", titulo: "Completa", tipo: "producto", descripcion: "Recién hecho", precio: 20,
  imagen_principal: "a.jpg", galeria_imagenes: ["a.jpg", "b.jpg"], updated_at: "2026-12-20T18:00:00Z",
};
const mejoras = async (publicaciones: Fila[]) => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T18:00:00Z") });
  try {
    return await estadisticas({ estado: "desactivado" }, [], {}, { publicaciones });
  } finally {
    mock.timers.reset();
  }
};

test("dice qué mejorar en cada publicación, lo que más ayuda primero, con el botón para arreglarlo", async () => {
  const { html, peticiones } = await mejoras([
    COMPLETA,
    { ...COMPLETA, id: "vieja", titulo: "Vieja", updated_at: "2026-09-23T18:00:00Z" },
    { ...COMPLETA, id: "una", titulo: "Una foto", galeria_imagenes: ["a.jpg"] },
    { ...COMPLETA, id: "video", titulo: "Un video", galeria_imagenes: ["a.mp4"] },
    { ...COMPLETA, id: "precio", titulo: "Sin precio", precio: null },
    { ...COMPLETA, id: "nada", titulo: "Vacía", imagen_principal: null, galeria_imagenes: null, descripcion: " " },
  ]);
  const dicho = texto(html);
  const orden = ["Vacía|No tiene fotos. No tiene descripción.|Mejorar", "Sin precio|No dice el precio.|Mejorar",
    "Una foto|Solo tiene una foto.|Mejorar", "Un video|Solo tiene un video.|Mejorar",
    "Vieja|Lleva 90 días sin cambios: revisa que siga al día.|Mejorar"].map((renglon) => dicho.indexOf(renglon));
  assert.deepEqual(orden, [...orden].sort((a, b) => a - b));
  assert.ok(!orden.includes(-1), dicho);
  assert.match(html, /aria-label="Mejorar Vacía"[^>]*href="\/vender\/nada\/editar"|href="\/vender\/nada\/editar"[^>]*aria-label="Mejorar Vacía"/);
  assert.doesNotMatch(dicho, /Completa|por mejorar en/);
  const pedida = new URL(peticiones.find(({ recurso }) => recurso === "products_services")!.url).searchParams;
  assert.deepEqual([pedida.get("creador_id"), pedida.get("estatus")], [`eq.${VENDEDOR.id}`, "eq.disponible"]);
});

test("enseña cinco y dice cuántas más hay; si todo está bien, o es un servicio por cotización, no dice nada", async () => {
  const sinFotos = Array.from({ length: 7 }, (_, i) => ({ ...COMPLETA, id: `p${i}`, imagen_principal: null, galeria_imagenes: [] }));
  const { html } = await mejoras(sinFotos);
  assert.equal(html.match(/No tiene fotos\./g)?.length, 5);
  assert.match(html, /Hay otras 2 por mejorar en Mis publicaciones/);
  for (const bien of [[], [COMPLETA, { ...COMPLETA, tipo: "servicio", precio: null }]]) {
    assert.doesNotMatch((await mejoras(bien)).html, /Qué mejorar/);
  }
});

test("si no se pueden revisar las publicaciones, lo dice y lo reporta", async () => {
  const { html, reportes } = await estadisticas({ estado: "desactivado" }, [], { products_services: FALLO });
  assert.match(html, /role="status"[^>]*>No pudimos revisar tus publicaciones ahora\. Recarga la página en un momento\.</);
  assert.deepEqual(reportes, [{ surface: "seller-analytics", query: "products_services" }]);
});

test("falle una lectura o todas, sale un solo «Actualizar»; sin fallos, ninguno", async () => {
  const botones = async (fallos: Record<string, RespuestaFalsa>) =>
    (await estadisticas({ estado: "desactivado" }, UNA_VENTA, fallos)).html.split(">Actualizar</button>").length - 1;
  const todas = { sale_confirmations: FALLO, profiles: FALLO, clics_enlaces_negocio: FALLO, mis_visitas_por_canal: FALLO, products_services: FALLO };
  assert.equal(await botones({}), 0);
  for (const [lectura, fallo] of Object.entries(todas)) assert.equal(await botones({ [lectura]: fallo }), 1, lectura);
  assert.equal(await botones(todas), 1);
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
      aislarEntrada: { reales: ["@vicino/shared", "@/lib/rankings/periodos", "@/lib/perfil/confianza"] },
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "next/navigation": { redirect: espia() },
        "./te-esperan": { cargarPendientes: async () => [], TeEsperan: () => null },
        "@/lib/supabase/server": { createClient: async () => cliente },
      },
    });
    await SellerOverviewPage();
    return desdeCuando(peticiones);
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
