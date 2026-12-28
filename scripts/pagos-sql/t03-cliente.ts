/** T-03 (RPC de cliente): crear, puede_ofrecer, revelar, validar, cancelar y reclamos.
 * Cada prueba corre dentro de sinRastro y llama a los RPC con actorDentro (rol authenticated y el
 * sub del JWT), asi lo que deja (bitacora inmutable incluida) se deshace con la prueba. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  A, B, C, D, E, actorDentro, asAnon, chat, cuentaPiloto, db, en, fallarAlInsertar, forzarOrden, hace, migration,
  nombreReversa, nuevaVenta, ordenDentro, pa, pf, ps, pv, quitarLoDeDespues, rejects, rejectsHint, retirar, reversa,
  scalar, sinRastro, test, tramo,
} from "./base";

/** La migracion de T-03. */
export const CLIENTE_MIGRACION = "20261217090200_pagos_rpc_cliente.sql";
/** La respuesta a un reclamo avisa en el chat. */
export const RESPUESTA_MIGRACION = "20261227000900_pagos_aviso_de_respuesta.sql";

/** Las RPC de cliente: solo authenticated las ejecuta. */
export const RPC_CLIENTE = [
  "pagos_puede_ofrecer(uuid)",
  "crear_orden_protegida(uuid)",
  "revelar_codigo_entrega(uuid)",
  "validar_codigo_entrega(uuid,text)",
  "cancelar_orden(uuid,text)",
  "abrir_reclamo_orden(uuid,text,text,text[])",
  "responder_reclamo_orden(uuid,text)",
];
export const FUNCIONES_T03 = ["crear_orden_protegida", "revelar_codigo_entrega", "validar_codigo_entrega",
  "cancelar_orden", "abrir_reclamo_orden", "responder_reclamo_orden"];

const crear = "SELECT crear_orden_protegida($1)";
const revelar = "SELECT revelar_codigo_entrega($1)";
const validar = "SELECT validar_codigo_entrega($1,$2)";
const cancelar = "SELECT cancelar_orden($1,$2)";
const reclamar = "SELECT abrir_reclamo_orden($1,$2,$3,$4::text[])";
const responder = "SELECT responder_reclamo_orden($1,$2)";
const ofrecer = "SELECT pagos_puede_ofrecer($1)";
const DESCRIPCION = "No llego el producto acordado";
const RESPUESTA = "Lo entregue en la mano a las 5";

const estadoDe = (o: string): Promise<string> => scalar("SELECT estado FROM ordenes_pago WHERE id=$1", [o]);
const codigoDe = (o: string): Promise<any> =>
  db.query("SELECT * FROM ordenes_codigo_entrega WHERE orden_id=$1", [o]).then((r) => r.rows[0]);
const otro = (codigo: string): string => (codigo === "000000" ? "111111" : "000000");

/** Orden autorizada de A con B (o de la venta dada) y su codigo revelado por A. */
async function conCodigo(venta?: string, extra: Record<string, unknown> = {}): Promise<{ orden: string; codigo: string }> {
  const orden = await ordenDentro(venta ?? await nuevaVenta(), "autorizada", extra);
  const r = await actorDentro(A, revelar, [orden]);
  return { orden, codigo: r.codigo };
}

/** Como conCodigo, con otro comprador. */
async function conCodigoDe(comprador: string): Promise<{ orden: string; codigo: string }> {
  const orden = await ordenDentro(await nuevaVenta({ comprador }), "autorizada");
  return { orden, codigo: (await actorDentro(comprador, revelar, [orden])).codigo };
}

/** `n` fallos de codigo de B en la orden, anotados hace `horas`, sin pasar por validar. */
async function anotarFallos(orden: string, n: number, horas: number): Promise<void> {
  await db.query(`INSERT INTO ordenes_historial(orden_id, evento, actor_id, creado_at)
    SELECT $1::uuid, 'codigo.fallido', $2::uuid, $4::timestamptz FROM generate_series(1, $3::int)`,
    [orden, B, n, hace(horas)]);
}
const pasarBloqueo = (orden: string): Promise<unknown> => db.query(
  "UPDATE ordenes_codigo_entrega SET bloqueado_hasta = now() - interval '1 second' WHERE orden_id=$1", [orden]);
const cuentaDeB = (): Promise<any> =>
  db.query("SELECT estado, suspendida_motivo AS motivo FROM pagos_cuentas_vendedor WHERE user_id=$1", [B])
    .then((r: any) => r.rows[0]);
const alertasDeSuspension = (): Promise<number> => scalar(`SELECT count(*)::int FROM pagos_alertas a
  JOIN pagos_cuentas_vendedor c ON c.id=a.cuenta_id
  WHERE a.tipo='vendedor_suspendido' AND c.user_id=$1 AND a.atendida_at IS NULL`, [B]);

/** Falla `n` veces con un codigo incorrecto; devuelve la ultima respuesta. */
async function fallar(orden: string, codigo: string, n: number): Promise<any> {
  let r: any;
  for (let i = 0; i < n; i++) r = await actorDentro(B, validar, [orden, otro(codigo)]);
  return r;
}

