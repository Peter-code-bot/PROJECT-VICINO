import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { REDACTADO } from "./saneo-coordenadas";
import { sanearEvento } from "./saneo-ubicacion";

// Datos sinteticos: ni el correo, ni los numeros, ni las llaves son de nadie.
const CORREO = "persona.sintetica@ejemplo.invalid";
const TELEFONOS = ["2225550100", "222 555 0100", "222 5550100", "(222)5550100", "(55)55550100", "55 5555 0100", "222-555-01-00", "+52 222 555 0100", "5212225550100", "+1 202 555 0100"];
// Se arma al correr: escrito entero, el escaneo de secretos lo toma por una llave.
const JWT = [{ alg: "HS256" }, { sub: "sintetico" }, "sintetico"].map((parte) => Buffer.from(JSON.stringify(parte)).toString("base64url")).join(".");
const UUID = "00000000-0000-4000-8000-00000000000a";

const extraDe = (extra: Record<string, unknown>) => sanearEvento({ extra }).extra;

test("un correo o un telefono escritos en medio de un texto no salen en extra", () => {
  for (const dato of [CORREO, CORREO.replace("@", "%40"), ...TELEFONOS]) {
    assert.deepEqual(extraDe({ detalle: `Escribe a ${dato}, por favor` }), { detalle: `Escribe a ${REDACTADO}, por favor` }, dato);
    assert.deepEqual(extraDe({ detalle: dato }), { detalle: REDACTADO }, dato);
  }
  assert.deepEqual(extraDe({ fallos: [{ aviso: `tel:${TELEFONOS[0]}` }] }), { fallos: [{ aviso: `tel:${REDACTADO}` }] }, "a cualquier profundidad");
  assert.deepEqual(extraDe({ __serialized__: { message: `no llego a ${CORREO}`, code: "23514" } }), { __serialized__: { message: `no llego a ${REDACTADO}`, code: "23514" } });
});

test("una llave escrita en medio de un texto no sale en extra", () => {
  const llaves = [JWT, `Bearer ${"x".repeat(12)}`, `EAA${"B".repeat(40)}`, `sk_test_${"0".repeat(24)}`, `whsec_${"0".repeat(24)}`, "0123456789abcdef".repeat(4)];
  for (const llave of llaves) {
    const texto = String(extraDe({ detalle: `rechazo ${llave} al entrar` })?.detalle);
    assert.match(texto, /^rechazo \[(?:redactado|token)\] al entrar$/, llave.slice(0, 8));
  }
});

test("una direccion en extra pasa por la misma regla que las demas", () => {
  assert.deepEqual(
    extraDe({ ruta: "/buscar?q=pan&lat=19.0414", detalle: "fallo https://vicinomarket.com/login?code=abc&next=%2F al entrar" }),
    { ruta: "/buscar?q=pan", detalle: "fallo https://vicinomarket.com/login?next=%2F al entrar" },
  );
});

test("lo que la persona escribe o la identifica sale por el nombre de su clave", () => {
  assert.deepEqual(
    extraDe({ fila: { nombre: "Persona Sintetica", texto: "nos vemos en la esquina", descripcion: "", telefono: null }, access_token: "x", cookies: { a: "b" }, tokens: 120, conToken: true }),
    { fila: { nombre: REDACTADO, texto: REDACTADO, descripcion: "", telefono: null }, access_token: REDACTADO, cookies: REDACTADO, tokens: 120, conToken: true },
  );
});

test("lo que sirve para diagnosticar se queda, y si no hay nada que quitar es el mismo evento", () => {
  const extra = {
    code: "PT409", status: 400, hint: "intent_already_accepted", details: "The result contains 0 rows",
    productId: UUID, paginaId: "123456789012345", ultimo: "2026-12-28T10:30:19.045Z", detalle: "131026: Message undeliverable",
    membership: "vicino-12345678-1234-4123-8123-123456789012", version: "10.75.2", tamanoBytes: 2225550100, mensajeId: UUID,
  };
  const evento = { extra };
  assert.equal(sanearEvento(evento), evento);
});

test("un texto enorme no frena a quien reporta", () => {
  const inicio = performance.now();
  for (const pieza of ["a", "1", "1 ", "a.", "eyJ", "+1", "@", "%40"]) extraDe({ detalle: pieza.repeat(60_000) });
  assert.ok(performance.now() - inicio < 1_500, "tardo demasiado");
});

test("con la bandeja unificada encendida, ningun id sale en extra ni en el details; apagada se quedan", async () => {
  const { sanearEvento: sanear } = await cargarReal<typeof import("./saneo-ubicacion")>("lib/observability/saneo-ubicacion.ts", {
    globales: { process: { env: { NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA: "1" } } },
  });
  const evento = { extra: { chatId: UUID, lista: [`chat ${UUID}`] }, contexts: { supabase: { code: "PT404", details: `chat ${UUID}`, hint: null } } };
  assert.deepEqual(sanear(evento), {
    extra: { chatId: REDACTADO, lista: [`chat ${REDACTADO}`] },
    contexts: { supabase: { code: "PT404", details: `chat ${REDACTADO}`, hint: null } },
  });
  assert.equal(sanearEvento(evento), evento);
});
