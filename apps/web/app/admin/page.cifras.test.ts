/**
 * Las cifras de publicaciones y ventas de /admin.
 *
 * El 21-dic-2026 la misma pantalla daba dos criterios: «Cuentas registradas»
 * dejaba fuera a las cuentas internas y «Ventas del mes», «Ventas históricas» y
 * «Publicaciones disponibles» las contaban todas. Quien leyera el panel tenía
 * una cifra de ventas y quien leyera metricas_resumen_externas(), otra.
 *
 * Se carga la página REAL con un PostgREST de mentira que sí aplica los filtros
 * de la consulta: lo que se vigila es justo qué filas pide. Cuentas, montos y
 * fechas inventados: el repositorio es público.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { buscarElementos, cargarReal, espia, sentryEspia } from "../../lib/pruebas/cargar-real";
import type { Fila } from "../../lib/pruebas/supabase-falso";

type Pagina = (props: { searchParams: Promise<Record<string, string | undefined>> }) => Promise<unknown>;

const INTERNA = "00000000-0000-4000-8000-0000000000a1";
const OTRA_INTERNA = "00000000-0000-4000-8000-0000000000a2";
const TIENDA = "00000000-0000-4000-8000-0000000000b1";
const COMPRADORA = "00000000-0000-4000-8000-0000000000b2";

/** El mes en curso y uno que nunca lo es, para no fijar la fecha en la prueba. */
const ESTE_MES = new Date().toISOString();
const HACE_MUCHO = "2026-01-15T18:00:00.000Z";

const venta = (id: string, seller_id: string, buyer_id: string, precio_acordado: number, completed_at: string): Fila =>
  ({ id, seller_id, buyer_id, precio_acordado, completed_at, status: "completed" });

const VENTAS: Fila[] = [
  venta("v1", TIENDA, COMPRADORA, 100, ESTE_MES),
  venta("v2", TIENDA, COMPRADORA, 50, HACE_MUCHO),
  // De prueba: basta una cuenta interna en cualquiera de las dos puntas.
  venta("v3", INTERNA, COMPRADORA, 9_000, ESTE_MES),
  venta("v4", TIENDA, OTRA_INTERNA, 700, ESTE_MES),
  venta("v5", INTERNA, OTRA_INTERNA, 5_000, HACE_MUCHO),
  { ...venta("v6", TIENDA, COMPRADORA, 80, ESTE_MES), status: "pending_confirmation" },
];

/** Lo que devuelve la base: la definición y sus pruebas viven en 20261102120400. */
const RESUMEN = {
  cuentas_externas: 2,
  vendedores_con_publicacion: 1,
  publicaciones_visibles: 1,
  ventas_entre_independientes: 2,
  gmv_mxn: 150,
  chats_calificados: 0,
  solicitudes_abiertas: 0,
  miembros_de_comunidades: 0,
  usuarios_con_visita_7d: 0,
  usuarios_con_visita_30d: 0,
};

const TABLAS: Record<string, Fila[]> = {
  user_roles: [{ user_id: "admin-1", role: "admin" }],
  cuentas_internas: [
    { user_id: INTERNA, tipo: "sintetica" },
    { user_id: OTRA_INTERNA, tipo: "equipo" },
  ],
  products_services: [
    { id: "p1", creador_id: TIENDA, estatus: "disponible", is_hidden: false },
    { id: "p2", creador_id: TIENDA, estatus: "disponible", is_hidden: true },
    { id: "p3", creador_id: INTERNA, estatus: "disponible", is_hidden: false },
  ],
  sale_confirmations: VENTAS,
};

/** `in.(a,b)`, `eq.x`, `gte.x`: lo que esta página manda a PostgREST. */
function cumple(fila: Fila, columna: string, filtro: string): boolean {
  const punto = filtro.indexOf(".");
  const operador = filtro.slice(0, punto);
  const valor = filtro.slice(punto + 1);
  const actual = String(fila[columna]);
  if (operador === "eq") return actual === valor;
  if (operador === "gte") return Date.parse(actual) >= Date.parse(valor);
  if (operador === "in") return valor.slice(1, -1).split(",").includes(actual);
  throw new Error(`filtro sin emular en la prueba: ${columna}=${filtro}`);
}

const NO_SON_COLUMNAS = new Set(["select", "limit", "order", "offset", "or"]);

