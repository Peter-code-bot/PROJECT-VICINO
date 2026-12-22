/** Oposición a las estadísticas y plazo de las visitas (20261222150000), en PGlite.
 *
 * Carga la cadena real de migraciones, retrata todas las cifras sin nadie en la lista y
 * aplica la migración: el retrato no puede cambiar. Después prueba cada oposición. Cada
 * caso corre en su transacción y termina en ROLLBACK.
 *
 * SIN_ARREGLO=1 no aplica la migración: los casos nuevos deben salir en rojo.
 * Sin base remota ni credenciales. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const P = "actividad_panel_privada";
const MIGRACION = "20261222150000_oposicion_en_estadisticas";
const sinArreglo = process.env.SIN_ARREGLO === "1";
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin = 90;
const interna = 91;
const denegado = (error) => error.code === "42501";

const CADENA = [
  "20261102120300_actividad_diaria", "20261102120400_metricas_externas",
  "20261202120000_metricas_comportamiento_privadas", "20261214004000_metricas_revocar_publicaciones_con_where",
  "20261214190000_actividad_panel_admin", "20261214220000_acceso_metricas_panel_admin",
  "20261215120000_activacion_panel_admin", "20261215130000_recorrido_compra_panel",
  "20261215160000_presencia_viva_panel", "20261215170000_interacciones_sesion_panel",
  "20261216090000_interacciones_por_seccion", "20261216140000_estadisticas_ventas_chat",
  "20261217003000_estadisticas_fase2_respuesta_y_resultados", "20261221200000_metricas_respetar_oposicion",
  "20261221210000_activacion_certificar_dias", "20261221220000_estadisticas_consulta_respuesta_venta",
];

// En Windows, git deja la guía con CRLF: se lee igual que en la CI.
const leer = async (ruta) => (await readFile(new URL(ruta, import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const migracion = (nombre) => leer(`../supabase/migrations/${nombre}.sql`);
/** La reversión trae su BEGIN/COMMIT para el SQL Editor; dentro de un caso no. */
const sinTransaccion = (sql) => sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gm, "");

async function valor(sql, params = []) {
  return (await db.query(sql, params)).rows[0]?.valor;
}

/** Corre como una cuenta, dentro de la transacción del caso. */
async function como(actor, sql, params = [], { rol = "authenticated", aal = "aal2", anonima = false } = {}) {
  await db.exec("SAVEPOINT intento");
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ sub: actor === null ? null : uid(actor), role: rol, aal, is_anonymous: anonima })]);
    await db.exec(`SET LOCAL ROLE ${rol}`);
    const salida = await valor(sql, params);
    await db.exec("RESET ROLE; SELECT set_config('request.jwt.claims', '', true); RELEASE SAVEPOINT intento");
    return salida;
  } catch (error) {
    await db.exec("ROLLBACK TO SAVEPOINT intento; RELEASE SAVEPOINT intento");
    throw error;
  }
}

async function apartada(trabajo) {
  await db.exec("BEGIN");
  try {
    return await trabajo();
  } finally {
    await db.exec("ROLLBACK");
  }
}

const fallidos = [];
let pasaron = 0;
async function caso(nombre, trabajo) {
  try {
    await apartada(trabajo);
    pasaron++;
    console.log(`PASS ${nombre}`);
  } catch (error) {
    fallidos.push(nombre);
    console.log(`FAIL ${nombre}\n     ${String(error.message).split("\n").slice(0, 12).join("\n     ")}`);
  }
}

const oponer = async (...personas) => {
  for (const n of personas) await db.query(`INSERT INTO ${P}.interacciones_exclusiones (usuario_id) VALUES ($1)`, [uid(n)]);
};

const HOY = "(now() AT TIME ZONE 'America/Mexico_City')::date";
const AYER = `(${HOY} - 1)`;
/** Mediodía de Ciudad de México de una fecha escrita en SQL. */
const mediodia = (fecha) => `((${fecha})::timestamp + interval '12 hours') AT TIME ZONE 'America/Mexico_City'`;
const chat = (compra, vende) => uid(500000 + compra * 1000 + vende);
const producto = (vende) => uid(700000 + vende);

