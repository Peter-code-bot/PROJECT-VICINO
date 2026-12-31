/**
 * 20261231006400: un mensaje del chat se guarda una sola vez aunque se mande de nuevo con la misma clave. En PGlite: sin red,
 * cuentas ni llaves reales.
 *
 *   pnpm exec tsx scripts/test-mensaje-una-sola-vez-sql.ts
 */
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { leerDelRepo } from "./lib/pglite-moderacion";
import { crearBaseSolicitudes } from "./lib/pglite-solicitudes";
import { aplicar, bloque, revertir, sinDejarHuella } from "./lib/probar-migracion";

const NOMBRE = "20261231006400_mensaje_una_sola_vez";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REGRESO = `docs/rollback/${NOMBRE}_rollback.sql`;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ANA, BETO, CARO, SUSPENDIDA] = [1, 2, 3, 4].map(id) as [string, string, string, string];
const CHAT = id(20);
const DE_SUSPENDIDA = id(21);
const [CLAVE, OTRA] = [id(90), id(91)] as [string, string];

let db: Awaited<ReturnType<typeof crearBaseSolicitudes>>;
after(() => db.close());

/** Un trozo de una migración ya aplicada, tal cual. */
async function trozo(archivo: string, desde: RegExp): Promise<string> {
  const texto = desde.exec((await leerDelRepo(`supabase/migrations/${archivo}.sql`)).replaceAll("\r", ""))?.[0];
  assert.ok(texto, `${archivo} ya no trae ${desde}`);
  return texto;
}

before(async () => {
  db = await crearBaseSolicitudes();
  await db.exec(`
    alter table public.messages add column message_type text not null default 'user_text',
      add column sale_confirmation_id uuid, add column intent_status text, add column intent_snapshot jsonb;
    alter table public.messages enable row level security;
    create policy "Participants can send messages" on public.messages for insert to authenticated with check (false);
    create policy lee_lo_suyo on public.messages for select to authenticated using (exists (
      select 1 from public.chats c where c.id = chat_id and auth.uid() in (c.comprador_id, c.vendedor_id)));
    create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (version text primary key, name text);
    insert into supabase_migrations.schema_migrations (version) values ('20261231006400');
  `);
  const inicial = "20260912300000_iniciar_conversacion_idempotente";
  await db.exec(await trozo(inicial, /alter table public\.messages\n\s+add column if not exists clave_idempotencia uuid;/));
  await db.exec(await trozo(inicial, /create unique index if not exists messages_autor_clave_idempotencia_unica[^;]*;/));
  await db.exec(await trozo("20261023010000_venta_chat_y_resenas_local", /ALTER POLICY "Participants can send messages"[^;]*;/));
  // Como la dejó 20261231002600: pregunta quién es una vez por consulta.
  const { rows } = await db.query<{ r: string }>(`select pg_get_expr(polwithcheck, polrelid) as r from pg_policy
    where polrelid = 'public.messages'::regclass and polname = 'Participants can send messages'`);
  await db.exec(`alter policy "Participants can send messages" on public.messages
    with check (${(rows[0]?.r ?? "").replaceAll("auth.uid()", "(select auth.uid())")})`);
  // Los permisos de 20261206200000 y 20261223235900, por columnas.
  await db.exec(`revoke all on public.messages from anon, authenticated;
    grant insert (chat_id, autor_id, texto, attachments) on public.messages to authenticated;
    grant select (id, chat_id, autor_id, texto, attachments, clave_idempotencia) on public.messages to authenticated;
    grant select on public.chats to authenticated;`);

  for (const [n, quien] of [ANA, BETO, CARO, SUSPENDIDA].entries()) {
    await db.query("insert into auth.users (id) values ($1)", [quien]);
    await db.query("insert into public.profiles (id, nombre, username, is_hidden) values ($1, $2, $3, $4)",
      [quien, `P${n}`, `persona${n}`, quien === SUSPENDIDA]);
  }
  await db.exec(`insert into public.chats (id, comprador_id, vendedor_id) values
    ('${CHAT}', '${ANA}', '${BETO}'), ('${DE_SUSPENDIDA}', '${SUSPENDIDA}', '${BETO}')`);
});

