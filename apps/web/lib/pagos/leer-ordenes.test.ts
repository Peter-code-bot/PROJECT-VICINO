/**
 * Las dos lecturas de los pagos de un chat: la de siempre, venta por venta, y la que queda cuando un bloqueo o
 * una cuenta oculta dejan al chat sin sus ventas. Ninguna puede dejar a nadie sin su pago: quien pago necesita
 * su codigo, cancelar o reclamar, y quien vende necesita teclear el codigo.
 */
import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import { buscarElementos, cargarReal } from "../pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../pruebas/pintar-cliente";
import type { ChatOperation } from "../chat/operations";
import type { ResultadoPagos } from "./cliente";
import type { OrdenPagoVista, ReclamoVista } from "./tipos";

type ModuloHook = typeof import("../../hooks/use-pagos-de-operaciones");
type ModuloSinVentas = typeof import("../../components/pagos/pagos-sin-ventas");
type Respuesta = { data: unknown; error: unknown };

const CHAT = "33333333-3333-4333-8333-333333333333";
const COMPRADOR = "11111111-1111-4111-8111-111111111111";
const VENDEDOR = "22222222-2222-4222-8222-222222222222";
const SIN_RED: Respuesta = { data: null, error: { message: "sin red" } };
const Tarjeta = () => null;
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
/** La venta de la orden `n`. */
const venta = (n: number) => id(n + 5);

const orden = (n: number, estado: OrdenPagoVista["estado"]): OrdenPagoVista => ({
  id: id(n), sale_confirmation_id: venta(n), buyer_id: COMPRADOR, seller_id: VENDEDOR, estado, clase_plazo: "general",
  monto_autorizado: 10_000, monto_capturado: 0, monto_reembolsado: 0, pagar_antes_de: null, autorizada_at: null,
  entregar_antes_de: null, cobrada_at: null, reclamo_hasta: null,
  creada_at: `2026-12-22T15:0${n}:00+00:00`, actualizada_at: `2026-12-22T15:0${n}:00+00:00`,
});
const reclamo = (idReclamo: string, ordenId: string, estado: ReclamoVista["estado"]): ReclamoVista => ({
  id: idReclamo, orden_id: ordenId, motivo: "danado", descripcion: "Llego rota", evidencia: null, respuesta: null,
  respondido_at: null, responder_hasta: null, estado, resultado: null, monto_reembolso: null,
  abierto_at: "2026-12-22T15:30:00+00:00", resuelto_at: null,
});
const operacion = (n: number): ChatOperation => ({
  saleId: venta(n), status: "accepted", kind: "product", buyerId: COMPRADOR, sellerConfirmed: true, buyerConfirmed: false,
}) as unknown as ChatOperation;

// Lo que no se pudo leer se vuelve a pedir solo: el reloj lo mueve la prueba.
beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

const contesta = () => new Promise((listo) => setImmediate(listo));

/** Un React minimo y una base que contesta `filas[tabla]`, para montar el archivo real. */
function banco(filas: Record<string, Respuesta>) {
  const consultas: Array<{ tabla: string; pasos: string }> = [];
  const pintor = pintorDeCliente();
  const { react, correr, salir } = conEfectos(pintor.react);
  return {
    consultas,
    /** Cuantas veces se han pedido las ordenes. */
    lecturas: () => consultas.filter(({ tabla }) => tabla === "ordenes_pago").length,
    globales: { document: Object.assign(new EventTarget(), { visibilityState: "visible" }) },
    stubs: {
      react: { ...react, useMemo: (calcular: () => unknown) => calcular() },
      "@/lib/supabase/client": {
        createClient: () => ({
          from: (tabla: string) => {
            const consulta: Record<string, unknown> = {};
            const anotada = { tabla, pasos: "" };
            consultas.push(anotada);
            for (const paso of ["select", "eq", "in", "order", "limit"]) {
              consulta[paso] = (...args: unknown[]) => { anotada.pasos += `${paso} ${JSON.stringify(args)} `; return consulta; };
            }
            consulta.then = (listo: (r: Respuesta) => unknown) => Promise.resolve(filas[tabla] ?? { data: [], error: null }).then(listo);
            return consulta;
          },
        }),
      },
    },
    /** Pinta, corre los efectos que toquen y vuelve a pintar con lo que leyeron. */
    asentar: async <T>(pintar: () => T): Promise<T> => {
      const pantalla = pintor.montar(pintar, undefined);
      pantalla.arbol();
      correr();
      await contesta();
      return pantalla.arbol() as T;
    },
    pasan: async (segundos: number) => {
      mock.timers.tick(segundos * 1_000);
      await contesta();
    },
    salir,
  };
}

