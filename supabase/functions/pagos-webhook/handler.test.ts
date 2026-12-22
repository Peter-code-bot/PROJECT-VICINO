// Pruebas de pagos-webhook con proveedor y RPC falsos. Usan node:test, asi
// corren con `deno test` y con `pnpm exec tsx --test`.
import assert from "node:assert/strict";
import { test } from "node:test";

import { depsDePrueba, leer, peticion, UUID_ORDEN } from "../_shared/pagos/dobles.ts";
import { FIRMA_FALSA_VALIDA } from "../_shared/pagos/proveedor-falso.ts";
import { crearManejadorWebhook } from "./handler.ts";

const CUENTA = "acct_falso_vendedor";
const PAGO = "pi_falso_apartado";
const ID_EVENTO = "50000000-0000-4000-8000-000000000001";

function eventoStripe(o: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "evt_falso_1",
    object: "event",
    type: "payment_intent.amount_capturable_updated",
    account: CUENTA,
    livemode: false,
    data: { object: { id: PAGO, object: "payment_intent", amount: 25000, receipt_email: "persona@example.com" } },
    ...o,
  };
}

function escenario() {
  const vistos = new Set<string>();
  const deps = depsDePrueba({
    servicio: {
      pagos_registrar_evento: (a) => {
        const k = `${a.p_proveedor}:${a.p_evento_externo_id}`;
        if (vistos.has(k)) return null;
        vistos.add(k);
        return ID_EVENTO;
      },
      aplicar_evento_pago: () => ({ aplicado: true, motivo: null, orden_id: UUID_ORDEN, estado: "autorizada", alerta: null }),
      pagos_marcar_evento: () => null,
    },
  });
  deps.proveedor.fijarPago(PAGO, { estado: "requiere_captura", capturable: 25000, tresDS: "authenticated" });
  const enviar = (evento: unknown, firma: string | null = FIRMA_FALSA_VALIDA) =>
    crearManejadorWebhook(deps)(peticion(null, { crudo: JSON.stringify(evento), cabeceras: firma ? { "stripe-signature": firma } : {} }));
  return { deps, enviar };
}

test("webhook: firma mala -> 400 firma_invalida y nada registrado", async () => {
  const { deps, enviar } = escenario();
  for (const firma of ["t=1,v1=otra", null]) {
    const r = await leer(await enviar(eventoStripe(), firma));
    assert.deepEqual(r, { status: 400, cuerpo: { ok: false, error: "firma_invalida" } });
  }
  assert.equal(deps.servicio.llamadas.length, 0);
  assert.equal(deps.alFondo.length, 0);

  // Un cuerpo de mas de 256 KB no se lee.
  const grande = await crearManejadorWebhook(deps)(peticion(null, { crudo: "x".repeat(256 * 1024 + 1),
    cabeceras: { "stripe-signature": FIRMA_FALSA_VALIDA } }));
  assert.equal(grande.status, 400);
  assert.equal(deps.servicio.llamadas.length, 0);
});

test("webhook: livemode distinto de PAGOS_MODO -> 400 modo_no_coincide", async () => {
  const { deps, enviar } = escenario();
  const r = await leer(await enviar(eventoStripe({ livemode: true })));
  assert.deepEqual(r, { status: 400, cuerpo: { ok: false, error: "modo_no_coincide" } });
  // Aunque el tipo no interese, un evento de otro modo no pasa.
  const otro = await leer(await enviar(eventoStripe({ livemode: true, type: "customer.created" })));
  assert.equal(otro.status, 400);
  assert.equal(deps.servicio.llamadas.length, 0);
});

test("webhook: tipo ignorado -> 200 sin registrar", async () => {
  const { deps, enviar } = escenario();
  const r = await leer(await enviar(eventoStripe({ type: "customer.created" })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: {} } });
  // Sin `account` no es de una cuenta conectada: tambien se ignora.
  const sinCuenta = eventoStripe();
  delete sinCuenta.account;
  assert.equal((await enviar(sinCuenta)).status, 200);
  assert.equal(deps.servicio.llamadas.length, 0);
});

test("webhook: repetido -> 200 sin procesar", async () => {
  const { deps, enviar } = escenario();
  await enviar(eventoStripe());
  await Promise.all(deps.alFondo);
  const antes = deps.servicio.llamadas.length;
  const r = await leer(await enviar(eventoStripe()));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: {} } });
  assert.equal(deps.alFondo.length, 1);
  assert.deepEqual(deps.servicio.nombres().slice(antes), ["pagos_registrar_evento"]);
});

test("webhook: nuevo -> 200 y procesa al fondo con solo campos minimos", async () => {
  const { deps, enviar } = escenario();
  deps.config.habilitado = false; // sigue apagado
  const r = await leer(await enviar(eventoStripe()));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: {} } });
  assert.deepEqual(deps.servicio.llamadas[0], {
    funcion: "pagos_registrar_evento",
    args: {
      p_proveedor: "falso",
      p_evento_externo_id: "evt_falso_1",
      p_tipo: "reserva.autorizada",
      p_cuenta_externa_id: CUENTA,
      p_objeto_id: PAGO,
      p_contracargo_id: null,
      p_livemode: false,
    },
  });
  assert.equal(deps.alFondo.length, 1);
  assert.equal(await deps.alFondo[0], "procesado");
  assert.deepEqual(deps.servicio.nombres(), ["pagos_registrar_evento", "aplicar_evento_pago", "pagos_marcar_evento"]);
  // Se aplica el pago releido en el proveedor, nunca el objeto del evento.
  const aplicar = deps.servicio.llamadas[1]!;
  assert.deepEqual((aplicar.args.p_evento as { pago: unknown }).pago, deps.proveedor.pago(PAGO));
  assert.equal((aplicar.args.p_evento as { eventoId?: string }).eventoId, ID_EVENTO);
  assert.ok(!JSON.stringify(deps.servicio.llamadas).includes("persona@example.com"));
  assert.deepEqual(deps.servicio.llamadas[2]!.args, { p_evento_id: ID_EVENTO, p_procesado: true, p_error: null });
});
