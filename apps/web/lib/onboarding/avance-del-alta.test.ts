/** Lo que alguien lleva en «Empieza a vender» se queda en su teléfono un día, por cuenta. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { crearAlmacenFalso } from "../cuentas/pruebas-entorno";
import { cargarReal } from "../pruebas/cargar-real";
import type { DatosDelAlta } from "./avance-del-alta";

type Modulo = typeof import("./avance-del-alta") & typeof import("../publicaciones/respaldo-de-publicar");
const HORA = 60 * 60 * 1000;
const CLAVE = "vicino:publicar:alta:ana";
const ESCRITO: DatosDelAlta = {
  categoria: "comida", tipo: "business", nombre: "Tacos Ana", descripcion: "Tacos de canasta", pagos: ["Efectivo"], foto: "https://x.invalid/a.jpg",
};
const AVANCE = { paso: "pagos", escrito: ESCRITO, aceptado: { ...ESCRITO, pagos: [] } };

beforeEach(() => mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-24T18:00:00Z") }));
afterEach(() => mock.timers.reset());

async function abrir() {
  const telefono = crearAlmacenFalso();
  const globales = { localStorage: telefono, window: new EventTarget() };
  const alta = await cargarReal<Modulo>("lib/onboarding/avance-del-alta.ts", { globales });
  const publicar = await cargarReal<Modulo>("lib/publicaciones/respaldo-de-publicar.ts", { globales });
  return { telefono, ...publicar, ...alta };
}

test("vuelve tal cual a su cuenta, y no a otra", async () => {
  const { guardarAvance, leerAvance } = await abrir();
  guardarAvance("ana", AVANCE);
  assert.deepEqual(leerAvance("ana"), AVANCE);
  assert.equal(leerAvance("beto"), null);
});

test("dura 24 horas, y vencido se borra", async () => {
  const { telefono, guardarAvance, leerAvance } = await abrir();
  guardarAvance("ana", AVANCE);
  mock.timers.setTime(Date.now() + 23 * HORA);
  assert.deepEqual(leerAvance("ana"), AVANCE);
  mock.timers.setTime(Date.now() + HORA);
  assert.deepEqual([leerAvance("ana"), telefono.datos.size], [null, 0]);
});

test("al salir de la cuenta se borra junto con los respaldos de Publicar", async () => {
  const { telefono, guardarAvance, olvidarRespaldos } = await abrir();
  telefono.setItem("vicino:cuentas", "otra cosa");
  guardarAvance("ana", AVANCE);
  olvidarRespaldos();
  assert.deepEqual([...telefono.datos.keys()], ["vicino:cuentas"]);
});

test("una foto que ya se borró del almacén no vuelve", async () => {
  const { guardarAvance, leerAvance, olvidarFotos } = await abrir();
  guardarAvance("ana", AVANCE);
  olvidarFotos("ana", ["https://x.invalid/otra.jpg"], "");
  assert.equal(leerAvance("ana")?.escrito.foto, ESCRITO.foto);
  olvidarFotos("ana", [ESCRITO.foto], "https://x.invalid/perfil.jpg");
  assert.deepEqual([leerAvance("ana")?.escrito.foto, leerAvance("ana")?.aceptado.foto], ["https://x.invalid/perfil.jpg", "https://x.invalid/perfil.jpg"]);
});

test("con algo raro guardado, o sin almacén, no truena", async () => {
  const { telefono, guardarAvance, leerAvance, borrarAvance } = await abrir();
  for (const raro of ["no es json", "null", "7", '{"cuando":"ayer"}']) {
    telefono.setItem(CLAVE, raro);
    assert.equal(leerAvance("ana"), null, raro);
  }
  telefono.setItem(CLAVE, JSON.stringify({ cuando: Date.now(), paso: 4, escrito: { categoria: "no-existe", tipo: "x", nombre: 1, pagos: [2, "Efectivo"], foto: "blob:x" } }));
  const vacio = { categoria: null, tipo: "casual", nombre: "", descripcion: "", pagos: [], foto: "" };
  assert.deepEqual(leerAvance("ana"), { paso: "", escrito: { ...vacio, pagos: ["Efectivo"] }, aceptado: vacio });
  telefono.lanzar = true;
  guardarAvance("ana", AVANCE);
  borrarAvance("ana");
  assert.equal(leerAvance("ana"), null);
});
