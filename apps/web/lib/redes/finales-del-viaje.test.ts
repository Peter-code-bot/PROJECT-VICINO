/**
 * Lo que lee quien dio el permiso cuando el viaje a Meta termina sin conectar nada.
 * Todos los motivos se explican y todos dicen qué hacer después.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { REDES_CONECTABLES } from "./estados-de-conexion";
import { MOTIVOS_DEL_VIAJE, finalSinConectar } from "./finales-del-viaje";

test("cada motivo tiene su título y dice qué hacer, en las tres redes", () => {
  assert.equal(new Set(MOTIVOS_DEL_VIAJE).size, 7);
  for (const motivo of MOTIVOS_DEL_VIAJE) {
    // La base solo guarda motivos con esta forma.
    assert.match(motivo, /^[a-z_]{3,40}$/);
    for (const red of REDES_CONECTABLES) {
      const { titulo, texto } = finalSinConectar(motivo, red);
      assert.ok(titulo.length > 0 && titulo.length <= 45, `${motivo}, ${red}: ${titulo}`);
      assert.match(texto, /Puedes intentarlo|Empieza de nuevo|Inténtalo|Vuelve a conectar|vuelve a intentarlo|Pídele/, `${motivo}, ${red}: ${texto}`);
      assert.ok(texto.length <= 140, `${motivo}, ${red}: ${texto.length} letras`);
    }
  }
});

test("con un Instagram personal, quien ya no puede conectar lee que nos escriba, y no que vuelva a intentarlo", () => {
  const cambiarlo = "Cámbialo a cuenta profesional en la app de Instagram y";
  assert.equal(finalSinConectar("cuenta_personal", "instagram").texto, `${cambiarlo} vuelve a intentarlo.`);
  assert.equal(finalSinConectar("cuenta_personal", "instagram", false).texto, `${cambiarlo} escríbenos.`);
});

test("donde no quedó nada conectado y puede dudarse, se dice", () => {
  for (const motivo of ["cancelada", "vencida", "codigo_vencido", "meta_no_responde"] as const) {
    const { titulo, texto } = finalSinConectar(motivo, "instagram");
    assert.match(`${titulo}. ${texto}`, /No se conectó nada/, motivo);
  }
});

test("quien cancela un WhatsApp ya terminó en Meta: se le dice cómo desconectarlo en su teléfono; en las otras dos no hay nada que quitar ahí", () => {
  assert.equal(finalSinConectar("cancelada", "whatsapp").texto,
    "Puedes intentarlo cuando quieras. Para desconectar el número en WhatsApp Business: Ajustes > Cuenta > Plataforma de negocio > Desconectar.");
  for (const red of ["instagram", "messenger"] as const) assert.equal(finalSinConectar("cancelada", red).texto, "Puedes intentarlo cuando quieras.");
});

test("si no aparece ninguna cuenta, habla de lo que esa red comparte", () => {
  assert.match(finalSinConectar("sin_cuentas", "instagram").titulo, /ninguna cuenta/);
  assert.match(finalSinConectar("sin_cuentas", "messenger").titulo, /ninguna página/);
  assert.match(finalSinConectar("sin_cuentas", "whatsapp").titulo, /ningún número/);
});

test("en WhatsApp, llegar con un número que no está en la app también termina ahí: se dice cuál tiene que ser", () => {
  const { titulo, texto } = finalSinConectar("sin_cuentas", "whatsapp");
  assert.match(titulo, /para conectar/);
  assert.match(texto, /el que ya usas en la app WhatsApp Business/);
  assert.match(texto, /pídele a quien lo administra/);
});

test("en Instagram, no ver ninguna puede ser que la cuenta sea personal: se dice qué hacer en los dos casos", () => {
  const { titulo, texto } = finalSinConectar("sin_cuentas", "instagram");
  assert.match(titulo, /profesional/);
  assert.match(texto, /es personal, cámbialo a profesional/);
  assert.match(texto, /Si lo administra otra persona, pídele/);
});
