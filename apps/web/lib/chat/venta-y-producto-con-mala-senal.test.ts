/**
 * Proponer una venta y elegir el producto del chat cuando la señal falla, en los archivos reales: mientras contestan se
 * puede cerrar, lo que no se sabe se dice así, y repetir una venta no crea otra.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";
import type { ProductoChat } from "./producto-activo";

type Formulario = typeof import("../../app/(marketplace)/chat/[id]/sale-confirmation-form");
type Selector = typeof import("../../app/(marketplace)/chat/[id]/chat-product-selector");
type PropsDelSelector = Parameters<Selector["ChatProductSelector"]>[0];
type Contesta = () => Promise<object>;

const [COMPRA, VENDE, CHAT, OTRO_CHAT] = ["compra", "vende", "chat", "otro-chat"];
const SIN_RESULTADO = "No pudimos comprobar el resultado. Reintenta con los mismos datos; no se creará otra confirmación.";
const YA_ESTABA = "Esta venta ya se había registrado; está en el historial del chat. Si es una nueva, toca «Confirmar venta» otra vez.";
const HAY_OTRA = "Este chat ya tiene otra venta por confirmar. Confírmenla o cancélenla antes de volver a mandar la tuya.";
const SE_CORTA: Contesta = () => Promise.reject(new DOMException("signal is aborted without reason", "AbortError"));
const NO_SE_SUPO: Contesta = async () => ({ error: "No se pudo comprobar el resultado. Reintenta el mismo envío.", code: "UNAVAILABLE" });
/** Había quedado desde un intento anterior, y ya se cerró. */
const QUEDO_DE_ANTES: Contesta = async () => ({ confirmation: { id: "v1", status: "completed" }, repeated: true });
const nada = () => {};

/** En qué chat, con qué cuenta y de qué producto. */
interface Donde { chatId?: string; currentUserId?: string; product?: ProductoChat }

const producto = (id: string, titulo: string): ProductoChat => ({
  id, titulo, precio: 180, modo_precio: "precio", precio_negociable: true, imagen_principal: null,
  creador_id: VENDE, estatus: "disponible", is_hidden: false,
});
const TAZA = producto("taza", "Taza");
const PLATO = producto("plato", "Plato");

/** Algo que contesta cuando la prueba quiera. */
function pendiente() {
  let contestar: (que: Contesta) => void = nada;
  const espera = new Promise<object>((listo) => { contestar = (que) => listo(que()); });
  return { contesta: () => espera, contestar };
}

/** Un archivo del chat, cargado una sola vez como en la página. `montar` lo pone y `quitar` lo quita, con su limpieza. */
async function cargar<M>(archivo: string, stubs: Record<string, object>) {
  let puestos: Record<string, unknown> = {};
  const react = Object.fromEntries(["useState", "useRef", "useEffect"].map((gancho) =>
    [gancho, (...valores: unknown[]) => (puestos[gancho] as (...v: unknown[]) => unknown)(...valores)]));
  const modulo = await cargarReal<M>(archivo, { stubs: { react, ...stubs } });
  const montar = (pintar: () => unknown) => {
    const pintor = pintorDeCliente();
    const { react: suyos, correr, salir } = conEfectos(pintor.react);
    const { arbol, tocar } = pintor.montar(() => { puestos = suyos; return pintar(); }, undefined);
    let puesto = true;
    const calma = async () => {
      for (let n = 0; n < 4; n++) {
        // Lo que ya se quitó no se vuelve a pintar.
        if (puesto) { arbol(); correr(); }
        await new Promise((listo) => setImmediate(listo));
      }
    };
    return {
      arbol, tocar, calma,
      quitar: () => { puesto = false; salir(); },
      aviso: () => textoDe(buscarPorProp(arbol(), "role", "alert").map((p) => p.children)),
      apagado: (nombre: string) => {
        const boton = buscarElementos(arbol(), "button").find((b) => (b.props?.["aria-label"] ?? textoDe(b)) === nombre);
        assert.ok(boton, `no hay un botón «${nombre}»`);
        return !!boton.props?.disabled;
      },
    };
  };
  return { modulo, montar };
}