export async function pruebasCliente(): Promise<void> {
  await test("crear: solo el comprador y una orden por venta", async () => {
    await sinRastro(async () => {
      const v = await nuevaVenta({ precio: 150 });
      await rejectsHint(() => actorDentro(C, crear, [v]), "PT404", "venta_no_disponible");
      await rejectsHint(() => actorDentro(B, crear, [v]), "PT404", "venta_no_disponible");
      await rejectsHint(() => actorDentro(null, crear, [v]), "42501", "no_autorizado");
      await rejectsHint(() => actorDentro(A, crear, [randomUUID()]), "PT404", "venta_no_disponible");
      const r1 = await actorDentro(A, crear, [v]);
      const r2 = await actorDentro(A, crear, [v]);
      assert.equal(r1.estado, "pendiente_pago"); assert.equal(r1.repetida, false);
      assert.equal(r2.orden_id, r1.orden_id); assert.equal(r2.repetida, true);
      assert.equal(await scalar("SELECT monto_autorizado FROM ordenes_pago WHERE id=$1", [r1.orden_id]), 15000);
      assert.equal(await scalar("SELECT modo_cobro FROM sale_confirmations WHERE id=$1", [v]), "protegido");
      assert.equal(await scalar("SELECT count(*)::int FROM ordenes_pago WHERE sale_confirmation_id=$1", [v]), 1);
      // La orden copia partes, cuenta y plazos del momento, y la bitacora la anota.
      const o = (await db.query(`SELECT buyer_id, seller_id, proveedor, cuenta_externa_id, clase_plazo, tipo_entrega,
        pagar_antes_de = creada_at + interval '12 hours' AS plazo FROM ordenes_pago WHERE id=$1`, [r1.orden_id])).rows[0];
      assert.deepEqual(o, { buyer_id: A, seller_id: B, proveedor: "falso", cuenta_externa_id: "acct_falso_B",
        clase_plazo: "general", tipo_entrega: "pickup", plazo: true });
      assert.deepEqual((await db.query("SELECT de, a, evento, actor_id FROM ordenes_historial WHERE orden_id=$1",
        [r1.orden_id])).rows, [{ de: null, a: "pendiente_pago", evento: "orden.creada", actor_id: A }]);
      // Ya protegida y cerrada, la misma venta devuelve la orden en cualquier estado.
      await forzarOrden(r1.orden_id, { estado: "cancelada", cerrada_at: new Date().toISOString() });
      assert.equal((await actorDentro(A, crear, [v])).estado, "cancelada");
      // Anon no puede ni llamarla.
      for (const f of RPC_CLIENTE) {
        assert.equal(await scalar("SELECT has_function_privilege('anon', $1, 'EXECUTE')", [`public.${f}`]), false, f);
        assert.equal(await scalar("SELECT has_function_privilege('service_role', $1, 'EXECUTE')", [`public.${f}`]), false, f);
        assert.equal(await scalar("SELECT has_function_privilege('authenticated', $1, 'EXECUTE')", [`public.${f}`]), true, f);
      }
    });
    await rejects(() => asAnon("SELECT crear_orden_protegida(gen_random_uuid())"), "42501");
  });

  await test("crear: elegibilidad", async () => {
    await sinRastro(async () => {
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ iniciador: A })]), "PT409", "venta_no_elegible");
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ tipoEntrega: "envio" })]), "PT409", "entrega_no_permitida");
      const nula = await actorDentro(A, crear, [await nuevaVenta({ tipoEntrega: null })]);
      assert.equal(await scalar("SELECT tipo_entrega FROM ordenes_pago WHERE id=$1", [nula.orden_id]), "pickup");
      await retirar(nula.orden_id);
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ producto: pv })]), "PT409", "categoria_no_permitida");
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ producto: ps })]), "PT409", "categoria_no_permitida");
      // Una categoria sin fila en pagos_categorias tampoco.
      await db.query("UPDATE products_services SET categoria='inventada' WHERE id=$1", [ps]);
      await db.query("UPDATE products_services SET tipo='producto' WHERE id=$1", [ps]);
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ producto: ps })]), "PT409", "categoria_no_permitida");
      const comida = await actorDentro(A, crear, [await nuevaVenta({ producto: pf })]);
      assert.equal(await scalar(`SELECT clase_plazo || ':' || (pagar_antes_de = creada_at + interval '30 minutes')
        FROM ordenes_pago WHERE id=$1`, [comida.orden_id]), "comida:true");
      await retirar(comida.orden_id);
      // Venta que ya no esta pendiente.
      const cerrada = await nuevaVenta();
      await db.query("UPDATE sale_confirmations SET status='expired' WHERE id=$1", [cerrada]);
      await rejectsHint(() => actorDentro(A, crear, [cerrada]), "PT409", "venta_no_pendiente");
      // Vendedor y cuenta.
      const v = await nuevaVenta();
      await cuentaPiloto({ habilitado: false });
      await rejectsHint(() => actorDentro(A, crear, [v]), "PT409", "vendedor_no_habilitado");
      await cuentaPiloto();
      await db.query("UPDATE profiles SET is_hidden=true WHERE id=$1", [B]);
      await rejectsHint(() => actorDentro(A, crear, [v]), "PT409", "vendedor_no_habilitado");
      await db.query("UPDATE profiles SET is_hidden=false WHERE id=$1", [B]);
      await cuentaPiloto({ estado: "restringida" });
      await rejectsHint(() => actorDentro(A, crear, [v]), "PT409", "cobro_suspendido");
      await cuentaPiloto({ puedeCobrar: false });
      await rejectsHint(() => actorDentro(A, crear, [v]), "PT409", "cobro_suspendido");
      await cuentaPiloto({ cuenta: null });
      await rejectsHint(() => actorDentro(A, crear, [v]), "PT409", "cobro_suspendido");
      await db.query("DELETE FROM pagos_cuentas_vendedor WHERE user_id=$1", [B]);
      await rejectsHint(() => actorDentro(A, crear, [v]), "PT409", "vendedor_no_habilitado");
      await cuentaPiloto();
      // Monto.
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ precio: 9.99 })]), "PT422", "monto_fuera_de_rango");
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ precio: 1500.01 })]), "PT422", "monto_fuera_de_rango");
      // Bloqueo en cualquier sentido y comprador oculto.
      await db.query("INSERT INTO user_blocks VALUES ($1,$2)", [B, A]);
      await rejectsHint(() => actorDentro(A, crear, [v]), "PT404", "venta_no_disponible");
      await db.query("DELETE FROM user_blocks");
      await db.query("INSERT INTO user_blocks VALUES ($1,$2)", [A, B]);
      await rejectsHint(() => actorDentro(A, crear, [v]), "PT404", "venta_no_disponible");
      await db.query("DELETE FROM user_blocks");
      await db.query("UPDATE profiles SET is_hidden=true WHERE id=$1", [A]);
      await rejectsHint(() => actorDentro(A, crear, [v]), "42501", "cuenta_suspendida");
      await db.query("UPDATE profiles SET is_hidden=false WHERE id=$1", [A]);
      assert.equal((await actorDentro(A, crear, [v])).repetida, false);
    });
  });

  await test("crear: topes", async () => {
    await sinRastro(async () => {
      // Primeras ventas: hasta $500.
      await cuentaPiloto({ ok: 0 });
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ precio: 600 })]), "PT409", "tope_primeras_ventas");
      const quinientos = await actorDentro(A, crear, [await nuevaVenta({ precio: 500 })]);
      await retirar(quinientos.orden_id);
      await cuentaPiloto({ ok: 4 });
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ precio: 500.01 })]), "PT409", "tope_primeras_ventas");
      await cuentaPiloto();
      // spec: el vendedor con $4,000 en 7 dias; dos de $800: la primera crea, la segunda no.
      const previa = await ordenDentro(await nuevaVenta({ comprador: E, precio: 4000 }), "cobrada");
      const uno = await actorDentro(A, crear, [await nuevaVenta({ precio: 800 })]);
      await rejectsHint(async () => actorDentro(C, crear, [await nuevaVenta({ comprador: C, precio: 800 })]),
        "PT409", "tope_semanal_vendedor");
      // Cancelada, expirada o de hace 8 dias no cuentan.
      for (const cambio of [{ estado: "cancelada" }, { estado: "expirada" }, { creada_at: hace(8 * 24) }]) {
        await forzarOrden(previa, { estado: "cobrada", creada_at: en(0) });
        await rejectsHint(async () => actorDentro(C, crear, [await nuevaVenta({ comprador: C, precio: 800 })]),
          "PT409", "tope_semanal_vendedor");
        await forzarOrden(previa, cambio);
        const r = await actorDentro(C, crear, [await nuevaVenta({ comprador: C, precio: 800 })]);
        assert.equal(r.repetida, false, JSON.stringify(cambio));
        await retirar(r.orden_id);
      }
      await retirar(previa, uno.orden_id);
      // Comprador: 2 vivas.
      const v1 = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      const v2 = await ordenDentro(await nuevaVenta(), "autorizada");
      const tercera = await nuevaVenta();
      await rejectsHint(() => actorDentro(A, crear, [tercera]), "PT409", "tope_ordenes_abiertas");
      await forzarOrden(v2, { estado: "cobrada", cerrada_at: new Date().toISOString() }); // cobrada no es viva
      const r3 = await actorDentro(A, crear, [tercera]);
      await retirar(v1, v2, r3.orden_id);
      // Comprador: $3,000 en 7 dias.
      const gasto = await ordenDentro(await nuevaVenta({ precio: 2900 }), "cobrada");
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta({ precio: 150 })]), "PT409", "tope_semanal_comprador");
      const justo = await actorDentro(A, crear, [await nuevaVenta({ precio: 100 })]);
      await retirar(gasto, justo.orden_id);
      // 5 autorizaciones fallidas en 24 h (fallida o rechazada).
      const fallida = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      await retirar(fallida);
      const anotar = "INSERT INTO ordenes_historial(orden_id, evento, creado_at) VALUES ($1, $2, $3)";
      for (const ev of ["reserva.fallida", "reserva.rechazada", "reserva.fallida", "reserva.fallida"])
        await db.query(anotar, [fallida, ev, new Date().toISOString()]);
      await db.query(anotar, [fallida, "reserva.fallida", new Date(Date.now() - 25 * 3_600_000).toISOString()]);
      const cuatro = await actorDentro(A, crear, [await nuevaVenta()]);
      await retirar(cuatro.orden_id);
      await db.query(anotar, [fallida, "reserva.rechazada", new Date().toISOString()]);
      await rejectsHint(async () => actorDentro(A, crear, [await nuevaVenta()]), "PT409", "demasiados_intentos");
      // E no hereda los fallos de A.
      const deE = await actorDentro(E, crear, [await nuevaVenta({ comprador: E })]);
      assert.equal(deE.repetida, false);
    });
  });

  await test("puede_ofrecer: solo un booleano para el comprador", async () => {
    await sinRastro(async () => {
      const v = await nuevaVenta();
      assert.equal(await actorDentro(A, ofrecer, [v]), true);
      assert.equal(await actorDentro(B, ofrecer, [v]), false);
      assert.equal(await actorDentro(C, ofrecer, [v]), false);
      assert.equal(await actorDentro(null, ofrecer, [v]), false);
      assert.equal(await actorDentro(A, ofrecer, [randomUUID()]), false);
      assert.equal(await actorDentro(A, ofrecer, [null]), false);
      assert.equal(await actorDentro(A, ofrecer, [await nuevaVenta({ iniciador: A })]), false);
      assert.equal(await actorDentro(A, ofrecer, [await nuevaVenta({ producto: pv })]), false);
      assert.equal(await actorDentro(A, ofrecer, [await nuevaVenta({ precio: 2000 })]), false);
      // Los topes no cuentan: con 2 vivas se sigue ofreciendo.
      const vivas = [await ordenDentro(await nuevaVenta(), "autorizada"), await ordenDentro(await nuevaVenta(), "autorizada")];
      assert.equal(await actorDentro(A, ofrecer, [v]), true);
      await retirar(...vivas);
      await cuentaPiloto({ estado: "suspendida" });
      assert.equal(await actorDentro(A, ofrecer, [v]), false);
      await cuentaPiloto();
      await actorDentro(A, crear, [v]);
      assert.equal(await actorDentro(A, ofrecer, [v]), false); // ya protegida
    });
  });

  await test("revelar: solo el comprador, reemplaza el codigo, maximo 10", async () => {
    await sinRastro(async () => {
      const pendiente = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      await rejectsHint(() => actorDentro(A, revelar, [pendiente]), "PT409", "orden_no_autorizada");
      const o = await ordenDentro(await nuevaVenta(), "autorizada");
      await rejectsHint(() => actorDentro(C, revelar, [o]), "PT404", "orden_no_disponible");
      await rejectsHint(() => actorDentro(B, revelar, [o]), "PT404", "orden_no_disponible");
      await rejectsHint(() => actorDentro(null, revelar, [o]), "42501", "no_autorizado");
      const r1 = await actorDentro(A, revelar, [o]);
      assert.match(r1.codigo, /^\d{6}$/);
      assert.equal(r1.revelaciones_restantes, 9);
      assert.equal(await scalar("SELECT vence_at = now() + interval '60 minutes' FROM ordenes_codigo_entrega WHERE orden_id=$1", [o]), true);
      assert.equal(await scalar("SELECT ($1::jsonb->>'vence_at')::timestamptz = now() + interval '60 minutes'", [JSON.stringify(r1)]), true);
      const h1 = (await codigoDe(o)).codigo_hmac;
      assert.equal(h1, await scalar("SELECT pagos_hmac_codigo($1,$2)", [o, r1.codigo]));
      // La bitacora anota la revelacion sin el codigo.
      const ev = (await db.query("SELECT evento, datos::text FROM ordenes_historial WHERE orden_id=$1", [o])).rows as any[];
      assert.deepEqual(ev.map((e) => e.evento), ["codigo.revelado"]);
      assert.ok(!ev[0].datos.includes(r1.codigo));
      const r2 = await actorDentro(A, revelar, [o]);
      assert.equal(r2.revelaciones_restantes, 8);
      assert.notEqual((await codigoDe(o)).codigo_hmac, h1);
      if (r2.codigo !== r1.codigo)
        assert.equal((await actorDentro(B, validar, [o, r1.codigo])).ok, false);
      // Revelar con el codigo congelado lo reemplaza sin levantar el bloqueo.
      await db.query(`UPDATE ordenes_codigo_entrega SET congelado=true, intentos_fallidos=10,
        bloqueado_hasta=now() + interval '7 minutes' WHERE orden_id=$1`, [o]);
      await actorDentro(A, revelar, [o]);
      const c = await codigoDe(o);
      assert.equal(c.congelado, false); assert.equal(c.intentos_fallidos, 0);
      assert.equal(await scalar("SELECT bloqueado_hasta = now() + interval '7 minutes' FROM ordenes_codigo_entrega WHERE orden_id=$1", [o]), true);
      await db.query("UPDATE ordenes_codigo_entrega SET revelaciones=9 WHERE orden_id=$1", [o]);
      assert.equal((await actorDentro(A, revelar, [o])).revelaciones_restantes, 0);
      await rejectsHint(() => actorDentro(A, revelar, [o]), "PT409", "limite_revelaciones");
      assert.equal((await codigoDe(o)).revelaciones, 10);
      // Ni el comprador ve la tabla de codigos.
      await rejects(() => actorDentro(A, "SELECT count(*) FROM ordenes_codigo_entrega"), "42501");
    });
  });

  await test("validar: contador, bloqueo y congelado", async () => {
    await sinRastro(async () => {
      const { orden: o, codigo } = await conCodigo();
      let r = await actorDentro(B, validar, [o, otro(codigo)]);
      assert.deepEqual(r, { ok: false, motivo: "codigo_incorrecto", intentos_restantes: 4, bloqueado_hasta: null, congelado: false });
      r = await fallar(o, codigo, 4);
      assert.equal(r.intentos_restantes, 0);
      assert.equal(await scalar("SELECT ($1::jsonb->>'bloqueado_hasta')::timestamptz = now() + interval '15 minutes'",
        [JSON.stringify(r)]), true);
      await rejectsHint(() => actorDentro(B, validar, [o, codigo]), "PT409", "codigo_bloqueado");
      assert.equal((await codigoDe(o)).intentos_fallidos, 5);
      await db.query("UPDATE ordenes_codigo_entrega SET bloqueado_hasta = now() - interval '1 second' WHERE orden_id=$1", [o]);
      assert.equal((await fallar(o, codigo, 1)).intentos_restantes, 4);
      r = await fallar(o, codigo, 4);
      assert.equal(r.congelado, true); assert.equal(r.intentos_restantes, 0);
      // Congelado y bloqueado a la vez: responde congelado, porque esperar no sirve sin otro codigo.
      await rejectsHint(() => actorDentro(B, validar, [o, codigo]), "PT409", "codigo_congelado");
      await pasarBloqueo(o);
      await rejectsHint(() => actorDentro(B, validar, [o, codigo]), "PT409", "codigo_congelado");
      assert.equal(await scalar("SELECT count(*)::int FROM ordenes_historial WHERE orden_id=$1 AND evento='codigo.fallido'", [o]), 10);
      assert.equal(await scalar("SELECT estado FROM pagos_cuentas_vendedor WHERE user_id=$1", [B]), "activa");
      const { orden: o3, codigo: c3 } = await conCodigo();
      await cuentaPiloto({ estado: "suspendida" });
      await rejectsHint(() => actorDentro(B, validar, [o3, c3]), "PT409", "cobro_suspendido");
      await cuentaPiloto();
      // Formato, sin codigo, vencido, otras personas.
      await rejectsHint(() => actorDentro(B, validar, [o3, "abc"]), "PT422", "codigo_invalido");
      await rejectsHint(() => actorDentro(B, validar, [o3, "1234567"]), "PT422", "codigo_invalido");
      await rejectsHint(() => actorDentro(B, validar, [o3, null]), "PT422", "codigo_invalido");
      const sin = await ordenDentro(await nuevaVenta(), "autorizada");
      await rejectsHint(() => actorDentro(B, validar, [sin, "123456"]), "PT409", "sin_codigo");
      await db.query("UPDATE ordenes_codigo_entrega SET vence_at = now() - interval '1 second' WHERE orden_id=$1", [o3]);
      await rejectsHint(() => actorDentro(B, validar, [o3, c3]), "PT409", "codigo_vencido");
      await rejectsHint(() => actorDentro(A, validar, [o3, c3]), "PT404", "orden_no_disponible");
      await rejectsHint(() => actorDentro(C, validar, [o3, c3]), "PT404", "orden_no_disponible");
      await rejectsHint(() => actorDentro(null, validar, [o3, c3]), "42501", "no_autorizado");
      await db.query("UPDATE profiles SET is_hidden=true WHERE id=$1", [B]);
      await rejectsHint(() => actorDentro(B, validar, [o3, c3]), "42501", "cuenta_suspendida");
      await db.query("UPDATE profiles SET is_hidden=false WHERE id=$1", [B]);
      const pendiente = await ordenDentro(await nuevaVenta(), "pendiente_pago");
      await rejectsHint(() => actorDentro(B, validar, [pendiente, "123456"]), "PT409", "orden_no_autorizada");
    });
  });

  await test("validar: 20 fallos en 30 dias suspenden, hasta 5 por comprador", async () => {
    await sinRastro(async () => {
      // A solo: 10 fallos en cada una de dos ordenes cuentan 5 y la cuenta sigue activa.
      for (let i = 0; i < 2; i++) {
        const { orden, codigo } = await conCodigoDe(A);
        await fallar(orden, codigo, 5);
        await pasarBloqueo(orden);
        await fallar(orden, codigo, 5);
      }
      assert.deepEqual(await cuentaDeB(), { estado: "activa", motivo: null });
      // Fuera de la cuenta: los de hace mas de 30 dias y los de las ordenes de otro vendedor.
      const { orden: deE, codigo: codigoE } = await conCodigoDe(E);
      await anotarFallos(deE, 5, 31 * 24);
      await anotarFallos(await ordenDentro(await nuevaVenta({ producto: pa, comprador: E }), "autorizada"), 5, 1);
      // C con sus 5 de hace 29 dias, D con 5 y E con 4: 19. El quinto de E suspende y alerta.
      await anotarFallos((await conCodigoDe(C)).orden, 5, 29 * 24);
      await anotarFallos((await conCodigoDe(D)).orden, 5, 1);
      await fallar(deE, codigoE, 4);
      assert.deepEqual(await cuentaDeB(), { estado: "activa", motivo: null });
      assert.equal(await alertasDeSuspension(), 0);
      await fallar(deE, codigoE, 1);
      assert.deepEqual(await cuentaDeB(), { estado: "suspendida", motivo: "codigos_fallidos" });
      assert.equal(await alertasDeSuspension(), 1);
    });
  });

  await test("validar: sin comprador, cada orden cuenta por su lado", async () => {
    await sinRastro(async () => {
      // Dos ordenes de E, que se dio de baja: 5 y 5 (la primera tiene 7). Con 5 de A y 4 de D, 19.
      const sinComprador = [(await conCodigoDe(E)).orden, (await conCodigoDe(E)).orden];
      for (const o of sinComprador) await forzarOrden(o, { buyer_id: null });
      await anotarFallos(sinComprador[0], 7, 1);
      await anotarFallos(sinComprador[1], 5, 1);
      await anotarFallos((await conCodigoDe(A)).orden, 5, 1);
      const { orden, codigo } = await conCodigoDe(D);
      await fallar(orden, codigo, 4);
      assert.deepEqual(await cuentaDeB(), { estado: "activa", motivo: null });
      await fallar(orden, codigo, 1);
      assert.deepEqual(await cuentaDeB(), { estado: "suspendida", motivo: "codigos_fallidos" });
    });
  });

  await test("validar: exito crea una sola operacion capturar", async () => {
    await sinRastro(async () => {
      const { orden: o, codigo } = await conCodigo();
      const conEspacios = `${codigo.slice(0, 2)} ${codigo.slice(2, 4)} ${codigo.slice(4)}`;
      const r = await actorDentro(B, validar, [o, conEspacios]);
      assert.equal(r.ok, true);
      assert.equal(await estadoDe(o), "captura_pendiente");
      const c = await codigoDe(o);
      assert.equal(c.codigo_hmac, null); assert.ok(c.verificado_at);
      const ops = (await db.query(`SELECT id, tipo, monto, estado, siguiente_intento_at > now() AS espera, actor_id
        FROM pagos_operaciones WHERE orden_id=$1`, [o])).rows;
      assert.deepEqual(ops, [{ id: r.operacion_id, tipo: "capturar", monto: 15000, estado: "pendiente", espera: true, actor_id: B }]);
      await rejectsHint(() => actorDentro(B, validar, [o, codigo]), "PT409", "orden_no_autorizada");
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_operaciones WHERE orden_id=$1", [o]), 1);
      assert.deepEqual((await db.query(`SELECT de, a, evento FROM ordenes_historial WHERE orden_id=$1 AND a IS NOT NULL`, [o])).rows,
        [{ de: "autorizada", a: "captura_pendiente", evento: "codigo.verificado" }]);
      // Guiones y digitos de ancho completo tambien.
      const { orden: o2, codigo: c2 } = await conCodigo();
      const ancho = [...c2].map((d) => String.fromCharCode(0xff10 + Number(d))).join("");
      assert.equal((await actorDentro(B, validar, [o2, `${ancho.slice(0, 3)}-${ancho.slice(3)}`])).ok, true);
    });
  });

  await test("validar con otra cuenta", async () => {
    await sinRastro(async () => {
      await cuentaPiloto({ cuenta: "acct_nuevo" });
      const { orden: o, codigo } = await conCodigo(undefined, { cuenta_externa_id: "acct_viejo" });
      await rejectsHint(() => actorDentro(B, validar, [o, codigo]), "PT409", "cuenta_no_coincide");
      await cuentaPiloto({ cuenta: "acct_nuevo", estado: "suspendida" });
      const { orden: o2, codigo: c2 } = await conCodigo(undefined, { cuenta_externa_id: "acct_nuevo" });
      await rejectsHint(() => actorDentro(B, validar, [o2, c2]), "PT409", "cobro_suspendido");
      await cuentaPiloto({ cuenta: "acct_nuevo", puedeCobrar: false });
      await rejectsHint(() => actorDentro(B, validar, [o2, c2]), "PT409", "cobro_suspendido");
      // Sin fila de cuenta, tampoco.
      await db.query("UPDATE pagos_cuentas_vendedor SET user_id=NULL WHERE user_id=$1", [B]);
      await rejectsHint(() => actorDentro(B, validar, [o2, c2]), "PT409", "cuenta_no_coincide");
      // Cancelar sigue funcionando, y nada se cobro.
      assert.equal((await actorDentro(B, cancelar, [o, null])).estado, "cancelada");
      assert.equal((await actorDentro(A, cancelar, [o2, "cambio_de_planes"])).estado, "cancelada");
      assert.equal(await scalar(`SELECT count(*)::int FROM pagos_operaciones WHERE orden_id IN ($1,$2) AND tipo='capturar'`, [o, o2]), 0);
    });
  });

  await test("cancelar: partes, estados e idempotencia", async () => {
    await sinRastro(async () => {
      const v = await nuevaVenta();
      const o = await ordenDentro(v, "pendiente_pago");
      await rejectsHint(() => actorDentro(C, cancelar, [o, null]), "PT404", "orden_no_disponible");
      await rejectsHint(() => actorDentro(A, cancelar, [o, "x"]), "PT422", "motivo_invalido");
      await rejectsHint(() => actorDentro(null, cancelar, [o, null]), "42501", "no_autorizado");
      assert.deepEqual(await actorDentro(A, cancelar, [o, null]), { estado: "cancelada", operacion_id: null });
      assert.deepEqual((await db.query("SELECT status::text, cancelled_by, cancel_reason FROM sale_confirmations WHERE id=$1", [v])).rows[0],
        { status: "cancelled", cancelled_by: A, cancel_reason: "pago_al_recibir" });
      assert.deepEqual(await actorDentro(B, cancelar, [o, "otro"]), { estado: "cancelada", operacion_id: null });
      const w = await nuevaVenta();
      const p = await ordenDentro(w, "autorizada");
      const r = await actorDentro(B, cancelar, [p, "no_se_presento"]);
      assert.equal(r.estado, "cancelada");
      assert.deepEqual((await db.query("SELECT id, tipo, monto, estado, siguiente_intento_at > now() AS espera FROM pagos_operaciones WHERE orden_id=$1", [p])).rows,
        [{ id: r.operacion_id, tipo: "anular", monto: 15000, estado: "pendiente", espera: true }]);
      assert.equal(await scalar("SELECT cancelled_by FROM sale_confirmations WHERE id=$1", [w]), B);
      assert.deepEqual(await actorDentro(A, cancelar, [p, null]), r);
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_operaciones WHERE orden_id=$1", [p]), 1);
      assert.equal(await scalar("SELECT count(*)::int FROM ordenes_historial WHERE orden_id=$1", [p]), 1);
      for (const estado of ["captura_pendiente", "captura_fallida", "cobrada", "en_disputa", "expirada", "reembolsada"]) {
        const q = await ordenDentro(await nuevaVenta(), estado);
        await rejectsHint(() => actorDentro(A, cancelar, [q, null]), "PT409", "estado_no_permite");
        await retirar(q);
      }
      // autorizada con codigo verificado (no deberia pasar, pero no se cancela).
      const { orden: verificada } = await conCodigo();
      await db.query("UPDATE ordenes_codigo_entrega SET verificado_at=now(), codigo_hmac=NULL WHERE orden_id=$1", [verificada]);
      await rejectsHint(() => actorDentro(A, cancelar, [verificada, null]), "PT409", "estado_no_permite");
    });
  });

  await test("reclamos: estados, plazos, evidencia y respuesta", async () => {
    await sinRastro(async () => {
      for (const estado of ["pendiente_pago", "captura_pendiente", "cancelada", "expirada", "reembolsada"]) {
        const q = await ordenDentro(await nuevaVenta(), estado);
        await rejectsHint(() => actorDentro(A, reclamar, [q, "no_recibido", DESCRIPCION, "{}"]), "PT409", "estado_no_permite");
        await retirar(q);
      }
      // autorizada, con chat y evidencia valida.
      const v = await nuevaVenta({ chat });
      const o = await ordenDentro(v, "autorizada");
      const foto = (dueno: string, ch: string = chat) => `${ch}/${dueno}/${randomUUID()}.webp`;
      const buenas = [foto(A), foto(A)];
      for (const ruta of buenas) await db.query("INSERT INTO storage.objects VALUES ('chat-media', $1)", [ruta]);
      const sinObjeto = foto(A);
      const otroChat = foto(A, randomUUID());
      await db.query("INSERT INTO storage.objects VALUES ('chat-media', $1)", [otroChat]);
      const otroBucket = foto(A);
      await db.query("INSERT INTO storage.objects VALUES ('avatars', $1)", [otroBucket]);
      const deB = foto(B);
      await db.query("INSERT INTO storage.objects VALUES ('chat-media', $1)", [deB]);
      for (const mala of [[sinObjeto], [otroChat], [otroBucket], [deB], [...buenas, buenas[0], buenas[1]],
        [`${chat}/${A}/../x.webp`], [`${buenas[0]}.png`]])
        await rejectsHint(() => actorDentro(A, reclamar, [o, "no_recibido", DESCRIPCION, `{${mala.map((m) => `"${m}"`).join(",")}}`]),
          "PT422", "evidencia_invalida");
      await rejectsHint(() => actorDentro(A, reclamar, [o, "no_recibido", "123456789", "{}"]), "PT422", "descripcion_invalida");
      await rejectsHint(() => actorDentro(A, reclamar, [o, "no_recibido", "x".repeat(1001), "{}"]), "PT422", "descripcion_invalida");
      await rejectsHint(() => actorDentro(A, reclamar, [o, "arrepentido", DESCRIPCION, "{}"]), "PT422", "motivo_invalido");
      await rejectsHint(() => actorDentro(B, reclamar, [o, "no_recibido", DESCRIPCION, "{}"]), "PT404", "orden_no_disponible");
      await rejectsHint(() => actorDentro(C, reclamar, [o, "no_recibido", DESCRIPCION, "{}"]), "PT404", "orden_no_disponible");
      // El codigo paso por el chat antes del reclamo: la marca va como evidencia.
      await db.query("INSERT INTO ordenes_historial(orden_id, evento) VALUES ($1, 'codigo_en_chat')", [o]);
      const id = await actorDentro(A, reclamar, [o, "no_recibido", DESCRIPCION, `{${buenas.map((b) => `"${b}"`).join(",")}}`]);
      assert.equal(await estadoDe(o), "en_disputa");
      const rec = (await db.query(`SELECT orden_id, estado, codigo_en_chat, cardinality(evidencia) AS fotos,
        responder_hasta = now() + interval '24 hours' AS plazo FROM ordenes_reclamos WHERE id=$1`, [id])).rows[0];
      assert.deepEqual(rec, { orden_id: o, estado: "abierto", codigo_en_chat: true, fotos: 2, plazo: true });
      assert.equal(await scalar("SELECT count(*)::int FROM pagos_alertas WHERE tipo='reclamo_abierto' AND orden_id=$1", [o]), 1);
      assert.equal(await scalar("SELECT evento FROM ordenes_historial WHERE orden_id=$1 AND a='en_disputa'", [o]), "reclamo.abierto");
      await rejectsHint(() => actorDentro(A, reclamar, [o, "danado", DESCRIPCION, "{}"]), "PT409", "reclamo_ya_abierto");
      // Las partes lo ven sin la marca; un tercero no lo ve.
      assert.equal(await actorDentro(B, "SELECT count(*)::int FROM ordenes_reclamos WHERE id=$1", [id]), 1);
      assert.equal(await actorDentro(C, "SELECT count(*)::int FROM ordenes_reclamos"), 0);
      // Respuesta: solo el vendedor, una vez y en plazo.
      await rejectsHint(() => actorDentro(A, responder, [id, RESPUESTA]), "PT404", "reclamo_no_disponible");
      await rejectsHint(() => actorDentro(C, responder, [id, RESPUESTA]), "PT404", "reclamo_no_disponible");
      await rejectsHint(() => actorDentro(B, responder, [id, "corta"]), "PT422", "respuesta_invalida");
      await actorDentro(B, responder, [id, RESPUESTA]);
      assert.equal(await scalar("SELECT respuesta FROM ordenes_reclamos WHERE id=$1", [id]), RESPUESTA);
      await rejectsHint(() => actorDentro(B, responder, [id, RESPUESTA]), "PT409", "reclamo_ya_respondido");
      // captura_fallida y comida: 2 h para responder.
      const f = await ordenDentro(await nuevaVenta({ producto: pf }), "captura_fallida");
      const idf = await actorDentro(A, reclamar, [f, "danado", DESCRIPCION, null]);
      assert.equal(await estadoDe(f), "en_disputa");
      assert.equal(await scalar("SELECT responder_hasta = now() + interval '2 hours' FROM ordenes_reclamos WHERE id=$1", [idf]), true);
      assert.equal(await scalar("SELECT codigo_en_chat FROM ordenes_reclamos WHERE id=$1", [idf]), false);
      await db.query("UPDATE ordenes_reclamos SET responder_hasta = now() - interval '1 second' WHERE id=$1", [idf]);
      await rejectsHint(() => actorDentro(B, responder, [idf, RESPUESTA]), "PT409", "respuesta_fuera_de_plazo");
      await db.query("UPDATE ordenes_reclamos SET estado='resuelto', resuelto_at=now() WHERE id=$1", [idf]);
      await rejectsHint(() => actorDentro(B, responder, [idf, RESPUESTA]), "PT409", "reclamo_cerrado");
      // Fotos sin chat en la orden: invalidas.
      const sinChat = await ordenDentro(await nuevaVenta(), "autorizada");
      await rejectsHint(() => actorDentro(A, reclamar, [sinChat, "otro", DESCRIPCION, `{"${buenas[0]}"}`]), "PT422", "evidencia_invalida");
      // cobrada: dentro de reclamo_hasta si, despues no.
      const cob = await ordenDentro(await nuevaVenta(), "cobrada");
      await forzarOrden(cob, { reclamo_hasta: new Date(Date.now() - 1000).toISOString() });
      await rejectsHint(() => actorDentro(A, reclamar, [cob, "no_coincide", DESCRIPCION, "{}"]), "PT409", "reclamo_fuera_de_plazo");
      await forzarOrden(cob, { reclamo_hasta: new Date(Date.now() + 3_600_000).toISOString() });
      await actorDentro(A, reclamar, [cob, "no_coincide", DESCRIPCION, "{}"]);
      assert.equal(await estadoDe(cob), "en_disputa");
      assert.equal(await scalar("SELECT cerrada_at FROM ordenes_pago WHERE id=$1", [cob]), null);
    });
  });

  await test("reclamos: lo que responde el vendedor llega al chat de quien compro", async () => {
    const noLeidos = async (): Promise<unknown> => (await db.query(
      "SELECT no_leidos_comprador AS compra, no_leidos_vendedor AS vende FROM chats WHERE id=$1", [chat])).rows[0];
    /** Lo que escribio la base despues de abrir el reclamo. */
    const avisos = async (venta: string): Promise<unknown[]> => (await db.query(`SELECT autor_id, message_type, texto
      FROM messages WHERE sale_confirmation_id=$1 AND message_type <> 'pago_reclamo'`, [venta])).rows;
    /** Un reclamo de A sobre una venta ya cobrada de B, con los no leidos del chat en cero. */
    const conReclamo = async (enSuChat: string | null = chat) => {
      const venta = await nuevaVenta({ chat: enSuChat });
      const orden = await ordenDentro(venta, "cobrada");
      const reclamo = await actorDentro(A, reclamar, [orden, "no_recibido", DESCRIPCION, "{}"]);
      await db.query("UPDATE chats SET no_leidos_comprador = 0, no_leidos_vendedor = 0 WHERE id=$1", [chat]);
      return { venta, orden, reclamo };
    };
    const guardada = (reclamo: string): Promise<string | null> => scalar("SELECT respuesta FROM ordenes_reclamos WHERE id=$1", [reclamo]);
    const alertas = async (orden: string): Promise<unknown[]> =>
      (await db.query("SELECT tipo, detalle FROM pagos_alertas WHERE orden_id=$1 AND tipo <> 'reclamo_abierto'", [orden])).rows;
    // El autor es quien respondio: el no leido y el aviso al telefono son de la otra persona. No lleva la respuesta.
    const AVISO = { autor_id: B, message_type: "pago_reclamo_respondido",
      texto: "Pago al recibir: el vendedor respondió al reclamo. Su respuesta está en la tarjeta del pago." };

    await sinRastro(async () => {
      const { venta, orden, reclamo } = await conReclamo();
      // Lo que no se acepta no avisa de nada.
      await rejectsHint(() => actorDentro(A, responder, [reclamo, RESPUESTA]), "PT404", "reclamo_no_disponible");
      await rejectsHint(() => actorDentro(C, responder, [reclamo, RESPUESTA]), "PT404", "reclamo_no_disponible");
      await rejectsHint(() => actorDentro(B, responder, [reclamo, "corta"]), "PT422", "respuesta_invalida");
      await rejects(() => actorDentro(B, "SELECT pagos_aviso_chat($1, 'pago_reclamo_respondido')", [orden]), "42501");
      assert.deepEqual([await avisos(venta), await noLeidos()], [[], { compra: 0, vende: 0 }]);

      await actorDentro(B, responder, [reclamo, RESPUESTA]);
      await rejectsHint(() => actorDentro(B, responder, [reclamo, RESPUESTA]), "PT409", "reclamo_ya_respondido");
      assert.deepEqual([await avisos(venta), await noLeidos()], [[AVISO], { compra: 1, vende: 0 }]);
      assert.deepEqual(await alertas(orden), []);
    });
    // Sin chat, o con un bloqueo entre las dos personas, la respuesta se guarda y no se escribe nada.
    for (const [enSuChat, bloqueo] of [[null, false], [chat, true]] as const)
      await sinRastro(async () => {
        const { venta, orden, reclamo } = await conReclamo(enSuChat);
        if (bloqueo) await db.query("INSERT INTO user_blocks VALUES ($1,$2)", [A, B]);
        await actorDentro(B, responder, [reclamo, RESPUESTA]);
        assert.deepEqual([await guardada(reclamo), await avisos(venta), await alertas(orden)], [RESPUESTA, [], []]);
      });
    // Si el aviso falla, la respuesta queda igual y lo ve un admin.
    await sinRastro(async () => {
      const { venta, orden, reclamo } = await conReclamo();
      await fallarAlInsertar("messages", "NEW.message_type = 'pago_reclamo_respondido'");
      await actorDentro(B, responder, [reclamo, RESPUESTA]);
      assert.deepEqual([await guardada(reclamo), await avisos(venta)], [RESPUESTA, []]);
      assert.deepEqual(await alertas(orden),
        [{ tipo: "aviso_fallido", detalle: { aviso: "pago_reclamo_respondido", sqlstate: "P0001" } }]);
    });
  });

  await test("reclamos: el aviso de la respuesta se aplica dos veces y su reversa repone lo de antes", async () => {
    const definiciones = (): Promise<string[]> => Promise.all(
      ["public.pagos_aviso_chat(uuid, text)", "public.responder_reclamo_orden(uuid, text)"].map((f) =>
        scalar("SELECT replace(pg_get_functiondef(p.oid), chr(13), '') || p.proacl::text FROM pg_proc p WHERE p.oid = $1::regprocedure", [f])));
    const texto = await migration(RESPUESTA_MIGRACION);
    await sinRastro(async () => {
      await quitarLoDeDespues(RESPUESTA_MIGRACION);
      const puesta = await definiciones();
      await db.exec(texto);
      assert.deepEqual(await definiciones(), puesta);

      await db.exec(await reversa(nombreReversa(RESPUESTA_MIGRACION)));
      const repuesta = await definiciones();
      // Tal como las dejaron las migraciones de antes.
      await db.exec(tramo(await migration("20261223220000_pagos_avisos_de_cambios.sql"),
        "CREATE OR REPLACE FUNCTION public.pagos_aviso_chat", "-- Exige estado = p_de"));
      await db.exec(tramo(await migration(CLIENTE_MIGRACION), "CREATE FUNCTION public.responder_reclamo_orden", "-- ------")
        .replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"));
      assert.deepEqual(repuesta, await definiciones());
      const reclamo = await actorDentro(A, reclamar, [await ordenDentro(await nuevaVenta({ chat }), "cobrada"), "otro", DESCRIPCION, "{}"]);
      await actorDentro(B, responder, [reclamo, RESPUESTA]);
      assert.equal(await scalar("SELECT count(*)::int FROM messages WHERE message_type='pago_reclamo_respondido'"), 0);

      await db.exec(texto);
      assert.deepEqual(await definiciones(), puesta);
      // Sobre un cuerpo que no es ninguno de los dos no aplica nada.
      await db.exec(`CREATE OR REPLACE FUNCTION public.responder_reclamo_orden(p_reclamo_id uuid, p_respuesta text)
        RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN NULL; END $$`);
      await assert.rejects(() => db.exec(texto), /el cuerpo vivo de public\.responder_reclamo_orden.+ no es el revisado/);
    });
  });

  await test("un tercero no revela, no valida ni lee codigos", async () => {
    await sinRastro(async () => {
      const { orden: o, codigo } = await conCodigo();
      await rejectsHint(() => actorDentro(C, revelar, [o]), "PT404", "orden_no_disponible");
      await rejectsHint(() => actorDentro(C, validar, [o, codigo]), "PT404", "orden_no_disponible");
      await rejects(() => actorDentro(C, "SELECT count(*) FROM ordenes_codigo_entrega"), "42501");
      await rejects(() => actorDentro(C, "SELECT count(*) FROM pagos_operaciones"), "42501");
      assert.equal(await actorDentro(C, "SELECT count(*)::int FROM ordenes_pago WHERE id=$1", [o]), 0);
      assert.equal((await codigoDe(o)).intentos_fallidos, 0);
    });
  });
}
