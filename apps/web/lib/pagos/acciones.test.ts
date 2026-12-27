import assert from "node:assert/strict";
import test from "node:test";
import { accionesDeOrden, etiquetaDeEstado, reclamoEnPausa, rutaDePago } from "./acciones";
import { ESTADOS_ORDEN, type EstadoOrden, type OrdenPagoVista, type ReclamoVista } from "./tipos";

const AHORA = new Date("2026-12-10T12:00:00.000Z");
const ANTES = "2026-12-10T11:00:00.000Z";
const DESPUES = "2026-12-10T13:00:00.000Z";

function orden(estado: EstadoOrden, extra: Partial<OrdenPagoVista> = {}): OrdenPagoVista {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    sale_confirmation_id: "00000000-0000-4000-8000-000000000002",
    buyer_id: "00000000-0000-4000-8000-00000000000b",
    seller_id: "00000000-0000-4000-8000-00000000000c",
    estado,
    clase_plazo: "general",
    monto_autorizado: 15000,
    monto_capturado: 0,
    monto_reembolsado: 0,
    pagar_antes_de: DESPUES,
    autorizada_at: null,
    entregar_antes_de: null,
    cobrada_at: null,
    reclamo_hasta: null,
    creada_at: ANTES,
    actualizada_at: ANTES,
    ...extra,
  };
}

function reclamo(extra: Partial<ReclamoVista> = {}): ReclamoVista {
  return {
    id: "00000000-0000-4000-8000-0000000000aa",
    orden_id: "00000000-0000-4000-8000-000000000001",
    motivo: "no_recibido",
    descripcion: "Descripcion sintetica del reclamo",
    evidencia: [],
    respuesta: null,
    respondido_at: null,
    responder_hasta: DESPUES,
    estado: "abierto",
    resultado: null,
    monto_reembolso: null,
    abierto_at: ANTES,
    resuelto_at: null,
    ...extra,
  };
}

const comprador = (o: OrdenPagoVista, r: ReclamoVista | null = null) => accionesDeOrden({ orden: o, rol: "comprador", reclamo: r, ahora: AHORA });
const vendedor = (o: OrdenPagoVista, r: ReclamoVista | null = null) => accionesDeOrden({ orden: o, rol: "vendedor", reclamo: r, ahora: AHORA });

test("acciones: tabla de comprador y vendedor", () => {
  // Comprador
  assert.deepEqual(comprador(orden("pendiente_pago")), ["pagar", "cancelar"]);
  assert.deepEqual(comprador(orden("autorizada")), ["revelar_codigo", "cancelar", "abrir_reclamo"]);
  assert.deepEqual(comprador(orden("captura_fallida")), ["abrir_reclamo"]);
  assert.deepEqual(comprador(orden("cobrada", { reclamo_hasta: DESPUES })), ["abrir_reclamo"]);
  assert.deepEqual(comprador(orden("cobrada", { reclamo_hasta: ANTES })), [], "cobrada con el plazo vencido");
  assert.deepEqual(comprador(orden("cobrada", { reclamo_hasta: null })), [], "cobrada sin plazo");
  // Con reclamo abierto, nunca abrir_reclamo.
  assert.deepEqual(comprador(orden("autorizada"), reclamo()), ["revelar_codigo", "cancelar"]);
  assert.deepEqual(comprador(orden("cobrada", { reclamo_hasta: DESPUES }), reclamo()), []);
  // Un reclamo ya resuelto no impide abrir otro.
  assert.deepEqual(comprador(orden("captura_fallida"), reclamo({ estado: "resuelto" })), ["abrir_reclamo"]);

  // Vendedor
  assert.deepEqual(vendedor(orden("pendiente_pago")), ["cancelar"]);
  assert.deepEqual(vendedor(orden("autorizada")), ["teclear_codigo", "cancelar"]);
  assert.deepEqual(vendedor(orden("en_disputa"), reclamo()), ["responder_reclamo"]);
  assert.deepEqual(vendedor(orden("en_disputa"), reclamo({ respuesta: "Respuesta sintetica", respondido_at: ANTES })), [], "ya respondido");
  assert.deepEqual(vendedor(orden("en_disputa"), reclamo({ responder_hasta: ANTES })), [], "plazo vencido");
  assert.deepEqual(vendedor(orden("en_disputa"), reclamo({ estado: "resuelto" })), [], "reclamo resuelto");
  assert.deepEqual(vendedor(orden("en_disputa"), null), [], "disputa sin reclamo (contracargo)");
  assert.deepEqual(vendedor(orden("cobrada", { reclamo_hasta: DESPUES })), []);

  // Lo demas, nada.
  for (const estado of ["captura_pendiente", "cancelada", "expirada", "reembolsada"] as const) {
    assert.deepEqual(comprador(orden(estado)), [], `comprador ${estado}`);
    assert.deepEqual(vendedor(orden(estado)), [], `vendedor ${estado}`);
  }
  assert.deepEqual(comprador(orden("en_disputa"), reclamo()), [], "comprador en_disputa");
  assert.deepEqual(vendedor(orden("captura_fallida")), [], "vendedor captura_fallida");
});

test("acciones: un reclamo espera solo mientras se cobra, y solo el de quien compra si no tiene otro abierto", () => {
  const espera = (rol: "comprador" | "vendedor", r: ReclamoVista | null) => ESTADOS_ORDEN.filter((estado) => reclamoEnPausa({ orden: orden(estado), rol, reclamo: r }));
  assert.deepEqual(espera("comprador", null), ["captura_pendiente"]);
  assert.deepEqual(espera("comprador", reclamo({ estado: "resuelto" })), ["captura_pendiente"], "el de antes ya se cerró");
  assert.deepEqual(espera("comprador", reclamo()), []);
  assert.deepEqual(espera("vendedor", null), []);
  assert.deepEqual(comprador(orden("captura_pendiente")), [], "la base no recibe reclamos en ese estado");
});

test("acciones: etiquetas de cada estado", () => {
  const esperadas: Record<EstadoOrden, string> = {
    pendiente_pago: "Falta pagar",
    autorizada: "Monto apartado",
    captura_pendiente: "Cobrando…",
    captura_fallida: "No se pudo cobrar",
    cobrada: "Cobrado",
    en_disputa: "En revisión",
    cancelada: "Cancelado",
    expirada: "Vencido",
    reembolsada: "Reembolsado",
  };
  for (const estado of ESTADOS_ORDEN) assert.equal(etiquetaDeEstado(estado), esperadas[estado], estado);
});

test("acciones: la ruta de pago codifica el id", () => {
  assert.equal(rutaDePago("00000000-0000-4000-8000-000000000001"), "/pagar/00000000-0000-4000-8000-000000000001");
  assert.equal(rutaDePago("a/b?c"), "/pagar/a%2Fb%3Fc");
});