/** El formulario de «Confirmar venta». `abrir` lo monta de nuevo, con lo que la página recuerda de la vez anterior. */
async function formularios() {
  const enviadas: Array<Record<string, unknown>> = [];
  const servidor: { contesta: Contesta } = { contesta: async () => ({ confirmation: { id: "v1", status: "pending_confirmation" }, repeated: false }) };
  const flotantes = espia<[string]>();
  const { modulo, montar } = await cargar<Formulario>("app/(marketplace)/chat/[id]/sale-confirmation-form.tsx", {
    "@/lib/chat/proponer-venta": { proponerVenta: (datos: Record<string, unknown>) => { enviadas.push(datos); return servidor.contesta(); } },
    "@/hooks/use-cobro-con-tarjeta": { useCobroConTarjeta: () => false },
    "./sale-confirmation-form.module.css": { default: {} },
    "@/lib/chat/avisar-tarde": { avisarTarde: flotantes },
  });
  const abrir = async ({ chatId = CHAT, currentUserId = COMPRA, product = TAZA }: Donde = {}) => {
    const pasos: string[] = [];
    let [hayVentaPorConfirmar, esOtraVenta] = [false, false];
    const cerrar = () => { pasos.push("se cierra"); pantalla.quitar(); };
    const pantalla = montar(() => modulo.SaleConfirmationForm({
      chatId, currentUserId, product, productRevision: 4, hayVentaPorConfirmar, esOtraVenta, onClose: cerrar,
      onCreated: () => pasos.push("quedó"), onSinRespuesta: () => pasos.push("sin respuesta"),
    }));
    const campo = (id: string) => buscarPorProp(pantalla.arbol(), "id", id)[0] as { value: string; onChange: (e: object) => void };
    await pantalla.calma();
    return {
      ...pantalla, pasos, cerrar,
      notas: () => campo("sale-notes").value,
      escribir: async (value: string) => { campo("sale-notes").onChange({ target: { value } }); await pantalla.calma(); },
      enviar: async () => {
        (buscarElementos(pantalla.arbol(), "form")[0]?.props?.onSubmit as (e: object) => void)({ preventDefault: nada });
        await pantalla.calma();
      },
      /** Los campos: en duda no se tocan, para repetir lo mismo. */
      bloqueado: () => buscarElementos(pantalla.arbol(), "fieldset")[0]?.props?.disabled,
      apareceUnaVenta: async ({ esOtra = false } = {}) => { [hayVentaPorConfirmar, esOtraVenta] = [true, esOtra]; await pantalla.calma(); },
    };
  };
  return { abrir, enviadas, servidor, flotantes, olvidarVentasEnDuda: modulo.olvidarVentasEnDuda };
}

test("si se corta al proponer no se da por perdida, y repetirla manda lo mismo con la misma clave", async () => {
  const { abrir, enviadas, servidor } = await formularios();
  const quedo = servidor.contesta;
  const formulario = await abrir();
  await formulario.escribir("Con caja");
  servidor.contesta = SE_CORTA;
  await formulario.enviar();
  assert.equal(formulario.aviso(), SIN_RESULTADO);
  servidor.contesta = NO_SE_SUPO;
  await formulario.enviar();
  assert.match(formulario.aviso(), /^No se pudo comprobar el resultado\. /);
  assert.deepEqual([formulario.bloqueado(), formulario.apagado("Confirmar venta")], [true, false]);
  assert.deepEqual(formulario.pasos, ["sin respuesta", "sin respuesta"], "el chat se vuelve a leer, por si quedó");
  servidor.contesta = quedo;
  await formulario.enviar();
  assert.deepEqual(formulario.pasos.slice(2), ["quedó", "se cierra"]);
  assert.equal(enviadas[0]?.notas, "Con caja");
  assert.deepEqual([enviadas[1], enviadas[2]], [enviadas[0], enviadas[0]]);
  // La que sigue ya es otra.
  await (await abrir()).enviar();
  assert.notEqual(enviadas[3]?.idempotencyKey, enviadas[0]?.idempotencyKey);
});

