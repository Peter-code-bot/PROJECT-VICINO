import assert from "node:assert/strict";
import test from "node:test";
import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError, PostgrestError } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { crearClientePagos } from "./cliente";

const ORDEN = "00000000-0000-4000-8000-000000000001";
const VENTA = "00000000-0000-4000-8000-000000000002";
const RECLAMO = "00000000-0000-4000-8000-0000000000aa";

type Respuesta = { data: unknown; error: unknown };
type Llamada = { tipo: "funcion" | "rpc"; nombre: string; cuerpo: unknown };

/** Un Supabase de mentira: sin red. Cada llamada responde lo que diga `responder`. */
function falso(responder: (llamada: Llamada) => Respuesta | Promise<Respuesta>) {
  const llamadas: Llamada[] = [];
  const supabase = {
    functions: {
      invoke: async (nombre: string, opciones: { body: unknown }) => {
        const llamada: Llamada = { tipo: "funcion", nombre, cuerpo: opciones.body };
        llamadas.push(llamada);
        return responder(llamada);
      },
    },
    rpc: async (nombre: string, args: unknown) => {
      const llamada: Llamada = { tipo: "rpc", nombre, cuerpo: args };
      llamadas.push(llamada);
      return responder(llamada);
    },
  };
  return { cliente: crearClientePagos(supabase as unknown as SupabaseClient<Database>), llamadas };
}

const json = (cuerpo: unknown, status: number) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json" } });

const errorDePostgrest = (code: string, hint: string | null) =>
  new PostgrestError({ message: "texto de postgres sintetico", details: "", hint: hint ?? "", code });

test("cliente: traduce errores de funciones y de rpc", async () => {
  // FunctionsHttpError con cuerpo {ok:false,error:'pagos_apagados'} -> ese hint.
  {
    const { cliente } = falso(() => ({ data: null, error: new FunctionsHttpError(json({ ok: false, error: "pagos_apagados" }, 503)) }));
    assert.deepEqual(await cliente.crearOrden(VENTA), { ok: false, error: "pagos_apagados" });
  }
  // Un hint que no es del contrato no pasa: error_interno.
  {
    const { cliente } = falso(() => ({ data: null, error: new FunctionsHttpError(json({ ok: false, error: "No such payment_intent: pi_x" }, 400)) }));
    assert.deepEqual(await cliente.sincronizar(ORDEN), { ok: false, error: "error_interno" });
  }
  // El 401 del gateway (verify_jwt) no trae nuestra forma: sesion vencida.
  {
    const { cliente } = falso(() => ({ data: null, error: new FunctionsHttpError(json({ code: 401, message: "Invalid JWT" }, 401)) }));
    assert.deepEqual(await cliente.estadoAlta(), { ok: false, error: "sesion_invalida" });
  }
  // Un 500 con cuerpo que no es JSON.
  {
    const { cliente } = falso(() => ({ data: null, error: new FunctionsHttpError(new Response("<html>", { status: 500 })) }));
    assert.deepEqual(await cliente.iniciarAlta(), { ok: false, error: "error_interno" });
  }
  // Error de red y relay -> error_interno.
  for (const error of [new FunctionsFetchError(new TypeError("Failed to fetch")), new FunctionsRelayError({})]) {
    const { cliente } = falso(() => ({ data: null, error }));
    assert.deepEqual(await cliente.prepararPago(ORDEN), { ok: false, error: "error_interno" });
  }
  // Si invoke lanza, el cliente no.
  {
    const { cliente } = falso(() => {
      throw new Error("inesperado");
    });
    assert.deepEqual(await cliente.cancelar(ORDEN), { ok: false, error: "error_interno" });
    assert.deepEqual(await cliente.puedeOfrecer(VENTA), { ok: false, error: "error_interno" });
  }
  // PostgrestError con hint 'tope_semanal_vendedor' -> ese hint.
  {
    const { cliente } = falso(() => ({ data: null, error: errorDePostgrest("PT409", "tope_semanal_vendedor") }));
    assert.deepEqual(await cliente.revelarCodigo(ORDEN), { ok: false, error: "tope_semanal_vendedor" });
  }
  // Sin hint (un 42501 de privilegios) o con texto libre: error_interno.
  for (const error of [errorDePostgrest("42501", null), errorDePostgrest("P0001", "permission denied for column x")]) {
    const { cliente } = falso(() => ({ data: null, error }));
    assert.deepEqual(await cliente.responderReclamo(RECLAMO, "Respuesta sintetica"), { ok: false, error: "error_interno" });
  }
  // Error de red de PostgREST (sin code ni hint).
  {
    const { cliente } = falso(() => ({ data: null, error: { message: "TypeError: Failed to fetch", details: "", hint: "", code: "" } }));
    assert.deepEqual(await cliente.puedeOfrecer(VENTA), { ok: false, error: "error_interno" });
  }
  // codigo_incorrecto conserva datos.intentosRestantes.
  {
    const datos = { intentosRestantes: 3, bloqueadoHasta: null, congelado: false };
    const { cliente } = falso(() => ({
      data: null,
      error: new FunctionsHttpError(json({ ok: false, error: "codigo_incorrecto", datos }, 409)),
    }));
    const resultado = await cliente.entregar(ORDEN, "123456");
    assert.deepEqual(resultado, { ok: false, error: "codigo_incorrecto", datos });
    assert.equal(resultado.ok === false && resultado.datos?.intentosRestantes, 3);
  }
});

