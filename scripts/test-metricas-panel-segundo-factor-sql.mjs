// PostgreSQL en WASM (PGlite); sin red, cuentas ni claves reales.
//
// Comprueba 20270104000000_metricas_panel_rol_y_segundo_factor: los agregados
// del panel piden solo el rol de admin, como hasta ahora, con una funcion que lo
// dice en su nombre (es_admin_panel), y es_admin_aal2 vuelve a pedir una sesion
// aal2. Nadie gana ni pierde acceso a ninguna metrica.
//
// Se aplica sobre la cadena del panel hasta 20261229002000, la ultima que reescribe
// uno de esos agregados: la lista de oposicion que puso 20261222150000 tiene que
// seguir en su sitio. Si otra vuelve a escribir uno, esta prueba lo dice.
//
//   node scripts/test-metricas-panel-segundo-factor-sql.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sinCargar } from "./lib/migraciones.mjs";

const NOMBRE = "20270104000000_metricas_panel_rol_y_segundo_factor";
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin = 90;
const denegado = (error) => error.code === "42501";
const leer = async (ruta) => (await readFile(new URL(`../${ruta}`, import.meta.url), "utf8")).replace(/\r/g, "");

/** Las diez que dan cifras agregadas: basta con ser admin. */
const AGREGADOS = [
  "obtener_activacion_panel()",
  "obtener_actividad_panel(current_date - 6, current_date)",
  "obtener_estadisticas_categorias()",
  "obtener_estadisticas_dominio_panel()",
  "obtener_estadisticas_ventas_chat()",
  "obtener_interacciones_panel()",
  "obtener_interacciones_secciones_panel()",
  "obtener_presencia_panel()",
  "obtener_recorrido_compra_panel()",
  "obtener_respuesta_consultas_panel()",
];
/** La unica que ensena la actividad de una cuenta concreta: pide aal2 por su cuenta. */
const INDIVIDUAL = "obtener_sesiones_cuenta_panel";
/** Las anteriores del panel, en el orden en que corren en una base nueva. */
const CADENA = [
  "20261102120300_actividad_diaria",
  "20261102120400_metricas_externas",
  "20261202120000_metricas_comportamiento_privadas",
  "20261214004000_metricas_revocar_publicaciones_con_where",
  "20261214190000_actividad_panel_admin",
  "20261214220000_acceso_metricas_panel_admin",
  "20261215120000_activacion_panel_admin",
  "20261215130000_recorrido_compra_panel",
  "20261215160000_presencia_viva_panel",
  "20261215170000_interacciones_sesion_panel",
  "20261216090000_interacciones_por_seccion",
  "20261216140000_estadisticas_ventas_chat",
  "20261216160000_estadisticas_categorias",
  "20261217003000_estadisticas_fase2_respuesta_y_resultados",
  "20261221200000_metricas_respetar_oposicion",
  "20261221210000_activacion_certificar_dias",
  "20261221220000_estadisticas_consulta_respuesta_venta",
  "20261222150000_oposicion_en_estadisticas",
  "20261229002000_estadisticas_fase3_enlaces_y_categorias",
];
/** Las de numero mayor que vuelvan a escribir un agregado o una comprobacion: corren al final. */
const POSTERIORES = [];

const db = new PGlite();
let checks = 0;
async function check(nombre, fn) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}
const valor = async (sql, params = []) => (await db.query(sql, params)).rows[0]?.valor;

