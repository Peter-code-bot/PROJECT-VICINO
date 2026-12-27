import assert from "node:assert/strict";
import test from "node:test";
import { HINTS_INTERNOS, MENSAJES_PAGOS, hintDeErrorRpc, mensajePagos, normalizarHint } from "./errores";

/**
 * Los hints de "Hints, HTTP y mensajes" (tasks.md), copiados a mano: si el
 * contrato gana o pierde uno, esta lista y MENSAJES_PAGOS tienen que cambiar
 * juntos. scripts/test-pagos-contrato.ts (T-30) los cruzara con las migraciones.
 */
const VISIBLES = [
  "no_autorizado", "cuenta_suspendida", "no_es_admin", "admin_es_parte",
  "venta_no_disponible", "orden_no_disponible", "reclamo_no_disponible", "cuenta_no_disponible", "alerta_no_disponible",
  "venta_no_pendiente", "venta_no_elegible", "vendedor_no_habilitado", "cobro_suspendido", "entrega_no_permitida",
  "categoria_no_permitida", "estado_no_permite", "orden_no_autorizada", "sin_codigo", "codigo_bloqueado",
  "codigo_congelado", "codigo_vencido", "limite_revelaciones", "cuenta_no_coincide", "reclamo_fuera_de_plazo",
  "reclamo_ya_abierto", "reclamo_ya_respondido", "respuesta_fuera_de_plazo", "reclamo_cerrado",
  "resultado_no_aplicable", "reclamo_abierto", "contracargo_abierto", "operacion_pendiente", "cuenta_ya_vinculada", "cuenta_en_uso", "cuenta_con_ordenes", "cuenta_con_ordenes_vivas",
  "venta_con_orden_viva", "usa_codigo_entrega", "usa_cancelar_orden", "tope_primeras_ventas", "tope_semanal_vendedor",
  "tope_ordenes_abiertas", "tope_semanal_comprador", "demasiados_intentos", "pausa_general",
  "monto_fuera_de_rango", "codigo_invalido", "motivo_invalido", "descripcion_invalida", "evidencia_invalida",
  "respuesta_invalida", "nota_requerida", "monto_invalido", "accion_invalida",
  "pagos_apagados", "proveedor_no_disponible", "solicitud_invalida", "sesion_invalida", "codigo_incorrecto",
] as const;
const INTERNOS = [
  "canal_de_servidor", "bitacora_inmutable", "operacion_no_disponible", "modo_cobro_inmutable", "pago_ya_registrado",
  "evento_invalido", "error_interno", "firma_invalida", "modo_no_coincide",
] as const;

const GENERICO = mensajePagos("error_interno");
const PROHIBIDAS = ["garantia", "escrow", "deposito en garantia", "gratis", "comision 0", "pago protegido"];
const sinAcentos = (texto: string) => texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

test("errores: cada hint del contrato tiene mensaje y lo desconocido da el generico", () => {
  assert.deepEqual(Object.keys(MENSAJES_PAGOS).sort(), [...VISIBLES, ...INTERNOS].sort(), "hints de MENSAJES_PAGOS");
  assert.equal(GENERICO, "No se pudo completar. Intenta de nuevo.");
  for (const hint of VISIBLES) {
    assert.ok(mensajePagos(hint).length > 0, hint);
    assert.notEqual(mensajePagos(hint), GENERICO, `${hint} tiene su propio texto`);
  }
  for (const hint of INTERNOS) {
    assert.equal(mensajePagos(hint), GENERICO, `${hint} es interno`);
    assert.ok(HINTS_INTERNOS.has(hint), hint);
  }
  for (const desconocido of [undefined, "", "duplicate key value violates unique constraint", "constructor", "toString", "__proto__"]) {
    assert.equal(mensajePagos(desconocido), GENERICO, String(desconocido));
  }
  assert.equal(normalizarHint(42), "error_interno");
});

test("errores: textos con acentos y sin palabras prohibidas", () => {
  assert.equal(mensajePagos("codigo_invalido"), "El código tiene 6 dígitos.");
  assert.equal(mensajePagos("pagos_apagados"), "Pago al recibir no está disponible por ahora.");
  assert.equal(mensajePagos("tope_semanal_comprador"), "Llegaste a tu límite semanal con tarjeta ($3,000).");
  for (const texto of Object.values(MENSAJES_PAGOS)) {
    for (const palabra of PROHIBIDAS) assert.ok(!sinAcentos(texto).includes(palabra), `${texto} contiene ${palabra}`);
  }
});

test("errores: el hint de un PostgrestError se conserva solo si es del contrato", () => {
  assert.equal(hintDeErrorRpc({ code: "PT409", message: "x", details: null, hint: "tope_semanal_vendedor" }), "tope_semanal_vendedor");
  assert.equal(hintDeErrorRpc({ code: "42501", message: "permission denied for table ordenes_pago", hint: null }), "error_interno");
  assert.equal(hintDeErrorRpc({ code: "P0001", message: "x", hint: "texto de postgres" }), "error_interno");
  assert.equal(hintDeErrorRpc(null), "error_interno");
  assert.equal(hintDeErrorRpc("tope_semanal_vendedor"), "error_interno");
});

test("errores: si la respuesta no llego, el texto no dice que fallo", () => {
  const texto = mensajePagos("sin_respuesta");
  assert.equal(texto, "No sabemos si se completó. Si en un momento no ves el cambio, inténtalo de nuevo.");
  for (const palabra of PROHIBIDAS) assert.ok(!sinAcentos(texto).includes(palabra), palabra);
  // Lo decide la pantalla: no es del contrato, y si el servidor mandara esa palabra seria un error cualquiera.
  assert.equal(normalizarHint("sin_respuesta"), "error_interno");
});
