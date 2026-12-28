/**
 * El precio dice por qué se cobra: «$6,000 por mes», y «$6,000/mes» en las tarjetas. Sin unidad se lee igual que
 * siempre. Las unidades de una página se piden todas juntas, después de la lista.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { UNIDADES_PRECIO, formatPrice } from "@vicino/shared";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { textoDe } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso, type OpcionesSupabaseFalso, type RespuestaFalsa } from "../pruebas/supabase-falso";
import { fetchConLimite } from "../supabase/fetch-con-limite";
import { precioConUnidad, textoDeUnidad } from "./unidad-del-precio";

const SE_LEE = {
  hora: ["$6,000 por hora", "$6,000/hora"],
  dia: ["$6,000 por día", "$6,000/día"],
  noche: ["$6,000 por noche", "$6,000/noche"],
  mes: ["$6,000 por mes", "$6,000/mes"],
  pieza: ["$6,000 por pieza", "$6,000/pieza"],
  kilo: ["$6,000 por kilo", "$6,000/kilo"],
};
/** Sin elegir, o con una que esta versión de la web no conoce. */
const SIN_UNIDAD = [undefined, null, "", "semana", "Mes", "constructor", "toString"];

test("con cada unidad: entera y corta", () => {
  assert.deepEqual(Object.keys(SE_LEE), [...UNIDADES_PRECIO], "falta decir cómo se lee una unidad");
  for (const [unidad, [entera, corta]] of Object.entries(SE_LEE)) {
    assert.equal(precioConUnidad(6000, unidad), entera);
    assert.equal(precioConUnidad("6000", unidad, "corta"), corta);
  }
  assert.equal(precioConUnidad(12.5, "kilo"), "$12.50 por kilo");
});

test("sin unidad, el precio es el de siempre", () => {
  for (const unidad of SIN_UNIDAD) {
    for (const precio of [6000, "6000", 0, 12.5]) {
      assert.equal(precioConUnidad(precio, unidad), formatPrice(precio), String(unidad));
      assert.equal(precioConUnidad(precio, unidad, "corta"), formatPrice(precio), String(unidad));
    }
    assert.equal(textoDeUnidad(unidad), "");
  }
});

test("sin precio no hay nada que decir, aunque haya unidad", () => {
  for (const precio of [null, undefined, "", "no es un número"]) {
    for (const unidad of ["mes", null]) assert.equal(precioConUnidad(precio, unidad), null);
  }
});

type Precio = (props: object) => { props: { children: unknown; className: string } } | null;
const pintarPrecio = async (props: object) =>
  (await cargarReal<{ PriceDisplay: Precio }>("components/shared/price-display.tsx")).PriceDisplay(props);

test("en pantalla, sin unidad sale el mismo texto suelto, y con ella, la unidad más chica al lado", async () => {
  for (const unidad of SIN_UNIDAD) {
    const solo = await pintarPrecio({ amount: 6000, unidad, corta: true });
    assert.equal(solo?.props.children, "$6,000", String(unidad));
    assert.equal(solo?.props.className, "font-heading font-bold tabular-nums text-base");
  }
  assert.equal(textoDe(await pintarPrecio({ amount: 6000, unidad: "mes" })), "$6,000 por mes");
  assert.equal(textoDe(await pintarPrecio({ amount: 6000, unidad: "mes", corta: true })), "$6,000/mes");
  assert.equal((await pintarPrecio({ amount: null, unidad: "mes", fallback: "Cotización" }))?.props.children, "Cotización");
  assert.equal(await pintarPrecio({ amount: null, unidad: "mes" }), null);
});

type Leer = typeof import("./leer-unidades");
async function lector(opciones: Partial<OpcionesSupabaseFalso>) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: null, ...opciones });
  const sentry = sentryEspia();
  const modulo = await cargarReal<Leer>("lib/precio/leer-unidades.ts", { stubs: { "@sentry/nextjs": sentry } });
  return { ...modulo, cliente: cliente as never, peticiones, avisos: [...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas], sentry };
}
const conUnidades = (unidades: Record<string, string>) => ({
  rpc: {
    unidades_de_precio: (cuerpo: unknown): RespuestaFalsa => ({
      status: 200,
      body: (cuerpo as { p_ids: string[] }).p_ids.flatMap((id) => (unidades[id] ? [{ id, unidad_precio: unidades[id] }] : [])),
    }),
  },
});

