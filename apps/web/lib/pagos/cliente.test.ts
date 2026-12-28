import assert from "node:assert/strict";
import test from "node:test";
import { createClient, FunctionsFetchError, FunctionsHttpError, FunctionsRelayError, PostgrestError } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { TOPE_ACCION_MS } from "@/lib/auth/con-tope";
import { crearClientePagos, type ClientePagos } from "./cliente";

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
  // El relay si contesto. Y al cerrojo de la sesion lo rompe otra pestaña, no la red.
  const cerrojo = new DOMException("Lock broken by another request with the 'steal' option.", "AbortError");
  for (const error of [new FunctionsRelayError({}), new FunctionsFetchError(cerrojo)]) {
    const { cliente } = falso(() => ({ data: null, error }));
    assert.deepEqual(await cliente.prepararPago(ORDEN), { ok: false, error: "error_interno" });
  }
  {
    const { cliente } = falso(() => ({ data: null, error: { message: `AbortError: ${cerrojo.message}`, details: "", hint: "", code: "" } }));
    assert.deepEqual(await cliente.puedeOfrecer(VENTA), { ok: false, error: "error_interno" });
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

/** Deja correr las promesas pendientes sin mover el reloj de la prueba. */
const vuelta = () => new Promise<void>((listo) => setImmediate(listo));

const reclamo = { ordenId: ORDEN, motivo: "no_recibido" as const, descripcion: "Descripcion sintetica", evidencia: [] };
/** Todas las llamadas, y si piden un cambio: de esas no se puede afirmar que no se hicieron. */
const LLAMADAS: Array<{ nombre: keyof ClientePagos; llamar: (cliente: ClientePagos) => Promise<unknown>; cambia: boolean }> = [
  { nombre: "crearOrden", llamar: (c) => c.crearOrden(VENTA), cambia: true },
  { nombre: "entregar", llamar: (c) => c.entregar(ORDEN, "048213"), cambia: true },
  { nombre: "cancelar", llamar: (c) => c.cancelar(ORDEN), cambia: true },
  { nombre: "abrirReclamo", llamar: (c) => c.abrirReclamo(reclamo), cambia: true },
  { nombre: "responderReclamo", llamar: (c) => c.responderReclamo(RECLAMO, "Respuesta sintetica"), cambia: true },
  // Lo que solo trae algo para la pantalla: basta con volver a pedirlo.
  { nombre: "prepararPago", llamar: (c) => c.prepararPago(ORDEN), cambia: false },
  { nombre: "sincronizar", llamar: (c) => c.sincronizar(ORDEN), cambia: false },
  { nombre: "iniciarAlta", llamar: (c) => c.iniciarAlta(), cambia: false },
  { nombre: "estadoAlta", llamar: (c) => c.estadoAlta(), cambia: false },
  { nombre: "revelarCodigo", llamar: (c) => c.revelarCodigo(ORDEN), cambia: false },
  { nombre: "puedeOfrecer", llamar: (c) => c.puedeOfrecer(VENTA), cambia: false },
];

test("cliente: ninguna llamada se queda sin estas pruebas", () => {
  const { cliente } = falso(() => ({ data: null, error: null }));
  assert.deepEqual(LLAMADAS.map(({ nombre }) => nombre).sort(), Object.keys(cliente).sort());
});

/** Un servidor que nunca contesta: que dice cada llamada justo antes y justo al vencer el plazo. */
async function alVencer(t: test.TestContext, esperado: (cambia: boolean) => string) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cliente } = falso(() => new Promise<never>(() => {}));
  for (const { nombre, llamar, cambia } of LLAMADAS) {
    let resultado: unknown = "esperando";
    void llamar(cliente).then((r) => { resultado = r; });
    t.mock.timers.tick(TOPE_ACCION_MS - 1);
    await vuelta();
    assert.equal(resultado, "esperando", nombre);
    t.mock.timers.tick(1);
    await vuelta();
    assert.deepEqual(resultado, { ok: false, error: esperado(cambia) }, nombre);
  }
}

test("cliente: sin respuesta en 20 segundos contesta, y de lo que cambia algo dice que no se sabe", (t) =>
  alVencer(t, (cambia) => (cambia ? "sin_respuesta" : "error_interno")));

const siSeCorta = (cambia: boolean) => (cambia ? "sin_conexion_en_duda" : "sin_conexion");

test("cliente: si vence el plazo y el telefono no tiene red, es la conexion", (t) => {
  const antes = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  t.after(() => {
    if (antes) Object.defineProperty(globalThis, "navigator", antes);
    else Reflect.deleteProperty(globalThis, "navigator");
  });
  return alVencer(t, siSeCorta);
});

/** supabase-js de verdad: se prueba tal como cuenta el lo que pasa con la red. */
const conRed = (contestar: () => Response) =>
  crearClientePagos(
    createClient<Database>("https://supabase-falso.invalid", "anon-de-prueba", {
      global: { fetch: async () => contestar() },
      auth: { persistSession: false, autoRefreshToken: false },
    }),
  );

const JSON_DE_FUNCION = { "Content-Type": "application/json" };
/** Una respuesta que empieza a llegar y se corta. */
const aMedias = (status: number) => () => {
  const cuerpo = new ReadableStream<Uint8Array>({
    start: (salida) => salida.enqueue(new TextEncoder().encode('{"ok":')),
    pull: (salida) => salida.error(new TypeError("network error")),
  });
  return new Response(cuerpo, { status, headers: JSON_DE_FUNCION });
};
const noLlega = (mensaje: string) => () => {
  throw new TypeError(mensaje);
};

const CORTES: Array<[caso: string, contestar: () => Response]> = [
  ["la peticion no llega", noLlega("Failed to fetch")],
  ["no llega, y el iPhone lo dice en su idioma", noLlega("La conexión a Internet parece estar desactivada.")],
  ["la respuesta se corta a la mitad", aMedias(200)],
  ["un rechazo se corta a la mitad", aMedias(409)],
];
for (const [caso, contestar] of CORTES) {
  test(`cliente: ${caso}: es la conexion, y de un cambio no se sabe si se hizo`, async () => {
    for (const { nombre, llamar, cambia } of LLAMADAS) {
      assert.deepEqual(await llamar(conRed(contestar)), { ok: false, error: siSeCorta(cambia) }, nombre);
    }
  });
}

const CONTESTAN: Array<[caso: string, contestar: () => Response]> = [
  ["un 500", () => new Response('{"message":"boom"}', { status: 500, headers: JSON_DE_FUNCION })],
  ["un 504 sin explicacion", () => new Response("upstream request timeout", { status: 504 })],
  ["un 200 que no es JSON", () => new Response("<html>", { headers: JSON_DE_FUNCION })],
];
for (const [caso, contestar] of CONTESTAN) {
  test(`cliente: ${caso} es del servidor: no se culpa a la conexion`, async () => {
    for (const { nombre, llamar } of LLAMADAS) {
      assert.deepEqual(await llamar(conRed(contestar)), { ok: false, error: "error_interno" }, nombre);
    }
  });
}

test("cliente: el limite cubre tambien un error que llega sin terminar", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cliente } = falso(() => ({ data: null, error: new FunctionsHttpError(new Response(new ReadableStream(), { status: 409 })) }));
  let resultado: unknown = "esperando";
  void cliente.entregar(ORDEN, "048213").then((r) => { resultado = r; });
  await vuelta();
  t.mock.timers.tick(TOPE_ACCION_MS);
  await vuelta();
  assert.deepEqual(resultado, { ok: false, error: "sin_respuesta" });
});