test("mientras contestan se puede cerrar, y al volver a abrirlo sigue esperando esa misma venta", async () => {
  const { abrir, enviadas, servidor } = await formularios();
  const quedo = servidor.contesta;
  const { contesta: esperar, contestar } = pendiente();
  servidor.contesta = esperar;
  const formulario = await abrir();
  await formulario.escribir("Con caja");
  await formulario.enviar();
  assert.deepEqual([formulario.aviso(), formulario.apagado("Enviando...")], ["", true]);
  assert.equal(formulario.apagado("Cerrar confirmación"), false);
  await formulario.tocar("Cerrar confirmación");
  const otraVez = await abrir();
  assert.deepEqual([otraVez.aviso(), otraVez.notas(), otraVez.bloqueado(), otraVez.apagado("Enviando...")], ["", "Con caja", true, true], "todavía no falla nada");
  await otraVez.enviar();
  assert.equal(enviadas.length, 1, "no se manda otra vez mientras contestan");
  contestar(SE_CORTA);
  await otraVez.calma();
  assert.deepEqual([otraVez.aviso(), otraVez.bloqueado(), otraVez.apagado("Confirmar venta")], [SIN_RESULTADO, true, false]);
  servidor.contesta = quedo;
  await otraVez.enviar();
  assert.deepEqual([enviadas.length, enviadas[1]], [2, enviadas[0]]);
});

test("si el chat deja de enseñar el formulario mientras contestan y la venta quedó, se cierra: no vuelve a salir en blanco", async () => {
  const { abrir, servidor, flotantes } = await formularios();
  const quedo = servidor.contesta;
  const { contesta: esperar, contestar } = pendiente();
  servidor.contesta = esperar;
  const formulario = await abrir();
  await formulario.enviar();
  // Nadie lo cerró: no se pudieron leer las ventas, o el producto ya es otro.
  formulario.quitar();
  contestar(quedo);
  await new Promise((listo) => setImmediate(listo));
  assert.deepEqual([formulario.pasos, flotantes.llamadas], [["quedó", "se cierra"], []]);
});

test("lo que contestan con el formulario ya cerrado se dice aparte, y al volver a abrirlo está como quedó", async () => {
  const NO_SE_SABE = ["No sabemos si la venta se registró. Si quedó, la verás en el chat."];
  const OTRA = "Este chat ya tiene una venta por confirmar.";
  const CAMBIO = "El precio cambió.";
  for (const [caso, contesta, dice, pasos, alVolver] of [
    // Si en su lugar ya se abrió otra venta, esa no se cierra: lo sabe el chat.
    ["quedó", undefined, [], ["quedó", "se cierra"], { aviso: "", notas: "", bloqueado: false }],
    ["quedó de antes", QUEDO_DE_ANTES, [], ["quedó", "se cierra"], { aviso: "", notas: "", bloqueado: false }],
    ["se cortó", SE_CORTA, NO_SE_SABE, ["sin respuesta"], { aviso: SIN_RESULTADO, notas: "Con caja", bloqueado: true }],
    ["no se supo", NO_SE_SUPO, NO_SE_SABE, ["sin respuesta"], { aviso: SIN_RESULTADO, notas: "Con caja", bloqueado: true }],
    ["dijeron que no", async () => ({ error: OTRA, code: "PENDING_CONFIRMATION" }), [`La venta no se registró. ${OTRA}`], [], { aviso: "", notas: "Con caja", bloqueado: false }],
    ["cambió el precio", async () => ({ error: CAMBIO, code: "PRICE_CHANGED" }), [`La venta no se registró. ${CAMBIO}`], [], { aviso: "", notas: "Con caja", bloqueado: true }],
  ] as Array<[string, Contesta | undefined, string[], string[], object]>) {
    const { abrir, servidor, flotantes } = await formularios();
    const quedo = servidor.contesta;
    const { contesta: esperar, contestar } = pendiente();
    servidor.contesta = esperar;
    const formulario = await abrir();
    await formulario.escribir("Con caja");
    await formulario.enviar();
    formulario.cerrar();
    contestar(contesta ?? quedo);
    await new Promise((listo) => setImmediate(listo));
    assert.deepEqual(flotantes.llamadas.flat(), dice, caso);
    assert.deepEqual(formulario.pasos, ["se cierra", ...pasos], caso);
    const otraVez = await abrir();
    assert.deepEqual({ aviso: otraVez.aviso(), notas: otraVez.notas(), bloqueado: otraVez.bloqueado() }, alVolver, caso);
  }
});

