// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261223210000_clics_de_enlaces_sin_cuentas_internas: el toque de una cuenta interna,
// o de quien se opuso a las estadisticas, en el enlace de un negocio no se guarda y, por la app, la
// respuesta es la misma que recibe cualquiera.
//
// Las tablas de toques, de cuentas internas y de oposicion, y la funcion de antes, salen de las
// migraciones que las crearon, no de una copia. Todo se pide con SET ROLE, como desde la app.
//
//   pnpm exec tsx scripts/test-clics-de-enlaces-sin-internas-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261223210000_clics_de_enlaces_sin_cuentas_internas";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TIENDA = id(1);
const OCULTA = id(2);
const CLIENTA = id(3);
const OPUESTA = id(4);
const EQUIPO = id(5);
const PRUEBA = id(6);
const SINTETICA = id(7);

const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

async function abrirBase() {
  const db = new PGlite();
  const internas = await leer("supabase/migrations/20261102120000_cuentas_internas.sql");
  const enlaces = await leer("supabase/migrations/20261108120000_enlaces_de_contacto_del_negocio.sql");
  const redes = await leer("supabase/migrations/20261108230000_mas_redes_del_negocio.sql");
  const oposicion = await leer("supabase/migrations/20261216090000_interacciones_por_seccion.sql");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Lo que Supabase da por defecto a lo que se crea en public.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA actividad_panel_privada;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY, es_vendedor boolean DEFAULT false, is_hidden boolean NOT NULL DEFAULT false,
      instagram_usuario text, whatsapp_numero text, google_maps_url text, google_resenas_url text,
      facebook_ruta text, facebook_messenger boolean, tiktok_usuario text, youtube_ruta text, x_usuario text,
      linkedin_ruta text, threads_usuario text, pinterest_usuario text, telegram_usuario text);`);
  await db.exec(tramo(internas, "CREATE TABLE IF NOT EXISTS public.cuentas_internas (", "\n);"));
  await db.exec(tramo(internas, "ALTER TABLE public.cuentas_internas ENABLE", "FROM PUBLIC, anon, authenticated;"));
  await db.exec(tramo(oposicion, "CREATE TABLE IF NOT EXISTS actividad_panel_privada.interacciones_exclusiones (", "service_role;"));
  await db.exec(tramo(enlaces, "CREATE TABLE IF NOT EXISTS public.clics_enlaces_negocio (", "\n);"));
  await db.exec(tramo(enlaces, "ALTER TABLE public.clics_enlaces_negocio ENABLE", "USING (auth.uid() = vendedor_id);"));
  await db.exec(tramo(redes, "ALTER TABLE public.clics_enlaces_negocio", "    ));"));
  await db.exec(tramo(redes, "CREATE OR REPLACE FUNCTION public.registrar_clic_enlace_negocio(", "TO anon, authenticated;"));
  await db.exec(tramo(redes, "CREATE OR REPLACE FUNCTION public.clics_enlaces_negocio_por_canal(", "TO authenticated;"));
  const personas = [TIENDA, OCULTA, CLIENTA, OPUESTA, EQUIPO, PRUEBA, SINTETICA].map((uno) => `('${uno}')`).join();
  await db.exec(`
    INSERT INTO auth.users VALUES ${personas};
    INSERT INTO public.profiles (id) VALUES ${personas};
    UPDATE public.profiles SET es_vendedor = true, whatsapp_numero = '2220000000' WHERE id IN ('${TIENDA}', '${OCULTA}');
    UPDATE public.profiles SET is_hidden = true WHERE id = '${OCULTA}';
    INSERT INTO public.cuentas_internas (user_id, tipo, motivo) VALUES
      ('${EQUIPO}', 'equipo', 'prueba'), ('${PRUEBA}', 'prueba', 'prueba'), ('${SINTETICA}', 'sintetica', 'prueba');
    INSERT INTO actividad_panel_privada.interacciones_exclusiones VALUES ('${OPUESTA}');`);
  return db;
}

async function como<T>(db: PGlite, quien: string | null, hacer: () => Promise<T>) {
  await db.exec(`SET ROLE ${quien ? "authenticated" : "anon"}; SELECT set_config('request.jwt.claim.sub', '${quien ?? ""}', false)`);
  try {
    return await hacer();
  } finally {
    await db.exec("RESET ROLE");
  }
}

/** Lo que contesta la base a esa persona al tocar un enlace. */
const tocar = (db: PGlite, quien: string | null, tienda = TIENDA, canal = "whatsapp") =>
  como(db, quien, async () =>
    (await db.query<{ anotado: boolean }>("SELECT registrar_clic_enlace_negocio($1, $2) AS anotado", [tienda, canal])).rows[0]?.anotado);
/** Los toques guardados, por si llevaban sesion o no. */
const guardados = async (db: PGlite) =>
  (await db.query<{ con_sesion: boolean }>("SELECT con_sesion FROM clics_enlaces_negocio ORDER BY con_sesion")).rows.map((fila) => fila.con_sesion);
const vaciar = (db: PGlite) => db.exec("DELETE FROM clics_enlaces_negocio");
const huella = async (db: PGlite) =>
  (await db.query<{ md5: string }>("SELECT md5(prosrc) FROM pg_proc WHERE proname = 'registrar_clic_enlace_negocio'")).rows.map((fila) => fila.md5).join();

const NO_CUENTAN: [string, string][] = [["del equipo", EQUIPO], ["de prueba", PRUEBA], ["sintetica", SINTETICA], ["que se opuso", OPUESTA]];
const conCodigo = (code: string) => (error: { code?: string }) => error.code === code;

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const aplicar = () => db.transaction((tx) => tx.exec(migracion));

  const db = await abrirBase();
  const deAntes = await huella(db);
  await check("antes, el toque de una cuenta interna o que se opuso contaba como el de cualquiera", async () => {
    for (const [caso, quien] of NO_CUENTAN) assert.equal(await tocar(db, quien), true, caso);
    assert.deepEqual(await guardados(db), [true, true, true, true]);
    await vaciar(db);
  });

  await check("se aplica, y otra vez sobre si misma", async () => {
    await aplicar();
    await aplicar();
    assert.notEqual(await huella(db), deAntes);
  });

  await check("ya no se guarda, y la respuesta es la misma que recibe cualquiera", async () => {
    for (const [caso, quien] of NO_CUENTAN) assert.equal(await tocar(db, quien), true, caso);
    assert.deepEqual(await guardados(db), []);
  });

  await check("los demas cuentan igual que antes, con sesion y sin ella", async () => {
    assert.equal(await tocar(db, CLIENTA), true);
    assert.equal(await tocar(db, null), true);
    assert.deepEqual(await guardados(db), [false, true]);
  });

  await check("quien vende ve en su panel solo los que cuentan", async () => {
    const panel = await como(db, TIENDA, () => db.query("SELECT canal, clics FROM clics_enlaces_negocio_por_canal()"));
    assert.deepEqual(panel.rows, [{ canal: "whatsapp", clics: 2 }]);
    await vaciar(db);
  });

  await check("lo que no contaba sigue sin contar, tambien para una cuenta interna", async () => {
    assert.equal(await tocar(db, TIENDA), false, "quien vende, en su propio enlace");
    for (const quien of [CLIENTA, EQUIPO, null]) {
      assert.equal(await tocar(db, quien, TIENDA, "telegram"), false, "un canal que no tiene puesto");
      assert.equal(await tocar(db, quien, OCULTA), false, "una tienda oculta");
      await assert.rejects(tocar(db, quien, TIENDA, "fax"), conCodigo("22023"));
    }
    assert.deepEqual(await guardados(db), []);
  });

  await check("lo que no se guarda no gasta el tope de 20 por minuto, y el tope es igual para todos", async () => {
    for (let i = 0; i < 25; i++) assert.equal(await tocar(db, EQUIPO), true);
    for (let i = 0; i < 20; i++) assert.equal(await tocar(db, CLIENTA), true);
    for (const quien of [CLIENTA, EQUIPO, OPUESTA, null]) assert.equal(await tocar(db, quien), false);
    assert.equal((await guardados(db)).length, 20);
    await vaciar(db);
  });

  await check("la app no puede leer quien es interno ni quien se opuso", async () => {
    for (const quien of [CLIENTA, EQUIPO, null]) {
      await assert.rejects(como(db, quien, () => db.query("SELECT * FROM cuentas_internas")), conCodigo("42501"));
      await assert.rejects(como(db, quien, () => db.query("SELECT * FROM actividad_panel_privada.interacciones_exclusiones")), conCodigo("42501"));
      await assert.rejects(como(db, quien, () => db.query("INSERT INTO clics_enlaces_negocio (vendedor_id, canal) VALUES ($1, 'whatsapp')", [TIENDA])), conCodigo("42501"));
    }
  });

  await check("la reversion deja la funcion de antes, y se puede correr dos veces", async () => {
    await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text)");
    await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261223210000', 'clics_de_enlaces_sin_cuentas_internas'), ('1', 'otra')");
    await db.exec(reversion);
    await db.exec(reversion);
    assert.equal(await huella(db), deAntes);
    assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "1" }]);
    assert.equal(await tocar(db, EQUIPO), true);
    assert.deepEqual(await guardados(db), [true]);
  });

  await check("si el cuerpo vivo no es el revisado, no se aplica ni se revierte nada", async () => {
    const otro = "CREATE OR REPLACE FUNCTION registrar_clic_enlace_negocio(p_vendedor_id uuid, p_canal text) RETURNS boolean LANGUAGE sql AS 'SELECT false'";
    await db.exec(otro);
    const suHuella = await huella(db);
    await assert.rejects(aplicar(), /no es el revisado/);
    await assert.rejects(db.exec(reversion), /no es el revisado/);
    await db.exec("ROLLBACK");
    assert.equal(await huella(db), suHuella);
  });

  console.log(`\n${checks} comprobaciones de ${NOMBRE} en verde.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
