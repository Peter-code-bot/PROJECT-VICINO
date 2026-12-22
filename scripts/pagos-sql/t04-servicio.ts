/** T-04 (RPC de servicio): cuentas, reserva, aplicar eventos (Reconciliacion), resultado de
 * operaciones, vencimientos y buzon. Todo dentro de sinRastro, como service_role con servicioDentro. */
import assert from "node:assert/strict";
import {
  A, B, C, E, actorDentro, asActor, asService, chat, cuentaPiloto, db, en, forzarOrden, hace, nuevaVenta,
  ordenDentro, rejects, rejectsHint, rolDentro, scalar, servicioDentro, sinRastro, test,
} from "./base";

export const SERVICIO_MIGRACION = "20261217090300_pagos_rpc_servicio.sql";

/** Las RPC de servicio: solo service_role las ejecuta. */
export const RPC_SERVICIO = [
  "pagos_datos_cuenta(uuid)",
  "pagos_registrar_cuenta(uuid,text,text)",
  "pagos_actualizar_cuenta(text,text,text,boolean)",
  "pagos_iniciar_reserva(uuid,uuid)",
  "pagos_registrar_reserva(uuid,text)",
  "pagos_datos_orden(uuid,uuid)",
  "pagos_datos_operacion(uuid)",
  "registrar_resultado_operacion(uuid,text,jsonb,text)",
  "pagos_registrar_evento(text,text,text,text,text,text,boolean)",
  "aplicar_evento_pago(jsonb)",
  "pagos_marcar_evento(uuid,boolean,text)",
  "pagos_tomar_eventos(integer)",
  "pagos_tomar_operaciones(integer)",
  "vencer_ordenes()",
  "pagos_registrar_latido(jsonb)",
  "pagos_purgar_eventos()",
];
export const FUNCIONES_T04 = ["aplicar_evento_pago", "registrar_resultado_operacion", "vencer_ordenes"];

interface Pago {
  estado: string; capturable: number; capturado: number; reembolsado: number;
  tresDS: string | null; captureBefore: string | null; porVencimiento: boolean;
}

/** PagoNormalizado con los valores de una autorizacion buena de $150. */
const pago = (o: Partial<Pago> = {}): Pago => ({
  estado: "requiere_captura", capturable: 15000, capturado: 0, reembolsado: 0,
  tresDS: "authenticated", captureBefore: en(7 * 24), porVencimiento: false, ...o,
});
const CAPTURADO: Partial<Pago> = { estado: "capturado", capturable: 0, capturado: 15000 };

/** EventoNormalizado de la orden (proveedor 'falso', cuenta de B, su pago_externo_id). */
async function evento(tipo: string, orden: string, p: Partial<Pago> | null = {},
  extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return { tipo, proveedor: "falso", cuentaExternaId: "acct_falso_B",
    pagoExternoId: await scalar("SELECT pago_externo_id FROM ordenes_pago WHERE id=$1", [orden]),
    pago: p === null ? null : pago(p), contracargo: null, cuenta: null, ...extra };
}
const aplicar = (ev: unknown): Promise<any> => servicioDentro("SELECT aplicar_evento_pago($1::jsonb)", [JSON.stringify(ev)]);
const resultado = (op: string, r: string, p: Partial<Pago> | null = null, codigo: string | null = null): Promise<any> =>
  servicioDentro("SELECT registrar_resultado_operacion($1,$2,$3::jsonb,$4)", [op, r, p && JSON.stringify(pago(p)), codigo]);

const estadoDe = (o: string): Promise<string> => scalar("SELECT estado FROM ordenes_pago WHERE id=$1", [o]);
const ventaDe = (o: string): Promise<string> => scalar(
  "SELECT s.status::text FROM sale_confirmations s JOIN ordenes_pago o ON o.sale_confirmation_id=s.id WHERE o.id=$1", [o]);
const ops = (o: string, tipo?: string): Promise<any[]> => db.query(
  `SELECT id, tipo, monto, estado, intentos FROM pagos_operaciones WHERE orden_id=$1 AND ($2::text IS NULL OR tipo=$2)
   ORDER BY creada_at, id`, [o, tipo ?? null]).then((r) => r.rows);
const alertas = (tipo: string, orden?: string): Promise<number> => scalar(
  "SELECT count(*)::int FROM pagos_alertas WHERE tipo=$1 AND ($2::uuid IS NULL OR orden_id=$2)", [tipo, orden ?? null]);
const cuentaB = (): Promise<any> => db.query(
  "SELECT estado, suspendida_motivo, puede_cobrar, cuenta_externa_id FROM pagos_cuentas_vendedor WHERE user_id=$1", [B])
  .then((r) => r.rows[0]);
/** Operacion pendiente puesta como dueno, lista para el trabajador. */
const opDe = (o: string, tipo: string, monto = 15000): Promise<string> => scalar(
  "INSERT INTO pagos_operaciones(orden_id, tipo, monto) VALUES ($1,$2,$3) RETURNING id", [o, tipo, monto]);
const verificar = (o: string): Promise<unknown> => db.query(
  "INSERT INTO ordenes_codigo_entrega(orden_id, verificado_at, revelaciones) VALUES ($1, now(), 1)", [o]);

/** Orden cobrada por el camino de siempre: captura propia sobre captura_pendiente. La venta queda completed. */
async function cobrada(venta?: string): Promise<string> {
  const o = await ordenDentro(venta ?? await nuevaVenta(), "captura_pendiente");
  await opDe(o, "capturar");
  await aplicar(await evento("pago.capturado", o, CAPTURADO));
  assert.equal(await estadoDe(o), "cobrada");
  return o;
}

