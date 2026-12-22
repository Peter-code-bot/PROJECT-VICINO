import assert from "node:assert/strict";
import test from "node:test";
import {
  atenderAlertaSchema,
  desvincularCuentaSchema,
  habilitarVendedorSchema,
  leerFormulario,
  reactivarCuentaSchema,
  resolverCapturaFallidaSchema,
  resolverDisputaSchema,
  resolverReclamoSchema,
} from "./admin-esquemas";
import { formularioRecibido } from "../pruebas/formulario-recibido";

const ID = "00000000-0000-4000-8000-000000000001";
const NOTA = "Revisado con las dos partes.";

function form(campos: Record<string, string>): FormData {
  const datos = new FormData();
  for (const [llave, valor] of Object.entries(campos)) datos.set(llave, valor);
  return datos;
}

test("admin-esquemas: la nota va de 10 a 1000 caracteres, sin contar espacios de las orillas", () => {
  const conNota = (nota: string) => leerFormulario(atenderAlertaSchema, form({ alertaId: ID, nota }));
  assert.deepEqual(conNota("123456789"), { ok: false, error: "nota_requerida" });
  assert.deepEqual(conNota("   123456789   "), { ok: false, error: "nota_requerida" });
  assert.deepEqual(conNota("x".repeat(1001)), { ok: false, error: "nota_requerida" });
  assert.deepEqual(conNota("1234567890"), { ok: true, datos: { alertaId: ID, nota: "1234567890" } });
  assert.deepEqual(conNota(`  ${"x".repeat(1000)}  `), { ok: true, datos: { alertaId: ID, nota: "x".repeat(1000) } });
  // Sin nota en el formulario tambien es nota_requerida, no un error generico.
  assert.deepEqual(leerFormulario(atenderAlertaSchema, form({ alertaId: ID })), { ok: false, error: "nota_requerida" });
});

test("admin-esquemas: en la nota un salto de linea cuenta uno, como en el campo y en la base", async () => {
  const conNota = async (nota: string) =>
    leerFormulario(atenderAlertaSchema, await formularioRecibido(form({ alertaId: ID, nota })));
  const llena = "linea\n".repeat(10).padEnd(1000, "x");
  assert.deepEqual(await conNota(llena), { ok: true, datos: { alertaId: ID, nota: llena } });
  // Y al reves: nueve caracteres no llegan a diez por ir en dos renglones.
  assert.deepEqual(await conNota("1234\n6789"), { ok: false, error: "nota_requerida" });
});

test("admin-esquemas: reembolso_parcial exige un monto en pesos valido y mayor que cero", () => {
  const reclamo = (resultado: string, monto?: string) =>
    leerFormulario(resolverReclamoSchema, form({ reclamoId: ID, resultado, nota: NOTA, ...(monto === undefined ? {} : { monto }) }));

  assert.deepEqual(reclamo("reembolso_parcial", "150.5"), {
    ok: true,
    datos: { reclamoId: ID, resultado: "reembolso_parcial", nota: NOTA, montoCentavos: 15050 },
  });
  assert.deepEqual(reclamo("reembolso_parcial", " 0.07 "), {
    ok: true,
    datos: { reclamoId: ID, resultado: "reembolso_parcial", nota: NOTA, montoCentavos: 7 },
  });
  for (const malo of [undefined, "", "0", "0.00", "-10", "1,500", "1.234", "1e3", "abc"]) {
    assert.deepEqual(reclamo("reembolso_parcial", malo), { ok: false, error: "monto_invalido" }, `monto ${String(malo)}`);
  }
});

