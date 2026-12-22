import assert from "node:assert/strict";
import test from "node:test";
import { argumentosDeCursor, siguienteCursorPersona, unirPorPersona } from "./cursor-persona";

const PAGINA = 50;

/** Una fila de asistentes_de_evento con su created_at como lo da la base (microsegundos). */
const asistente = (n: number) => ({
  user_id: `u-${n}`,
  nombre: `Vecino ${n}`,
  foto: null,
  created_at: `2026-12-14T10:00:00.${String(n).padStart(6, "0")}+00:00`,
});

/** Una fila de vetados_de_comunidad. */
const vetado = (n: number) => ({
  user_id: `v-${n}`,
  nombre: `Vecina ${n}`,
  foto: "",
  vetado_at: `2026-12-14T09:00:00.${String(n).padStart(6, "0")}+00:00`,
});

test("cursor de las listas del mando: el par (fecha, user_id) de la ultima fila, solo si la pagina vino llena", () => {
  const llena = Array.from({ length: PAGINA }, (_, i) => asistente(i));
  // Pagina llena -> la fecha tal cual (microsegundos incluidos, sin pasar por Date) y el user_id de la ultima.
  assert.deepEqual(siguienteCursorPersona(llena, PAGINA, (f) => f.created_at), {
    desde: "2026-12-14T10:00:00.000049+00:00",
    user_id: "u-49",
  });
  // Pagina corta o vacia -> no hay mas.
  assert.equal(siguienteCursorPersona(llena.slice(0, PAGINA - 1), PAGINA, (f) => f.created_at), null);
  assert.equal(siguienteCursorPersona([], PAGINA, (f: { user_id: string; created_at: string }) => f.created_at), null);
  // Una pagina de tamano distinto se mide contra su propio tamano.
  assert.deepEqual(siguienteCursorPersona([asistente(1), asistente(2)], 2, (f) => f.created_at), {
    desde: asistente(2).created_at,
    user_id: "u-2",
  });
});

test("cursor de vetados: la fecha es vetado_at", () => {
  const llena = Array.from({ length: PAGINA }, (_, i) => vetado(i));
  assert.deepEqual(siguienteCursorPersona(llena, PAGINA, (f) => f.vetado_at), {
    desde: "2026-12-14T09:00:00.000049+00:00",
    user_id: "v-49",
  });
});

test("dos filas a la misma hora: el user_id las distingue en el cursor", () => {
  const empate = [asistente(1), { ...asistente(2), created_at: asistente(1).created_at }];
  assert.deepEqual(siguienteCursorPersona(empate, 2, (f) => f.created_at), {
    desde: asistente(1).created_at,
    user_id: "u-2",
  });
});

test("el cursor no toca las filas", () => {
  const filas = [asistente(1), asistente(2)];
  const copia = structuredClone(filas);
  const cursor = siguienteCursorPersona(filas, 2, (f) => f.created_at);
  assert.notEqual(cursor, filas[1]);
  assert.deepEqual(filas, copia);
});

test("argumentosDeCursor: sin cursor no manda ninguno, y la base da la primera pagina", () => {
  assert.deepEqual(argumentosDeCursor(undefined), {});
});

test("argumentosDeCursor: la fecha va en p_desde y la persona en p_desde_user, tal cual las dio la base", () => {
  const cursor = { desde: "2026-12-14T10:00:00.000049+00:00", user_id: "00000000-0000-4000-8000-000000000049" };
  assert.deepEqual(argumentosDeCursor(cursor), {
    p_desde: "2026-12-14T10:00:00.000049+00:00",
    p_desde_user: "00000000-0000-4000-8000-000000000049",
  });
});

test("unirPorPersona: no repite a nadie, conserva el orden y no toca las listas de entrada", () => {
  const actual = [vetado(1), vetado(2)];
  const nuevos = [vetado(2), vetado(3)];
  const unida = unirPorPersona(actual, nuevos);
  assert.deepEqual(unida.map((v) => v.user_id), ["v-1", "v-2", "v-3"]);
  // La fila que ya estaba se queda como estaba (la de la pagina nueva no la reemplaza).
  assert.equal(unida[1], actual[1]);
  assert.deepEqual(actual.map((v) => v.user_id), ["v-1", "v-2"]);
  assert.deepEqual(nuevos.map((v) => v.user_id), ["v-2", "v-3"]);
  assert.deepEqual(unirPorPersona([], nuevos).map((v) => v.user_id), ["v-2", "v-3"]);
  assert.deepEqual(unirPorPersona(actual, []), actual);
});