export async function pruebasServicio(): Promise<void> {
  await test("servicio: solo por el canal de servidor", async () => {
    for (const f of ["aplicar_evento_pago('{}')", "vencer_ordenes()", "pagos_tomar_operaciones()"])
      await rejects(() => asActor(A, `SELECT ${f}`), "42501");
    for (const f of RPC_SERVICIO) {
      assert.equal(await scalar("SELECT has_function_privilege('authenticated', $1, 'EXECUTE')", [`public.${f}`]), false, f);
      assert.equal(await scalar("SELECT has_function_privilege('anon', $1, 'EXECUTE')", [`public.${f}`]), false, f);
      assert.equal(await scalar("SELECT has_function_privilege('service_role', $1, 'EXECUTE')", [`public.${f}`]), true, f);
    }
    assert.equal(await scalar("SELECT has_function_privilege('service_role', 'public.pagos_reconciliar_pago(uuid,jsonb,text,uuid)', 'EXECUTE')"), false);
    // El rol service_role sin el claim de servicio no pasa.
    await sinRastro(async () => {
      for (const f of ["vencer_ordenes()", "pagos_purgar_eventos()", "pagos_tomar_eventos(1)"])
        await rejectsHint(() => rolDentro("service_role", {}, `SELECT ${f}`), "42501", "canal_de_servidor");
    });
    assert.equal(await asService("SELECT pagos_datos_cuenta($1)", [C]), null);
  });

  await test("cuentas: registrar una vez y no levantar suspensiones", async () => {
    await sinRastro(async () => {
      const registrar = (u: string, c: string) => servicioDentro("SELECT pagos_registrar_cuenta($1,'falso',$2)", [u, c]);
      const actualizar = (c: string, e: string, p: boolean) =>
        servicioDentro("SELECT pagos_actualizar_cuenta('falso',$1,$2,$3)", [c, e, p]);
      await cuentaPiloto({ cuenta: null, estado: "pendiente", puedeCobrar: false });
      await registrar(B, "acct_b1");
      await registrar(B, "acct_b1");
      assert.equal((await cuentaB()).cuenta_externa_id, "acct_b1");
      await rejectsHint(() => registrar(B, "acct_otra"), "PT409", "cuenta_ya_vinculada");
      await cuentaPiloto({ user: E, cuenta: null, estado: "pendiente" });
      await rejectsHint(() => registrar(E, "acct_b1"), "PT409", "cuenta_en_uso");
      await rejectsHint(() => registrar(C, "acct_c1"), "PT404", "cuenta_no_disponible");
      await cuentaPiloto({ user: E, cuenta: null, habilitado: false });
      await rejectsHint(() => registrar(E, "acct_e1"), "PT404", "cuenta_no_disponible");
      const datos = await servicioDentro("SELECT pagos_datos_cuenta($1)", [B]);
      assert.deepEqual(Object.keys(datos).sort(), ["cuenta_externa_id", "estado", "habilitado_piloto", "id",
        "proveedor", "puede_cobrar", "vinculaciones"]);
      assert.equal(datos.cuenta_externa_id, "acct_b1");
      assert.equal(await servicioDentro("SELECT pagos_datos_cuenta($1)", [C]), null);
      // Actualizar desde el proveedor.
      assert.equal(await actualizar("acct_b1", "activa", true), true);
      assert.equal((await cuentaB()).estado, "activa");
      assert.equal(await actualizar("acct_nadie", "activa", true), false);
      await rejectsHint(() => actualizar("acct_b1", "suspendida", true), "PT422", "evento_invalido");
      for (const fija of ["suspendida", "desconectada"]) {
        await db.query("UPDATE pagos_cuentas_vendedor SET estado=$2, puede_cobrar=false WHERE user_id=$1", [B, fija]);
        assert.equal(await actualizar("acct_b1", "activa", true), true);
        assert.deepEqual([(await cuentaB()).estado, (await cuentaB()).puede_cobrar], [fija, true]);
      }
      // Por evento: cuenta desconocida no se aplica.
      const ev = { tipo: "cuenta.actualizada", proveedor: "falso", pagoExternoId: null, pago: null, contracargo: null,
        cuenta: { estado: "restringida", puedeCobrar: false } };
      assert.deepEqual(await aplicar({ ...ev, cuentaExternaId: "acct_nadie" }),
        { aplicado: false, motivo: "cuenta_no_encontrada", orden_id: null, estado: null, alerta: null });
      await db.query("UPDATE pagos_cuentas_vendedor SET estado='activa' WHERE user_id=$1", [B]);
      assert.equal((await aplicar({ ...ev, cuentaExternaId: "acct_b1" })).aplicado, true);
      assert.deepEqual([(await cuentaB()).estado, (await cuentaB()).puede_cobrar], ["restringida", false]);
    });
  });

  await test("reserva: iniciar y registrar son idempotentes", async () => {
    await sinRastro(async () => {
      const iniciar = (o: string, u: string) => servicioDentro("SELECT pagos_iniciar_reserva($1,$2)", [o, u]);
      const registrar = (op: string, pi: string) => servicioDentro("SELECT pagos_registrar_reserva($1,$2)", [op, pi]);
      const o = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      const r1 = await iniciar(o, A);
      assert.deepEqual({ ...r1, operacion_id: undefined }, { operacion_id: undefined, monto: 15000, comision: 0,
        cuenta_externa_id: "acct_falso_B", pago_externo_id: null, estado_orden: "pendiente_pago" });
      assert.equal((await iniciar(o, A)).operacion_id, r1.operacion_id);
      assert.deepEqual((await ops(o)).map((x) => [x.tipo, x.estado]), [["reservar", "pendiente"]]);
      await rejectsHint(() => iniciar(o, C), "PT404", "orden_no_disponible");
      await rejectsHint(() => iniciar(o, B), "PT404", "orden_no_disponible");
      await registrar(r1.operacion_id, "pi_1");
      assert.equal(await scalar("SELECT pago_externo_id FROM ordenes_pago WHERE id=$1", [o]), "pi_1");
      assert.equal((await ops(o))[0].estado, "ok");
      await registrar(r1.operacion_id, "pi_1");
      await rejectsHint(() => registrar(r1.operacion_id, "pi_2"), "PT409", "pago_ya_registrado");
      const r3 = await iniciar(o, A);
      assert.equal(r3.operacion_id, r1.operacion_id); assert.equal(r3.pago_externo_id, "pi_1");
      await rejectsHint(() => registrar(o, "pi_9"), "PT404", "operacion_no_disponible");
      // Una reserva fallida sin pago externo deja crear otra.
      const o2 = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      const f = await iniciar(o2, A);
      await db.query("UPDATE pagos_operaciones SET estado='fallo', resuelta_at=now() WHERE id=$1", [f.operacion_id]);
      assert.notEqual((await iniciar(o2, A)).operacion_id, f.operacion_id);
      // Estado y cuenta.
      await rejectsHint(async () => iniciar(await ordenDentro(await nuevaVenta(), "autorizada"), A), "PT409", "estado_no_permite");
      const o3 = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      await cuentaPiloto({ estado: "suspendida" });
      await rejectsHint(() => iniciar(o3, A), "PT409", "cobro_suspendido");
      await cuentaPiloto({ cuenta: "acct_otra" });
      await rejectsHint(() => iniciar(o3, A), "PT409", "cobro_suspendido");
      await cuentaPiloto();
      // Lectura para las funciones.
      assert.deepEqual(await servicioDentro("SELECT pagos_datos_orden($1,$2)", [o, B]), { estado: "pendiente_pago",
        proveedor: "falso", cuenta_externa_id: "acct_falso_B", pago_externo_id: "pi_1", monto_autorizado: 15000 });
      await rejectsHint(() => servicioDentro("SELECT pagos_datos_orden($1,$2)", [o, C]), "PT404", "orden_no_disponible");
      const d = await servicioDentro("SELECT pagos_datos_operacion($1)", [r1.operacion_id]);
      assert.deepEqual(Object.keys(d).sort(), ["creada_at", "cuenta_externa_id", "estado", "intentos", "monto",
        "monto_capturado", "monto_reembolsado", "operacion_id", "orden_id", "pago_externo_id", "proveedor", "tipo"]);
      assert.equal(d.orden_id, o); assert.equal(d.pago_externo_id, "pi_1");
      await rejectsHint(() => servicioDentro("SELECT pagos_datos_operacion($1)", [o]), "PT404", "operacion_no_disponible");
    });
  });

  await test("aplicar: autorizacion valida", async () => {
    await sinRastro(async () => {
      const v = await nuevaVenta({ chat });
      const o = await ordenDentro(v, "pendiente_pago", { pago_externo_id: "pi_aut" });
      const cb = en(7 * 24);
      assert.deepEqual(await aplicar(await evento("reserva.autorizada", o, { captureBefore: cb })),
        { aplicado: true, motivo: null, orden_id: o, estado: "autorizada", alerta: null });
      const f = (await db.query(`SELECT autorizada_at = now() AS a, entregar_antes_de = now() + interval '72 hours' AS e,
        vence_autorizacion_at = now() + interval '96 hours' AS v, capture_before = $2::timestamptz AS c
        FROM ordenes_pago WHERE id=$1`, [o, cb])).rows[0];
      assert.deepEqual(f, { a: true, e: true, v: true, c: true });
      assert.equal(await scalar("SELECT count(*)::int FROM messages WHERE sale_confirmation_id=$1 AND message_type='pago_apartado'", [v]), 1);
      assert.deepEqual(await aplicar(await evento("reserva.autorizada", o, { captureBefore: cb })),
        { aplicado: false, motivo: "repetido", orden_id: o, estado: "autorizada", alerta: null });
      assert.deepEqual((await db.query("SELECT de, a, evento FROM ordenes_historial WHERE orden_id=$1 AND a IS NOT NULL", [o])).rows,
        [{ de: "pendiente_pago", a: "autorizada", evento: "reserva.autorizada" }]);
      // capture_before cercano: vence 6 h antes.
      const o2 = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pago_externo_id: "pi_aut2" });
      await aplicar(await evento("reserva.autorizada", o2, { captureBefore: en(48), tresDS: "attempt_acknowledged" }));
      assert.equal(await scalar(`SELECT vence_autorizacion_at = capture_before - interval '6 hours' FROM ordenes_pago WHERE id=$1`, [o2]), true);
    });
  });

  await test("aplicar: monto o 3DS malos cancelan en el acto", async () => {
    await sinRastro(async () => {
      for (const malo of [{ capturable: 1000 }, { tresDS: "failed" }, { tresDS: null }, { capturable: 15001 }]) {
        const o = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pago_externo_id: `pi_${randomTag()}` });
        const r = await aplicar(await evento("reserva.autorizada", o, malo));
        assert.equal(r.estado, "cancelada", JSON.stringify(malo));
        assert.equal(await ventaDe(o), "cancelled");
        assert.equal(await scalar("SELECT s.cancelled_by FROM sale_confirmations s JOIN ordenes_pago o ON o.sale_confirmation_id=s.id WHERE o.id=$1", [o]), null);
        assert.deepEqual((await ops(o)).map((x) => [x.tipo, x.monto, x.estado]), [["anular", 15000, "pendiente"]]);
        const h = (await db.query("SELECT evento, a FROM ordenes_historial WHERE orden_id=$1 ORDER BY id", [o])).rows as any[];
        assert.ok(h.some((x) => x.evento === "reserva.rechazada"));
        assert.ok(!h.some((x) => x.a === "autorizada"));
      }
    });
  });

  await test("aplicar: autorizacion tardia sobre orden expirada crea anular", async () => {
    await sinRastro(async () => {
      for (const estado of ["expirada", "cancelada"]) {
        const o = await ordenDentro(await nuevaVenta(), estado, { pago_externo_id: `pi_${randomTag()}` });
        const r = await aplicar(await evento("reserva.autorizada", o));
        assert.deepEqual([r.aplicado, r.motivo, r.estado], [true, "anulada_tarde", estado]);
        assert.deepEqual((await ops(o)).map((x) => x.tipo), ["anular"]);
        assert.equal((await aplicar(await evento("reserva.autorizada", o))).motivo, "repetido");
        assert.equal((await ops(o)).length, 1);
        assert.equal(await estadoDe(o), estado);
      }
      // Sobre cobrada: inconsistencia, sin tocar la orden.
      const c = await cobrada();
      const r = await aplicar(await evento("pago.sincronizado", c, {}));
      assert.deepEqual([r.estado, r.alerta], ["cobrada", "inconsistencia"]);
    });
  });

  await test("aplicar: otra cuenta o pago desconocido no tocan nada", async () => {
    await sinRastro(async () => {
      const o = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pago_externo_id: "pi_conocido" });
      const nada = { aplicado: false, motivo: "orden_no_encontrada", orden_id: null, estado: null, alerta: null };
      assert.deepEqual(await aplicar(await evento("reserva.autorizada", o, {}, { cuentaExternaId: "acct_otra" })), nada);
      assert.deepEqual(await aplicar(await evento("reserva.autorizada", o, {}, { pagoExternoId: "pi_x" })), nada);
      assert.deepEqual(await aplicar(await evento("reserva.autorizada", o, {}, { proveedor: "stripe" })), nada);
      assert.equal(await estadoDe(o), "pendiente_pago");
      assert.equal((await ops(o)).length, 0);
      await rejectsHint(() => aplicar({}), "PT422", "evento_invalido");
      await rejectsHint(async () => aplicar(await evento("reserva.autorizada", o, null)), "PT422", "evento_invalido");
      await rejectsHint(async () => aplicar(await evento("pago.raro", o)), "PT422", "evento_invalido");
      await rejectsHint(async () => aplicar(await evento("reserva.autorizada", o, { estado: "otro" })), "PT422", "evento_invalido");
      await rejectsHint(async () => aplicar(await evento("reserva.autorizada", o, {}, { pagoExternoId: null })), "PT422", "evento_invalido");
    });
  });

  await test("aplicar: captura propia, repetida y fuera de banda", async () => {
    await sinRastro(async () => {
      const v = await nuevaVenta();
      const o = await ordenDentro(v, "captura_pendiente");
      const op = await opDe(o, "capturar");
      assert.deepEqual(await aplicar(await evento("pago.capturado", o, CAPTURADO)),
        { aplicado: true, motivo: null, orden_id: o, estado: "cobrada", alerta: null });
      assert.equal(await scalar("SELECT estado FROM pagos_operaciones WHERE id=$1", [op]), "ok");
      assert.equal(await scalar("SELECT monto_capturado FROM ordenes_pago WHERE id=$1", [o]), 15000);
      assert.equal(await ventaDe(o), "completed");
      assert.equal((await aplicar(await evento("pago.capturado", o, CAPTURADO))).motivo, "repetido");
      // Fuera de banda desde autorizada: disputa, cuenta suspendida, reembolso y alerta.
      const fb = await ordenDentro(await nuevaVenta(), "autorizada");
      const r = await aplicar(await evento("pago.capturado", fb, CAPTURADO));
      assert.deepEqual([r.aplicado, r.estado, r.alerta], [true, "en_disputa", "fuera_de_banda"]);
      assert.deepEqual([(await cuentaB()).estado, (await cuentaB()).suspendida_motivo], ["suspendida", "fuera_de_banda"]);
      assert.deepEqual((await ops(fb)).map((x) => [x.tipo, x.monto, x.estado]), [["reembolsar", 15000, "pendiente"]]);
      assert.equal(await alertas("fuera_de_banda", fb), 1);
      assert.equal(await ventaDe(fb), "pending_confirmation");
      await cuentaPiloto();
      // Desde pendiente_pago: dos filas en la bitacora.
      const pp = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pago_externo_id: "pi_pp" });
      await aplicar(await evento("pago.capturado", pp, CAPTURADO));
      assert.deepEqual((await db.query("SELECT de, a FROM ordenes_historial WHERE orden_id=$1 AND a IS NOT NULL ORDER BY id", [pp])).rows,
        [{ de: "pendiente_pago", a: "autorizada" }, { de: "autorizada", a: "en_disputa" }]);
      await cuentaPiloto();
      // Con codigo verificado no se reembolsa solo.
      const ver = await ordenDentro(await nuevaVenta(), "captura_fallida");
      await verificar(ver);
      await aplicar(await evento("pago.capturado", ver, CAPTURADO));
      assert.equal(await estadoDe(ver), "en_disputa");
      assert.equal((await ops(ver)).length, 0);
      await cuentaPiloto();
      // Terminal: sin cambio de estado, pero suspende y alerta.
      const t = await ordenDentro(await nuevaVenta(), "cancelada", { pago_externo_id: "pi_term" });
      assert.equal((await aplicar(await evento("pago.capturado", t, CAPTURADO))).estado, "cancelada");
      assert.equal((await cuentaB()).estado, "suspendida");
    });
  });

  await test("aplicar: anulaciones por vencimiento y fuera de banda", async () => {
    await sinRastro(async () => {
      const ANULADO_VENCIDO: Partial<Pago> = { estado: "anulado", capturable: 0, porVencimiento: true };
      const a = await ordenDentro(await nuevaVenta(), "autorizada");
      assert.equal((await aplicar(await evento("pago.anulado", a, ANULADO_VENCIDO))).estado, "cancelada");
      assert.equal((await cuentaB()).estado, "activa");
      assert.equal(await alertas("autorizacion_vencida", a), 0);
      assert.equal(await ventaDe(a), "cancelled");
      const f = await ordenDentro(await nuevaVenta(), "captura_fallida");
      await verificar(f);
      const rf = await aplicar(await evento("pago.anulado", f, ANULADO_VENCIDO));
      assert.deepEqual([rf.estado, rf.alerta], ["cancelada", "autorizacion_vencida"]);
      const cp = await ordenDentro(await nuevaVenta(), "captura_pendiente");
      assert.equal((await aplicar(await evento("pago.anulado", cp, ANULADO_VENCIDO))).estado, "captura_pendiente");
      const d = await ordenDentro(await nuevaVenta(), "en_disputa");
      assert.equal((await aplicar(await evento("pago.anulado", d, ANULADO_VENCIDO))).estado, "cancelada");
      assert.equal((await cuentaB()).estado, "activa");
      // Sin operacion y sin vencimiento: fuera de banda.
      const fb = await ordenDentro(await nuevaVenta(), "autorizada");
      const r = await aplicar(await evento("pago.anulado", fb, { estado: "anulado", capturable: 0 }));
      assert.deepEqual([r.estado, r.alerta], ["en_disputa", "fuera_de_banda"]);
      assert.deepEqual([(await cuentaB()).estado, (await cuentaB()).suspendida_motivo], ["suspendida", "fuera_de_banda"]);
      await cuentaPiloto();
      const pp = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pago_externo_id: "pi_pp2" });
      assert.equal((await aplicar(await evento("pago.anulado", pp, { estado: "anulado", capturable: 0 }))).estado, "cancelada");
      assert.equal((await cuentaB()).estado, "suspendida");
      await cuentaPiloto();
      // Captura fallida anulada por fuera, sin vencimiento: en_disputa, como una autorizada.
      const cfb = await ordenDentro(await nuevaVenta(), "captura_fallida");
      const rcfb = await aplicar(await evento("pago.anulado", cfb, { estado: "anulado", capturable: 0 }));
      assert.deepEqual([rcfb.estado, rcfb.alerta], ["en_disputa", "fuera_de_banda"]);
      await cuentaPiloto();
      // Anulacion propia: la operacion queda ok; repetir no hace nada.
      const c = await ordenDentro(await nuevaVenta(), "cancelada", { pago_externo_id: "pi_c" });
      const op = await opDe(c, "anular");
      assert.equal((await aplicar(await evento("pago.anulado", c, { estado: "anulado", capturable: 0 }))).aplicado, true);
      assert.equal(await scalar("SELECT estado FROM pagos_operaciones WHERE id=$1", [op]), "ok");
      assert.equal((await aplicar(await evento("pago.anulado", c, { estado: "anulado", capturable: 0 }))).motivo, "repetido");
      assert.equal((await cuentaB()).estado, "activa");
    });
  });

  await test("aplicar: reembolsos y contracargos no cambian la venta", async () => {
    await sinRastro(async () => {
      // Reembolso total propio.
      const t = await cobrada();
      const op = await opDe(t, "reembolsar");
      const rt = await aplicar(await evento("reembolso.creado", t, { ...CAPTURADO, reembolsado: 15000 }));
      assert.equal(rt.estado, "reembolsada");
      assert.equal(await scalar("SELECT estado FROM pagos_operaciones WHERE id=$1", [op]), "ok");
      assert.equal(await scalar("SELECT monto_reembolsado FROM ordenes_pago WHERE id=$1", [t]), 15000);
      assert.equal(await ventaDe(t), "completed");
      // Parcial desde en_disputa: vuelve a cobrada.
      const p = await cobrada();
      await forzarOrden(p, { estado: "en_disputa", cerrada_at: null });
      await opDe(p, "reembolsar", 5000);
      assert.equal((await aplicar(await evento("reembolso.creado", p, { ...CAPTURADO, reembolsado: 5000 }))).estado, "cobrada");
      assert.equal(await scalar("SELECT monto_reembolsado FROM ordenes_pago WHERE id=$1", [p]), 5000);
      assert.equal(await ventaDe(p), "completed");
      // Contracargo ganado.
      const g = await cobrada();
      const contra = (id: string, estado: string, monto = 15000) =>
        ({ contracargo: { id, monto, motivo: "fraudulent", estado, fechaLimite: en(24 * 10) } });
      const ab = await aplicar(await evento("contracargo.abierto", g, CAPTURADO, contra("dp_1", "abierto")));
      assert.deepEqual([ab.estado, ab.alerta], ["en_disputa", "contracargo"]);
      assert.equal(await scalar("SELECT estado FROM pagos_contracargos WHERE contracargo_externo_id='dp_1'"), "abierto");
      assert.equal((await aplicar(await evento("contracargo.abierto", g, CAPTURADO, contra("dp_1", "abierto")))).motivo, "repetido");
      assert.equal((await aplicar(await evento("contracargo.cerrado", g, CAPTURADO, contra("dp_1", "ganado")))).estado, "cobrada");
      assert.equal(await scalar("SELECT estado FROM pagos_contracargos WHERE contracargo_externo_id='dp_1'"), "ganado");
      assert.equal(await ventaDe(g), "completed");
      // Contracargo perdido.
      const pe = await cobrada();
      await aplicar(await evento("contracargo.abierto", pe, CAPTURADO, contra("dp_2", "abierto")));
      const rp = await aplicar(await evento("contracargo.cerrado", pe, CAPTURADO, contra("dp_2", "perdido")));
      assert.equal(rp.estado, "reembolsada");
      assert.equal(await scalar("SELECT monto_reembolsado FROM ordenes_pago WHERE id=$1", [pe]), 15000);
      assert.equal(await ventaDe(pe), "completed");
      // Contracargo ganado con un reclamo abierto: sigue en disputa.
      const rc = await cobrada();
      await aplicar(await evento("contracargo.abierto", rc, CAPTURADO, contra("dp_3", "abierto")));
      await db.query("INSERT INTO ordenes_reclamos(orden_id, motivo, descripcion) VALUES ($1,'otro','descripcion larga')", [rc]);
      assert.equal((await aplicar(await evento("contracargo.cerrado", rc, CAPTURADO, contra("dp_3", "ganado")))).estado, "en_disputa");
      // Reembolso sin operacion: fuera de banda.
      const fb = await cobrada();
      const r = await aplicar(await evento("reembolso.creado", fb, { ...CAPTURADO, reembolsado: 3000 }));
      assert.deepEqual([r.estado, r.alerta], ["en_disputa", "fuera_de_banda"]);
      assert.equal(await scalar("SELECT monto_reembolsado FROM ordenes_pago WHERE id=$1", [fb]), 3000);
      assert.equal((await cuentaB()).estado, "suspendida");
      assert.equal(await ventaDe(fb), "completed");
    });
  });

  await test("aplicar: cinco fallos de pago cancelan la orden", async () => {
    await sinRastro(async () => {
      const o = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pago_externo_id: "pi_falla" });
      const falla = { estado: "requiere_pago", capturable: 0, tresDS: null };
      for (let i = 1; i <= 4; i++) {
        assert.equal((await aplicar(await evento("reserva.fallida", o, falla))).estado, "pendiente_pago");
        assert.equal(await scalar("SELECT intentos_pago_fallidos FROM ordenes_pago WHERE id=$1", [o]), i);
      }
      assert.equal((await aplicar(await evento("reserva.fallida", o, falla))).estado, "cancelada");
      assert.equal(await scalar("SELECT count(*)::int FROM ordenes_historial WHERE orden_id=$1 AND evento='reserva.fallida'", [o]), 5);
      assert.deepEqual((await ops(o)).map((x) => x.tipo), ["anular"]);
      assert.equal(await ventaDe(o), "cancelled");
      // Un evento de fallo con el pago ya autorizado no cuenta como fallo.
      const a = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pago_externo_id: "pi_luego" });
      assert.equal((await aplicar(await evento("reserva.fallida", a, {}))).estado, "autorizada");
      assert.equal(await scalar("SELECT intentos_pago_fallidos FROM ordenes_pago WHERE id=$1", [a]), 0);
    });
  });

  await test("resultado de operaciones", async () => {
    await sinRastro(async () => {
      const o = await ordenDentro(await nuevaVenta(), "captura_pendiente");
      const op = await opDe(o, "capturar");
      assert.deepEqual(await resultado(op, "rechazo", null, "tarjeta_rechazada"),
        { estado_orden: "captura_fallida", estado_operacion: "fallo", alerta: "captura_fallida" });
      assert.equal(await scalar("SELECT respuesta->>'codigo' FROM pagos_operaciones WHERE id=$1", [op]), "tarjeta_rechazada");
      assert.equal(await alertas("captura_fallida", o), 1);
      assert.deepEqual(await resultado(op, "ok", CAPTURADO),
        { estado_orden: "captura_fallida", estado_operacion: "fallo", alerta: null });
      // Desconocido: reintento con espera creciente; al 10o, alerta.
      const o2 = await ordenDentro(await nuevaVenta(), "captura_pendiente");
      const op2 = await opDe(o2, "capturar");
      assert.deepEqual(await resultado(op2, "desconocido", null, "clave_en_uso"),
        { estado_orden: "captura_pendiente", estado_operacion: "pendiente", alerta: null });
      assert.deepEqual((await db.query(`SELECT intentos, siguiente_intento_at = now() + interval '2 minutes' AS s
        FROM pagos_operaciones WHERE id=$1`, [op2])).rows[0], { intentos: 1, s: true });
      for (let i = 2; i <= 9; i++) await resultado(op2, "desconocido", null, "red");
      assert.equal(await alertas("operacion_atascada", o2), 0);
      assert.equal((await resultado(op2, "desconocido", null, "red")).alerta, "operacion_atascada");
      assert.deepEqual((await db.query(`SELECT intentos, estado, siguiente_intento_at = now() + interval '30 minutes' AS s
        FROM pagos_operaciones WHERE id=$1`, [op2])).rows[0], { intentos: 10, estado: "pendiente", s: true });
      // ok que el pago refleja: cobrada.
      assert.deepEqual(await resultado(op2, "ok", CAPTURADO),
        { estado_orden: "cobrada", estado_operacion: "ok", alerta: null });
      // ok que el pago no refleja: inconsistencia y sigue pendiente.
      const o3 = await ordenDentro(await nuevaVenta(), "captura_pendiente");
      const op3 = await opDe(o3, "capturar");
      assert.deepEqual(await resultado(op3, "ok", {}),
        { estado_orden: "captura_pendiente", estado_operacion: "pendiente", alerta: "inconsistencia" });
      // Rechazos de anular y reembolsar.
      const c = await ordenDentro(await nuevaVenta(), "cancelada", { pago_externo_id: "pi_an" });
      assert.equal((await resultado(await opDe(c, "anular"), "rechazo", null, "x")).alerta, "anulacion_fallida");
      const rb = await ordenDentro(await nuevaVenta(), "en_disputa", { monto_capturado: 15000 });
      assert.deepEqual(await resultado(await opDe(rb, "reembolsar"), "rechazo", null, "x"),
        { estado_orden: "en_disputa", estado_operacion: "fallo", alerta: "reembolso_fallido" });
      // Entradas invalidas.
      await rejectsHint(() => resultado(op3, "talvez"), "PT422", "evento_invalido");
      await rejectsHint(() => resultado(op3, "ok"), "PT422", "evento_invalido");
      await rejectsHint(() => resultado(o3, "rechazo"), "PT404", "operacion_no_disponible");
      // Un codigo que no es un hint no se guarda tal cual.
      const o4 = await ordenDentro(await nuevaVenta(), "captura_pendiente");
      const op4 = await opDe(o4, "capturar");
      await resultado(op4, "desconocido", null, "Your card 4242 was declined");
      assert.equal(await scalar("SELECT respuesta->>'codigo' FROM pagos_operaciones WHERE id=$1", [op4]), "otro");
    });
  });

  await test("vencer_ordenes: vence, cancela y nunca anula una verificada", async () => {
    await sinRastro(async () => {
      const pend = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pagar_antes_de: hace(1) });
      const pendPi = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pagar_antes_de: hace(1), pago_externo_id: "pi_v" });
      const viva = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      const aut = await ordenDentro(await nuevaVenta(), "autorizada", { entregar_antes_de: hace(1) });
      const ver = await ordenDentro(await nuevaVenta(), "captura_pendiente",
        { entregar_antes_de: hace(1), actualizada_at: hace(11 / 60), vence_autorizacion_at: en(5) });
      await verificar(ver);
      const autVer = await ordenDentro(await nuevaVenta(), "autorizada",
        { entregar_antes_de: hace(1), vence_autorizacion_at: en(5) });
      await verificar(autVer);
      const lejos = await ordenDentro(await nuevaVenta(), "autorizada", { vence_autorizacion_at: en(7) });
      const conCobro = await ordenDentro(await nuevaVenta(), "en_disputa",
        { vence_autorizacion_at: en(5), monto_capturado: 15000 });
      const fresca = await ordenDentro(await nuevaVenta(), "captura_pendiente", { actualizada_at: hace(5 / 60) });
      const disp = await ordenDentro(await nuevaVenta(), "en_disputa", { vence_autorizacion_at: en(5) });
      const term = await ordenDentro(await nuevaVenta(), "cancelada");
      const reserva = await opDe(term, "reservar");
      const reservaViva = await opDe(viva, "reservar");
      // Una alerta de otro tipo no tapa la que le toca.
      await db.query("INSERT INTO pagos_alertas(tipo, orden_id) VALUES ('inconsistencia', $1)", [disp]);
      const r = await servicioDentro("SELECT vencer_ordenes()");
      assert.ok(r.expiradas >= 2 && r.canceladas >= 1, JSON.stringify(r));
      assert.equal(await estadoDe(pend), "expirada");
      assert.equal(await ventaDe(pend), "expired");
      assert.equal((await ops(pend)).length, 0);
      assert.equal(await estadoDe(viva), "pendiente_pago");
      assert.equal(await estadoDe(aut), "cancelada");
      assert.equal(await ventaDe(aut), "cancelled");
      for (const o of [pendPi, aut])
        assert.deepEqual((await ops(o)).map((x) => [x.tipo, x.estado]), [["anular", "pendiente"]]);
      assert.equal(await estadoDe(ver), "captura_pendiente");
      assert.equal((await ops(ver)).length, 0);
      assert.deepEqual([await estadoDe(autVer), await ops(autVer)], ["autorizada", []]);
      // Las alertas que abrio, una por una: pagos-trabajador las manda a Sentry.
      const abiertas = (o: string) => r.alertas.filter((a: { orden_id: string }) => a.orden_id === o);
      const tipos = (o: string) => abiertas(o).map((a: { alerta: string }) => a.alerta).sort();
      assert.deepEqual(abiertas(disp), [{ alerta: "autorizacion_por_vencer", orden_id: disp }]);
      assert.deepEqual(tipos(ver), ["autorizacion_por_vencer", "captura_atascada"]);
      assert.deepEqual(tipos(autVer), ["autorizacion_por_vencer"]);
      for (const o of [fresca, lejos, conCobro]) assert.deepEqual(tipos(o), []);
      assert.equal(await alertas("captura_atascada", ver), 1);
      assert.equal(await alertas("captura_atascada", fresca), 0);
      assert.equal(await alertas("autorizacion_por_vencer", disp), 1);
      assert.equal(await scalar("SELECT estado FROM pagos_operaciones WHERE id=$1", [reserva]), "fallo");
      assert.equal(await scalar("SELECT estado FROM pagos_operaciones WHERE id=$1", [reservaViva]), "pendiente");
      // Otra pasada no repite nada.
      const r2 = await servicioDentro("SELECT vencer_ordenes()");
      assert.equal(await alertas("captura_atascada", ver), 1);
      assert.deepEqual((await ops(aut)).map((x) => x.tipo), ["anular"]);
      assert.deepEqual(r2.alertas, []);
    });
  });

  await test("vencer_ordenes: una alerta atendida vuelve solo si la orden cambia", async () => {
    await sinRastro(async () => {
      const atascada = await ordenDentro(await nuevaVenta(), "captura_pendiente", { actualizada_at: hace(50) });
      const porVencer = await ordenDentro(await nuevaVenta(), "captura_fallida",
        { actualizada_at: hace(50), vence_autorizacion_at: en(5) });
      const dos = [atascada, porVencer];
      const LAS_DOS = ["autorizacion_por_vencer", "captura_atascada"];
      /** Lo que esta vuelta avisa de esas ordenes. */
      const avisa = async (ordenes = dos): Promise<string[]> => (await servicioDentro("SELECT vencer_ordenes()")).alertas
        .filter((a: { orden_id: string }) => ordenes.includes(a.orden_id)).map((a: { alerta: string }) => a.alerta).sort();
      assert.deepEqual(await avisa(), LAS_DOS);
      await db.query("UPDATE pagos_alertas SET atendida_at = $2, creada_at = $2 WHERE orden_id = ANY($1)", [dos, hace(26)]);
      assert.deepEqual(await avisa(), [], "atendidas ayer, y la orden sigue igual");
      for (const o of dos) await forzarOrden(o, { actualizada_at: hace(0.5) });
      assert.deepEqual(await avisa(), LAS_DOS, "la orden cambio despues de la alerta");
      await db.query("UPDATE pagos_alertas SET creada_at = $2 WHERE orden_id = ANY($1) AND atendida_at IS NULL", [dos, hace(1)]);
      assert.deepEqual(await avisa(), [], "la orden cambio, pero su alerta sigue abierta");
      const otra = await ordenDentro(await nuevaVenta(), "captura_pendiente", { actualizada_at: hace(2) });
      assert.deepEqual(await avisa([otra]), ["captura_atascada"], "la alerta de una orden no tapa la de otra");
    });
  });

  await test("vencer_ordenes: a lo mas 20 por vuelta, el plazo mas viejo primero", async () => {
    await sinRastro(async () => {
      await servicioDentro("SELECT vencer_ordenes()"); // lo que otras pruebas dejaron vencido
      const ordenes: string[] = [];
      for (let i = 0; i < 22; i++)
        ordenes.push(await ordenDentro(await nuevaVenta(), i % 2 ? "autorizada" : "pendiente_pago",
          { [i % 2 ? "entregar_antes_de" : "pagar_antes_de"]: hace(i + 1) }));
      const r = await servicioDentro("SELECT vencer_ordenes()");
      assert.deepEqual([r.expiradas, r.canceladas], [10, 10]);
      assert.deepEqual([await estadoDe(ordenes[0]!), await estadoDe(ordenes[1]!)], ["pendiente_pago", "autorizada"]);
      const r2 = await servicioDentro("SELECT vencer_ordenes()");
      assert.deepEqual([r2.expiradas, r2.canceladas], [1, 1]);
    });
  });

  /** Las ventas de 151 pesos fallan al vencer, como si fallara un disparador ajeno a pagos, salvo la arreglada. */
  const fallanAlVencer = (): Promise<unknown> => db.exec(`CREATE FUNCTION public.falla_de_prueba() RETURNS trigger
      LANGUAGE plpgsql AS $f$ BEGIN
        IF NEW.id::text = current_setting('prueba.arreglada', true) THEN RETURN NEW; END IF;
        RAISE EXCEPTION 'falla de prueba';
      END $f$;
    CREATE TRIGGER falla_de_prueba BEFORE UPDATE ON public.sale_confirmations FOR EACH ROW
      WHEN (NEW.status = 'expired' AND NEW.precio_acordado = 151) EXECUTE FUNCTION public.falla_de_prueba()`);
  /** Una orden vencida hace `h` horas que falla al vencer. */
  const rota = async (h: number): Promise<string> =>
    ordenDentro(await nuevaVenta({ precio: 151 }), "pendiente_pago", { pagar_antes_de: hace(h), actualizada_at: hace(h) });
  /** Las ordenes de las que esta vuelta avisa que no pudieron vencer. */
  const noPudieron = async (): Promise<string[]> => (await servicioDentro("SELECT vencer_ordenes()")).alertas
    .filter((a: { alerta: string }) => a.alerta === "inconsistencia").map((a: { orden_id: string }) => a.orden_id).sort();

  await test("vencer_ordenes: la que no puede vencer no detiene a las demas", async () => {
    await sinRastro(async () => {
      await fallanAlVencer();
      const rotas: string[] = [];
      for (let i = 0; i < 21; i++) rotas.push(await rota(30));
      const sana = await ordenDentro(await nuevaVenta(), "pendiente_pago", { pagar_antes_de: hace(1) });
      assert.deepEqual(await noPudieron(), [...rotas].sort());
      assert.equal(await estadoDe(sana), "expirada");
      for (const o of rotas) assert.equal(await estadoDe(o), "pendiente_pago");
      assert.deepEqual(await noPudieron(), [], "su alerta sigue abierta");
    });
  });

  await test("vencer_ordenes: la que sigue sin poder vencer avisa otra vez cada 24 horas", async () => {
    await sinRastro(async () => {
      await fallanAlVencer();
      const o = await rota(60);
      const atendida = (h: number) => db.query(
        "UPDATE pagos_alertas SET creada_at = $2, atendida_at = $2 WHERE orden_id = $1", [o, hace(h)]);
      assert.deepEqual(await noPudieron(), [o]);
      await atendida(23);
      assert.deepEqual(await noPudieron(), [], "atendida hace menos de un dia");
      await atendida(25);
      assert.deepEqual(await noPudieron(), [o], "atenderla no la arreglo");
      assert.deepEqual(await scalar("SELECT detalle FROM pagos_alertas WHERE orden_id = $1 AND atendida_at IS NULL", [o]),
        { motivo: "vencimiento_fallido" });
      // Otra inconsistencia de la orden la tapa solo mientras siga abierta.
      const p = await rota(60);
      await db.query("INSERT INTO pagos_alertas(tipo, orden_id, creada_at) VALUES ('inconsistencia', $1, $2)", [p, hace(1)]);
      assert.deepEqual(await noPudieron(), []);
      await db.query("UPDATE pagos_alertas SET atendida_at = now() WHERE orden_id = $1", [p]);
      assert.deepEqual(await noPudieron(), [p]);
    });
  });

  await test("vencer_ordenes: las que siempre fallan no tapan a las demas, por muchas que sean", async () => {
    await sinRastro(async () => {
      await servicioDentro("SELECT vencer_ordenes()"); // lo que otras pruebas dejaron vencido
      await fallanAlVencer();
      const rotas: string[] = [];
      for (let i = 0; i < 75; i++) rotas.push(await rota(100 - i));
      const sana = async (): Promise<string> =>
        ordenDentro(await nuevaVenta(), "pendiente_pago", { pagar_antes_de: hace(1) });
      const nueva = await sana();
      // Una alerta de otro tipo no la manda al final.
      const apartada = await ordenDentro(await nuevaVenta(), "autorizada", { entregar_antes_de: hace(200) });
      await db.query("INSERT INTO pagos_alertas(tipo, orden_id) VALUES ('autorizacion_por_vencer', $1)", [apartada]);
      assert.equal((await noPudieron()).length, 59, "una vuelta mira 60: la apartada y 59 de las que fallan");
      assert.equal(await estadoDe(apartada), "cancelada");
      assert.equal((await noPudieron()).length, 16, "la segunda, primero las que no han fallado");
      assert.equal(await estadoDe(nueva), "expirada");
      // Con su alerta ya atendida siguen yendo al final.
      await db.query("UPDATE pagos_alertas SET atendida_at = now() WHERE orden_id = ANY($1)", [rotas]);
      const otra = await sana();
      await noPudieron();
      assert.equal(await estadoDe(otra), "expirada");
      // Una se arregla. Es la de plazo mas nuevo de 75: solo le toca si las que fallan se turnan.
      const arreglada = rotas[74]!;
      await db.query(`SELECT set_config('prueba.arreglada', o.sale_confirmation_id::text, true)
        FROM ordenes_pago o WHERE o.id = $1`, [arreglada]);
      for (let i = 0; i < 40 && (await estadoDe(arreglada)) !== "expirada"; i++) await noPudieron();
      assert.equal(await estadoDe(arreglada), "expirada");
    });
  });

  await test("vencer_ordenes: esta escrita para no esperar a nadie", async () => {
    // PGlite tiene una sola conexion: dos sesiones a la vez se ensayan en staging
    // (scripts/staging/concurrencia-vencer-ordenes.sql).
    const def: string = await scalar("SELECT pg_get_functiondef('public.vencer_ordenes()'::regprocedure)");
    assert.match(def, /SET lock_timeout TO '500ms'/);
    assert.equal(def.match(/FOR UPDATE NOWAIT/g)?.length, 3, "chat, venta y orden");
    assert.equal(def.match(/pg_try_advisory_xact_lock\(/g)?.length, 2, "la vuelta y el vendedor");
    assert.match(def, /FOR UPDATE OF op SKIP LOCKED/);
    assert.doesNotMatch(def, /pagos_bloquear_orden\(|pg_advisory_xact_lock\(/);
  });

  await test("buzon: eventos, operaciones, latido y purga", async () => {
    await sinRastro(async () => {
      const registrar = (id: string) => servicioDentro(
        "SELECT pagos_registrar_evento('falso',$1,'pago.capturado','acct_falso_B','pi_buzon',NULL,false)", [id]);
      const tomar = () => servicioDentro("SELECT pagos_tomar_eventos(20)");
      const ev = await registrar("evt_1");
      assert.ok(ev);
      assert.equal(await registrar("evt_1"), null);
      // Nace arrendado: el trabajador no lo toma mientras el webhook lo procesa.
      assert.equal(await scalar("SELECT siguiente_intento_at = now() + interval '2 minutes' FROM pagos_eventos WHERE id=$1", [ev]), true);
      assert.equal((await tomar()).filter((x: any) => x.id === ev).length, 0);
      await db.query("UPDATE pagos_eventos SET siguiente_intento_at = now() - interval '1 second' WHERE id=$1", [ev]);
      const t1 = await tomar();
      assert.deepEqual(t1.filter((x: any) => x.id === ev), [{ id: ev, proveedor: "falso", tipo: "pago.capturado",
        cuenta_externa_id: "acct_falso_B", objeto_id: "pi_buzon", contracargo_id: null }]);
      assert.equal((await tomar()).filter((x: any) => x.id === ev).length, 0);
      const marcar = (p: boolean, e: string | null) => servicioDentro("SELECT pagos_marcar_evento($1,$2,$3)", [ev, p, e]);
      await marcar(false, "orden_no_encontrada");
      assert.deepEqual((await db.query(`SELECT intentos, error, siguiente_intento_at = now() + interval '2 minutes' AS s
        FROM pagos_eventos WHERE id=$1`, [ev])).rows[0], { intentos: 1, error: "orden_no_encontrada", s: true });
      await db.query("UPDATE pagos_eventos SET intentos=19 WHERE id=$1", [ev]);
      await marcar(false, "Texto libre del proveedor");
      assert.deepEqual((await db.query("SELECT intentos, error, siguiente_intento_at FROM pagos_eventos WHERE id=$1", [ev])).rows[0],
        { intentos: 20, error: "otro", siguiente_intento_at: null });
      assert.equal(await alertas("evento_atascado"), 1);
      await marcar(true, null);
      assert.equal(await scalar("SELECT procesado_at = now() FROM pagos_eventos WHERE id=$1", [ev]), true);
      // Cuenta que ningun vendedor vinculo: al 3er intento se da por cumplido, sin alerta.
      const ajena = await registrar("evt_cuenta_ajena");
      for (let i = 0; i < 3; i++)
        await servicioDentro("SELECT pagos_marcar_evento($1,false,'cuenta_no_encontrada')", [ajena]);
      assert.deepEqual((await db.query(`SELECT intentos, error, procesado_at = now() AS p, siguiente_intento_at
        FROM pagos_eventos WHERE id=$1`, [ajena])).rows[0],
        { intentos: 3, error: "cuenta_no_encontrada", p: true, siguiente_intento_at: null });
      assert.equal(await alertas("evento_atascado"), 1, "sin alerta nueva");
      // Operaciones: sin reservar, con arriendo.
      const o = await ordenDentro(await nuevaVenta(), "captura_pendiente");
      const cap = await opDe(o, "capturar");
      const p = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      await opDe(p, "reservar");
      const espera = await ordenDentro(await nuevaVenta(), "cancelada", { pago_externo_id: "pi_espera" });
      await db.query("INSERT INTO pagos_operaciones(orden_id, tipo, monto, siguiente_intento_at) VALUES ($1,'anular',15000, now() + interval '1 minute')", [espera]);
      const t = await servicioDentro("SELECT pagos_tomar_operaciones(20)");
      assert.deepEqual(t, [{ operacion_id: cap, tipo: "capturar" }]);
      assert.equal(await scalar("SELECT siguiente_intento_at = now() + interval '2 minutes' FROM pagos_operaciones WHERE id=$1", [cap]), true);
      assert.deepEqual(await servicioDentro("SELECT pagos_tomar_operaciones(20)"), []);
      // Latido.
      await db.query("INSERT INTO pagos_latido(id, ultimo_at) VALUES (true, now() - interval '1 hour') ON CONFLICT (id) DO UPDATE SET ultimo_at = EXCLUDED.ultimo_at");
      await servicioDentro("SELECT pagos_registrar_latido($1::jsonb)", [JSON.stringify({ eventos: 1 })]);
      assert.deepEqual((await db.query("SELECT ultimo_at = now() AS u, detalle FROM pagos_latido")).rows, [{ u: true, detalle: { eventos: 1 } }]);
      // Purga: solo procesados de mas de 90 dias.
      const viejo = await registrar("evt_viejo");
      const reciente = await registrar("evt_reciente");
      const pendiente = await registrar("evt_pendiente");
      await db.query("UPDATE pagos_eventos SET procesado_at = now() - interval '91 days' WHERE id=$1", [viejo]);
      await db.query("UPDATE pagos_eventos SET procesado_at = now() - interval '89 days' WHERE id=$1", [reciente]);
      await db.query("UPDATE pagos_eventos SET recibido_at = now() - interval '200 days' WHERE id=$1", [pendiente]);
      assert.equal(await servicioDentro("SELECT pagos_purgar_eventos()"), 1);
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_eventos WHERE id IN ($1,$2,$3)", [viejo, reciente, pendiente]), 2);
      // El cliente no ve nada de esto.
      await rejects(() => actorDentro(A, "SELECT count(*) FROM pagos_eventos"), "42501");
    });
  });
}

let etiqueta = 0;
function randomTag(): string { etiqueta += 1; return `t04_${etiqueta}`; }
