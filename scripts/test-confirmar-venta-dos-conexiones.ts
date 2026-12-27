/** Confirmar una venta y bloquear a la otra persona a la vez (20261231001000). Manda lo que entró primero: si fue el
 * bloqueo, la venta no se completa aunque la confirmación ya estuviera esperando su turno.
 *
 * Corre en un PostgreSQL de verdad, porque PGlite tiene una sola conexión. Con un servidor encendido, una base vacía y
 * las variables PG* puestas:
 *   pnpm exec tsx scripts/test-confirmar-venta-dos-conexiones.ts */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Conexion, correrGuion } from "./lib/conexion-psql";
import { A, B, chat, db, migration, montarBase, pr, tramo } from "./pagos-sql/base";

interface Respuesta { success: boolean; alreadyConfirmed: boolean }

let vigia: Conexion;
let una: Conexion;
let otra: Conexion;

/** Los mismos pasos con los que se arma la base en PGlite, en un guion para el servidor. */
async function pasosDeLaBase(): Promise<string[]> {
  const pasos: string[] = [];
  db.exec = async (sql: string) => { pasos.push(sql); };
  await montarBase();
  await db.close();
  // Los roles son del servidor entero, y otra prueba pudo crearlos ya.
  return pasos.map((paso) => paso.replace(/CREATE ROLE (\w+)([^;]*);/g, (_, rol: string, como: string) =>
    `DO $rol$ BEGIN IF to_regrole('${rol}') IS NULL THEN CREATE ROLE ${rol}${como}; END IF; END $rol$;`));
}

before(async () => {
  const pagos = await migration("20261217090000_pagos_base.sql");
  correrGuion([
    ...(await pasosDeLaBase()),
    tramo(pagos, "ALTER TABLE public.sale_confirmations\n  ADD COLUMN modo_cobro", "-- Un aviso de cada tipo por venta"),
    `BEGIN; ${await migration("20261231001000_confirmar_venta_con_bloqueo.sql")} COMMIT;`,
  ].join("\n;\n"));
  [vigia, una, otra] = [new Conexion("vigia"), new Conexion("una"), new Conexion("otra")];
});
after(() => [vigia, una, otra].forEach((conexion) => conexion?.cerrar()));

/** La confirmación como llega de la app: en su propia transacción y con la sesión de la persona. */
async function confirmar(conexion: Conexion, quien: string, venta: string): Promise<Respuesta> {
  await conexion.exec("begin");
  try {
    await conexion.exec("set local role authenticated");
    await conexion.query("select set_config('request.jwt.claim.sub', $1, true)", [quien]);
    const { rows } = await conexion.query<{ dice: Respuesta }>("select public.confirmar_venta($1) as dice", [venta]);
    await conexion.exec("commit");
    return rows[0]!.dice;
  } catch (error) {
    await conexion.exec("rollback");
    throw error;
  }
}

/** Una venta que B le registró a A en su chat: falta que A confirme. */
async function ventaPorConfirmar(): Promise<string> {
  await vigia.query("delete from public.user_blocks");
  await vigia.query(`insert into public.sale_confirmations(product_id, buyer_id, seller_id, chat_id, initiated_by, precio_acordado, tipo_entrega)
    values ($1, $2, $3, $4, $3, 150, 'pickup')`, [pr, A, B, chat]);
  const { rows } = await vigia.query<{ id: string }>(
    "select id from public.sale_confirmations where chat_id = $1 and status = 'pending_confirmation'", [chat]);
  return rows[0]!.id;
}
const bloquear = (quien: string, a: string) =>
  vigia.query("insert into public.user_blocks(blocker_id, blocked_id) values ($1, $2)", [quien, a]);
const quedo = async (venta: string) => (await vigia.query(`select s.status, s.buyer_confirmed as confirmo,
    (select count(*) from public.messages m where m.sale_confirmation_id = s.id and m.message_type = 'sale_confirmed') as avisos
  from public.sale_confirmations s where s.id = $1`, [venta])).rows[0];
const COMPLETADA = { status: "completed", confirmo: true, avisos: 1 };

test("si el bloqueo entra mientras la confirmación espera su turno, la venta no se completa", async () => {
  for (const [bloquea, bloqueada] of [[A, B], [B, A]] as const) {
    const venta = await ventaPorConfirmar();
    // Algo más está escribiendo en ese chat, y la confirmación tiene que esperarlo.
    await una.exec("begin");
    await una.query("select 1 from public.chats where id = $1 for update", [chat]);
    const confirmacion = confirmar(otra, A, venta);
    confirmacion.catch(() => {}); // Se revisa abajo: aquí solo se evita que cuente como un fallo suelto.
    await otra.esperaAOtra(vigia);
    // El chat va antes que la venta: mientras espera, la venta sigue libre.
    await vigia.query("select 1 from public.sale_confirmations where id = $1 for update nowait", [venta]);
    await bloquear(bloquea, bloqueada);
    await una.exec("commit");
    await assert.rejects(confirmacion, { code: "PT404", message: "Chat no disponible" });
    assert.deepEqual(await quedo(venta), { status: "pending_confirmation", confirmo: false, avisos: 0 });

    await vigia.query("delete from public.user_blocks");
    assert.equal((await confirmar(otra, A, venta)).alreadyConfirmed, false);
    assert.deepEqual(await quedo(venta), COMPLETADA);
  }
});

test("si la confirmación entró primero, la venta queda completada, y repetirla con el bloqueo contesta lo de siempre", async () => {
  const venta = await ventaPorConfirmar();
  const { lista, soltar } = una.detener();
  const confirmacion = confirmar(una, A, venta);
  await Promise.race([lista, confirmacion]);
  await bloquear(B, A);
  const repetida = confirmar(otra, A, venta);
  repetida.catch(() => {});
  await otra.esperaAOtra(vigia);
  soltar();
  assert.deepEqual([(await confirmacion).alreadyConfirmed, (await repetida).alreadyConfirmed], [false, true]);
  assert.deepEqual(await quedo(venta), COMPLETADA);
});
