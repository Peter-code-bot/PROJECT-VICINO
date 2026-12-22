import assert from "node:assert/strict";
import test from "node:test";
import * as compartido from "@vicino/shared";
import { z } from "zod";

// Unas 60 acciones ensenan el primer aviso de zod tal cual llega. Lo que un
// esquema no redacta lo pone zod, y lo pone en ingles si nadie le dice otra
// cosa.

/** El primer aviso, que es el que se ensena. */
function aviso(esquema: z.ZodType, entrada: unknown): string {
  const resultado = esquema.safeParse(entrada);
  assert.ok(!resultado.success, "la entrada debia rechazarse");
  return resultado.error.issues[0]?.message ?? "";
}

const ID = "00000000-0000-4000-8000-000000000001";

test("lo que la persona escribio mal se explica con el nombre del campo", () => {
  const resena = { reviewedId: ID, rating: 5 };
  const venta = { product_id: ID, chat_id: ID, producto_revision: 0, clave_idempotencia: ID, precio_acordado: 10 };
  const oferta = { messageId: ID, action: "aceptar", price: 10, quantity: 1 };
  const cupon = { codigo: "PAN10", tipo_descuento: "porcentaje", valor: 10 };
  const casos: Array<[z.ZodType, unknown, string]> = [
    [compartido.createLocalReviewSchema, { ...resena, comentario: "x".repeat(1001) }, "Comentario: máximo 1,000 caracteres."],
    [compartido.createLocalReviewSchema, { ...resena, rating: 6 }, "Calificación: el máximo es 5."],
    [compartido.createLocalReviewSchema, { ...resena, rating: 0 }, "Calificación: el mínimo es 1."],
    [compartido.createLocalReviewSchema, { ...resena, rating: 4.5 }, "Calificación: debe ser un número entero."],
    [compartido.createLocalReviewSchema, { ...resena, rating: undefined }, "Calificación: falta este dato."],
    [compartido.respondReviewSchema, { review_id: ID, respuesta: "x".repeat(1001) }, "Respuesta: máximo 1,000 caracteres."],
    [compartido.createSaleConfirmationSchema, { ...venta, cantidad: 0 }, "Cantidad: debe ser mayor que 0."],
    [compartido.respondPurchaseIntentSchema, { ...oferta, price: 10.999 }, "Precio: usa máximo 2 decimales."],
    [compartido.createCouponSchema, { ...cupon, valor: Number("diez") }, "Valor: escribe un número."],
    [compartido.createCouponSchema, { ...cupon, tipo_descuento: "regalo" }, "Elige una opción de la lista."],
    [compartido.sendMessageSchema, { chat_id: ID, texto: "x".repeat(2001) }, "Mensaje: máximo 2,000 caracteres."],
  ];
  for (const [esquema, entrada, esperado] of casos) assert.equal(aviso(esquema, entrada), esperado);
});

test("un dato que la persona no escribio no se nombra: no sabria que corregir", () => {
  assert.equal(aviso(compartido.markNotificationReadSchema, { notification_id: "no-es-un-uuid" }), "Revisa los datos e inténtalo de nuevo.");
  assert.equal(aviso(compartido.markNotificationReadSchema, {}), "Revisa los datos e inténtalo de nuevo.");
});

test("el nombre del campo sale de la lista y nunca de lo que mando el cliente", () => {
  const esquema = z.record(z.string(), z.string().max(3));
  assert.equal(aviso(esquema, { constructor: "larguisimo" }), "Máximo 3 caracteres.");
  assert.equal(aviso(esquema, { "<b>hola</b>": "larguisimo" }), "Máximo 3 caracteres.");
});

test("el mensaje propio de un esquema manda sobre el general", () => {
  assert.equal(aviso(compartido.updateProfileSchema, { nombre: "" }), "El nombre es obligatorio");
  assert.equal(aviso(z.string().max(3, "Demasiado"), "larguisimo"), "Demasiado");
});

test("ningun esquema compartido contesta en ingles", () => {
  const INGLES = /\b(invalid|expected|received|too (big|small)|unrecognized|must|required|characters?|option|input)\b/i;
  const malas = [undefined, null, "", "x".repeat(10_001), -1e12, 1e12, 0.0005, NaN, true, [], Array(500).fill("x"), {}, { otra: 1 }];
  const esquemas = Object.entries<unknown>(compartido).filter((par): par is [string, z.ZodType] => par[1] instanceof z.ZodType);
  assert.ok(esquemas.length > 60, `solo se encontraron ${esquemas.length} esquemas`);
  const enIngles = new Set<string>();
  for (const [nombre, esquema] of esquemas) {
    const campos = esquema instanceof z.ZodObject ? Object.keys(esquema.shape) : [];
    const entradas = [...malas, ...campos.flatMap((campo) => malas.map((mala) => ({ [campo]: mala })))];
    for (const entrada of entradas) {
      for (const { path, message } of esquema.safeParse(entrada).error?.issues ?? []) {
        if (INGLES.test(message)) enIngles.add(`${nombre}.${path.join(".")}: ${message}`);
      }
    }
  }
  assert.deepEqual([...enIngles], []);
});
