/** Cada categoría de la lista compartida tiene su icono: el nombre que lleva existe en la tabla de iconos. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CATEGORIES } from "@vicino/shared";
import { ICONO_POR_DEFECTO, iconoDeCategoria } from "./icons";

test("ninguna categoría sale con el icono de reserva, salvo las que lo piden", () => {
  const conReserva = CATEGORIES.filter(({ slug }) => iconoDeCategoria(slug) === ICONO_POR_DEFECTO).map(({ slug }) => slug);
  assert.deepEqual(conReserva, CATEGORIES.filter(({ icon }) => icon === "MoreHorizontal").map(({ slug }) => slug));
});

test("lo que no es una categoría sale con el de reserva", () => {
  for (const slug of ["no-existe", "", null, undefined]) assert.equal(iconoDeCategoria(slug), ICONO_POR_DEFECTO);
});
