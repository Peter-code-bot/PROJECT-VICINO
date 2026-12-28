// Certificación automática de los días de Activación (20261221210000).
// Carga las migraciones reales en PGlite y ejecuta el texto que se programa en
// pg_cron, no una copia. Correr: node scripts/test-activacion-certificacion-sql.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { diaYHora } from "../apps/web/lib/citas/dia-y-hora.ts";

const db = new PGlite();
const cuenta = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin = cuenta(90);
const zona = "America/Mexico_City";
const privada = "actividad_panel_privada";
const nombre = "20261221210000_activacion_certificar_dias";
const tarea = "vicino-certificar-activacion-panel";
const frase = "20261231002500_aviso_de_cita_y_recordatorio_de_cliente";
const AVISO = 'Agendé una cita para "Corte 20% \\ «fino»" el 24/12 a las 10:30 AM.';
const AVISO_DE_ANTES = 'Agende una cita para "Corte 20% \\ «fino»" el 24/12 a las 10:30.';

async function leer(ruta) {
  return readFile(new URL(ruta, import.meta.url), "utf8");
}
async function valor(sql, params = []) {
  return (await db.query(sql, params)).rows[0]?.valor;
}
/** Corre un caso y lo deshace, para que ninguno contamine al siguiente. */
async function aislado(caso) {
  await db.exec("BEGIN");
  try {
    await caso();
  } finally {
    await db.exec("ROLLBACK");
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
    CREATE TABLE auth.users (id uuid PRIMARY KEY, created_at timestamptz, email_confirmed_at timestamptz,
      phone_confirmed_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false);
    CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE, is_hidden boolean NOT NULL);
    CREATE TABLE user_roles (user_id uuid REFERENCES auth.users ON DELETE CASCADE, role text);
    CREATE TABLE cuentas_internas (user_id uuid PRIMARY KEY);
    CREATE TABLE actividad_diaria (user_id uuid, dia date, PRIMARY KEY (user_id, dia));
    CREATE TABLE products_services (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creador_id uuid REFERENCES profiles ON DELETE CASCADE,
      estatus text, created_at timestamptz DEFAULT now(), is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid);
    CREATE TABLE messages (chat_id uuid, autor_id uuid, texto text, message_type text NOT NULL DEFAULT 'user_text',
      created_at timestamptz, is_hidden boolean NOT NULL DEFAULT false, intent_snapshot jsonb);
    CREATE TABLE appointments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id uuid,
      appointment_date date, appointment_start time, created_at timestamptz);
    CREATE TABLE purchase_requests (id uuid PRIMARY KEY, buyer_id uuid, created_at timestamptz);
    CREATE TABLE request_responses (request_id uuid, seller_id uuid, created_at timestamptz);
    CREATE TABLE favorites (usuario_id uuid, producto_id uuid, created_at timestamptz);
    CREATE TABLE store_follows (follower_id uuid, store_id uuid, created_at timestamptz);
    CREATE TABLE sale_confirmations (buyer_id uuid, seller_id uuid, buyer_confirmed_at timestamptz, seller_confirmed_at timestamptz);
    CREATE TABLE reviews (reviewer_id uuid, reviewed_id uuid, created_at timestamptz);
    CREATE TABLE community_posts (author_id uuid, created_at timestamptz);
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
  `);
  for (const previa of ["20261214190000_actividad_panel_admin", "20261214220000_acceso_metricas_panel_admin",
    "20261215120000_activacion_panel_admin"]) {
    await db.exec(await leer(`../supabase/migrations/${previa}.sql`));
  }
  const cuerpoRpc = "SELECT prosrc AS valor FROM pg_proc WHERE oid = 'public.obtener_activacion_panel()'::regprocedure";
  const cuerpoOriginal = await valor(cuerpoRpc);
  await db.exec(await leer(`../supabase/migrations/${nombre}.sql`));
  // La revisión del día, como la dejaron las dos migraciones que la cambiaron después. La segunda trae también el
  // teléfono: aquí basta con que su tabla y su función existan (scripts/test-avisos-al-telefono-sql.ts lo prueba).
  await db.exec(`CREATE TABLE ${privada}.interacciones_exclusiones (usuario_id uuid PRIMARY KEY);
    CREATE TABLE notifications (tipo text);
    CREATE FUNCTION call_send_push_on_notification() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';`);
  const oposicion = (await leer("../supabase/migrations/20261222150000_oposicion_en_estadisticas.sql")).replaceAll("\r\n", "\n");
  await db.exec(oposicion.match(/CREATE OR REPLACE FUNCTION actividad_panel_privada\.activacion_revisar_dia[\s\S]*?\n\$\$;/)[0]);
  const cuerpoRevision = `SELECT prosrc AS valor FROM pg_proc WHERE oid = '${privada}.activacion_revisar_dia(date)'::regprocedure`;
  const revisionDeAntes = await valor(cuerpoRevision);
  const eventos = await leer("../supabase/migrations/20261229000200_recordatorios_de_eventos.sql");
  await db.exec(eventos.match(/CREATE OR REPLACE TRIGGER push_on_notification_pgnet[^;]*;/)[0]);
  // Dos veces: la segunda no cambia nada.
  for (let i = 0; i < 2; i++) await db.exec(await leer(`../supabase/migrations/${frase}.sql`));

  const alta = async (n, momento, { perfil = true, anonima = false } = {}) => {
    await db.query(`INSERT INTO auth.users (id, created_at, email_confirmed_at, is_anonymous) SELECT $1, ${momento}, now(), $2`,
      [cuenta(n), anonima]);
    if (perfil) await db.query("INSERT INTO profiles VALUES ($1, false)", [cuenta(n)]);
  };
  await alta(90, "now() - interval '90 days'");
  await db.query("INSERT INTO user_roles VALUES ($1, 'admin')", [admin]);

  const hoy = `(now() AT TIME ZONE '${zona}')::date`;
  const inicio = await valor(`SELECT ${privada}.activacion_inicio_cohorte()::text AS valor`);
  const ayer = await valor(`SELECT (${hoy} - 1)::text AS valor`);
  const transcurridos = await valor(`SELECT ${hoy} - DATE '${inicio}' AS valor`);
  const dia = async (n) => valor(`SELECT (DATE '${inicio}' + ${n})::text AS valor`);
  const hora = (n, h) => `((DATE '${inicio}' + ${n})::timestamp + time '${h}') AT TIME ZONE '${zona}'`;
  const orden = await valor("SELECT command AS valor FROM cron.job WHERE jobname = $1", [tarea]);
  const correr = () => db.exec(orden);
  const certificados = async () => (await db.query(`SELECT dia::text FROM ${privada}.activacion_cobertura ORDER BY dia`)).rows
    .map((fila) => fila.dia);
  const cohortes = () => valor(`SELECT count(*)::integer AS valor FROM ${privada}.activacion_cohortes`);
  const revisar = (fecha) => valor(`SELECT ${privada}.activacion_revisar_dia($1::date) AS valor`, [fecha]);
  const panel = async (actor = admin) => {
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: actor, aal: "aal2" })]);
    return valor("SELECT public.obtener_activacion_panel() AS valor");
  };
  const mensaje = (momento, texto, { quien = admin, marca = false, tipo = "user_text", oculto = false } = {}) => db.query(`
    INSERT INTO messages (autor_id, texto, created_at, es_aviso_automatico, message_type, is_hidden)
    SELECT $1, $2, ${momento}, $3, $4, $5
  `, [quien, texto, marca, tipo, oculto]);
  // La cita del aviso: el 24 de diciembre a las 10:30.
  const cita = (momento, { quien = admin, fecha = "2026-12-24", inicia = "10:30" } = {}) => db.query(`
    INSERT INTO appointments (buyer_id, appointment_date, appointment_start, created_at)
    SELECT $1, $2::date, $3::time, ${momento}`, [quien, fecha, inicia]);

  // 1. Se programa cada hora y nadie más puede ejecutar las funciones internas.
  assert.equal(await valor("SELECT schedule AS valor FROM cron.job WHERE jobname = $1", [tarea]), "37 * * * *");
  for (const funcion of ["activacion_revisar_dia(date)", "activacion_dias_pendientes()", "activacion_certificar_dias()",
    "activacion_estado_certificacion()"]) {
    for (const rol of ["anon", "authenticated", "service_role"]) {
      assert.equal(await valor("SELECT has_function_privilege($1, $2, 'EXECUTE') AS valor", [rol, `${privada}.${funcion}`]), false);
    }
  }
  assert.equal(await valor("SELECT has_function_privilege('anon', 'public.obtener_activacion_panel()', 'EXECUTE') AS valor"), false);
  assert.equal(await valor("SELECT has_function_privilege('authenticated', 'public.obtener_activacion_panel()', 'EXECUTE') AS valor"), true);
  await alta(91, "now() - interval '90 days'");
  await alta(92, "now() - interval '90 days'");
  await db.query("INSERT INTO user_roles VALUES ($1, 'moderator')", [cuenta(92)]);
  for (const ajena of [cuenta(91), cuenta(92), null]) {
    await assert.rejects(() => panel(ajena), (error) => error.code === "42501");
  }

  // 2. Con la captura apagada no certifica, no cierra y no reporta nada pendiente.
  await correr();
  assert.deepEqual(await certificados(), []);
  assert.equal(await cohortes(), 0);
  assert.equal("certificacion" in await panel(), false);

  // Solo la prueba mueve el inicio de captura para simular semanas transcurridas.
  await db.exec(`UPDATE ${privada}.activacion_configuracion SET captura_en = ${hora(0, "00:00")} - interval '1 hour'`);
  const todos = await Promise.all(Array.from({ length: transcurridos }, (_, n) => dia(n)));

  // 3. Con todo en orden certifica cada día terminado, una sola vez, y cierra la cohorte.
  await aislado(async () => {
    await correr();
    assert.deepEqual(await certificados(), todos);
    assert.equal(await cohortes(), 1);
    const sello = `SELECT string_agg(atestada_en::text, ',' ORDER BY dia) AS valor FROM ${privada}.activacion_cobertura`;
    const antes = await valor(sello);
    await correr();
    assert.equal(await valor(sello), antes);
    assert.deepEqual(await panel(), { inicio, fin: await dia(7), estado: "muestra_insuficiente",
      certificacion: { hasta: ayer, pendientes: 0, motivos: [] } });
    // Una cohorte retirada a mano sigue retirada.
    await db.exec(`UPDATE ${privada}.activacion_cohortes SET invalidada_en = now()`);
    await correr();
    assert.equal((await panel()).estado, "cobertura_parcial");
  });

  // 4. La captura que empieza a media tarde no certifica ese primer día.
  await aislado(async () => {
    await db.exec(`UPDATE ${privada}.activacion_configuracion SET captura_en = ${hora(2, "15:00")}`);
    await correr();
    assert.deepEqual(await certificados(), todos.slice(3));
    assert.equal(await cohortes(), 0);
    assert.deepEqual(await revisar(await dia(2)), ["captura_incompleta"]);
    // Los días anteriores a la captura no son un pendiente: nunca se van a certificar.
    assert.deepEqual((await panel()).certificacion, { hasta: ayer, pendientes: 0, motivos: [] });
  });
  assert.deepEqual(await revisar(await valor(`SELECT ${hoy}::text AS valor`)), ["captura_incompleta"]);
  assert.deepEqual(await revisar(null), ["captura_incompleta"]);

  // 5. Un solo día con un problema se queda sin certificar, el panel dice cuál y
  //    por qué, la cohorte no se cierra, y al corregirlo se pone al día solo.
  const problema = async (motivo, provocar, corregir) => aislado(async () => {
    await provocar();
    assert.deepEqual(await revisar(await dia(3)), [motivo]);
    await correr();
    assert.deepEqual(await certificados(), todos.filter((_, n) => n !== 3));
    assert.equal(await cohortes(), 0);
    assert.deepEqual((await panel()).certificacion,
      { hasta: ayer, pendientes: 1, desde: await dia(3), motivos: [motivo] });
    await corregir();
    await correr();
    assert.deepEqual(await certificados(), todos);
    assert.equal(await cohortes(), 1);
  });
  await problema("avisos_sin_marca", async () => {
    // El aviso marcado de una cita anterior, de otra cita o de otra cuenta no tapa el que falta.
    await mensaje(hora(2, "10:00"), AVISO, { marca: true });
    await cita(hora(2, "23:59:59"));
    await mensaje(hora(3, "00:00"), AVISO.replace("24/12", "23/12"), { marca: true });
    await mensaje(hora(3, "00:00"), AVISO, { marca: true, quien: cuenta(91) });
    await mensaje(hora(3, "00:00"), AVISO);
  }, () => db.exec("UPDATE messages SET es_aviso_automatico = true WHERE NOT es_aviso_automatico"));
  await problema("avisos_sin_marca", async () => {
    // Ese día hay otra cita, con su aviso en regla.
    await cita(hora(3, "09:00"), { fecha: "2026-12-25" });
    await mensaje(hora(3, "09:00"), AVISO.replace("24/12", "25/12"), { marca: true });
    await cita(hora(3, "10:00"));
    await mensaje(hora(3, "10:09"), AVISO);
  }, () => db.exec("UPDATE messages SET is_hidden = true WHERE NOT is_hidden"));
  await problema("altas_sin_perfil", () => alta(1, hora(3, "23:59:59.999"), { perfil: false }),
    () => db.query("INSERT INTO profiles VALUES ($1, false)", [cuenta(1)]));
  // El registro estuvo apagado un rato, y al revisar la publicación ya no está a la venta.
  const registro = (estado) => db.exec(`ALTER TABLE products_services ${estado} TRIGGER activacion_registrar_publicacion`);
  const publicar = async (n, momentoAlta, { interna = false, perfilOculto = false } = {}, momento = hora(3, "12:00")) => {
    await alta(n, momentoAlta);
    if (perfilOculto) await db.query("UPDATE profiles SET is_hidden = true WHERE id = $1", [cuenta(n)]);
    if (interna) await db.query("INSERT INTO cuentas_internas VALUES ($1)", [cuenta(n)]);
    await registro("DISABLE");
    await db.query(`INSERT INTO products_services (creador_id, estatus, created_at) SELECT $1, 'disponible', ${momento}`, [cuenta(n)]);
    await registro("ENABLE");
  };
  for (const despues of ["estatus = 'eliminado'", "estatus = 'pausado'", "is_hidden = true"]) {
    await problema("publicaciones_sin_registro", async () => {
      await publicar(2, hora(2, "12:00"));
      await db.exec(`UPDATE products_services SET ${despues} WHERE creador_id = '${cuenta(2)}'`);
    }, () => db.query(`INSERT INTO ${privada}.activacion_primera_publicacion SELECT $1, ${hora(3, "12:00")}`, [cuenta(2)]));
  }

  // 6. Lo que no es un problema no bloquea el día.
  const sinProblema = async (provocar) => aislado(async () => {
    await provocar();
    assert.deepEqual(await revisar(await dia(3)), []);
  });
  const conCita = (opciones, momento, texto = AVISO, delMensaje = {}) => sinProblema(async () => {
    await cita(hora(3, "10:00"), opciones);
    await mensaje(momento, texto, delMensaje);
  });
  await conCita({}, hora(3, "10:00"), AVISO, { marca: true });
  await conCita({}, hora(3, "10:00"), AVISO, { tipo: "system" });
  await conCita({}, hora(3, "10:00"), "Nos vemos el 24/12 a las 10:30.");
  await sinProblema(async () => {
    await cita(hora(3, "23:59:59"));
    await mensaje(hora(4, "00:00"), AVISO);
  });
  // Escribir a mano el texto del aviso no puede dejar un día sin certificar: ni sin cita,
  // ni copiando el aviso de una de verdad, ni cambiándole el título.
  await sinProblema(() => mensaje(hora(3, "10:00"), AVISO));
  for (const copia of [AVISO, AVISO.replace("Corte", "Corte ")]) {
    await sinProblema(async () => {
      await cita(hora(3, "10:00"));
      await mensaje(hora(3, "10:00"), AVISO, { marca: true });
      await mensaje(hora(3, "10:02"), copia);
    });
  }
  // El aviso dice la hora de la cita: el de otra hora no es el suyo.
  for (const otra of [AVISO.replace("AM", "PM"), AVISO_DE_ANTES.replace("10:30", "22:30"), AVISO.replace("Agendé", "Agenda")]) {
    await conCita({}, hora(3, "10:00"), otra);
  }
  await conCita({}, hora(3, "10:10"));
  await conCita({}, hora(3, "09:59"));
  await conCita({ quien: cuenta(91) }, hora(3, "10:00"));
  await conCita({ fecha: "2026-12-25" }, hora(3, "10:00"));
  await conCita({ inicia: "11:30" }, hora(3, "10:00"));

  await sinProblema(() => alta(3, hora(3, "10:00"), { perfil: false, anonima: true }));
  await sinProblema(() => publicar(4, hora(3, "10:00"), { interna: true }));
  await sinProblema(() => publicar(7, hora(3, "10:00"), { perfilOculto: true }));
  await sinProblema(() => publicar(8, `${hora(3, "12:00")} - interval '168 hours'`));
  // La purga borra los registros de más de 21 días: a una cuenta más vieja le puede faltar el suyo.
  await aislado(async () => {
    const altaVieja = "now() - interval '21 days 1 minute'";
    const segunda = `${altaVieja} + interval '167 hours 59 minutes 30 seconds'`;
    await publicar(9, altaVieja, {}, segunda);
    assert.deepEqual(await revisar(await valor(`SELECT ((${segunda}) AT TIME ZONE '${zona}')::date::text AS valor`)), []);
  });

  // 7. Con el registro de publicaciones apagado, cambiado o ausente no certifica ningún día.
  const sinRegistro = async (cambio) => aislado(async () => {
    await db.exec(cambio);
    await correr();
    assert.deepEqual(await certificados(), []);
    assert.deepEqual((await panel()).certificacion,
      { pendientes: transcurridos, desde: inicio, motivos: ["registro_apagado"] });
  });
  await sinRegistro("ALTER TABLE products_services DISABLE TRIGGER activacion_registrar_publicacion");
  await sinRegistro("ALTER TABLE products_services ENABLE REPLICA TRIGGER activacion_registrar_publicacion");
  await sinRegistro("DROP TRIGGER activacion_registrar_publicacion ON products_services");
  // El catálogo se vuelve a leer, como en la sesión nueva que abre cada pasada.
  await sinRegistro(`ALTER FUNCTION ${privada}.activacion_registrar_publicacion() RENAME TO otra; DISCARD PLANS`);

  // 8. Si la tarea deja de correr, el panel lo dice en cuanto falta un día que ya
  //    debía estar. El de ayer todavía puede estar esperando su pasada.
  await aislado(async () => {
    await correr();
    await db.exec(`DELETE FROM ${privada}.activacion_cobertura WHERE dia = DATE '${ayer}'`);
    const corte = (await panel()).certificacion;
    assert.equal(corte.pendientes, 0);
    await db.exec(`DELETE FROM ${privada}.activacion_cobertura WHERE dia >= DATE '${ayer}' - 2`);
    const parada = { hasta: await valor(`SELECT (DATE '${ayer}' - 3)::text AS valor`),
      pendientes: 2, desde: await valor(`SELECT (DATE '${ayer}' - 2)::text AS valor`), motivos: ["tarea_detenida"] };
    assert.deepEqual((await panel()).certificacion, parada);
    // Un día con problema no tapa que la tarea está parada.
    const antier = `((DATE '${ayer}' - 1)::timestamp + time '10:00') AT TIME ZONE '${zona}'`;
    await cita(antier);
    await mensaje(antier, AVISO);
    assert.deepEqual((await panel()).certificacion, { ...parada, motivos: ["avisos_sin_marca", "tarea_detenida"] });
  });

  // 9. El aviso que busca la revisión es el que escribe la app de verdad. Si alguien
  //    cambia el texto en avisarCitaEnChat, esta prueba obliga a cambiar el patrón.
  const fuente = await leer("../apps/web/app/(marketplace)/chat/actions.ts");
  const plantilla = fuente.match(/export async function avisarCitaEnChat[\s\S]*?const texto =\s*`([^`]+)`/)?.[1];
  assert.ok(plantilla, "No se encontró el texto de avisarCitaEnChat");
  const escribir = (fecha, inicia) => {
    const texto = plantilla.replace("${params.tituloProducto}", "Corte").replace("${diaYHora(params.fecha, params.hora)}", diaYHora(fecha, inicia));
    assert.equal(texto.includes("${"), false, "El aviso tiene un dato que la prueba no conoce");
    return texto;
  };
  const sinMarca = (opciones, texto) => aislado(async () => {
    await cita(hora(3, "10:00"), opciones);
    await mensaje(hora(3, "10:00"), texto);
    assert.deepEqual(await revisar(await dia(3)), ["avisos_sin_marca"], texto);
  });
  assert.equal(escribir("2026-12-24", "16:00"), 'Agendé una cita para "Corte" el 24/12 a las 4:00 PM.');
  for (const inicia of ["00:15", "07:05", "10:30", "12:00", "16:00", "23:45"]) {
    await sinMarca({ fecha: "2026-03-05", inicia }, escribir("2026-03-05", inicia));
  }
  // Quien tenía la app abierta sigue mandando el de antes.
  await sinMarca({}, AVISO_DE_ANTES);
  await sinMarca({ inicia: "16:00" }, AVISO_DE_ANTES.replace("10:30", "16:00"));

  // 10. No pisa una función que haya cambiado en la base.
  await assert.rejects(async () => db.exec(await leer(`../supabase/migrations/${nombre}.sql`)), /cambió en la base/);
  await db.exec("ROLLBACK");

  // La del texto tampoco, y su reversión deja la revisión como estaba. Se puede correr dos veces.
  await aislado(async () => {
    await db.exec(`CREATE OR REPLACE FUNCTION ${privada}.activacion_revisar_dia(p_dia date) RETURNS text[] LANGUAGE sql AS 'SELECT NULL::text[]'`);
    await assert.rejects(async () => db.exec(await leer(`../supabase/migrations/${frase}.sql`)), /no es el revisado/);
  });
  // Si el teléfono ya suena por algo que su lista no trae, se detiene en vez de callarlo.
  await aislado(async () => {
    await db.exec("CREATE OR REPLACE TRIGGER push_on_notification_pgnet AFTER INSERT ON notifications FOR EACH ROW WHEN (NEW.tipo IN ('solicitud_oferta', 'uno_de_despues')) EXECUTE FUNCTION call_send_push_on_notification()");
    await assert.rejects(async () => db.exec(await leer(`../supabase/migrations/${frase}.sql`)), /uno_de_despues/);
  });
  const suenan = () => valor("SELECT pg_get_triggerdef(oid) AS valor FROM pg_trigger WHERE tgname = 'push_on_notification_pgnet'");
  assert.match(await suenan(), /'recordatorio_cliente'/);
  const regresoFrase = await leer(`../docs/rollback/${frase}_rollback.sql`);
  await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text)");
  await db.query("INSERT INTO supabase_migrations.schema_migrations VALUES ($1)", [frase.slice(0, 14)]);
  for (let i = 0; i < 2; i++) await db.exec(regresoFrase);
  const sinRetorno = (texto) => texto.replaceAll("\r", "");
  assert.equal(sinRetorno(await valor(cuerpoRevision)), sinRetorno(revisionDeAntes));
  assert.doesNotMatch(await suenan(), /'recordatorio_cliente'/);
  assert.match(await suenan(), /'comunidad_evento_recordatorio'/);
  assert.equal(await valor("SELECT count(*)::integer AS valor FROM supabase_migrations.schema_migrations"), 0);

  // 11. La reversión devuelve la función original, quita la tarea y conserva lo certificado.
  await correr();
  for (let i = 0; i < 2; i++) await db.exec(await leer(`../docs/rollback/${nombre}_rollback.sql`));
  const limpio = (texto) => texto.replace(/\s+/g, "");
  assert.equal(limpio(await valor(cuerpoRpc)), limpio(cuerpoOriginal));
  assert.equal(await valor("SELECT count(*)::integer AS valor FROM cron.job WHERE jobname = $1", [tarea]), 0);
  assert.equal(await valor("SELECT count(*)::integer AS valor FROM cron.job WHERE jobname = 'vicino-purgar-activacion-panel'"), 1);
  assert.equal(await valor(`SELECT to_regprocedure('${privada}.activacion_revisar_dia(date)') AS valor`), null);
  assert.deepEqual(await certificados(), todos);
  assert.deepEqual(await panel(), { inicio, fin: await dia(7), estado: "muestra_insuficiente" });
  assert.equal(await valor("SELECT has_function_privilege('anon', 'public.obtener_activacion_panel()', 'EXECUTE') AS valor"), false);

  console.log("OK: certificación diaria, motivos por día, cierre de cohorte, tarea caída, texto del aviso, permisos y reversión.");
} finally {
  await db.close();
}
