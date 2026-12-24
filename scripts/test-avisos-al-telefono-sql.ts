// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261222224103_avisos_de_la_campana_al_telefono, con la lista de tipos de la ultima
// migracion que la cambia: los recordatorios y las ofertas recibidas llegan a send-push una vez
// cada uno, lo demas se queda en la campana, y ningun fallo del aviso al telefono impide guardar
// el de la campana.
//
// Vault y pg_net son de mentira: cada llamada se anota en net.llamadas en vez de salir. Las
// funciones que escriben avisos (la de las ofertas y la del equipo) son las de sus migraciones.
//
//   pnpm exec tsx scripts/test-avisos-al-telefono-sql.ts
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { AVISOS_DE_LA_CAMPANA } from "../supabase/functions/send-push/avisos.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r\n/g, "\n");

const NOMBRE = "20261222224103_avisos_de_la_campana_al_telefono";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CLARA = id(1); // tiene una cita y publica una solicitud
const LUPE = id(2); // vende
const MODERADORA = id(3);
const CITA = id(10);
const SILLA = id(20);

async function abrirBase() {
  const db = new PGlite();
  const equipo = await leer("supabase/migrations/20260826080000_lock_down_create_notification.sql");
  const delEquipo = /CREATE OR REPLACE FUNCTION public\.notify_user_as_staff\([\s\S]*?\$function\$;/.exec(equipo)?.[0];
  assert.ok(delEquipo, "no esta notify_user_as_staff en su migracion");
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE SCHEMA vault; CREATE SCHEMA net; CREATE PUBLICATION supabase_realtime;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
    INSERT INTO vault.decrypted_secrets VALUES ('service_role_key', 'de-mentira');
    CREATE TABLE net.llamadas (n serial, url text, headers jsonb, body jsonb, espera integer);
    CREATE FUNCTION net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) RETURNS bigint
      LANGUAGE sql AS $$ INSERT INTO net.llamadas (url, headers, body, espera) VALUES ($1, $2, $3, $4); SELECT 1::bigint $$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    INSERT INTO public.profiles VALUES ('${CLARA}'), ('${LUPE}'), ('${MODERADORA}');
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator');
    CREATE FUNCTION public.has_role(uuid, app_role) RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT $1 = '${MODERADORA}' AND $2 = 'moderator' $$;
    CREATE TABLE public.user_blocks (blocker_id uuid, blocked_id uuid);
    CREATE TABLE public.purchase_requests (id uuid PRIMARY KEY, buyer_id uuid, title text);
    INSERT INTO public.purchase_requests VALUES ('${SILLA}', '${CLARA}', 'Busco silla');
    CREATE TABLE public.request_responses (id uuid DEFAULT gen_random_uuid(), request_id uuid, seller_id uuid);`);
  await db.exec(await leer("supabase/migrations/20260320000014_notifications.sql"));
  await db.exec(await leer("supabase/migrations/20260826310000_notifications_anon_no_pinta_nada.sql"));
  await db.exec(await leer("supabase/migrations/20261222190000_aviso_de_oferta_recibida.sql"));
  await db.exec(delEquipo);
  return db;
}

/** Las sentencias que crean o quitan el disparador del telefono, en mayusculas o minusculas y con o sin OR REPLACE. */
const sobreElDisparador = (sql: string): string[] =>
  sql.match(/^[ \t]*(?:CREATE|DROP)\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+(?:IF\s+EXISTS\s+)?"?push_on_notification_pgnet\b[^;]*;/gim) ?? [];

/** El disparador del telefono como lo deja la ultima migracion que lo toca: ahi esta la lista vigente. */
async function disparadorVigente(): Promise<string> {
  const archivos = (await readdir(path.join(root, "supabase/migrations"))).filter((archivo) => archivo.endsWith(".sql")).sort();
  const textos = await Promise.all(archivos.map((archivo) => leer(`supabase/migrations/${archivo}`)));
  const ultima = textos.map(sobreElDisparador).filter((sentencias) => sentencias.length > 0).at(-1);
  assert.ok(ultima, "ninguna migracion define push_on_notification_pgnet");
  return ultima.join("\n");
}

interface Llamada {
  url: string;
  headers: Record<string, string>;
  body: { type: string; table: string; record: Record<string, unknown> };
  espera: number;
}

/** Lo que salio hacia send-push desde la ultima vez que se pregunto. */
async function salieron(db: PGlite): Promise<Llamada[]> {
  const { rows } = await db.query<Llamada>("SELECT url, headers, body, espera FROM net.llamadas ORDER BY n");
  await db.exec("DELETE FROM net.llamadas");
  return rows;
}
const enLaCampana = async (db: PGlite) =>
  (await db.query("SELECT * FROM notifications ORDER BY created_at, id")).rows as Record<string, unknown>[];

/** `quien` null es la llave de servicio: entra sin sesion, como la funcion de recordatorios. */
async function como(db: PGlite, quien: string | null, sql: string, valores: unknown[] = []) {
  await db.exec(`SET ROLE ${quien ? "authenticated" : "service_role"}; SELECT set_config('request.jwt.claim.sub', '${quien ?? ""}', false)`);
  try {
    await db.query(sql, valores);
  } finally {
    await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false)");
  }
}

const recordar = (db: PGlite, tipo = "recordatorio_cita_1h") =>
  como(db, null, `INSERT INTO notifications (user_id, tipo, titulo, mensaje, data)
    SELECT u, $1, 'Cita en 1 hora', 'Tu cita "Masaje" es en 1 hora (16:00)', $2 FROM unnest($3::uuid[]) u`,
    [tipo, { appointment_id: CITA }, [CLARA, LUPE]]);
const ofertar = (db: PGlite) =>
  como(db, LUPE, "INSERT INTO request_responses (request_id, seller_id) VALUES ($1, $2)", [SILLA, LUPE]);

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const disparador = await disparadorVigente();
  const migracion = `${await leer(`supabase/migrations/${NOMBRE}.sql`)}\n${disparador}`;
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const db = await abrirBase();

  await check("la ultima definicion del disparador se encuentra escrita de cualquier forma", async () => {
    const quitar = "DROP TRIGGER IF EXISTS push_on_notification_pgnet ON public.notifications;";
    for (const crear of [
      "CREATE OR REPLACE TRIGGER push_on_notification_pgnet",
      "CREATE TRIGGER push_on_notification_pgnet",
      "create or replace trigger push_on_notification_pgnet",
      '  create  trigger "push_on_notification_pgnet"',
    ]) {
      const sentencia = `${crear}\n  AFTER INSERT ON public.notifications\n  FOR EACH ROW EXECUTE FUNCTION f();`;
      assert.deepEqual(sobreElDisparador(`-- ${sentencia}\n${quitar}\n${sentencia}`), [quitar, sentencia]);
    }
  });

  await check("antes de la migracion, un recordatorio solo enciende la campana", async () => {
    await recordar(db);
    assert.equal((await enLaCampana(db)).length, 2);
    assert.deepEqual(await salieron(db), []);
  });

  await check("aplicarla, aunque sea dos veces, no hace sonar los avisos que ya estaban", async () => {
    await db.exec(migracion);
    await db.exec(migracion);
    assert.deepEqual(await salieron(db), []);
  });

  await check("un recordatorio llega a send-push una vez por persona, con su fila", async () => {
    const antes = (await enLaCampana(db)).length;
    await recordar(db);
    const llamadas = await salieron(db);
    assert.deepEqual(llamadas.map((l) => l.body.record.user_id).sort(), [CLARA, LUPE]);
    for (const { url, headers, body, espera } of llamadas) {
      assert.equal(url, "https://oxxdkwywprkfghhbnoto.supabase.co/functions/v1/send-push");
      assert.equal(headers.Authorization, "Bearer de-mentira");
      assert.equal(espera, 30000);
      assert.deepEqual([body.type, body.table], ["INSERT", "notifications"]);
      const { tipo, titulo, mensaje, data } = body.record;
      assert.deepEqual({ tipo, titulo, mensaje, data }, {
        tipo: "recordatorio_cita_1h",
        titulo: "Cita en 1 hora",
        mensaje: 'Tu cita "Masaje" es en 1 hora (16:00)',
        data: { appointment_id: CITA },
      });
    }
    assert.equal((await enLaCampana(db)).length, antes + 2);
  });

  await check("una oferta hecha desde la app suena a quien publico la solicitud, y solo a esa persona", async () => {
    await ofertar(db);
    const llamadas = await salieron(db);
    assert.deepEqual(llamadas.map(({ body: { record: r } }) => [r.user_id, r.tipo, r.data]), [
      [CLARA, "solicitud_oferta", { request_id: SILLA, seller_id: LUPE }],
    ]);
  });

  await check("suenan justo los tipos que send-push sabe abrir, y ninguno mas", async () => {
    for (const tipo of AVISOS_DE_LA_CAMPANA.keys()) {
      await recordar(db, tipo);
      assert.equal((await salieron(db)).length, 2, tipo);
    }
    const otros = [
      "cita_agendada", "cita_cancelada", "message", "sale_confirmation", "sale_completed", "review_reminder",
      "trust_upgrade", "dispute", "comunidad_comentario", "comunidad_solicitud", "comunidad_evento",
    ];
    for (const tipo of otros) await recordar(db, tipo);
    assert.deepEqual(await salieron(db), []);
    const enElDisparador = /WHEN \(NEW\.tipo IN \(([^)]*)\)\)/i.exec(disparador)?.[1] ?? "";
    assert.deepEqual([...enElDisparador.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort(), [...AVISOS_DE_LA_CAMPANA.keys()].sort());
  });

  await check("un aviso que escribe a mano alguien del equipo se queda en la campana, sea del tipo que sea", async () => {
    const antes = (await enLaCampana(db)).length;
    for (const tipo of AVISOS_DE_LA_CAMPANA.keys()) {
      await como(db, MODERADORA, "SELECT notify_user_as_staff($1, $2, 'Titulo', 'Mensaje')", [CLARA, tipo]);
    }
    assert.equal((await enLaCampana(db)).length, antes + AVISOS_DE_LA_CAMPANA.size);
    assert.deepEqual(await salieron(db), []);
  });

  await check("leer un aviso no lo hace sonar otra vez", async () => {
    await como(db, CLARA, "UPDATE notifications SET leida = true WHERE user_id = $1", [CLARA]);
    assert.deepEqual(await salieron(db), []);
  });

  await check("sin llave en Vault o con pg_net caido, el aviso de la campana se guarda igual", async () => {
    const roturas: [string, string][] = [
      ["UPDATE vault.decrypted_secrets SET name = 'otra'", "UPDATE vault.decrypted_secrets SET name = 'service_role_key'"],
      ["ALTER TABLE net.llamadas RENAME TO rota", "ALTER TABLE net.rota RENAME TO llamadas"],
    ];
    for (const [romper, arreglar] of roturas) {
      const antes = (await enLaCampana(db)).length;
      await db.exec(romper);
      await recordar(db);
      await db.exec(arreglar);
      assert.equal((await enLaCampana(db)).length, antes + 2, romper);
      assert.deepEqual(await salieron(db), [], romper);
    }
  });

  await check("la funcion corre como su dueno, con la ruta cerrada, y no se puede llamar desde la API", async () => {
    const { rows } = await db.query(`
      SELECT p.prosecdef, p.proconfig, r.rol, has_function_privilege(r.rol, p.oid, 'EXECUTE') AS puede
        FROM pg_proc p, (VALUES ('anon'), ('authenticated')) r(rol)
       WHERE p.oid = 'public.call_send_push_on_notification()'::regprocedure ORDER BY r.rol`);
    assert.deepEqual(rows, ["anon", "authenticated"].map((rol) => ({ prosecdef: true, proconfig: ['search_path=""'], rol, puede: false })));
  });

  await check("la reversion calla el telefono sin perder avisos, y lo que ella dice para encenderlo hace sonar todos", async () => {
    const encender = /^--\s+(ALTER TABLE .+ ENABLE TRIGGER .+;)$/m.exec(reversion)?.[1];
    assert.ok(encender, "la reversion no dice como encenderlo otra vez");
    const antes = (await enLaCampana(db)).length;
    await db.exec(reversion);
    for (const tipo of AVISOS_DE_LA_CAMPANA.keys()) await recordar(db, tipo);
    assert.deepEqual(await salieron(db), []);
    await db.exec(encender);
    for (const tipo of AVISOS_DE_LA_CAMPANA.keys()) {
      await recordar(db, tipo);
      assert.equal((await salieron(db)).length, 2, tipo);
    }
    assert.equal((await enLaCampana(db)).length, antes + 4 * AVISOS_DE_LA_CAMPANA.size);
  });

  await db.close();
  console.log(`\n${checks} comprobaciones de los avisos al telefono`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