test("si se volvió a abrir mientras contestaban, ahí se dice en qué quedó, y no aparte", async () => {
  const OTRA = "Este chat ya tiene una venta por confirmar.";
  for (const [caso, contesta, pasos, aviso, bloqueado] of [
    ["se cortó", SE_CORTA, ["sin respuesta"], SIN_RESULTADO, true],
    ["dijeron que no", async () => ({ error: OTRA, code: "PENDING_CONFIRMATION" }), [], OTRA, false],
    ["quedó de antes", QUEDO_DE_ANTES, ["quedó"], YA_ESTABA, false],
  ] as Array<[string, Contesta, string[], string, boolean]>) {
    const { abrir, enviadas, servidor, flotantes } = await formularios();
    const { contesta: esperar, contestar } = pendiente();
    servidor.contesta = esperar;
    const formulario = await abrir();
    await formulario.enviar();
    formulario.cerrar();
    const otraVez = await abrir();
    contestar(contesta);
    await otraVez.calma();
    assert.deepEqual([formulario.pasos.slice(1), otraVez.pasos, flotantes.llamadas], [pasos, [], []], caso);
    assert.deepEqual([otraVez.aviso(), otraVez.bloqueado(), otraVez.apagado("Confirmar venta")], [aviso, bloqueado, false], caso);
    await otraVez.enviar();
    assert.equal(enviadas[1]?.idempotencyKey === enviadas[0]?.idempotencyKey, contesta !== QUEDO_DE_ANTES, `${caso}: la misma venta lleva la misma clave`);
  }
});

test("si se volvió a abrir mientras contestaban y la venta quedó, el que se cierra es el que está abierto", async () => {
  const { abrir, servidor, flotantes } = await formularios();
  const quedo = servidor.contesta;
  const { contesta: esperar, contestar } = pendiente();
  servidor.contesta = esperar;
  const formulario = await abrir();
  await formulario.enviar();
  formulario.cerrar();
  const otraVez = await abrir();
  contestar(quedo);
  await otraVez.calma();
  assert.deepEqual([formulario.pasos, otraVez.pasos, flotantes.llamadas], [["se cierra", "quedó"], ["se cierra"], []]);
});

test("si su tarjeta sale antes de que contesten, lo que llegue después no avisa ni toca la venta que se esté mandando", async () => {
  for (const [caso, contesta, paso] of [
    ["se cortó", SE_CORTA, "sin respuesta"],
    ["no se supo", NO_SE_SUPO, "sin respuesta"],
    ["quedó", undefined, "quedó"],
    ["quedó de antes", QUEDO_DE_ANTES, "quedó"],
  ] as Array<[string, Contesta | undefined, string]>) {
    const { abrir, enviadas, servidor, flotantes, olvidarVentasEnDuda } = await formularios();
    const quedo = servidor.contesta;
    const [primera, segunda] = [pendiente(), pendiente()];
    servidor.contesta = primera.contesta;
    const formulario = await abrir();
    await formulario.enviar();
    olvidarVentasEnDuda(COMPRA, CHAT);
    // Esa ya se cerró, y del mismo producto se propone otra.
    servidor.contesta = segunda.contesta;
    const siguiente = await abrir();
    await siguiente.escribir("Otra");
    await siguiente.enviar();
    primera.contestar(contesta ?? quedo);
    await siguiente.calma();
    assert.deepEqual([formulario.pasos, flotantes.llamadas], [["se cierra", paso], []], caso);
    assert.deepEqual([siguiente.pasos, siguiente.aviso(), siguiente.notas(), siguiente.apagado("Enviando...")], [[], "", "Otra", true], caso);
    segunda.contestar(quedo);
    await siguiente.calma();
    assert.deepEqual(siguiente.pasos, ["quedó", "se cierra"], caso);
    assert.notEqual(enviadas[1]?.idempotencyKey, enviadas[0]?.idempotencyKey, caso);
  }
});