/** Corre algo como esa persona, dentro de la prueba: las filas, o el código del error. */
async function como(quien: string | null, sql: string): Promise<unknown> {
  await db.exec("savepoint intento");
  await db.query("select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)",
    [quien ? JSON.stringify({ sub: quien, role: "authenticated" }) : "", quien ?? ""]);
  try {
    await db.exec(`set local role ${quien ? "authenticated" : "anon"}`);
    const { rows } = await db.query(sql);
    await db.exec("reset role; release savepoint intento");
    return rows;
  } catch (error) {
    await db.exec("rollback to savepoint intento; release savepoint intento");
    return (error as { code?: string }).code;
  }
}

const mandar = (autor: string, clave: string | null, texto = "Hola", chat = CHAT) => clave
  ? `insert into public.messages (chat_id, autor_id, texto, clave_idempotencia) values ('${chat}', '${autor}', '${texto}', '${clave}') returning texto`
  : `insert into public.messages (chat_id, autor_id, texto) values ('${chat}', '${autor}', '${texto}') returning texto`;
const guardados = async () => (await db.query<{ t: string }>("select autor_id || ' ' || texto as t from public.messages order by 1")).rows.map(({ t }) => t);
const regla = async () => (await db.query<{ r: string }>(`select pg_get_expr(polwithcheck, polrelid) as r from pg_policy
  where polrelid = 'public.messages'::regclass and polname = 'Participants can send messages'`)).rows[0]?.r;
const escribibles = async () => (await db.query<{ c: string }>(`select attname as c from pg_attribute
  where attrelid = 'public.messages'::regclass and attnum > 0 and not attisdropped
    and has_column_privilege('authenticated', attrelid, attnum, 'INSERT') order by attname`)).rows.map(({ c }) => c);

const DE_SIEMPRE = ["attachments", "autor_id", "chat_id", "texto"];
let antes: string | undefined;

test("sin la migración, un mensaje con clave contesta 42501 y sin ella entra: así la web nueva sabe mandarlo", async () => {
  antes = await regla();
  await sinDejarHuella(db, async () => {
    assert.equal(await como(ANA, mandar(ANA, CLAVE)), "42501");
    assert.deepEqual(await como(ANA, mandar(ANA, null)), [{ texto: "Hola" }]);
  });
});

test("el freno: sin el índice por autor, sin poder leer la clave o con otra regla, no cambia nada", async () => {
  for (const cambio of [
    "alter index public.messages_autor_clave_idempotencia_unica rename to vieja; drop index public.vieja",
    "revoke select (clave_idempotencia) on public.messages from authenticated",
    `alter policy "Participants can send messages" on public.messages with check (true)`,
  ]) {
    await sinDejarHuella(db, async () => {
      await db.exec(cambio);
      await assert.rejects(db.exec(await bloque(MIGRACION, "mensajes")), /No se cambia nada/);
    });
  }
  assert.equal(await regla(), antes);
});

test("se aplica, y otra vez, y solo da el permiso de la clave", async () => {
  await aplicar(db, MIGRACION);
  const nueva = await regla();
  await aplicar(db, MIGRACION);
  assert.equal(await regla(), nueva);
  assert.equal(nueva?.replace(/\s+/g, " "), antes?.replace(/\s+/g, " ").replace(" AND (clave_idempotencia IS NULL)", ""));
  assert.deepEqual(await escribibles(), [...DE_SIEMPRE, "clave_idempotencia"].sort());
  const { rows } = await db.query(`select has_column_privilege('anon', 'public.messages', 'clave_idempotencia', 'INSERT') as anon,
    has_column_privilege('authenticated', 'public.messages', 'clave_idempotencia', 'UPDATE') as cambiar`);
  assert.deepEqual(rows, [{ anon: false, cambiar: false }]);
});

