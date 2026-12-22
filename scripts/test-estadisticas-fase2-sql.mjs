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

async function como(actor, sql, params = [], { rol = "authenticated", aal = "aal1", anonima = false } = {}) {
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
      estatus text, created_at timestamptz DEFAULT now(), is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE user_blocks (blocker_id uuid, blocked_id uuid, PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid, ultimo_producto_id uuid);
    CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), chat_id uuid, autor_id uuid,
      message_type text, created_at timestamptz, is_hidden boolean NOT NULL DEFAULT false, intent_snapshot jsonb, intent_status text);
    ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
    CREATE POLICY permitir_mensaje ON messages FOR INSERT WITH CHECK (auth.uid() = autor_id);
    CREATE TABLE purchase_requests (id uuid PRIMARY KEY, buyer_id uuid, created_at timestamptz);
    CREATE TABLE request_responses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid REFERENCES purchase_requests(id),
      seller_id uuid, created_at timestamptz);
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
  await cargar("../supabase/migrations/20261217003000_estadisticas_fase2_respuesta_y_resultados.sql");

  // Población de prueba: 20 externas (1..20), 1 interno (99), 1 admin (90), 1 oculta (98), 1 anónima (97).
  for (let i = 1; i <= 20; i++) {
    await db.query("INSERT INTO auth.users (id, email_confirmed_at) VALUES ($1, now())", [uid(i)]);
    await db.query("INSERT INTO public.profiles (id, is_hidden, username) VALUES ($1, false, $2)", [uid(i), `user_${i}`]);
  }
  for (const id of [admin, interno, 98]) {
    await db.query("INSERT INTO auth.users (id, email_confirmed_at) VALUES ($1, now())", [uid(id)]);
    await db.query("INSERT INTO public.profiles (id, is_hidden, username) VALUES ($1, $2, $3)", [uid(id), id === 98, `u_${id}`]);
  }
  await db.query("INSERT INTO auth.users (id, email_confirmed_at, is_anonymous) VALUES ($1, now(), true)", [uid(97)]);
  await db.query("INSERT INTO public.profiles (id, is_hidden, username) VALUES ($1, false, 'anon_p')", [uid(97)]);
  await db.query("INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')", [uid(admin)]);
  await db.query("INSERT INTO public.cuentas_internas (user_id, tipo) VALUES ($1, 'equipo'), ($2, 'equipo')", [uid(admin), uid(interno)]);

  const rpcRespuesta = "SELECT public.obtener_respuesta_consultas_panel() AS valor";
  const rpcDominio = "SELECT public.obtener_estadisticas_dominio_panel() AS valor";

  // Permisos estrictos
  await assert.rejects(() => como(1, rpcRespuesta), denegado);
  await assert.rejects(() => como(admin, rpcRespuesta, [], { rol: "anon" }), denegado);
  await assert.rejects(() => como(admin, rpcRespuesta, [], { anonima: true }), denegado);
  await assert.rejects(() => como(1, rpcDominio), denegado);
  await assert.rejects(() => como(admin, rpcDominio, [], { rol: "anon" }), denegado);

  // Sin cobertura todavía -> sin_medicion
  const sinMedicion = await como(admin, rpcRespuesta);
  assert.equal(sinMedicion.estado, "sin_medicion");

  // Activar cobertura suficientemente atrás (30 días antes del corte)
  await db.exec(`UPDATE ${privada}.activacion_configuracion SET captura_en = now() - interval '35 days'`);
  await db.exec(`UPDATE ${privada}.interacciones_configuracion SET captura_en = now() - interval '35 days'`);

  // Sin datos suficientes -> muestra_insuficiente
  assert.equal((await como(admin, rpcRespuesta)).estado, "muestra_insuficiente");

  const semanaInicio = `(date_trunc('week', (now() AT TIME ZONE 'America/Mexico_City') - interval '1 day')::date - 7)::timestamp AT TIME ZONE 'America/Mexico_City'`;

  async function crearConsulta(chatNum, buyer, seller, offsetMin, respuestaOffsetMin = null, opts = {}) {
    const cId = uid(5000 + chatNum);
    await db.query("INSERT INTO public.chats (id, comprador_id, vendedor_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [cId, uid(buyer), uid(seller)]);
    const intent = opts.tipo === "purchase_intent"
      ? { buyerId: uid(buyer), sellerId: uid(seller), productId: uid(700) }
      : null;
    await db.query(`
      INSERT INTO public.messages (chat_id, autor_id, message_type, created_at, is_hidden, intent_snapshot, es_aviso_automatico)
      VALUES ($1, $2, $3, ${semanaInicio} + ($4 || ' minutes')::interval, $5, $6, $7)
    `, [cId, uid(buyer), opts.tipo ?? "user_text", String(offsetMin), opts.hidden ?? false, intent, opts.auto ?? false]);

    if (respuestaOffsetMin !== null) {
      await db.query(`
        INSERT INTO public.messages (chat_id, autor_id, message_type, created_at, is_hidden, es_aviso_automatico)
        VALUES ($1, $2, 'user_text', ${semanaInicio} + ($3 || ' minutes')::interval, $4, $5)
      `, [cId, uid(seller), String(offsetMin + respuestaOffsetMin), opts.respHidden ?? false, opts.respAuto ?? false]);
    }
  }

  // 5 respondidas (30, 60, 120, 1439, 1440 min -> mediana 120) y 1 con respuesta a 1441 min (fuera de 24 h)
  await crearConsulta(1, 1, 11, 60, 30);
  await crearConsulta(2, 2, 12, 120, 60, { tipo: "purchase_intent" });
  await crearConsulta(3, 3, 13, 180, 120);
  await crearConsulta(4, 4, 14, 240, 1439);
  await crearConsulta(5, 5, 15, 300, 1440);
  // Chat 6: aviso automático en +10 min y respuesta humana tardía en +1441 min -> no respondida en 24h
  await crearConsulta(6, 6, 16, 360, 10, { respAuto: true });
  await crearConsulta(6, 6, 16, 360, 1441);

  // Con 5 respondidas y 1 sin respuesta (complemento 1 está en 1..4) -> debe suprimir!
  assert.equal((await como(admin, rpcRespuesta)).estado, "muestra_insuficiente");

  // 4 consultas sin respuesta adicionales (total 10: 5 respondidas, 5 sin respuesta)
  await crearConsulta(7, 7, 17, 420, null);
  await crearConsulta(8, 8, 18, 480, null);
  await crearConsulta(9, 9, 19, 540, null);
  await crearConsulta(10, 10, 20, 600, null);

  // Ruido que NO debe alterar el resultado: cuenta interna, cuenta oculta, aviso automático en consulta
  await crearConsulta(20, interno, 11, 100, 5);
  await crearConsulta(21, 98, 12, 100, 5);
  await crearConsulta(22, 1, 13, 100, 5, { auto: true });

  const respOk = await como(admin, rpcRespuesta);
  assert.equal(respOk.estado, "disponible");
  assert.equal(respOk.consultas, 10);
  assert.equal(respOk.respondidas, 5);
  assert.equal(respOk.mediana_minutos, 120);

  // Poblar ayer CDMX para las 13 métricas de obtener_estadisticas_dominio_panel()
  const ayerMomento = "((now() AT TIME ZONE 'America/Mexico_City')::date - 1)::timestamp AT TIME ZONE 'America/Mexico_City' + interval '12 hours'";
  for (let i = 1; i <= 5; i++) {
    const reqId = uid(6000 + i);
    await db.query(`INSERT INTO public.purchase_requests VALUES ($1, $2, ${ayerMomento})`, [reqId, uid(i)]);
    await db.query(`INSERT INTO public.request_responses (request_id, seller_id, created_at) VALUES ($1, $2, ${ayerMomento})`, [reqId, uid(i + 10)]);
    const chId = uid(6100 + i);
    await db.query("INSERT INTO public.chats VALUES ($1, $2, $3)", [chId, uid(i), uid(i + 10)]);
    await db.query(`INSERT INTO public.messages (chat_id, autor_id, message_type, created_at, is_hidden, es_aviso_automatico) VALUES ($1, $2, 'user_text', ${ayerMomento}, false, false)`, [chId, uid(i)]);
    const postId = uid(6200 + i);
    await db.query(`INSERT INTO public.community_posts (id, author_id, parent_post_id, is_hidden, created_at) VALUES ($1, $2, NULL, false, ${ayerMomento})`, [postId, uid(i)]);
    await db.query(`INSERT INTO public.community_posts (author_id, parent_post_id, is_hidden, created_at) VALUES ($1, $2, false, ${ayerMomento})`, [uid(i), postId]);
    await db.query(`INSERT INTO public.community_members VALUES ($1, $2, NULL, ${ayerMomento})`, [uid(900), uid(i)]);
    const invId = uid(6300 + i);
    await db.query(`INSERT INTO public.community_invites VALUES ($1, $2, ${ayerMomento})`, [invId, uid(i)]);
    await db.query(`INSERT INTO public.community_invite_redemptions VALUES ($1, $2, ${ayerMomento})`, [invId, uid(i)]);
    const evtId = uid(6400 + i);
    await db.query(`INSERT INTO public.community_events VALUES ($1, $2, ${ayerMomento})`, [evtId, uid(i)]);
    await db.query(`INSERT INTO public.community_event_rsvps VALUES ($1, $2, ${ayerMomento})`, [evtId, uid(i)]);
    await db.query(`INSERT INTO public.clics_enlaces_negocio (vendedor_id, con_sesion, created_at) VALUES ($1, true, ${ayerMomento})`, [uid(i)]);
    await db.query(`INSERT INTO public.appointments (buyer_id, seller_id, created_at) VALUES ($1, $2, ${ayerMomento})`, [uid(i), uid(i + 10)]);
    await db.query(`INSERT INTO public.reviews (reviewer_id, reviewed_id, created_at, is_hidden, visible) VALUES ($1, $2, ${ayerMomento}, false, true)`, [uid(i), uid(i + 10)]);
  }
  // Filas inválidas / ocultas / internas / anónimas que NO deben contar
  await db.query(`INSERT INTO public.purchase_requests VALUES ($1, $2, ${ayerMomento})`, [uid(6999), uid(interno)]);
  await db.query(`INSERT INTO public.clics_enlaces_negocio (vendedor_id, con_sesion, created_at) VALUES ($1, false, ${ayerMomento})`, [uid(1)]);
  await db.query(`INSERT INTO public.community_members VALUES ($1, $2, now(), ${ayerMomento})`, [uid(900), uid(6)]);
  await db.query(`INSERT INTO public.reviews (reviewer_id, reviewed_id, created_at, is_hidden, visible) VALUES ($1, $2, ${ayerMomento}, true, true)`, [uid(6), uid(16)]);

  const domOk = await como(admin, rpcDominio);
  assert.equal(domOk.filas.length, 13);
  for (const fila of domOk.filas) {
    assert.deepEqual({ total: fila.total, personas: fila.personas }, { total: 5, personas: 5 }, `Fallo en ${fila.accion}`);
  }

  // Oposición de uno de los 5 deja 4 -> debe suprimir toda fila con 4 personas
  await db.query(`INSERT INTO ${privada}.interacciones_exclusiones (usuario_id) VALUES ($1)`, [uid(1)]);
  const domSuprimido = await como(admin, rpcDominio);
  for (const fila of domSuprimido.filas) {
    assert.deepEqual({ total: fila.total, personas: fila.personas }, { total: null, personas: null }, `Sin supresión en ${fila.accion}`);
  }
  await db.query(`DELETE FROM ${privada}.interacciones_exclusiones WHERE usuario_id = $1`, [uid(1)]);

  // Probar los 19 controles nuevos y su rechazo en sección incorrecta
  const controlesF2 = [
    "inicio:ir_solicitudes", "inicio:ir_comunidades",
    "solicitudes:abrir_crear_solicitud", "solicitudes:abrir_oferta", "solicitudes:enviar_oferta", "solicitudes:aceptar_y_chatear",
    "comunidades:crear_invitacion", "comunidades:copiar_invitacion", "comunidades:whatsapp_invitacion",
    "comunidades:qr_invitacion", "comunidades:revocar_invitacion",
    "comunidades:asistir_evento", "comunidades:quitar_asistencia_evento", "comunidades:como_llegar_evento",
    "comunidades:calendario_evento", "comunidades:crear_evento", "comunidades:editar_evento",
    "comunidades:cancelar_evento", "comunidades:ver_asistentes_evento",
  ];
  for (const [idx, ev] of controlesF2.entries()) {
    assert.equal(await como(1, "SELECT public.registrar_interaccion_panel($1,$2,$3,$4) AS valor",
      [uid(100), uid(9100 + idx), ev, null]), true, `Debe aceptar ${ev}`);
  }
  assert.equal(await como(1, "SELECT public.registrar_interaccion_panel($1,$2,$3,$4) AS valor",
    [uid(100), uid(9200), "chat:aceptar_y_chatear", null]), false);
  // También un evento de Fase 1 (20261216140000) para probar que el rollback de Fase 2 NO lo degrada
  assert.equal(await como(1, "SELECT public.registrar_interaccion_panel($1,$2,$3,$4) AS valor",
    [uid(100), uid(9201), "chat:confirmar_comprador", null]), true);

  // Qué cuenta como consulta, como respuesta y como venta (20261221220000)
  const definiciones = "20261221220000_estadisticas_consulta_respuesta_venta";
  const rpcVentas = "SELECT public.obtener_estadisticas_ventas_chat() AS valor";
  const huellas = async () => (await db.query(`SELECT proname, md5(regexp_replace(prosrc, '\\s+', '', 'g')) AS huella
    FROM pg_proc WHERE proname IN ('obtener_respuesta_consultas_panel', 'obtener_estadisticas_ventas_chat') ORDER BY 1`)).rows;
  const cuerposAnteriores = await huellas();
  await cargar(`../supabase/migrations/${definiciones}.sql`);

  const cifraRespuesta = async () => {
    const { consultas, respondidas } = await como(admin, rpcRespuesta);
    return `${consultas}/${respondidas}`;
  };
  // Los casos simples dan lo mismo que antes.
  assert.equal(await cifraRespuesta(), "10/5");

  for (let i = 1; i <= 20; i++) {
    await db.query("INSERT INTO public.products_services (id, creador_id, estatus) VALUES ($1, $2, 'disponible')", [uid(800 + i), uid(i)]);
  }
  // Pasos de una conversación, en minutos desde el inicio de la semana que se informa.
  const texto = (minuto, de) => ({ minuto, de, tipo: "user_text" });
  const oculto = (paso) => ({ ...paso, oculto: true });
  const automatico = (paso) => ({ ...paso, automatico: true });
  const solicitud = (minuto, de, a, estado = "pending") => ({
    minuto, de, tipo: "purchase_intent", estado, condiciones: { buyerId: uid(de), sellerId: uid(a), productId: uid(800 + a) },
  });
  const venta = (minuto, compra, vende, inicia) => ({ minuto, compra, vende, inicia });
  let numeroChat = 5100;
  async function conversar({ comprador, vendedor, publicacionDe = vendedor }, pasos) {
    const chat = uid(numeroChat++);
    await db.query("INSERT INTO public.chats VALUES ($1, $2, $3, $4)", [chat, uid(comprador), uid(vendedor), uid(800 + publicacionDe)]);
    for (const paso of pasos) {
      const momento = `${semanaInicio} + interval '${paso.minuto} minutes'`;
      if (paso.inicia) {
        await db.query(`INSERT INTO public.sale_confirmations (id, chat_id, buyer_id, seller_id, initiated_by, created_at, status)
          VALUES (gen_random_uuid(), $1, $2, $3, $4, ${momento}, 'pending_confirmation')`, [chat, uid(paso.compra), uid(paso.vende), uid(paso.inicia)]);
      } else {
        await db.query(`INSERT INTO public.messages
          (chat_id, autor_id, message_type, created_at, intent_snapshot, intent_status, is_hidden, es_aviso_automatico)
          VALUES ($1, $2, $3, ${momento}, $4, $5, $6, $7)`,
        [chat, uid(paso.de), paso.tipo, paso.condiciones ?? null, paso.estado ?? null, paso.oculto ?? false, paso.automatico ?? false]);
      }
    }
  }

  const casos = [
    // Consulta: la primera vez que una persona le pregunta a la otra en su chat.
    ["una conversación de la semana anterior que sigue", "10/5",
      { comprador: 1, vendedor: 20 }, [texto(-2880, 1), texto(-2870, 20), texto(30, 1)]],
    ["una solicitud antigua, sin condiciones guardadas", "10/5",
      { comprador: 3, vendedor: 20 }, [{ ...solicitud(60, 3, 20), condiciones: null }]],
    ["un mensaje oculto", "10/5",
      { comprador: 4, vendedor: 20 }, [oculto(texto(60, 4))]],
    ["le pregunta a una cuenta interna", "10/5",
      { comprador: 2, vendedor: interno }, [texto(60, 2), texto(70, interno)]],
    // La pareja comparte un solo chat aunque después compre quien vendía.
    ["quien vendía ahora pide comprar", "11/6",
      { comprador: 2, vendedor: 14, publicacionDe: 2 }, [texto(-30000, 2), texto(-29990, 14), solicitud(60, 14, 2), texto(75, 2)]],
    ["empieza la otra persona, sobre lo que vende quien figura como comprador", "12/7",
      { comprador: 3, vendedor: 15, publicacionDe: 3 }, [texto(100, 15), texto(120, 3)]],
    ["quien vende escribe primero sobre lo suyo", "13/7",
      { comprador: 4, vendedor: 16 }, [texto(100, 16), texto(110, 4)]],
    ["la publicación del chat cambió después de la consulta", "14/8",
      { comprador: 5, vendedor: 17, publicacionDe: 5 }, [texto(100, 5), texto(110, 17)]],
    ["lo primero que escribió la otra persona está oculto", "15/9",
      { comprador: 4, vendedor: 17, publicacionDe: 4 }, [oculto(texto(90, 17)), texto(100, 4), texto(115, 17)]],
    ["lo primero de la otra persona fue un aviso automático", "16/10",
      { comprador: 3, vendedor: 17, publicacionDe: 3 }, [automatico(texto(90, 17)), texto(100, 3), texto(115, 17)]],
    // Respuesta: escribir, aceptar la solicitud o proponer la venta.
    ["acepta la solicitud con el botón", "17/11",
      { comprador: 1, vendedor: 18 }, [solicitud(200, 1, 18, "accepted"), venta(202, 1, 18, 18)]],
    ["propone la venta sin escribir", "18/12",
      { comprador: 2, vendedor: 18 }, [texto(200, 2), venta(203, 2, 18, 18)]],
    ["la venta la propone quien compra", "19/12",
      { comprador: 3, vendedor: 18 }, [texto(200, 3), venta(203, 3, 18, 3)]],
    ["en vez de responder, propone comprarle algo a quien preguntó", "20/12",
      { comprador: 3, vendedor: 19 }, [texto(200, 3), venta(203, 19, 3, 19)]],
    ["la respuesta está oculta", "21/12",
      { comprador: 4, vendedor: 19 }, [texto(200, 4), oculto(texto(210, 19))]],
    ["acepta cuando ya pasaron 24 h", "22/12",
      { comprador: 2, vendedor: 19 }, [solicitud(200, 2, 19, "accepted"), venta(1641, 2, 19, 19)]],
    // El rechazo no guarda su hora: sin otra respuesta no se sabe si llegó a tiempo y la consulta no se cuenta.
    ["rechaza con el botón", "22/12",
      { comprador: 4, vendedor: 18 }, [solicitud(200, 4, 18, "rejected")]],
    ["rechaza y además escribe", "23/13",
      { comprador: 5, vendedor: 18 }, [solicitud(200, 5, 18, "rejected"), texto(230, 18)]],
    ["rechaza una solicitud enviada cuando ya habían pasado 24 h sin respuesta", "24/13",
      { comprador: 1, vendedor: 19 }, [texto(200, 1), solicitud(1641, 1, 19, "rejected")]],
  ];
  for (const [caso, esperado, pareja, pasos] of casos) {
    await conversar(pareja, pasos);
    assert.equal(await cifraRespuesta(), esperado, caso);
  }
  // 2, 3, 10, 15, 15, 15, 20, 30, 30, 60, 120, 1439 y 1440 minutos: el botón también entra en la mediana.
  assert.equal((await como(admin, rpcRespuesta)).mediana_minutos, 20);

  // Venta: cuenta con los papeles en cualquier sentido, solo entre las dos personas del chat y solo externas.
  const completarAyer = (chat, compra, vende) => db.query(`INSERT INTO public.sale_confirmations
    (id, chat_id, buyer_id, seller_id, initiated_by, created_at, buyer_confirmed, buyer_confirmed_at,
     seller_confirmed, seller_confirmed_at, status, completed_at)
    VALUES (gen_random_uuid(), $1, $2, $3, $3, ${ayerMomento}, true, ${ayerMomento}, true, ${ayerMomento}, 'completed', ${ayerMomento})`,
  [uid(chat), uid(compra), uid(vende)]);
  for (let i = 1; i <= 5; i++) await completarAyer(6100 + i, i, i + 10);
  await completarAyer(6101, 11, 1);
  await completarAyer(6101, 1, 12);
  await db.query("INSERT INTO public.chats VALUES ($1, $2, $3)", [uid(6190), uid(2), uid(interno)]);
  await completarAyer(6190, interno, 2);
  assert.deepEqual((await como(admin, rpcVentas)).filas.find((fila) => fila.accion === "completadas"),
    { accion: "completadas", total: 6, personas: 6 });

  for (const rpc of [rpcRespuesta, rpcVentas]) {
    await assert.rejects(() => como(1, rpc), denegado);
    await assert.rejects(() => como(admin, rpc, [], { anonima: true }), denegado);
    for (const rol of ["anon", "service_role"]) await assert.rejects(() => como(admin, rpc, [], { rol }), denegado);
  }

  // La vuelta atrás deja los cuerpos anteriores, y la migración no pisa un cuerpo que no sea ese.
  await cargar(`../docs/rollback/${definiciones}_rollback.sql`);
  assert.deepEqual(await huellas(), cuerposAnteriores);
  for (const { proname } of cuerposAnteriores) {
    await db.exec(`CREATE OR REPLACE FUNCTION public.${proname}() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$`);
    await assert.rejects(() => cargar(`../supabase/migrations/${definiciones}.sql`), new RegExp(`revisado: ${proname}$`));
    await db.exec("ROLLBACK");
    await cargar(`../docs/rollback/${definiciones}_rollback.sql`);
  }
  await cargar(`../supabase/migrations/${definiciones}.sql`);
  assert.equal(await cifraRespuesta(), "24/13");

  // Rollback completo de Fase 2 y reaplicación
  await cargar("../docs/rollback/20261217003000_estadisticas_fase2_respuesta_y_resultados_rollback.sql");
  assert.equal(await valor("SELECT to_regprocedure('public.obtener_respuesta_consultas_panel()') AS valor"), null);
  assert.equal(await valor("SELECT to_regprocedure('public.obtener_estadisticas_dominio_panel()') AS valor"), null);
  assert.equal(await valor(`SELECT evento AS valor FROM ${privada}.interacciones_eventos WHERE evento_id = $1`, [uid(9201)]), "chat:confirmar_comprador");
  const degradado = await valor(`SELECT evento AS valor FROM ${privada}.interacciones_eventos WHERE evento_id = $1`, [uid(9100)]);
  assert.match(degradado, /^inicio:control_[0-9a-f]{8}$/);
  assert.equal(await valor(`SELECT evento_original_estadisticas AS valor FROM ${privada}.interacciones_eventos WHERE evento_id = $1`, [uid(9100)]), "inicio:ir_solicitudes");
  assert.equal(await valor(`SELECT ${privada}.interacciones_evento_valido($1) AS valor`, [degradado]), true);

  // Reaplicación restaura los códigos exactos de Fase 2
  await cargar("../supabase/migrations/20261217003000_estadisticas_fase2_respuesta_y_resultados.sql");
  assert.equal(await valor(`SELECT evento AS valor FROM ${privada}.interacciones_eventos WHERE evento_id = $1`, [uid(9100)]), "inicio:ir_solicitudes");

  console.log("OK Fase 2 SQL: respuesta 24h, 13 resultados de dominio, 19 controles, definiciones, supresión y rollback.");
} finally {
  await db.close();
}