test("si dicen que no cuando ya se ve en el chat una suya, se dice aparte", async () => {
  const { abrir, servidor, flotantes, olvidarVentasEnDuda } = await formularios();
  const { contesta: esperar, contestar } = pendiente();
  servidor.contesta = esperar;
  await (await abrir()).enviar();
  olvidarVentasEnDuda(COMPRA, CHAT);
  contestar(async () => ({ error: "Este chat ya tiene una venta por confirmar.", code: "PENDING_CONFIRMATION" }));
  await new Promise((listo) => setImmediate(listo));
  assert.deepEqual(flotantes.llamadas.flat(), ["La venta no se registró. Este chat ya tiene una venta por confirmar."]);
});

test("cuando aparece la venta, el formulario que no sabía si quedó se cierra solo; el que se está llenando, no", async () => {
  const { abrir, servidor } = await formularios();
  const llenando = await abrir();
  await llenando.escribir("Con caja");
  await llenando.apareceUnaVenta();
  assert.deepEqual([llenando.pasos, llenando.notas()], [[], "Con caja"]);

  servidor.contesta = SE_CORTA;
  const enDuda = await abrir();
  await enDuda.enviar();
  await enDuda.apareceUnaVenta();
  assert.deepEqual(enDuda.pasos, ["sin respuesta", "se cierra"]);
  const despues = await abrir();
  assert.deepEqual([despues.aviso(), despues.notas()], ["", ""], "de esa ya no queda nada que repetir");
});

test("si la que se repite ya había quedado y ya se cerró, lo dice, y la que sigue es otra venta", async () => {
  const { abrir, enviadas, servidor } = await formularios();
  const formulario = await abrir();
  servidor.contesta = SE_CORTA;
  await formulario.enviar();
  servidor.contesta = QUEDO_DE_ANTES;
  await formulario.enviar();
  assert.equal(formulario.aviso(), YA_ESTABA);
  assert.deepEqual([formulario.pasos, formulario.bloqueado()], [["sin respuesta", "quedó"], false]);
  await formulario.enviar();
  assert.equal(enviadas[1]?.idempotencyKey, enviadas[0]?.idempotencyKey);
  assert.notEqual(enviadas[2]?.idempotencyKey, enviadas[0]?.idempotencyKey);
});

test("con una venta por confirmar en el chat se olvida y se cierra lo que quedó en duda ahí, y nada más", async () => {
  const { abrir, servidor, olvidarVentasEnDuda } = await formularios();
  servidor.contesta = SE_CORTA;
  const otras: Donde[] = [{ chatId: OTRO_CHAT }, { currentUserId: VENDE }];
  const [enDuda, ...deOtros] = await Promise.all([{}, ...otras].map((donde) => abrir(donde)));
  for (const formulario of [enDuda, ...deOtros]) await formulario?.enviar();
  const llenando = await abrir({ product: PLATO });
  await llenando.escribir("A medias");
  // Aunque el chat no lo esté enseñando.
  enDuda?.quitar();
  olvidarVentasEnDuda(COMPRA, CHAT);
  assert.deepEqual([enDuda?.pasos, ...deOtros.map(({ pasos }) => pasos), llenando.pasos], [["sin respuesta", "se cierra"], ["sin respuesta"], ["sin respuesta"], []]);
  const quedaEn = async (donde: Donde) => { const { aviso, notas } = await abrir(donde); return [aviso(), notas()]; };
  assert.deepEqual(await quedaEn({}), ["", ""]);
  for (const donde of otras) assert.deepEqual(await quedaEn(donde), [SIN_RESULTADO, ""]);
  assert.deepEqual(await quedaEn({ product: PLATO }), ["", "A medias"]);
});

