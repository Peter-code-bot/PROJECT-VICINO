/**
 * Un servidor que no contesta no deja la tarjeta girando: a los 20 segundos se puede volver a tocar, dice que
 * no se sabe si se hizo y pide leer otra vez la orden, que es la que sabe. Si lo que falla es la conexion, lo
 * dice en cuanto se corta, y tampoco afirma que no se hizo.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { FunctionsFetchError, FunctionsHttpError } from "@supabase/supabase-js";
import { TOPE_ACCION_MS } from "../../lib/auth/con-tope";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe, type ComponentePintado } from "../../lib/pruebas/pintar-cliente";

const NO_SE_SABE = "No sabemos si se completó. Si en un momento no ves el cambio, inténtalo de nuevo.";
const SE_CORTO = "Se cortó la conexión y no sabemos si se completó. Revisa tu internet y, si no ves el cambio, inténtalo de nuevo.";
const FECHA = "2099-12-23T02:21:00.000Z";
const MINUTO = 60_000;

type Componente = (props: object) => unknown;
type Adjunto = { path: string; tipo: "image" };
interface Elemento { type: unknown; props?: { children?: unknown } & Record<string, unknown> }

const nunca = () => new Promise<never>(() => {});
/** Deja correr las promesas pendientes sin mover el reloj de la prueba. */
const vuelta = () => new Promise<void>((listo) => setImmediate(listo));

type Servidor = Record<"invoke" | "rpc", () => Promise<unknown>>;
const NO_CONTESTA: Servidor = { invoke: nunca, rpc: nunca };
/** Como cuenta supabase-js una peticion que se corta. */
const SE_CORTA: Servidor = {
  invoke: async () => ({ data: null, error: new FunctionsFetchError(new TypeError("Failed to fetch")) }),
  rpc: async () => ({ data: null, error: { message: "TypeError: Failed to fetch", details: "", hint: "", code: "" } }),
};
/** Asi contesta la base a un codigo cuando el pago ya no esta apartado: porque se cobro, o se cancelo. */
const YA_CAMBIO: Servidor = {
  invoke: async () => ({ data: null, error: new FunctionsHttpError(new Response('{"ok":false,"error":"orden_no_autorizada"}', { status: 409 })) }),
  rpc: async () => ({ data: null, error: { message: "pagos: orden no autorizada", details: null, hint: "orden_no_autorizada", code: "PT409" } }),
};

/** Un componente por su nombre, aunque el archivo no lo exporte. */
function porNombre(nodo: unknown, nombre: string): Elemento | undefined {
  if (Array.isArray(nodo)) return nodo.map((hijo) => porNombre(hijo, nombre)).find(Boolean);
  if (typeof nodo !== "object" || nodo === null || !("type" in nodo)) return undefined;
  const elemento = nodo as Elemento;
  if (typeof elemento.type === "function" && elemento.type.name === nombre) return elemento;
  return porNombre(elemento.props?.children, nombre);
}

const girando = (tarjeta: ComponentePintado) => porNombre(tarjeta.arbol(), "Vacio(Loader2)") !== undefined;

function escribir(tarjeta: ComponentePintado, etiqueta: "input" | "textarea", value: string) {
  (buscarElementos(tarjeta.arbol(), etiqueta)[0]?.props?.onChange as (evento: object) => void)({ target: { value } });
}

function mandarFormulario(tarjeta: ComponentePintado) {
  void (buscarElementos(tarjeta.arbol(), "form")[0]?.props?.onSubmit as (evento: object) => unknown)({ preventDefault() {} });
}

interface Donde {
  archivo: string;
  padre: string;
  /** El componente que no se exporta, dentro del padre. */
  adentro?: string;
  props: object;
  subir?: (...args: unknown[]) => Promise<Adjunto[]>;
  /** VICINO contesta: el telefono si tiene red. */
  hayRed?: boolean;
}

