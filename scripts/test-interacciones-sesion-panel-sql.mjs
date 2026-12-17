import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const privada = "actividad_panel_privada";
const migracion = "20261215170000_interacciones_sesion_panel";
const migracionSecciones = "20261216090000_interacciones_por_seccion";
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin = 90;
const vendedor = 91;
const producto = 101;
const denegado = (error) => error.code === "42501";
const agregado = "SELECT public.obtener_interacciones_panel() AS valor";
const secciones = "SELECT public.obtener_interacciones_secciones_panel() AS valor";
const puedeCapturar = "SELECT public.puede_capturar_interacciones_panel() AS valor";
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

  await cargar(`../supabase/migrations/${migracionSecciones}.sql`);
  await assert.rejects(() => como(1, secciones), denegado);
  await assert.rejects(() => como(admin, secciones, [], { anonima: true }), denegado);
  for (const rol of ["anon", "service_role"]) {
    await assert.rejects(() => como(admin, secciones, [], { rol }), denegado);
    await assert.rejects(() => como(1, puedeCapturar, [], { rol }), denegado);
  }
  for (const rol of ["anon", "authenticated", "service_role"]) {
    await assert.rejects(() => como(admin, `SELECT * FROM ${privada}.interacciones_exclusiones`, [], { rol }), denegado);
  }

  let medicion = await como(admin, secciones);
  assert.equal(medicion.estado, "recopilando");
  assert.match(medicion.desde, /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/);
  await db.exec(`UPDATE ${privada}.interacciones_configuracion SET captura_en = NULL WHERE id`);
  assert.deepEqual(await como(admin, secciones), { estado: "sin_medicion" });
  assert.equal(await como(1, puedeCapturar), false);
  await db.exec(`UPDATE ${privada}.interacciones_configuracion SET captura_en = now() + interval '1 hour' WHERE id`);
  assert.equal(await como(1, puedeCapturar), false);
  await db.exec(`UPDATE ${privada}.interacciones_configuracion
    SET captura_en = now() - interval '15 days', secciones_desde = now() - interval '3 days' WHERE id`);
  assert.equal(await como(1, puedeCapturar), true);
  assert.equal(await como(null, puedeCapturar), false);
  assert.equal(await como(1, puedeCapturar, [], { anonima: true }), false);
  for (const actor of [16, 17, 18, 19, 20]) assert.equal(await como(actor, puedeCapturar), false);
  for (const evento of ["chat:vista", "perfil:guardar", "mapa:enlace_c0d1e234", "actividad:control_0123abcd", "otras:boton_abcdef12"]) {
    assert.equal(await capturar(1, 2000, { evento }), true);
    await db.query(`DELETE FROM ${privada}.interacciones_eventos WHERE actor_id=$1 AND evento_id=$2`, [uid(1), uid(2000)]);
  }
  for (const evento of ["private:menu", "chat:datos_personales", "chat:boton_1234", "chat:boton_abcdefAB",
    "ficha:boton_12345678\n", "Chat:menu", "perfil:menu:extra", "chat:publicacion_creada"]) {
    assert.equal(await capturar(1, 2000, { evento }), false);
  }
  assert.equal(await capturar(1, 2000, { evento: "inicio_vista" }), true);
  assert.equal(await capturar(1, 2001, { evento: "ficha:comprar", ficha: producto }), true);
  assert.equal(await capturar(1, 2001, { evento: "ficha:comprar", ficha: producto }), true);
  assert.equal(await capturar(1, 2001, { evento: "ficha:mensaje", ficha: producto }), false);
  assert.equal(await capturar(5, 2001, { evento: "ficha:comprar", ficha: producto }), false);
  assert.equal(await capturar(1, 2002, { evento: "chat:mensaje", ficha: producto }), false);
  assert.equal(await capturar(1, producto, { evento: "publicar:publicacion_creada" }), false);
  assert.equal(await capturar(1, producto, { evento: "publicar:publicacion_creada", ficha: producto }), false);
  assert.equal(await capturar(vendedor, 2002, { evento: "publicar:publicacion_creada", ficha: producto }), false);
  assert.equal(await capturar(vendedor, producto, { evento: "publicar:publicacion_creada", ficha: producto }), true);
  assert.equal(await capturar(vendedor, producto, { evento: "publicar:publicacion_creada", ficha: producto }), true);
  await db.query("UPDATE products_services SET created_at=now()-interval '6 minutes' WHERE id=$1", [uid(producto)]);
  await db.query(`DELETE FROM ${privada}.interacciones_eventos WHERE actor_id=$1 AND evento_id=$2`, [uid(vendedor), uid(producto)]);
  assert.equal(await capturar(vendedor, producto, { evento: "publicar:publicacion_creada", ficha: producto }), false);
  await db.query(`INSERT INTO ${privada}.interacciones_eventos (actor_id, evento_id, sesion_id, evento, ocurrio_en)
    SELECT $1, ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, $2, 'perfil:vista', now()
    FROM generate_series(6001,7199) AS n`, [uid(6), uid(100)]);
  assert.equal(await capturar(6, 7200, { evento: "perfil:menu" }), true);
  assert.equal(await capturar(6, 7201, { evento: "perfil:menu" }), false);
  assert.equal(await capturar(6, 7200, { evento: "perfil:menu" }), true);
  await db.query(`UPDATE ${privada}.interacciones_eventos SET ocurrio_en = now() - interval '22 days' WHERE actor_id=$1`, [uid(6)]);
  await db.exec(`SELECT ${privada}.interacciones_purgar()`);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_eventos WHERE actor_id=$1`, [uid(6)]), 0);

  const finDiario = await valor("SELECT (now() AT TIME ZONE 'America/Mexico_City')::date::text AS valor");
  const inicioDiario = await valor("SELECT ($1::date - 1)::text AS valor", [finDiario]);
  const insertarDia = (evento, eventoId, actores, horas) => db.query(`
    INSERT INTO ${privada}.interacciones_eventos (actor_id, evento_id, sesion_id, evento, ocurrio_en)
    SELECT id, $1, $2, $3, (($4::date::timestamp + $6::int * interval '1 hour') AT TIME ZONE 'America/Mexico_City')
    FROM profiles WHERE id = ANY($5::uuid[])`, [uid(eventoId), uid(100), evento, inicioDiario, actores, horas]);
  await insertarDia("mapa:boton_1234abcd", 3000, cuentas.slice(0, 5), 0);
  await insertarDia("mapa:boton_1234abcd", 3001, [uid(1)], 2);
  await insertarDia("mapa:boton_1234abcd", 3002, [uid(16), uid(7)], 24);
  await insertarDia("mapa:boton_1234abcd", 3003, [uid(8)], -1);
  await insertarDia("mapa:control_12345678", 3004, [uid(1)], 1);
  await insertarDia("buscar:filtro", 3005, cuentas.slice(0, 5), 1);
  await insertarDia("buscar:filtro", 3006, cuentas.slice(0, 5), 2);
  await insertarDia("buscar:filtro", 3007, [uid(16)], 2);
  await insertarDia("chat:vista", 3008, cuentas.slice(0, 5), 1);
  await insertarDia("actividad:menu", 3009, cuentas.slice(0, 15), 1);
  await insertarDia("siguiendo_ir_inicio", 3010, cuentas.slice(0, 5), 3);
  await insertarDia("otras:menu", 3011, [uid(1)], 2);
  await insertarDia("ventas:filtro", 3012, cuentas.slice(0, 5), 3);
  await insertarDia("ventas:filtro", 3013, [uid(1), uid(6)], 1);
  medicion = await como(admin, secciones);
  assert.equal(medicion.estado, "disponible");
  assert.equal(medicion.desde, inicioDiario);
  assert.equal(medicion.hasta, finDiario);
  const seccion = (codigo) => medicion.secciones.find((fila) => fila.seccion === codigo);
  assert.deepEqual(seccion("mapa"), { seccion: "mapa", personas: null, filas: [
    { evento: "mapa:boton_1234abcd", personas: 5, sesiones: 5, pulsaciones: 6, ultima_hora: null, horas: null },
  ] });
  assert.deepEqual(seccion("chat"), { seccion: "chat", personas: null, filas: [
    { evento: "chat:vista", personas: 5, sesiones: 5, pulsaciones: null, ultima_hora: seccion("chat").filas[0].ultima_hora, horas: null },
  ] });
  assert.equal(seccion("buscar").personas, 5);
  assert.equal(seccion("buscar").filas[0].pulsaciones, 10);
  const horaSegura = await valor(`SELECT to_jsonb((($1::date::timestamp + interval '2 hours')
    AT TIME ZONE 'America/Mexico_City')) AS valor`, [inicioDiario]);
  assert.equal(seccion("buscar").filas[0].ultima_hora, horaSegura);
  assert.deepEqual(seccion("buscar").filas[0].horas.map(({ pulsaciones }) => pulsaciones), [5, 5]);
  assert.equal(seccion("ventas").filas[0].ultima_hora, null);
  assert.equal(seccion("ventas").filas[0].horas, null);
  assert.equal(seccion("siguiendo").filas[0].evento, "siguiendo_ir_inicio");
  assert.equal(seccion("actividad"), undefined);
  assert.equal(seccion("otras"), undefined);

  await db.query(`INSERT INTO ${privada}.interacciones_autorizaciones VALUES ($1,now()-interval '2 days',now()+interval '1 hour')`, [uid(1)]);
  const detallePorSeccion = await consultar(admin, "@Cuenta_01");
  assert.equal(detallePorSeccion.estado, "disponible");
  assert.ok(detallePorSeccion.eventos.some(({ evento }) => evento === "inicio_vista"));
  assert.ok(detallePorSeccion.eventos.some(({ evento }) => evento === "ficha:comprar"));
  await db.query(`INSERT INTO ${privada}.interacciones_exclusiones (usuario_id) VALUES ($1)`, [uid(1)]);
  assert.equal(await como(1, puedeCapturar), false);
  assert.equal(await capturar(1, 4000, { evento: "buscar:menu" }), false);
  assert.deepEqual(await consultar(admin, "@Cuenta_01"), sinAutorizacion);
  medicion = await como(admin, secciones);
  assert.equal(seccion("mapa"), undefined);
  assert.equal(seccion("buscar"), undefined);

  await db.query(`UPDATE ${privada}.interacciones_configuracion SET
    secciones_desde = $1::date::timestamp AT TIME ZONE 'America/Mexico_City',
    captura_en = ($1::date - 8)::timestamp AT TIME ZONE 'America/Mexico_City' WHERE id`, [fin]);
  assert.equal((await como(admin, agregado)).estado, "disponible");
  await db.exec(`UPDATE ${privada}.interacciones_configuracion SET secciones_desde = secciones_desde - interval '1 hour' WHERE id`);
  assert.deepEqual(await como(admin, agregado), { estado: "sin_medicion" });
  await db.query(`DELETE FROM ${privada}.interacciones_exclusiones WHERE usuario_id=$1`, [uid(1)]);
  const previas = await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_eventos WHERE evento LIKE '%:%'`);
  await cargar(`../docs/rollback/${migracionSecciones}_rollback.sql`);
  assert.equal(await valor(`SELECT to_regprocedure('public.obtener_interacciones_secciones_panel()') AS valor`), null);
  assert.equal(await valor(`SELECT to_regprocedure('public.puede_capturar_interacciones_panel()') AS valor`), null);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_eventos WHERE evento LIKE '%:%'`), previas);
  assert.equal(await capturar(2, 5000, { evento: "buscar:menu" }), false);
  assert.equal(await capturar(2, 5000, { evento: "inicio_vista" }), true);
  assert.deepEqual(await consultar(admin, "@Cuenta_01"), {
    estado: "disponible",
    eventos: detallePorSeccion.eventos.filter(({ evento }) => !evento.includes(":")),
  });

  await cargar(`../supabase/migrations/${migracionSecciones}.sql`);
  assert.deepEqual(await consultar(admin, "@Cuenta_01"), detallePorSeccion);
  assert.equal(await como(1, puedeCapturar), true);
  await db.exec(`ALTER TABLE sale_confirmations
    ADD COLUMN chat_id uuid, ADD COLUMN initiated_by uuid, ADD COLUMN created_at timestamptz,
    ADD COLUMN buyer_confirmed boolean, ADD COLUMN seller_confirmed boolean,
    ADD COLUMN status text, ADD COLUMN completed_at timestamptz, ADD COLUMN cancelled_at timestamptz,
    ADD COLUMN cancelled_by uuid`);
  await cargar("../supabase/migrations/20261216140000_estadisticas_ventas_chat.sql");
  const ventas = "SELECT public.obtener_estadisticas_ventas_chat() AS valor";
  await assert.rejects(() => como(1, ventas), denegado);
  assert.equal((await como(admin, ventas)).filas.length, 5);
  await assert.rejects(() => como(admin, ventas, [], { aal: "aal2", anonima: true }), denegado);
  for (const rol of ["anon", "service_role"]) {
    await assert.rejects(() => como(admin, ventas, [], { rol, aal: "aal2" }), denegado);
  }
  const finVentas = await valor("SELECT (now() AT TIME ZONE 'America/Mexico_City')::date::text AS valor");
  const inicioVentas = await valor("SELECT ($1::date - 1)::text AS valor", [finVentas]);
  const momento = "($1::date::timestamp AT TIME ZONE 'America/Mexico_City') + interval '1 hour'";
  for (let n = 1; n <= 5; n++) {
    for (const inversa of [false, true]) {
      const comprador = uid(inversa ? n + 5 : n);
      const vendedorVenta = uid(inversa ? n : n + 5);
      const chat = uid(600 + n + (inversa ? 10 : 0));
      await db.query("INSERT INTO chats VALUES ($1,$2,$3)", [chat, comprador, vendedorVenta]);
      await db.query(`INSERT INTO sale_confirmations
        (buyer_id,seller_id,chat_id,initiated_by,created_at,buyer_confirmed,seller_confirmed,
         buyer_confirmed_at,seller_confirmed_at,status,completed_at)
        VALUES ($2,$3,$4,$5,${momento},true,true,${momento},${momento},'completed',${momento})`,
      [inicioVentas, comprador, vendedorVenta, chat, inversa ? vendedorVenta : comprador]);
    }
  }
  // Sin chat o con participante interno se excluyen incluso con fechas válidas.
  await db.query(`INSERT INTO sale_confirmations
    (buyer_id,seller_id,chat_id,initiated_by,created_at,buyer_confirmed,seller_confirmed,status,completed_at)
    VALUES ($2,$3,NULL,$2,${momento},true,true,'completed',${momento}),
           ($2,$4,$5,$2,${momento},true,true,'completed',${momento})`,
  [inicioVentas, uid(1), uid(2), uid(16), uid(700)]);
  await db.query("INSERT INTO chats VALUES ($1,$2,$3)", [uid(700), uid(1), uid(16)]);
  const resultadoVentas = await como(admin, ventas, [], { aal: "aal2" });
  assert.equal(resultadoVentas.inicio, inicioVentas);
  assert.equal(resultadoVentas.fin, finVentas);
  const filaVenta = (accion) => resultadoVentas.filas.find(f => f.accion === accion);
  assert.deepEqual(filaVenta("solicitadas"), { accion: "solicitadas", total: 10, personas: 5 });
  assert.deepEqual(filaVenta("comprador"), { accion: "comprador", total: 5, personas: 5 });
  assert.deepEqual(filaVenta("vendedor"), { accion: "vendedor", total: 5, personas: 5 });
  assert.deepEqual(filaVenta("completadas"), { accion: "completadas", total: 10, personas: 10 });
  assert.deepEqual(filaVenta("canceladas"), { accion: "canceladas", total: 0, personas: 0 });
  await db.query(`INSERT INTO ${privada}.interacciones_exclusiones (usuario_id) VALUES ($1)`, [uid(1)]);
  const conOposicion = await como(admin, ventas, [], { aal: "aal2" });
  assert.deepEqual(conOposicion.filas.find(f => f.accion === "solicitadas"),
    { accion: "solicitadas", total: null, personas: null });
  await db.query(`DELETE FROM ${privada}.interacciones_exclusiones WHERE usuario_id = $1`, [uid(1)]);
  const controlesNuevos = [
    "chat:confirmar_comprador", "comunidades:reaccion_comunidad", "comunidades:publicar_post_comunidad",
    "inicio:explorar_mapa", "mapa:ver_zonas", "mapa:ocultar_zonas",
  ];
  for (const [indice, evento] of controlesNuevos.entries()) {
    assert.equal(await capturar(1, 7100 + indice, { evento }), true);
  }
  assert.equal(await capturar(1, 7110, { evento: "comunidades:confirmar_comprador" }), false);

  await db.exec(`CREATE TABLE public.categories (id uuid PRIMARY KEY, slug text UNIQUE, nombre text, activo boolean);
    CREATE TABLE public.purchase_request_categories (request_id uuid, categoria_id uuid, PRIMARY KEY (request_id, categoria_id));
    ALTER TABLE public.products_services ADD COLUMN categoria_id uuid;`);
  const hogar = uid(8120);
  await db.query(`INSERT INTO public.categories VALUES ($1,'hogar','Hogar y Jardín',true),($2,'oculta','Oculta',false)`, [hogar, uid(8121)]);
  await cargar("../supabase/migrations/20261216160000_estadisticas_categorias.sql");
  const categorias = "SELECT public.obtener_estadisticas_categorias() AS valor";
  const buscar = "SELECT public.registrar_busqueda_categoria_panel($1,$2) AS valor";
  await assert.rejects(() => como(1, categorias), denegado);
  await assert.rejects(() => como(admin, categorias, [], { rol: "anon" }), denegado);
  assert.equal((await como(admin, categorias)).buscadas.estado, "recopilando");
  assert.equal(await como(16, buscar, ["hogar", uid(100)]), false);
  assert.equal(await como(1, buscar, ["oculta", uid(100)]), false);
  assert.equal(await como(1, buscar, ["consulta libre", uid(100)]), false);
  assert.equal(await como(1, buscar, ["hogar", uid(100)]), true);
  assert.equal(await como(1, buscar, ["hogar", uid(100)]), true);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_eventos WHERE categoria_id=$1`, [hogar]), 1);
  await db.exec(`UPDATE ${privada}.interacciones_configuracion
    SET captura_en = now() - interval '9 days', categorias_desde = now() - interval '9 days'`);
  await db.query(`UPDATE ${privada}.interacciones_eventos SET ocurrio_en=${momento} WHERE categoria_id=$2`, [inicioVentas, hogar]);
  for (const n of [1, 2, 3, 4, 5, 16]) {
    if (n !== 1) await db.query(`INSERT INTO ${privada}.interacciones_eventos
      (actor_id, sesion_id, evento_id, evento, categoria_id, ocurrio_en)
      VALUES ($2,$3,$4,'buscar:filtro',$5,${momento})`, [inicioVentas, uid(n), uid(100), uid(8200+n), hogar]);
    const solicitud = uid(8300+n);
    const ficha = uid(8400+n);
    await db.query(`INSERT INTO public.purchase_requests VALUES ($2,$3,${momento})`, [inicioVentas, solicitud, uid(n)]);
    await db.query("INSERT INTO public.purchase_request_categories VALUES ($1,$2)", [solicitud, hogar]);
    await db.query(`INSERT INTO public.products_services (id,creador_id,estatus,categoria_id) VALUES ($1,$2,'disponible',$3)`, [ficha, uid(n), hogar]);
    await db.query(`INSERT INTO ${privada}.interacciones_eventos
      (actor_id, sesion_id, evento_id, evento, publicacion_id, ocurrio_en)
      VALUES ($2,$3,$4,'publicar:publicacion_creada',$4,${momento})`, [inicioVentas, uid(n), uid(100), ficha]);
    await db.query("DELETE FROM public.products_services WHERE id=$1", [ficha]);
  }
  for (const corte of Object.values(await como(admin, categorias))) {
    assert.equal(corte.fin, finVentas);
    assert.deepEqual(corte.filas, [{ categoria: "Hogar y Jardín", slug: "hogar", total: 5 }]);
  }
  await db.query(`INSERT INTO ${privada}.interacciones_exclusiones (usuario_id) VALUES ($1)`, [uid(2)]);
  for (const corte of Object.values(await como(admin, categorias))) assert.deepEqual(corte.filas, []);
  await db.query(`DELETE FROM ${privada}.interacciones_exclusiones WHERE usuario_id=$1`, [uid(2)]);
  await cargar("../docs/rollback/20261216160000_estadisticas_categorias_rollback.sql");
  assert.equal(await valor("SELECT to_regprocedure('public.obtener_estadisticas_categorias()') AS valor"), null);
  assert.equal(await valor(`SELECT count(*)::int AS valor FROM ${privada}.interacciones_eventos WHERE categoria_id=$1`, [hogar]), 12);

  const accionMarcada = `SELECT jsonb_build_object('codigo', evento, 'original', evento_original_estadisticas,
    'sesion', sesion_id, 'instante', ocurrio_en) AS valor FROM ${privada}.interacciones_eventos
    WHERE actor_id = $1 AND evento_id = $2`;
  const buscarAccion = () => valor(accionMarcada, [uid(1), uid(7100)]);
  const accionOriginal = await buscarAccion();
  await cargar("../docs/rollback/20261216140000_estadisticas_ventas_chat_rollback.sql");
  assert.equal(await valor("SELECT to_regprocedure('public.obtener_estadisticas_ventas_chat()') AS valor"), null);
  assert.equal(await valor(`SELECT ${privada}.interacciones_evento_valido('chat:confirmar_comprador') AS valor`), false);
  const accionCompatible = await buscarAccion();
  assert.match(accionCompatible.codigo, /^chat:control_[0-9a-f]{8}$/);
  assert.deepEqual(accionCompatible, { ...accionOriginal, codigo: accionCompatible.codigo, original: "chat:confirmar_comprador" });
  assert.equal(await valor(`SELECT ${privada}.interacciones_evento_valido($1) AS valor`, [accionCompatible.codigo]), true);
  await cargar(`../docs/rollback/${migracionSecciones}_rollback.sql`);
  await cargar(`../supabase/migrations/${migracionSecciones}.sql`);
  await cargar("../supabase/migrations/20261216140000_estadisticas_ventas_chat.sql");
  assert.deepEqual(await buscarAccion(), accionOriginal);
  await cargar("../docs/rollback/20261216140000_estadisticas_ventas_chat_rollback.sql");
  await cargar(`../docs/rollback/${migracionSecciones}_rollback.sql`);

  await cargar(`../docs/rollback/${migracion}_rollback.sql`);
  assert.equal(await valor(`SELECT to_regprocedure('public.obtener_interacciones_panel()') AS valor`), null);
  assert.equal(await valor(`SELECT to_regprocedure('public.obtener_presencia_panel()') IS NOT NULL AS valor`), true);
  assert.equal(await valor("SELECT count(*)::int AS valor FROM cron.job WHERE jobname='vicino-purgar-interacciones-panel'"), 0);
  console.log("Interacciones por sesión: captura, cobertura, privacidad, consentimiento, auditoría, purga y reversión OK.");
  console.log("Interacciones por sección: acceso, opciones válidas, día civil, supresión, oposición y reversión OK.");
  console.log("Categorías: sesiones deduplicadas, solicitudes, categoría al publicar, supresión y reversión OK.");
} finally {
  await db.close();
}