async function como(sesion, sql, params = []) {
  const { sub = uid(admin), rol = "authenticated", aal = "aal1", anonima = false } = sesion;
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol}`);
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ sub, role: rol, aal, is_anonymous: anonima })]);
    return await valor(sql, params);
  } finally {
    await db.exec("ROLLBACK");
  }
}
const pedir = (sesion, llamada) => como(sesion, `SELECT public.${llamada} AS valor`);
/** La hora del corte cambia entre dos llamadas: se compara todo lo demas. */
const sinInstantes = (v) => JSON.parse(JSON.stringify(v, (_clave, dato) =>
  typeof dato === "string" && /^\d{4}-\d\d-\d\dT/.test(dato) ? "instante" : dato));

/** Dueno, permisos y atributos de cada funcion que usa alguna de las dos comprobaciones, sin el cuerpo. */
async function atributos() {
  return (await db.query(`SELECT p.oid::regprocedure::text AS firma, p.proowner::regrole::text AS dueno, p.proacl::text AS acl,
      p.prosecdef, p.provolatile::text AS volatil, p.proconfig::text AS config, p.prorettype::regtype::text AS devuelve,
      p.proisstrict, p.proleakproof, p.proparallel::text AS paralelo, p.procost, obj_description(p.oid) AS comentario
    FROM pg_proc p WHERE p.prosrc ~ 'es_admin_(aal2|panel)' AND p.pronamespace = 'public'::regnamespace ORDER BY 1`)).rows;
}
const cuerpos = async () => (await db.query(`SELECT p.oid::regprocedure::text AS firma, md5(p.prosrc) AS md5
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'actividad_panel_privada') ORDER BY 1`)).rows;
const usan = async (nombre) => (await db.query(`SELECT p.proname::text AS f FROM pg_proc p
  WHERE strpos(p.prosrc, $1) > 0 AND p.pronamespace = 'public'::regnamespace ORDER BY 1`,
  [`actividad_panel_privada.${nombre}()`])).rows.map((r) => r.f);
const enTransaccion = async (sql) => {
  try {
    await db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
  } catch (error) {
    await db.exec("ROLLBACK").catch(() => undefined);
    throw error;
  }
};
const nombres = AGREGADOS.map((f) => f.replace(/\(.*$/, "")).sort();
/** Otra version de una de las dos comprobaciones, la que alguien podria poner despues. */
const cambiarComprobacion = (nombre) => db.exec(`CREATE OR REPLACE FUNCTION actividad_panel_privada.${nombre}() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = '' AS $f$ SELECT false /* cambio posterior */ $f$`);
/** Una funcion que se fia de es_admin_aal2, sin mirar el nivel por su cuenta. */
const crearFicha = () => db.exec(`CREATE FUNCTION public.ficha_nueva() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
  BEGIN
    IF NOT actividad_panel_privada.es_admin_aal2() THEN RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501'; END IF;
    RETURN 1;
  END $f$; GRANT EXECUTE ON FUNCTION public.ficha_nueva() TO authenticated;`);

try {
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA cron;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text, command text);
    CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$
      INSERT INTO cron.job VALUES ($1,$2,$3) ON CONFLICT (jobname) DO UPDATE SET schedule=excluded.schedule, command=excluded.command RETURNING 1::bigint;
    $$;
    CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname = $1 RETURNING true; $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, created_at timestamptz DEFAULT now(),
      email_confirmed_at timestamptz, phone_confirmed_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false);
    CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,
      is_hidden boolean NOT NULL DEFAULT false, username text, nombre text, es_vendedor boolean NOT NULL DEFAULT false,
      created_at timestamptz DEFAULT now(), last_seen_at timestamptz DEFAULT now());
    CREATE TABLE user_roles (user_id uuid REFERENCES auth.users ON DELETE CASCADE, role text);
    CREATE TABLE cuentas_internas (user_id uuid PRIMARY KEY, tipo text);
    CREATE TABLE categories (id uuid PRIMARY KEY, slug text UNIQUE, nombre text, activo boolean);
    CREATE TABLE products_services (id uuid PRIMARY KEY, creador_id uuid REFERENCES profiles, categoria_id uuid,
      titulo text, tipo text, estatus text, created_at timestamptz DEFAULT now(), is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE user_blocks (blocker_id uuid, blocked_id uuid, PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid, created_at timestamptz,
      oculto_para_comprador boolean DEFAULT false, oculto_para_vendedor boolean DEFAULT false,
      deleted_at_comprador timestamptz, deleted_at_vendedor timestamptz);
    CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), chat_id uuid, autor_id uuid,
      message_type text, created_at timestamptz, is_hidden boolean NOT NULL DEFAULT false, intent_snapshot jsonb,
      intent_status text, texto text, clave_idempotencia uuid, publicacion_id uuid);
    CREATE UNIQUE INDEX messages_autor_clave_idempotencia_unica
      ON messages (autor_id, clave_idempotencia) WHERE clave_idempotencia IS NOT NULL;
    CREATE TABLE purchase_requests (id uuid PRIMARY KEY, buyer_id uuid, created_at timestamptz, status text, expires_at timestamptz);
    CREATE TABLE purchase_request_categories (request_id uuid, categoria_id uuid, PRIMARY KEY (request_id, categoria_id));
    CREATE TABLE request_responses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid REFERENCES purchase_requests(id),
      seller_id uuid, created_at timestamptz);
    CREATE TABLE favorites (usuario_id uuid, producto_id uuid, created_at timestamptz);
    CREATE TABLE store_follows (follower_id uuid, store_id uuid, created_at timestamptz);
    CREATE TABLE sale_confirmations (id uuid PRIMARY KEY, chat_id uuid, buyer_id uuid, seller_id uuid,
      initiated_by uuid, created_at timestamptz, buyer_confirmed boolean, buyer_confirmed_at timestamptz,
      seller_confirmed boolean, seller_confirmed_at timestamptz, status text, completed_at timestamptz,
      cancelled_by uuid, cancelled_at timestamptz, product_id uuid, cantidad integer, precio_acordado numeric,
      purchase_intent_message_id uuid);
    CREATE TABLE reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reviewer_id uuid, reviewed_id uuid, review_type text,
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
      appointment_date date, appointment_start time, created_at timestamptz);
  `);
  for (const archivo of CADENA) await db.exec(await leer(`supabase/migrations/${archivo}.sql`));
  for (const n of [1, admin]) {
    await db.query("INSERT INTO auth.users (id, email_confirmed_at) VALUES ($1, now())", [uid(n)]);
    await db.query("INSERT INTO profiles (id, username) VALUES ($1, $2)", [uid(n), `cuenta_${n}`]);
  }
  await db.query("INSERT INTO user_roles VALUES ($1, 'admin')", [uid(admin)]);
  await db.query("INSERT INTO cuentas_internas VALUES ($1, 'equipo')", [uid(admin)]);

  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const verificacion = migracion.match(/DO \$verify\$[\s\S]*?\$verify\$;/)?.[0];
  assert.ok(verificacion, "la migracion trae su bloque de verificacion");

  const respuestas = async (aal) => Object.fromEntries(await Promise.all([]).then(async () => {
    const pares = [];
    for (const f of AGREGADOS) pares.push([f, sinInstantes(await pedir({ aal }, f))]);
    return pares;
  }));
  const sesionesDe = (sesion) => como(sesion, `SELECT public.${INDIVIDUAL}($1) AS valor`, ["cuenta_1"]);

  const antes = { respuestas: await respuestas("aal1"), atributos: await atributos(), cuerpos: await cuerpos() };

  await check("en una base nueva corre despues de todas las que escriben un agregado, y la prueba las carga todas", async () => {
    assert.deepEqual(CADENA.filter((archivo) => archivo > NOMBRE), [], "su numero tiene que ser mayor: la que corre al final manda");
    const vigiladas = [...nombres, INDIVIDUAL].map((f) => `public.${f}`)
      .concat(["es_admin_aal2", "es_admin_panel"].map((f) => `actividad_panel_privada.${f}`));
    assert.deepEqual(sinCargar([...CADENA, NOMBRE, ...POSTERIORES], (funcion) => vigiladas.includes(funcion)), [],
      "van en CADENA si su numero es menor que el de esta migracion, y si es mayor, en POSTERIORES");
  });

  await check("la comprobacion la usan diez agregados y una consulta por cuenta", async () => {
    assert.deepEqual(await usan("es_admin_aal2"), [...nombres, INDIVIDUAL].sort());
    assert.equal(Object.keys(antes.respuestas).length, 10);
    await assert.rejects(() => sesionesDe({ aal: "aal1" }), denegado, "la consulta por cuenta ya pedia aal2");
  });

  await check("si una de las dos comprobaciones no es la conocida, la migracion no entra", async () => {
    for (const nombre of ["es_admin_aal2", "es_admin_panel"]) {
      const vigente = await valor("SELECT pg_get_functiondef(to_regprocedure($1)) AS valor", [`actividad_panel_privada.${nombre}()`]);
      await cambiarComprobacion(nombre);
      const cambiada = await cuerpos();
      await assert.rejects(() => enTransaccion(migracion), new RegExp(`${nombre} no es la conocida`));
      assert.deepEqual(await cuerpos(), cambiada, "no dejo nada a medias");
      await db.exec(vigente ?? `DROP FUNCTION actividad_panel_privada.${nombre}()`);
    }
    assert.deepEqual(await cuerpos(), antes.cuerpos);
  });

  await enTransaccion(migracion);

  await check("los diez agregados responden lo mismo en aal1 y en aal2", async () => {
    assert.deepEqual(await respuestas("aal1"), antes.respuestas);
    assert.deepEqual(await respuestas("aal2"), antes.respuestas);
    assert.deepEqual(await usan("es_admin_panel"), nombres);
    assert.deepEqual(await usan("es_admin_aal2"), [INDIVIDUAL]);
  });

  await check("sin rol de admin, sin sesion o con una sesion anonima no se ve ninguno", async () => {
    for (const f of AGREGADOS) {
      await assert.rejects(() => pedir({ sub: uid(1), aal: "aal2" }, f), denegado, f);
      await assert.rejects(() => pedir({ sub: null, rol: "anon" }, f), denegado, f);
      await assert.rejects(() => pedir({ aal: "aal2", anonima: true }, f), denegado, f);
    }
  });

  await check("la consulta por cuenta sigue pidiendo aal2", async () => {
    await assert.rejects(() => sesionesDe({ aal: "aal1" }), denegado);
    await assert.rejects(() => sesionesDe({ sub: uid(1), aal: "aal2" }), denegado);
    assert.ok(await sesionesDe({ aal: "aal2" }), "con aal2 responde");
  });

  await check("es_admin_aal2 vuelve a pedir aal2; es_admin_panel, solo el rol", async () => {
    const directa = async (nombre, claims) => {
      await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
      const salida = await valor(`SELECT actividad_panel_privada.${nombre}() AS valor`);
      await db.query("SELECT set_config('request.jwt.claims', '', false)");
      return salida;
    };
    const sesion = { sub: uid(admin), role: "authenticated" };
    assert.equal(await directa("es_admin_aal2", { ...sesion, aal: "aal1" }), false);
    assert.equal(await directa("es_admin_aal2", sesion), false, "sin el dato del nivel, no");
    assert.equal(await directa("es_admin_aal2", { ...sesion, aal: "aal2" }), true);
    assert.equal(await directa("es_admin_aal2", { ...sesion, aal: "aal2", is_anonymous: true }), false);
    assert.equal(await directa("es_admin_aal2", { sub: uid(1), aal: "aal2" }), false);
    assert.equal(await directa("es_admin_panel", { ...sesion, aal: "aal1" }), true);
    assert.equal(await directa("es_admin_panel", { sub: uid(1), aal: "aal2" }), false);
    assert.equal(await directa("es_admin_panel", {}), false);
  });

  await check("una metrica nueva que use es_admin_aal2 nace pidiendo el segundo factor", async () => {
    await db.exec(`CREATE FUNCTION public.metrica_nueva() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
      BEGIN
        IF NOT actividad_panel_privada.es_admin_aal2() THEN RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501'; END IF;
        RETURN 1;
      END $f$; GRANT EXECUTE ON FUNCTION public.metrica_nueva() TO authenticated;`);
    await assert.rejects(() => pedir({ aal: "aal1" }, "metrica_nueva()"), denegado);
    assert.equal(await pedir({ aal: "aal2" }, "metrica_nueva()"), 1);
    // La verificacion la senala: o se decide que es un agregado, o comprueba su nivel a la vista.
    await assert.rejects(() => enTransaccion(verificacion), /metrica_nueva/);
    await db.exec("DROP FUNCTION public.metrica_nueva()");
  });

  await check("dueno, permisos y atributos no cambian; las dos comprobaciones no las llama el cliente", async () => {
    assert.deepEqual(await atributos(), antes.atributos);
    for (const nombre of ["es_admin_aal2", "es_admin_panel"]) {
      for (const rol of ["anon", "authenticated", "service_role"]) {
        assert.equal(await valor("SELECT has_function_privilege($1::name, $2, 'EXECUTE') AS valor",
          [rol, `actividad_panel_privada.${nombre}()`]), false, `${rol} ${nombre}`);
      }
    }
  });

  await check("la migracion se puede repetir sin cambiar nada", async () => {
    const ahora = await cuerpos();
    await enTransaccion(migracion);
    assert.deepEqual(await cuerpos(), ahora);
    assert.deepEqual(await atributos(), antes.atributos);
  });

  await check("solo cambian la comprobacion y el nombre con el que la llaman los diez", async () => {
    const viejos = new Map(antes.cuerpos.map((f) => [f.firma, f.md5]));
    const cambian = (await cuerpos()).filter((f) => viejos.get(f.firma) !== f.md5)
      .map((f) => f.firma.replace(/\(.*$/, "").replace(/^actividad_panel_privada\./, "")).sort();
    assert.deepEqual(cambian, [...nombres, "es_admin_aal2", "es_admin_panel"].sort());
  });

  await check("la reversion deja los cuerpos exactamente como estaban, y se puede repetir", async () => {
    await enTransaccion(reversion);
    assert.deepEqual(await cuerpos(), antes.cuerpos);
    await enTransaccion(reversion);
    assert.deepEqual(await cuerpos(), antes.cuerpos);
    assert.deepEqual(await atributos(), antes.atributos);
    assert.deepEqual(await respuestas("aal1"), antes.respuestas);
    await enTransaccion(migracion);
    assert.deepEqual(await respuestas("aal1"), antes.respuestas);
  });

  await check("un agregado que vuelve con el nombre anterior se arregla repitiendo la migracion", async () => {
    const actual = await valor("SELECT pg_get_functiondef('public.obtener_presencia_panel()'::regprocedure) AS valor");
    await db.exec(actual.replaceAll("es_admin_panel", "es_admin_aal2"));
    await assert.rejects(() => pedir({ aal: "aal1" }, "obtener_presencia_panel()"), denegado);
    await enTransaccion(migracion);
    assert.deepEqual(await respuestas("aal1"), antes.respuestas);
  });

  await check("la reversion no le quita el segundo factor a una funcion posterior: se detiene y la nombra", async () => {
    await crearFicha();
    const ahora = await cuerpos();
    await assert.rejects(() => enTransaccion(reversion), /ficha_nueva/);
    assert.deepEqual(await cuerpos(), ahora, "no dejo nada a medias");
    await assert.rejects(() => pedir({ aal: "aal1" }, "ficha_nueva()"), denegado);
    assert.equal(await pedir({ aal: "aal2" }, "ficha_nueva()"), 1);
    await db.exec("DROP FUNCTION public.ficha_nueva()");
    // Un agregado que volvio con el nombre anterior no la detiene: sin segundo factor es como estaba.
    const actual = await valor("SELECT pg_get_functiondef('public.obtener_presencia_panel()'::regprocedure) AS valor");
    await db.exec(actual.replaceAll("es_admin_panel", "es_admin_aal2"));
    await enTransaccion(reversion);
    assert.deepEqual(await cuerpos(), antes.cuerpos);
    await enTransaccion(migracion);
  });

  await check("la reversion tampoco pisa una comprobacion que cambio despues", async () => {
    for (const nombre of ["es_admin_aal2", "es_admin_panel"]) {
      const vigente = await valor("SELECT pg_get_functiondef(to_regprocedure($1)) AS valor", [`actividad_panel_privada.${nombre}()`]);
      await cambiarComprobacion(nombre);
      const cambiada = await cuerpos();
      await assert.rejects(() => enTransaccion(reversion), new RegExp(`${nombre} cambio despues`));
      assert.deepEqual(await cuerpos(), cambiada, "no dejo nada a medias");
      await db.exec(vigente);
    }
  });

  await check("con las posteriores puestas, solo la consulta por cuenta pide el segundo factor", async () => {
    for (const archivo of POSTERIORES) await db.exec(await leer(`supabase/migrations/${archivo}.sql`));
    assert.deepEqual(await usan("es_admin_aal2"), [INDIVIDUAL], "a un agregado le toca es_admin_panel");
    assert.deepEqual(await usan("es_admin_panel"), nombres);
  });
} finally {
  await db.close();
}
console.log(`PASS ${checks}/${checks} metricas del panel: los agregados piden el rol; es_admin_aal2, el segundo factor.`);