test("la misma clave dos veces guarda un mensaje; otra clave o ninguna, otro", async () => {
  await sinDejarHuella(db, async () => {
    assert.deepEqual(await como(ANA, mandar(ANA, CLAVE)), [{ texto: "Hola" }]);
    assert.equal(await como(ANA, mandar(ANA, CLAVE)), "23505");
    assert.equal(await como(ANA, mandar(ANA, CLAVE, "Otra cosa")), "23505");
    assert.deepEqual(await como(ANA, `select texto from public.messages where autor_id = '${ANA}' and clave_idempotencia = '${CLAVE}'`), [{ texto: "Hola" }]);
    assert.deepEqual(await como(ANA, mandar(ANA, OTRA)), [{ texto: "Hola" }]);
    assert.deepEqual(await como(ANA, mandar(ANA, null)), [{ texto: "Hola" }]);
    assert.deepEqual(await como(ANA, mandar(ANA, null)), [{ texto: "Hola" }], "la web de hoy, sin clave, sigue igual");
    assert.equal((await guardados()).length, 4);
  });
});

test("la clave de otra persona no tapa su mensaje, no choca y no dice nada", async () => {
  await sinDejarHuella(db, async () => {
    // Beto pone la clave primero: el mensaje de Ana entra igual.
    assert.deepEqual(await como(BETO, mandar(BETO, CLAVE, "De Beto")), [{ texto: "De Beto" }]);
    assert.deepEqual(await como(ANA, mandar(ANA, CLAVE, "De Ana")), [{ texto: "De Ana" }]);
    assert.deepEqual(await guardados(), [`${ANA} De Ana`, `${BETO} De Beto`]);
    // A nombre de otra persona, ni con clave; y quien no está en el chat ni manda ni lee.
    assert.equal(await como(BETO, mandar(ANA, OTRA)), "42501");
    assert.equal(await como(CARO, mandar(CARO, CLAVE)), "42501");
    assert.deepEqual(await como(CARO, `select id from public.messages where clave_idempotencia = '${CLAVE}'`), []);
  });
});

test("lo que no se podía mandar sigue sin poderse, con clave o sin ella", async () => {
  await sinDejarHuella(db, async () => {
    for (const clave of [CLAVE, null]) {
      assert.equal(await como(SUSPENDIDA, mandar(SUSPENDIDA, clave, "Hola", DE_SUSPENDIDA)), "42501");
      assert.equal(await como(null, mandar(ANA, clave)), "42501");
    }
    // La regla misma, sin el freno de las columnas: solo texto normal.
    await db.exec("grant insert on public.messages to authenticated");
    for (const [campo, valor] of [["message_type", "'purchase_intent'"], ["sale_confirmation_id", `'${id(5)}'`], ["intent_status", "'pending'"], ["intent_snapshot", "'{}'"]]) {
      assert.equal(await como(ANA, `insert into public.messages (chat_id, autor_id, texto, clave_idempotencia, ${campo})
        values ('${CHAT}', '${ANA}', 'Hola', '${CLAVE}', ${valor})`), "42501", campo);
    }
  });
});

test("el regreso la deja como estaba, dos veces, y conserva los mensajes con su clave", async () => {
  await db.query(`insert into public.messages (chat_id, autor_id, texto, clave_idempotencia) values ('${CHAT}', '${ANA}', 'Hola', '${CLAVE}')`);
  await revertir(db, REGRESO);
  await revertir(db, REGRESO);
  assert.equal(await regla(), antes);
  assert.deepEqual(await escribibles(), DE_SIEMPRE);
  assert.deepEqual(await guardados(), [`${ANA} Hola`]);
  assert.equal((await db.query("select 1 from supabase_migrations.schema_migrations where version = '20261231006400'")).rows.length, 0);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await escribibles(), [...DE_SIEMPRE, "clave_idempotencia"].sort());
});