test("si la venta que aparece es otra, la que quedó en duda no se pierde: se dice, y ya se puede cambiar", async () => {
  // Ya sin la otra: con otros datos es una venta nueva; con los mismos no se crea dos veces, por si sí había quedado.
  for (const [nota, esLaMisma] of [["Sin caja", false], ["Con caja", true]] as const) {
    const { abrir, enviadas, servidor, flotantes } = await formularios();
    const quedo = servidor.contesta;
    servidor.contesta = SE_CORTA;
    const formulario = await abrir();
    await formulario.escribir("Con caja");
    await formulario.enviar();
    await formulario.apareceUnaVenta({ esOtra: true });
    assert.deepEqual([formulario.pasos, flotantes.llamadas], [["sin respuesta"], []], "no se cierra");
    assert.deepEqual([formulario.aviso(), formulario.notas(), formulario.bloqueado()], [HAY_OTRA, "Con caja", false]);
    formulario.cerrar();
    const otraVez = await abrir();
    assert.deepEqual([otraVez.aviso(), otraVez.notas(), otraVez.bloqueado()], ["", "Con caja", false]);
    servidor.contesta = esLaMisma ? QUEDO_DE_ANTES : quedo;
    await otraVez.escribir(nota);
    await otraVez.enviar();
    assert.deepEqual([enviadas.length, enviadas[1]?.notas, enviadas[1]?.idempotencyKey === enviadas[0]?.idempotencyKey], [2, nota, esLaMisma]);
    assert.deepEqual(otraVez.pasos, esLaMisma ? ["quedó"] : ["quedó", "se cierra"]);
    if (esLaMisma) assert.equal(otraVez.aviso(), YA_ESTABA);
  }
});

test("si aparece otra venta mientras contestan, el formulario sigue ahí con lo escrito hasta que lo hagan", async () => {
  const OTRA = "Este chat ya tiene una venta por confirmar.";
  for (const [caso, contesta, pasos, aviso] of [
    ["dijeron que no", async () => ({ error: OTRA, code: "PENDING_CONFIRMATION" }), [], OTRA],
    ["se cortó", SE_CORTA, ["sin respuesta"], HAY_OTRA],
    ["quedó", undefined, ["quedó", "se cierra"], ""],
  ] as Array<[string, Contesta | undefined, string[], string]>) {
    const { abrir, enviadas, servidor, flotantes, olvidarVentasEnDuda } = await formularios();
    const quedo = servidor.contesta;
    const { contesta: esperar, contestar } = pendiente();
    servidor.contesta = esperar;
    const formulario = await abrir();
    await formulario.escribir("Con caja");
    await formulario.enviar();
    await formulario.apareceUnaVenta({ esOtra: true });
    olvidarVentasEnDuda(COMPRA, CHAT, true);
    await formulario.calma();
    assert.deepEqual([formulario.pasos, formulario.aviso(), formulario.notas(), formulario.apagado("Enviando...")], [[], "", "Con caja", true], caso);
    contestar(contesta ?? quedo);
    await formulario.calma();
    assert.deepEqual([formulario.pasos, flotantes.llamadas], [pasos, []], caso);
    if (!contesta) continue;
    assert.deepEqual([formulario.aviso(), formulario.notas(), formulario.bloqueado()], [aviso, "Con caja", false], caso);
    servidor.contesta = quedo;
    await formulario.enviar();
    assert.deepEqual(enviadas[1], enviadas[0], `${caso}: la misma venta lleva la misma clave`);
  }
});

test("si al repetirla dicen que el precio cambió, la otra venta que aparece no lo tapa", async () => {
  const CAMBIO = "El precio cambió.";
  const { abrir, servidor } = await formularios();
  servidor.contesta = SE_CORTA;
  const formulario = await abrir();
  await formulario.enviar();
  servidor.contesta = async () => ({ error: CAMBIO, code: "PRICE_CHANGED" });
  await formulario.enviar();
  await formulario.apareceUnaVenta({ esOtra: true });
  assert.deepEqual([formulario.pasos, formulario.aviso(), formulario.apagado("Cerrar y actualizar producto")], [["sin respuesta"], CAMBIO, false]);
});

