// Pruebas de pagos-trabajador con proveedor y RPC falsos. Usan node:test, asi
// corren con `deno test` y con `pnpm exec tsx --test`.
import assert from "node:assert/strict";
import { test } from "node:test";

import { compararPagos } from "../_shared/pagos/comparar-pagos.ts";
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
import type { ContracargoNormalizado, EventoNormalizado } from "../_shared/pagos/tipos.ts";
import { crearManejadorTrabajador } from "./handler.ts";

/** Marcador de prueba, no es un secreto. */
const SECRETO = "secreto-de-prueba-del-trabajador-FALSO";
const CUENTA = "acct_falso_vendedor";
const PAGO = "pi_falso_apartado";
/** Una orden por vencer que ya tiene pago: el banco aparto y el aviso no llego. */
const SIN_AVISO = { orden_id: UUID_ORDEN, proveedor: "falso", cuenta_externa_id: CUENTA, pago_externo_id: "pi_falso_sin_aviso" };

function eventoCuenta(n: number) {
  return { id: `50000000-0000-4000-8000-00000000000${n}`, proveedor: "falso", tipo: "cuenta.actualizada",
    cuenta_externa_id: CUENTA, objeto_id: CUENTA, contracargo_id: null };
}

function escenario(o: {
  eventos?: number;
  porVencer?: Array<typeof SIN_AVISO>;
  servicio?: Record<string, RespuestaRpcFalsa>;
  presupuestoMs?: number;
} = {}) {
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
      pagos_por_vencer: (a) => {
        assert.equal(a.p_limite, 100);
        return o.porVencer ?? [];
      },
      vencer_ordenes: () => ({ expiradas: 1, canceladas: 1, alertas: [{ alerta: "captura_atascada", orden_id: UUID_ORDEN, texto: "x" }] }),
      pagos_tomar_operaciones: (a) => {
        assert.equal(a.p_limite, 20);
        return [{ operacion_id: UUID_OPERACION, tipo: "anular" }];
      },
      ...respuestasDeOperacion(op),
      pagos_purgar_eventos: () => 0,
      pagos_registrar_latido: () => null,
      pagos_tomar_comparaciones: () => [],
      ...(o.servicio ?? {}),
    },
  });
  base.proveedor.fijarCuenta(CUENTA, { estado: "activa", puedeCobrar: true });
  base.proveedor.fijarPago(PAGO, { estado: "requiere_captura", capturable: 25000 });
  base.proveedor.fijarPago(SIN_AVISO.pago_externo_id, { estado: "requiere_captura", capturable: 25000, tresDS: "authenticated" });
  const deps = { ...base, ahora: () => reloj, presupuestoMs: o.presupuestoMs ?? 20000, presupuestoCompararMs: 8000 };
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

test("trabajador: eventos, relectura, vencer, operaciones, purga y latido en ese orden", async () => {
  const { deps, op } = escenario();
  deps.config.habilitado = false; // sigue apagado
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { eventos: 1, operaciones: 1, vencidas: 2, comparadas: 0 } } });
  assert.deepEqual(deps.servicio.nombres(), [
    "pagos_tomar_eventos",
    "aplicar_evento_pago",
    "pagos_marcar_evento",
    "pagos_por_vencer",
    "vencer_ordenes",
    "pagos_tomar_operaciones",
    "pagos_datos_operacion",
    "registrar_resultado_operacion",
    "pagos_purgar_eventos",
    "pagos_registrar_latido",
    "pagos_tomar_comparaciones",
  ]);
  assert.equal((deps.servicio.llamadas[1]!.args.p_evento as { eventoId?: string }).eventoId, eventoCuenta(1).id);
  assert.equal(op.estado, "ok");
  assert.deepEqual(deps.proveedor.llamadas.filter((l) => l.metodo === "anular"), [{ metodo: "anular", clave: UUID_OPERACION, pagoId: PAGO }]);
  // La alerta de vencer_ordenes va a Sentry solo con ids internos.
  assert.deepEqual(deps.avisos, [["captura_atascada", { orden_id: UUID_ORDEN }]]);
  assert.deepEqual(deps.servicio.llamadas.at(-2)!.args, { p_detalle: { eventos: 1, operaciones: 1, vencidas: 2 } });
});

