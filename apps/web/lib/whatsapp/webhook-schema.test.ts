import assert from "node:assert/strict";
import test from "node:test";

import { cuerpoWebhookWhatsAppSchema, resumenIngestaSchema } from "./webhook-schema";

const aviso = (entry: unknown) => ({ object: "whatsapp_business_account", entry });
const cambio = (field: unknown, value: unknown = {}) => ({ id: "1", changes: [{ field, value }] });

test("un campo que no conocemos, venga como venga, no detiene lo que llega con él", () => {
  const mensaje = cambio("messages", { messages: [{ id: "wamid.x", type: "text" }] });
  for (const raro of [cambio("un_campo_de_mañana", { lista: [1] }), cambio(7, null), { id: "1", changes: "nada" }, { otra: "forma" }, null, "texto", 3, []]) {
    const { success, data } = cuerpoWebhookWhatsAppSchema.safeParse({ ...aviso([raro, mensaje]), clave_nueva: true });
    assert.equal(success, true, JSON.stringify(raro));
    assert.deepEqual(data, { ...aviso([raro, mensaje]), clave_nueva: true }, "y no se le quita nada");
  }
  assert.equal(cuerpoWebhookWhatsAppSchema.safeParse({ object: "whatsapp_business_account" }).success, true);
});

test("lo que no es un aviso de Meta no pasa", () => {
  for (const malo of [null, [], "x", {}, { entry: [] }, { object: "" }, { object: 5, entry: [] }, aviso("x"), aviso({}), aviso(Array.from({ length: 1001 }, () => ({})))]) {
    assert.equal(cuerpoWebhookWhatsAppSchema.safeParse(malo).success, false, JSON.stringify(malo)?.slice(0, 60));
  }
});

test("el resumen se entiende con la base de antes y con la que separa lo del teléfono, lo editado y lo eliminado", () => {
  const deAntes = { duplicado: false, nuevos: 1, estados: 0, estados_sin_mensaje: 0, sin_canal: 0, ignorados: 0 };
  const deAhora = { ...deAntes, ecos: 1, editados: 1, eliminados: 0, fallidos: 1, codigo: "23514" };
  const conLosDeUnaCuenta = { ...deAhora, desconectados: 1 };
  for (const resumen of [deAntes, deAhora, conLosDeUnaCuenta]) assert.deepEqual(resumenIngestaSchema.parse(resumen), resumen);
  for (const malo of [{ fallidos: -1 }, { fallidos: "1" }, { ecos: 1.5 }, { codigo: 23514 }, { desconectados: "1" }]) {
    assert.equal(resumenIngestaSchema.safeParse({ ...deAhora, ...malo }).success, false, JSON.stringify(malo));
  }
});
