import { test } from "node:test";
import assert from "node:assert/strict";
import { getNotificationHref, rutaDeAvisoDePago } from "./destino";

const C = "11111111-1111-4111-8111-111111111111";
const E = "22222222-2222-4222-8222-222222222222";
const P = "33333333-3333-4333-8333-333333333333";

for (const tipo of ["comunidad_evento", "comunidad_evento_recordatorio"]) {
  test(`${tipo} lleva a la pagina del evento`, () => {
    assert.equal(
      getNotificationHref(tipo, { community_id: C, event_id: E, accion: "nuevo" }),
      `/comunidades/${C}/eventos/${E}`,
    );
    assert.equal(
      getNotificationHref(tipo, { community_id: C, accion: "cambio" }),
      `/comunidades/${C}`,
    );
    assert.equal(
      getNotificationHref(tipo, { community_id: C, event_id: "no-es-uuid" }),
      `/comunidades/${C}`,
    );
    assert.equal(getNotificationHref(tipo, {}), "/?feed=comunidades");
    assert.equal(
      getNotificationHref(tipo, { event_id: E }),
      "/?feed=comunidades",
    );
  });
}

test("«¡Venta completada!» abre la reseña de esa venta; uno viejo sin la venta, el historial", () => {
  assert.equal(getNotificationHref("sale_completed", { sale_id: P, product_id: C }), `/historial/review?sale=${P}`);
  assert.equal(getNotificationHref("sale_completed", {}), "/historial");
  assert.equal(getNotificationHref("sale_completed", { sale_id: "x&type=otro" }), "/historial");
});

test("los otros avisos de comunidades no cambian", () => {
  assert.equal(
    getNotificationHref("comunidad_comentario", { community_id: C, post_id: P }),
    `/comunidades/${C}/publicacion/${P}`,
  );
  assert.equal(
    getNotificationHref("comunidad_comentario", { community_id: C, post_id: P, comentario_id: E }),
    `/comunidades/${C}/publicacion/${P}#comentario-${E}`,
    "abre el hilo en ese comentario",
  );
  assert.equal(getNotificationHref("comunidad_comentario", { community_id: C }), `/comunidades/${C}`);
  assert.equal(getNotificationHref("comunidad_comentario", {}), "/?feed=comunidades");
  assert.equal(getNotificationHref("comunidad_solicitud", { community_id: C }), `/comunidades/${C}/administrar`);
  assert.equal(getNotificationHref("comunidad_solicitud", {}), "/?feed=comunidades");
  assert.equal(getNotificationHref("comunidad_solicitud_resuelta", { community_id: C }), `/comunidades/${C}`);
  assert.equal(getNotificationHref("comunidad_solicitud_resuelta", {}), "/?feed=comunidades");
  assert.equal(getNotificationHref("comunidad_moderador", { community_id: C }), `/comunidades/${C}`);
  assert.equal(getNotificationHref("comunidad_moderador", {}), "/?feed=comunidades");
  assert.equal(getNotificationHref("tipo_desconocido", {}), null);
});

test("solicitud_oferta lleva a la solicitud que recibio la oferta", () => {
  assert.equal(getNotificationHref("solicitud_oferta", { request_id: P }), `/solicitudes/${P}`);
  assert.equal(getNotificationHref("solicitud_oferta", { request_id: "no-es-uuid" }), "/?feed=solicitudes");
  assert.equal(getNotificationHref("solicitud_oferta", {}), "/?feed=solicitudes");
});

test("un pago que cambió abre el chat de esa venta; una alerta de pagos, donde se atiende", () => {
  assert.equal(getNotificationHref("aviso_de_pago", { chat_id: C, orden_id: P, aviso: "pago_vencido" }), `/chat/${C}`);
  assert.equal(getNotificationHref("aviso_de_pago", { chat_id: "../admin" }), "/chat");
  assert.equal(getNotificationHref("aviso_de_pago", {}), "/chat");
  assert.equal(getNotificationHref("alerta_de_pago", { alerta_id: P, tipo: "contracargo" }), "/admin/pagos");
  assert.equal(getNotificationHref("alerta_de_pago", {}), "/admin/pagos");
});

test("el aviso de que se revisó un reporte no lleva a ningún lado, diga lo que diga", () => {
  assert.equal(getNotificationHref("reporte_revisado", {}), null);
  assert.equal(getNotificationHref("reporte_revisado", { report_id: P, target_id: C, chat_id: C }), null);
});

test("lo urgente de moderación abre la cola crítica", () => {
  assert.equal(getNotificationHref("moderacion_urgente", {}), "/admin/moderation/critical");
});

test("en el teléfono, lo que abre un aviso de pagos viaja en su id; los demás avisos siguen con su enlace", () => {
  assert.equal(rutaDeAvisoDePago(`pago-chat:${C}:0a1b2c3d4e5f`), `/chat/${C}`);
  for (const roto of ["pago-chat::0a1b2c3d4e5f", "pago-chat:../../admin:0a1b2c3d4e5f", "pago-chat"]) {
    assert.equal(rutaDeAvisoDePago(roto), "/chat", roto);
  }
  assert.equal(rutaDeAvisoDePago("pago-alerta:0a1b2c3d4e5f"), "/admin/pagos");
  for (const otro of [C, "", "pago", `chat:${C}`, null, undefined, 7, {}]) {
    assert.equal(rutaDeAvisoDePago(otro), null, String(otro));
  }
});
