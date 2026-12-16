import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const privada = "actividad_panel_privada";
const migracion = "20261215130000_recorrido_compra_panel";
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin = 90;
const vendedor = 91;
const producto = 201;
const obtener = "SELECT public.obtener_recorrido_compra_panel() AS valor";
const denegado = (error) => error.code === "42501";

async function cargar(ruta) {
  await db.exec(await readFile(new URL(ruta, import.meta.url), "utf8"));
}

async function valor(sql, params = []) {
  return (await db.query(sql, params)).rows[0]?.valor;
}

async function como(actor, sql, params = [], rol = "authenticated", anonima = false) {
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol}`);
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ sub: actor === null ? null : uid(actor), is_anonymous: anonima })]);
    const salida = await valor(sql, params);
    await db.exec("COMMIT");
    return salida;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

const toque = (actor, clave, ficha = producto) => como(actor,
  "SELECT public.registrar_toque_compra_panel($1,$2) AS valor", [uid(clave), uid(ficha)]);
const apertura = (actor, clave, chat) => como(actor,
  "SELECT public.registrar_chat_compra_panel($1,$2) AS valor", [uid(clave), uid(chat)]);

async function usuario(n, { verificado = true, oculto = false, anonimo = false } = {}) {
  await db.query(`INSERT INTO auth.users (id, email_confirmed_at, is_anonymous)
    VALUES ($1, CASE WHEN $2 THEN now() END, $3)`,
    [uid(n), verificado, anonimo]);
  await db.query("INSERT INTO profiles VALUES ($1, $2)", [uid(n), oculto]);
}

async function mensaje(actor, clave, chat, { fecha = null, ficha = producto, snapshot = ficha, oculto = false } = {}) {
  // Invertido para reflejar que ambas partes pueden comprar en el mismo chat.
  await db.query("INSERT INTO chats (id, comprador_id, vendedor_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    [uid(chat), uid(vendedor), uid(actor)]);
  await db.query(`
    INSERT INTO messages (chat_id, autor_id, clave_idempotencia, publicacion_id,
      message_type, intent_snapshot, created_at, is_hidden)
    VALUES ($1,$2,$3,$4,'purchase_intent',$5,coalesce($6,clock_timestamp()),$7)
  `, [uid(chat), uid(actor), uid(clave), uid(ficha),
    { productId: uid(snapshot), buyerId: uid(actor), sellerId: uid(vendedor) }, fecha, oculto]);
}

try {
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE SCHEMA cron;
    CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text, command text);
    CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$
      INSERT INTO cron.job VALUES ($1,$2,$3) RETURNING 1::bigint;
    $$;
    CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $$
      DELETE FROM cron.job WHERE jobname = $1 RETURNING true;
    $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email_confirmed_at timestamptz,
      phone_confirmed_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE, is_hidden boolean NOT NULL);
    CREATE TABLE user_roles (user_id uuid REFERENCES auth.users ON DELETE CASCADE, role text);
    CREATE TABLE cuentas_internas (user_id uuid PRIMARY KEY);
    CREATE TABLE actividad_diaria (user_id uuid, dia date, PRIMARY KEY (user_id, dia));
    CREATE TABLE products_services (id uuid PRIMARY KEY, creador_id uuid REFERENCES profiles ON DELETE CASCADE,
      estatus text, created_at timestamptz DEFAULT now(), is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid,
      oculto_para_comprador boolean DEFAULT false, oculto_para_vendedor boolean DEFAULT false,
      deleted_at_comprador timestamptz, deleted_at_vendedor timestamptz);
    CREATE TABLE messages (chat_id uuid, autor_id uuid, message_type text, created_at timestamptz,
      is_hidden boolean NOT NULL DEFAULT false, intent_snapshot jsonb, clave_idempotencia uuid, publicacion_id uuid);
    CREATE UNIQUE INDEX messages_autor_clave_idempotencia_unica
      ON messages (autor_id, clave_idempotencia) WHERE clave_idempotencia IS NOT NULL;
    CREATE TABLE user_blocks (blocker_id uuid, blocked_id uuid, PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE purchase_requests (id uuid PRIMARY KEY, buyer_id uuid, created_at timestamptz);
    CREATE TABLE request_responses (request_id uuid, seller_id uuid, created_at timestamptz);
    CREATE TABLE favorites (usuario_id uuid, producto_id uuid, created_at timestamptz);
    CREATE TABLE store_follows (follower_id uuid, store_id uuid, created_at timestamptz);
    CREATE TABLE sale_confirmations (buyer_id uuid, seller_id uuid, buyer_confirmed_at timestamptz, seller_confirmed_at timestamptz);
    CREATE TABLE reviews (reviewer_id uuid, reviewed_id uuid, created_at timestamptz);
    CREATE TABLE community_posts (author_id uuid, created_at timestamptz);
  `);
  await cargar("../supabase/migrations/20261214190000_actividad_panel_admin.sql");
  await cargar("../supabase/migrations/20261214220000_acceso_metricas_panel_admin.sql");
  await cargar("../supabase/migrations/20261215120000_activacion_panel_admin.sql");
  await cargar(`../supabase/migrations/${migracion}.sql`);
  assert.equal(await valor(`SELECT command AS valor FROM cron.job WHERE jobname='vicino-purgar-activacion-panel'`),
    `SELECT ${privada}.activacion_purgar()`);
  assert.equal(await valor(`SELECT command AS valor FROM cron.job WHERE jobname='vicino-purgar-recorrido-compra'`),
    `SELECT ${privada}.compra_purgar()`);

  const inicio = await valor(`SELECT ${privada}.compra_inicio_cohorte()::text AS valor`);
  const fin = await valor(`SELECT (${privada}.compra_inicio_cohorte() + 7)::text AS valor`);
  const desde = `(DATE '${inicio}'::timestamp AT TIME ZONE 'America/Mexico_City')`;
  const hasta = `(DATE '${fin}'::timestamp AT TIME ZONE 'America/Mexico_City')`;
  const cierre = `SELECT ${privada}.compra_cerrar_cohorte() AS valor`;
  const respuesta = (estado) => ({ estado, inicio, fin });

  for (const n of [admin, vendedor, ...Array.from({ length: 19 }, (_, i) => i + 1)]) await usuario(n);
  await usuario(21, { verificado: false });
  await usuario(22, { oculto: true });
  await usuario(23, { anonimo: true });

  await db.query("INSERT INTO user_roles VALUES ($1, 'admin')", [uid(admin)]);
  await db.query("INSERT INTO cuentas_internas VALUES ($1)", [uid(19)]);
  await db.query(`INSERT INTO products_services (id, creador_id, estatus, is_hidden)
    VALUES ($1,$5,'disponible',false), ($2,$5,'disponible',false),
      ($3,$5,'disponible',true), ($4,$5,'borrador',false)`,
    [uid(producto), uid(202), uid(203), uid(204), uid(vendedor)]);

  assert.deepEqual(await como(admin, obtener), respuesta("sin_medicion"));
  assert.equal(await toque(1, 401), false);
  await assert.rejects(() => como(null, obtener, [], "anon"), denegado);
  await assert.rejects(() => como(admin, obtener, [], "service_role"), denegado);
  await assert.rejects(() => como(admin, obtener, [], "authenticated", true), denegado);
  await assert.rejects(() => como(1, obtener), denegado);
  await assert.rejects(() => como(admin, cierre), denegado);
  await assert.rejects(() => como(admin, `SELECT * FROM ${privada}.compra_eventos`), denegado);

  await db.exec(`SELECT ${privada}.compra_habilitar_captura(true)`);
  assert.deepEqual(await como(admin, obtener), respuesta("sin_medicion"));
  await db.exec(`UPDATE ${privada}.compra_configuracion SET captura_en = ${desde} - interval '1 day'`);
  assert.deepEqual(await como(admin, obtener), respuesta("cobertura_parcial"));
  assert.equal(await valor(cierre), false);

  for (const n of [vendedor, 19, 21, 22, 23]) assert.equal(await toque(n, 401), false);
  for (const ficha of [203, 204, 205]) assert.equal(await toque(1, 401, ficha), false);
  assert.equal(await apertura(1, 401, 301), false);
  await db.query("INSERT INTO user_blocks VALUES ($1, $2)", [uid(vendedor), uid(1)]);
  assert.equal(await toque(1, 401), false);
  await db.exec("DELETE FROM user_blocks");

  assert.equal(await toque(1, 401), true);
  const primerToque = await valor(`SELECT toque_en::text AS valor FROM ${privada}.compra_eventos`);
  assert.equal(await toque(1, 401), true);
  assert.equal(await toque(1, 401, 202), false);
  assert.equal(await valor(`SELECT toque_en::text AS valor FROM ${privada}.compra_eventos`), primerToque);
  await mensaje(1, 401, 301);
  assert.equal(await apertura(1, 401, 302), false);
  assert.equal(await apertura(2, 401, 301), false);
  assert.equal(await apertura(1, 401, 301), true);
  const primerChat = await valor(`SELECT chat_en::text AS valor FROM ${privada}.compra_eventos`);
  assert.equal(await apertura(1, 401, 301), true);
  assert.equal(await valor(`SELECT chat_en::text AS valor FROM ${privada}.compra_eventos`), primerChat);

  await mensaje(2, 402, 302);
  assert.equal(await apertura(2, 402, 302), true);
  assert.equal(await toque(2, 402, 202), false);
  assert.equal(await toque(2, 402), true);
  assert.equal(await valor(`SELECT chat_en < toque_en AS valor FROM ${privada}.compra_eventos WHERE actor_id = $1`, [uid(2)]), true);

  await mensaje(3, 403, 303, { snapshot: 202 });
  assert.equal(await apertura(3, 403, 303), false);
  await mensaje(4, 404, 304);
  await db.query("UPDATE chats SET deleted_at_vendedor = clock_timestamp() WHERE id = $1", [uid(304)]);
  assert.equal(await apertura(4, 404, 304), false);

  await db.query(`INSERT INTO ${privada}.compra_eventos (actor_id, clave, producto_id, vendedor_id, primero_en, toque_en)
    SELECT $1, gen_random_uuid(), $2, $3, now(), now() FROM generate_series(1, 119)`,
    [uid(1), uid(producto), uid(vendedor)]);
  assert.equal(await toque(1, 401), true);
  assert.equal(await toque(1, 499), false);
  assert.equal(await toque(5, 499), true);

  for (let dia = 0; dia <= 7; dia++) {
    await db.query(`SELECT ${privada}.compra_atestar_dia($1::date + $2::int)`, [inicio, dia]);
  }
  await assert.rejects(() => db.exec(`SELECT ${privada}.compra_atestar_dia(CURRENT_DATE + 1)`),
    (error) => error.code === "22023");
  assert.deepEqual(await como(admin, obtener), respuesta("cobertura_parcial"));

  // Cohorte histórica inyectada para probar ventanas y umbrales con fechas reales.
  for (let n = 1; n <= 15; n++) {
    const fecha = await valor(`SELECT (${desde} + interval '2 hours')::text AS valor`);
    if (n <= 10) await mensaje(n, 500 + n, 600 + n, { fecha });
    await db.query(`
      INSERT INTO ${privada}.compra_eventos
        (actor_id, clave, producto_id, vendedor_id, primero_en, toque_en, chat_en, chat_id)
      VALUES ($1,$2,$3,$4,${desde},${desde},
        CASE WHEN $5::uuid IS NOT NULL THEN ${desde} + interval '3 hours' END,$5)
    `, [uid(n), uid(500 + n), uid(producto), uid(vendedor), n <= 5 ? uid(600 + n) : null]);
  }
  const casosExtra = [
    // Misma cuenta con clave adicional, toque al final exclusivo, cuenta interna.
    [1, 700, desde], [16, 701, hasta], [19, 702, desde],
  ];
  for (const [actor, clave, fecha] of casosExtra) {
    await db.query(`
      INSERT INTO ${privada}.compra_eventos
        (actor_id, clave, producto_id, vendedor_id, primero_en, toque_en)
      VALUES ($1,$2,$3,$4,${fecha},${fecha})
    `, [uid(actor), uid(clave), uid(producto), uid(vendedor)]);
  }
  const tardia = await valor(`SELECT (${desde} + interval '24 hours')::text AS valor`);
  await mensaje(11, 511, 611, { fecha: tardia });
  const aislada = await valor(`SELECT (${desde} + interval '1 hour')::text AS valor`);
  await mensaje(17, 517, 617, { fecha: aislada });
  await db.query(`
    INSERT INTO ${privada}.compra_eventos
      (actor_id, clave, producto_id, vendedor_id, primero_en, chat_en, chat_id)
    VALUES ($1,$2,$3,$4,${desde} + interval '2 hours',${desde} + interval '2 hours',$5)
  `, [uid(17), uid(517), uid(producto), uid(vendedor), uid(617)]);

  // La celda más pequeña y las diferencias pequeñas suprimen todo el resultado.
  for (const mutacion of [
    `DELETE FROM ${privada}.compra_eventos WHERE actor_id <> $1 AND toque_en >= ${desde} AND toque_en < ${hasta}`,
    `UPDATE ${privada}.compra_eventos SET chat_en = NULL, chat_id = NULL WHERE actor_id = $1`,
    `DELETE FROM ${privada}.compra_eventos WHERE actor_id = $1 AND toque_en < ${hasta}`,
  ]) {
    await db.exec("BEGIN");
    try {
      await db.query(mutacion, [uid(mutacion.includes("actor_id <>") ? 1 : mutacion.includes("UPDATE") ? 5 : 15)]);
      assert.equal(await valor(cierre), true);
      assert.equal(await valor(`SELECT tocaron IS NULL AND intencion IS NULL AND chat IS NULL AS valor FROM ${privada}.compra_cohortes`), true);
    } finally {
      await db.exec("ROLLBACK");
    }
  }

  assert.equal(await valor(cierre), true);
  const publicado = { ...respuesta("disponible"), tocaron: 15, intencion: 10, chat: 5 };
  assert.deepEqual(await como(admin, obtener), publicado);
  await db.query("UPDATE profiles SET is_hidden = true WHERE id = $1", [uid(1)]);
  assert.equal(await valor(cierre), true);
  assert.deepEqual(await como(admin, obtener), publicado);

  await db.exec(`UPDATE ${privada}.compra_cohortes SET invalidada_en = now()`);
  assert.deepEqual(await como(admin, obtener), respuesta("cobertura_parcial"));
  await db.exec(`SELECT ${privada}.compra_habilitar_captura(false)`);
  assert.deepEqual(await como(admin, obtener), respuesta("sin_medicion"));
  assert.equal(await toque(5, 499), false);

  await db.exec(`UPDATE ${privada}.compra_eventos SET primero_en = now() - interval '22 days';
    SELECT ${privada}.compra_purgar()`);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.compra_eventos`), 0);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.compra_cohortes`), 1);

  await cargar(`../docs/rollback/${migracion}_rollback.sql`);
  assert.equal(await valor("SELECT to_regprocedure('public.obtener_recorrido_compra_panel()') AS valor"), null);
  assert.equal(await valor(`SELECT to_regclass('${privada}.compra_eventos') AS valor`), null);
  assert.equal(await valor("SELECT to_regprocedure('public.obtener_activacion_panel()')::text AS valor"), "obtener_activacion_panel()");
  assert.equal(await valor("SELECT EXISTS(SELECT 1 FROM cron.job WHERE jobname='vicino-purgar-recorrido-compra') AS valor"), false);
  assert.equal(await valor("SELECT EXISTS(SELECT 1 FROM cron.job WHERE jobname='vicino-purgar-activacion-panel') AS valor"), true);
  await cargar("../docs/rollback/20261215120000_activacion_panel_admin_rollback.sql");
  assert.equal(await valor("SELECT EXISTS(SELECT 1 FROM cron.job WHERE jobname='vicino-purgar-activacion-panel') AS valor"), false);
  assert.equal(await valor("SELECT to_regprocedure('public.obtener_presencia_panel()') IS NOT NULL AS valor"), true);
  console.log("OK recorrido compra: captura, permisos, correlación, corte, supresión, purga y rollback");
} finally {
  await db.close();
}
