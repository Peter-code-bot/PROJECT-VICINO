// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261226000100_fichas_de_cliente: las etiquetas y el recordatorio que quien vende guarda de un cliente. Que nadie
// mas las lea, que solo se guarden de alguien con quien hay chat, y que el recordatorio avise una vez.
//
//   pnpm exec tsx scripts/test-fichas-de-cliente-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (ruta: string) => (await readFile(path.join(root, ruta), "utf8")).replaceAll("\r\n", "\n");
const sinTransaccion = (sql: string) => sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gm, "");
const MIGRACION = "supabase/migrations/20261226000100_fichas_de_cliente.sql";
const REVERSION = "docs/rollback/20261226000100_fichas_de_cliente_rollback.sql";
const NOMBRE_PUBLICO = "supabase/migrations/20261003213000_identidad_publica_modo_tienda.sql";
const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VENDE = id(1), CLIENTE = id(2), OTRO_CLIENTE = id(3), EXTRANO = id(4);

type Fila = Record<string, unknown>;
let db: PGlite;

/** Corre una consulta como la app. Devuelve las filas, o el codigo del error. */
async function como(persona: string | null, sql: string, rol = "authenticated"): Promise<Fila[] | string> {
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol}; SELECT set_config('request.jwt.claim.sub', '${persona ?? ""}', true);`);
  try {
    const { rows } = await db.query<Fila>(sql);
    await db.exec("COMMIT");
    return rows;
  } catch (error) {
    await db.exec("ROLLBACK");
    return (error as { code: string }).code;
  }
}

/** Como guarda la app: un upsert de PostgREST, que tambien escribe cliente_id. */
const guardar = (persona: string, cliente: string, { etiquetas = "{}", el = "NULL", que = "NULL" } = {}) =>
  como(persona, `INSERT INTO public.fichas_de_cliente (cliente_id, etiquetas, recordar_el, recordar_que)
    VALUES ('${cliente}', '${etiquetas}', ${el}, ${que})
    ON CONFLICT (user_id, cliente_id) DO UPDATE SET cliente_id = EXCLUDED.cliente_id, etiquetas = EXCLUDED.etiquetas,
      recordar_el = EXCLUDED.recordar_el, recordar_que = EXCLUDED.recordar_que
    RETURNING etiquetas`);
const avisar = async () => (await db.query<{ n: number }>("SELECT public.avisar_recordatorios_de_cliente() AS n")).rows[0]!.n;
const avisos = async () => (await db.query<Fila>("SELECT user_id, tipo, titulo, mensaje, data FROM public.notifications ORDER BY titulo")).rows;

before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    CREATE SCHEMA cron; CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text, command text);
    CREATE FUNCTION cron.schedule(a text, b text, c text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job VALUES (a, b, c); SELECT 1::bigint $$;
    CREATE FUNCTION cron.unschedule(a text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname = a; SELECT true $$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, nombre text, es_vendedor boolean, seller_type text, nombre_negocio text);
    CREATE TABLE public.chats (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      comprador_id uuid REFERENCES public.profiles ON DELETE CASCADE, vendedor_id uuid REFERENCES public.profiles ON DELETE CASCADE);
    ALTER TABLE public.chats ENABLE ROW LEVEL SECURITY;
    CREATE POLICY participantes ON public.chats FOR SELECT USING (auth.uid() IN (comprador_id, vendedor_id));
    CREATE TABLE public.user_blocks (blocker_id uuid, blocked_id uuid);
    CREATE TABLE public.notifications (user_id uuid REFERENCES public.profiles ON DELETE CASCADE, tipo text, titulo text, mensaje text, data jsonb);`);
  await db.exec(tramo(await leer(NOMBRE_PUBLICO), "CREATE OR REPLACE FUNCTION public.profile_public_name(", "TO anon, authenticated, service_role;"));
  await db.exec(`BEGIN; ${await leer(MIGRACION)} COMMIT;`);
});
after(() => db.close());
beforeEach(async () => {
  await db.exec(`DELETE FROM public.user_blocks; DELETE FROM public.profiles;
    INSERT INTO public.profiles VALUES ('${VENDE}', 'Vende'), ('${CLIENTE}', 'Ana'), ('${OTRO_CLIENTE}', '  '), ('${EXTRANO}', 'Extraño');
    INSERT INTO public.chats (id, comprador_id, vendedor_id) VALUES ('${id(21)}', '${CLIENTE}', '${VENDE}'), ('${id(22)}', '${OTRO_CLIENTE}', '${VENDE}');`);
});

