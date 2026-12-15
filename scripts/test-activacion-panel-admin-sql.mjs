import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const cuenta = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin = cuenta(90);
const zona = "America/Mexico_City";
const privada = "actividad_panel_privada";
const nombreMigracion = "20261215120000_activacion_panel_admin";
const rpc = "SELECT public.obtener_activacion_panel() AS valor";
const denegado = (error) => error.code === "42501";
const fechaInvalida = (error) => error.code === "22023";

async function cargar(ruta) {
  await db.exec(await readFile(new URL(ruta, import.meta.url), "utf8"));
}

async function valor(sql, params = []) {
  return (await db.query(sql, params)).rows[0]?.valor;
}

async function conRol(sql, actor, rol = "authenticated", claims = {}) {
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol}`);
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ sub: actor, aal: "aal1", ...claims })]);
    return await valor(sql);
  } finally {
    await db.exec("ROLLBACK");
  }
}

async function agregarUsuario(n, fecha, verificacion = "email", anonimo = false, oculto = false) {
  await db.query(`
    INSERT INTO auth.users (id, created_at, email_confirmed_at, phone_confirmed_at, is_anonymous)
    SELECT $1, ${fecha}, CASE WHEN $2 = 'email' THEN now() END,
      CASE WHEN $2 = 'telefono' THEN now() END, $3
  `, [cuenta(n), verificacion, anonimo]);
  await db.query("INSERT INTO public.profiles VALUES ($1, $2)", [cuenta(n), oculto]);
}

async function agregarMensaje(autor, contraparte, opciones = {}) {
  const { tipo = "user_text", oculto = false, lapso = "1 hour", invertido = false, comprador = autor, automatico = false } = opciones;
  const chat = cuenta(100 + autor * 100 + contraparte);
  const pareja = invertido ? [cuenta(contraparte), cuenta(autor)] : [cuenta(autor), cuenta(contraparte)];
  await db.query("INSERT INTO public.chats VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [chat, ...pareja]);
  const intencion = tipo === "purchase_intent" && comprador !== null
    ? { buyerId: cuenta(comprador), sellerId: cuenta(contraparte), productId: cuenta(700) }
    : null;
  await db.query(`
    INSERT INTO public.messages (chat_id, autor_id, message_type, created_at, is_hidden, intent_snapshot, es_aviso_automatico)
    SELECT $1, id, $3, created_at + $4::interval, $5, $6, $7 FROM auth.users WHERE id = $2
  `, [chat, cuenta(autor), tipo, lapso, oculto, intencion, automatico]);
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
    CREATE TABLE auth.users (id uuid PRIMARY KEY, created_at timestamptz, email_confirmed_at timestamptz,
      phone_confirmed_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false);
    CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE, is_hidden boolean NOT NULL);
    CREATE TABLE user_roles (user_id uuid REFERENCES auth.users ON DELETE CASCADE, role text);
    CREATE TABLE cuentas_internas (user_id uuid PRIMARY KEY);
    CREATE TABLE actividad_diaria (user_id uuid, dia date, PRIMARY KEY (user_id, dia));
    CREATE TABLE products_services (id uuid PRIMARY KEY, creador_id uuid REFERENCES profiles ON DELETE CASCADE,
      estatus text, created_at timestamptz DEFAULT now(), is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid);
    CREATE TABLE messages (chat_id uuid, autor_id uuid, message_type text, created_at timestamptz,
      is_hidden boolean NOT NULL DEFAULT false, intent_snapshot jsonb);
    ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
    CREATE POLICY permitir_mensaje_propio ON messages FOR INSERT WITH CHECK (auth.uid() = autor_id);
    GRANT USAGE ON SCHEMA auth TO authenticated;
    GRANT INSERT (chat_id, autor_id) ON messages TO authenticated;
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
  for (const n of [90, 91, 92]) await agregarUsuario(n, "now() - interval '90 days'");
  await db.query("INSERT INTO user_roles VALUES ($1, 'admin'), ($2, 'moderator')", [admin, cuenta(92)]);
  await db.query("INSERT INTO products_services (id, creador_id, estatus) VALUES ($1, $2, 'disponible')",
    [cuenta(700), cuenta(91)]);
  await cargar(`../supabase/migrations/${nombreMigracion}.sql`);

  const inicio = await valor(`SELECT to_char(${privada}.activacion_inicio_cohorte(), 'YYYY-MM-DD') AS valor`);
  const fin = await valor(`SELECT to_char(${privada}.activacion_inicio_cohorte() + 7, 'YYYY-MM-DD') AS valor`);
  const desde = `(DATE '${inicio}'::timestamp AT TIME ZONE '${zona}')`;
  const hasta = `(DATE '${fin}'::timestamp AT TIME ZONE '${zona}')`;
  const cierre = `SELECT ${privada}.activacion_cerrar_cohorte() AS valor`;
  const atestar = `SELECT ${privada}.activacion_atestar_dia($1::date)`;
  const respuesta = (estado) => ({ estado, inicio, fin });

  await assert.rejects(() => conRol(rpc, null, "anon"), denegado);
  await assert.rejects(() => conRol(rpc, admin, "service_role"), denegado);
  await assert.rejects(() => conRol(rpc, null), denegado);
  await assert.rejects(() => conRol(rpc, admin, "authenticated", { is_anonymous: true }), denegado);
  await assert.rejects(() => conRol(rpc, cuenta(91)), denegado);
  await assert.rejects(() => conRol(rpc, cuenta(92), "authenticated", { aal: "aal2" }), denegado);
  await assert.rejects(() => conRol(cierre, admin), denegado);
  await assert.rejects(() => conRol(atestar.replace("$1", `'${inicio}'`), admin), denegado);
  await assert.rejects(() => conRol(`SELECT * FROM ${privada}.activacion_primera_publicacion`, admin), denegado);
  const avisoPropio = `INSERT INTO public.messages (autor_id, es_aviso_automatico) VALUES ('${cuenta(91)}', true)`;
  await conRol(avisoPropio, cuenta(91));
  await assert.rejects(() => conRol(avisoPropio, cuenta(92)), denegado);
  await assert.rejects(() => conRol("UPDATE public.messages SET es_aviso_automatico = false", cuenta(91)), denegado);
  assert.deepEqual(await conRol(rpc, admin), respuesta("sin_medicion"));
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM ${privada}.activacion_cobertura`), 0);
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM ${privada}.activacion_primera_publicacion`), 0);
  await assert.rejects(() => db.query(atestar, [inicio]), fechaInvalida);
  assert.equal(await valor(cierre), false);
  await agregarUsuario(20, "now() - interval '1 hour'");
  await db.query("INSERT INTO products_services (id, creador_id, estatus) VALUES ($1,$2,'disponible')",
    [cuenta(720), cuenta(20)]);
  const primeras = `SELECT count(*)::integer AS valor FROM ${privada}.activacion_primera_publicacion`;
  assert.equal(await valor(primeras), 0);
  const habilitar = `SELECT ${privada}.activacion_habilitar_captura(true)`;
  await assert.rejects(() => conRol(habilitar, admin), denegado);
  await db.exec(habilitar);
  assert.deepEqual(await conRol(rpc, admin), respuesta("sin_medicion"));

  // Solo la prueba mueve el inicio de captura para simular semanas transcurridas.
  await db.exec(`UPDATE ${privada}.activacion_configuracion SET captura_en = ${desde} - interval '1 hour'`);
  await assert.rejects(() => db.exec(`SELECT ${privada}.activacion_atestar_dia((now() AT TIME ZONE '${zona}')::date)`),
    fechaInvalida);
  await db.query(atestar, [inicio]);
  await db.query(atestar, [inicio]);
  assert.deepEqual(await conRol(rpc, admin), respuesta("cobertura_parcial"));
  assert.equal(await valor(cierre), false);
  await db.exec(`SELECT ${privada}.activacion_atestar_dia(DATE '${inicio}' + n) FROM generate_series(1,12) n`);
  assert.equal(await valor(cierre), false);
  await db.exec(`SELECT ${privada}.activacion_atestar_dia(DATE '${inicio}' + 13)`);
  assert.deepEqual(await conRol(rpc, admin), respuesta("cobertura_parcial"));
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM ${privada}.activacion_cohortes`), 0);

  // Diez externos en cohorte. La primera alta cae justo en el límite incluido.
  for (let n = 1; n <= 10; n++) await agregarUsuario(n, desde, n === 1 ? "telefono" : "email");
  await agregarUsuario(11, hasta);
  await agregarUsuario(12, `${desde} - interval '1 microsecond'`);
  await agregarUsuario(13, desde, "email", true);
  await agregarUsuario(14, desde, "ninguna");
  await agregarUsuario(15, desde, "email", false, true);
  await agregarUsuario(16, desde);
  await db.query("INSERT INTO cuentas_internas VALUES ($1)", [cuenta(16)]);

  // Texto en ambos sentidos y una intención inmutable con roles del chat invertidos.
  await agregarMensaje(1, 91, { lapso: "0 seconds" });
  await agregarMensaje(1, 91, { lapso: "167 hours 59 minutes 59.999999 seconds" });
  await agregarMensaje(2, 91, { invertido: true });
  await agregarMensaje(3, 91, { tipo: "purchase_intent", invertido: true });
  // Acciones fuera de ventana, no humanas, ocultas, con contraparte no elegible,
  // e intenciones sin comprador coincidente quedan fuera.
  await agregarMensaje(6, 91, { lapso: "168 hours" });
  await agregarMensaje(6, 91, { lapso: "-1 microsecond" });
  await agregarMensaje(7, 91, { tipo: "system", lapso: "0 seconds" });
  await agregarMensaje(7, 91, { oculto: true });
  await agregarMensaje(7, 91, { automatico: true });
  for (const n of [13, 14, 15, 16]) await agregarMensaje(8, n);
  await agregarMensaje(9, 91, { tipo: "purchase_intent", comprador: null });
  await agregarMensaje(10, 91, { tipo: "purchase_intent", comprador: 91 });

  // La captura registra sólo la primera semana de alta, con la hora de la base.
  for (const n of [21, 22, 23]) await agregarUsuario(n, "now() - interval '1 hour'");
  await db.query(`INSERT INTO products_services VALUES
    ($1,$2,'disponible',now(),false), ($3,$4,'borrador',now(),false), ($5,$6,'disponible',now(),true),
    ($7,$8,'disponible',now(),false)`,
  [cuenta(721), cuenta(21), cuenta(722), cuenta(22), cuenta(723), cuenta(23), cuenta(704), cuenta(4)]);
  assert.equal(await valor(primeras), 1);
  await db.query("UPDATE products_services SET estatus = 'disponible' WHERE id = $1", [cuenta(722)]);
  assert.equal(await valor(primeras), 2);
  assert.equal(await valor(`SELECT bool_and(publicada_en > ${hasta}) AS valor FROM ${privada}.activacion_primera_publicacion`), true);
  await db.query("UPDATE products_services SET is_hidden = false WHERE id = $1", [cuenta(723)]);
  assert.equal(await valor(primeras), 3);
  const primera = await valor(`SELECT publicada_en AS valor FROM ${privada}.activacion_primera_publicacion WHERE usuario_id = $1`, [cuenta(21)]);
  await db.query("DELETE FROM products_services WHERE id = $1", [cuenta(721)]);
  await db.query("INSERT INTO products_services (id, creador_id, estatus) VALUES ($1,$2,'disponible')", [cuenta(731), cuenta(21)]);
  assert.deepEqual(await valor(`SELECT publicada_en AS valor FROM ${privada}.activacion_primera_publicacion WHERE usuario_id = $1`, [cuenta(21)]), primera);
  // Colocar dos hechos sintéticos de la cohorte que ya cerró su ventana.
  await db.query(`INSERT INTO ${privada}.activacion_primera_publicacion (usuario_id, publicada_en)
    VALUES ($1, ${desde} + interval '1 hour'), ($2, ${desde} + interval '1 hour')`, [cuenta(4), cuenta(5)]);

  // El mismo cálculo oculta el numerador, su complemento y el denominador menor a cinco.
  for (const n of [2, 7, 4]) {
    await db.exec("BEGIN");
    try {
      if (n === 4) {
        await db.query("UPDATE auth.users SET created_at = now() WHERE id BETWEEN $1 AND $2", [cuenta(5), cuenta(10)]);
      } else if (n === 2) {
        await db.query("DELETE FROM messages WHERE autor_id BETWEEN $1 AND $2", [cuenta(1), cuenta(3)]);
      } else {
        await agregarMensaje(6, 91, { lapso: "1 hour" });
        await agregarMensaje(7, 91);
      }
      assert.equal(await valor(cierre), true);
      await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: admin, aal: "aal1" })]);
      assert.deepEqual(await valor(rpc), respuesta("muestra_insuficiente"));
    } finally {
      await db.exec("ROLLBACK");
    }
  }

  assert.equal(await valor(cierre), true);
  const disponible = { ...respuesta("disponible"), activadas: 5, altas: 10 };
  assert.deepEqual(await conRol(rpc, admin), disponible);
  assert.deepEqual(await conRol(rpc, admin, "authenticated", { aal: "aal2" }), disponible);
  await db.query("DELETE FROM auth.users WHERE id = $1", [cuenta(4)]);
  await db.query("INSERT INTO cuentas_internas VALUES ($1)", [cuenta(5)]);
  await db.query("UPDATE messages SET is_hidden = true WHERE autor_id = $1", [cuenta(3)]);
  assert.equal(await valor(primeras), 4);
  await db.query(`UPDATE ${privada}.activacion_primera_publicacion SET publicada_en = now() - interval '22 days'
    WHERE usuario_id = $1`, [cuenta(21)]);
  const purgar = `SELECT ${privada}.activacion_purgar()`;
  await assert.rejects(() => conRol(purgar, admin), denegado);
  await db.exec(purgar);
  assert.equal(await valor(primeras), 3);
  assert.equal(await valor(cierre), true);
  assert.deepEqual(await conRol(rpc, admin), disponible);
  await db.exec(`UPDATE ${privada}.activacion_cohortes SET invalidada_en = now()`);
  assert.equal(await valor(cierre), true);
  assert.deepEqual(await conRol(rpc, admin), respuesta("cobertura_parcial"));
  await db.exec(`SELECT ${privada}.activacion_habilitar_captura(false)`);
  assert.deepEqual(await conRol(rpc, admin), respuesta("sin_medicion"));
  await db.query("DELETE FROM user_roles WHERE user_id = $1", [admin]);
  await assert.rejects(() => conRol(rpc, admin), denegado);

  await cargar(`../docs/rollback/${nombreMigracion}_rollback.sql`);
  assert.equal(await valor("SELECT to_regprocedure('public.obtener_activacion_panel()') AS valor"), null);
  assert.equal(await valor(`SELECT to_regclass('${privada}.activacion_primera_publicacion') AS valor`), null);
  assert.equal(await valor("SELECT to_regprocedure('public.obtener_presencia_panel()') IS NOT NULL AS valor"), true);
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'messages' AND column_name = 'es_aviso_automatico'`), 0);
  console.log("OK: activación, corte CDMX, cobertura atestada, permisos, ventana de 168 h, acciones elegibles, supresión, cierre fijo y reversión.");
} finally {
  await db.close();
}
