// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261231004400_whatsapp_leida_con_la_cuenta_suspendida: marcar leida una conversacion la deja en cero, y con la cuenta suspendida no dice
// que mensaje confirmarle a Meta.
//
//   pnpm exec tsx scripts/test-whatsapp-leida-con-la-cuenta-suspendida-sql.ts
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import {
  ANA, BASE, BETO, HASTA_HOY, crearBandeja, entrante, haceMinutos, migracion, reversion, sinCargar, texto, wamid, type Fila,
} from "./lib/pglite-whatsapp";

const VERSION = "20261231004400_whatsapp_leida_con_la_cuenta_suspendida";
const HASTA_ESTA = [...BASE, "20261227000700_whatsapp_sin_numero", "20261227000800_whatsapp_telefono_y_ediciones", ...HASTA_HOY];
const FUNCION = "public.marcar_leida_conversacion_whatsapp(uuid)";
const LEER = "SELECT public.marcar_leida_conversacion_whatsapp($1) AS r";
const CLARA = { numero: "5215512345678", nombre: "Clara" };

let b: Awaited<ReturnType<typeof crearBandeja>>;
let sql: string;
let antes: Fila[];

/** La funcion, con su cuerpo, su dueno y quien la puede llamar. */
const comoEsta = () => b.filas(
  "SELECT pg_get_functiondef(p.oid) AS cuerpo, p.proowner::regrole::text AS dueno, p.proacl::text AS permisos FROM pg_proc p WHERE p.oid = $1::regprocedure", [FUNCION]);
const aplicar = () => b.db.exec(`BEGIN; ${sql} COMMIT;`);

before(async () => {
  b = await crearBandeja(HASTA_ESTA.filter((nombre) => nombre !== VERSION));
  sql = await migracion(VERSION);
  antes = await comoEsta();
  await aplicar();
  await aplicar();
});
after(() => b.db.close());
beforeEach(() => b.empezar());

const suspender = (negocio: string, si = true) => b.filas("UPDATE public.profiles SET is_hidden = $2 WHERE id = $1", [negocio, si]);
/** Clara le escribe a esa tienda. Devuelve la conversacion. */
async function escribe(id: string, negocio = ANA, minutos = 1) {
  await b.avisar(entrante(CLARA, { id: wamid(id), timestamp: haceMinutos(minutos), ...texto(id) }), negocio);
  return (await b.filas("SELECT id FROM public.conversaciones_whatsapp WHERE negocio_id = $1", [negocio]))[0]!.id;
}
const sinLeer = async (id: unknown) => (await b.filas("SELECT no_leidos FROM public.conversaciones_whatsapp WHERE id = $1", [id]))[0]!.no_leidos;

test("las funciones que se prueban son las de hoy", () => {
  assert.deepEqual(sinCargar(HASTA_ESTA, /^public\.marcar_leida_conversacion_whatsapp$/), [], "van en HASTA_HOY, de scripts/lib/pglite-whatsapp.ts");
});

test("su tienda la deja en cero y recibe el ultimo mensaje del cliente", async () => {
  await escribe("primero", ANA, 3);
  const id = await escribe("segundo");
  assert.equal(await sinLeer(id), 2);
  assert.deepEqual(await b.como(ANA, LEER, [id]), [{ r: wamid("segundo") }]);
  assert.equal(await sinLeer(id), 0);
});

test("con la cuenta suspendida tambien queda en cero, pero no dice que mensaje confirmar", async () => {
  const id = await escribe("hola");
  await suspender(ANA);
  assert.deepEqual(await b.como(ANA, LEER, [id]), [{ r: null }]);
  assert.equal(await sinLeer(id), 0);
  assert.deepEqual(await b.como(ANA, LEER, [id]), [{ r: null }], "ni al volver a abrirla");
  await suspender(ANA, false);
  assert.deepEqual(await b.como(ANA, LEER, [id]), [{ r: wamid("hola") }], "al levantarse la suspension, si");
});

test("que otra tienda este suspendida no cambia nada en la de uno", async () => {
  const id = await escribe("hola");
  await suspender(BETO);
  assert.deepEqual(await b.como(ANA, LEER, [id]), [{ r: wamid("hola") }]);
});

test("otra tienda, o sin sesion, ni la marca ni sabe del mensaje", async () => {
  const id = await escribe("hola");
  assert.deepEqual(await b.como(BETO, LEER, [id]), [{ r: null }]);
  assert.equal(await b.como(null, LEER, [id]), "42501");
  assert.equal(await sinLeer(id), 1);
});

test("dueno y permisos, los de antes; si alguien la cambio por fuera, se detiene", async () => {
  const [ahora] = await comoEsta();
  assert.deepEqual([ahora!.dueno, ahora!.permisos], [antes[0]!.dueno, antes[0]!.permisos]);
  assert.notEqual(ahora!.cuerpo, antes[0]!.cuerpo);
  await b.db.exec(String(ahora!.cuerpo).replace("RETURN v_wamid;", "RETURN v_wamid; -- otra"));
  await assert.rejects(aplicar(), /no es la que se reviso/);
  await b.db.exec("ROLLBACK");
  await b.db.exec(String(ahora!.cuerpo));
  await aplicar();
  assert.deepEqual(await comoEsta(), [ahora]);
});

test("la reversion deja la de antes, se puede repetir, y despues se puede volver a poner", async () => {
  const [ahora] = await comoEsta();
  await b.db.query("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261231004400') ON CONFLICT DO NOTHING");
  const regreso = await reversion(VERSION);
  await b.db.exec(regreso);
  await b.db.exec(regreso);
  assert.deepEqual(await comoEsta(), antes);
  assert.deepEqual(await b.filas("SELECT version FROM supabase_migrations.schema_migrations WHERE version = '20261231004400'"), []);
  await aplicar();
  assert.deepEqual(await comoEsta(), [ahora]);
});