test("con otra venta por confirmar en el chat, lo que quedó en duda sin verse también se conserva, y ya se puede cambiar", async () => {
  const { abrir, servidor, flotantes, olvidarVentasEnDuda } = await formularios();
  servidor.contesta = SE_CORTA;
  const [enDuda, deOtroChat] = [await abrir(), await abrir({ chatId: OTRO_CHAT })];
  for (const formulario of [enDuda, deOtroChat]) {
    await formulario.escribir("Con caja");
    await formulario.enviar();
    formulario.quitar();
  }
  olvidarVentasEnDuda(COMPRA, CHAT, true);
  assert.deepEqual([enDuda.pasos, flotantes.llamadas], [["sin respuesta"], []]);
  const quedaEn = async (donde: Donde) => { const { aviso, notas, bloqueado } = await abrir(donde); return [aviso(), notas(), bloqueado()]; };
  assert.deepEqual(await quedaEn({}), ["", "Con caja", false]);
  assert.deepEqual(await quedaEn({ chatId: OTRO_CHAT }), [SIN_RESULTADO, "Con caja", true]);
});

/** «Elegir producto» abierto y con los productos cargados. */
async function abrirSelector() {
  const elegidos: object[] = [];
  const busquedas: Array<{ pedido: object; corte: AbortController }> = [];
  const servidor: { catalogo: Contesta; elegir: Contesta } = {
    catalogo: async () => ({ data: [TAZA, PLATO], sellers: [{ id: VENDE, nombre: "Barro Vivo", foto: null }], sellerId: VENDE }),
    elegir: async () => ({ data: { product: PLATO, revision: 5 } }),
  };
  const flotantes = espia<[string]>();
  const { modulo, montar } = await cargar<Selector>("app/(marketplace)/chat/[id]/chat-product-selector.tsx", {
    "@/lib/chat/producto-del-chat": {
      leerCatalogo: (pedido: object, corte: AbortController) => { busquedas.push({ pedido, corte }); return servidor.catalogo(); },
      elegirProducto: (pedido: object) => { elegidos.push(pedido); return servidor.elegir(); },
    },
    "next/image": { default: () => null },
    "@/lib/chat/avisar-tarde": { avisarTarde: flotantes },
  });
  const pasos: unknown[] = [];
  let revisando = true;
  /** La revisión que se ve en el chat. */
  let aLaVista = 4;
  const props = (): PropsDelSelector => ({
    chatId: CHAT, currentUserId: COMPRA, active: { product: TAZA, revision: 4 }, revisando,
    onSelected: (elegido) => pasos.push(elegido), onClose: () => pasos.push("se cierra"),
    onRefresh: () => pasos.push("se relee"), onSinRespuesta: (revision) => { pasos.push("sin respuesta"); return revision === aLaVista; },
  });
  const pantalla = montar(() => modulo.ChatProductSelector(props()));
  await pantalla.calma();
  const aplicar = async () => { await pantalla.tocar("Aplicar producto"); await pantalla.calma(); };
  return {
    ...pantalla, elegidos, busquedas, servidor, flotantes, pasos, aplicar,
    elegirPlato: async () => {
      (buscarElementos(pantalla.arbol(), "select")[0]?.props?.onChange as (e: object) => void)({ target: { value: PLATO.id } });
      await aplicar();
    },
    yaSeReviso: () => { revisando = false; },
    yaSeVeOtra: () => { aLaVista = 5; },
  };
}
const ELECCION = { chatId: CHAT, productId: PLATO.id, expectedRevision: 4 };
const ELEGIDO = { product: PLATO, revision: 5 };

test("al elegir otro producto, el chat lo recibe y el selector se cierra", async () => {
  const selector = await abrirSelector();
  await selector.elegirPlato();
  assert.deepEqual(selector.elegidos, [ELECCION]);
  assert.deepEqual([selector.pasos, selector.aviso(), selector.flotantes.llamadas], [[ELEGIDO, "se cierra"], "", []]);
});

test("si se corta al elegir no dice que no cambió: avisa que se revisa, y solo después que se puede repetir", async () => {
  for (const contesta of [SE_CORTA, NO_SE_SUPO]) {
    const selector = await abrirSelector();
    selector.servidor.elegir = contesta;
    await selector.elegirPlato();
    assert.deepEqual(selector.pasos, ["sin respuesta"]);
    assert.equal(selector.aviso(), "No sabemos si el producto cambió. Estamos revisando cuál quedó.");
    selector.yaSeReviso();
    assert.equal(selector.aviso(), "El cambio no aparece guardado. Puedes aplicarlo otra vez.");
    assert.equal(selector.apagado("Aplicar producto"), false);
  }
});