async function montarSinVentas(filas: Record<string, Respuesta>, userId = COMPRADOR, encendidos = true) {
  const { stubs, globales, asentar, ...chat } = banco(filas);
  const { PagosSinVentas } = await cargarReal<ModuloSinVentas>("components/pagos/pagos-sin-ventas.tsx", {
    stubs: { ...stubs, "./orden-pago-card": { OrdenPagoCard: Tarjeta }, "@/lib/pagos/flag": { pagosHabilitado: () => encendidos } },
    globales,
  });
  const onCambio = () => {};
  return {
    ...chat,
    onCambio,
    pintar: (vuelta = 0) => asentar(() => PagosSinVentas({ chatId: CHAT, userId, vuelta, onCambio })),
  };
}
const tarjetas = (arbol: unknown) =>
  buscarElementos(arbol, Tarjeta).map((t) => t.props as unknown as { orden: OrdenPagoVista; reclamo: ReclamoVista | null; disputaDelBanco: boolean; rol: string; chatCerrado?: boolean; onCambio: unknown });

async function montarHook(filas: Record<string, Respuesta>, habilitado = true) {
  const { stubs, globales, asentar, ...chat } = banco(filas);
  const preguntadas: string[] = [];
  /** Lo que contesta la base cuando se le pregunta si se puede ofrecer el boton. */
  const oferta: { respuesta: ResultadoPagos<boolean> } = { respuesta: { ok: true, datos: true } };
  const { usePagosDeOperaciones } = await cargarReal<ModuloHook>("hooks/use-pagos-de-operaciones.ts", {
    stubs: {
      ...stubs,
      "@/lib/pagos/flag": { pagosHabilitado: () => true },
      "@/lib/pagos/cliente": {
        crearClientePagos: () => ({ puedeOfrecer: async (v: string) => { preguntadas.push(v); return oferta.respuesta; } }),
      },
    },
    globales,
  });
  const operaciones = [operacion(1), operacion(2)];
  return { ...chat, preguntadas, oferta, pintar: () => asentar(() => usePagosDeOperaciones({ operaciones, userId: COMPRADOR, habilitado })) };
}

test("sin ventas: quien pago ve sus pagos del chat, el mas nuevo al final y con su reclamo", async () => {
  const chat = await montarSinVentas({
    ordenes_pago: { data: [orden(2, "en_disputa"), orden(1, "cancelada")], error: null },
    ordenes_reclamos: { data: [reclamo(id(9), id(2), "abierto")], error: null },
  });
  const vistas = tarjetas(await chat.pintar());
  assert.deepEqual(vistas.map((v) => [v.orden.id, v.rol, v.reclamo?.id ?? null]), [[id(1), "comprador", null], [id(2), "comprador", id(9)]]);
  assert.equal(vistas[0]?.onCambio, chat.onCambio, "cada accion avisa al chat para volver a leer");
  assert.ok(vistas.every((v) => v.chatCerrado), "la tarjeta sabe que no hay chat donde acordar una entrega nueva");
  const pasos = chat.consultas.find((c) => c.tabla === "ordenes_pago")?.pasos ?? "";
  assert.match(pasos, new RegExp(`eq \\["chat_id","${CHAT}"\\]`), "solo las de este chat");
  assert.match(pasos, /order \["creada_at",\{"ascending":false\}\] limit \[20\]/, "las mas nuevas, con tope");
});

test("sin ventas: quien vende ve las suyas como vendedor, para teclear el codigo", async () => {
  const chat = await montarSinVentas({ ordenes_pago: { data: [orden(1, "autorizada")], error: null } }, VENDEDOR);
  assert.deepEqual(tarjetas(await chat.pintar()).map((v) => v.rol), ["vendedor"]);
});

test("sin ventas y sin pagos no se pinta nada", async () => {
  const chat = await montarSinVentas({ ordenes_pago: { data: [], error: null } });
  assert.equal(await chat.pintar(), null);
  assert.deepEqual(chat.consultas.map((c) => c.tabla), ["ordenes_pago"], "sin ordenes no hay reclamos que leer");
});