test("quien vende guarda y cambia la ficha de su cliente", async () => {
  assert.deepEqual(await guardar(VENDE, CLIENTE, { etiquetas: '{"Paga puntual"}' }), [{ etiquetas: ["Paga puntual"] }]);
  assert.deepEqual(await guardar(VENDE, CLIENTE, { etiquetas: '{Mayoreo,"Paga puntual"}' }), [{ etiquetas: ["Mayoreo", "Paga puntual"] }]);
  assert.equal(((await como(VENDE, "SELECT * FROM public.fichas_de_cliente")) as Fila[]).length, 1);
});

test("el cliente no la ve, no la cambia y no puede preguntar por ella", async () => {
  await guardar(VENDE, CLIENTE, { etiquetas: "{Regatea}" });
  for (const persona of [CLIENTE, EXTRANO]) {
    assert.deepEqual(await como(persona, "SELECT * FROM public.fichas_de_cliente"), []);
    assert.deepEqual(await como(persona, "UPDATE public.fichas_de_cliente SET etiquetas = '{}' RETURNING etiquetas"), []);
    assert.deepEqual(await como(persona, "DELETE FROM public.fichas_de_cliente RETURNING etiquetas"), []);
    assert.equal(await como(persona, `INSERT INTO public.fichas_de_cliente (user_id, cliente_id) VALUES ('${VENDE}', '${CLIENTE}')`), "42501");
  }
  assert.equal(await como(null, "SELECT * FROM public.fichas_de_cliente", "anon"), "42501");
});

test("solo de quien le escribio como cliente", async () => {
  assert.equal(await guardar(VENDE, EXTRANO), "42501", "sin chat");
  assert.equal(await guardar(CLIENTE, VENDE), "42501", "quien compra no guarda ficha de quien le vende");
  assert.equal(await guardar(VENDE, VENDE), "42501");
  await guardar(VENDE, CLIENTE);
  assert.equal(await como(VENDE, `UPDATE public.fichas_de_cliente SET cliente_id = '${EXTRANO}'`), "42501", "ni pasandole la de otro");
});

test("hasta 5 etiquetas, cortas y sin repetir", async () => {
  for (const malas of ["{a,b,c,d,e,f}", '{""}', '{" a"}', `{${"a".repeat(25)}}`, "{Mayoreo,mayoreo}", "{NULL}"]) {
    assert.equal(await guardar(VENDE, CLIENTE, { etiquetas: malas }), "23514", malas);
  }
  assert.deepEqual(await guardar(VENDE, CLIENTE, { etiquetas: `{a,b,c,d,${"e".repeat(24)}}` }), [{ etiquetas: ["a", "b", "c", "d", "e".repeat(24)] }]);
  assert.equal(await guardar(VENDE, CLIENTE, { que: "'sin fecha'" }), "23514");
  assert.equal(await guardar(VENDE, CLIENTE, { el: "now()", que: `'${"x".repeat(141)}'` }), "23514");
});

test("el recordatorio vencido avisa una sola vez, a quien vende, y se quita; las etiquetas se quedan", async () => {
  await guardar(VENDE, CLIENTE, { etiquetas: "{Mayoreo}", el: "now() - interval '1 minute'", que: "'Preguntarle por el pedido'" });
  await guardar(VENDE, OTRO_CLIENTE, { el: "now() - interval '1 hour'" });
  assert.equal(await avisar(), 2);
  assert.deepEqual(await avisos(), [
    { user_id: VENDE, tipo: "recordatorio_cliente", titulo: "Recordatorio: Ana", mensaje: "Preguntarle por el pedido", data: { chat_id: id(21) } },
    { user_id: VENDE, tipo: "recordatorio_cliente", titulo: "Recordatorio: Usuario", mensaje: "Pediste que te recordáramos escribirle.", data: { chat_id: id(22) } },
  ]);
  assert.equal(await avisar(), 0);
  assert.deepEqual(await como(VENDE, `SELECT etiquetas, recordar_el, recordar_que FROM public.fichas_de_cliente WHERE cliente_id = '${CLIENTE}'`),
    [{ etiquetas: ["Mayoreo"], recordar_el: null, recordar_que: null }]);
});