async function crearBase() {
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    CREATE SCHEMA cron;
    CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text, command text);
    CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$
      INSERT INTO cron.job VALUES ($1, $2, $3)
        ON CONFLICT (jobname) DO UPDATE SET schedule = excluded.schedule, command = excluded.command;
      SELECT 1::bigint;
    $$;
    CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $$
      DELETE FROM cron.job WHERE jobname = $1; SELECT true;
    $$;

    CREATE TABLE auth.users (id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
      email_confirmed_at timestamptz, phone_confirmed_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false);
    CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE, nombre text,
      created_at timestamptz DEFAULT now(), last_seen_at timestamptz DEFAULT now(),
      is_hidden boolean NOT NULL DEFAULT false, es_vendedor boolean NOT NULL DEFAULT false);
    CREATE TABLE user_roles (user_id uuid REFERENCES auth.users ON DELETE CASCADE, role text);
    CREATE TABLE cuentas_internas (user_id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE, tipo text NOT NULL);
    CREATE TABLE user_blocks (blocker_id uuid, blocked_id uuid, PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE products_services (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      creador_id uuid REFERENCES profiles ON DELETE CASCADE, titulo text DEFAULT 'Algo', tipo text DEFAULT 'producto',
      estatus text DEFAULT 'disponible', created_at timestamptz DEFAULT now(), is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid, created_at timestamptz DEFAULT now(),
      oculto_para_comprador boolean DEFAULT false, oculto_para_vendedor boolean DEFAULT false,
      deleted_at_comprador timestamptz, deleted_at_vendedor timestamptz);
    CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), chat_id uuid REFERENCES chats ON DELETE CASCADE,
      autor_id uuid REFERENCES auth.users ON DELETE CASCADE, texto text DEFAULT 'hola', message_type text DEFAULT 'user_text',
      created_at timestamptz DEFAULT now(), is_hidden boolean NOT NULL DEFAULT false, intent_snapshot jsonb,
      intent_status text, clave_idempotencia uuid, publicacion_id uuid);
    CREATE TABLE favorites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), usuario_id uuid REFERENCES auth.users ON DELETE CASCADE,
      producto_id uuid REFERENCES products_services ON DELETE CASCADE, created_at timestamptz DEFAULT now());
    CREATE TABLE store_follows (follower_id uuid, store_id uuid, created_at timestamptz);
    CREATE TABLE reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reviewer_id uuid, reviewed_id uuid,
      review_type text DEFAULT 'buyer_to_seller', created_at timestamptz, is_hidden boolean NOT NULL DEFAULT false,
      visible boolean NOT NULL DEFAULT true);
    CREATE TABLE purchase_requests (id uuid PRIMARY KEY, buyer_id uuid, created_at timestamptz,
      status text DEFAULT 'open', expires_at timestamptz DEFAULT now() + interval '30 days');
    CREATE TABLE request_responses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid, seller_id uuid, created_at timestamptz);
    CREATE TABLE sale_confirmations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), chat_id uuid, product_id uuid,
      buyer_id uuid REFERENCES auth.users ON DELETE CASCADE, seller_id uuid REFERENCES auth.users ON DELETE CASCADE,
      initiated_by uuid, created_at timestamptz, status text, buyer_confirmed boolean, buyer_confirmed_at timestamptz,
      seller_confirmed boolean, seller_confirmed_at timestamptz, completed_at timestamptz, cancelled_by uuid,
      cancelled_at timestamptz, cantidad integer DEFAULT 1, precio_acordado numeric DEFAULT 100, purchase_intent_message_id uuid);
    CREATE TABLE community_posts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), author_id uuid, parent_post_id uuid,
      is_hidden boolean NOT NULL DEFAULT false, created_at timestamptz);
    CREATE TABLE community_members (community_id uuid, user_id uuid, left_at timestamptz, joined_at timestamptz);
    CREATE TABLE community_invites (id uuid PRIMARY KEY, creada_por uuid, created_at timestamptz);
    CREATE TABLE community_invite_redemptions (invite_id uuid, user_id uuid, created_at timestamptz);
    CREATE TABLE community_events (id uuid PRIMARY KEY, creado_por uuid, created_at timestamptz);
    CREATE TABLE community_event_rsvps (event_id uuid, user_id uuid, created_at timestamptz);
    CREATE TABLE clics_enlaces_negocio (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendedor_id uuid, con_sesion boolean, created_at timestamptz);
    CREATE TABLE appointments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id uuid, seller_id uuid,
      appointment_date date DEFAULT current_date, appointment_start time DEFAULT '10:00', created_at timestamptz);
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
  `);
  for (const nombre of CADENA) {
    try {
      await db.exec(await migracion(nombre));
    } catch (error) {
      throw new Error(`${nombre}: ${error.message}`, { cause: error });
    }
  }
}

async function crearPersona(n, alta, { oculta = false, anonima = false, confirmada = true } = {}) {
  await db.query(`INSERT INTO auth.users (id, created_at, email_confirmed_at, is_anonymous) SELECT $1, ${alta}, CASE WHEN $3 THEN now() END, $2`,
    [uid(n), anonima, confirmada]);
  await db.query(`INSERT INTO profiles (id, created_at, is_hidden, es_vendedor) SELECT $1, ${alta}, $2, $3`, [uid(n), oculta, n > 10 && n < 40]);
}

async function crearChat(compra, vende, momento) {
  await db.query(`INSERT INTO chats (id, comprador_id, vendedor_id, created_at) VALUES ($1, $2, $3, ${momento}) ON CONFLICT DO NOTHING`,
    [chat(compra, vende), uid(compra), uid(vende)]);
}

async function escribir(compra, vende, autor, momento) {
  await crearChat(compra, vende, momento);
  await db.query(`INSERT INTO messages (chat_id, autor_id, created_at) VALUES ($1, $2, ${momento})`, [chat(compra, vende), uid(autor)]);
}

async function vender(compra, vende, inicia, momento, cancela = null) {
  await crearChat(compra, vende, momento);
  await db.query(`INSERT INTO sale_confirmations (chat_id, product_id, buyer_id, seller_id, initiated_by, created_at, status,
      buyer_confirmed, buyer_confirmed_at, seller_confirmed, seller_confirmed_at, completed_at, cancelled_by, cancelled_at)
    SELECT $1, $2, $3, $4, $5, m, CASE WHEN $6::uuid IS NULL THEN 'completed' ELSE 'cancelled' END,
      $6::uuid IS NULL, CASE WHEN $6::uuid IS NULL THEN m END, $6::uuid IS NULL, CASE WHEN $6::uuid IS NULL THEN m END,
      CASE WHEN $6::uuid IS NULL THEN m END, $6::uuid, CASE WHEN $6::uuid IS NOT NULL THEN m END
    FROM (SELECT ${momento} AS m) x`,
  [chat(compra, vende), producto(vende), uid(compra), uid(vende), uid(inicia), cancela === null ? null : uid(cancela)]);
}

/** Personas 1 a 40, con hechos de ayer; 41 a 52 son las altas del corte de activación. */
async function sembrar() {
  const cohorte = `${P}.activacion_inicio_cohorte()`;
  const alta = mediodia(`${cohorte} + 1`);
  for (let n = 1; n <= 40; n++) await crearPersona(n, "now() - interval '90 days'");
  for (let n = 41; n <= 52; n++) await crearPersona(n, alta);
  await crearPersona(admin, "now() - interval '90 days'");
  await crearPersona(interna, "now() - interval '90 days'");
  await crearPersona(97, "now() - interval '90 days'", { anonima: true });
  await crearPersona(98, "now() - interval '90 days'", { oculta: true });
  await db.query("INSERT INTO user_roles VALUES ($1, 'admin')", [uid(admin)]);
  await db.query("INSERT INTO cuentas_internas VALUES ($1, 'equipo'), ($2, 'prueba')", [uid(admin), uid(interna)]);
  const vendedores = [11, 12, 13, 14, 15, 16, 31, 32, 33, 34, 35, 36];
  for (const v of vendedores) {
    await db.query("INSERT INTO products_services (id, creador_id, created_at) VALUES ($1, $2, now() - interval '60 days')", [producto(v), uid(v)]);
  }

  // Ayer: seis parejas (1 a 6 con 11 a 16) hacen de todo; otras seis (21 a 26 con 31 a 36), una venta que propone quien compra.
  const ayer = mediodia(AYER);
  for (let i = 1; i <= 6; i++) {
    const vende = 10 + i;
    await escribir(i, vende, i, ayer);
    await vender(i, vende, vende, ayer);
    await vender(i, vende, i, ayer, i);
    await db.query(`INSERT INTO purchase_requests (id, buyer_id, created_at) VALUES ($1, $2, ${ayer})`, [uid(600000 + i), uid(i)]);
    await db.query(`INSERT INTO request_responses (request_id, seller_id, created_at) VALUES ($1, $2, ${ayer})`, [uid(600000 + i), uid(vende)]);
    await db.query(`INSERT INTO appointments (buyer_id, seller_id, created_at) VALUES ($1, $2, ${ayer})`, [uid(i), uid(vende)]);
    await vender(20 + i, 30 + i, 20 + i, ayer);
  }
  // Lo único que hizo cada una de estas seis fue con la persona 11.
  await db.query(`INSERT INTO favorites (usuario_id, producto_id, created_at) VALUES ($1, $2, ${ayer})`, [uid(7), producto(11)]);
  await db.query(`INSERT INTO store_follows VALUES ($1, $2, ${ayer})`, [uid(8), uid(11)]);
  await escribir(9, 11, 9, ayer);
  await db.query(`INSERT INTO reviews (reviewer_id, reviewed_id, created_at) VALUES ($1, $2, ${ayer})`, [uid(10), uid(11)]);
  await vender(17, 11, 11, ayer);
  await db.query("INSERT INTO purchase_requests (id, buyer_id, created_at) VALUES ($1, $2, now() - interval '10 days')", [uid(600011), uid(11)]);
  await db.query(`INSERT INTO request_responses (request_id, seller_id, created_at) VALUES ($1, $2, ${ayer})`, [uid(600011), uid(18)]);

  // Visitas de los últimos 70 días, cada día con un número distinto de personas, y las 30 de ayer.
  await db.exec(`INSERT INTO actividad_diaria (user_id, dia)
    SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, ${HOY} - d
    FROM generate_series(1, 70) d CROSS JOIN LATERAL generate_series(1, CASE WHEN d = 1 THEN 30 ELSE 10 + d % 7 END) n`);
  await db.exec(`INSERT INTO actividad_diaria (user_id, dia) SELECT '${uid(interna)}', ${HOY} - d FROM generate_series(1, 70) d`);

  // Activación: 41 a 43 publicaron; 44 a 47 solo le escribieron a la persona 11.
  await db.exec(`UPDATE ${P}.activacion_configuracion SET captura_en = now() - interval '40 days' WHERE id`);
  await db.exec(`INSERT INTO ${P}.activacion_cobertura (dia) SELECT ${cohorte} + d FROM generate_series(0, 13) d`);
  for (const n of [41, 42, 43]) {
    await db.query(`INSERT INTO ${P}.activacion_primera_publicacion VALUES ($1, ${alta} + interval '1 hour')`, [uid(n)]);
  }
  for (const n of [44, 45, 46, 47]) await escribir(n, 11, n, `${alta} + interval '2 hours'`);

  // Compras: 1 a 6 con su pareja; 7 y 8, solo con la persona 11.
  const compras = `${P}.compra_inicio_cohorte()`;
  await db.exec(`UPDATE ${P}.compra_configuracion SET captura_en = now() - interval '40 days' WHERE id`);
  await db.exec(`INSERT INTO ${P}.compra_cobertura (dia) SELECT ${compras} + d FROM generate_series(0, 7) d`);
  for (const [actor, vende] of [[1, 11], [2, 12], [3, 13], [4, 14], [5, 15], [6, 16], [7, 11], [8, 11]]) {
    await db.query(`INSERT INTO ${P}.compra_eventos (actor_id, clave, producto_id, vendedor_id, primero_en, toque_en)
      SELECT $1, gen_random_uuid(), $2, $3, m, m FROM (SELECT ${mediodia(`${compras} + 2`)} AS m) x`, [uid(actor), producto(vende), uid(vende)]);
  }

  await db.exec(`UPDATE ${P}.configuracion SET presencia_habilitada = true, presencia_iniciada = true WHERE id`);
  await db.exec(`UPDATE ${P}.interacciones_configuracion SET captura_en = now() - interval '40 days' WHERE id`);
  await db.exec("UPDATE metricas_privadas.configuracion SET panel = true, inicio = now() - interval '60 days' WHERE id");
  await db.query("INSERT INTO metricas_privadas.piloto_vendedores VALUES ($1)", [uid(11)]);
  await db.exec(`INSERT INTO metricas_privadas.cobertura
    SELECT 'visita', 'todas', date_trunc('week', ${HOY}::timestamp)::date - 14 + d, true FROM generate_series(0, 13) d`);
}

const panel = (rpc) => como(admin, `SELECT public.${rpc} AS valor`);
const filas = async (rpc) => Object.fromEntries((await panel(rpc)).filas.map((f) => [f.accion, `${f.total}/${f.personas}`]));
const deServicio = (sql) => como(null, sql, [], { rol: "service_role" });
const semanal = (semanas) => deServicio(`SELECT jsonb_agg(to_jsonb(m) ORDER BY m.semana) AS valor FROM public.metricas_semanales_externas(${semanas}) m`);
const semanaDeAyer = async () => {
  const lunes = await valor(`SELECT to_char(date_trunc('week', ${AYER}::timestamp), 'YYYY-MM-DD') AS valor`);
  return (await semanal(3)).find((s) => s.semana === lunes);
};
const resumen = () => deServicio("SELECT to_jsonb(r) AS valor FROM public.metricas_resumen_externas() r");
const diaDeAyer = async () => (await como(admin, `SELECT public.obtener_actividad_panel(${AYER}, ${HOY}) AS valor`)).dias[0];
/** Los seis periodos semanales y los seis mensuales que ofrece la gráfica de /admin. */
async function grafica() {
  const periodos = (await db.query(`
    SELECT (date_trunc('week', ${HOY}::timestamp)::date - 7 * n)::text AS inicio, (date_trunc('week', ${HOY}::timestamp)::date - 7 * (n - 1))::text AS fin
      FROM generate_series(1, 6) n
    UNION ALL
    SELECT (date_trunc('month', ${HOY}::timestamp) - n * interval '1 month')::date::text,
      CASE WHEN n = 0 THEN ${HOY} + 1 ELSE (date_trunc('month', ${HOY}::timestamp) - (n - 1) * interval '1 month')::date END::text
      FROM generate_series(0, 5) n`)).rows;
  const salida = {};
  for (const { inicio, fin } of periodos) {
    salida[`${inicio} ${fin}`] = await como(admin, "SELECT public.obtener_actividad_panel($1::date, $2::date) AS valor", [inicio, fin]);
  }
  return salida;
}
const cerrarActivacion = async () => {
  assert.equal(await valor(`SELECT ${P}.activacion_cerrar_cohorte() AS valor`), true);
  return valor(`SELECT concat_ws(' ', estado, activadas, altas) AS valor FROM ${P}.activacion_cohortes`);
};
const cerrarCompras = async () => {
  assert.equal(await valor(`SELECT ${P}.compra_cerrar_cohorte() AS valor`), true);
  return valor(`SELECT tocaron::integer AS valor FROM ${P}.compra_cohortes`);
};
const presente = (n, orden = 1) => como(n, "SELECT public.actualizar_presencia_panel($1, $2, true) AS valor", [uid(800000 + n), orden]);
const reporteDeVenta = async (dias = 30) => {
  const r = await valor("SELECT metricas_privadas.construir($1, $2) AS valor", [uid(11), dias]);
  const fila = r.publicaciones.find((p) => p.id === producto(11));
  return [r.resumen.ventas.valor, r.resumen.unidades.valor, fila.ventas.valor, fila.unidades.valor].join(" ");
};

/** Todo lo que las funciones cambiadas le enseñan a alguien, y lo que dejan sus purgas. */
async function retrato() {
  return apartada(async () => {
    for (const n of [1, 2, 3, 11, 12]) await presente(n);
    const foto = {
      presencia: await panel("obtener_presencia_panel()"),
      grafica: await grafica(),
      activacion: await cerrarActivacion(), activacionPanel: await panel("obtener_activacion_panel()"),
      dias: (await db.query(`SELECT d, ${P}.activacion_revisar_dia(${HOY} - d) AS motivos FROM generate_series(1, 10) d`)).rows,
      compras: await cerrarCompras(), comprasPanel: await panel("obtener_recorrido_compra_panel()"),
      ventas: await panel("obtener_estadisticas_ventas_chat()"), dominio: await panel("obtener_estadisticas_dominio_panel()"),
      respuesta: await panel("obtener_respuesta_consultas_panel()"),
      semanal: await semanal(12), resumen: await resumen(),
      vendedor: await reporteDeVenta(), vendedor7: await reporteDeVenta(7),
      administracion: { ...await panel("obtener_metricas_admin(30)"), corte: null, inicio_cobertura: null },
    };
    for (const purga of ["purgar_presencia", "activacion_purgar", "compra_purgar", "interacciones_purgar"]) await db.exec(`SELECT ${P}.${purga}()`);
    for (const tabla of ["presencia_sesiones", "activacion_primera_publicacion", "activacion_cobertura", "compra_eventos", "compra_cobertura"]) {
      foto[tabla] = await valor(`SELECT count(*)::integer AS valor FROM ${P}.${tabla}`);
    }
    return foto;
  });
}

const FUNCIONES = `SELECT n.nspname || '.' || p.oid::regprocedure::text AS firma, md5(p.prosrc) AS cuerpo, p.prosecdef AS definidor,
    p.provolatile::text AS volatilidad, p.proconfig::text AS ajustes, p.proacl::text AS permisos
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', '${P}', 'metricas_privadas') ORDER BY 1`;
const funciones = async () => new Map((await db.query(FUNCIONES)).rows.map(({ firma, ...resto }) => [firma, resto]));