test("sin ventas: al pedir otra vuelta se vuelve a leer; si esa lectura falla, el pago no desaparece", async () => {
  const filas: Record<string, Respuesta> = { ordenes_pago: { data: [orden(1, "autorizada")], error: null } };
  const chat = await montarSinVentas(filas);
  await chat.pintar(0);
  filas.ordenes_pago = { data: [orden(1, "cobrada")], error: null };
  assert.deepEqual(tarjetas(await chat.pintar(1)).map((v) => v.orden.estado), ["cobrada"]);
  filas.ordenes_pago = SIN_RED;
  assert.deepEqual(tarjetas(await chat.pintar(2)).map((v) => v.orden.estado), ["cobrada"]);
});

test("sin ventas: lo que no se pudo leer se vuelve a pedir solo; con la bandera apagada se pregunta una vez, como siempre", async () => {
  for (const [encendidos, lecturas] of [[true, 2], [false, 1]] as const) {
    const filas: Record<string, Respuesta> = { ordenes_pago: SIN_RED };
    const chat = await montarSinVentas(filas, COMPRADOR, encendidos);
    assert.equal(await chat.pintar(), null);
    filas.ordenes_pago = { data: [orden(1, "autorizada")], error: null };
    await chat.pasan(4);
    assert.deepEqual([chat.lecturas(), tarjetas(await chat.pintar()).length], [lecturas, lecturas - 1]);
  }
});

test("por venta: cada una con su orden y su reclamo abierto, y solo se pregunta si se puede ofrecer por la que no tiene", async () => {
  const chat = await montarHook({
    ordenes_pago: { data: [orden(1, "en_disputa")], error: null },
    // Vienen del mas nuevo al mas viejo: el abierto gana aunque no sea el mas nuevo.
    ordenes_reclamos: { data: [reclamo(id(8), id(1), "resuelto"), reclamo(id(9), id(1), "abierto")], error: null },
  });
  const { porVenta } = await chat.pintar();
  assert.deepEqual([...porVenta].map(([v, p]) => [v, p.orden?.id ?? null, p.reclamo?.id ?? null, p.puedeOfrecer]), [
    [venta(1), id(1), id(9), false],
    [venta(2), null, null, true],
  ]);
  assert.deepEqual(chat.preguntadas, [venta(2)]);
  assert.match(chat.consultas[0]?.pasos ?? "", new RegExp(`in \\["sale_confirmation_id",\\["${venta(1)}","${venta(2)}"\\]\\]`));
});

test("de un pago en revision se sabe si la abrio el banco: manda lo ultimo que lo puso ahi", async () => {
  const paso = (n: number, evento: string, hora: string) => ({ orden_id: id(n), evento, creado_at: `2026-12-22T${hora}:00+00:00` });
  const resuelto = (hora: string) => ({ ...reclamo(id(8), id(2), "resuelto"), resuelto_at: `2026-12-22T${hora}:00+00:00` });
  const filas: Record<string, Respuesta> = {
    ordenes_pago: { data: [orden(4, "cobrada"), orden(3, "en_disputa"), orden(2, "en_disputa"), orden(1, "en_disputa")], error: null },
    ordenes_reclamos: { data: [reclamo(id(9), id(3), "abierto"), resuelto("16:00")], error: null },
    // De la mas nueva a la mas vieja: la 2 tuvo antes un reclamo, y a la 1 el banco ya la habia soltado una vez.
    ordenes_historial: {
      data: [
        paso(1, "pago.fuera_de_banda", "18:00"), paso(2, "contracargo.abierto", "17:00"),
        paso(1, "contracargo.abierto", "16:30"), paso(2, "reclamo.abierto", "15:30"),
      ],
      error: null,
    },
  };
  const chat = await montarSinVentas(filas);
  const delBanco = async (vuelta: number) => tarjetas(await chat.pintar(vuelta)).filter((v) => v.disputaDelBanco).map((v) => v.orden.id);
  assert.deepEqual(await delBanco(0), [id(2)]);
  const pasos = chat.consultas.find((c) => c.tabla === "ordenes_historial")?.pasos ?? "";
  assert.ok(pasos.includes(`in ["orden_id",["${id(2)}","${id(1)}"]]`), `solo las que estan en revision y sin reclamo abierto: ${pasos}`);
  assert.match(pasos, /eq \["a","en_disputa"\] order \["id",\{"ascending":false\}\]/);

  // El reclamo seguia abierto cuando se anoto ese paso: quien la tiene en revision pudo ser el reclamo.
  filas.ordenes_reclamos = { data: [reclamo(id(9), id(3), "abierto"), resuelto("17:30")], error: null };
  assert.deepEqual(await delBanco(1), []);

  filas.ordenes_reclamos = { data: [], error: null };
  filas.ordenes_historial = SIN_RED;
  assert.equal(tarjetas(await chat.pintar(2)).length, 4, "si no se pudo saber, los pagos siguen a la vista");
  assert.deepEqual(await delBanco(2), []);
});

