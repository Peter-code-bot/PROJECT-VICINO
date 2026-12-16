import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const privada = "actividad_panel_privada";
const migracion = "20261215170000_interacciones_sesion_panel";
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin = 90;
const vendedor = 91;
const producto = 101;
const denegado = (error) => error.code === "42501";
const agregado = "SELECT public.obtener_interacciones_panel() AS valor";
const cuenta = "SELECT public.obtener_sesiones_cuenta_panel($1) AS valor";
const registrar = "SELECT public.registrar_interaccion_panel($1,$2,$3,$4) AS valor";

async function cargar(ruta) {
  await db.exec(await readFile(new URL(ruta, import.meta.url), "utf8"));
}

async function valor(sql, parametros = []) {
  return (await db.query(sql, parametros)).rows[0]?.valor;
}

async function como(actor, sql, parametros = [], { rol = "authenticated", aal = "aal1", anonima = false } = {}) {
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol}`);
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ sub: actor === null ? null : uid(actor), aal, is_anonymous: anonima })]);
    const salida = await valor(sql, parametros);
    await db.exec("COMMIT");
    return salida;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

function capturar(actor, eventoId, { sesion = 100, evento = "inicio_vista", ficha = null, anonima = false } = {}) {
  return como(actor, registrar, [uid(sesion), uid(eventoId), evento, ficha === null ? null : uid(ficha)], { anonima });
}

function consultar(actor, usuario, aal = "aal2") {
  return como(actor, cuenta, [usuario], { aal });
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
      phone_confirmed_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false);
    CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
      is_hidden boolean NOT NULL DEFAULT false, username text);
    CREATE TABLE user_roles (user_id uuid REFERENCES auth.users ON DELETE CASCADE, role text);
    CREATE TABLE cuentas_internas (user_id uuid PRIMARY KEY);
    CREATE TABLE actividad_diaria (user_id uuid, dia date, PRIMARY KEY (user_id, dia));
    CREATE TABLE products_services (id uuid PRIMARY KEY, creador_id uuid REFERENCES profiles,
      estatus text, created_at timestamptz DEFAULT now(), is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE user_blocks (blocker_id uuid, blocked_id uuid, PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid);
    CREATE TABLE messages (chat_id uuid, autor_id uuid, message_type text, created_at timestamptz);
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
  await cargar(`../supabase/migrations/${migracion}.sql`);

  const cuentas = [...Array.from({ length: 20 }, (_, i) => i + 1), admin, vendedor].map(uid);
  await db.query("INSERT INTO auth.users (id, email_confirmed_at) SELECT id, now() FROM unnest($1::uuid[]) AS id", [cuentas]);
  await db.query("INSERT INTO profiles (id, username) SELECT id, 'cuenta_' || right(id::text, 2) FROM unnest($1::uuid[]) AS id", [cuentas]);
  await db.query("INSERT INTO user_roles VALUES ($1,'admin')", [uid(admin)]);
  await db.query("INSERT INTO cuentas_internas VALUES ($1)", [uid(16)]);
  await db.query("UPDATE auth.users SET is_anonymous = true WHERE id = $1", [uid(17)]);
  await db.query("UPDATE auth.users SET email_confirmed_at = NULL WHERE id = $1", [uid(18)]);
  await db.query("UPDATE profiles SET is_hidden = true WHERE id = $1", [uid(19)]);
  await db.query("DELETE FROM profiles WHERE id = $1", [uid(20)]);
  await db.query(`INSERT INTO products_services (id,creador_id,estatus,is_hidden)
    VALUES ($1,$4,'disponible',false),($2,$4,'disponible',true),($3,$4,'borrador',false)`,
  [uid(producto), uid(102), uid(103), uid(vendedor)]);
  await db.query("INSERT INTO user_blocks VALUES ($1,$2)", [uid(vendedor), uid(5)]);

  assert.equal(await valor("SELECT command AS valor FROM cron.job WHERE jobname='vicino-purgar-interacciones-panel'"),
    `SELECT ${privada}.interacciones_purgar()`);
  assert.deepEqual(await como(admin, agregado), { estado: "sin_medicion" });
  assert.equal(await capturar(1, 301), false);
  await assert.rejects(() => como(1, agregado), denegado);
  await assert.rejects(() => como(admin, agregado, [], { anonima: true }), denegado);
  for (const rol of ["anon", "service_role"]) {
    await assert.rejects(() => como(admin, agregado, [], { rol }), denegado);
    await assert.rejects(() => como(1, registrar, [uid(100), uid(301), "inicio_vista", null], { rol }), denegado);
    await assert.rejects(() => como(admin, cuenta, ["cuenta_01"], { rol, aal: "aal2" }), denegado);
  }
  for (const tabla of ["configuracion", "cobertura", "eventos", "accesos", "autorizaciones", "cuentas_externas"]) {
    for (const rol of ["anon", "authenticated", "service_role"]) {
      await assert.rejects(() => como(admin, `SELECT count(*) AS valor FROM ${privada}.interacciones_${tabla}`, [], { rol }), denegado);
    }
  }
  await db.exec(`UPDATE ${privada}.interacciones_configuracion SET captura_en = now() - interval '15 days' WHERE id`);
  assert.deepEqual(await como(admin, agregado), { estado: "cobertura_parcial" });
  assert.equal(await capturar(null, 301), false);
  for (const actor of [16, 17, 18, 19, 20]) assert.equal(await capturar(actor, 301), false);
  assert.equal(await capturar(1, 301, { anonima: true }), false);
  assert.equal(await capturar(1, 301, { evento: "evento_no_contemplado" }), false);
  assert.equal(await capturar(1, 301, { ficha: producto }), false);
  for (const ficha of [102, 103, 104]) {
    assert.equal(await capturar(1, 301, { evento: "inicio_abrir_ficha", ficha }), false);
  }
  assert.equal(await capturar(5, 301, { evento: "inicio_abrir_ficha", ficha: producto }), false);
  assert.equal(await capturar(1, 301, { evento: "inicio_abrir_ficha", ficha: producto }), true);
  assert.equal(await capturar(1, 301, { evento: "inicio_abrir_ficha", ficha: producto }), true);
  assert.equal(await capturar(1, 301, { sesion: 200, evento: "inicio_abrir_ficha", ficha: producto }), false);
  assert.equal(await capturar(2, 301), true);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_eventos`), 2);
  assert.equal(await capturar(1, 302, { evento: "inicio_guardar", ficha: producto }), true);
  assert.equal(await capturar(1, 303, { evento: "siguiendo_abrir_ficha", ficha: producto }), true);
  assert.equal(await capturar(1, 304, { evento: "tienda_abrir_ficha", ficha: producto }), true);

  const fin = await valor("SELECT date_trunc('week',now() AT TIME ZONE 'America/Mexico_City')::date::text AS valor");
  const inicio = await valor("SELECT ($1::date - 7)::text AS valor", [fin]);
  await db.query(`INSERT INTO ${privada}.interacciones_cobertura (dia)
    SELECT $1::date - n FROM generate_series(1,6) AS n`, [fin]);
  assert.deepEqual(await como(admin, agregado), { estado: "cobertura_parcial" });
  await db.query(`INSERT INTO ${privada}.interacciones_cobertura (dia) VALUES ($1::date - 7)`, [fin]);
  await db.query(`INSERT INTO ${privada}.interacciones_eventos (actor_id, evento_id, sesion_id, evento, ocurrio_en)
    SELECT id, $1, $2, 'inicio_vista', (($3::date)::timestamp AT TIME ZONE 'America/Mexico_City')
    FROM profiles WHERE id = ANY($4::uuid[])`, [uid(400), uid(100), inicio, cuentas.slice(0, 5)]);
  await db.query(`INSERT INTO ${privada}.interacciones_eventos (actor_id, evento_id, sesion_id, evento, ocurrio_en)
    VALUES ($1,$2,$3,'inicio_vista',(($4::date - 1)::timestamp AT TIME ZONE 'America/Mexico_City')),
           ($1,$5,$6,'inicio_vista',(($4::date - 1)::timestamp AT TIME ZONE 'America/Mexico_City')),
           ($1,$7,$3,'tienda_vista',(($4::date - 1)::timestamp AT TIME ZONE 'America/Mexico_City')),
           ($8,$7,$3,'inicio_vista',(($4::date - 1)::timestamp AT TIME ZONE 'America/Mexico_City'))`,
  [uid(1), uid(401), uid(100), fin, uid(402), uid(200), uid(403), uid(16)]);
  // Complemento de dos cuentas externas. El total y sus derivados se ocultan.
  await db.query(`INSERT INTO ${privada}.interacciones_eventos (actor_id, evento_id, sesion_id, evento, ocurrio_en)
    SELECT id, $1, $2, 'siguiendo_vista', (($3::date)::timestamp AT TIME ZONE 'America/Mexico_City')
    FROM profiles WHERE id = ANY($4::uuid[])`, [uid(404), uid(100), inicio, cuentas.slice(0, 15)]);

  // Los mismos actores y sesiones aparecen en más de un tipo de clic.
  const clicsEnCuentas = (evento, eventoId, actores) => db.query(`
    INSERT INTO ${privada}.interacciones_eventos (actor_id, evento_id, sesion_id, evento, ocurrio_en)
    SELECT id, $1, $2, $3, ($4::date::timestamp AT TIME ZONE 'America/Mexico_City')
    FROM profiles WHERE id = ANY($5::uuid[])`, [uid(eventoId), uid(100), evento, inicio, actores]);
  await clicsEnCuentas("inicio_abrir_ficha", 405, cuentas.slice(0, 5));
  await clicsEnCuentas("inicio_guardar", 406, cuentas.slice(0, 6));
  await clicsEnCuentas("inicio_guardar", 407, [uid(1), uid(16)]);
  await db.query(`INSERT INTO ${privada}.interacciones_eventos (actor_id, evento_id, sesion_id, evento, ocurrio_en)
    VALUES ($1,$2,$3,'inicio_guardar',($4::date::timestamp AT TIME ZONE 'America/Mexico_City'))`,
  [uid(1), uid(408), uid(200), inicio]);
  await clicsEnCuentas("tienda_seguir", 409, cuentas.slice(0, 5));
  await clicsEnCuentas("tienda_contactar", 410, [uid(1)]);

  const resultado = await como(admin, agregado);
  assert.equal(resultado.estado, "disponible");
  assert.equal(resultado.inicio, inicio);
  assert.equal(resultado.fin, fin);
  assert.equal(resultado.filas.length, 13);
  const fila = (evento) => resultado.filas.find((f) => f.evento === evento);
  assert.deepEqual(fila("inicio_vista"), { evento: "inicio_vista", personas: 5, sesiones: 6, pulsaciones: 7 });
  for (const evento of ["tienda_vista", "siguiendo_vista"]) {
    assert.deepEqual(fila(evento), { evento, personas: null, sesiones: null, pulsaciones: null });
  }
  assert.deepEqual(resultado.pantallas, [
    { pantalla: "inicio", personas: 6, sesiones: 7, pulsaciones: 13 },
    { pantalla: "siguiendo", personas: 0, sesiones: 0, pulsaciones: 0 },
    { pantalla: "tienda", personas: 5, sesiones: 5, pulsaciones: 6 },
  ]);
  assert.deepEqual(fila("inicio_guardar"), { evento: "inicio_guardar", personas: 6, sesiones: 7, pulsaciones: 8 });
  assert.deepEqual(fila("siguiendo_abrir_ficha"), { evento: "siguiendo_abrir_ficha", personas: 0, sesiones: 0, pulsaciones: 0 });
  // Abrir ficha deja una sola persona en el complemento de Inicio. Seguir
  // deja una sola pulsación en el complemento de Tienda, con igual número de personas.
  for (const evento of ["inicio_abrir_ficha", "tienda_seguir"]) {
    assert.deepEqual(fila(evento), { evento, personas: null, sesiones: null, pulsaciones: null });
  }

  await clicsEnCuentas("siguiendo_ir_inicio", 411, [uid(15)]);
  assert.deepEqual((await como(admin, agregado)).pantallas[1], {
    pantalla: "siguiendo", personas: null, sesiones: null, pulsaciones: null,
  });

  const sinAutorizacion = { estado: "sin_autorizacion" };
  await assert.rejects(() => consultar(admin, "@Cuenta_01", "aal1"), denegado);
  await assert.rejects(() => consultar(1, "@Cuenta_01"), denegado);
  assert.deepEqual(await consultar(admin, "@Cuenta_01"), sinAutorizacion);
  await db.query(`INSERT INTO ${privada}.interacciones_autorizaciones VALUES
    ($1,now() - interval '1 hour',now() + interval '1 hour'),
    ($2,now() - interval '2 hour',now() - interval '1 hour')`, [uid(1), uid(2)]);
  for (const usuario of ["Cuenta_0", "Cuenta_%", "@NoExiste", "@Cuenta_02"]) {
    assert.deepEqual(await consultar(admin, usuario), sinAutorizacion);
  }
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_accesos`), 0);
  const detalle = await consultar(admin, " @Cuenta_01 ");
  assert.equal(detalle.estado, "disponible");
  assert.equal(detalle.eventos.length, 4);
  assert.deepEqual(Object.keys(detalle.eventos[0]).sort(), ["evento", "ocurrio_en", "publicacion_id", "sesion_id"]);
  assert.equal(detalle.eventos[0].publicacion_id, uid(producto));
  assert.equal(await valor(`SELECT admin_id::text AS valor FROM ${privada}.interacciones_accesos WHERE usuario_id=$1`, [uid(1)]), uid(admin));

  await db.query(`INSERT INTO ${privada}.interacciones_eventos (actor_id, evento_id, sesion_id, evento, ocurrio_en)
    SELECT $1, ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, $2, 'inicio_vista', now() - interval '30 minutes'
    FROM generate_series(1000,1234) AS n`, [uid(1), uid(100)]);
  assert.equal(await capturar(1, 1900), true);
  assert.equal(await capturar(1, 1901), false);
  assert.equal(await capturar(1, 1900), true);
  assert.equal((await consultar(admin, "@Cuenta_01")).eventos.length, 150);

  await db.query(`UPDATE ${privada}.interacciones_eventos SET ocurrio_en = now() - interval '22 days' WHERE actor_id=$1`, [uid(1)]);
  await db.query(`UPDATE ${privada}.interacciones_autorizaciones SET desde=now() - interval '25 days' WHERE usuario_id=$1`, [uid(1)]);
  assert.deepEqual(await consultar(admin, "@Cuenta_01"), { estado: "disponible", eventos: [] });
  await db.query(`DELETE FROM ${privada}.interacciones_autorizaciones WHERE usuario_id=$1`, [uid(1)]);
  assert.deepEqual(await consultar(admin, "@Cuenta_01"), sinAutorizacion);
  await db.exec(`UPDATE ${privada}.interacciones_accesos SET consultado_en = now() - interval '22 days' WHERE id = 1;
    SELECT ${privada}.interacciones_purgar()`);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_eventos WHERE actor_id=$1`, [uid(1)]), 0);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_accesos`), 2);

  await cargar(`../docs/rollback/${migracion}_rollback.sql`);
  assert.equal(await valor(`SELECT to_regprocedure('public.obtener_interacciones_panel()') AS valor`), null);
  assert.equal(await valor(`SELECT to_regprocedure('public.obtener_presencia_panel()') IS NOT NULL AS valor`), true);
  assert.equal(await valor("SELECT count(*)::int AS valor FROM cron.job WHERE jobname='vicino-purgar-interacciones-panel'"), 0);
  console.log("Interacciones por sesión: captura, cobertura, privacidad, consentimiento, auditoría, purga y reversión OK.");
} finally {
  await db.close();
}