test("trabajador: antes de vencer pregunta como va el pago de las que ya tienen uno", async () => {
  const { deps } = escenario({
    eventos: 0,
    porVencer: [SIN_AVISO],
    servicio: {
      aplicar_evento_pago: () => ({ aplicado: true, motivo: null, orden_id: UUID_ORDEN, estado: "en_disputa", alerta: "fuera_de_banda" }),
      vencer_ordenes: () => ({ expiradas: 0, canceladas: 0, alertas: [] }),
    },
  });
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } })));
  assert.equal(r.status, 200);
  assert.deepEqual(deps.servicio.nombres().slice(0, 4), ["pagos_tomar_eventos", "pagos_por_vencer", "aplicar_evento_pago", "vencer_ordenes"]);
  // Lo mismo que aplica `sincronizar`, sin eventoId: es una relectura, no una fila del buzon.
  assert.deepEqual(deps.servicio.llamadas[2]!.args, {
    p_evento: {
      tipo: "pago.sincronizado",
      proveedor: "falso",
      cuentaExternaId: CUENTA,
      pagoExternoId: SIN_AVISO.pago_externo_id,
      pago: deps.proveedor.pago(SIN_AVISO.pago_externo_id),
      contracargo: null,
      cuenta: null,
    },
  });
  assert.deepEqual(deps.avisos, [["fuera_de_banda", { orden_id: UUID_ORDEN }]]);
});

test("trabajador: con mas de 20 vencidas a la vez, ninguna vence sin que se pregunte por su pago", async () => {
  const casos = [
    { vencidas: 21, msPorPregunta: 0 },
    // El banco tarda y el presupuesto alcanza para 25: primero las que van a vencer en esta pasada.
    { vencidas: 30, msPorPregunta: 800 },
  ];
  for (const { vencidas, msPorPregunta } of casos) {
    // De la de plazo mas viejo a la mas nueva. El banco aparto el monto de la primera y su aviso no llego.
    const pagos = Array.from({ length: vencidas }, (_, i) => `pi_falso_vencida_${i}`);
    const apartado = pagos[0]!;
    let sinPagar = pagos;
    let vencieron: string[] = [];
    let avanzar = (_ms: number) => {};
    const { deps, avanzar: a } = escenario({
      eventos: 0,
      servicio: {
        // Como en la base: lista primero la de plazo mas nuevo...
        pagos_por_vencer: ({ p_limite }) => [...sinPagar].reverse().slice(0, Number(p_limite))
          .map((pago_externo_id) => ({ ...SIN_AVISO, pago_externo_id })),
        aplicar_evento_pago: ({ p_evento }) => {
          const { pagoExternoId, pago } = p_evento as EventoNormalizado;
          if (pago?.estado === "requiere_captura") sinPagar = sinPagar.filter((p) => p !== pagoExternoId);
          avanzar(msPorPregunta);
          return { aplicado: true, motivo: null, orden_id: UUID_ORDEN, estado: null, alerta: null };
        },
        // ...y vence las 20 de plazo mas viejo.
        vencer_ordenes: () => {
          vencieron = sinPagar.slice(0, 20);
          return { expiradas: vencieron.length, canceladas: 0, alertas: [] };
        },
      },
    });
    avanzar = a;
    for (const p of pagos) {
      deps.proveedor.fijarPago(p, p === apartado
        ? { estado: "requiere_captura", capturable: 25000, tresDS: "authenticated" }
        : { estado: "requiere_pago" });
    }
    const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } })));
    assert.equal(r.status, 200);
    const preguntadas = deps.proveedor.llamadas.filter((l) => l.metodo === "consultarPago").map((l) => l.pagoId);
    assert.deepEqual(vencieron.filter((p) => !preguntadas.includes(p)), [], `vencieron sin preguntar, con ${vencidas}`);
    assert.equal(vencieron.length, 20);
    assert.ok(!vencieron.includes(apartado), `vencio la que el banco si aparto, con ${vencidas}`);
  }
});