await crearBase();
await sembrar();
const antes = await retrato();
const funcionesAntes = await funciones();
const trabajosAntes = (await db.query("SELECT * FROM cron.job ORDER BY 1")).rows;
// El armado tiene que dar cifras de verdad, o comparar no probaría nada.
assert.equal(antes.activacion, "disponible 7 12");
assert.equal(antes.compras, 8);
assert.equal(antes.vendedor, "2 2 2 2");

const sql = sinArreglo ? null : await migracion(MIGRACION);
if (!sinArreglo) {
  await caso("no se aplica si una función viva no es la revisada", async () => {
    await db.exec(`CREATE OR REPLACE FUNCTION public.marcar_visto() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS 'SELECT'`);
    await assert.rejects(() => db.exec(sql), /no es el revisado: public\.marcar_visto\(\)/);
  });
  await caso("no se aplica sin la migración 20261221200000", async () => {
    const original = (await migracion("20261202120000_metricas_comportamiento_privadas"))
      .match(/CREATE FUNCTION metricas_privadas\.externa[\s\S]*?\$\$;/)[0].replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION");
    await db.exec(original);
    await assert.rejects(() => db.exec(sql), /no es el revisado: metricas_privadas\.externa\(uuid\)/);
  });
  await db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
}

await caso("sin nadie en la lista no cambia ninguna cifra", async () => {
  await db.exec("ROLLBACK");
  assert.deepEqual(await retrato(), antes);
  await db.exec("BEGIN");
});

