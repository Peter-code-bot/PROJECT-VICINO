// Pruebas de pagos-reserva con proveedor y RPC falsos. Usan node:test, asi
// corren con `deno test` y con `pnpm exec tsx --test`.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  depsDePrueba,
  leer,
  peticion,
  UUID_COMPRADOR,
  UUID_OPERACION,
  UUID_ORDEN,
  UUID_TERCERO,
  UUID_VENTA,
} from "../_shared/pagos/dobles.ts";
import { traducirErrorRpc } from "../_shared/pagos/errores.ts";
import { crearManejadorReserva } from "./handler.ts";

const CUENTA = "acct_falso_vendedor";

/** Base en memoria: una orden pendiente_pago con una operacion reservar. */
function escenario() {
  let pagoExternoId: string | null = null;
  const registros: Array<Record<string, unknown>> = [];
  const deps = depsDePrueba({
    usuarios: {
      [UUID_COMPRADOR]: {
        crear_orden_protegida: (a) => {
          assert.equal(a.p_sale_id, UUID_VENTA);
          return { orden_id: UUID_ORDEN, estado: "pendiente_pago", repetida: false };
        },
      },
      [UUID_TERCERO]: {},
    },
    servicio: {
      pagos_iniciar_reserva: (a) => {
        if (a.p_user_id !== UUID_COMPRADOR) throw traducirErrorRpc({ code: "PT404", hint: "orden_no_disponible" });
        return {
          operacion_id: UUID_OPERACION,
          monto: 25000,
          comision: 0,
          cuenta_externa_id: CUENTA,
          pago_externo_id: pagoExternoId,
          estado_orden: "pendiente_pago",
        };
      },
      pagos_registrar_reserva: (a) => {
        registros.push(a);
        if (pagoExternoId && pagoExternoId !== a.p_pago_externo_id) throw traducirErrorRpc({ code: "PT409", hint: "pago_ya_registrado" });
        pagoExternoId = a.p_pago_externo_id as string;
        return null;
      },
      pagos_datos_orden: (a) => {
        if (a.p_user_id !== UUID_COMPRADOR) throw traducirErrorRpc({ code: "PT404", hint: "orden_no_disponible" });
        return { estado: "pendiente_pago", proveedor: "falso", cuenta_externa_id: CUENTA, pago_externo_id: pagoExternoId,
          monto_autorizado: 25000 };
      },
      aplicar_evento_pago: () => ({ aplicado: true, motivo: null, orden_id: UUID_ORDEN, estado: "autorizada", alerta: null }),
    },
  });
  return { deps, registros, pagoExternoId: () => pagoExternoId };
}

