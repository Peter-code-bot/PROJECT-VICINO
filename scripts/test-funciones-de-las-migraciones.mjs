// Las funciones que lib/migraciones.mjs ve en cada migracion. De ahi sale si una prueba de base se quedo con la de antes: si deja
// de ver alguna, nadie la echa de menos.
//
// Correr: node --test scripts/test-funciones-de-las-migraciones.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { funcionesQueEscribe, sinCargar } from "./lib/migraciones.mjs";

const DESDE_LA_RESTAURACION = "20261229001100_ocultar_cuenta_desde_la_restauracion";
const HILO = "vicino_guard.hilo_pasa_sus_reportes";

test("ve las que una migracion escribe enteras", () => {
  assert.deepEqual(funcionesQueEscribe("20261223160000_bitacora_comunidades_y_whatsapp"), [
    "public.verificar_comunidad_organizador", "public.conectar_canal_whatsapp", "public.cambiar_estado_canal_whatsapp", "public.eliminar_canal_whatsapp",
  ]);
});

test("ve las que cambia a partir de la instalada, las nombre con su esquema o sin el", () => {
  assert.deepEqual(funcionesQueEscribe(DESDE_LA_RESTAURACION), [
    "vicino_guard.ultima_restauracion", "public.auto_hide_on_threshold", "vicino_guard.reporte_oculta_evento", HILO,
  ]);
  const deLaTienda = funcionesQueEscribe("20261003213000_identidad_publica_modo_tienda");
  assert.deepEqual([deLaTienda.length, deLaTienda.includes("public.iniciar_conversacion")], [17, true], "dos enteras y quince cambiadas");
});

test("pedir la instalada solo para comprobarla no es escribirla", () => {
  const escribe = funcionesQueEscribe("20260912230000_comunidades_visibilidad_solicitudes_moderadores_centro");
  assert.deepEqual([escribe.includes("public.feed_muro_comunidad"), escribe.includes("public.comunidad_traspasa_mando")], [true, false]);
});

test("la que falta por cargar sale aunque no la escriba entera", () => {
  const faltan = (...cargadas) => sinCargar(cargadas, (funcion) => funcion === HILO).includes(DESDE_LA_RESTAURACION);
  assert.deepEqual([faltan(), faltan(DESDE_LA_RESTAURACION)], [true, false]);
});
