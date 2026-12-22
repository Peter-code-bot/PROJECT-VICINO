/** T-05 (RPC de admin): actor explicito con fila admin en user_roles, nota obligatoria, una fila
 * en audit_log por accion y nada de dinero directo: los efectos son operaciones del trabajador. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  A, B, C, D, E, actorDentro, asActor, asService, cuentaPiloto, db, hace, nuevaVenta, ordenDentro, rejects,
  rejectsHint, retirar, rolDentro, scalar, servicioDentro, sinRastro, test,
} from "./base";

export const ADMIN_MIGRACION = "20261217090400_pagos_rpc_admin.sql";
export const FUNCIONES_T05 = ["resolver_reclamo_orden"];

const RPC_ADMIN = [
  "pagos_habilitar_vendedor_piloto(uuid,uuid,boolean,text)",
  "pagos_desvincular_cuenta(uuid,uuid,text)",
  "pagos_reactivar_cuenta(uuid,uuid,text)",
  "resolver_reclamo_orden(uuid,uuid,text,text,integer)",
  "pagos_resolver_captura_fallida(uuid,uuid,text,text)",
  "pagos_resolver_disputa(uuid,uuid,text,text,integer)",
  "pagos_atender_alerta(uuid,uuid,text)",
];
const NOTA = "nota de prueba del admin";

const habilitar = (actor: string, user: string, si: boolean, nota = NOTA): Promise<any> =>
  servicioDentro("SELECT pagos_habilitar_vendedor_piloto($1,$2,$3,$4)", [actor, user, si, nota]);
const resolver = (actor: string, reclamo: string, r: string, monto: number | null = null, nota = NOTA): Promise<any> =>
  servicioDentro("SELECT resolver_reclamo_orden($1,$2,$3,$4,$5)", [actor, reclamo, r, nota, monto]);
const capturaFallida = (actor: string, orden: string, accion: string): Promise<any> =>
  servicioDentro("SELECT pagos_resolver_captura_fallida($1,$2,$3,$4)", [actor, orden, accion, NOTA]);

const desvincular = (actor: string, user: string): Promise<any> =>
  servicioDentro("SELECT pagos_desvincular_cuenta($1,$2,$3)", [actor, user, NOTA]);
const reactivar = (actor: string, user: string | null, nota = NOTA): Promise<any> =>
  servicioDentro("SELECT pagos_reactivar_cuenta($1,$2,$3)", [actor, user, nota]);
const atender = (actor: string, alerta: string): Promise<any> =>
  servicioDentro("SELECT pagos_atender_alerta($1,$2,$3)", [actor, alerta, NOTA]);
const disputa = (actor: string, orden: string, r: string, monto: number | null = null, nota = NOTA): Promise<any> =>
  servicioDentro("SELECT pagos_resolver_disputa($1,$2,$3,$4,$5)", [actor, orden, r, nota, monto]);

/** Orden en disputa sin reclamo, como la deja un pago o un reembolso fuera de banda, con su alerta. */
async function enDisputaSinReclamo(extra: Record<string, unknown> = {}): Promise<string> {
  const orden = await ordenDentro(await nuevaVenta(), "en_disputa", {
    pago_externo_id: `pi_fdb_${randomUUID().slice(0, 8)}`, ...extra });
  await db.query("INSERT INTO pagos_alertas(tipo, orden_id) VALUES ('fuera_de_banda', $1)", [orden]);
  return orden;
}

const estadoDe = (o: string): Promise<string> => scalar("SELECT estado FROM ordenes_pago WHERE id=$1", [o]);
const ops = (o: string): Promise<any[]> => db.query(
  "SELECT id, tipo, monto, estado FROM pagos_operaciones WHERE orden_id=$1 ORDER BY creada_at, id", [o]).then((r) => r.rows);
const auditoria = (accion: string): Promise<number> =>
  scalar("SELECT count(*)::int FROM audit_log WHERE action=$1", [`pagos.${accion}`]);