test("trabajador: la que no se puede preguntar no detiene a las demas ni al vencimiento", async () => {
  const { deps } = escenario({
    eventos: 0,
    // La de plazo mas viejo va al final de la lista y es la primera que se pregunta.
    porVencer: [
      SIN_AVISO,
      { ...SIN_AVISO, proveedor: "stripe", pago_externo_id: "pi_de_otro_proveedor" },
      { ...SIN_AVISO, pago_externo_id: "pi_falso_que_no_contesta" },
    ],
  });
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } })));
  assert.equal(r.status, 200);
  assert.deepEqual(
    deps.proveedor.llamadas.filter((l) => l.metodo === "consultarPago").map((l) => l.pagoId),
    ["pi_falso_que_no_contesta", SIN_AVISO.pago_externo_id],
    "la de otro proveedor no se toca con este",
  );
  const nombres = deps.servicio.nombres();
  assert.equal(nombres.filter((n) => n === "aplicar_evento_pago").length, 1);
  assert.ok(nombres.includes("vencer_ordenes"));
  assert.ok(nombres.includes("pagos_registrar_latido"));
});

test("trabajador: si la lista de las que van a vencer falla, lo demas sigue y no hay latido", async () => {
  const { deps, op } = escenario({ servicio: { pagos_por_vencer: () => { throw new ErrorPagos("error_interno", 500); } } });
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } })));
  assert.deepEqual(r, { status: 500, cuerpo: { ok: false, error: "error_interno" } });
  assert.ok(deps.servicio.nombres().includes("vencer_ordenes"));
  assert.equal(op.estado, "ok");
  assert.equal(deps.servicio.nombres().at(-1), "pagos_purgar_eventos");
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
    porVencer: [SIN_AVISO],
    servicio: {
      aplicar_evento_pago: () => {
        avanzar(12000);
        return { aplicado: true, motivo: null, orden_id: null, estado: null, alerta: null };
      },
    },
  });
  avanzar = a;
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } })));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { eventos: 2, operaciones: 0, vencidas: 2, comparadas: 0 } } });
  const nombres = deps.servicio.nombres();
  assert.equal(nombres.filter((n) => n === "aplicar_evento_pago").length, 2);
  // vencer, purga y latido siguen; no se pregunta por mas pagos ni se toman operaciones.
  assert.ok(!nombres.includes("pagos_por_vencer"));
  assert.ok(nombres.includes("vencer_ordenes"));
  assert.ok(!nombres.includes("pagos_tomar_operaciones"));
  // La comparacion de cada dia tiene su propio tiempo: no depende de lo que se gasto aqui.
  assert.deepEqual(nombres.slice(-3), ["pagos_purgar_eventos", "pagos_registrar_latido", "pagos_tomar_comparaciones"]);
  assert.equal(op.estado, "pendiente");
});

test("trabajador: deja de preguntar al pasar el presupuesto, y vencer sigue", async () => {
  let avanzar = (_ms: number) => {};
  const { deps, avanzar: a } = escenario({
    eventos: 0,
    porVencer: [SIN_AVISO, SIN_AVISO],
    servicio: {
      aplicar_evento_pago: () => {
        avanzar(21000);
        return { aplicado: true, motivo: null, orden_id: UUID_ORDEN, estado: "autorizada", alerta: null };
      },
    },
  });
  avanzar = a;
  await crearManejadorTrabajador(deps)(peticion({}, { cabeceras: { authorization: `Bearer ${SECRETO}` } }));
  const nombres = deps.servicio.nombres();
  assert.equal(nombres.filter((n) => n === "aplicar_evento_pago").length, 1);
  assert.ok(nombres.includes("vencer_ordenes"));
});

// ---------------------------------------------------------------- La comparacion de cada dia

const AUTORIZACION = { cabeceras: { authorization: `Bearer ${SECRETO}` } };
const disputa = (id: string, estado: ContracargoNormalizado["estado"]): ContracargoNormalizado =>
  ({ id, monto: 25000, motivo: "fraudulent", estado, fechaLimite: null });