// --- Una venta es también de quien vende ---------------------------------
await caso("ventas del chat: si se opuso quien compra, la venta sigue siendo de quien vende", async () => {
  assert.deepEqual(await filas("obtener_estadisticas_ventas_chat()"),
    { solicitadas: "19/18", comprador: "7/7", vendedor: "6/6", completadas: "13/12", canceladas: "6/6" });
  await oponer(1);
  assert.deepEqual(await filas("obtener_estadisticas_ventas_chat()"),
    { solicitadas: "18/17", comprador: "6/6", vendedor: "6/6", completadas: "13/12", canceladas: "5/5" });
});
await caso("ventas del chat: si se opuso quien vende, se va su venta y se queda lo de quien compra", async () => {
  await oponer(11);
  assert.deepEqual(await filas("obtener_estadisticas_ventas_chat()"),
    { solicitadas: "17/17", comprador: "7/7", vendedor: "6/6", completadas: "11/11", canceladas: "6/6" });
});
await caso("ventas del chat: con una cuenta interna, anónima, oculta o sin confirmar en un lado, la venta sigue fuera", async () => {
  await crearPersona(99, "now() - interval '90 days'", { confirmada: false });
  const antesDe = await filas("obtener_estadisticas_ventas_chat()");
  for (const n of [interna, 97, 98, 99]) {
    await vender(n, 12, 12, mediodia(AYER));
    await vender(2, n, 2, mediodia(AYER));
    assert.deepEqual(await filas("obtener_estadisticas_ventas_chat()"), antesDe, `cuenta ${n}`);
  }
});
await caso("el reporte de quien vende conserva sus ventas aunque se oponga quien le compró", async () => {
  await oponer(1);
  assert.equal(await reporteDeVenta(), "2 2 2 2");
  const propio = await como(11, "SELECT public.obtener_metricas_vendedor(30) AS valor");
  assert.equal(propio.resumen.ventas.valor, 2);
  assert.doesNotMatch(JSON.stringify(propio), new RegExp(uid(1)));
});
await caso("en ese reporte, una venta con una cuenta interna sigue sin contar", async () => {
  await vender(interna, 11, 11, mediodia(AYER));
  assert.equal(await reporteDeVenta(), "2 2 2 2");
});

// --- Lo que hace cada persona --------------------------------------------
await caso("resultados del día: se quita lo que hizo quien se opuso, no lo que le hicieron", async () => {
  const cuatro = async () => {
    const f = await filas("obtener_estadisticas_dominio_panel()");
    return [f.solicitudes_creadas, f.ofertas_enviadas, f.mensajes_enviados, f.citas_creadas].join(" ");
  };
  assert.equal(await cuatro(), "6/6 7/7 7/7 6/6");
  await oponer(11);
  assert.equal(await cuatro(), "6/6 6/6 7/7 6/6");
  await db.exec(`DELETE FROM ${P}.interacciones_exclusiones WHERE usuario_id = '${uid(11)}'`);
  await oponer(1);
  assert.equal(await cuatro(), "5/5 7/7 6/6 5/5");
});
await caso("personas activas y visitas del día: sale solo quien se opuso", async () => {
  const { activos, visitas } = await diaDeAyer();
  assert.deepEqual([activos, visitas], [30, 30]);
  await oponer(11);
  const despues = await diaDeAyer();
  // 7, 8, 9, 10, 17 y 18 solo trataron con la 11: siguen contando.
  assert.deepEqual([despues.activos, despues.visitas], [29, 29]);
});
await caso("serie semanal: fuera de personas activas y con visita; cuentas, publicaciones y ventas no cambian", async () => {
  const uno = await semanaDeAyer();
  assert.deepEqual([uno.usuarios_activos, uno.vendedores_activos, uno.compradores_activos, uno.usuarios_con_visita], [30, 13, 17, 30]);
  await oponer(11);
  const dos = await semanaDeAyer();
  assert.deepEqual([dos.usuarios_activos, dos.vendedores_activos, dos.compradores_activos, dos.usuarios_con_visita], [29, 12, 17, 29]);
  const negocio = ({ usuarios_activos, vendedores_activos, compradores_activos, usuarios_con_visita, ...resto }) => resto;
  assert.deepEqual(negocio(dos), negocio(uno));
  assert.equal(dos.ventas_completadas, 13);
});
await caso("resumen: fuera de las visitas de 7 y 30 días y de nada más", async () => {
  const uno = await resumen();
  await oponer(11);
  assert.deepEqual(await resumen(), { ...uno, usuarios_con_visita_7d: uno.usuarios_con_visita_7d - 1, usuarios_con_visita_30d: uno.usuarios_con_visita_30d - 1 });
});
await caso("la portada de /admin lee el resumen con service_role; nadie más puede", async () => {
  assert.equal((await resumen()).ventas_entre_independientes, 13);
  assert.equal((await semanal(4)).length, 4);
  for (const rol of ["anon", "authenticated"]) {
    await assert.rejects(() => como(1, "SELECT count(*) AS valor FROM public.metricas_resumen_externas()", [], { rol }), denegado);
    await assert.rejects(() => como(1, "SELECT count(*) AS valor FROM public.metricas_semanales_externas(4)", [], { rol }), denegado);
  }
});
await caso("respuesta a consultas: si se opuso una de las dos, la conversación queda fuera entera", async () => {
  await db.exec("DELETE FROM messages WHERE true");
  const semana = `(date_trunc('week', (now() AT TIME ZONE 'America/Mexico_City') - interval '1 day') - interval '7 days') AT TIME ZONE 'America/Mexico_City'`;
  for (let i = 1; i <= 6; i++) {
    await escribir(i, 10 + i, i, `${semana} + interval '1 hour'`);
    await escribir(i, 10 + i, 10 + i, `${semana} + interval '2 hours'`);
  }
  const cifra = async () => { const r = await panel("obtener_respuesta_consultas_panel()"); return `${r.consultas}/${r.respondidas}`; };
  assert.equal(await cifra(), "6/6");
  await oponer(11);
  assert.equal(await cifra(), "5/5");
});