/** Orden en disputa con su reclamo abierto (y la alerta), como dueno. */
async function enDisputa(extra: Record<string, unknown> = {}, estado = "en_disputa"): Promise<{ orden: string; reclamo: string }> {
  const orden = await ordenDentro(await nuevaVenta(), estado, {
    pago_externo_id: `pi_admin_${randomUUID().slice(0, 8)}`, ...extra });
  const reclamo = await scalar(`INSERT INTO ordenes_reclamos(orden_id, motivo, descripcion, responder_hasta)
    VALUES ($1, 'no_recibido', 'no llego el producto', now() + interval '24 hours') RETURNING id`, [orden]);
  await db.query("INSERT INTO pagos_alertas(tipo, orden_id) VALUES ('reclamo_abierto', $1)", [orden]);
  return { orden, reclamo };
}
const verificar = (o: string): Promise<unknown> => db.query(
  "INSERT INTO ordenes_codigo_entrega(orden_id, verificado_at, revelaciones) VALUES ($1, now(), 1)", [o]);

const suspender = (motivo: string, extra = ""): Promise<unknown> => db.query(
  `UPDATE pagos_cuentas_vendedor SET estado='suspendida', suspendida_motivo=$2${extra} WHERE user_id=$1`, [B, motivo]);
const cuentaDeB = (): Promise<any> => db.query(`SELECT estado, suspendida_motivo AS motivo, puede_cobrar,
    codigos_contados_desde = now() AS desde_ahora FROM pagos_cuentas_vendedor WHERE user_id=$1`, [B])
  .then((r: any) => r.rows[0]);
/** Una alerta abierta: de la cuenta de B, de una orden, o de las dos. */
const alertaAbierta = (tipo: string, de: { orden?: string; cuentaDeB?: boolean }): Promise<string> => scalar(
  `INSERT INTO pagos_alertas(tipo, orden_id, cuenta_id)
   VALUES ($2, $3::uuid, (SELECT c.id FROM pagos_cuentas_vendedor c WHERE c.user_id=$1 AND $4::boolean))
   RETURNING id`, [B, tipo, de.orden ?? null, de.cuentaDeB ?? false]);

