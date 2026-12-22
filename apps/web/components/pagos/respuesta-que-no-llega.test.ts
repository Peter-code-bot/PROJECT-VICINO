/**
 * Un servidor que no contesta no deja la tarjeta girando: a los 20 segundos se puede volver a tocar, dice que
 * no se sabe si se hizo y pide leer otra vez la orden, que es la que sabe.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { TOPE_ACCION_MS } from "../../lib/auth/con-tope";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe, type ComponentePintado } from "../../lib/pruebas/pintar-cliente";

const NO_SE_SABE = "No sabemos si se completó. Si en un momento no ves el cambio, inténtalo de nuevo.";
const FECHA = "2099-12-23T02:21:00.000Z";
const MINUTO = 60_000;

type Componente = (props: object) => unknown;
type Adjunto = { path: string; tipo: "image" };
interface Elemento { type: unknown; props?: { children?: unknown } & Record<string, unknown> }

const nunca = () => new Promise<never>(() => {});
/** Deja correr las promesas pendientes sin mover el reloj de la prueba. */
const vuelta = () => new Promise<void>((listo) => setImmediate(listo));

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
}

/** La tarjeta con su cliente de pagos de verdad y un servidor que nunca contesta. */
async function montar(i: Donde) {
  // Cada componente lleva sus hooks: los del padre solo sirven para llegar al de adentro.
  let pintor = pintorDeCliente();
  const hook = (nombre: string) => (...args: unknown[]) => (pintor.react[nombre] as (...a: unknown[]) => unknown)(...args);
  const onCambio = espia();
  const mandados = espia<[string]>();
  const borradas = espia<[string[]]>();
  const sinContestar = (nombre: string) => {
    mandados(nombre);
    return nunca();
  };
  const modulo = await cargarReal<Record<string, Componente>>(`components/pagos/${i.archivo}.tsx`, {
    stubs: {
      react: { useState: hook("useState"), useRef: hook("useRef"), useEffect: () => {}, useMemo: (crear: () => unknown) => crear() },
      "@/lib/supabase/client": {
        createClient: () => ({
          functions: { invoke: sinContestar },
          rpc: sinContestar,
          storage: { from: () => ({ remove: async (rutas: string[]) => borradas(rutas) }) },
        }),
      },
      "@/lib/chat/attachments": { CHAT_BUCKET: "chat-media", subirAdjuntos: i.subir ?? (async () => []) },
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
  return { tarjeta, onCambio, mandados, borradas };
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
}

test("un reclamo sin respuesta conserva sus fotos: puede que sí se haya guardado", async (t) => {
  const { tarjeta, mandados, borradas } = await montar({ ...ABRIR, subir: async () => [{ path: "c1/u1/0.webp", tipo: "image" }] });
  await llenarReclamo(tarjeta, 1);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  mandarFormulario(tarjeta);
  await vuelta();
  assert.deepEqual(mandados.llamadas, [["abrir_reclamo_orden"]]);
  t.mock.timers.tick(TOPE_ACCION_MS);
  await vuelta();
  assert.ok(textoDe(tarjeta.arbol()).includes(NO_SE_SABE));
  assert.deepEqual(borradas.llamadas, []);
});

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
