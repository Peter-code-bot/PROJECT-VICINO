/**
 * Rankings, Mis ventas, Mis reseñas y Estadísticas con contenido: lo que lee una persona que ya vendió.
 *
 * Se cargan las páginas reales con las mismas filas (vendedores-con-historia.ts). Que esas filas den ese ranking lo
 * comprueba scripts/test-ranking-de-punta-a-punta-sql.ts con las funciones de la base.
 */
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal, sentryEspia } from "./cargar-real";
import { pintorConHijos } from "./pintar-cliente";
import { crearSupabaseFalso } from "./supabase-falso";
import { AHORA, AQUI, COMIDA, LA_TIENDA, NOMBRE_LARGO, PERIODO, PODIO, PUBLICACIONES, TITULO_LARGO, VENTAS, tablas } from "./vendedores-con-historia";

// Como el servidor de producción.
process.env.TZ = "UTC";
before(() => mock.timers.enable({ apis: ["Date"], now: new Date(AHORA) }));
after(() => mock.timers.reset());

const NOMBRE_DE_CIEN = "María de los Ángeles Guadalupe Fernández de la Concha y Rodríguez-Santillana de Todos los Santos";
const Enlace = ({ href, children }: { href: string; children?: unknown }) => [`[${href}] `, children];

/** Lo que se lee, renglón por renglón: cada trozo de texto, separado. */
const seLee = (html: string) => html.replace(/<[^>]+>|(?=\[\/)/g, "|").split("|").map((texto) => texto.trim()).filter(Boolean);
/** Cada tarjeta de una lista, por separado. */
const tarjetas = (html: string) => html.split('<div class="rounded-[var(--r-xl)]').slice(1).map((una) => seLee(`<div${una}`));

function comoLaTienda(mas: object = {}) {
  return crearSupabaseFalso({
    usuario: { id: LA_TIENDA.id },
    tablas: { ...tablas, ...mas },
    rpc: {
      get_ranking_hiperlocal: (pedido) => {
        const { p_category_id, p_period } = pedido as Record<string, unknown>;
        return { status: 200, body: p_category_id === COMIDA.id && p_period === PERIODO ? PODIO : [] };
      },
      get_available_ranking_periods: () => ({ status: 200, body: [{ period: PERIODO, is_frozen: false }] }),
    },
  });
}
const conCliente = (cliente: unknown, sentry = sentryEspia()) => ({
  "@sentry/nextjs": sentry,
  "next/navigation": { redirect: () => assert.fail("no debería redirigir"), useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
  "next/link": { default: Enlace },
  "next/image": { default: ({ alt }: { alt: string }) => `(${alt}) ` },
  "@/lib/supabase/server": { createClient: async () => cliente },
});

const venta = (n: number) => VENTAS[n - 1]!.id;
const chat = (n: number) => `[/chat/${VENTAS[n - 1]!.chat_id}]`;
const evaluar = (n: number) => `[/historial/review?sale=${venta(n)}&amp;type=seller_to_buyer&amp;product=${VENTAS[n - 1]!.product_id}]`;

test("Mis ventas: cada una con quién, cuándo, qué, cuánto y lo que se puede hacer, de la más nueva a la más vieja", async () => {
  const { cliente } = comoLaTienda();
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactElement> }>("app/seller/ventas/page.tsx", { stubs: conCliente(cliente) });
  const html = renderToStaticMarkup(await Pagina());
  assert.deepEqual(tarjetas(html), [
    ["Lupe", "20/12/26", TITULO_LARGO, `${chat(5)} Abrir chat`, "Falta que la confirmes: hazlo en el chat.", "Pendiente", "$5,000"],
    ["Lupe", "19/12/26", TITULO_LARGO, `${chat(6)} Abrir chat`, "Cancelada", "$5,000"],
    ["Lupe", "18/12/26", TITULO_LARGO, `${chat(7)} Abrir chat`, "Expirada", "$5,000"],
    ["Interna", "13/12/26", TITULO_LARGO, `${evaluar(9)} Evaluar`, `${chat(9)} Abrir chat`, "Completada", "$5,000"],
    ["Lupe", "12/12/26", "Mandil", `${evaluar(4)} Evaluar`, `${chat(4)} Abrir chat`, "Completada", "$5,000"],
    // Se cerró a las 21:00 del 10: no sale con el 11 del servidor.
    [NOMBRE_DE_CIEN, "10/12/26", TITULO_LARGO, `${evaluar(3)} Evaluar`, `${chat(3)} Abrir chat`, "Completada", "$1,250.50"],
    // Ya la calificó, y son dos piezas.
    ["Lupe", "10/12/26", TITULO_LARGO, `${chat(1)} Abrir chat`, "Completada", "$300 total · 2 unidades"],
    // Eliminó la publicación y no hubo chat: conserva el nombre con que se vendió y se puede calificar.
    ["Usuario", "09/12/26", "Concha de ayer", `${evaluar(2)} Evaluar`, "Completada", "$0.50"],
    // Un negocio sin nombre no enseña el de la persona.
    ["Tienda", "30/11/26", TITULO_LARGO, `${evaluar(8)} Evaluar`, `${chat(8)} Abrir chat`, "Completada", "$5,000"],
  ]);
  assert.doesNotMatch(html, /undefined|null|NaN|Invalid/);
});

test("Mis reseñas: las recibidas sin la que se quitó, la que dejó, y lo que falta por calificar", async () => {
  const { cliente } = comoLaTienda();
  const Pestanas = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/seller/reviews/page.tsx", {
    stubs: { ...conCliente(cliente), "./review-tabs": { ReviewTabs: Pestanas } },
  });
  const props = buscarElementos(await Pagina(), Pestanas)[0]!.props!;
  const pintor = pintorConHijos();
  const { ReviewTabs } = await cargarReal<{ ReviewTabs: (props: object) => unknown }>("app/seller/reviews/review-tabs.tsx", {
    stubs: { ...conCliente(cliente), react: pintor.react, "./actions": {} },
  });
  const pantalla = pintor.montar(ReviewTabs, props);
  const enPantalla = () => tarjetas(renderToStaticMarkup(pantalla.arbol() as ReactElement));
  assert.deepEqual(pantalla.botones().slice(0, 3), ["Recibidas4", "Dejadas1", "Pendientes5"]);

  const rosca = `[/comida/${PUBLICACIONES[0]!.slug}]`;
  const recibidas = enPantalla();
  assert.deepEqual(recibidas.map((una) => una.slice(0, 3)), [
    ["Interna", "1.0", "13/12/26"], [NOMBRE_DE_CIEN, "4.0", "10/12/26"], ["Lupe", "5.0", "10/12/26"], ["Tienda", "1.0", "30/11/26"],
  ]);
  assert.deepEqual(recibidas[2]!.filter((texto) => /Riquísima|Gracias/.test(texto)), ["Riquísima", "¡Gracias, Lupe!"]);
  for (const una of recibidas) assert.deepEqual(una.slice(-2), [rosca, TITULO_LARGO]);
  assert.ok(!recibidas.flat().includes("No debe verse"));

  await pantalla.tocar("Dejadas1");
  const [dejada, ...otras] = enPantalla();
  assert.deepEqual(otras, []);
  assert.deepEqual(dejada, ["Para:", "Lupe", "3.0", "10/12/26", "Llegó tarde", rosca, TITULO_LARGO]);

  // Todas las completadas menos la que ya calificó.
  await pantalla.tocar("Pendientes5");
  assert.deepEqual(enPantalla().map(([que, quien]) => [que, quien!.replace("Comprador: ", "")]).sort(), [
    ["Concha de ayer", "Usuario"], ["Mandil", "Lupe"], [TITULO_LARGO, "Interna"], [TITULO_LARGO, NOMBRE_DE_CIEN], [TITULO_LARGO, "Tienda"],
  ].sort());
});