/** La tarjeta con su cliente de pagos de verdad y un servidor que no contesta. */
async function montar(i: Donde, servidor = NO_CONTESTA) {
  // Cada componente lleva sus hooks: los del padre solo sirven para llegar al de adentro.
  let pintor = pintorDeCliente();
  const hook = (nombre: string) => (...args: unknown[]) => (pintor.react[nombre] as (...a: unknown[]) => unknown)(...args);
  const onCambio = espia();
  const mandados = espia<[string]>();
  const borradas = espia<[string[]]>();
  const reportarError = espia<[Error, { tags: object }]>();
  const mandar = (como: keyof Servidor) => (nombre: string) => {
    mandados(nombre);
    return servidor[como]();
  };
  const modulo = await cargarReal<Record<string, Componente>>(`components/pagos/${i.archivo}.tsx`, {
    stubs: {
      react: { useState: hook("useState"), useRef: hook("useRef"), useEffect: () => {}, useMemo: (crear: () => unknown) => crear() },
      "@/lib/supabase/client": {
        createClient: () => ({
          functions: { invoke: mandar("invoke") },
          rpc: mandar("rpc"),
          storage: { from: () => ({ remove: async (rutas: string[]) => borradas(rutas) }) },
        }),
      },
      "@/lib/chat/attachments": { CHAT_BUCKET: "chat-media", subirAdjuntos: i.subir ?? (async () => []) },
      "@/lib/hay-conexion": { hayConexion: async () => i.hayRed ?? false },
      "@/lib/observability/reportar": { reportarError },
    },
    aislarEntrada: {
      reales: [
        "@/lib/auth/con-tope", "@/lib/pagos/acciones", "@/lib/pagos/cliente", "@/lib/pagos/errores",
        "@/lib/pagos/fechas", "@/lib/pagos/montos", "@/lib/pagos/tipos", "@/lib/utils",
      ],
    },
  });
  let tarjeta = pintor.montar(modulo[i.padre] as Componente, { ...i.props, onCambio });
  if (i.adentro) {
    const elemento = porNombre(tarjeta.arbol(), i.adentro);
    assert.ok(elemento, i.adentro);
    pintor = pintorDeCliente();
    tarjeta = pintor.montar(elemento.type as Componente, elemento.props as object);
  }
  return { tarjeta, onCambio, mandados, borradas, reportarError };
}

const orden = {
  id: "o1", estado: "pendiente_pago", monto_autorizado: 10_000, monto_capturado: 0, monto_reembolsado: 0,
  pagar_antes_de: FECHA, entregar_antes_de: FECHA, reclamo_hasta: FECHA,
};
const reclamo = { id: "r1", motivo: "danado", descripcion: "Llegó rota del asa.", evidencia: null, respuesta: null, responder_hasta: FECHA, estado: "abierto", resultado: null };
const enElReclamo = { archivo: "reclamo-orden", padre: "ReclamoOrden" };
const ABRIR: Donde = { ...enElReclamo, adentro: "AbrirReclamo", props: { ordenId: "o1", reclamo: null, chatId: "c1", userId: "u1", puedeAbrir: true } };

async function llenarReclamo(tarjeta: ComponentePintado, fotos = 0) {
  await tarjeta.tocar("Reportar un problema");
  (buscarPorProp(tarjeta.arbol(), "value", "danado")[0]?.onChange as () => void)();
  escribir(tarjeta, "textarea", "Llegó rota del asa.");
  const files = Array.from({ length: fotos }, (_, n) => ({ name: `${n}.jpg`, type: "image/jpeg", size: 10 }));
  (buscarPorProp(tarjeta.arbol(), "type", "file")[0]?.onChange as (evento: object) => void)({ target: { files } });
}

const CASOS: Array<{ que: string; donde: Donde; abrir?: (t: ComponentePintado) => unknown; mandar: (t: ComponentePintado) => unknown }> = [
  {
    que: "empezar el pago",
    donde: { archivo: "boton-pagar-al-recibir", padre: "BotonPagarAlRecibir", props: { saleId: "v1" } },
    mandar: (t) => t.tocar("Pagar al recibir"),
  },
  {
    que: "cobrar con el código",
    donde: { archivo: "teclear-codigo", padre: "TeclearCodigo", props: { ordenId: "o1" } },
    abrir: (t) => t.tocar("Teclear código"),
    mandar: (t) => {
      escribir(t, "input", "048213");
      mandarFormulario(t);
    },
  },
  {
    que: "cancelar el pago",
    donde: { archivo: "orden-pago-card", padre: "OrdenPagoCard", adentro: "CancelarOrden", props: { orden, reclamo: null, rol: "comprador", chatId: "c1", userId: "u1" } },
    abrir: (t) => t.tocar("Cancelar pago"),
    mandar: (t) => t.tocar("Sí, cancelar"),
  },
  { que: "abrir un reclamo", donde: ABRIR, abrir: (t) => llenarReclamo(t), mandar: mandarFormulario },
  {
    que: "responder un reclamo",
    donde: { ...enElReclamo, adentro: "ResponderReclamo", props: { reclamo, puedeResponder: true } },
    abrir: (t) => escribir(t, "textarea", "Se empacó con cuidado."),
    mandar: mandarFormulario,
  },
];

