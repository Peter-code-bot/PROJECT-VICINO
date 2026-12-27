/**
 * Lo devuelto de las ventas con tarjeta: de quien se lee, que pasa si no se puede leer y cuanto cuenta como vendido.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { conFiltros } from "../pruebas/con-filtros";
import { crearSupabaseFalso, type Fila, type OpcionesSupabaseFalso, type Peticion } from "../pruebas/supabase-falso";
import { reembolsoDe, sinDevueltas, totalVendido } from "./reembolsos";

type Modulo = typeof import("./leer-reembolsos");

const YO = "00000000-0000-4000-8000-0000000000b1";
const OTRA = "00000000-0000-4000-8000-0000000000b2";

/** Una orden cobrada y devuelta entera de algo que vendi; $200. */
const orden = (venta: string | null, cambios: Fila = {}): Fila => ({
  sale_confirmation_id: venta, seller_id: YO, buyer_id: OTRA, monto_capturado: 20_000, monto_reembolsado: 20_000,
  cobrada_at: "2026-12-20T19:00:00Z", ...cambios,
});

async function leer(parte: "seller_id" | "buyer_id", base: Partial<OpcionesSupabaseFalso>, interruptor = "true") {
  process.env.NEXT_PUBLIC_PAGOS_HABILITADO = interruptor;
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: null, ...base });
  const sentry = { ...sentryEspia(), getClient: () => ({}) };
  const { leerReembolsos } = await cargarReal<Modulo>("lib/pagos/leer-reembolsos.ts", { stubs: { "@sentry/nextjs": sentry } });
  const leido = await leerReembolsos(cliente as unknown as Parameters<Modulo["leerReembolsos"]>[0], parte, YO);
  return { leido, peticiones, reportes: sentry.captureException.llamadas.map(([, contexto]) => contexto?.tags) };
}

test("con los pagos apagados no se pregunta nada", async () => {
  for (const interruptor of ["", "false"]) {
    const { leido, peticiones } = await leer("seller_id", { tablas: { ordenes_pago: [orden("v1")] } }, interruptor);
    assert.deepEqual([leido, peticiones], [{}, []]);
  }
});

test("solo cuenta lo devuelto de sus ventas ya cobradas, y aparte lo de sus compras", async () => {
  const ordenes_pago = conFiltros([
    orden("entera"),
    orden("en-parte", { monto_reembolsado: 5_000 }),
    orden("sin-devolver", { monto_reembolsado: 0 }),
    // El cobro llego cuando ya se habia cancelado y se devolvio: esa venta no se completo.
    orden("cancelada", { cobrada_at: null }),
    orden("comprada", { seller_id: OTRA, buyer_id: YO }),
    // Una de las dos partes borro su cuenta.
    orden(null),
  ]);
  const { leido, peticiones } = await leer("seller_id", { tablas: { ordenes_pago } });
  assert.deepEqual(leido, { entera: { devuelto: 20_000, queda: 0 }, "en-parte": { devuelto: 5_000, queda: 15_000 } });
  assert.match(peticiones[0]?.url ?? "", /monto_reembolsado=gt\.0/, "de quien vende mucho, la base entrega 1000 filas como máximo");
  assert.deepEqual((await leer("buyer_id", { tablas: { ordenes_pago } })).leido, { comprada: { devuelto: 20_000, queda: 0 } });
});

const NO_SE_LEEN: Array<[caso: string, base: Partial<OpcionesSupabaseFalso>]> = [
  ["la base falla", { errores: { ordenes_pago: { status: 500, body: { code: "57014", message: "statement timeout", details: null, hint: null } } } }],
  ["se corta", { alPedir: (_: Peticion) => { throw new TypeError("fetch failed"); } }],
  ["contesta otra cosa", { tablas: { ordenes_pago: [orden("v1", { monto_reembolsado: "20000" })] } }],
];
for (const [caso, base] of NO_SE_LEEN) {
  test(`si ${caso} no lanza: dice que no sabe y lo reporta una vez`, async () => {
    const { leido, reportes } = await leer("seller_id", base);
    assert.equal(leido, null);
    assert.deepEqual(reportes, [{ action: "leerReembolsos" }]);
  });
}

test("sin orden o sin nada devuelto no hay reembolso", () => {
  for (const suya of [undefined, null, { monto_capturado: 20_000, monto_reembolsado: 0 }]) assert.equal(reembolsoDe(suya), null);
});

const venta = (id: string, modo_cobro = "protegido", precio_acordado = 200) => ({ id, status: "completed", modo_cobro, precio_acordado });

test("lo vendido no cuenta lo que se devolvió", () => {
  const dos = [venta("a"), venta("b", "directo", 300)];
  assert.equal(totalVendido(dos, {}), 500);
  assert.equal(totalVendido(dos, { a: { devuelto: 20_000, queda: 0 } }), 300);
  assert.equal(totalVendido(dos, { a: { devuelto: 5_050, queda: 14_950 } }), 449.5);
  assert.equal(totalVendido(dos, { otra: { devuelto: 20_000, queda: 0 } }), 500, "lo devuelto de una venta que no está aquí no resta");
  assert.equal(totalVendido([], {}), 0);
});

test("de las completadas se quitan las devueltas enteras, y nunca quedan menos de cero", () => {
  const devueltas = { a: { devuelto: 20_000, queda: 0 }, b: { devuelto: 5_050, queda: 14_950 } };
  assert.equal(sinDevueltas(3, devueltas), 2);
  assert.equal(sinDevueltas(3, {}), 3);
  assert.equal(sinDevueltas(3, null), null, "sin poder leerlas no se sabe");
  assert.equal(sinDevueltas(0, devueltas), 0, "la de una cuenta interna se devuelve, y el contador nunca la sumó");
});

test("sin saber qué se devolvió no hay total, salvo que ninguna se haya cobrado con tarjeta", () => {
  assert.equal(totalVendido([venta("a", "directo"), venta("b")], null), null);
  assert.equal(totalVendido([venta("a", "directo")], null), 200);
});