test("cliente: manda el cuerpo del contrato y valida la respuesta", async () => {
  const { cliente, llamadas } = falso((llamada) => {
    if (llamada.tipo === "rpc") {
      if (llamada.nombre === "pagos_puede_ofrecer") return { data: true, error: null };
      if (llamada.nombre === "revelar_codigo_entrega") {
        return { data: { codigo: "048213", vence_at: "2026-12-10T13:00:00+00:00", revelaciones_restantes: 9 }, error: null };
      }
      if (llamada.nombre === "abrir_reclamo_orden") return { data: RECLAMO, error: null };
      return { data: null, error: null };
    }
    const cuerpo = llamada.cuerpo as Record<string, unknown>;
    if (llamada.nombre === "pagos-reserva" && cuerpo.accion === "crear") {
      return { data: { ok: true, datos: { ordenId: ORDEN, estado: "pendiente_pago", repetida: false } }, error: null };
    }
    if (llamada.nombre === "pagos-reserva" && cuerpo.accion === "pagar") {
      return { data: { ok: true, datos: { clientSecret: "secreto_sintetico", llavePublicable: "pk_sintetica", cuentaConectada: "acct_sintetica", monto: 15000 } }, error: null };
    }
    if (llamada.nombre === "pagos-alta-vendedor" && cuerpo.accion === "estado") {
      return { data: { ok: true, datos: { estado: null, puedeCobrar: false, habilitado: true } }, error: null };
    }
    if (llamada.nombre === "pagos-entrega") return { data: { ok: true, datos: { estado: "cobrada" } }, error: null };
    if (llamada.nombre === "pagos-cancelar") return { data: { ok: true, datos: { estado: "cancelada" } }, error: null };
    // Una respuesta con forma inesperada.
    return { data: { ok: true, datos: { url: 42 } }, error: null };
  });

  assert.deepEqual(await cliente.crearOrden(VENTA), { ok: true, datos: { ordenId: ORDEN, estado: "pendiente_pago", repetida: false } });
  assert.deepEqual(await cliente.prepararPago(ORDEN), {
    ok: true,
    datos: { clientSecret: "secreto_sintetico", llavePublicable: "pk_sintetica", cuentaConectada: "acct_sintetica", monto: 15000 },
  });
  assert.deepEqual(await cliente.estadoAlta(), { ok: true, datos: { estado: null, puedeCobrar: false, habilitado: true } });
  assert.deepEqual(await cliente.entregar(ORDEN, "048213"), { ok: true, datos: { estado: "cobrada" } });
  assert.deepEqual(await cliente.cancelar(ORDEN, "no_se_presento"), { ok: true, datos: { estado: "cancelada" } });
  assert.deepEqual(await cliente.cancelar(ORDEN), { ok: true, datos: { estado: "cancelada" } });
  assert.deepEqual(await cliente.iniciarAlta(), { ok: false, error: "error_interno" }, "url que no es texto");
  assert.deepEqual(await cliente.puedeOfrecer(VENTA), { ok: true, datos: true });
  assert.deepEqual(await cliente.revelarCodigo(ORDEN), {
    ok: true,
    datos: { codigo: "048213", vence_at: "2026-12-10T13:00:00+00:00", revelaciones_restantes: 9 },
  });
  assert.deepEqual(
    await cliente.abrirReclamo({ ordenId: ORDEN, motivo: "no_recibido", descripcion: "Descripcion sintetica", evidencia: [] }),
    { ok: true, datos: { reclamoId: RECLAMO } },
  );
  assert.deepEqual(await cliente.responderReclamo(RECLAMO, "Respuesta sintetica"), { ok: true, datos: null });

  assert.deepEqual(
    llamadas.map(({ tipo, nombre, cuerpo }) => [tipo, nombre, cuerpo]),
    [
      ["funcion", "pagos-reserva", { accion: "crear", saleId: VENTA }],
      ["funcion", "pagos-reserva", { accion: "pagar", ordenId: ORDEN }],
      ["funcion", "pagos-alta-vendedor", { accion: "estado" }],
      ["funcion", "pagos-entrega", { ordenId: ORDEN, codigo: "048213" }],
      ["funcion", "pagos-cancelar", { ordenId: ORDEN, motivo: "no_se_presento" }],
      ["funcion", "pagos-cancelar", { ordenId: ORDEN }],
      ["funcion", "pagos-alta-vendedor", { accion: "iniciar" }],
      ["rpc", "pagos_puede_ofrecer", { p_sale_id: VENTA }],
      ["rpc", "revelar_codigo_entrega", { p_orden_id: ORDEN }],
      ["rpc", "abrir_reclamo_orden", { p_orden_id: ORDEN, p_motivo: "no_recibido", p_descripcion: "Descripcion sintetica", p_evidencia: [] }],
      ["rpc", "responder_reclamo_orden", { p_reclamo_id: RECLAMO, p_respuesta: "Respuesta sintetica" }],
    ],
  );
});

test("cliente: una respuesta ok:false con status 200 o un codigo mal formado no pasan como exito", async () => {
  const { cliente } = falso((llamada) =>
    llamada.tipo === "rpc"
      ? { data: { codigo: "12345", vence_at: "2026-12-10T13:00:00+00:00", revelaciones_restantes: 9 }, error: null }
      : { data: { ok: false, error: "pagos_apagados" }, error: null },
  );
  assert.deepEqual(await cliente.crearOrden(VENTA), { ok: false, error: "error_interno" });
  assert.deepEqual(await cliente.revelarCodigo(ORDEN), { ok: false, error: "error_interno" });
});
