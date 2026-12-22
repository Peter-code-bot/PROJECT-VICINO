import { test } from "node:test";
import assert from "node:assert/strict";
import { getNotificationHref } from "./destino";

const C = "11111111-1111-4111-8111-111111111111";
const E = "22222222-2222-4222-8222-222222222222";
const P = "33333333-3333-4333-8333-333333333333";

test("comunidad_evento lleva a la pagina del evento", () => {
  assert.equal(
    getNotificationHref("comunidad_evento", { community_id: C, event_id: E, accion: "nuevo" }),
    `/comunidades/${C}/eventos/${E}`,
  );
  assert.equal(
    getNotificationHref("comunidad_evento", { community_id: C, accion: "cambio" }),
    `/comunidades/${C}`,
  );
  assert.equal(
    getNotificationHref("comunidad_evento", { community_id: C, event_id: "no-es-uuid" }),
    `/comunidades/${C}`,
  );
  assert.equal(getNotificationHref("comunidad_evento", {}), "/?feed=comunidades");
  assert.equal(
    getNotificationHref("comunidad_evento", { event_id: E }),
    "/?feed=comunidades",
  );
});

test("los otros avisos de comunidades no cambian", () => {
  assert.equal(
    getNotificationHref("comunidad_comentario", { community_id: C, post_id: P }),
    `/comunidades/${C}/publicacion/${P}`,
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