// --- Presencia -----------------------------------------------------------
await caso("presencia: no se anota ni se cuenta a quien se opuso, y la app sigue sin error", async () => {
  assert.equal(await presente(1), true);
  assert.equal(await presente(2), true);
  assert.equal((await panel("obtener_presencia_panel()")).total, 2);
  await oponer(1);
  assert.equal((await panel("obtener_presencia_panel()")).total, 1);
  assert.equal(await presente(1, 2), false);
  assert.equal(await como(1, "SELECT public.registrar_presencia_panel() AS valor"), false);
  assert.equal(await como(2, "SELECT public.registrar_presencia_panel() AS valor"), true);
  assert.equal(await presente(2, 2), true);
  await db.exec(`SELECT ${P}.purgar_presencia()`);
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM ${P}.presencia_sesiones WHERE user_id = '${uid(1)}'`), 0);
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM ${P}.presencia_sesiones WHERE user_id = '${uid(2)}'`), 1);
});
await caso("presencia: la señal anterior también se borra", async () => {
  await como(1, "SELECT public.registrar_presencia_panel() AS valor");
  await como(2, "SELECT public.registrar_presencia_panel() AS valor");
  await oponer(1);
  assert.equal((await panel("obtener_presencia_panel()")).total, 1);
  await db.exec(`SELECT ${P}.purgar_presencia()`);
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM ${P}.presencia`), 1);
});

// --- Activación ----------------------------------------------------------
await caso("activación: quien se opuso no es un alta ni una activación", async () => {
  await oponer(41);
  assert.equal(await cerrarActivacion(), "disponible 6 11");
});
await caso("activación: haberle escrito a quien se opuso sí activa a quien escribió", async () => {
  await oponer(11);
  assert.equal(await cerrarActivacion(), "disponible 7 12");
});
await caso("activación: un corte ya cerrado no se recalcula", async () => {
  assert.equal(await cerrarActivacion(), "disponible 7 12");
  await oponer(41);
  assert.equal(await cerrarActivacion(), "disponible 7 12");
});
await caso("la guía para retirar un corte lo quita del panel, y la tarea no lo vuelve a cerrar", async () => {
  const enPanel = async () => { const r = await panel("obtener_activacion_panel()"); return [r.estado, r.activadas, r.altas]; };
  await cerrarActivacion();
  assert.deepEqual(await enPanel(), ["disponible", 7, 12]);
  const guia = (await leer("../docs/ESTADISTICAS-ADMIN-ACCIONES.md")).match(/```sql\n(UPDATE actividad_panel_privada\.activacion_cohortes[\s\S]*?;)\n```/)?.[1];
  assert.ok(guia, "la guía no trae el bloque para retirar un corte");
  const inicio = await valor(`SELECT ${P}.activacion_inicio_cohorte()::text AS valor`);
  await db.exec(guia.replace("2026-12-21", inicio));
  await db.exec(`SELECT ${P}.activacion_cerrar_cohorte()`);
  assert.deepEqual(await enPanel(), ["cobertura_parcial", undefined, undefined]);
});
await caso("activación: no anota su primera publicación y el día se certifica igual", async () => {
  await crearPersona(60, "now() - interval '2 days'");
  await crearPersona(61, "now() - interval '2 days'");
  await oponer(60);
  const publicar = (n) => db.query(`INSERT INTO products_services (creador_id, created_at) VALUES ($1, ${mediodia(AYER)})`, [uid(n)]);
  await publicar(60);
  await publicar(61);
  const anotadas = await valor(`SELECT array_agg(right(usuario_id::text, 2) ORDER BY 1) AS valor FROM ${P}.activacion_primera_publicacion
    WHERE usuario_id IN ('${uid(60)}', '${uid(61)}')`);
  assert.deepEqual(anotadas, ["61"]);
  assert.deepEqual(await valor(`SELECT ${P}.activacion_revisar_dia(${AYER}) AS valor`), []);
  // A quien no se opuso y quedó sin anotar se le sigue echando en falta.
  await db.exec(`DELETE FROM ${P}.activacion_primera_publicacion WHERE usuario_id = '${uid(61)}'`);
  assert.deepEqual(await valor(`SELECT ${P}.activacion_revisar_dia(${AYER}) AS valor`), ["publicaciones_sin_registro"]);
});
await caso("activación: la purga borra lo ya anotado de quien se opuso", async () => {
  await oponer(41);
  await db.exec(`SELECT ${P}.activacion_purgar()`);
  assert.deepEqual(await valor(`SELECT array_agg(right(usuario_id::text, 2) ORDER BY 1) AS valor FROM ${P}.activacion_primera_publicacion`), ["42", "43"]);
});

// --- Compras -------------------------------------------------------------
await caso("compras: fuera del recorrido, compre o venda", async () => {
  await oponer(1);
  assert.equal(await cerrarCompras(), 7);
});
await caso("compras: fuera también lo que se tocó de su tienda", async () => {
  await oponer(11);
  assert.equal(await cerrarCompras(), 5);
});
const tocar = (n, vende, clave = uid(960000 + n * 100 + vende)) =>
  como(n, "SELECT public.registrar_toque_compra_panel($1, $2) AS valor", [clave, producto(vende)]);
/** Lo anotado después de sembrar, como «compra-vende». */
const anotadas = () => valor(`SELECT coalesce(array_agg(x ORDER BY x), '{}') AS valor FROM (SELECT DISTINCT
  right(actor_id::text, 2) || '-' || right(vendedor_id::text, 2) AS x FROM ${P}.compra_eventos WHERE primero_en > now() - interval '1 hour') e`);
await caso("compras: no se anota nada nuevo y se borra lo anotado, de los dos lados", async () => {
  await oponer(1, 11);
  assert.equal(await tocar(1, 12), false);
  await tocar(2, 11);
  await tocar(2, 12);
  assert.deepEqual(await anotadas(), ["02-12"]);
  await db.exec(`SELECT ${P}.compra_purgar()`);
  assert.deepEqual(await valor(`SELECT array_agg(DISTINCT right(actor_id::text, 1)) AS valor FROM ${P}.compra_eventos`), ["2", "3", "4", "5", "6"]);
});
/** Una persona por cada motivo para no anotar, con su publicación; la 12 sí se anota. */
async function vendedoresDeTodoTipo() {
  await crearPersona(99, "now() - interval '90 days'", { confirmada: false });
  for (const n of [interna, 98, 99]) {
    await db.query("INSERT INTO products_services (id, creador_id, created_at) VALUES ($1, $2, now() - interval '60 days')", [producto(n), uid(n)]);
  }
  await db.query("INSERT INTO user_blocks VALUES ($1, $2)", [uid(13), uid(2)]);
  await db.query("UPDATE products_services SET estatus = 'pausado' WHERE id = $1", [producto(14)]);
  await oponer(11);
  return [12, 11, 13, 14, interna, 98, 99];
}
await caso("compras: lo que contesta el toque no le dice a quien compra nada de quien vende", async () => {
  const todos = await vendedoresDeTodoTipo();
  for (const vende of todos) assert.equal(await tocar(2, vende), true, `vende ${vende}`);
  for (const vende of todos) assert.equal(await tocar(2, vende), true, `vende ${vende}, otra vez`);
  assert.deepEqual(await anotadas(), ["02-12"]);
  // Tampoco con la clave de otro toque o de otra solicitud, ni pasado el tope del día.
  await crearChat(2, 16, "now()");
  await db.query("INSERT INTO messages (chat_id, autor_id, message_type, clave_idempotencia, publicacion_id) VALUES ($1, $2, 'purchase_intent', $3, $4)",
    [chat(2, 16), uid(2), uid(960299), producto(16)]);
  for (const clave of [uid(960212), uid(960299)]) {
    for (const vende of [11, 15]) assert.equal(await tocar(2, vende, clave), true, `vende ${vende}, con la clave de otra`);
  }
  await db.query(`INSERT INTO ${P}.compra_eventos (actor_id, clave, producto_id, vendedor_id, primero_en, toque_en)
    SELECT $1, gen_random_uuid(), $2, $3, now(), now() FROM generate_series(1, 120)`, [uid(2), producto(12), uid(12)]);
  for (const vende of [11, 15]) assert.equal(await tocar(2, vende), true, `vende ${vende}, pasado el tope`);
  assert.deepEqual(await anotadas(), ["02-12"]);
  // De sí misma sí: quien se opuso, quien no se mide y quien manda algo incompleto.
  for (const n of [11, interna]) assert.equal(await tocar(n, 12), false);
  assert.equal(await tocar(2, 12, null), false);
});
await caso("compras: lo que contesta la apertura del chat tampoco", async () => {
  const todos = [...await vendedoresDeTodoTipo(), 15];
  // La clave que usará la 15 ya es de un toque a otra publicación.
  await tocar(2, 16, uid(970015));
  const abrir = (vende) => como(2, "SELECT public.registrar_chat_compra_panel($1, $2) AS valor", [uid(970000 + vende), chat(2, vende)]);
  for (const vende of todos) {
    await crearChat(2, vende, "now()");
    await db.query(`INSERT INTO messages (chat_id, autor_id, message_type, clave_idempotencia, publicacion_id, intent_snapshot)
      VALUES ($1, $2, 'purchase_intent', $3, $4, jsonb_build_object('productId', $4::uuid, 'sellerId', $5::uuid, 'buyerId', $2::uuid))`,
    [chat(2, vende), uid(2), uid(970000 + vende), producto(vende), uid(vende)]);
  }
  for (const vende of todos) assert.equal(await abrir(vende), true, `vende ${vende}`);
  assert.deepEqual(await anotadas(), ["02-12", "02-14", "02-16"]);
  assert.equal(await como(11, "SELECT public.registrar_chat_compra_panel($1, $2) AS valor", [uid(970011), chat(2, 11)]), false);
});

// --- Interacciones -------------------------------------------------------
await caso("interacciones: la purga borra sus eventos y su autorización sin esperar 21 días", async () => {
  for (const n of [1, 2]) {
    assert.equal(await como(n, "SELECT public.registrar_interaccion_panel($1, gen_random_uuid(), 'inicio:ir_solicitudes', NULL) AS valor", [uid(100)]), true);
    await db.query(`INSERT INTO ${P}.interacciones_autorizaciones VALUES ($1, now() - interval '1 day', now() + interval '1 day')`, [uid(n)]);
  }
  await oponer(1);
  await db.exec(`SELECT ${P}.interacciones_purgar()`);
  assert.deepEqual(await valor(`SELECT array_agg(right(actor_id::text, 1)) AS valor FROM ${P}.interacciones_eventos`), ["2"]);
  assert.deepEqual(await valor(`SELECT array_agg(right(usuario_id::text, 1)) AS valor FROM ${P}.interacciones_autorizaciones`), ["2"]);
});

// --- Visitas diarias -----------------------------------------------------
const visitasDeHoy = (n) => valor(`SELECT count(*)::integer AS valor FROM actividad_diaria WHERE user_id = '${uid(n)}' AND dia = ${HOY}`);
await caso("marcar_visto no guarda la visita de quien se opuso", async () => {
  await oponer(1);
  await como(1, "SELECT public.marcar_visto() AS valor");
  await como(2, "SELECT public.marcar_visto() AS valor");
  await como(2, "SELECT public.marcar_visto() AS valor");
  assert.deepEqual([await visitasDeHoy(1), await visitasDeHoy(2)], [0, 1]);
});
await caso("la purga borra las visitas de quien se opuso, también las recientes", async () => {
  await oponer(1);
  await db.exec(`SELECT ${P}.visitas_purgar()`);
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM actividad_diaria WHERE user_id = '${uid(1)}'`), 0);
  assert.equal((await diaDeAyer()).visitas, 29);
});
await caso("ninguna visita pasa de 45 días y la gráfica y la serie semanal no pierden nada", async () => {
  const graficaAntes = await grafica();
  const semanalAntes = await semanal(12);
  const resumenAntes = await resumen();
  await db.exec(`SELECT ${P}.visitas_purgar()`);
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM actividad_diaria WHERE dia <= ${HOY} - 45`), 0);
  assert.equal(await valor(`SELECT (count(DISTINCT dia) = 38)::text AS valor FROM actividad_diaria WHERE dia >= ${HOY} - 38`), "true");
  assert.deepEqual(await grafica(), graficaAntes);
  assert.deepEqual(await semanal(12), semanalAntes);
  assert.deepEqual(await resumen(), resumenAntes);
  const totales = `SELECT jsonb_agg(to_jsonb(t) ORDER BY t.dias, t.desde) AS valor FROM ${P}.visitas_totales t`;
  const guardados = await valor(totales);
  assert.ok(guardados.length > 0);
  await db.exec(`SELECT ${P}.visitas_purgar()`);
  assert.deepEqual(await valor(totales), guardados);
});
await caso("la purga guarda el total de cada día y de cada semana antes de borrar, sin cuentas internas", async () => {
  // La función, con el reloj puesto en cada día de una semana, a las 23:00 de Ciudad de México.
  const cuerpo = await valor(`SELECT pg_get_functiondef('${P}.visitas_purgar()'::regprocedure) AS valor`);
  assert.match(cuerpo, /statement_timestamp\(\)/);
  for (let i = 0; i < 8; i++) {
    const hoy = `(DATE '2027-03-01' + ${i})`;
    await db.exec(`SAVEPOINT dia; DELETE FROM actividad_diaria WHERE true; DELETE FROM ${P}.visitas_totales WHERE true;
      INSERT INTO actividad_diaria (user_id, dia) SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, ${hoy} - d
        FROM generate_series(1, 60) d CROSS JOIN LATERAL generate_series(1, 5 + d % 9) n;
      INSERT INTO actividad_diaria (user_id, dia) SELECT '${uid(interna)}', ${hoy} - d FROM generate_series(1, 60) d;
      CREATE TEMP TABLE completas AS SELECT * FROM actividad_diaria;
      ${cuerpo.replaceAll("statement_timestamp()", `((${hoy}::timestamp + interval '23 hours') AT TIME ZONE 'America/Mexico_City')`)};
      SELECT ${P}.visitas_purgar();`);
    const limites = (await db.query(`SELECT ${hoy} - max(c.dia) FILTER (WHERE a.dia IS NULL) AS mas_nueva_borrada,
        ${hoy} - min(a.dia) AS mas_vieja_viva, extract(isodow FROM min(a.dia))::integer AS empieza_en
      FROM completas c LEFT JOIN actividad_diaria a USING (user_id, dia)`)).rows[0];
    // Se borra por semanas completas: cada fila vive entre 39 y 45 días.
    assert.ok(limites.mas_nueva_borrada >= 39 && limites.mas_vieja_viva <= 44, `${i}: ${JSON.stringify(limites)}`);
    assert.equal(limites.empieza_en, 1);
    const distintos = await valor(`SELECT count(*)::integer AS valor FROM (
        SELECT c.dia AS desde, 1 AS dias, count(DISTINCT c.user_id) AS personas FROM completas c
          WHERE c.user_id <> '${uid(interna)}' AND c.dia < (SELECT min(dia) FROM actividad_diaria) GROUP BY 1
        UNION ALL
        SELECT date_trunc('week', c.dia)::date, 7, count(DISTINCT c.user_id) FROM completas c
          WHERE c.user_id <> '${uid(interna)}' AND c.dia < (SELECT min(dia) FROM actividad_diaria) GROUP BY 1
      ) esperado FULL JOIN ${P}.visitas_totales t USING (desde, dias)
      WHERE esperado.personas IS DISTINCT FROM t.personas`);
    assert.equal(distintos, 0, `totales del día ${i}`);
    await db.exec("ROLLBACK TO SAVEPOINT dia; RELEASE SAVEPOINT dia");
  }
});
await caso("un total ya guardado no se vuelve a escribir aunque reaparezcan filas de ese día", async () => {
  await db.exec(`SELECT ${P}.visitas_purgar()`);
  const viejo = `(date_trunc('week', ${HOY}::timestamp)::date - 56)`;
  const guardado = await valor(`SELECT personas AS valor FROM ${P}.visitas_totales WHERE dias = 1 AND desde = ${viejo}`);
  await db.exec(`INSERT INTO actividad_diaria (user_id, dia) VALUES ('${uid(40)}', ${viejo})`);
  const leido = await como(admin, `SELECT public.obtener_actividad_panel(${viejo}, ${viejo} + 1) AS valor`);
  assert.equal(leido.dias[0].visitas, guardado);
  await db.exec(`SELECT ${P}.visitas_purgar()`);
  assert.equal(await valor(`SELECT personas AS valor FROM ${P}.visitas_totales WHERE dias = 1 AND desde = ${viejo}`), guardado);
});
await caso("un día sin una sola visita sigue sin cifra, no en cero", async () => {
  await db.exec(`DELETE FROM actividad_diaria WHERE dia = ${HOY} - 50`);
  await db.exec(`SELECT ${P}.visitas_purgar()`);
  const dia = (await como(admin, `SELECT public.obtener_actividad_panel(${HOY} - 50, ${HOY} - 49) AS valor`)).dias[0];
  assert.deepEqual([dia.activos, dia.visitas], [null, null]);
});

// --- Grupos chicos -------------------------------------------------------
const visitasDeAdministracion = async () => (await panel("obtener_metricas_admin(7)")).visitas_autenticadas;
const visitarSemana = () => db.exec(`INSERT INTO actividad_diaria (user_id, dia)
  SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, date_trunc('week', ${HOY}::timestamp)::date - 13
  FROM generate_series(1, 49) n ON CONFLICT DO NOTHING`);
await caso("reporte de administración: con 49 de 54 cuentas, la cifra se enseña", async () => {
  await visitarSemana();
  assert.deepEqual(await visitasDeAdministracion(), { estado: "completo", valor: 49 });
});
await caso("reporte de administración: si solo 4 no visitaron, la cifra se tapa aunque una más se haya opuesto", async () => {
  await visitarSemana();
  await oponer(50);
  assert.deepEqual(await visitasDeAdministracion(), { estado: "muestra_insuficiente" });
});

// --- El rechazo de una solicitud no depende de la estadística -------------
async function rechazar(mensaje, compra, vende) {
  await crearChat(compra, vende, "now()");
  await db.query("INSERT INTO messages (id, chat_id, autor_id, message_type, intent_status) VALUES ($1, $2, $3, 'purchase_intent', 'pending')",
    [uid(mensaje), chat(compra, vende), uid(compra)]);
  await db.query("UPDATE messages SET intent_status = 'rejected' WHERE id = $1", [uid(mensaje)]);
}
const horasAnotadas = () => valor(`SELECT coalesce(array_agg(right(mensaje_id::text, 1) ORDER BY 1), '{}') AS valor FROM ${P}.solicitudes_rechazadas`);
await caso("si no se puede anotar la hora, el rechazo se guarda igual y queda un aviso", async () => {
  await crearChat(1, 12, "now()");
  await db.query("INSERT INTO messages (id, chat_id, autor_id, message_type, intent_status) VALUES ($1, $2, $3, 'purchase_intent', 'pending')",
    [uid(900001), chat(1, 12), uid(1)]);
  await db.exec(`ALTER TABLE ${P}.solicitudes_rechazadas ADD CONSTRAINT imposible CHECK (rechazada_en IS NULL)`);
  const avisos = [];
  await db.query("UPDATE messages SET intent_status = 'rejected' WHERE id = $1", [uid(900001)], { onNotice: (n) => avisos.push(`${n.severity} ${n.message}`) });
  assert.equal(await valor("SELECT intent_status AS valor FROM messages WHERE id = $1", [uid(900001)]), "rejected");
  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /^WARNING .*23514/);
});
await caso("sin fallo, el rechazo anota su hora una sola vez y sin avisos", async () => {
  await crearChat(1, 12, "now()");
  await db.query("INSERT INTO messages (id, chat_id, autor_id, message_type, intent_status) VALUES ($1, $2, $3, 'purchase_intent', 'pending')",
    [uid(900001), chat(1, 12), uid(1)]);
  const avisos = [];
  for (const estado of ["rejected", "pending", "rejected"]) {
    await db.query("UPDATE messages SET intent_status = $2 WHERE id = $1", [uid(900001), estado], { onNotice: (n) => avisos.push(n.message) });
  }
  assert.equal(await valor(`SELECT count(*)::integer AS valor FROM ${P}.solicitudes_rechazadas WHERE mensaje_id = '${uid(900001)}'`), 1);
  assert.deepEqual(avisos, []);
});
await caso("la hora del rechazo no se anota si se opuso una de las dos personas, y el rechazo se guarda", async () => {
  await rechazar(900001, 1, 12);
  await rechazar(900002, 2, 13);
  await rechazar(900003, 3, 14);
  assert.deepEqual(await horasAnotadas(), ["1", "2", "3"]);
  await oponer(1, 13);
  await db.exec(`SELECT ${P}.interacciones_purgar()`);
  assert.deepEqual(await horasAnotadas(), ["3"]);
  await rechazar(900004, 1, 14);
  await rechazar(900005, 3, 13);
  await rechazar(900006, 4, 14);
  assert.deepEqual(await horasAnotadas(), ["3", "6"]);
  assert.equal(await valor("SELECT count(*)::integer AS valor FROM messages WHERE intent_status = 'rejected'"), 6);
});
await caso("la hora del rechazo caduca a los 21 días y no antes", async () => {
  await rechazar(900001, 1, 12);
  await rechazar(900002, 2, 13);
  await db.exec(`UPDATE ${P}.solicitudes_rechazadas SET rechazada_en = now() - interval '21 days 1 minute' WHERE mensaje_id = '${uid(900001)}';
    UPDATE ${P}.solicitudes_rechazadas SET rechazada_en = now() - interval '20 days 23 hours' WHERE mensaje_id = '${uid(900002)}';
    SELECT ${P}.interacciones_purgar();`);
  assert.deepEqual(await horasAnotadas(), ["2"]);
});

// --- Atender una oposición, permisos y reversión --------------------------
const RASTRO = [
  `${P}.presencia WHERE user_id`, `${P}.presencia_sesiones WHERE user_id`, "public.actividad_diaria WHERE user_id",
  `${P}.activacion_primera_publicacion WHERE usuario_id`, `${P}.compra_eventos WHERE actor_id`, `${P}.compra_eventos WHERE vendedor_id`,
  `${P}.interacciones_eventos WHERE actor_id`, `${P}.interacciones_autorizaciones WHERE usuario_id`,
  "metricas_privadas.piloto_vendedores WHERE vendedor_id",
  `${P}.solicitudes_rechazadas z JOIN messages m ON m.id = z.mensaje_id JOIN chats c ON c.id = m.chat_id WHERE c.vendedor_id`,
];
await caso("la guía para atender una oposición no deja nada guardado de esa persona", async () => {
  const guia = (await leer("../docs/ESTADISTICAS-ADMIN-ACCIONES.md")).match(/```sql\n(BEGIN;\nINSERT INTO actividad_panel_privada\.interacciones_exclusiones[\s\S]*?COMMIT;)\n```/)?.[1];
  assert.ok(guia, "la guía no trae el bloque para atender una oposición");
  await presente(11);
  await rechazar(900001, 2, 11);
  await como(11, "SELECT public.registrar_presencia_panel() AS valor");
  await como(11, "SELECT public.registrar_interaccion_panel($1, gen_random_uuid(), 'inicio:ir_solicitudes', NULL) AS valor", [uid(100)]);
  await db.exec(`INSERT INTO ${P}.interacciones_autorizaciones VALUES ('${uid(11)}', now() - interval '1 day', now() + interval '1 day');
    INSERT INTO ${P}.activacion_primera_publicacion VALUES ('${uid(11)}', now());
    INSERT INTO ${P}.compra_eventos (actor_id, clave, producto_id, vendedor_id, primero_en, toque_en)
      VALUES ('${uid(11)}', gen_random_uuid(), '${producto(12)}', '${uid(12)}', now(), now());`);
  const quedan = async () => {
    const salida = [];
    for (const donde of RASTRO) if (await valor(`SELECT count(*)::integer AS valor FROM ${donde} = '${uid(11)}'`)) salida.push(donde);
    return salida;
  };
  assert.deepEqual(await quedan(), RASTRO);
  await db.exec(sinTransaccion(guia).replace("<uuid>", uid(11)));
  assert.deepEqual(await quedan(), []);
});

if (!sinArreglo) {
  await caso("lo nuevo no lo alcanza ningún rol de la app, y nadie gana ni pierde permisos", async () => {
    for (const rol of ["anon", "authenticated", "service_role"]) {
      assert.equal(await valor(`SELECT has_schema_privilege('${rol}', '${P}', 'USAGE')
        OR has_table_privilege('${rol}', '${P}.cuentas_reales', 'SELECT') OR has_table_privilege('${rol}', '${P}.visitas_totales', 'SELECT')
        OR has_function_privilege('${rol}', '${P}.visitas_purgar()', 'EXECUTE') AS valor`), false, rol);
    }
    assert.equal(await valor(`SELECT relrowsecurity AS valor FROM pg_class WHERE oid = '${P}.visitas_totales'::regclass`), true);
    const ahora = await funciones();
    const distintas = [...ahora].filter(([firma, f]) => {
      const { cuerpo: _a, ...uno } = funcionesAntes.get(firma) ?? {};
      const { cuerpo: _b, ...dos } = f;
      return JSON.stringify(uno) !== JSON.stringify(dos);
    }).map(([firma]) => firma);
    assert.deepEqual(distintas.sort(), [`${P}.${P}.visitas_purgar()`,
      "public.metricas_resumen_externas()", "public.metricas_semanales_externas(integer)"].sort());
    for (const firma of ["public.metricas_resumen_externas()", "public.metricas_semanales_externas(integer)"]) {
      assert.deepEqual({ ...ahora.get(firma), cuerpo: null }, { ...funcionesAntes.get(firma), cuerpo: null, definidor: true });
    }
  });
  await caso("la purga de visitas corre cada hora, en un minuto que nadie usa", async () => {
    const nuevos = (await db.query("SELECT * FROM cron.job ORDER BY 1")).rows.filter((j) => !trabajosAntes.some((a) => a.jobname === j.jobname));
    assert.deepEqual(nuevos, [{ jobname: "vicino-purgar-visitas-diarias", schedule: "27 * * * *", command: `SELECT ${P}.visitas_purgar()` }]);
    const usados = trabajosAntes.map((j) => j.schedule.split(" ")[0]);
    assert.ok(usados.length > 0 && !usados.includes("27"), usados.join());
  });
  await caso("la reversión devuelve cada función, conserva los totales y deja volver a aplicar", async () => {
    await db.exec(`SELECT ${P}.visitas_purgar()`);
    const totales = await valor(`SELECT count(*)::integer AS valor FROM ${P}.visitas_totales`);
    await db.exec(sinTransaccion(await leer(`../docs/rollback/${MIGRACION}_rollback.sql`)));
    assert.deepEqual([...await funciones()], [...funcionesAntes]);
    assert.deepEqual((await db.query("SELECT * FROM cron.job ORDER BY 1")).rows, trabajosAntes);
    assert.equal(await valor(`SELECT to_regclass('${P}.cuentas_reales') IS NULL AS valor`), true);
    assert.equal(await valor(`SELECT count(*)::integer AS valor FROM ${P}.visitas_totales`), totales);
    await db.exec(sql);
    assert.equal(await valor(`SELECT count(*)::integer AS valor FROM ${P}.visitas_totales`), totales);
    assert.equal((await resumen()).ventas_entre_independientes, 13);
  });
}

console.log(`\n${pasaron} pasaron, ${fallidos.length} fallaron`);
await db.close();
if (fallidos.length > 0) {
  console.log(fallidos.map((nombre) => `  - ${nombre}`).join("\n"));
  process.exit(1);
}
