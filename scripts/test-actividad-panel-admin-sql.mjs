import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const cuenta = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin = cuenta(1);
const interna = cuenta(13);
const equipo = cuenta(15);
const sintetica = cuenta(16);
const ayer = "(now() AT TIME ZONE 'America/Mexico_City')::date - 1";
const presencia = "SELECT public.obtener_presencia_panel() AS valor";
const registrar = "SELECT public.registrar_presencia_panel() AS valor";
const historial = `SELECT public.obtener_actividad_panel(${ayer} - 1, ${ayer} + 1) AS valor`;

async function conRol(sql, actor, aal = "aal1", rol = "authenticated", claims = {}) {
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol}`);
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: actor, aal, ...claims })]);
    const { rows } = await db.query(sql);
    await db.exec("COMMIT");
    return rows[0]?.valor;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

try {
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, is_anonymous boolean NOT NULL DEFAULT false);
    CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE);
    CREATE TABLE user_roles (user_id uuid REFERENCES auth.users ON DELETE CASCADE, role text);
    CREATE TABLE cuentas_internas (user_id uuid PRIMARY KEY, tipo text NOT NULL CHECK (tipo IN ('sintetica', 'equipo', 'prueba')));
    CREATE TABLE actividad_diaria (user_id uuid, dia date, PRIMARY KEY (user_id, dia));
    CREATE TABLE products_services (id uuid PRIMARY KEY, creador_id uuid, estatus text, created_at timestamptz);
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
  await db.exec(await readFile(new URL("../supabase/migrations/20261214190000_actividad_panel_admin.sql", import.meta.url), "utf8"));
  for (let n = 1; n <= 13; n++) {
    await db.query("INSERT INTO auth.users VALUES ($1)", [cuenta(n)]);
    await db.query("INSERT INTO profiles VALUES ($1)", [cuenta(n)]);
  }
  await db.query("INSERT INTO user_roles VALUES ($1,'admin'),($2,'moderator')", [admin, cuenta(2)]);
  await db.query("INSERT INTO auth.users (id) VALUES ($1), ($2)", [equipo, sintetica]);
  await db.query("INSERT INTO profiles VALUES ($1), ($2)", [equipo, sintetica]);
  await db.query("INSERT INTO cuentas_internas VALUES ($1,'prueba'), ($2,'equipo'), ($3,'sintetica')",
    [interna, equipo, sintetica]);

  const denegado = (e) => e.code === "42501";
  await assert.rejects(() => conRol(presencia, admin), denegado);
  await assert.rejects(() => conRol(historial, admin), denegado);
  await db.exec(await readFile(new URL("../supabase/migrations/20261214220000_acceso_metricas_panel_admin.sql", import.meta.url), "utf8"));

  for (const sql of [presencia, historial]) {
    await assert.rejects(() => conRol(sql, null, "aal1", "anon"), denegado);
    await assert.rejects(() => conRol(sql, null), denegado);
    await assert.rejects(() => conRol(sql, admin, "aal1", "authenticated", { is_anonymous: true }), denegado);
    await assert.rejects(() => conRol(sql, cuenta(2), "aal2"), denegado);
    await assert.rejects(() => conRol(sql, cuenta(3), "aal2"), denegado);
    assert.deepEqual(await conRol(sql, admin), await conRol(sql, admin, "aal2"));
  }
  await assert.rejects(() => conRol(registrar, null, "aal1", "anon"), denegado);
  await assert.rejects(() => conRol("SELECT * FROM actividad_panel_privada.presencia", admin), denegado);
  await assert.rejects(() => conRol("SELECT * FROM actividad_panel_privada.configuracion", admin), denegado);
  await assert.rejects(() => conRol("SELECT actividad_panel_privada.purgar_presencia()", admin), denegado);
  await assert.rejects(() => conRol(`SELECT public.obtener_actividad_panel(${ayer} - 32, ${ayer})`, admin), e => e.code === "22023");
  await assert.rejects(() => conRol(`SELECT public.obtener_actividad_panel(${ayer}, ${ayer} + 3)`, admin), e => e.code === "22023");
  assert.equal(await conRol(registrar, cuenta(3)), false);
  assert.deepEqual(await conRol(presencia, admin), { estado: "sin_medicion" });

  await db.exec("UPDATE actividad_panel_privada.configuracion SET presencia_habilitada = true");
  assert.equal(await conRol(registrar, interna), false);
  assert.equal(await conRol(registrar, cuenta(3), "aal1", "authenticated", { is_anonymous: true }), false);
  assert.equal(await conRol(registrar, cuenta(3)), true);
  const antes = (await db.query("SELECT vista_en FROM actividad_panel_privada.presencia")).rows[0];
  assert.equal(await conRol(registrar, cuenta(3)), true);
  assert.deepEqual((await db.query("SELECT vista_en FROM actividad_panel_privada.presencia")).rows, [antes]);
  assert.deepEqual(await conRol(presencia, admin), { estado: "muestra_insuficiente" });

  for (let n = 4; n <= 7; n++) assert.equal(await conRol(registrar, cuenta(n)), true);
  assert.deepEqual(await conRol(presencia, admin), { estado: "disponible", total: 5 });
  for (let n = 8; n <= 10; n++) assert.equal(await conRol(registrar, cuenta(n)), true);
  assert.deepEqual(await conRol(presencia, admin), { estado: "muestra_insuficiente" });
  await db.exec("UPDATE actividad_panel_privada.presencia SET vista_en = now() - interval '3 hours'");
  assert.deepEqual(await conRol(presencia, admin), { estado: "disponible", total: 0 });
  await db.exec("SELECT actividad_panel_privada.purgar_presencia()");
  assert.equal((await db.query("SELECT * FROM actividad_panel_privada.presencia")).rows.length, 0);
  assert.deepEqual(await conRol(presencia, admin), { estado: "disponible", total: 0 });

  for (let n = 3; n <= 7; n++) {
    await db.query(`INSERT INTO community_posts VALUES ($1, (${ayer})::timestamp AT TIME ZONE 'America/Mexico_City')`, [cuenta(n)]);
    await db.query(`INSERT INTO actividad_diaria VALUES ($1, ${ayer})`, [cuenta(n)]);
  }
  await db.query(`INSERT INTO community_posts VALUES ($1, (${ayer})::timestamp AT TIME ZONE 'America/Mexico_City'), ($2,(${ayer})::timestamp AT TIME ZONE 'America/Mexico_City')`, [cuenta(3), interna]);
  const datos = await conRol(historial, admin);
  assert.deepEqual(datos.dias.map(({ activos, visitas }) => [activos, visitas]), [[null, null], [5, 5]]);
  assert.equal(datos.ayer, 5);
  assert.equal((await conRol(`SELECT public.obtener_actividad_panel(${ayer} - 4, ${ayer} - 2) AS valor`, admin)).ayer, 5);
  await db.query("DELETE FROM user_roles WHERE user_id = $1", [admin]);
  await assert.rejects(() => conRol(presencia, admin), denegado);
  await assert.rejects(() => conRol(historial, admin), denegado);
  await db.query("INSERT INTO user_roles VALUES ($1,'admin')", [admin]);
  await db.exec(await readFile(new URL("../supabase/migrations/20261215160000_presencia_viva_panel.sql", import.meta.url), "utf8"));
  const sesionA = cuenta(100);
  const sesionB = cuenta(101);
  const escribir = (sesion, orden, visible, actor = cuenta(3), claims = {}) =>
    conRol(`SELECT public.actualizar_presencia_panel(${sesion === null ? "NULL" : `'${sesion}'`}, ${orden ?? "NULL"}, ${visible ?? "NULL"}) AS valor`,
      actor, "aal1", "authenticated", claims);
  const disponible = (total) => ({ estado: "disponible", total });
  const sinMedicion = { estado: "sin_medicion" };
  await db.exec("UPDATE actividad_panel_privada.configuracion SET presencia_habilitada = false, presencia_iniciada = false WHERE id");
  assert.equal(await escribir(sesionA, 1, true), false);
  assert.deepEqual(await conRol(presencia, admin), sinMedicion);
  await assert.rejects(() => conRol(presencia, cuenta(3), "aal2"), denegado);
  await assert.rejects(() => conRol(presencia, admin, "aal1", "authenticated", { is_anonymous: true }), denegado);
  for (const rol of ["anon", "service_role"]) {
    await assert.rejects(() => conRol(`SELECT public.actualizar_presencia_panel('${sesionA}', 1, true)`, admin, "aal1", rol), denegado);
    await assert.rejects(() => conRol("SELECT * FROM actividad_panel_privada.presencia_sesiones", admin, "aal1", rol), denegado);
  }
  await assert.rejects(() => conRol("SELECT * FROM actividad_panel_privada.presencia_sesiones", admin), denegado);
  await assert.rejects(() => conRol("SELECT actividad_panel_privada.purgar_presencia()", admin), denegado);
  await db.exec("UPDATE actividad_panel_privada.configuracion SET presencia_habilitada = true WHERE id");
  assert.equal(await escribir(null, 1, true), false);
  assert.equal(await escribir(sesionA, null, true), false);
  assert.equal(await escribir(sesionA, 0, true), false);
  assert.equal(await escribir(sesionA, 1, null), false);
  assert.equal(await escribir(sesionA, 1, true, null), false);
  assert.equal(await escribir(sesionA, 1, true, interna), false);
  assert.equal(await escribir(sesionA, 1, true, sintetica), false);
  assert.equal(await escribir(sesionA, 1, true, cuenta(3), { is_anonymous: true }), false);
  await db.query("INSERT INTO auth.users (id) VALUES ($1)", [cuenta(14)]);
  assert.equal(await escribir(sesionA, 1, true, cuenta(14)), false);
  await db.query("UPDATE auth.users SET is_anonymous = true WHERE id = $1", [cuenta(12)]);
  assert.equal(await escribir(sesionA, 1, true, cuenta(12)), false);

  await db.query(`INSERT INTO actividad_panel_privada.presencia_sesiones
    SELECT $1, ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 1, false, now()
    FROM generate_series(1000,1095) n`, [cuenta(6)]);
  assert.equal(await escribir(sesionA, 1, true, cuenta(6)), false);
  assert.equal(await escribir(cuenta(1000), 2, false, cuenta(6)), true);
  await db.query("DELETE FROM actividad_panel_privada.presencia_sesiones WHERE user_id = $1", [cuenta(6)]);

  // Una salida recibida primero bloquea el pulso atrasado sin iniciar el indicador.
  assert.equal(await escribir(sesionA, 2, false), true);
  assert.equal(await escribir(sesionA, 1, true), false);
  assert.deepEqual(await conRol(presencia, admin), sinMedicion);
  assert.equal(await escribir(sesionA, 3, true), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(1));
  assert.equal(await escribir(sesionB, 1, true), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(1));
  assert.equal(await escribir(sesionA, 4, false), true);
  assert.equal(await escribir(sesionA, 3, true), false);
  assert.equal(await escribir(sesionA, 4, true), false);
  assert.deepEqual(await conRol(presencia, admin), disponible(1));
  assert.equal(await escribir(sesionB, 2, false), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(0));
  assert.equal(await conRol(registrar, equipo), false);
  assert.equal(await escribir(sesionA, 1, true, equipo), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(1));
  assert.equal(await escribir(sesionB, 1, true, equipo), true);
  assert.equal(await escribir(sesionA, 2, false, equipo), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(1));
  assert.equal(await escribir(sesionB, 2, false, equipo), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(0));
  assert.equal(await escribir(sesionA, 1, true, cuenta(4)), true);
  assert.equal(await escribir(sesionB, 3, true), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(2));

  // Una persona en ambos protocolos cuenta una vez y se conserva el TTL anterior.
  assert.equal(await conRol(registrar, cuenta(3)), true);
  assert.equal(await conRol(registrar, cuenta(5)), true);
  assert.equal(await conRol(registrar, cuenta(12)), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(3));
  assert.equal(await escribir(sesionB, 4, false), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(3));
  assert.equal(await escribir(sesionB, 5, true), true);
  await db.exec(`
    UPDATE actividad_panel_privada.presencia_sesiones SET actualizada_en = now() - interval '25 seconds' WHERE en_primer_plano;
    UPDATE actividad_panel_privada.presencia SET vista_en = now() - interval '30 seconds';
  `);
  assert.deepEqual(await conRol(presencia, admin), disponible(2));
  await db.exec("UPDATE actividad_panel_privada.presencia SET vista_en = now() - interval '61 seconds'");
  assert.deepEqual(await conRol(presencia, admin), disponible(0));
  assert.equal(await escribir(sesionB, 6, true), true);
  assert.deepEqual(await conRol(presencia, admin), disponible(1));
  await db.query("INSERT INTO cuentas_internas VALUES ($1,'equipo')", [cuenta(3)]);
  assert.deepEqual(await conRol(presencia, admin), disponible(1));
  await db.query("UPDATE cuentas_internas SET tipo = 'prueba' WHERE user_id = $1", [cuenta(3)]);
  assert.deepEqual(await conRol(presencia, admin), disponible(0));
  await db.query("DELETE FROM cuentas_internas WHERE user_id = $1", [cuenta(3)]);
  await db.exec(`
    UPDATE actividad_panel_privada.presencia_sesiones SET actualizada_en = now() - interval '3 hours' WHERE NOT en_primer_plano;
    UPDATE actividad_panel_privada.presencia SET vista_en = now() - interval '3 hours';
    SELECT actividad_panel_privada.purgar_presencia();
  `);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM actividad_panel_privada.presencia_sesiones")).rows[0].total, 2);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM actividad_panel_privada.presencia")).rows[0].total, 0);
  await db.query("DELETE FROM auth.users WHERE id = $1", [cuenta(4)]);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM actividad_panel_privada.presencia_sesiones")).rows[0].total, 1);
  await db.query("INSERT INTO auth.users (id) VALUES ($1)", [cuenta(4)]);
  await db.query("INSERT INTO profiles VALUES ($1)", [cuenta(4)]);
  assert.deepEqual(await conRol(historial, admin), datos);
  await db.query("DELETE FROM user_roles WHERE user_id = $1", [admin]);
  await assert.rejects(() => conRol(presencia, admin), denegado);
  await db.query("INSERT INTO user_roles VALUES ($1,'admin')", [admin]);
  assert.equal(await conRol(registrar, cuenta(3)), true);
  await db.exec(await readFile(new URL("../docs/rollback/20261215160000_presencia_viva_panel_rollback.sql", import.meta.url), "utf8"));
  assert.equal((await db.query("SELECT to_regprocedure('public.actualizar_presencia_panel(uuid,integer,boolean)') AS rpc")).rows[0].rpc, null);
  assert.equal((await db.query("SELECT to_regclass('actividad_panel_privada.presencia_sesiones') AS tabla")).rows[0].tabla, null);
  assert.deepEqual(await conRol(presencia, admin), { estado: "muestra_insuficiente" });
  assert.deepEqual(await conRol(historial, admin), datos);
  await db.exec("UPDATE actividad_panel_privada.presencia SET vista_en = now() - interval '3 hours'");
  await db.exec("SELECT actividad_panel_privada.purgar_presencia()");
  assert.equal((await db.query("SELECT count(*)::int AS total FROM actividad_panel_privada.presencia")).rows[0].total, 0);

  await db.exec(await readFile(new URL("../docs/rollback/20261214220000_acceso_metricas_panel_admin_rollback.sql", import.meta.url), "utf8"));
  await assert.rejects(() => conRol(presencia, admin), denegado);
  assert.deepEqual(await conRol(presencia, admin, "aal2"), { estado: "disponible", total: 0 });
  await db.exec(await readFile(new URL("../docs/rollback/20261214190000_actividad_panel_admin_rollback.sql", import.meta.url), "utf8"));
  assert.equal((await db.query("SELECT to_regprocedure('public.obtener_presencia_panel()') AS rpc")).rows[0].rpc, null);
  console.log("OK: admin AAL1/AAL2, permisos, presencia exacta, varias sesiones, caducidad, orden, compatibilidad, purga, historial y reversiones.");
} finally {
  await db.close();
}