function filtrar(filas: Fila[], url: URL): Fila[] {
  const columnas = [...url.searchParams].filter(([clave]) => !NO_SON_COLUMNAS.has(clave));
  const alguna = url.searchParams.get("or")?.slice(1, -1).match(/[a-z_]+\.in\.\([^)]*\)/g) ?? null;
  return filas.filter((fila) =>
    columnas.every(([columna, filtro]) => cumple(fila, columna, filtro))
    && (alguna === null || alguna.some((parte) => {
      const punto = parte.indexOf(".");
      return cumple(fila, parte.slice(0, punto), parte.slice(punto + 1));
    })));
}

const TABLAS_AJENAS = new Set(["profiles", "seller_verification", "disputes", "reports"]);

/** Lo que la base solo deja leer con el cliente de servicio. */
const SOLO_SERVICIO = new Set(["rpc/metricas_resumen_externas", "cuentas_internas"]);

interface Opciones { fallan?: string[]; sinNumero?: string[]; tope?: number; tablas?: Record<string, Fila[]> }

function clienteFalso(quien: "sesion" | "servicio", opciones: Opciones = {}) {
  const tablas = { ...TABLAS, ...opciones.tablas };
  const json = { "Content-Type": "application/json" };
  const fetchFalso: typeof fetch = async (entrada, init) => {
    const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
    const recurso = url.pathname.replace(/^\/rest\/v1\//, "");
    if (quien === "sesion" && SOLO_SERVICIO.has(recurso)) {
      return new Response(JSON.stringify({ code: "42501", message: "permission denied" }), { status: 403, headers: json });
    }
    if (opciones.fallan?.includes(recurso)) {
      return new Response(JSON.stringify({ code: "XX000", message: "fallo de prueba" }), { status: 500, headers: json });
    }
    // Un conteo que no llega: la librería lo da sin error y sin número.
    if (opciones.sinNumero?.includes(recurso)) return new Response(null, { status: 404 });
    if (recurso === "rpc/metricas_resumen_externas") {
      const objeto = new Headers(init?.headers).get("Accept")?.includes("pgrst.object");
      return new Response(JSON.stringify(objeto ? RESUMEN : [RESUMEN]), { status: 200, headers: json });
    }
    if (recurso.startsWith("rpc/")) return new Response("null", { status: 200, headers: json });

    const filas = TABLAS_AJENAS.has(recurso) ? [] : filtrar(tablas[recurso] ?? [], url);
    // El corte silencioso de PostgREST: devuelve menos filas de las que dice el conteo.
    const devueltas = recurso === "sale_confirmations" ? filas.slice(0, opciones.tope ?? filas.length) : filas;
    const cabeceras = { ...json, "Content-Range": `0-${Math.max(devueltas.length - 1, 0)}/${filas.length}` };
    if ((init?.method ?? "GET").toUpperCase() === "HEAD") return new Response(null, { status: 200, headers: cabeceras });
    return new Response(JSON.stringify(devueltas), { status: 200, headers: cabeceras });
  };
  const cliente = createClient("https://supabase-falso.invalid", "llave-de-prueba", {
    global: { fetch: fetchFalso },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return {
    from: cliente.from.bind(cliente),
    rpc: cliente.rpc.bind(cliente),
    auth: { getUser: async () => ({ data: { user: { id: "admin-1" } }, error: null }) },
  };
}

async function cargarPanel(opciones?: Opciones) {
  const sentry = sentryEspia();
  const servicioCreado = espia();
  const ResumenAdmin = () => null;
  const InventarioVentas = () => null;
  const { default: AdminDashboardPage } = await cargarReal<{ default: Pagina }>("app/admin/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => clienteFalso("sesion", opciones) },
      "@/lib/supabase/admin": {
        createAdminClient: () => { servicioCreado(); return clienteFalso("servicio", opciones); },
      },
      "next/navigation": {
        redirect: (ruta: string) => { throw new Error(`NEXT_REDIRECT ${ruta}`); },
        notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
      },
      "@/components/metricas/historial-actividad": { HistorialActividad: () => null },
      "@/components/metricas/resumen-admin": { ResumenAdmin, InventarioVentas, PorAtender: () => null },
    },
  });
  return {
    abrir: () => AdminDashboardPage({ searchParams: Promise.resolve({}) }),
    servicioCreado, sentry, ResumenAdmin, InventarioVentas,
  };
}

async function abrirPanel(opciones?: Opciones) {
  const { abrir, sentry, ResumenAdmin, InventarioVentas } = await cargarPanel(opciones);
  const arbol = await abrir();
  return {
    resumen: buscarElementos(arbol, ResumenAdmin)[0]?.props ?? {},
    inventario: buscarElementos(arbol, InventarioVentas)[0]?.props ?? {},
    avisos: sentry.captureException.llamadas.length,
  };
}

test("«Ventas del mes» no cuenta una venta con una cuenta interna en cualquier punta", async () => {
  const { resumen } = await abrirPanel();
  assert.equal(resumen.ventasMes, 1);
});

test("«Ventas históricas» y su volumen son los de metricas_resumen_externas", async () => {
  const { inventario } = await abrirPanel();
  assert.deepEqual({ ventas: inventario.ventas, volumen: inventario.volumen }, { ventas: 2, volumen: 150 });
});

test("«Publicaciones disponibles» no cuenta las internas ni las ocultas", async () => {
  const { inventario } = await abrirPanel();
  assert.equal(inventario.publicaciones, 1);
});

// Un fallo se pinta como «—» (null), nunca como cero ni con el total de todas las cuentas.
test("si metricas_resumen_externas falla, publicaciones, ventas y volumen quedan sin dato", async () => {
  const { inventario, avisos } = await abrirPanel({ fallan: ["rpc/metricas_resumen_externas"] });
  assert.deepEqual(
    { publicaciones: inventario.publicaciones, ventas: inventario.ventas, volumen: inventario.volumen },
    { publicaciones: null, ventas: null, volumen: null },
  );
  assert.ok(avisos > 0, "el fallo tiene que llegar a Sentry");
});

test("si no se pudo contar la comunidad, lo dice, falle como falle", async () => {
  for (const opciones of [{ fallan: ["profiles"] }, { sinNumero: ["profiles"] }]) {
    const { resumen } = await abrirPanel(opciones);
    assert.deepEqual([resumen.cuentas, resumen.vendedores, resumen.notaComunidad], [null, null, "No se pudo contar la comunidad."]);
  }
});

test("si no se pueden leer las cuentas internas, «Ventas del mes» queda sin dato", async () => {
  const { resumen, avisos } = await abrirPanel({ fallan: ["cuentas_internas"] });
  assert.equal(resumen.ventasMes, null);
  assert.ok(avisos > 0, "el fallo tiene que llegar a Sentry");
});

test("si PostgREST corta las ventas internas del mes, «Ventas del mes» queda sin dato", async () => {
  const { resumen, avisos } = await abrirPanel({ tope: 1 });
  assert.equal(resumen.ventasMes, null);
  assert.ok(avisos > 0, "el fallo tiene que llegar a Sentry");
});

test("una venta entre dos internas que caen en consultas distintas se resta una sola vez", async () => {
  const internas = Array.from({ length: 60 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const { resumen } = await abrirPanel({
    tablas: {
      cuentas_internas: internas.map((user_id) => ({ user_id, tipo: "sintetica" })),
      sale_confirmations: [
        venta("a", String(internas.at(0)), String(internas.at(-1)), 1, ESTE_MES),
        venta("b", TIENDA, COMPRADORA, 1, ESTE_MES),
        venta("c", TIENDA, COMPRADORA, 1, ESTE_MES),
      ],
    },
  });
  assert.equal(resumen.ventasMes, 2);
});

test("quien modera sin ser admin sale antes de que exista el cliente de servicio", async () => {
  const { abrir, servicioCreado } = await cargarPanel({
    tablas: { user_roles: [{ user_id: "admin-1", role: "moderator" }] },
  });
  await assert.rejects(abrir(), /NEXT_REDIRECT \/admin\/moderation/);
  assert.equal(servicioCreado.llamadas.length, 0);
});

test("la sección dice que esas cifras no cuentan las cuentas internas", async () => {
  const { InventarioVentas } = await cargarReal<{ InventarioVentas: (props: object) => unknown }>(
    "components/metricas/resumen-admin.tsx",
    { aislarEntrada: { reales: ["@vicino/shared"] } },
  );
  const arbol = InventarioVentas({ publicaciones: 1, ventas: 2, volumen: 150 });
  assert.match(JSON.stringify(arbol), /[Ss]in contar las cuentas internas/);
});
