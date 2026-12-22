// Pruebas de pagos-trabajador con proveedor y RPC falsos. Usan node:test, asi
// corren con `deno test` y con `pnpm exec tsx --test`.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  depsDePrueba,
  leer,
  operacionDePrueba,
  peticion,
  respuestasDeOperacion,
  UUID_OPERACION,
  UUID_ORDEN,
} from "../_shared/pagos/dobles.ts";
import { ErrorPagos } from "../_shared/pagos/errores.ts";
import type { RespuestaRpcFalsa } from "../_shared/pagos/rpc.ts";
import { crearManejadorTrabajador } from "./handler.ts";

/** Marcador de prueba, no es un secreto. */
const SECRETO = "secreto-de-prueba-del-trabajador-FALSO";
const CUENTA = "acct_falso_vendedor";
const PAGO = "pi_falso_apartado";

function eventoCuenta(n: number) {
  return { id: `50000000-0000-4000-8000-00000000000${n}`, proveedor: "falso", tipo: "cuenta.actualizada",
    cuenta_externa_id: CUENTA, objeto_id: CUENTA, contracargo_id: null };
}

function escenario(o: { eventos?: number; servicio?: Record<string, RespuestaRpcFalsa>; presupuestoMs?: number } = {}) {
  let reloj = 0;
  const op = operacionDePrueba({ tipo: "anular", pago_externo_id: PAGO });
  const base = depsDePrueba({
    config: { trabajadorSecreto: SECRETO },
    servicio: {
      pagos_tomar_eventos: (a) => {
        assert.equal(a.p_limite, 20);
        return Array.from({ length: o.eventos ?? 1 }, (_, i) => eventoCuenta(i + 1));
      },
      aplicar_evento_pago: () => ({ aplicado: true, motivo: null, orden_id: null, estado: null, alerta: null }),
      pagos_marcar_evento: () => null,
      vencer_ordenes: () => ({ expiradas: 1, canceladas: 1, alertas: [{ alerta: "captura_atascada", orden_id: UUID_ORDEN, texto: "x" }] }),
      pagos_tomar_operaciones: (a) => {
        assert.equal(a.p_limite, 20);
        return [{ operacion_id: UUID_OPERACION, tipo: "anular" }];
      },
      ...respuestasDeOperacion(op),
      pagos_purgar_eventos: () => 0,
      pagos_registrar_latido: () => null,
      ...(o.servicio ?? {}),
    },
  });
  base.proveedor.fijarCuenta(CUENTA, { estado: "activa", puedeCobrar: true });
  base.proveedor.fijarPago(PAGO, { estado: "requiere_captura", capturable: 25000 });
  const deps = { ...base, ahora: () => reloj, presupuestoMs: o.presupuestoMs ?? 20000 };
  return { deps, op, avanzar: (ms: number) => { reloj += ms; } };
}

test("trabajador: sin secreto o con otro -> 401", async () => {
  const { deps } = escenario();
  const manejar = crearManejadorTrabajador(deps);
  const intentos: Array<Record<string, string>> = [{}, { authorization: "Bearer otro-secreto-de-prueba-del-trabajador" }, { authorization: SECRETO }];
  for (const cabeceras of intentos) {
    const r = await leer(await manejar(peticion({}, { cabeceras })));
    assert.deepEqual(r, { status: 401, cuerpo: { ok: false, error: "sesion_invalida" } });
  }
  // Sin PAGOS_TRABAJADOR_SECRET configurado no entra nadie.
  const sinSecreto = { ...deps, config: { ...deps.config, trabajadorSecreto: null } };
  assert.equal((await crearManejadorTrabajador(sinSecreto)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } }))).status, 401);
  assert.equal(deps.servicio.llamadas.length, 0);
});

test("trabajador: eventos, vencer, operaciones, purga y latido en ese orden", async () => {
  const { deps, op } = escenario();
  deps.config.habilitado = false; // sigue apagado
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { eventos: 1, operaciones: 1, vencidas: 2 } } });
  assert.deepEqual(deps.servicio.nombres(), [
    "pagos_tomar_eventos",
    "aplicar_evento_pago",
    "pagos_marcar_evento",
    "vencer_ordenes",
    "pagos_tomar_operaciones",
    "pagos_datos_operacion",
    "registrar_resultado_operacion",
    "pagos_purgar_eventos",
    "pagos_registrar_latido",
  ]);
  assert.equal((deps.servicio.llamadas[1]!.args.p_evento as { eventoId?: string }).eventoId, eventoCuenta(1).id);
  assert.equal(op.estado, "ok");
  assert.deepEqual(deps.proveedor.llamadas.filter((l) => l.metodo === "anular"), [{ metodo: "anular", clave: UUID_OPERACION, pagoId: PAGO }]);
  // La alerta de vencer_ordenes va a Sentry solo con ids internos.
  assert.deepEqual(deps.avisos, [["captura_atascada", { orden_id: UUID_ORDEN }]]);
  assert.deepEqual(deps.servicio.llamadas.at(-1)!.args, { p_detalle: { eventos: 1, operaciones: 1, vencidas: 2 } });
});

test("trabajador: si los vencimientos fallan, las operaciones y la purga siguen y no hay latido", async () => {
  const { deps, op } = escenario({ servicio: { vencer_ordenes: () => { throw new ErrorPagos("error_interno", 500); } } });
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } })));
  assert.deepEqual(r, { status: 500, cuerpo: { ok: false, error: "error_interno" } });
  assert.equal(op.estado, "ok");
  assert.equal(deps.servicio.nombres().at(-1), "pagos_purgar_eventos");
});

test("trabajador: deja de tomar trabajo al pasar el presupuesto", async () => {
  let avanzar = (_ms: number) => {};
  const { deps, op, avanzar: a } = escenario({
    eventos: 3,
    servicio: {
      aplicar_evento_pago: () => {
        avanzar(12000);
        return { aplicado: true, motivo: null, orden_id: null, estado: null, alerta: null };
      },
    },
  });
  avanzar = a;
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { eventos: 2, operaciones: 0, vencidas: 2 } } });
  const nombres = deps.servicio.nombres();
  assert.equal(nombres.filter((n) => n === "aplicar_evento_pago").length, 2);
  // vencer, purga y latido siguen; operaciones nuevas no se toman.
  assert.ok(nombres.includes("vencer_ordenes"));
  assert.ok(!nombres.includes("pagos_tomar_operaciones"));
  assert.deepEqual(nombres.slice(-2), ["pagos_purgar_eventos", "pagos_registrar_latido"]);
  assert.equal(op.estado, "pendiente");
});