test("el aviso nombra a quien compra como se ve en la app: a una tienda por su negocio, nunca por quien la lleva", async () => {
  await db.exec(`UPDATE public.profiles SET es_vendedor = true, seller_type = 'business', nombre_negocio = 'Pan de Lupe' WHERE id = '${CLIENTE}'`);
  await db.exec(`UPDATE public.profiles SET nombre = 'Beto', es_vendedor = true, seller_type = 'business', nombre_negocio = ' ' WHERE id = '${OTRO_CLIENTE}'`);
  for (const cliente of [CLIENTE, OTRO_CLIENTE]) await guardar(VENDE, cliente, { el: "now()" });
  assert.equal(await avisar(), 2);
  assert.deepEqual((await avisos()).map((a) => a.titulo), ["Recordatorio: Pan de Lupe", "Recordatorio: Tienda"]);
});

test("el que falta por llegar no avisa, y con un bloqueo tampoco", async () => {
  await guardar(VENDE, CLIENTE, { el: "now() + interval '1 hour'" });
  assert.equal(await avisar(), 0);
  await guardar(VENDE, CLIENTE, { el: "now()" });
  await db.exec(`INSERT INTO public.user_blocks VALUES ('${CLIENTE}', '${VENDE}')`);
  assert.equal(await avisar(), 0);
  assert.deepEqual(await avisos(), []);
});

test("la app no puede disparar los avisos; los corre la base cada 15 minutos", async () => {
  for (const rol of ["authenticated", "anon"]) assert.equal(await como(VENDE, "SELECT public.avisar_recordatorios_de_cliente()", rol), "42501");
  assert.deepEqual((await db.query("SELECT * FROM cron.job")).rows, [
    { jobname: "recordatorios-de-cliente", schedule: "*/15 * * * *", command: "SELECT public.avisar_recordatorios_de_cliente()" },
  ]);
});

test("se van con la cuenta de cualquiera de los dos", async () => {
  for (const cuenta of [CLIENTE, VENDE]) {
    await db.exec(`INSERT INTO public.profiles VALUES ('${CLIENTE}') ON CONFLICT DO NOTHING;
      INSERT INTO public.chats (comprador_id, vendedor_id) SELECT '${CLIENTE}', '${VENDE}' WHERE NOT EXISTS (SELECT 1 FROM public.chats WHERE comprador_id = '${CLIENTE}');`);
    await guardar(VENDE, CLIENTE);
    await db.exec(`DELETE FROM public.profiles WHERE id = '${cuenta}'`);
    assert.deepEqual((await db.query("SELECT * FROM public.fichas_de_cliente")).rows, []);
  }
});

test("la reversion no deja nada", async () => {
  await db.exec(`BEGIN; INSERT INTO supabase_migrations.schema_migrations VALUES ('20261226000100'); ${sinTransaccion(await leer(REVERSION))}`);
  try {
    const { rows } = await db.query(`SELECT to_regclass('public.fichas_de_cliente') AS tabla, to_regproc('public.avisar_recordatorios_de_cliente') AS avisar,
      to_regproc('public.etiquetas_de_cliente_validas') AS validas, (SELECT count(*)::int FROM cron.job) AS tareas,
      (SELECT count(*)::int FROM supabase_migrations.schema_migrations) AS registro`);
    assert.deepEqual(rows, [{ tabla: null, avisar: null, validas: null, tareas: 0, registro: 0 }]);
  } finally {
    await db.exec("ROLLBACK");
  }
});