test("Estadísticas: las ventas de treinta días por día de Puebla, lo más vendido, y los clics con sus ceros", async () => {
  const { cliente } = comoLaTienda({
    profiles: () => [{ whatsapp_numero: "522221234567", instagram_usuario: "la.abuela.conchita" }],
    clics_enlaces_negocio: ({ searchParams }: URL) => (searchParams.get("canal") === "eq.whatsapp" ? Array.from({ length: 7 }, (_, n) => ({ id: String(n) })) : []),
  });
  const Graficas = () => null;
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/seller/analytics/page.tsx", {
    stubs: {
      ...conCliente(cliente), "next/dynamic": { default: () => Graficas },
      "@/lib/metricas/read-report.server": { loadBehaviorReport: async () => ({ estado: "desactivado" }) },
      "@/components/metricas/behavior-panel": { BehaviorPanel: () => null },
    },
  });
  const arbol = await Pagina({ searchParams: Promise.resolve({}) });
  const props = buscarElementos(arbol, Graficas)[0]!.props as { dailyData: Array<{ date: string; ventas: number }>; topProducts: Array<{ id: string; name: string; ventas: number }> };
  assert.equal(props.dailyData.length, 30);
  assert.deepEqual(props.dailyData.filter(({ ventas }) => ventas > 0).map(({ date, ventas }) => [date, ventas]),
    [["2026-11-30", 1], ["2026-12-09", 1], ["2026-12-10", 2], ["2026-12-12", 1], ["2026-12-13", 1]]);
  // La eliminada sigue contando, y las dos que empatan salen las dos.
  assert.deepEqual(props.topProducts.map(({ name, ventas }) => [name, ventas]), [[TITULO_LARGO, 4], ["Concha", 1], ["Mandil", 1]]);

  const leido = seLee(renderToStaticMarkup(arbol));
  assert.deepEqual(leido.slice(leido.indexOf("Clics a tus enlaces (últimos 30 días)") + 1).slice(0, 4), ["0", "Instagram", "7", "WhatsApp"]);

  // Y la gráfica escribe esos títulos y esos días.
  const piezas = Object.fromEntries(["LineChart", "Line", "BarChart", "Bar", "XAxis", "YAxis", "CartesianGrid", "Tooltip", "ResponsiveContainer"].map((pieza) => [pieza, () => null]));
  const { AnalyticsCharts } = await cargarReal<{ AnalyticsCharts: (props: object) => unknown }>("app/seller/analytics/analytics-charts.tsx", { stubs: { recharts: piezas } });
  const graficas = AnalyticsCharts(props);
  const eje = (pieza: unknown, cual: number) => buscarElementos(graficas, pieza)[cual]!.props!.tickFormatter as (valor: unknown) => string;
  assert.deepEqual(props.topProducts.map(({ id }) => eje(piezas.YAxis, 1)(id)), [TITULO_LARGO, "Concha", "Mandil"]);
  assert.deepEqual([props.dailyData[0]!, props.dailyData.at(-1)!].map(({ date }) => eje(piezas.XAxis, 0)(date)), ["22 nov", "21 dic"]);
});