/** El tipo, el pago y la disputa de cada evento que se aplico. */
const aplicados = (llamadas: ReadonlyArray<{ funcion: string; args: Record<string, unknown> }>) =>
  llamadas.filter((l) => l.funcion === "aplicar_evento_pago").map((l) => l.args.p_evento as EventoNormalizado)
    .map((e) => [e.pagoExternoId, e.tipo, e.contracargo?.id ?? null, "eventoId" in e]);

/** `cuantas` ordenes por comparar, ya cobradas, que la base da de `p_limite` en `p_limite` y una sola vez. */
function porComparar(
  cuantas: number,
  servicio: Record<string, RespuestaRpcFalsa> = {},
  distintas: Record<number, Partial<typeof SIN_AVISO>> = {},
) {
  const ordenes = Array.from({ length: cuantas }, (_, i) => ({
    orden_id: `orden-${i}`, proveedor: "falso", cuenta_externa_id: CUENTA, pago_externo_id: `pi_falso_cobrado_${i}`,
    ...distintas[i],
  }));
  const faltan = [...ordenes];
  const e = escenario({
    eventos: 0,
    servicio: {
      vencer_ordenes: () => ({ expiradas: 0, canceladas: 0, alertas: [] }),
      pagos_tomar_operaciones: () => [],
      pagos_tomar_comparaciones: ({ p_limite }) => faltan.splice(0, Number(p_limite)),
      pagos_anotar_comparacion: () => null,
      ...servicio,
    },
  });
  for (const { pago_externo_id } of ordenes) e.deps.proveedor.fijarPago(pago_externo_id, { estado: "capturado", capturado: 25000 });
  const anotadas = () => e.deps.servicio.llamadas.filter((l) => l.funcion === "pagos_anotar_comparacion").map((l) => l.args);
  return { ...e, ordenes, anotadas };
}

test("comparar: relee el pago y sus disputas, los aplica como avisos sin fila del buzon y anota lo leido", async () => {
  const { deps, ordenes, anotadas } = porComparar(2, {
    aplicar_evento_pago: ({ p_evento }) => {
      const { contracargo } = p_evento as EventoNormalizado;
      return { aplicado: true, motivo: null, orden_id: "orden-0", estado: "en_disputa", alerta: contracargo ? "contracargo" : null };
    },
    pagos_anotar_comparacion: ({ p_orden_id }) => (p_orden_id === "orden-1" ? "inconsistencia" : null),
  });
  const [cobrado, suelto] = ordenes.map((o) => o.pago_externo_id) as [string, string];
  deps.proveedor.fijarPago(cobrado, { reembolsado: 5000 });
  deps.proveedor.fijarContracargo("dp_ganada", disputa("dp_ganada", "ganado"), cobrado);
  deps.proveedor.fijarContracargo("dp_abierta", disputa("dp_abierta", "abierto"), cobrado);
  deps.proveedor.fijarContracargo("dp_de_otro_pago", disputa("dp_de_otro_pago", "perdido"), "pi_falso_de_otro");
  deps.proveedor.fijarPago(suelto, { estado: "anulado", capturado: 0 });
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, AUTORIZACION)));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { eventos: 0, operaciones: 0, vencidas: 0, comparadas: 2 } } });
  const eventos = aplicados(deps.servicio.llamadas);
  assert.deepEqual(eventos.filter(([pago]) => pago === cobrado), [
    [cobrado, "pago.sincronizado", null, false],
    [cobrado, "contracargo.cerrado", "dp_ganada", false],
    [cobrado, "contracargo.abierto", "dp_abierta", false],
  ]);
  assert.deepEqual(eventos.filter(([pago]) => pago === suelto), [[suelto, "pago.sincronizado", null, false]]);
  // Sin cobro no hay disputas que pedir.
  assert.deepEqual(deps.proveedor.llamadas.filter((l) => l.metodo === "listarContracargos").map((l) => l.pagoId), [cobrado]);
  const porOrden = new Map(anotadas().map((a) => [a.p_orden_id, a]));
  assert.deepEqual(porOrden.get("orden-0"), {
    p_orden_id: "orden-0",
    p_pago: deps.proveedor.pago(cobrado),
    p_contracargos: [disputa("dp_ganada", "ganado"), disputa("dp_abierta", "abierto")],
  });
  assert.deepEqual(porOrden.get("orden-1"), { p_orden_id: "orden-1", p_pago: deps.proveedor.pago(suelto), p_contracargos: [] });
  // Lo que se aplico y lo que no cuadro van a Sentry, solo con ids internos.
  assert.deepEqual([...deps.avisos].sort(), [
    ["contracargo", { orden_id: "orden-0" }], ["contracargo", { orden_id: "orden-0" }], ["inconsistencia", { orden_id: "orden-1" }],
  ]);
});

