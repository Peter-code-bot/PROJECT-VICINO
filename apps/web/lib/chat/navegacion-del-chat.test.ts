/**
 * atributosDeNavegacion: las marcas con que NavigationMetrics mide la llegada
 * al chat. El chat de otra cuenta no mide (D15 de
 * openspec/changes/chat-multicuentas/design.md).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { atributosDeNavegacion } from "./navegacion-del-chat";

test("medir false no pone data-navigation-*; medir true pone chat_detail y el token", () => {
  const apagado = atributosDeNavegacion(false, "listo-1");
  assert.deepEqual(apagado, {});
  assert.equal(Object.keys(apagado).some((nombre) => nombre.startsWith("data-navigation")), false);

  assert.deepEqual(atributosDeNavegacion(true, "listo-1"), {
    "data-navigation-kind": "chat_detail",
    "data-navigation-ready": "listo-1",
  });
});

test("medir true sin token marca el tipo pero no lo da por listo, como hoy", () => {
  assert.deepEqual(atributosDeNavegacion(true, undefined), {
    "data-navigation-kind": "chat_detail",
    "data-navigation-ready": undefined,
  });
});
