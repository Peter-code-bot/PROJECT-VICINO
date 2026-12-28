// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261231004500_redes_respuestas_automaticas: lo que sale de la cuenta en los primeros 15 segundos despues de lo que escribio la
// persona puede ser un saludo automatico, y no deja leida la conversacion. Lo que sale despues, si.
//
//   pnpm exec tsx scripts/test-respuestas-automaticas-sql.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { conversacionesEn, hace, type Suya } from "./lib/conversaciones-de-redes";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";
import {
  AUTOMATICAS, BORRAR, REVERSION_DE_AUTOMATICAS, REVERSION_DE_BORRAR, cargarCofre, crearBaseDeRedes, foto, lasQueSiguen, nuevaLlave, rechaza,
} from "./lib/pglite-redes";

const LAS_TRES = ["whatsapp", "instagram", "messenger"] as const;
const SECRETO = nuevaLlave();
const [SEGUNDO, MINUTO] = [1_000, 60_000];
const FUNCIONES = ["public.meta_ingerir_evento(text,text,jsonb)", "public.whatsapp_ingerir_mensaje(uuid,uuid,jsonb,jsonb,boolean)"];

let db: PGlite;
let r: ReturnType<typeof conversacionesEn>;

/** Una base con todo lo que va antes de esta. */
async function crear(): Promise<PGlite> {
  const base = await crearBaseDeRedes();
  await base.query("insert into vault.secrets (name, secret) values ('meta_app_secret', $1), ('whatsapp_app_secret', $1)", [SECRETO]);
  const todas = lasQueSiguen();
  for (const migracion of todas.slice(0, todas.indexOf(AUTOMATICAS))) await aplicar(base, migracion);
  return base;
}

before(async () => {
  db = await crear();
  await aplicar(db, AUTOMATICAS);
  for (const siguiente of lasQueSiguen(AUTOMATICAS)) await aplicar(db, siguiente);
  r = conversacionesEn(db, await cargarCofre(), SECRETO);
});
after(() => db?.close());

const sinLeer = async (suya: Suya) => (await r.laConversacion(suya)).no_leidos;

for (const red of LAS_TRES) {
  test(`${red}: el saludo automatico se ve, pero no la deja leida; lo que contesta despues una persona, si`, async () => {
    const suya = await r.conCuenta(red);
    const escribio = hace(5 * MINUTO);
    await r.pasa(suya, { que: "escribe", dice: "¿Sigue disponible?", cuando: escribio });
    for (const segundos of [1, 15]) {
      const dice = `Gracias por escribir ${segundos}`;
      assert.equal(await r.pasa(suya, { que: "contesta", dice, cuando: escribio + segundos * SEGUNDO }), "ecos");
      assert.equal(await sinLeer(suya), 1, `a los ${segundos} segundos`);
      assert.equal((await r.laConversacion(suya)).ultimo_mensaje_texto, dice);
    }
    assert.deepEqual((await r.mensajes(suya)).map(({ direccion }) => direccion), ["entrante", "saliente", "saliente"]);

    assert.equal(await r.pasa(suya, { que: "contesta", dice: "Sí, ¿cuándo pasas?", cuando: escribio + 16 * SEGUNDO }), "ecos");
    assert.equal(await sinLeer(suya), 0);
  });

  test(`${red}: cuenta desde lo ultimo que escribio, y el orden en que llegan los avisos no importa`, async () => {
    const suya = await r.conCuenta(red);
    const primero = hace(10 * MINUTO);
    const segundo = primero + MINUTO;
    // El saludo llega antes que el mensaje que lo provoco.
    await r.pasa(suya, { que: "contesta", dice: "Hola, en un momento te atendemos", cuando: primero + SEGUNDO });
    await r.pasa(suya, { que: "escribe", cuando: primero });
    assert.equal(await sinLeer(suya), 1);
    await r.pasa(suya, { que: "escribe", dice: "¿Hola?", cuando: segundo });
    // Lejos del primero, pero pegado al segundo.
    await r.pasa(suya, { que: "contesta", dice: "Hoy ya cerramos", cuando: segundo + 3 * SEGUNDO });
    assert.equal(await sinLeer(suya), 2);
    await r.pasa(suya, { que: "contesta", dice: "Ya te leo", cuando: segundo + 2 * MINUTO });
    assert.equal(await sinLeer(suya), 0);
  });
}

// --- La migracion ---

const cuerpos = ({ funciones }: Awaited<ReturnType<typeof foto>>) => new Map(funciones.map(({ firma, cuerpo }) => [firma, cuerpo]));

test("cambia dos funciones por dentro y nada mas; se repite, y la reversion las devuelve", async () => {
  const base = await crear();
  try {
    const antes = await foto(base);
    await aplicar(base, AUTOMATICAS);
    const despues = await foto(base);
    const viejos = cuerpos(antes);
    assert.deepEqual([...cuerpos(despues)].filter(([firma, cuerpo]) => viejos.get(firma) !== cuerpo).map(([firma]) => firma).sort(), FUNCIONES);
    const sinCuerpos = ({ funciones, ledger, ...resto }: typeof antes) =>
      ({ ...resto, ledger: ledger.filter((version) => version !== "20261231004500"), funciones: funciones.map(({ cuerpo: _, ...ficha }) => ficha) });
    assert.deepEqual(sinCuerpos(despues), sinCuerpos(antes), "ni permisos, ni columnas, ni tareas");

    await aplicar(base, AUTOMATICAS);
    assert.deepEqual(await foto(base), despues);

    await rechaza(revertir(base, REVERSION_DE_BORRAR), "P0001");
    for (let vez = 0; vez < 2; vez++) {
      await revertir(base, REVERSION_DE_AUTOMATICAS);
      assert.deepEqual(await foto(base), antes);
    }
    await aplicar(base, BORRAR);
    await aplicar(base, AUTOMATICAS);
    assert.deepEqual(await foto(base), despues);
  } finally {
    await base.close();
  }
});

test("si una de las dos no es la que se reviso, no se aplica ni se revierte nada", async () => {
  const base = await crear();
  try {
    const definicion = async (funcion: string) =>
      (await base.query<{ def: string }>("select pg_get_functiondef($1::regprocedure) as def", [funcion])).rows[0]!.def;
    for (const paso of ["aplicar", "revertir"] as const) {
      const como = await foto(base);
      for (const funcion of FUNCIONES) {
        const original = await definicion(funcion);
        await base.exec(original.replace(/\nBEGIN\n/, "\nBEGIN\n  -- otra cosa\n"));
        const cambiada = await foto(base);
        assert.notDeepEqual(cambiada, como, funcion);
        await rechaza(paso === "aplicar" ? aplicar(base, AUTOMATICAS) : revertir(base, REVERSION_DE_AUTOMATICAS), "P0001");
        assert.deepEqual(await foto(base), cambiada, funcion);
        await base.exec(original);
      }
      assert.deepEqual(await foto(base), como);
      await aplicar(base, AUTOMATICAS);
    }
  } finally {
    await base.close();
  }
});

test("la migracion no lleva ninguna orden de borrar, ni en un comentario", async () => {
  assert.doesNotMatch(await leerDelRepo(AUTOMATICAS), /delete|drop|truncate/i);
});