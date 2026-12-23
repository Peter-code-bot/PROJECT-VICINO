/**
 * Junto al precio se elige por qué se cobra: por hora, por día, por noche, por mes, por pieza o por kilo. Es
 * opcional, y sin elegir la publicación sale como siempre.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { UNIDADES_PRECIO } from "@vicino/shared";
import { buscarElementos } from "../../../lib/pruebas/cargar-real";
import { abrirFormulario } from "../../../lib/pruebas/formulario-de-publicar";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";

const GUARDADA = {
  id: "p1", titulo: "Cuarto amueblado", descripcion: "Con baño propio", precio: 3500, modo_precio: "precio", tipo: "servicio",
  tipo_entrega: "acordar_chat", galeria_imagenes: [], categories: [{ slug: "inmuebles", is_primary: true }],
};

test("se ofrecen las seis y ninguna viene elegida, tampoco en una renta", async () => {
  const pantalla = await abrirFormulario();
  const ofrecidas = buscarElementos(pantalla.lista("unidad_precio"), "option").map((opcion) => [opcion.props?.value, textoDe(opcion)]);
  assert.deepEqual(ofrecidas, [
    ["", "Sin especificar"], ["hora", "Por hora"], ["dia", "Por día"], ["noche", "Por noche"], ["mes", "Por mes"], ["pieza", "Por pieza"], ["kilo", "Por kilo"],
  ]);
  assert.deepEqual(ofrecidas.slice(1).map(([valor]) => valor), [...UNIDADES_PRECIO]);
  assert.match(pantalla.texto(), /Precio \(MXN\)[\s\S]*Se cobra \(opcional\)[\s\S]*Precio negociable/);
  for (const opcion of ["Servicio local", "Renta o inmueble"]) {
    assert.equal(pantalla.campo("unidad_precio")?.value, "");
    pantalla.elegir(opcion);
  }
  assert.equal(pantalla.campo("unidad_precio")?.value, "");
});

test("se manda la elegida; sin precio a la vista ni se pregunta ni se manda, y al volver al precio ahí sigue", async () => {
  const pantalla = await abrirFormulario();
  pantalla.cambiar("unidad_precio", "mes");
  assert.deepEqual([pantalla.lista("unidad_precio")?.props?.value, pantalla.campo("unidad_precio")?.value], ["mes", "mes"]);
  pantalla.cambiar("modo_precio", "cotizacion");
  // Vacía, y no ausente: al editar, así se quita la que tenía.
  assert.deepEqual([pantalla.lista("unidad_precio"), pantalla.campo("unidad_precio")?.value], [undefined, ""]);
  assert.doesNotMatch(pantalla.texto(), /Se cobra/);
  pantalla.cambiar("modo_precio", "precio");
  assert.equal(pantalla.campo("unidad_precio")?.value, "mes");
  pantalla.cambiar("unidad_precio", "");
  assert.equal(pantalla.campo("unidad_precio")?.value, "");
});

test("al editar sale la guardada", async () => {
  for (const [guardada, sale] of [["noche", "noche"], [null, ""]] as const) {
    const pantalla = await abrirFormulario({ ...GUARDADA, unidad_precio: guardada }, "edit");
    assert.deepEqual([pantalla.lista("unidad_precio")?.props?.value, pantalla.campo("unidad_precio")?.value], [sale, sale]);
  }
});

test("al editar sin saber cuál tiene, ni se pregunta ni se manda: así no se le quita", async () => {
  const pantalla = await abrirFormulario(GUARDADA, "edit");
  for (const modo of ["precio", "cotizacion"]) {
    pantalla.cambiar("modo_precio", modo);
    assert.deepEqual([pantalla.lista("unidad_precio"), pantalla.campo("unidad_precio")], [undefined, undefined]);
  }
  assert.doesNotMatch(pantalla.texto(), /Se cobra/);
});
