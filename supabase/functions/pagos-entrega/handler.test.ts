// Pruebas de pagos-entrega con proveedor y RPC falsos. Usan node:test, asi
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
  UUID_VENDEDOR,
} from "../_shared/pagos/dobles.ts";
import { traducirErrorRpc } from "../_shared/pagos/errores.ts";
import { crearManejadorEntrega } from "./handler.ts";

const PAGO = "pi_falso_apartado";

/** Orden autorizada con el pago apartado en el proveedor falso. */
function escenario(validacion?: Record<string, unknown>) {
  const op = operacionDePrueba({ pago_externo_id: PAGO });
  const deps = depsDePrueba({
    usuarios: {
      [UUID_VENDEDOR]: {
        validar_codigo_entrega: (a) => {
          assert.equal(a.p_orden_id, UUID_ORDEN);
          return validacion ?? { ok: true, operacion_id: UUID_OPERACION };
        },
      },
    },
    servicio: respuestasDeOperacion(op),
  });
  deps.proveedor.fijarPago(PAGO, { estado: "requiere_captura", capturable: 25000 });
  return { deps, op };
}

const cuerpo = { ordenId: UUID_ORDEN, codigo: "123 456" };

test("entrega: codigo bueno cobra en la misma peticion", async () => {
  const { deps, op } = escenario();
  const r = await leer(await crearManejadorEntrega(deps)(peticion(cuerpo, { usuario: UUID_VENDEDOR })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { estado: "cobrada" } } });
  // El codigo va tal cual a la base (ella quita lo que no es digito) y por el JWT del vendedor.
  assert.deepEqual(deps.rpcDeUsuario.get(UUID_VENDEDOR)!.llamadas, [
    { funcion: "validar_codigo_entrega", args: { p_orden_id: UUID_ORDEN, p_codigo: "123 456" } },
  ]);
  const capturas = deps.proveedor.llamadas.filter((l) => l.metodo === "capturar");
  assert.deepEqual(capturas, [{ metodo: "capturar", clave: UUID_OPERACION, pagoId: PAGO }]);
  assert.equal(op.estado, "ok");
  assert.equal(deps.proveedor.pago(PAGO)?.estado, "capturado");
});

test("entrega: codigo incorrecto -> 409 codigo_incorrecto con intentos", async () => {
  const { deps } = escenario({ ok: false, motivo: "codigo_incorrecto", intentos_restantes: 3, bloqueado_hasta: null, congelado: false });
  const r = await leer(await crearManejadorEntrega(deps)(peticion(cuerpo, { usuario: UUID_VENDEDOR })));
  assert.deepEqual(r, {
    status: 409,
    cuerpo: { ok: false, error: "codigo_incorrecto", datos: { intentosRestantes: 3, bloqueadoHasta: null, congelado: false } },
  });
  assert.equal(deps.servicio.llamadas.length, 0);
  assert.equal(deps.proveedor.llamadas.length, 0);

  // Un rechazo de la base (bloqueado) sale con su hint.
  const bloq = depsDePrueba({
    usuarios: { [UUID_VENDEDOR]: { validar_codigo_entrega: () => { throw traducirErrorRpc({ code: "PT409", hint: "codigo_bloqueado" }); } } },
  });
  const b = await leer(await crearManejadorEntrega(bloq)(peticion(cuerpo, { usuario: UUID_VENDEDOR })));
  assert.deepEqual(b, { status: 409, cuerpo: { ok: false, error: "codigo_bloqueado" } });
});

test("entrega: con los cobros en pausa dice si es la de todos, y nada mas de por que", async () => {
  /** Lo que contesta si la base rechaza el codigo con ese hint, y de quien se pregunto por la pausa. */
  const rechazada = async (hint: string, enPausaGeneral: () => Promise<boolean>) => {
    const preguntas: string[] = [];
    const deps = depsDePrueba({
      usuarios: { [UUID_VENDEDOR]: { validar_codigo_entrega: () => { throw traducirErrorRpc({ code: "PT409", hint }); } } },
      enPausaGeneral: (vendedorId) => { preguntas.push(vendedorId); return enPausaGeneral(); },
    });
    const { status, cuerpo: contesta } = await leer(await crearManejadorEntrega(deps)(peticion(cuerpo, { usuario: UUID_VENDEDOR })));
    assert.deepEqual([status, deps.proveedor.llamadas.length], [409, 0], "no se cobra nada");
    return [contesta, preguntas];
  };
  const deLaSuya = { ok: false, error: "cobro_suspendido" };
  assert.deepEqual(await rechazada("cobro_suspendido", async () => true), [{ ...deLaSuya, datos: { pausaGeneral: true } }, [UUID_VENDEDOR]]);
  assert.deepEqual(await rechazada("cobro_suspendido", async () => false), [deLaSuya, [UUID_VENDEDOR]]);
  // Si no se pudo averiguar, se contesta igual: el rechazo no cambia.
  assert.deepEqual(await rechazada("cobro_suspendido", async () => { throw new Error("sin base"); }), [deLaSuya, [UUID_VENDEDOR]]);
  assert.deepEqual(await rechazada("orden_no_autorizada", async () => true), [{ ok: false, error: "orden_no_autorizada" }, []], "solo se pregunta si hay pausa");
});

test("entrega: proveedor sin respuesta -> 200 captura_pendiente", async () => {
  const { deps, op } = escenario();
  deps.proveedor.programar("capturar", "desconocido");
  const r = await leer(await crearManejadorEntrega(deps)(peticion(cuerpo, { usuario: UUID_VENDEDOR })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { estado: "captura_pendiente" } } });
  assert.equal(op.estado, "pendiente");
  assert.equal(op.intentos, 1);

  // Si ni la base responde despues de verificar el codigo, tambien captura_pendiente.
  const { deps: d2 } = escenario();
  d2.servicio.llamar = async () => { throw traducirErrorRpc({ code: "XX000" }); };
  const s = await leer(await crearManejadorEntrega(d2)(peticion(cuerpo, { usuario: UUID_VENDEDOR })));
  assert.deepEqual(s, { status: 200, cuerpo: { ok: true, datos: { estado: "captura_pendiente" } } });
});

test("entrega: funciona apagado", async () => {
  const { deps } = escenario();
  deps.config.habilitado = false;
  const r = await leer(await crearManejadorEntrega(deps)(peticion(cuerpo, { usuario: UUID_VENDEDOR })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { estado: "cobrada" } } });
  // Sin sesion o con un cuerpo malo, nada llega a la base.
  assert.equal((await crearManejadorEntrega(deps)(peticion(cuerpo))).status, 401);
  assert.equal((await crearManejadorEntrega(deps)(peticion({ ordenId: UUID_ORDEN, codigo: 123456 }, { usuario: UUID_VENDEDOR }))).status, 400);
});