test("admin-esquemas: los otros resultados rechazan monto y no lo mandan", () => {
  for (const resultado of ["anular", "capturar", "reembolso_total", "sin_efecto"]) {
    const sin = leerFormulario(resolverReclamoSchema, form({ reclamoId: ID, resultado, nota: NOTA }));
    assert.deepEqual(sin, { ok: true, datos: { reclamoId: ID, resultado, nota: NOTA, montoCentavos: null } });
    // Un campo vacio es lo que manda el formulario cuando nadie lo toco.
    const vacio = leerFormulario(resolverReclamoSchema, form({ reclamoId: ID, resultado, nota: NOTA, monto: "  " }));
    assert.deepEqual(vacio, { ok: true, datos: { reclamoId: ID, resultado, nota: NOTA, montoCentavos: null } });
    const con = leerFormulario(resolverReclamoSchema, form({ reclamoId: ID, resultado, nota: NOTA, monto: "100" }));
    assert.deepEqual(con, { ok: false, error: "monto_invalido" }, resultado);
  }
  assert.deepEqual(
    leerFormulario(resolverReclamoSchema, form({ reclamoId: ID, resultado: "regalar", nota: NOTA })),
    { ok: false, error: "accion_invalida" },
  );
});

test("admin-esquemas: disputa sin reclamo, con la orden y las mismas reglas de monto", () => {
  const disputa = (resultado: string, monto?: string) =>
    leerFormulario(resolverDisputaSchema, form({ ordenId: ID, resultado, nota: NOTA, ...(monto === undefined ? {} : { monto }) }));
  assert.deepEqual(disputa("reembolso_parcial", "150.5"), {
    ok: true,
    datos: { ordenId: ID, resultado: "reembolso_parcial", nota: NOTA, montoCentavos: 15050 },
  });
  assert.deepEqual(disputa("reembolso_parcial"), { ok: false, error: "monto_invalido" });
  assert.deepEqual(disputa("sin_efecto"), { ok: true, datos: { ordenId: ID, resultado: "sin_efecto", nota: NOTA, montoCentavos: null } });
  assert.deepEqual(disputa("sin_efecto", "100"), { ok: false, error: "monto_invalido" });
  assert.deepEqual(disputa("regalar"), { ok: false, error: "accion_invalida" });
  assert.deepEqual(leerFormulario(resolverDisputaSchema, form({ ordenId: "x", resultado: "anular", nota: NOTA })),
    { ok: false, error: "solicitud_invalida" });
});

test("admin-esquemas: ids, acciones y banderas", () => {
  assert.deepEqual(leerFormulario(habilitarVendedorSchema, form({ userId: ID, habilitar: "true", nota: NOTA })), {
    ok: true,
    datos: { userId: ID, habilitar: true, nota: NOTA },
  });
  assert.deepEqual(leerFormulario(habilitarVendedorSchema, form({ userId: ID, habilitar: "false", nota: NOTA })), {
    ok: true,
    datos: { userId: ID, habilitar: false, nota: NOTA },
  });
  assert.deepEqual(leerFormulario(habilitarVendedorSchema, form({ userId: ID, habilitar: "si", nota: NOTA })), {
    ok: false,
    error: "solicitud_invalida",
  });
  assert.deepEqual(leerFormulario(desvincularCuentaSchema, form({ userId: "no-es-uuid", nota: NOTA })), {
    ok: false,
    error: "solicitud_invalida",
  });
  assert.deepEqual(leerFormulario(reactivarCuentaSchema, form({ userId: ID, nota: NOTA })), {
    ok: true,
    datos: { userId: ID, nota: NOTA },
  });
  assert.deepEqual(leerFormulario(reactivarCuentaSchema, form({ nota: NOTA })), { ok: false, error: "solicitud_invalida" });
  assert.deepEqual(leerFormulario(reactivarCuentaSchema, form({ userId: ID })), { ok: false, error: "nota_requerida" });
  assert.deepEqual(leerFormulario(resolverCapturaFallidaSchema, form({ ordenId: ID, accion: "reintentar", nota: NOTA })), {
    ok: true,
    datos: { ordenId: ID, accion: "reintentar", nota: NOTA },
  });
  assert.deepEqual(leerFormulario(resolverCapturaFallidaSchema, form({ ordenId: ID, accion: "borrar", nota: NOTA })), {
    ok: false,
    error: "accion_invalida",
  });
});