export async function pruebasAdmin(): Promise<void> {
  await test("admin: solo servidor y solo admin", async () => {
    await rejects(() => asActor(D, "SELECT pagos_atender_alerta($1,$2,'nota larga x')", [D, A]), "42501");
    await rejectsHint(() => asService("SELECT pagos_habilitar_vendedor_piloto($1,$2,true,'nota de prueba')", [C, B]),
      "42501", "no_es_admin");
    for (const f of RPC_ADMIN) {
      assert.equal(await scalar("SELECT has_function_privilege('service_role', $1, 'EXECUTE')", [`public.${f}`]), true, f);
      for (const rol of ["anon", "authenticated"])
        assert.equal(await scalar("SELECT has_function_privilege($2, $1, 'EXECUTE')", [`public.${f}`, rol]), false, f);
    }
    await sinRastro(async () => {
      await rejectsHint(() => rolDentro("service_role", {}, "SELECT pagos_atender_alerta($1,$2,$3)", [D, randomUUID(), NOTA]),
        "42501", "canal_de_servidor");
      await rejectsHint(() => servicioDentro("SELECT pagos_atender_alerta($1,$2,$3)", [null, randomUUID(), NOTA]),
        "42501", "no_es_admin");
    });
  });

  await test("admin: habilitar con nota y sin autohabilitarse", async () => {
    await sinRastro(async () => {
      const antes = await auditoria("pagos_habilitar_vendedor_piloto");
      assert.deepEqual(await habilitar(D, E, true), { habilitado_piloto: true, estado: "pendiente" });
      assert.equal(await scalar("SELECT habilitado_piloto FROM pagos_cuentas_vendedor WHERE user_id=$1", [E]), true);
      assert.equal(await auditoria("pagos_habilitar_vendedor_piloto"), antes + 1);
      const fila = (await db.query(`SELECT actor_id, target_type, target_id, metadata AS m FROM audit_log
        WHERE action='pagos.pagos_habilitar_vendedor_piloto' ORDER BY created_at DESC LIMIT 1`)).rows[0] as any;
      assert.deepEqual([fila.actor_id, fila.target_type, fila.target_id], [D, "pagos_cuenta", E]);
      assert.deepEqual(fila.m, { habilitar: true, nota: NOTA }, "metadata solo con la decision y la nota");
      assert.deepEqual(await habilitar(D, E, false), { habilitado_piloto: false, estado: "pendiente" });
      await rejectsHint(() => habilitar(D, D, true), "42501", "admin_es_parte");
      await rejectsHint(() => habilitar(D, E, true, "corta"), "PT422", "nota_requerida");
      await rejectsHint(() => habilitar(D, E, true, "x".repeat(1001)), "PT422", "nota_requerida");
      await rejectsHint(() => habilitar(D, E, true, null as unknown as string), "PT422", "nota_requerida");
      await rejectsHint(() => habilitar(D, randomUUID(), true), "PT404", "cuenta_no_disponible");
      assert.equal(await auditoria("pagos_habilitar_vendedor_piloto"), antes + 2);
      // Una cuenta suspendida sigue suspendida aunque se vuelva a habilitar.
      await cuentaPiloto({ estado: "suspendida" });
      assert.deepEqual(await habilitar(D, B, true), { habilitado_piloto: true, estado: "suspendida" });
    });
  });

  await test("admin que es parte no resuelve", async () => {
    await sinRastro(async () => {
      await db.query("INSERT INTO user_roles(user_id, role) VALUES ($1, 'admin')", [B]);
      const { orden, reclamo } = await enDisputa();
      await rejectsHint(() => resolver(B, reclamo, "anular"), "42501", "admin_es_parte");
      await rejectsHint(() => resolver(A, reclamo, "anular"), "42501", "no_es_admin");
      const f = await ordenDentro(await nuevaVenta(), "captura_fallida");
      await rejectsHint(() => capturaFallida(B, f, "cancelar"), "42501", "admin_es_parte");
      assert.equal(await estadoDe(orden), "en_disputa");
      assert.equal(await estadoDe(f), "captura_fallida");
    });
  });

  await test("admin: resolver reclamos", async () => {
    await sinRastro(async () => {
      // Sin captura: anular.
      const an = await enDisputa();
      const r1 = await resolver(D, an.reclamo, "anular");
      assert.equal(r1.estado, "cancelada");
      assert.deepEqual((await ops(an.orden)).map((x) => [x.id, x.tipo, x.monto]), [[r1.operacion_id, "anular", 15000]]);
      assert.deepEqual((await db.query(`SELECT estado, resultado, resuelto_por, nota_admin, resuelto_at = now() AS t
        FROM ordenes_reclamos WHERE id=$1`, [an.reclamo])).rows[0],
        { estado: "resuelto", resultado: "anular", resuelto_por: D, nota_admin: NOTA, t: true });
      assert.equal(await scalar(`SELECT s.status::text FROM sale_confirmations s JOIN ordenes_pago o
        ON o.sale_confirmation_id=s.id WHERE o.id=$1`, [an.orden]), "cancelled");
      assert.equal(await scalar("SELECT atendida_por FROM pagos_alertas WHERE tipo='reclamo_abierto' AND orden_id=$1", [an.orden]), D);
      assert.equal(await scalar("SELECT count(*)::int FROM ordenes_historial WHERE orden_id=$1 AND evento='reclamo.resuelto'", [an.orden]), 1);
      await rejectsHint(() => resolver(D, an.reclamo, "anular"), "PT409", "reclamo_cerrado");
      // Capturar: solo con codigo verificado.
      const cap = await enDisputa();
      await rejectsHint(() => resolver(D, cap.reclamo, "capturar"), "PT409", "resultado_no_aplicable");
      await rejectsHint(() => resolver(D, cap.reclamo, "sin_efecto"), "PT409", "resultado_no_aplicable");
      await rejectsHint(() => resolver(D, cap.reclamo, "reembolso_total"), "PT409", "resultado_no_aplicable");
      await verificar(cap.orden);
      const r2 = await resolver(D, cap.reclamo, "capturar");
      assert.equal(r2.estado, "captura_pendiente");
      assert.deepEqual((await ops(cap.orden)).map((x) => [x.id, x.tipo, x.monto, x.estado]),
        [[r2.operacion_id, "capturar", 15000, "pendiente"]]);
      // Con captura.
      const conCaptura = { monto_capturado: 15000 };
      const tot = await enDisputa({ ...conCaptura, monto_reembolsado: 5000 });
      await rejectsHint(() => resolver(D, tot.reclamo, "anular"), "PT409", "resultado_no_aplicable");
      await rejectsHint(() => resolver(D, tot.reclamo, "capturar"), "PT409", "resultado_no_aplicable");
      const r3 = await resolver(D, tot.reclamo, "reembolso_total");
      assert.equal(r3.estado, "en_disputa");
      assert.deepEqual((await ops(tot.orden)).map((x) => [x.tipo, x.monto]), [["reembolsar", 10000]]);
      assert.equal(await scalar("SELECT monto_reembolso FROM ordenes_reclamos WHERE id=$1", [tot.reclamo]), 10000);
      const par = await enDisputa(conCaptura);
      for (const malo of [15000, 0, -1, null, 20000])
        await rejectsHint(() => resolver(D, par.reclamo, "reembolso_parcial", malo), "PT422", "monto_invalido");
      const r4 = await resolver(D, par.reclamo, "reembolso_parcial", 5000);
      assert.deepEqual([r4.estado, (await ops(par.orden)).map((x) => [x.tipo, x.monto])], ["en_disputa", [["reembolsar", 5000]]]);
      const sin = await enDisputa(conCaptura);
      assert.deepEqual(await resolver(D, sin.reclamo, "sin_efecto"), { estado: "cobrada", operacion_id: null });
      assert.equal(await scalar("SELECT cerrada_at IS NOT NULL FROM ordenes_pago WHERE id=$1", [sin.orden]), true);
      await rejectsHint(() => resolver(D, sin.reclamo, "sin_efecto"), "PT409", "reclamo_cerrado");
      // Accion desconocida, reclamo desconocido.
      const otro = await enDisputa(conCaptura);
      await rejectsHint(() => resolver(D, otro.reclamo, "regalar"), "PT422", "accion_invalida");
      await rejectsHint(() => resolver(D, randomUUID(), "anular"), "PT404", "reclamo_no_disponible");
      await rejectsHint(() => resolver(D, otro.reclamo, "sin_efecto", null, "corta"), "PT422", "nota_requerida");
      assert.equal(await auditoria("resolver_reclamo_orden"), 5);
    });
  });

  await test("admin: un reclamo espera al contracargo y a la operacion en curso", async () => {
    await sinRastro(async () => {
      const cc = await enDisputa({ monto_capturado: 15000 });
      const contracargo = await scalar(`INSERT INTO pagos_contracargos(orden_id, proveedor, contracargo_externo_id)
        VALUES ($1, 'falso', 'dp_reclamo') RETURNING id`, [cc.orden]);
      const op = await enDisputa({ monto_capturado: 15000 });
      const reembolso = await scalar(
        "INSERT INTO pagos_operaciones(orden_id, tipo, monto) VALUES ($1, 'reembolsar', 15000) RETURNING id", [op.orden]);
      for (const r of ["reembolso_total", "reembolso_parcial", "sin_efecto"]) {
        const monto = r === "reembolso_parcial" ? 5000 : null;
        await rejectsHint(() => resolver(D, cc.reclamo, r, monto), "PT409", "contracargo_abierto");
        await rejectsHint(() => resolver(D, op.reclamo, r, monto), "PT409", "operacion_pendiente");
      }
      await db.query("UPDATE pagos_contracargos SET estado = 'ganado' WHERE id=$1", [contracargo]);
      assert.equal((await resolver(D, cc.reclamo, "sin_efecto")).estado, "cobrada");
      await db.query("UPDATE pagos_operaciones SET estado = 'fallo', resuelta_at = now() WHERE id=$1", [reembolso]);
      assert.equal((await resolver(D, op.reclamo, "reembolso_total")).estado, "en_disputa");
      assert.deepEqual((await ops(op.orden)).map((x) => [x.tipo, x.monto, x.estado]).sort(),
        [["reembolsar", 15000, "fallo"], ["reembolsar", 15000, "pendiente"]]);
    });
  });

  await test("admin: si la orden ya termino, el reclamo se cierra con lo que ya paso", async () => {
    await sinRastro(async () => {
      const TODOS = ["anular", "capturar", "reembolso_total", "reembolso_parcial", "sin_efecto"];
      for (const [estado, resultado] of [["cancelada", "anular"], ["reembolsada", "reembolso_total"], ["cobrada", "sin_efecto"]]) {
        const { orden, reclamo } = await enDisputa({}, estado);
        for (const otro of TODOS.filter((r) => r !== resultado))
          await rejectsHint(() => resolver(D, reclamo, otro, 100), "PT409", "resultado_no_aplicable");
        assert.deepEqual(await resolver(D, reclamo, resultado!), { estado, operacion_id: null }, estado);
        assert.deepEqual([await estadoDe(orden), await ops(orden)], [estado, []], "ni dinero ni cambio de estado");
        assert.deepEqual((await db.query("SELECT estado, resultado, monto_reembolso FROM ordenes_reclamos WHERE id=$1", [reclamo])).rows[0],
          { estado: "resuelto", resultado, monto_reembolso: null });
        assert.equal(await scalar(`SELECT count(*)::int FROM ordenes_historial
          WHERE orden_id=$1 AND evento='reclamo.resuelto' AND a IS NULL`, [orden]), 1);
        assert.equal(await scalar("SELECT atendida_por FROM pagos_alertas WHERE tipo='reclamo_abierto' AND orden_id=$1", [orden]), D);
      }
      const enCurso = await enDisputa({}, "captura_pendiente");
      for (const r of TODOS) await rejectsHint(() => resolver(D, enCurso.reclamo, r, 100), "PT409", "resultado_no_aplicable");
    });
  });

  await test("admin: con todo ya reembolsado, reembolso total cierra sin mover dinero", async () => {
    await sinRastro(async () => {
      const devuelto = { monto_capturado: 15000, monto_reembolsado: 15000 };
      const conReclamo = await enDisputa(devuelto);
      const sinReclamo = await enDisputaSinReclamo(devuelto);
      for (const [orden, cerrar] of [
        [conReclamo.orden, (r: string, m: number | null = null) => resolver(D, conReclamo.reclamo, r, m)],
        [sinReclamo, (r: string, m: number | null = null) => disputa(D, sinReclamo, r, m)],
      ] as const) {
        await rejectsHint(() => cerrar("sin_efecto"), "PT409", "resultado_no_aplicable");
        await rejectsHint(() => cerrar("reembolso_parcial", 100), "PT409", "resultado_no_aplicable");
        assert.deepEqual(await cerrar("reembolso_total"), { estado: "reembolsada", operacion_id: null });
        assert.deepEqual([await estadoDe(orden), await ops(orden)], ["reembolsada", []]);
      }
    });
  });

  await test("admin: resolver una disputa atiende todas las alertas de su caso", async () => {
    await sinRastro(async () => {
      const orden = await enDisputaSinReclamo({ monto_capturado: 15000 });
      const otra = await enDisputaSinReclamo({ monto_capturado: 15000 });
      for (const tipo of ["inconsistencia", "reembolso_fallido", "contracargo"])
        await db.query("INSERT INTO pagos_alertas(tipo, orden_id) VALUES ($1, $2)", [tipo, orden]);
      await disputa(D, orden, "sin_efecto");
      const abiertas = async (o: string) => (await db.query(
        "SELECT tipo FROM pagos_alertas WHERE orden_id=$1 AND atendida_at IS NULL ORDER BY tipo", [o])).rows.map((x: any) => x.tipo);
      assert.deepEqual([await abiertas(orden), await abiertas(otra)], [["contracargo"], ["fuera_de_banda"]]);
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_alertas WHERE orden_id=$1 AND atendida_por=$2 AND nota=$3",
        [orden, D, NOTA]), 3);
    });
  });

  await test("admin: disputa sin reclamo", async () => {
    await sinRastro(async () => {
      // Sin captura: anular, con la alerta atendida y su historial.
      const an = await enDisputaSinReclamo();
      const r1 = await disputa(D, an, "anular");
      assert.equal(r1.estado, "cancelada");
      assert.deepEqual((await ops(an)).map((x) => [x.id, x.tipo, x.monto]), [[r1.operacion_id, "anular", 15000]]);
      assert.equal(await scalar("SELECT atendida_por FROM pagos_alertas WHERE tipo='fuera_de_banda' AND orden_id=$1", [an]), D);
      assert.equal(await scalar(`SELECT count(*)::int FROM ordenes_historial
        WHERE orden_id=$1 AND evento='disputa.resuelta' AND de='en_disputa' AND a='cancelada'`, [an]), 1);
      await rejectsHint(() => disputa(D, an, "anular"), "PT409", "estado_no_permite");
      // Capturar: solo con codigo verificado.
      const cap = await enDisputaSinReclamo();
      await rejectsHint(() => disputa(D, cap, "capturar"), "PT409", "resultado_no_aplicable");
      await rejectsHint(() => disputa(D, cap, "sin_efecto"), "PT409", "resultado_no_aplicable");
      await verificar(cap);
      const r2 = await disputa(D, cap, "capturar");
      assert.deepEqual([r2.estado, (await ops(cap)).map((x) => [x.tipo, x.estado])],
        ["captura_pendiente", [["capturar", "pendiente"]]]);
      // Con captura: reembolsos y sin efecto.
      const conCaptura = { monto_capturado: 15000 };
      const tot = await enDisputaSinReclamo({ ...conCaptura, monto_reembolsado: 5000 });
      await rejectsHint(() => disputa(D, tot, "anular"), "PT409", "resultado_no_aplicable");
      const r3 = await disputa(D, tot, "reembolso_total");
      assert.deepEqual([r3.estado, (await ops(tot)).map((x) => [x.tipo, x.monto])], ["en_disputa", [["reembolsar", 10000]]]);
      // Con la operacion pendiente, el trabajador aun no termina: no se resuelve otra vez.
      await rejectsHint(() => disputa(D, tot, "sin_efecto"), "PT409", "operacion_pendiente");
      const par = await enDisputaSinReclamo(conCaptura);
      for (const malo of [15000, 0, -1, null])
        await rejectsHint(() => disputa(D, par, "reembolso_parcial", malo), "PT422", "monto_invalido");
      const sin = await enDisputaSinReclamo(conCaptura);
      assert.deepEqual(await disputa(D, sin, "sin_efecto"), { estado: "cobrada", operacion_id: null });
      // Con reclamo abierto va por resolver_reclamo_orden; con contracargo abierto, lo cierra el proveedor.
      const conReclamo = await enDisputa(conCaptura);
      await rejectsHint(() => disputa(D, conReclamo.orden, "sin_efecto"), "PT409", "reclamo_abierto");
      const conContracargo = await enDisputaSinReclamo(conCaptura);
      await db.query(`INSERT INTO pagos_contracargos(orden_id, proveedor, contracargo_externo_id)
        VALUES ($1, 'falso', $2)`, [conContracargo, `dp_${randomUUID().slice(0, 8)}`]);
      await rejectsHint(() => disputa(D, conContracargo, "sin_efecto"), "PT409", "contracargo_abierto");
      // Parte, no admin, accion, orden y nota.
      await db.query("INSERT INTO user_roles(user_id, role) VALUES ($1, 'admin')", [B]);
      const otra = await enDisputaSinReclamo(conCaptura);
      await rejectsHint(() => disputa(B, otra, "sin_efecto"), "42501", "admin_es_parte");
      await rejectsHint(() => disputa(A, otra, "sin_efecto"), "42501", "no_es_admin");
      await rejectsHint(() => disputa(D, otra, "regalar"), "PT422", "accion_invalida");
      await rejectsHint(() => disputa(D, randomUUID(), "anular"), "PT404", "orden_no_disponible");
      await rejectsHint(() => disputa(D, otra, "sin_efecto", null, "corta"), "PT422", "nota_requerida");
      assert.equal(await estadoDe(otra), "en_disputa");
      assert.equal(await auditoria("pagos_resolver_disputa"), 4);
      const fila = (await db.query(`SELECT metadata AS m FROM audit_log WHERE action='pagos.pagos_resolver_disputa'
        AND target_id=$1`, [sin])).rows[0] as any;
      assert.deepEqual(fila.m, { resultado: "sin_efecto", monto_reembolso: null, operacion_id: null, nota: NOTA });
    });
  });

  await test("admin: captura fallida y alertas", async () => {
    await sinRastro(async () => {
      const re = await ordenDentro(await nuevaVenta(), "captura_fallida");
      await db.query("INSERT INTO pagos_alertas(tipo, orden_id) VALUES ('captura_fallida', $1)", [re]);
      const r1 = await capturaFallida(D, re, "reintentar");
      assert.equal(r1.estado, "captura_pendiente");
      assert.deepEqual((await ops(re)).map((x) => [x.id, x.tipo, x.monto]), [[r1.operacion_id, "capturar", 15000]]);
      assert.equal(await scalar("SELECT atendida_at IS NOT NULL FROM pagos_alertas WHERE tipo='captura_fallida' AND orden_id=$1", [re]), true);
      const ca = await ordenDentro(await nuevaVenta(), "captura_fallida");
      const r2 = await capturaFallida(D, ca, "cancelar");
      assert.equal(r2.estado, "cancelada");
      assert.deepEqual((await ops(ca)).map((x) => [x.id, x.tipo]), [[r2.operacion_id, "anular"]]);
      const x = await ordenDentro(await nuevaVenta(), "captura_fallida");
      await rejectsHint(() => capturaFallida(D, x, "x"), "PT422", "accion_invalida");
      await rejectsHint(() => capturaFallida(D, re, "reintentar"), "PT409", "estado_no_permite");
      await rejectsHint(() => capturaFallida(D, randomUUID(), "reintentar"), "PT404", "orden_no_disponible");
      assert.equal(await auditoria("pagos_resolver_captura_fallida"), 2);
      // Alertas.
      const alerta = await scalar("INSERT INTO pagos_alertas(tipo, orden_id) VALUES ('inconsistencia', $1) RETURNING id", [x]);
      await servicioDentro("SELECT pagos_atender_alerta($1,$2,$3)", [D, alerta, NOTA]);
      assert.deepEqual((await db.query(`SELECT atendida_at = now() AS t, atendida_por, nota FROM pagos_alertas WHERE id=$1`, [alerta])).rows[0],
        { t: true, atendida_por: D, nota: NOTA });
      // Atendida, ya no cuenta como abierta: puede abrirse otra igual.
      assert.equal(await scalar("SELECT pagos_alertar('inconsistencia', $1)", [x]), true);
      await rejectsHint(() => servicioDentro("SELECT pagos_atender_alerta($1,$2,$3)", [D, randomUUID(), NOTA]), "PT404", "alerta_no_disponible");
      assert.equal(await auditoria("pagos_atender_alerta"), 1);
    });
  });

  await test("admin: su propia cuenta y sus propias alertas las atiende otro admin", async () => {
    await sinRastro(async () => {
      await db.query("INSERT INTO user_roles(user_id, role) VALUES ($1, 'admin')", [B]);
      await rejectsHint(() => desvincular(B, B), "42501", "admin_es_parte");
      const deCuenta = await alertaAbierta("vendedor_suspendido", { cuentaDeB: true });
      const deOrden = await alertaAbierta("inconsistencia", { orden: await ordenDentro(await nuevaVenta(), "cobrada") });
      for (const alerta of [deCuenta, deOrden]) {
        await rejectsHint(() => atender(B, alerta), "42501", "admin_es_parte");
        await atender(D, alerta);
        assert.equal(await scalar("SELECT atendida_por FROM pagos_alertas WHERE id=$1", [alerta]), D);
        await rejectsHint(() => atender(D, alerta), "PT404", "alerta_no_disponible");
      }
    });
  });

  await test("admin: reactivar una cuenta suspendida", async () => {
    await sinRastro(async () => {
      await rejectsHint(() => reactivar(D, B), "PT409", "estado_no_permite");
      for (const u of [C, randomUUID(), null]) await rejectsHint(() => reactivar(D, u), "PT404", "cuenta_no_disponible");
      await rejectsHint(() => reactivar(D, D), "42501", "admin_es_parte");
      await rejectsHint(() => reactivar(A, B), "42501", "no_es_admin");
      await suspender("codigos_fallidos");
      await rejectsHint(() => reactivar(D, B, "corta"), "PT422", "nota_requerida");
      const suspension = await alertaAbierta("vendedor_suspendido", { cuentaDeB: true });
      const deOrden = await alertaAbierta("fuera_de_banda",
        { orden: await ordenDentro(await nuevaVenta(), "en_disputa"), cuentaDeB: true });
      assert.deepEqual(await reactivar(D, B), { estado: "activa" });
      assert.deepEqual(await cuentaDeB(), { estado: "activa", motivo: null, puede_cobrar: true, desde_ahora: true });
      // Atiende la alerta de la suspension; la de una orden se queda para su disputa.
      assert.deepEqual((await db.query("SELECT atendida_por, nota FROM pagos_alertas WHERE id=$1", [suspension])).rows[0],
        { atendida_por: D, nota: NOTA });
      assert.equal(await scalar("SELECT atendida_at IS NULL FROM pagos_alertas WHERE id=$1", [deOrden]), true);
      const fila = (await db.query(`SELECT actor_id, target_type, target_id, metadata AS m FROM audit_log
        WHERE action='pagos.pagos_reactivar_cuenta'`)).rows as any[];
      assert.deepEqual(fila, [{ actor_id: D, target_type: "pagos_cuenta", target_id: B,
        m: { estado: "activa", motivo: "codigos_fallidos", nota: NOTA } }]);
      await rejectsHint(() => reactivar(D, B), "PT409", "estado_no_permite");
      // Si el proveedor aun no la deja cobrar, restringida; sin cuenta vinculada, pendiente.
      await suspender("fuera_de_banda", ", puede_cobrar=false");
      assert.deepEqual(await reactivar(D, B), { estado: "restringida" });
      await suspender("fuera_de_banda", ", puede_cobrar=false, cuenta_externa_id=NULL");
      assert.deepEqual(await reactivar(D, B), { estado: "pendiente" });
    });
  });

  await test("admin: reactivar deja atras los fallos de codigo", async () => {
    await sinRastro(async () => {
      const ordenes: string[] = [];
      for (const comprador of [A, C, D, E]) {
        const orden = await ordenDentro(await nuevaVenta({ comprador }), "autorizada");
        await db.query(`INSERT INTO ordenes_historial(orden_id, evento, actor_id, creado_at)
          SELECT $1::uuid, 'codigo.fallido', $2::uuid, $3::timestamptz FROM generate_series(1, 5)`, [orden, B, hace(1)]);
        ordenes.push(orden);
      }
      const codigo = (await actorDentro(E, "SELECT revelar_codigo_entrega($1)", [ordenes[3]])).codigo;
      const fallar = () => actorDentro(B, "SELECT validar_codigo_entrega($1,$2)",
        [ordenes[3], codigo === "000000" ? "111111" : "000000"]);
      const desde = (valor: string) => db.query(
        `UPDATE pagos_cuentas_vendedor SET codigos_contados_desde=${valor} WHERE user_id=$1`, [B]);
      await suspender("codigos_fallidos");
      assert.deepEqual(await reactivar(D, B), { estado: "activa" });
      assert.equal((await fallar()).ok, false);
      assert.equal((await cuentaDeB()).estado, "activa");
      // Los de despues de reactivarla si cuentan.
      await desde("now() - interval '2 hours'");
      assert.equal((await fallar()).ok, false);
      assert.equal((await cuentaDeB()).estado, "suspendida");
      // Una reactivacion de hace 60 dias no alarga la ventana de 30.
      await reactivar(D, B);
      await desde("now() - interval '60 days'");
      await db.query("ALTER TABLE ordenes_historial DISABLE TRIGGER USER");
      await db.query("UPDATE ordenes_historial SET creado_at=$2 WHERE orden_id=$1 AND evento='codigo.fallido'",
        [ordenes[0], hace(31 * 24)]);
      await db.query("ALTER TABLE ordenes_historial ENABLE TRIGGER USER");
      assert.equal((await fallar()).ok, false);
      assert.equal((await cuentaDeB()).estado, "activa");
    });
  });

  await test("admin: desvincular con orden viva", async () => {
    await sinRastro(async () => {
      const viva = await ordenDentro(await nuevaVenta(), "autorizada");
      await rejectsHint(() => desvincular(D, B), "PT409", "cuenta_con_ordenes_vivas");
      await retirar(viva);
      const antes = await scalar("SELECT vinculaciones FROM pagos_cuentas_vendedor WHERE user_id=$1", [B]);
      await desvincular(D, B);
      assert.deepEqual((await db.query(`SELECT cuenta_externa_id, estado, puede_cobrar, vinculaciones
        FROM pagos_cuentas_vendedor WHERE user_id=$1`, [B])).rows[0],
        { cuenta_externa_id: null, estado: "pendiente", puede_cobrar: false, vinculaciones: antes + 1 });
      await rejectsHint(() => desvincular(D, C), "PT404", "cuenta_no_disponible");
      // Una cuenta nueva se vincula por el camino de siempre.
      await servicioDentro("SELECT pagos_registrar_cuenta($1,'falso','acct_nueva_B')", [B]);
      assert.equal(await scalar("SELECT cuenta_externa_id FROM pagos_cuentas_vendedor WHERE user_id=$1", [B]), "acct_nueva_B");
      assert.equal(await auditoria("pagos_desvincular_cuenta"), 1);
      // Desvincular no levanta una suspension: se queda con su motivo hasta reactivarla.
      await suspender("fuera_de_banda");
      await desvincular(D, B);
      const { desde_ahora: _, ...cuenta } = await cuentaDeB();
      assert.deepEqual(cuenta, { estado: "suspendida", motivo: "fuera_de_banda", puede_cobrar: false });
    });
  });
}