test("reserva: crear llama al RPC con el JWT y traduce PT409", async () => {
  const { deps } = escenario();
  const manejar = crearManejadorReserva(deps);
  const ok = await leer(await manejar(peticion({ accion: "crear", saleId: UUID_VENTA }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(ok, { status: 200, cuerpo: { ok: true, datos: { ordenId: UUID_ORDEN, estado: "pendiente_pago", repetida: false } } });
  // El RPC de cliente va por el cliente del usuario, nunca por el de servicio.
  assert.deepEqual(deps.rpcDeUsuario.get(UUID_COMPRADOR)!.nombres(), ["crear_orden_protegida"]);
  assert.equal(deps.servicio.llamadas.length, 0);

  const otra = depsDePrueba({
    usuarios: { [UUID_COMPRADOR]: { crear_orden_protegida: () => { throw traducirErrorRpc({ code: "PT409", hint: "venta_no_pendiente" }); } } },
  });
  const r = await leer(await crearManejadorReserva(otra)(peticion({ accion: "crear", saleId: UUID_VENTA }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(r, { status: 409, cuerpo: { ok: false, error: "venta_no_pendiente" } });

  // saleId que no es uuid: 400 sin llamar a nadie.
  const malo = await leer(await manejar(peticion({ accion: "crear", saleId: "venta-1" }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(malo, { status: 400, cuerpo: { ok: false, error: "solicitud_invalida" } });
});

test("reserva: crear y pagar apagados -> 503; sincronizar sigue", async () => {
  const { deps } = escenario();
  deps.config.habilitado = false;
  const manejar = crearManejadorReserva(deps);
  for (const cuerpo of [{ accion: "crear", saleId: UUID_VENTA }, { accion: "pagar", ordenId: UUID_ORDEN }]) {
    const r = await leer(await manejar(peticion(cuerpo, { usuario: UUID_COMPRADOR })));
    assert.deepEqual(r, { status: 503, cuerpo: { ok: false, error: "pagos_apagados" } });
  }
  assert.equal(deps.servicio.llamadas.length, 0);
  assert.equal(deps.rpcDeUsuario.get(UUID_COMPRADOR)!.llamadas.length, 0);
  assert.equal(deps.proveedor.llamadas.length, 0);

  const s = await leer(await manejar(peticion({ accion: "sincronizar", ordenId: UUID_ORDEN }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(s, { status: 200, cuerpo: { ok: true, datos: { estado: "pendiente_pago" } } });
});

test("reserva: pagar dos veces reusa la clave", async () => {
  const { deps, registros } = escenario();
  const manejar = crearManejadorReserva(deps);
  const uno = await leer(await manejar(peticion({ accion: "pagar", ordenId: UUID_ORDEN }, { usuario: UUID_COMPRADOR })));
  const dos = await leer(await manejar(peticion({ accion: "pagar", ordenId: UUID_ORDEN }, { usuario: UUID_COMPRADOR })));
  assert.equal(uno.status, 200);
  assert.deepEqual(dos, uno);
  assert.deepEqual(uno.cuerpo.datos, {
    clientSecret: uno.cuerpo.datos.clientSecret,
    llavePublicable: "pk_test_FALSO",
    cuentaConectada: CUENTA,
    monto: 25000,
  });
  const reservas = deps.proveedor.llamadas.filter((l) => l.metodo === "crearReserva");
  assert.equal(reservas.length, 2);
  assert.ok(reservas.every((l) => l.clave === UUID_OPERACION));
  assert.equal(registros.length, 2);
  assert.equal(registros[0]!.p_pago_externo_id, registros[1]!.p_pago_externo_id);
  assert.equal(registros[0]!.p_operacion_id, UUID_OPERACION);
  assert.equal(deps.avisos.length, 0);
});

test("reserva: proveedor caido en pagar -> 502 y nada registrado", async () => {
  const { deps, registros } = escenario();
  deps.proveedor.programar("crearReserva", "desconocido");
  const r = await leer(await crearManejadorReserva(deps)(peticion({ accion: "pagar", ordenId: UUID_ORDEN }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(r, { status: 502, cuerpo: { ok: false, error: "proveedor_no_disponible" } });
  assert.equal(registros.length, 0);
  assert.deepEqual(deps.servicio.nombres(), ["pagos_iniciar_reserva"]);

  // Cuenta rechazada por el proveedor: 409 cobro_suspendido, tampoco se registra.
  deps.proveedor.programar("crearReserva", "rechazo");
  const s = await leer(await crearManejadorReserva(deps)(peticion({ accion: "pagar", ordenId: UUID_ORDEN }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(s, { status: 409, cuerpo: { ok: false, error: "cobro_suspendido" } });
  assert.equal(registros.length, 0);
});

test("reserva: sincronizar relee y aplica 'pago.sincronizado'", async () => {
  const { deps, pagoExternoId } = escenario();
  const manejar = crearManejadorReserva(deps);
  await manejar(peticion({ accion: "pagar", ordenId: UUID_ORDEN }, { usuario: UUID_COMPRADOR }));
  const pagoId = pagoExternoId();
  assert.ok(pagoId);
  deps.proveedor.fijarPago(pagoId, { estado: "requiere_captura", capturable: 25000, tresDS: "authenticated" });

  const r = await leer(await manejar(peticion({ accion: "sincronizar", ordenId: UUID_ORDEN }, { usuario: UUID_COMPRADOR })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { estado: "autorizada" } } });
  assert.ok(deps.proveedor.llamadas.some((l) => l.metodo === "consultarPago" && l.pagoId === pagoId));
  const aplicar = deps.servicio.llamadas.find((l) => l.funcion === "aplicar_evento_pago");
  assert.ok(aplicar);
  assert.deepEqual(aplicar.args.p_evento, {
    tipo: "pago.sincronizado",
    proveedor: "falso",
    cuentaExternaId: CUENTA,
    pagoExternoId: pagoId,
    pago: deps.proveedor.pago(pagoId),
    contracargo: null,
    cuenta: null,
  });
});

test("reserva: sincronizar de un tercero -> 404", async () => {
  const { deps } = escenario();
  const r = await leer(await crearManejadorReserva(deps)(peticion({ accion: "sincronizar", ordenId: UUID_ORDEN }, { usuario: UUID_TERCERO })));
  assert.deepEqual(r, { status: 404, cuerpo: { ok: false, error: "orden_no_disponible" } });
  assert.equal(deps.proveedor.llamadas.length, 0);
  assert.ok(!deps.servicio.nombres().includes("aplicar_evento_pago"));
});
