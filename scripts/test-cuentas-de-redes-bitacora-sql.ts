// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// Comprueba 20261231003700_bitacora_cuentas_de_redes: conectar, pausar o reactivar desde el panel una cuenta de Instagram o Messenger
// deja un renglon en audit_log, en la misma transaccion que el cambio. Lo que hace una tienda con las suyas no.
//
// La base es la de hoy (lib/pglite-redes.ts): las bandejas y «Mis redes» como las dejan sus migraciones.
//
//   pnpm exec tsx scripts/test-cuentas-de-redes-bitacora-sql.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { aplicar, revertir } from "./lib/pglite-moderacion";
import { ADMIN, cargarCofre, crearBaseDeRedes, foto, idDeMeta, lasQueSiguen, llamar, nuevaTienda, pagina, pasosEn, rechaza } from "./lib/pglite-redes";

const NOMBRE = "20261231003700_bitacora_cuentas_de_redes";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

let db: PGlite;
before(async () => {
  db = await crearBaseDeRedes();
  for (const migracion of lasQueSiguen()) await aplicar(db, migracion);
  await aplicar(db, MIGRACION);
});
after(async () => { await db?.close(); });

const conectar = (tienda: string, cuenta: string, quien = ADMIN, plataforma = "messenger") =>
  llamar<string>(db, "authenticated", quien, "conectar_canal_meta", {
    p_negocio_id: tienda, p_plataforma: plataforma, p_cuenta_id: cuenta, p_pagina_id: cuenta, p_nombre_mostrado: "Fonda Lupe",
  });
const activar = (canal: string, p_activo: boolean, quien = ADMIN) =>
  llamar<boolean>(db, "authenticated", quien, "cambiar_estado_canal_meta", { p_canal_id: canal, p_activo });
/** Lo anotado de las cuentas de esa tienda, en orden. */
const anotado = async (tienda: string) => (await db.query<{ actor_id: string; action: string; target_type: string; target_id: string; metadata: object }>(
  "select actor_id, action, target_type, target_id, metadata from public.audit_log where metadata ->> 'userId' = $1 and target_type = 'meta_channel' order by created_at",
  [tienda])).rows;

test("conectar, volver a conectar, pausar y reactivar dejan un renglon cada uno: quien, cual y de que tienda", async () => {
  for (const plataforma of ["messenger", "instagram"]) {
    const tienda = await nuevaTienda(db);
    const cuenta = idDeMeta();
    const canal = await conectar(tienda, cuenta, ADMIN, plataforma);
    assert.equal(await conectar(tienda, cuenta, ADMIN, plataforma), canal);
    assert.equal(await activar(canal, false), true);
    assert.equal(await activar(canal, true), true);
    const renglones = await anotado(tienda);
    assert.deepEqual(renglones, ["connect", "connect", "pause", "resume"].map((accion) => ({
      actor_id: ADMIN, action: `${accion}_meta_channel`, target_type: "meta_channel", target_id: canal, metadata: { userId: tienda, plataforma },
    })));
    assert.ok(!JSON.stringify(renglones).includes(cuenta), "ni el identificador de la cuenta");
  }
});

test("lo que la base rechaza no se anota, ni pausar una cuenta que ya no esta", async () => {
  const tienda = await nuevaTienda(db);
  await rechaza(conectar(tienda, idDeMeta(), tienda), "42501");
  await rechaza(conectar(tienda, "no es un id"), "22023");
  assert.equal(await activar(tienda, false), false);
  assert.deepEqual(await anotado(tienda), []);
});

test("si el renglon no se puede escribir, la cuenta no cambia", async () => {
  const tienda = await nuevaTienda(db);
  const canal = await conectar(tienda, idDeMeta());
  await db.exec("alter table public.audit_log add constraint de_prueba check (action <> 'pause_meta_channel') not valid");
  try {
    await rechaza(activar(canal, false), "23514");
  } finally {
    await db.exec("alter table public.audit_log drop constraint de_prueba");
  }
  const { rows } = await db.query("select estado from public.canales_meta where id = $1", [canal]);
  assert.deepEqual(rows, [{ estado: "activo" }]);
});

test("la que conecta y suelta su tienda desde «Mis redes» no se anota como del equipo", async () => {
  const tienda = await nuevaTienda(db);
  const pasos = pasosEn(db, await cargarCofre());
  const { canal } = await pasos.conectar(tienda, "messenger", pagina());
  assert.deepEqual(await anotado(tienda), []);
  assert.equal(await activar(canal, false), true);
  assert.equal(await pasos.desconectar(tienda, "messenger", canal), true);
  assert.deepEqual((await anotado(tienda)).map(({ actor_id, action }) => [actor_id, action]), [[ADMIN, "pause_meta_channel"]], "la pausa del equipo, si");
});

test("aplicarla otra vez no cambia nada, y la reversion deja todo como estaba", async () => {
  const base = await crearBaseDeRedes();
  try {
    for (const migracion of lasQueSiguen()) await aplicar(base, migracion);
    const antes = await foto(base);
    await aplicar(base, MIGRACION);
    const puesta = await foto(base);
    assert.notDeepEqual(puesta, antes);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), puesta);
    for (const _ of ["una", "otra vez"]) {
      await revertir(base, REVERSION);
      assert.deepEqual(await foto(base), antes);
    }
  } finally {
    await base.close();
  }
});