test("por venta: tambien sabe si la revision la abrio el banco, y sin pagos en revision no lo pregunta", async () => {
  const filas: Record<string, Respuesta> = {
    ordenes_pago: { data: [orden(1, "en_disputa")], error: null },
    ordenes_historial: { data: [{ orden_id: id(1), evento: "contracargo.abierto", creado_at: "2026-12-22T17:00:00+00:00" }], error: null },
  };
  const chat = await montarHook(filas);
  assert.deepEqual([...(await chat.pintar()).porVenta.values()].map((p) => p.disputaDelBanco), [true, false]);
  const cobrada = await montarHook({ ...filas, ordenes_pago: { data: [orden(1, "cobrada")], error: null } });
  assert.equal((await cobrada.pintar()).porVenta.get(venta(1))?.disputaDelBanco, false);
  assert.deepEqual(cobrada.consultas.map((c) => c.tabla), ["ordenes_pago", "ordenes_reclamos"]);
});

test("por venta: si falla la lectura de ordenes o la de reclamos, se queda lo que ya habia", async () => {
  for (const tabla of ["ordenes_pago", "ordenes_reclamos"]) {
    const filas: Record<string, Respuesta> = { ordenes_pago: { data: [orden(1, "autorizada")], error: null } };
    const chat = await montarHook(filas);
    const antes = await chat.pintar();
    filas.ordenes_pago = { data: [orden(1, "cobrada")], error: null };
    filas[tabla] = SIN_RED;
    antes.refrescar();
    const despues = await chat.pintar();
    assert.equal(despues.vuelta, antes.vuelta + 1);
    assert.equal(despues.porVenta.get(venta(1))?.orden?.estado, "autorizada", tabla);
  }
});

test("por venta: lo que no se pudo leer se vuelve a pedir solo, cada vez mas espaciado, hasta saber como va el pago", async () => {
  const filas: Record<string, Respuesta> = { ordenes_pago: SIN_RED };
  const chat = await montarHook(filas);
  assert.equal((await chat.pintar()).porVenta.size, 0);
  await chat.pasan(4);
  await chat.pasan(9);
  assert.equal(chat.lecturas(), 2, "la segunda pausa es mas larga");
  filas.ordenes_pago = { data: [orden(1, "reembolsada")], error: null };
  await chat.pasan(1);
  assert.equal((await chat.pintar()).porVenta.get(venta(1))?.orden?.estado, "reembolsada");
  await chat.pasan(300);
  assert.equal(chat.lecturas(), 3, "ya se sabe: no se pide mas");
});

test("al salir del chat, o si ya se volvio a leer, no queda otro intento puesto", async () => {
  const chat = await montarHook({ ordenes_pago: SIN_RED });
  (await chat.pintar()).refrescar();
  await chat.pintar();
  await chat.pasan(4);
  assert.equal(chat.lecturas(), 3, "el intento de la lectura anterior ya no cuenta");
  const sinVentas = await montarSinVentas({ ordenes_pago: SIN_RED });
  await sinVentas.pintar();
  for (const abierto of [chat, sinVentas]) abierto.salir();
  await chat.pasan(300);
  assert.deepEqual([chat.lecturas(), sinVentas.lecturas()], [3, 1]);
});

test("por venta: si falla la pregunta de la oferta se queda lo que ya decia; con el boton se iria su aviso", async () => {
  const chat = await montarHook({ ordenes_pago: { data: [], error: null } });
  const seOfreceCuando = async (respuesta: ResultadoPagos<boolean>) => {
    chat.oferta.respuesta = respuesta;
    (await chat.pintar()).refrescar();
    return (await chat.pintar()).porVenta.get(venta(1))?.puedeOfrecer;
  };
  assert.equal(await seOfreceCuando({ ok: true, datos: true }), true);
  assert.equal(await seOfreceCuando({ ok: false, error: "error_interno" }), true, "un fallo no lo quita");
  assert.equal(await seOfreceCuando({ ok: true, datos: false }), false, "un no de la base si");
  assert.equal(await seOfreceCuando({ ok: false, error: "error_interno" }), false, "y un fallo no lo inventa");
});

test("por venta: con los pagos apagados y sin avisos no se consulta nada", async () => {
  const chat = await montarHook({}, false);
  assert.equal((await chat.pintar()).porVenta.size, 0);
  assert.deepEqual(chat.consultas, []);
});