for (const { que, donde, abrir, mandar } of CASOS) {
  test(`${que}: sin respuesta, el botón vuelve y el aviso no dice que falló`, async (t) => {
    const { tarjeta, onCambio, mandados } = await montar(donde);
    await abrir?.(tarjeta);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await mandar(tarjeta);
    await vuelta();
    t.mock.timers.tick(TOPE_ACCION_MS - 1);
    await vuelta();
    assert.ok(girando(tarjeta), "todavía espera");

    t.mock.timers.tick(1);
    await vuelta();
    assert.equal(girando(tarjeta), false);
    assert.ok(textoDe(tarjeta.arbol()).includes(NO_SE_SABE), textoDe(tarjeta.arbol()));
    assert.equal(onCambio.llamadas.length, 1, "vuelve a leer la orden");

    await mandar(tarjeta);
    await vuelta();
    assert.equal(mandados.llamadas.length, 2, "se puede repetir");
  });

  test(`${que}: si se corta, el aviso dice que es la conexión y no que falló`, async () => {
    const { tarjeta, onCambio, mandados } = await montar(donde, SE_CORTA);
    await abrir?.(tarjeta);
    await mandar(tarjeta);
    await vuelta();
    assert.equal(girando(tarjeta), false);
    assert.ok(textoDe(tarjeta.arbol()).includes(SE_CORTO), textoDe(tarjeta.arbol()));
    assert.equal(onCambio.llamadas.length, 1, "vuelve a leer la orden");

    await mandar(tarjeta);
    await vuelta();
    assert.equal(mandados.llamadas.length, 2, "se puede repetir");
  });
}

const CON_EL_CODIGO: typeof CASOS = [
  ...CASOS.filter(({ que }) => que === "cobrar con el código"),
  { que: "pedir el código", donde: { archivo: "codigo-entrega", padre: "CodigoEntrega", props: { ordenId: "o1" } }, mandar: (t) => t.tocar("Ya estoy con el vendedor") },
];
for (const { que, donde, abrir, mandar } of CON_EL_CODIGO) {
  test(`${que} otra vez, tras un corte en que el pago sí se cobró: no se dice que el banco no lo aparta`, async () => {
    let servidor = SE_CORTA;
    const { tarjeta, onCambio } = await montar(donde, { invoke: () => servidor.invoke(), rpc: () => servidor.rpc() });
    await abrir?.(tarjeta);
    await mandar(tarjeta);
    await vuelta();
    servidor = YA_CAMBIO;
    await mandar(tarjeta);
    await vuelta();
    assert.ok(textoDe(tarjeta.arbol()).includes("Este pago ya cambió. Espera a que se actualice."), textoDe(tarjeta.arbol()));
    assert.equal(onCambio.llamadas.length, 2, "vuelve a leer la orden: ahí dice en qué quedó");
  });
}

for (const [como, servidor, aviso] of [["sin respuesta", NO_CONTESTA, NO_SE_SABE], ["cortado", SE_CORTA, SE_CORTO]] as const) {
  test(`un reclamo ${como} conserva sus fotos: puede que sí se haya guardado`, async (t) => {
    const { tarjeta, mandados, borradas } = await montar({ ...ABRIR, subir: async () => [{ path: "c1/u1/0.webp", tipo: "image" }] }, servidor);
    await llenarReclamo(tarjeta, 1);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    mandarFormulario(tarjeta);
    await vuelta();
    assert.deepEqual(mandados.llamadas, [["abrir_reclamo_orden"]]);
    t.mock.timers.tick(TOPE_ACCION_MS);
    await vuelta();
    assert.ok(textoDe(tarjeta.arbol()).includes(aviso));
    assert.deepEqual(borradas.llamadas, []);
  });
}