test("Rankings: el podio con los dos que empatan, y del cuarto en adelante la lista", async () => {
  const [{ cliente, peticiones }, sentry] = [comoLaTienda(), sentryEspia()];
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<ReactElement> }>("app/(marketplace)/rankings/page.tsx", {
    stubs: {
      ...conCliente(cliente, sentry),
      "next/headers": { cookies: async () => ({ get: (cual: string) => (cual === "vicino_location" ? { value: `${AQUI.lat + 0.01},${AQUI.lng}` } : undefined) }) },
      "@/components/shared/haptic-link": { HapticLink: Enlace },
      "@/components/rankings/activate-location-card": { ActivateLocationCard: () => "Activa tu ubicación" },
    },
  });
  const contenido = (await Pagina({ searchParams: Promise.resolve({}) })).props as { children: ReactElement<object, (props: object) => Promise<ReactElement>> };
  const html = renderToStaticMarkup(await contenido.children.type(contenido.children.props));
  const leido = seLee(html);

  assert.deepEqual(leido.slice(0, leido.indexOf("Comida")), ["Los Mejores de Vicino", "Top de vendedores cerca de ti, mes con mes.", "Diciembre de 2026"]);
  // Ropa no tiene a nadie este mes: no se ofrece.
  assert.ok(!leido.includes("Ropa"));
  const [primera, segunda, tercera, cuarta] = PODIO.map(({ seller_id }) => `[/vendedor/${seller_id}]`);
  // En pantalla el segundo va a la izquierda y el primero al centro.
  assert.deepEqual(leido.slice(leido.lastIndexOf("Comida") + 1), [
    `${segunda}`, "(Corona lugar 2)", "A", "2", "Ana", "453",
    `${primera}`, "(Corona lugar 1)", "P", "1", NOMBRE_LARGO, "872",
    `${tercera}`, "(Corona lugar 3)", "B", "3", "Beto", "453",
    `${cuarta}`, "#4", "D", "Doña Chelo", "252",
  ]);
  assert.ok(html.includes(`title="${NOMBRE_LARGO}"`), "el nombre que se corta se puede leer entero");
  assert.equal(sentry.captureException.llamadas.length, 0);
  assert.deepEqual(peticiones.filter(({ recurso }) => recurso.startsWith("rpc/get_ranking")).map(({ cuerpo }) => (cuerpo as { p_category_id: string }).p_category_id), [COMIDA.id]);
});