test("si se corta al aplicar el producto que ya estaba, no dice que falte guardar un cambio", async () => {
  const selector = await abrirSelector();
  selector.servidor.elegir = SE_CORTA;
  await selector.aplicar();
  assert.deepEqual(selector.elegidos, [{ ...ELECCION, productId: TAZA.id }]);
  selector.yaSeReviso();
  assert.deepEqual([selector.aviso(), selector.apagado("Aplicar producto")], ["", false]);
  // Tampoco si ya se cerró.
  const { contesta: esperar, contestar } = pendiente();
  selector.servidor.elegir = esperar;
  await selector.aplicar();
  selector.quitar();
  contestar(SE_CORTA);
  await new Promise((listo) => setImmediate(listo));
  assert.deepEqual([selector.pasos, selector.flotantes.llamadas], [["sin respuesta", "sin respuesta"], []]);
});

test("si el chat ya enseña otro producto, que no contesten ya no deja duda", async () => {
  for (const contesta of [SE_CORTA, NO_SE_SUPO]) {
    const selector = await abrirSelector();
    const { contesta: esperar, contestar } = pendiente();
    selector.servidor.elegir = esperar;
    await selector.elegirPlato();
    // Al cambiar, el chat pone el selector de nuevo: el que lo mandó ya no está.
    selector.yaSeVeOtra();
    selector.quitar();
    contestar(contesta);
    await new Promise((listo) => setImmediate(listo));
    assert.deepEqual([selector.pasos, selector.flotantes.llamadas], [["sin respuesta"], []]);
  }
});

test("si dicen que no, da el motivo y se vuelve a leer el chat", async () => {
  const selector = await abrirSelector();
  const motivo = "El producto del chat cambió. Actualiza la selección y revisa los datos.";
  selector.servidor.elegir = async () => ({ error: motivo, code: "PRODUCT_CHANGED" });
  await selector.elegirPlato();
  assert.deepEqual([selector.pasos, selector.aviso()], [["se relee"], motivo]);
});

test("el selector se puede cerrar mientras contestan: lo que llegue después se aplica o se dice aparte", async () => {
  for (const [caso, contesta, pasos, dice] of [
    ["cambió", async () => ({ data: ELEGIDO }), [ELEGIDO], []],
    ["se cortó", SE_CORTA, ["sin respuesta"], ["No sabemos si el producto del chat cambió. Revisa cuál aparece antes de confirmar una venta."]],
    ["no se supo", NO_SE_SUPO, ["sin respuesta"], ["No sabemos si el producto del chat cambió. Revisa cuál aparece antes de confirmar una venta."]],
    ["dijeron que no", async () => ({ error: "Ya no está disponible.", code: "NOT_AVAILABLE" }), ["se relee"], ["No se aplicó el producto que elegiste. Ya no está disponible."]],
  ] as Array<[string, Contesta, unknown[], string[]]>) {
    const selector = await abrirSelector();
    const { contesta: esperar, contestar } = pendiente();
    selector.servidor.elegir = esperar;
    await selector.elegirPlato();
    assert.equal(selector.apagado("Guardando…"), true);
    selector.quitar();
    contestar(contesta);
    await new Promise((listo) => setImmediate(listo));
    assert.deepEqual([selector.pasos, selector.flotantes.llamadas.flat()], [pasos, dice], caso);
  }
});

test("al cerrar el selector, o al buscar otra cosa, lo que se estaba leyendo se corta", async () => {
  const selector = await abrirSelector();
  const buscar = buscarElementos(selector.arbol(), "form")[0]?.props?.onSubmit as (e: object) => void;
  buscar({ preventDefault: nada });
  await selector.calma();
  const cortadas = () => selector.busquedas.map(({ corte }) => corte.signal.aborted);
  assert.deepEqual(cortadas(), [true, false]);
  selector.quitar();
  assert.deepEqual(cortadas(), [true, true]);
  assert.deepEqual(selector.busquedas[0]?.pedido, { chatId: CHAT, query: "", sellerId: VENDE });
});