const SON_LAS_FOTOS = "Las fotos no son válidas (máximo 3).";
const NO_SON_LAS_FOTOS = "No se pudo completar. Intenta de nuevo.";
/** La causa que deja el almacen. Sin causa, la foto no se pudo ni abrir. */
const NO_SUBEN: Array<[porque: string, aviso: string, causa?: { name: string; status?: number; statusCode?: string }, hayRed?: boolean]> = [
  ["se corta la conexión", "Se cortó la conexión. Revisa tu internet e inténtalo de nuevo.", { name: "StorageUnknownError" }],
  ["el almacén no llegó a contestar y el teléfono sí tiene red", NO_SON_LAS_FOTOS, { name: "StorageUnknownError" }, true],
  ["el almacén está caído", NO_SON_LAS_FOTOS, { name: "StorageApiError", status: 503, statusCode: "503" }],
  ["la sesión venció", NO_SON_LAS_FOTOS, { name: "StorageApiError", status: 400, statusCode: "403" }],
  ["una no se puede abrir", SON_LAS_FOTOS],
  ["una pesa de más", SON_LAS_FOTOS, { name: "StorageApiError", status: 400, statusCode: "413" }],
  ["una pesa de más y ni llega al almacén", SON_LAS_FOTOS, { name: "StorageApiError", status: 413 }],
];
for (const [porque, aviso, causa, hayRed] of NO_SUBEN) {
  test(`si las fotos no suben porque ${porque}, el reclamo no se manda y el aviso lo dice`, async () => {
    const subir = async () => {
      throw new Error("no se pudo subir una de ellas. Intenta de nuevo.", causa && { cause: Object.assign(new Error("x"), causa) });
    };
    const { tarjeta, mandados, reportarError } = await montar({ ...ABRIR, subir, hayRed });
    await llenarReclamo(tarjeta, 1);
    mandarFormulario(tarjeta);
    await vuelta();
    assert.equal(girando(tarjeta), false);
    assert.ok(textoDe(tarjeta.arbol()).includes(aviso), textoDe(tarjeta.arbol()));
    assert.deepEqual(mandados.llamadas, []);
    // Lo demás ya lo reporta quien sube las fotos.
    assert.deepEqual(reportarError.llamadas.map(([error, { tags }]) => [error.name, tags]), hayRed ? [["StorageUnknownError", { action: "fotosDelReclamo" }]] : []);
  });
}

test("una subida lenta que sí avanza no se corta: el reclamo sale y conserva sus fotos", async (t) => {
  let terminar: (adjuntos: Adjunto[]) => void = () => {};
  const { tarjeta, mandados, borradas } = await montar({ ...ABRIR, subir: () => new Promise((listo) => { terminar = listo; }) });
  await llenarReclamo(tarjeta, 1);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  mandarFormulario(tarjeta);
  await vuelta();
  t.mock.timers.tick(4 * MINUTO);
  await vuelta();
  assert.ok(girando(tarjeta), "todavía sube");

  terminar([{ path: "c1/u1/0.webp", tipo: "image" }]);
  await vuelta();
  assert.deepEqual(mandados.llamadas, [["abrir_reclamo_orden"]]);
  assert.deepEqual(borradas.llamadas, []);
});

test("si las fotos no terminan nunca de subir, el reclamo no se manda, el botón vuelve y no quedan archivos sueltos", async (t) => {
  let terminar: (adjuntos: Adjunto[]) => void = () => {};
  const { tarjeta, mandados, borradas } = await montar({ ...ABRIR, subir: () => new Promise((listo) => { terminar = listo; }) });
  await llenarReclamo(tarjeta, 2);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  mandarFormulario(tarjeta);
  await vuelta();
  // Dos fotos con mala señal tardan más que una: el plazo es por foto.
  t.mock.timers.tick(5 * MINUTO);
  await vuelta();
  assert.ok(girando(tarjeta), "todavía sube");

  t.mock.timers.tick(5 * MINUTO);
  await vuelta();
  assert.equal(girando(tarjeta), false);
  assert.ok(textoDe(tarjeta.arbol()).includes("No se pudo completar. Intenta de nuevo."), textoDe(tarjeta.arbol()));
  assert.deepEqual(mandados.llamadas, []);

  terminar([{ path: "c1/u1/0.webp", tipo: "image" }, { path: "c1/u1/1.webp", tipo: "image" }]);
  await vuelta();
  assert.deepEqual(borradas.llamadas, [[["c1/u1/0.webp", "c1/u1/1.webp"]]]);
});