test("comparar: la que falla no detiene a las demas, no queda anotada y no tumba la pasada", async () => {
  const { deps, anotadas } = porComparar(6, {
    // La 2 falla al aplicar.
    aplicar_evento_pago: ({ p_evento }) => {
      if ((p_evento as EventoNormalizado).pagoExternoId === "pi_falso_cobrado_2") throw new ErrorPagos("error_interno", 500);
      return { aplicado: false, motivo: "repetido", orden_id: null, estado: null, alerta: null };
    },
    // La 0 es de otro proveedor y la 1 no se puede leer.
  }, { 0: { proveedor: "stripe" }, 1: { pago_externo_id: "pi_falso_que_no_contesta" } });
  deps.proveedor.programar("consultarPago", "desconocido");
  // De la 3, la primera que llega a pedirlas, no se pueden leer las disputas.
  deps.proveedor.programar("listarContracargos", "desconocido");
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, AUTORIZACION)));
  assert.equal(r.status, 200);
  assert.equal(r.cuerpo.datos.comparadas, 2);
  assert.deepEqual(anotadas().map((a) => a.p_orden_id), ["orden-4", "orden-5"]);
  assert.ok(deps.servicio.nombres().includes("pagos_registrar_latido"));
});

test("comparar: cada orden que falla deja una linea con su id y el codigo, y nada del pago", async () => {
  const { deps } = porComparar(4, {
    aplicar_evento_pago: () => ({ alerta: null, estado: null }),
    pagos_anotar_comparacion: ({ p_orden_id }) => {
      if (p_orden_id === "orden-1") throw new ErrorPagos("evento_invalido", 422);
      if (p_orden_id === "orden-3") throw new TypeError("algo de pi_falso_cobrado_3");
      return null;
    },
  });
  // La 0 no se puede leer; la 1 y la 3 fallan en la base.
  deps.proveedor.programar("consultarPago", "desconocido");
  const lineas: string[] = [];
  const base = { rpc: deps.servicio, proveedor: deps.proveedor, avisar: deps.avisar };
  assert.equal(await compararPagos(base, () => true, (linea) => lineas.push(linea)), 1);
  assert.deepEqual(lineas.map((linea) => JSON.parse(linea)), [
    { evento: "pagos.comparacion", orden_id: "orden-0", codigo: "proveedor_no_disponible" },
    { evento: "pagos.comparacion", orden_id: "orden-1", codigo: "evento_invalido" },
    { evento: "pagos.comparacion", orden_id: "orden-3", codigo: "error_interno" },
  ]);
});

