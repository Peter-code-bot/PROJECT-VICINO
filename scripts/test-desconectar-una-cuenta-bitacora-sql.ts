// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// Comprueba 20261231006000_bitacora_al_desconectar_una_cuenta: desconectar desde el panel una cuenta de Instagram o Messenger deja un
// renglon en audit_log, en la misma transaccion que el cambio. Lo que hace una tienda con las suyas no.
//
// La base es la de hoy (lib/pglite-redes.ts), que ya trae esta migracion.
//
//   pnpm exec tsx scripts/test-desconectar-una-cuenta-bitacora-sql.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { aplicar, revertir } from "./lib/pglite-moderacion";
import {
  ADMIN, DESCONECTAR, LO_QUE_BORRA_LA_BAJA, REVERSION_DE_BORRAR, REVERSION_DE_DESCONECTAR, cargarCofre, crearBaseDeRedes, foto, idDeMeta,
  lasQueSiguen, llamar, nuevaTienda, pagina, pasosEn, rechaza,
} from "./lib/pglite-redes";

const FUNCION = "public.eliminar_canal_meta(uuid)";

let db: PGlite;
before(async () => {
  db = await crearBaseDeRedes();
  for (const migracion of lasQueSiguen()) await aplicar(db, migracion);
});
after(async () => { await db?.close(); });

const conectar = (tienda: string, cuenta: string, plataforma = "messenger", de_pagina = cuenta) =>
  llamar<string>(db, "authenticated", ADMIN, "conectar_canal_meta", {
    p_negocio_id: tienda, p_plataforma: plataforma, p_cuenta_id: cuenta, p_pagina_id: de_pagina, p_nombre_mostrado: "Fonda Lupe",
  });
const quitar = (canal: string, quien = ADMIN) => llamar<object | null>(db, "authenticated", quien, "eliminar_canal_meta", { p_canal_id: canal });
const anotado = async (canal: string) => (await db.query<Record<string, unknown>>(
  "select actor_id, action, target_type, metadata from public.audit_log where target_id = $1 and action = 'disconnect_meta_channel'", [canal])).rows;
const existe = async (canal: string) => (await db.query("select 1 from public.canales_meta where id = $1", [canal])).rows.length === 1;

test("desconectar deja un renglon: quien, cual, de que tienda y en que plataforma; y contesta lo mismo que antes", async () => {
  const [tienda, enComun] = [await nuevaTienda(db), idDeMeta()];
  const cuentas = { instagram: idDeMeta(), messenger: enComun };
  const canales = { instagram: await conectar(tienda, cuentas.instagram, "instagram", enComun), messenger: await conectar(tienda, enComun) };
  for (const plataforma of ["instagram", "messenger"] as const) {
    const canal = canales[plataforma];
    assert.deepEqual(await quitar(canal), { pagina_id: enComun, quedan: plataforma === "instagram" });
    const renglones = await anotado(canal);
    assert.deepEqual(renglones, [{ actor_id: ADMIN, action: "disconnect_meta_channel", target_type: "meta_channel", metadata: { userId: tienda, plataforma } }]);
    assert.ok(!JSON.stringify(renglones).includes(cuentas[plataforma]), "ni el identificador de la cuenta");
    assert.equal(await quitar(canal), null, "ya no esta");
    assert.equal((await anotado(canal)).length, 1);
  }
});

test("lo que la base rechaza no se anota ni cambia nada", async () => {
  const tienda = await nuevaTienda(db);
  const canal = await conectar(tienda, idDeMeta());
  await rechaza(quitar(canal, tienda), "42501");
  const { canal: suyo } = await pasosEn(db, await cargarCofre()).conectar(await nuevaTienda(db), "messenger", pagina());
  await rechaza(quitar(suyo), "22023");
  for (const una of [canal, suyo]) assert.deepEqual([await existe(una), await anotado(una)], [true, []]);
});

test("si el renglon no se puede escribir, la cuenta sigue ahi", async () => {
  const canal = await conectar(await nuevaTienda(db), idDeMeta());
  await db.exec("alter table public.audit_log add constraint de_prueba check (action <> 'disconnect_meta_channel') not valid");
  try {
    await rechaza(quitar(canal), "23514");
  } finally {
    await db.exec("alter table public.audit_log drop constraint de_prueba");
  }
  assert.equal(await existe(canal), true);
});

test("la que quita su tienda, o la que se va con su cuenta, no se anota como del equipo", async () => {
  const pasos = pasosEn(db, await cargarCofre());
  const tienda = await nuevaTienda(db);
  const { canal } = await pasos.conectar(tienda, "messenger", pagina());
  assert.equal(await pasos.desconectar(tienda, "messenger", canal), true);
  assert.equal(await llamar(db, "authenticated", tienda, "quitar_mi_red", { p_red: "messenger", p_canal_id: canal }), true);
  assert.deepEqual([await existe(canal), await anotado(canal)], [false, []]);

  await db.exec(LO_QUE_BORRA_LA_BAJA);
  const seVa = await nuevaTienda(db);
  const suyo = await conectar(seVa, idDeMeta());
  await llamar(db, "service_role", null, "delete_user_data", { target_user_id: seVa });
  assert.deepEqual([await existe(suyo), await anotado(suyo)], [false, []]);
});

test("solo cambia esa funcion por dentro; se repite, no pisa otra, y su reversion va antes que la de abajo", async () => {
  const base = await crearBaseDeRedes();
  try {
    for (const migracion of lasQueSiguen().filter((una) => una !== DESCONECTAR)) await aplicar(base, migracion);
    const antes = await foto(base);
    await aplicar(base, DESCONECTAR);
    const puesta = await foto(base);
    const cuerpo = ({ funciones }: typeof antes) => new Map(funciones.map((una) => [una.firma, una.cuerpo]));
    const [viejos, nuevos] = [cuerpo(antes), cuerpo(puesta)];
    assert.deepEqual([...nuevos].filter(([firma, dice]) => viejos.get(firma) !== dice).map(([firma]) => firma), [FUNCION]);
    const sinCuerpos = ({ funciones, ledger: _, ...resto }: typeof antes) => ({ ...resto, funciones: funciones.map(({ cuerpo: __, ...ficha }) => ficha) });
    assert.deepEqual(sinCuerpos(puesta), sinCuerpos(antes));
    await aplicar(base, DESCONECTAR);
    assert.deepEqual(await foto(base), puesta);
    await rechaza(revertir(base, REVERSION_DE_BORRAR), "P0001");

    const { def } = (await base.query<{ def: string }>("select pg_get_functiondef($1::regprocedure) as def", [FUNCION])).rows[0]!;
    await base.exec(def.replace(/\nBEGIN\n/, "\nBEGIN\n  -- otra cosa\n"));
    for (const intento of [() => aplicar(base, DESCONECTAR), () => revertir(base, REVERSION_DE_DESCONECTAR)]) await rechaza(intento(), "P0001", /no es la revisada/);
    await base.exec(def);

    for (const _ of ["una", "otra vez"]) {
      await revertir(base, REVERSION_DE_DESCONECTAR);
      assert.deepEqual(await foto(base), antes);
    }
  } finally {
    await base.close();
  }
});
