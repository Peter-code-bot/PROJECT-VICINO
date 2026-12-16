// Pruebas de pagos-cancelar con proveedor y RPC falsos. Usan node:test, asi
// corren con `deno test` y con `pnpm exec tsx --test`.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  depsDePrueba,
  leer,
  operacionDePrueba,
  peticion,
  respuestasDeOperacion,
  UUID_COMPRADOR,
  UUID_OPERACION,
  UUID_ORDEN,
} from "../_shared/pagos/dobles.ts";
import { traducirErrorRpc } from "../_shared/pagos/errores.ts";
import { crearManejadorCancelar } from "./handler.ts";

const PAGO = "pi_falso_apartado";

function escenario(operacionId: string | null) {
  const op = operacionDePrueba({ tipo: "anular", pago_externo_id: PAGO });
  const deps = depsDePrueba({
    usuarios: {
      [UUID_COMPRADOR]: {
        cancelar_orden: (a) => {
          if (a.p_motivo !== null && a.p_motivo !== "cambio_de_planes") throw traducirErrorRpc({ code: "PT422", hint: "motivo_invalido" });
          return { estado: "cancelada", operacion_id: operacionId };
        },
      },
    },
    servicio: respuestasDeOperacion(op),
  });
  deps.proveedor.fijarPago(PAGO, { estado: "requiere_captura", capturable: 25000 });
  return { deps, op };
}

test("cancelar: con operacion anula en la misma peticion", async () => {
  const { deps, op } = escenario(UUID_OPERACION);
  deps.config.habilitado = false; // sigue apagado
  const r = await leer(await crearManejadorCancelar(deps)(peticion({ ordenId: UUID_ORDEN, motivo: "cambio_de_planes" }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { estado: "cancelada" } } });
  assert.deepEqual(deps.rpcDeUsuario.get(UUID_COMPRADOR)!.llamadas, [
    { funcion: "cancelar_orden", args: { p_orden_id: UUID_ORDEN, p_motivo: "cambio_de_planes" } },
  ]);
  assert.deepEqual(deps.proveedor.llamadas.filter((l) => l.metodo === "anular"), [{ metodo: "anular", clave: UUID_OPERACION, pagoId: PAGO }]);
  assert.equal(op.estado, "ok");
  assert.equal(deps.proveedor.pago(PAGO)?.estado, "anulado");

  // Proveedor caido: la orden ya esta cancelada; la anulacion queda pendiente.
  const { deps: d2, op: op2 } = escenario(UUID_OPERACION);
  d2.proveedor.programar("anular", "desconocido");
  const s = await leer(await crearManejadorCancelar(d2)(peticion({ ordenId: UUID_ORDEN }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(s, { status: 200, cuerpo: { ok: true, datos: { estado: "cancelada" } } });
  assert.equal(op2.estado, "pendiente");
});

test("cancelar: sin pago externo no llama al proveedor", async () => {
  const { deps } = escenario(null);
  const r = await leer(await crearManejadorCancelar(deps)(peticion({ ordenId: UUID_ORDEN }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { estado: "cancelada" } } });
  assert.equal(deps.proveedor.llamadas.length, 0);
  assert.equal(deps.servicio.llamadas.length, 0);
  assert.deepEqual(deps.rpcDeUsuario.get(UUID_COMPRADOR)!.llamadas[0]!.args, { p_orden_id: UUID_ORDEN, p_motivo: null });

  const m = await leer(await crearManejadorCancelar(deps)(peticion({ ordenId: UUID_ORDEN, motivo: "harto" }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(m, { status: 422, cuerpo: { ok: false, error: "motivo_invalido" } });
});
