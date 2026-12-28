/** El renglon del ultimo mensaje en la lista de chats: que dice de cada tipo y que no ensena. */
import assert from "node:assert/strict";
import test from "node:test";
import { vistaDelUltimoMensaje, type UltimoMensaje } from "./ultimo-mensaje";

const YO = "00000000-0000-4000-8000-00000000000a";
const OTRA = "00000000-0000-4000-8000-00000000000b";
const FOTO = { path: "chat/autor/foto.webp", tipo: "image" };

const mensaje = (cambios: Partial<UltimoMensaje> = {}): UltimoMensaje => ({
  autor_id: OTRA,
  texto: "¿Sigue disponible?",
  attachments: [],
  message_type: "user_text",
  created_at: "2026-12-01T10:00:00.123456+00:00",
  ...cambios,
});
const vista = (cambios: Partial<UltimoMensaje> = {}, borradoEn: string | null = null) =>
  vistaDelUltimoMensaje(mensaje(cambios), YO, borradoEn);

test("el de la otra persona va tal cual y el propio dice «Tú: »", () => {
  assert.equal(vista(), "¿Sigue disponible?");
  assert.equal(vista({ autor_id: YO }), "Tú: ¿Sigue disponible?");
});

test("cabe en un renglon: sin saltos de linea y recortado", () => {
  assert.equal(vista({ texto: "  Hola\n\n¿a qué hora\tpaso?  " }), "Hola ¿a qué hora paso?");
  assert.ok(vista({ texto: "a".repeat(4000) })!.length <= 120);
});

test("una foto sin texto dice «Foto»; con texto, el texto", () => {
  assert.equal(vista({ texto: "", attachments: [FOTO] }), "Foto");
  assert.equal(vista({ texto: "  ", attachments: [FOTO, FOTO], autor_id: YO }), "Tú: Foto");
  assert.equal(vista({ texto: "Mira", attachments: [FOTO] }), "Mira");
});

test("sin mensaje, o sin nada que ensenar, no hay renglon", () => {
  assert.equal(vistaDelUltimoMensaje(undefined, YO, null), null);
  assert.equal(vista({ texto: "", attachments: null }), null);
});

test("los automaticos llevan un texto corto en vez del que escribe la base", () => {
  const base = "🛒 Juan quiere comprar: Bicicleta por $1,500 MXN";
  assert.equal(vista({ message_type: "purchase_intent", texto: base }), "Solicitud de compra");
  assert.equal(vista({ message_type: "purchase_intent", texto: base, autor_id: YO }), "Tú: Solicitud de compra");
  assert.equal(vista({ message_type: "sale_proposed", texto: base }), "Propuesta de venta");
  // La venta cerrada y los pagos son de los dos: la base pone un autor, pero nadie los escribio.
  assert.equal(vista({ message_type: "sale_confirmed", texto: base, autor_id: YO }), "Venta confirmada");
  const pagos = {
    pago_apartado: "Pago apartado",
    pago_cobrado: "Pago cobrado",
    pago_cancelado_comprador: "Pago cancelado",
    pago_cancelado_vendedor: "Pago cancelado",
    pago_cancelado: "Pago cancelado",
    pago_vencido: "Se acabó el plazo de entrega",
    pago_reclamo: "Problema reportado con el pago",
    pago_reclamo_respondido: "El vendedor respondió al reclamo",
    pago_contracargo_abierto: "Pago en revisión",
    pago_en_revision: "Pago en revisión",
    pago_resuelto: "Terminó la revisión del pago",
    pago_contracargo: "Terminó la revisión del pago",
  };
  for (const [message_type, esperado] of Object.entries(pagos)) {
    assert.equal(vista({ message_type, texto: "Pago al recibir: algo largo.", autor_id: YO }), esperado, message_type);
  }
});

test("los avisos de una venta por confirmar van en corto y sin «Tú: »: los escribe la base", () => {
  for (const autor_id of [YO, OTRA]) {
    assert.equal(vista({ message_type: "venta_por_vencer", texto: 'Falta confirmar la venta de "Taza". Vence el 24/12 a las 4:00 PM.', autor_id }), "Falta confirmar la venta");
    assert.equal(vista({ message_type: "venta_vencida", texto: 'La venta de "Taza" venció sin confirmarse.', autor_id }), "Venta vencida");
  }
});

test("un aviso de pago nuevo ensena su propio texto, sin «Tú: »", () => {
  assert.equal(vista({ message_type: "pago_nuevo", texto: "Pago al recibir: algo.", autor_id: YO }), "Pago al recibir: algo.");
});

test("lo que esta persona borro no vuelve a salir; lo que llego despues, si", () => {
  assert.equal(vista({}, "2026-12-01T10:00:00.124+00:00"), null);
  // El mismo instante cuenta como borrado, igual que dentro del chat (created_at > borrado).
  assert.equal(vista({}, "2026-12-01T10:00:00.123456+00:00"), null);
  // La base guarda microsegundos: un mensaje del mismo milisegundo, pero posterior, si sale.
  assert.equal(vista({}, "2026-12-01T10:00:00.123+00:00"), "¿Sigue disponible?");
  assert.equal(vista({ created_at: null }, "2026-12-01T10:00:00+00:00"), null);
});
