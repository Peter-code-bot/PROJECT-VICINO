import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const privada = "actividad_panel_privada";
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin = 90;
const interno = 99;
const denegado = (error) => error.code === "42501";

async function cargar(ruta) {
  await db.exec(await readFile(new URL(ruta, import.meta.url), "utf8"));
}

async function valor(sql, params = []) {
  return (await db.query(sql, params)).rows[0]?.valor;
}

async function como(actor, sql, params = [], { rol = "authenticated", aal = "aal2", anonima = false } = {}) {
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol}`);
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ sub: actor === null ? null : uid(actor), aal, is_anonymous: anonima })]);
    const salida = await valor(sql, params);
    await db.exec("COMMIT");
    return salida;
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
    CREATE SCHEMA cron;
    CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text, command text);
    CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$
      INSERT INTO cron.job VALUES ($1,$2,$3) ON CONFLICT (jobname) DO UPDATE SET schedule=excluded.schedule, command=excluded.command RETURNING 1::bigint;
    $$;
    CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $$
      DELETE FROM cron.job WHERE jobname = $1 RETURNING true;
    $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, created_at timestamptz DEFAULT now(),
      email_confirmed_at timestamptz, phone_confirmed_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false);
    CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
      is_hidden boolean NOT NULL DEFAULT false, username text);
    CREATE TABLE user_roles (user_id uuid REFERENCES auth.users ON DELETE CASCADE, role text);
    CREATE TABLE cuentas_internas (user_id uuid PRIMARY KEY, tipo text);
    CREATE TABLE actividad_diaria (user_id uuid, dia date, PRIMARY KEY (user_id, dia));
    CREATE TABLE products_services (id uuid PRIMARY KEY, creador_id uuid REFERENCES profiles,
      estatus text, created_at timestamptz DEFAULT now(), is_hidden boolean NOT NULL DEFAULT false, categoria_id uuid);
    CREATE TABLE user_blocks (blocker_id uuid, blocked_id uuid, PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid);
    CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), chat_id uuid, autor_id uuid,
      message_type text, created_at timestamptz, is_hidden boolean NOT NULL DEFAULT false, intent_snapshot jsonb, intent_status text);
    ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
    CREATE POLICY permitir_mensaje ON messages FOR INSERT WITH CHECK (auth.uid() = autor_id);
    CREATE TABLE purchase_requests (id uuid PRIMARY KEY, buyer_id uuid, created_at timestamptz);
    CREATE TABLE request_responses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid REFERENCES purchase_requests(id),
      seller_id uuid, created_at timestamptz);
    CREATE TABLE public.categories (id uuid PRIMARY KEY, slug text UNIQUE, nombre text, activo boolean);
    CREATE TABLE public.purchase_request_categories (request_id uuid, categoria_id uuid, PRIMARY KEY (request_id, categoria_id));
    CREATE TABLE favorites (usuario_id uuid, producto_id uuid, created_at timestamptz);
    CREATE TABLE store_follows (follower_id uuid, store_id uuid, created_at timestamptz);
    CREATE TABLE sale_confirmations (id uuid PRIMARY KEY, chat_id uuid, buyer_id uuid, seller_id uuid,
      initiated_by uuid, created_at timestamptz, buyer_confirmed boolean, buyer_confirmed_at timestamptz,
      seller_confirmed boolean, seller_confirmed_at timestamptz, status text, completed_at timestamptz,
      cancelled_by uuid, cancelled_at timestamptz);
    CREATE TABLE reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reviewer_id uuid, reviewed_id uuid,
      created_at timestamptz, is_hidden boolean NOT NULL DEFAULT false, visible boolean NOT NULL DEFAULT true);
    CREATE TABLE community_posts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), author_id uuid,
      parent_post_id uuid, is_hidden boolean NOT NULL DEFAULT false, created_at timestamptz);
    CREATE TABLE community_members (community_id uuid, user_id uuid, left_at timestamptz, joined_at timestamptz);
    CREATE TABLE community_invites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creada_por uuid, created_at timestamptz);
    CREATE TABLE community_invite_redemptions (invite_id uuid, user_id uuid, created_at timestamptz);
    CREATE TABLE community_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creado_por uuid, created_at timestamptz);
    CREATE TABLE community_event_rsvps (event_id uuid, user_id uuid, created_at timestamptz);
    CREATE TABLE clics_enlaces_negocio (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendedor_id uuid,
      con_sesion boolean NOT NULL DEFAULT true, created_at timestamptz);
    CREATE TABLE appointments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id uuid, seller_id uuid,
      created_at timestamptz);
  `);

  await cargar("../supabase/migrations/20261214190000_actividad_panel_admin.sql");
  await cargar("../supabase/migrations/20261214220000_acceso_metricas_panel_admin.sql");
  await cargar("../supabase/migrations/20261215120000_activacion_panel_admin.sql");
  await cargar("../supabase/migrations/20261215170000_interacciones_sesion_panel.sql");
  await cargar("../supabase/migrations/20261216090000_interacciones_por_seccion.sql");
  await cargar("../supabase/migrations/20261216140000_estadisticas_ventas_chat.sql");
  await cargar("../supabase/migrations/20261216160000_estadisticas_categorias.sql");
  await cargar("../supabase/migrations/20261217003000_estadisticas_fase2_respuesta_y_resultados.sql");
  await cargar("../supabase/migrations/20261229002000_estadisticas_fase3_enlaces_y_categorias.sql");

  // Población de prueba: 12 externas (1..12), 1 interno (99), 1 admin (90), 1 anónima (97).
  for (let i = 1; i <= 12; i++) {
    await db.query("INSERT INTO auth.users (id, email_confirmed_at) VALUES ($1, now())", [uid(i)]);
    await db.query("INSERT INTO public.profiles (id, is_hidden, username) VALUES ($1, false, $2)", [uid(i), `ext_${i}`]);
  }
  for (const id of [admin, interno]) {
    await db.query("INSERT INTO auth.users (id, email_confirmed_at) VALUES ($1, now())", [uid(id)]);
    await db.query("INSERT INTO public.profiles (id, is_hidden, username) VALUES ($1, false, $2)", [uid(id), `int_${id}`]);
  }
  await db.query("INSERT INTO auth.users (id, email_confirmed_at, is_anonymous) VALUES ($1, now(), true)", [uid(97)]);
  await db.query("INSERT INTO public.profiles (id, is_hidden, username) VALUES ($1, false, 'anon_p')", [uid(97)]);
  await db.query("INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')", [uid(admin)]);
  await db.query("INSERT INTO public.cuentas_internas (user_id, tipo) VALUES ($1, 'equipo'), ($2, 'equipo')", [uid(admin), uid(interno)]);

  const ropa = uid(8001);
  const oculta = uid(8002);
  await db.query(`INSERT INTO public.categories VALUES ($1, 'ropa', 'Ropa y Moda', true), ($2, 'oculta', 'Oculta', false)`, [ropa, oculta]);

  const registrarInicio = "SELECT public.registrar_categoria_inicio_panel($1, $2, $3) AS valor";
  const registrarGeneral = "SELECT public.registrar_interaccion_panel($1, $2, $3, $4) AS valor";
  const leerCategorias = "SELECT public.obtener_estadisticas_categorias() AS valor";
  const leerSecciones = "SELECT public.obtener_interacciones_secciones_panel() AS valor";

  // Permisos de lectura estrictos
  await assert.rejects(() => como(1, leerCategorias), denegado);
  await assert.rejects(() => como(admin, leerCategorias, [], { rol: "anon" }), denegado);
  await assert.rejects(() => como(admin, leerCategorias, [], { anonima: true }), denegado);

  // Con captura apagada -> sin_medicion y no registra nada
  assert.equal((await como(admin, leerCategorias)).inicio.estado, "sin_medicion");
  assert.equal(await como(1, registrarInicio, ["ropa", uid(7001), uid(5001)]), false);

  // Con captura activa pero inicio_categorias_desde NULL -> inicio sigue sin_medicion (GREATEST ignora NULL)
  await db.exec(`UPDATE ${privada}.interacciones_configuracion
    SET captura_en = now(), categorias_desde = now(), inicio_categorias_desde = NULL`);
  assert.equal((await como(admin, leerCategorias)).inicio.estado, "sin_medicion");

  // Activar captura hoy -> inicio está recopilando hasta completar el primer día civil CDMX
  await db.exec(`UPDATE ${privada}.interacciones_configuracion
    SET captura_en = now(), categorias_desde = now(), inicio_categorias_desde = now()`);
  const recopilando = await como(admin, leerCategorias);
  assert.deepEqual(Object.keys(recopilando).sort(), ["buscadas", "inicio", "publicadas", "solicitadas"]);
  assert.equal(recopilando.inicio.estado, "recopilando");

  // Captura en Inicio: una sola fila con categoria_id para slug activo, idempotente por p_evento_id
  assert.equal(await como(1, registrarInicio, ["ropa", uid(7001), uid(5001)]), true);
  assert.equal(await como(1, registrarInicio, ["ropa", uid(7001), uid(5001)]), true);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_eventos WHERE actor_id=$1 AND evento_id=$2`, [uid(1), uid(7001)]), 1);
  assert.equal(await valor(`SELECT categoria_id AS valor FROM ${privada}.interacciones_eventos WHERE actor_id=$1 AND evento_id=$2`, [uid(1), uid(7001)]), ropa);

  // Reintento con otro slug sobre el mismo evento_id no sobrescribe categoria_id
  assert.equal(await como(1, registrarInicio, ["oculta", uid(7001), uid(5001)]), true);
  assert.equal(await valor(`SELECT categoria_id AS valor FROM ${privada}.interacciones_eventos WHERE actor_id=$1 AND evento_id=$2`, [uid(1), uid(7001)]), ropa);

  // Slug inactivo, inexistente o 'universidad' conservan inicio_categoria con categoria_id NULL
  assert.equal(await como(1, registrarInicio, ["oculta", uid(7002), uid(5001)]), true);
  assert.equal(await como(1, registrarInicio, ["no-existe", uid(7003), uid(5001)]), true);
  assert.equal(await como(1, registrarInicio, ["universidad", uid(7004), uid(5001)]), true);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_eventos WHERE evento_id IN ($1,$2,$3) AND evento='inicio_categoria' AND categoria_id IS NULL`,
    [uid(7002), uid(7003), uid(7004)]), 3);

  // Rechaza interno, anónimo y cuenta en oposición
  assert.equal(await como(interno, registrarInicio, ["ropa", uid(7005), uid(5002)]), false);
  assert.equal(await como(97, registrarInicio, ["ropa", uid(7006), uid(5003)], { anonima: true }), false);
  await assert.rejects(() => como(1, registrarInicio, ["ropa", uid(7007), uid(5004)], { rol: "anon" }), denegado);
  await db.query(`INSERT INTO ${privada}.interacciones_exclusiones (usuario_id) VALUES ($1)`, [uid(12)]);
  assert.equal(await como(12, registrarInicio, ["ropa", uid(7008), uid(5005)]), false);
  await db.query(`DELETE FROM ${privada}.interacciones_exclusiones WHERE usuario_id = $1`, [uid(12)]);

  // Las 6 claves nuevas de Fase 3 se aceptan; buscar:abrir_publicacion no admite publicacion_id
  const clavesF3 = [
    "tienda:abrir_enlace_externo",
    "inicio:ver_todas_categorias",
    "inicio:quitar_filtro_categoria",
    "buscar:ejecutar_busqueda",
    "buscar:aplicar_filtros",
    "buscar:abrir_publicacion",
  ];
  for (const [idx, ev] of clavesF3.entries()) {
    assert.equal(await como(1, registrarGeneral, [uid(5001), uid(9300 + idx), ev, null]), true, `Debe aceptar ${ev}`);
  }
  assert.equal(await como(1, registrarGeneral, [uid(5001), uid(9399), "buscar:abrir_publicacion", uid(1111)]), false);
  assert.equal(await como(1, registrarGeneral, [uid(5001), uid(9398), "chat:abrir_enlace_externo", null]), false);

  // Simular corte diario completo ayer CDMX con 5 personas externas (umbral publicable = 5)
  const ayer = "((now() AT TIME ZONE 'America/Mexico_City')::date - 1)::timestamp AT TIME ZONE 'America/Mexico_City' + interval '12 hours'";
  await db.exec(`UPDATE ${privada}.interacciones_configuracion
    SET captura_en = now() - interval '9 days',
        secciones_desde = now() - interval '9 days',
        categorias_desde = now() - interval '9 days',
        inicio_categorias_desde = now() - interval '9 days'`);
  await db.exec(`UPDATE ${privada}.interacciones_eventos SET ocurrio_en = ${ayer}`);
  for (const n of [2, 3, 4, 5]) {
    await db.query(`INSERT INTO ${privada}.interacciones_eventos
      (actor_id, sesion_id, evento_id, evento, categoria_id, ocurrio_en)
      VALUES ($1, $2, $3, 'inicio_categoria', $4, ${ayer})`, [uid(n), uid(5100 + n), uid(7100 + n), ropa]);
    for (const [idx, ev] of clavesF3.entries()) {
      await db.query(`INSERT INTO ${privada}.interacciones_eventos
        (actor_id, sesion_id, evento_id, evento, ocurrio_en)
        VALUES ($1, $2, $3, $4, ${ayer})`, [uid(n), uid(5100 + n), uid(7200 + n * 10 + idx), ev]);
    }
  }
  // También 1 interna que no debe sumar
  await db.query(`INSERT INTO ${privada}.interacciones_eventos
    (actor_id, sesion_id, evento_id, evento, categoria_id, ocurrio_en)
    VALUES ($1, $2, $3, 'inicio_categoria', $4, ${ayer})`, [uid(interno), uid(5999), uid(7999), ropa]);

  // Ranking inicio: 5 personas externas, 5 sesiones únicas
  const catOk = await como(admin, leerCategorias);
  assert.equal(catOk.inicio.estado, "disponible");
  assert.deepEqual(catOk.inicio.filas, [{ categoria: "Ropa y Moda", slug: "ropa", total: 5 }]);

  // Las 6 claves salen en obtener_interacciones_secciones_panel() con 5 personas
  const secOk = await como(admin, leerSecciones);
  assert.equal(secOk.estado, "disponible");
  const todasFilas = secOk.secciones.flatMap((s) => s.filas);
  for (const ev of clavesF3) {
    const f = todasFilas.find((item) => item.evento === ev);
    assert.ok(f, `Falta ${ev} en obtener_interacciones_secciones_panel`);
    assert.equal(f.personas, 5, `Personas en ${ev}`);
  }

  // Oposición de una de las 5 deja 4 -> suprime ranking inicio
  await db.query(`INSERT INTO ${privada}.interacciones_exclusiones (usuario_id) VALUES ($1)`, [uid(2)]);
  assert.deepEqual((await como(admin, leerCategorias)).inicio.filas, []);
  await db.query(`DELETE FROM ${privada}.interacciones_exclusiones WHERE usuario_id = $1`, [uid(2)]);

  // Complemento 1..4: 8..12 en población de 12 (9..12 son 4 -> 12-8=4) debe suprimir
  for (const n of [6, 7, 8]) {
    await db.query(`INSERT INTO ${privada}.interacciones_eventos
      (actor_id, sesion_id, evento_id, evento, categoria_id, ocurrio_en)
      VALUES ($1, $2, $3, 'inicio_categoria', $4, ${ayer})`, [uid(n), uid(5100 + n), uid(7400 + n), ropa]);
  }
  assert.deepEqual((await como(admin, leerCategorias)).inicio.filas, []);

  // Reversión pareada y reaplicación sin pérdida de eventos
  await cargar("../docs/rollback/20261229002000_estadisticas_fase3_enlaces_y_categorias_rollback.sql");
  assert.equal(await valor("SELECT to_regprocedure('public.registrar_categoria_inicio_panel(text,uuid,uuid)') AS valor"), null);
  const trasRollback = await como(admin, leerCategorias);
  assert.deepEqual(Object.keys(trasRollback).sort(), ["buscadas", "publicadas", "solicitadas"]);
  assert.equal(await valor(`SELECT ${privada}.interacciones_evento_valido('tienda:abrir_enlace_externo') AS valor`), false);
  const respaldo = await valor(`SELECT evento_original_estadisticas AS valor FROM ${privada}.interacciones_eventos WHERE actor_id=$1 AND evento_id=$2`, [uid(1), uid(9300)]);
  assert.equal(respaldo, "tienda:abrir_enlace_externo");

  // Reaplicar restaura las 6 claves y el 4.º ranking sin duplicar ni perder filas
  await cargar("../supabase/migrations/20261229002000_estadisticas_fase3_enlaces_y_categorias.sql");
  assert.equal(await valor(`SELECT evento AS valor FROM ${privada}.interacciones_eventos WHERE actor_id=$1 AND evento_id=$2`, [uid(1), uid(9300)]), "tienda:abrir_enlace_externo");
  assert.equal(await valor(`SELECT evento_original_estadisticas AS valor FROM ${privada}.interacciones_eventos WHERE actor_id=$1 AND evento_id=$2`, [uid(1), uid(9300)]), null);
  assert.deepEqual(Object.keys(await como(admin, leerCategorias)).sort(), ["buscadas", "inicio", "publicadas", "solicitadas"]);

  console.log("test-estadisticas-fase3-sql: OK");
} finally {
  await db.close();
}