test("comparar: la cuenta que ya no da acceso se anota aparte, y dice si la llave sirvio con otra cuenta", async () => {
  const anota = async (sinAcceso: string[], servicio: Record<string, RespuestaRpcFalsa> = {}) => {
    const { deps, anotadas } = porComparar(6, {
      aplicar_evento_pago: () => ({ alerta: null, estado: null }), pagos_anotar_sin_acceso: () => null, ...servicio,
    }, { 0: { cuenta_externa_id: "acct_falso_1" }, 5: { cuenta_externa_id: "acct_falso_2" } });
    for (const cuenta of sinAcceso) deps.proveedor.fijarAcceso(cuenta, false);
    const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, AUTORIZACION)));
    assert.equal(r.status, 200);
    return [r.cuerpo.datos.comparadas, anotadas().length,
      deps.servicio.llamadas.filter((l) => l.funcion === "pagos_anotar_sin_acceso").map((l) => l.args)];
  };
  assert.deepEqual(await anota([]), [6, 6, []]);
  // La otra que contesta llega en la segunda tanda: tambien cuenta.
  assert.deepEqual(await anota(["acct_falso_1", CUENTA]), [1, 1,
    [0, 1, 2, 3, 4].map((i) => ({ p_orden_id: `orden-${i}`, p_llave_sirve: true }))]);
  // Ninguna contesta: puede ser la llave.
  assert.deepEqual(await anota(["acct_falso_1", "acct_falso_2", CUENTA]), [0, 0,
    [0, 1, 2, 3, 4, 5].map((i) => ({ p_orden_id: `orden-${i}`, p_llave_sirve: false }))]);
  // Con la base de antes, todo lo demas sale igual.
  const [comparadas, anotadas] = await anota(["acct_falso_1"], { pagos_anotar_sin_acceso: () => { throw new ErrorPagos("error_interno", 500); } });
  assert.deepEqual([comparadas, anotadas], [5, 5]);
});

test("comparar: a lo mas 20 por pasada, de 4 en 4", async () => {
  const { deps, anotadas } = porComparar(23, { aplicar_evento_pago: () => ({ alerta: null, estado: null }) });
  // Cuantas se leen al mismo tiempo.
  let enCurso = 0;
  let masALaVez = 0;
  const { consultarPago } = deps.proveedor;
  deps.proveedor.consultarPago = async (i) => {
    masALaVez = Math.max(masALaVez, ++enCurso);
    await new Promise((listo) => setTimeout(listo, 1));
    enCurso--;
    return consultarPago(i);
  };
  const manejar = crearManejadorTrabajador(deps);
  assert.equal((await leer(await manejar(peticion({}, AUTORIZACION)))).cuerpo.datos.comparadas, 20);
  assert.equal(masALaVez, 4);
  assert.equal((await leer(await manejar(peticion({}, AUTORIZACION)))).cuerpo.datos.comparadas, 3);
  assert.equal(new Set(anotadas().map((a) => a.p_orden_id)).size, 23);
});

test("comparar: tiene su propio tope de tiempo y nunca le quita el suyo a lo demas", async () => {
  let avanzar = (_ms: number) => {};
  // Cada tanda de 4 tarda 5 s: la segunda empieza antes de los 8 s y ya no hay tercera.
  const { deps, avanzar: a } = porComparar(20, {
    aplicar_evento_pago: () => ({ alerta: null, estado: null }),
    // Lo de hoy ya se gasto sus 20 s, y aun asi se compara.
    vencer_ordenes: () => {
      avanzar(21000);
      return { expiradas: 0, canceladas: 0, alertas: [] };
    },
    pagos_anotar_comparacion: ({ p_orden_id }) => {
      if (Number(String(p_orden_id).split("-")[1]) % 4 === 0) avanzar(5000);
      return null;
    },
  });
  avanzar = a;
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, AUTORIZACION)));
  assert.equal(r.cuerpo.datos.comparadas, 8);
  const nombres = deps.servicio.nombres();
  assert.ok(nombres.indexOf("pagos_registrar_latido") < nombres.indexOf("pagos_tomar_comparaciones"), "el latido no la espera");
});

test("comparar: con la base de antes no compara, y todo lo demas sale igual", async () => {
  const { deps, op } = escenario({ servicio: { pagos_tomar_comparaciones: () => { throw new ErrorPagos("error_interno", 500); } } });
  const r = await leer(await crearManejadorTrabajador(deps)(peticion({}, AUTORIZACION)));
  assert.deepEqual(r, { status: 200, cuerpo: { ok: true, datos: { eventos: 1, operaciones: 1, vencidas: 2, comparadas: 0 } } });
  assert.equal(op.estado, "ok");
  assert.equal(deps.servicio.nombres().filter((n) => n === "pagos_tomar_comparaciones").length, 1);
  assert.ok(deps.servicio.nombres().includes("pagos_registrar_latido"));
});