test("las de toda una página, en una sola petición y sin repetir ids", async () => {
  const { leerUnidadesDePrecio, cliente, peticiones } = await lector(conUnidades({ p1: "mes", p170: "hora" }));
  const ids = Array.from({ length: 170 }, (_, i) => `p${i + 1}`);
  const unidades = await leerUnidadesDePrecio(cliente, [...ids, "p1", null, undefined, ""]);
  assert.deepEqual([...unidades], [["p1", "mes"], ["p170", "hora"]]);
  assert.deepEqual(peticiones.map(({ metodo, recurso, cuerpo }) => [metodo, recurso, cuerpo]), [["POST", "rpc/unidades_de_precio", { p_ids: ids }]]);
});

test("una página sin publicaciones no pregunta nada", async () => {
  const { leerUnidadesDePrecio, cliente, peticiones } = await lector({});
  assert.equal((await leerUnidadesDePrecio(cliente, [])).size, 0);
  assert.equal((await leerUnidadesDePrecio(cliente, [null, undefined])).size, 0);
  assert.deepEqual(peticiones, []);
});

test("si no se pueden leer, la página sale con los precios solos", async () => {
  // La base todavía no tiene la función: no es un fallo que haya que avisar.
  const sinFuncion = await lector({});
  assert.equal((await sinFuncion.leerUnidadesDePrecio(sinFuncion.cliente, ["p1"])).size, 0);
  assert.deepEqual(sinFuncion.sentry.captureException.llamadas, []);

  const caida: RespuestaFalsa = { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } };
  for (const alPedir of [() => caida, () => { throw new TypeError("Failed to fetch"); }]) {
    const { leerUnidadesDePrecio, cliente, sentry } = await lector({ alPedir });
    assert.equal((await leerUnidadesDePrecio(cliente, ["p1"])).size, 0);
    assert.equal(sentry.captureException.llamadas.length, 1);
    assert.doesNotMatch(JSON.stringify(sentry.captureException.llamadas[0]?.[1]), /p1/);
  }
});

test("la de una sola publicación: cuál es, que no tiene, o que no se pudo saber", async () => {
  const con = await lector(conUnidades({ p1: "mes" }));
  assert.equal(await con.leerUnidadDePrecio(con.cliente, "p1"), "mes");
  assert.equal(await con.leerUnidadDePrecio(con.cliente, "p2"), null);
  const sinFuncion = await lector({});
  assert.equal(await sinFuncion.leerUnidadDePrecio(sinFuncion.cliente, "p1"), undefined);
});

test("la página no espera de más: a los 3 segundos sale con los precios solos", { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const origen = "https://proyecto.invalid";
  let senal: AbortSignal | null | undefined;
  const colgada: typeof fetch = async (_url, init) => {
    senal = init?.signal;
    return new Promise((_listo, falla) => senal?.addEventListener("abort", () => falla(senal?.reason)));
  };
  const cortada = assert.rejects(
    fetchConLimite(colgada, origen)(`${origen}/rest/v1/rpc/unidades_de_precio`, { method: "POST", body: "{}" }), { name: "TimeoutError" });
  t.mock.timers.tick(2_999);
  assert.equal(senal?.aborted, false);
  t.mock.timers.tick(1);
  await cortada;
});

test("cada publicación recibe la suya, y las que no tienen quedan como llegaron", async () => {
  const { conUnidadDePrecio } = await lector({});
  const filas = [{ id: "p1", precio: 6000 }, { id: "p2", precio: 30 }];
  const listas = conUnidadDePrecio(filas, new Map([["p1", "mes"]]));
  assert.deepEqual(listas, [{ id: "p1", precio: 6000, unidad_precio: "mes" }, { id: "p2", precio: 30 }]);
  assert.equal(listas[1], filas[1]);
  assert.deepEqual(filas[0], { id: "p1", precio: 6000 }, "no cambia la que recibió");
  assert.equal(conUnidadDePrecio(filas, new Map()), filas, "sin ninguna, la misma lista");
});
