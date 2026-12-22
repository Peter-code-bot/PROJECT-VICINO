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
    CREATE TABLE chats (id uuid PRIMARY KEY, comprador_id uuid, vendedor_id uuid);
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

  // Pasos de una conversación, en minutos desde el inicio de la semana que se informa.
  const texto = (minuto, de) => ({ minuto, de, tipo: "user_text" });
  const oculto = (paso) => ({ ...paso, oculto: true });
  const automatico = (paso) => ({ ...paso, automatico: true });
  const solicitud = (minuto, de, a, estado = "pending") => ({
    minuto, de, tipo: "purchase_intent", estado, condiciones: { buyerId: uid(de), sellerId: uid(a), productId: uid(700) },
  });
  const sinCondiciones = (paso) => ({ ...paso, condiciones: null });
  const venta = (minuto, compra, vende, inicia) => ({ minuto, compra, vende, inicia });
  const rechazo = (minuto) => ({ minuto, rechaza: true });
  let numeroChat = 5100;
  async function conversar([comprador, vendedor], pasos) {
    const chat = uid(numeroChat++);
    await db.query("INSERT INTO public.chats VALUES ($1, $2, $3)", [chat, uid(comprador), uid(vendedor)]);
    for (const paso of pasos) {
      const momento = `${semanaInicio} + interval '${paso.minuto} minutes'`;
      if (paso.rechaza) {
        const mensaje = await valor(`UPDATE public.messages SET intent_status = 'rejected'
          WHERE chat_id = $1 AND message_type = 'purchase_intent' RETURNING id AS valor`, [chat]);
        // El disparador anota la hora real; aquí se mueve a la semana del caso.
        assert.equal(await valor(`SELECT rechazada_en > now() - interval '1 minute' AS valor
          FROM ${privada}.solicitudes_rechazadas WHERE mensaje_id = $1`, [mensaje]), true);
        await db.query(`UPDATE ${privada}.solicitudes_rechazadas SET rechazada_en = ${momento} WHERE mensaje_id = $1`, [mensaje]);
      } else if (paso.inicia) {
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

  // [caso, consultas/respondidas acumuladas, [figura como comprador, figura como vendedor], pasos]
  const casos = [
    // Consulta: la primera vez que una persona le pregunta a la otra en su chat.
    ["una conversación de la semana anterior que sigue", "10/5", [1, 20], [texto(-2880, 1), texto(-2870, 20), texto(30, 1)]],
    ["sigue una que empezó con una solicitud antigua, sin condiciones", "10/5", [3, 20], [sinCondiciones(solicitud(-2880, 3, 20)), texto(60, 3)]],
    ["sigue una cuyo primer mensaje se ocultó después", "10/5", [4, 20], [oculto(texto(-2880, 4)), texto(60, 4)]],
    ["un mensaje oculto", "10/5", [5, 20], [oculto(texto(60, 5))]],
    ["le pregunta a una cuenta interna", "10/5", [2, interno], [texto(60, 2), texto(70, interno)]],
    ["su primera solicitud llegó cuando la semana ya había terminado", "10/5", [1, 16], [texto(100, 16), solicitud(10140, 1, 16)]],
    ["se ocultó el primer mensaje: cuenta desde el siguiente", "11/6", [1, 17], [oculto(texto(100, 1)), texto(110, 1), texto(1545, 17)]],
    ["antes solo había un aviso automático", "12/7", [2, 17], [automatico(texto(-2880, 2)), texto(100, 2), texto(106, 17)]],
    // La pareja comparte un solo chat aunque después compre quien vendía.
    ["quien vendía ahora pide comprar", "13/8", [2, 14], [texto(-30000, 2), texto(-29990, 14), solicitud(60, 14, 2), texto(75, 2)]],
    ["empieza con la solicitud de quien figura como vendedor", "14/9", [3, 15], [solicitud(100, 15, 3), texto(120, 3)]],
    ["la misma, sin condiciones guardadas", "14/9", [3, 16], [sinCondiciones(solicitud(100, 16, 3)), texto(120, 3)]],
    // Un texto no dice sobre qué publicación es: solo es consulta si con él empieza quien figura como comprador.
    ["empieza a escribir quien figura como vendedor", "14/9", [4, 16], [texto(100, 16), texto(110, 4)]],
    ["empieza quien figura como vendedor y después le piden comprar", "15/10", [4, 15], [texto(100, 15), texto(110, 4), solicitud(120, 4, 15), texto(135, 15)]],
    ["lo que escribió primero quien figura como vendedor se ocultó", "15/10", [3, 17], [oculto(texto(90, 17)), texto(100, 3), texto(115, 17)]],
    ["lo primero de quien figura como vendedor fue un aviso automático", "16/11", [5, 17], [automatico(texto(90, 17)), texto(100, 5), texto(115, 17)]],
    // Respuesta: escribir, aceptar o rechazar la solicitud, o proponer la venta.
    ["acepta la solicitud con el botón", "17/12", [1, 18], [solicitud(200, 1, 18, "accepted"), venta(202, 1, 18, 18)]],
    ["propone la venta sin escribir", "18/13", [2, 18], [texto(200, 2), venta(203, 2, 18, 18)]],
    ["rechaza con el botón", "19/14", [4, 18], [solicitud(200, 4, 18), rechazo(205)]],
    ["la venta la propone quien compra", "20/14", [3, 18], [texto(200, 3), venta(203, 3, 18, 3)]],
    ["en vez de responder, propone comprarle algo a quien preguntó", "21/14", [3, 19], [texto(200, 3), venta(203, 19, 3, 19)]],
    ["la respuesta está oculta", "22/14", [4, 19], [texto(200, 4), oculto(texto(210, 19))]],
    ["acepta cuando ya pasaron 24 h", "23/14", [2, 19], [solicitud(200, 2, 19, "accepted"), venta(1641, 2, 19, 19)]],
    ["rechaza cuando ya pasaron 24 h", "24/14", [1, 19], [solicitud(200, 1, 19), rechazo(1641)]],
    ["pregunta, y a la solicitud de la otra persona le dice que no", "26/15", [5, 18], [texto(200, 5), solicitud(210, 18, 5), rechazo(215)]],
    ["un rechazo anterior a la migración, sin hora", "27/15", [2, 16], [solicitud(200, 2, 16, "rejected")]],
  ];
  for (const [caso, esperado, pareja, pasos] of casos) {
    await conversar(pareja, pasos);
    assert.equal(await cifraRespuesta(), esperado, caso);
  }
  // 2, 3, 5, 5, 6, 15, 15, 15, 20, 30, 60, 120, 1435, 1439 y 1440 minutos: los botones también entran en la mediana.
  assert.equal((await como(admin, rpcRespuesta)).mediana_minutos, 15);

  // La hora del rechazo se anota una vez, solo al rechazar, aunque quien actualiza no pueda ver el esquema privado.
  const pendiente = await valor(`INSERT INTO public.messages (chat_id, autor_id, message_type, created_at, intent_status)
    VALUES ($1, $2, 'purchase_intent', now(), 'pending') RETURNING id AS valor`, [uid(5100), uid(1)]);
  const anotada = () => valor(`SELECT rechazada_en::text AS valor FROM ${privada}.solicitudes_rechazadas WHERE mensaje_id = $1`, [pendiente]);
  const pasarA = (estado) => como(null, "UPDATE public.messages SET intent_status = $2 WHERE id = $1 RETURNING intent_status AS valor",
    [pendiente, estado], { rol: "service_role" });
  await db.exec("GRANT SELECT, UPDATE ON public.messages TO service_role");
  await pasarA("accepted");
  assert.equal(await anotada(), undefined);
  await pasarA("rejected");
  const primera = await anotada();
  assert.ok(primera);
  await pasarA("rejected");
  assert.equal(await anotada(), primera);
  for (const rol of ["authenticated", "service_role"]) {
    await assert.rejects(() => como(admin, `SELECT count(*) AS valor FROM ${privada}.solicitudes_rechazadas`, [], { rol }), denegado);
  }
  await db.query("DELETE FROM public.messages WHERE id = $1", [pendiente]);
  assert.equal(await anotada(), undefined);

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
  assert.equal(await valor(`SELECT to_regclass('${privada}.solicitudes_rechazadas') AS valor`), null);
  assert.equal(await valor("SELECT count(*)::int AS valor FROM pg_trigger WHERE tgrelid = 'public.messages'::regclass AND NOT tgisinternal"), 0);
  for (const { proname } of cuerposAnteriores) {
    await db.exec(`CREATE OR REPLACE FUNCTION public.${proname}() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$`);
    await assert.rejects(() => cargar(`../supabase/migrations/${definiciones}.sql`), new RegExp(`revisado: ${proname}$`));
    await db.exec("ROLLBACK");
    await cargar(`../docs/rollback/${definiciones}_rollback.sql`);
  }
  // Al volver a aplicarla faltan las horas de rechazo que borró la vuelta atrás.
  await cargar(`../supabase/migrations/${definiciones}.sql`);
  assert.equal(await cifraRespuesta(), "27/13");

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
