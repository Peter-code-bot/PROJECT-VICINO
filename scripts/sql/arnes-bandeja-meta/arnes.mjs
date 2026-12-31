// Arnes local de la bandeja de Instagram y Messenger: Postgres embebido
// (PGlite, con pgcrypto), lo minimo de Supabase que la migracion toca, y los
// RPC con roles reales. Los mensajes son inventados y nada toca produccion.
//
//   node scripts/sql/arnes-bandeja-meta/arnes.mjs
//
// Mismo patron que scripts/sql/arnes-bandeja-whatsapp/arnes.mjs. La migracion
// de WhatsApp se aplica primero, como en la base real: las dos conviven.
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { funcionDe, funcionesQueEscribe, sinCargar } from "../../lib/migraciones.mjs";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.join(AQUI, "..", "..", "..");
const MIGRACIONES = path.join(RAIZ, "supabase", "migrations");
const leerMigracion = (n) => fs.readFileSync(path.join(MIGRACIONES, n), "utf8");
const MIGRACION = "20261222235500_bandeja_meta.sql";
const REVERSION = path.join(RAIZ, "docs", "rollback", "20261222235500_bandeja_meta_rollback.sql");
// La segunda: cambia dos funciones de la primera.
const SEGUNDA = "20261223235800_redes_edicion_y_visto.sql";
const REVERSION_SEGUNDA = path.join(RAIZ, "docs", "rollback", "20261223235800_redes_edicion_y_visto_rollback.sql");
// Las que siguieron, en su orden. La de soltar y la de borrar vuelven a escribir funciones de la primera, y necesitan las otras.
const SIGUIENTES = [
  "20261228000000_redes_del_vendedor.sql", "20261228001000_redes_soltar_una_cuenta.sql", "20261229000300_avisos_de_meta.sql",
  "20261231000600_redes_whatsapp_al_dia.sql", "20261231001100_borrar_en_las_redes.sql",
  "20261231004500_redes_respuestas_automaticas.sql", "20261231006000_bitacora_al_desconectar_una_cuenta.sql",
];
// La de borrar cambia tambien la bandeja de WhatsApp, y se detiene si no esta como la dejaron estas.
const DE_WHATSAPP = [
  "20261222003000_whatsapp_envio_y_cierre.sql", "20261223235500_whatsapp_estado_por_id_propio.sql",
  "20261227000700_whatsapp_sin_numero.sql", "20261227000800_whatsapp_telefono_y_ediciones.sql",
];
const sinExtension = (archivo) => path.basename(archivo, ".sql");
// La regla de cuenta que comparte el chat, el nombre con que se ve una tienda y la baja de una cuenta, tal cual estan en sus migraciones.
const DE_OTRAS = [
  funcionDe("20260912120000_suspension_impide_escribir", "vicino_guard.cuenta_suspendida"),
  funcionDe("20261003213000_identidad_publica_modo_tienda", "public.profile_public_name"),
  funcionDe("20261223233000_baja_conserva_disputas", "public.delete_user_data"),
  "REVOKE ALL ON FUNCTION public.delete_user_data(uuid) FROM PUBLIC, anon, authenticated;",
  "GRANT EXECUTE ON FUNCTION public.delete_user_data(uuid) TO service_role;",
].join("\n");

const A = "00000000-0000-4000-8000-00000000000a"; // negocio con pagina e Instagram
const B = "00000000-0000-4000-8000-00000000000b"; // otro negocio
const C = "00000000-0000-4000-8000-00000000000c"; // comprador (no vendedor)
const D = "00000000-0000-4000-8000-00000000000d"; // admin
const SECRETO = "secreto-de-prueba";
const PAGINA = "100200300400500";
const IG = "17841400000000001";
const PAGINA_B = "100200300400999";
const CLIENTE_MS = "7000000000000001"; // PSID
const CLIENTE_IG = "8000000000000001"; // IGSID
const HACE_UNA_HORA = Date.now() - 3600_000;

const firmar = (cuerpo, secreto = SECRETO) => "sha256=" + crypto.createHmac("sha256", secreto).update(cuerpo, "utf8").digest("hex");
let folio = 0;
const nuevoMid = (prefijo = "m") => `${prefijo}_${String(++folio).padStart(6, "0")}AbCdEf-_=`;

/** Como lo escribe Meta: todo en ASCII, con cada letra de fuera como \uXXXX. */
const soloAscii = (json) => json.replace(/[^\x00-\x7f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
/** Un aviso de Meta: `object` y los eventos de una sola cuenta. */
const aviso = (plataforma, eventos, cuenta) =>
  JSON.stringify({
    object: plataforma === "instagram" ? "instagram" : "page",
    entry: [{ id: cuenta ?? (plataforma === "instagram" ? IG : PAGINA), time: Date.now(), messaging: eventos }],
  });
const lados = (plataforma, { eco = false, contacto, cuenta } = {}) => {
  const propia = cuenta ?? (plataforma === "instagram" ? IG : PAGINA);
  const otra = contacto ?? (plataforma === "instagram" ? CLIENTE_IG : CLIENTE_MS);
  return eco ? { sender: { id: propia }, recipient: { id: otra } } : { sender: { id: otra }, recipient: { id: propia } };
};
const mensaje = (plataforma, message, { ts = HACE_UNA_HORA, ...resto } = {}) => ({
  ...lados(plataforma, { eco: message.is_echo === true, ...resto }),
  timestamp: ts,
  message,
});

let fallos = 0;
let total = 0;
const ok = (cond, msg, detalle) => {
  total++;
  if (cond) console.log("  ok  ", msg);
  else {
    fallos++;
    console.log("  FALLO", msg, detalle === undefined ? "" : JSON.stringify(detalle));
  }
};

async function principal() {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  const q = async (sql, params) => (await db.query(sql, params)).rows;

  async function como(rol, sub, sql, params) {
    await q("BEGIN");
    try {
      await q(`SET LOCAL ROLE ${rol}`);
      await q(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(sub ? { sub, role: rol } : { role: rol })]);
      const filas = await q(sql, params);
      await q("COMMIT");
      return filas;
    } catch (e) {
      await q("ROLLBACK");
      throw e;
    }
  }
  async function esperaError(rol, sub, sql, params, codigo, msg) {
    try {
      await como(rol, sub, sql, params);
      ok(false, msg, "no lanzo error");
      return null;
    } catch (e) {
      ok(e.code === codigo, `${msg} [${e.code}: ${String(e.message).slice(0, 90)}]`, e.code);
      return e;
    }
  }
  const ingerir = async (cuerpo, firma = firmar(cuerpo)) =>
    (await como("anon", null, `SELECT public.ingerir_webhook_meta($1,$2) r`, [firma, cuerpo]))[0].r;
  const preparar = async (quien, conv, texto) =>
    (await como("authenticated", quien, `SELECT public.preparar_envio_meta($1,$2) r`, [conv, texto]))[0].r;
  const cerrar = async (quien, id, mid, codigo = null, detalle = null) =>
    (await como("authenticated", quien, `SELECT public.cerrar_envio_meta($1,$2,$3,$4) r`, [id, mid, codigo, detalle]))[0].r;
  const filaMsg = async (id) => (await q(`SELECT * FROM public.mensajes_meta WHERE id = $1`, [id]))[0];
  const porMid = async (mid) => (await q(`SELECT * FROM public.mensajes_meta WHERE mid = $1`, [mid]))[0];
  const conv = async (contacto) => (await q(`SELECT * FROM public.conversaciones_meta WHERE contacto_id = $1`, [contacto]))[0];

  console.log("== imitando lo minimo de Supabase");
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA vault; CREATE SCHEMA vicino_guard; CREATE SCHEMA cron;
    GRANT USAGE ON SCHEMA extensions, public, auth, vicino_guard TO anon, authenticated;
    -- Como en Supabase: lo que se crea en public nace abierto a los roles del cliente.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
      SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid $f$;
    CREATE TABLE vault.secrets (id uuid primary key default gen_random_uuid(), name text, secret text, created_at timestamptz default now());
    CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret, created_at FROM vault.secrets;
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE TABLE cron.job (jobname text primary key, schedule text not null, command text not null);
    CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS $f$
      INSERT INTO cron.job VALUES ($1, $2, $3); SELECT 1::bigint $f$;
    CREATE FUNCTION cron.unschedule(job_name text) RETURNS boolean LANGUAGE sql AS $f$
      DELETE FROM cron.job WHERE jobname = $1; SELECT true $f$;
    CREATE TABLE public.profiles (id uuid primary key, nombre text not null default '', username text unique, nombre_negocio text, seller_type text,
      es_vendedor boolean default false, is_hidden boolean not null default false, created_at timestamptz default now());
    CREATE TABLE public.user_roles (user_id uuid not null references public.profiles(id) on delete cascade, role public.app_role not null);
    CREATE TABLE public.audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, action text not null, target_type text, target_id text, metadata jsonb);
    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $f$
      BEGIN RETURN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role); END $f$;
    CREATE PUBLICATION supabase_realtime;
    INSERT INTO public.profiles (id, nombre, username, es_vendedor) VALUES
      ('${A}', 'Ana', 'panaderia_ana', true), ('${B}', 'Beto', 'taller_beto', true), ('${C}', 'Carla', 'carla', false), ('${D}', 'Admin', 'admin', false);
    INSERT INTO public.user_roles VALUES ('${D}', 'admin');
  `);
  await db.exec(DE_OTRAS);

  console.log("== aplicando las migraciones");
  await db.exec(`BEGIN;\n${leerMigracion("20261217100000_bandeja_whatsapp.sql")}\nCOMMIT;`);
  const segunda = leerMigracion(SEGUNDA);
  let antesDeTiempo;
  try {
    await db.exec(`BEGIN;\n${segunda}\nCOMMIT;`);
  } catch (e) {
    antesDeTiempo = e;
    await db.exec("ROLLBACK");
  }
  ok(/20261222235500/.test(antesDeTiempo?.message ?? ""), "la segunda no entra sin la primera, y dice cual falta", antesDeTiempo?.message);
  const sql = leerMigracion(MIGRACION);
  ok(!/[^\x00-\x7f]/.test(sql), "la migracion es ASCII puro");
  await db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
  await db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
  ok(true, "se aplica, y se puede repetir");
  const cuerpos = async () =>
    JSON.stringify(await q(`SELECT p.oid::regprocedure::text f, md5(p.prosrc) h, p.prosecdef, p.proconfig, p.proacl::text FROM pg_proc p
       WHERE p.proname LIKE '%\\_meta' OR p.proname LIKE 'meta\\_%' ORDER BY 1`));
  const deLaPrimera = await cuerpos();
  ok(!/[^\x00-\x7f]/.test(segunda), "la segunda tambien es ASCII puro");
  await db.exec(`BEGIN;\n${segunda}\nCOMMIT;`);
  await db.exec(`BEGIN;\n${segunda}\nCOMMIT;`);
  const sinCuerpo = (lista) => JSON.stringify(JSON.parse(lista).map(({ h, ...resto }) => resto));
  const deLaSegunda = await cuerpos();
  const cambiadas = JSON.parse(deLaSegunda).filter((f, i) => f.h !== JSON.parse(deLaPrimera)[i].h).map((f) => f.f);
  ok(JSON.stringify(cambiadas) === JSON.stringify(["marcar_leida_conversacion_meta(uuid)", "meta_ingerir_evento(text,text,jsonb)"]), "la segunda cambia el cuerpo de dos funciones", cambiadas);
  ok(sinCuerpo(deLaSegunda) === sinCuerpo(deLaPrimera), "y ni sus permisos ni como se ejecutan");
  for (const archivo of DE_WHATSAPP) await db.exec(`BEGIN;\n${leerMigracion(archivo)}\nCOMMIT;`);
  await db.exec(funcionDe("20261223160000_bitacora_comunidades_y_whatsapp", "public.eliminar_canal_whatsapp"));
  for (const archivo of SIGUIENTES) await db.exec(`BEGIN;\n${leerMigracion(archivo)}\nCOMMIT;`);
  // Si otra vuelve a escribir una de estas funciones y no esta en SIGUIENTES, se estaria probando la de antes.
  const suyas = funcionesQueEscribe(sinExtension(MIGRACION));
  const faltan = sinCargar([MIGRACION, SEGUNDA, ...SIGUIENTES].map(sinExtension), (funcion) => suyas.includes(funcion));
  ok(faltan.length === 0, "las funciones que se prueban son las de hoy", faltan);

  console.log("== privilegios y forma");
  const priv = await q(`SELECT grantee, table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) p
      FROM information_schema.table_privileges
     WHERE table_name LIKE '%\\_meta' AND grantee IN ('anon','authenticated') GROUP BY 1,2 ORDER BY 2`);
  ok(
    JSON.stringify(priv) ===
      JSON.stringify(["canales_meta", "conversaciones_meta"].map((table_name) => ({ grantee: "authenticated", table_name, p: "SELECT" }))),
    "el cliente solo lee dos tablas enteras; anon y los avisos, nada",
    priv,
  );
  const deMensajes = async (rol) =>
    (await q(`SELECT a.attname c FROM pg_attribute a WHERE a.attrelid = 'public.mensajes_meta'::regclass AND a.attnum > 0
       AND NOT a.attisdropped AND NOT has_column_privilege($1, a.attrelid, a.attnum, 'SELECT') ORDER BY 1`, [rol])).map((f) => f.c);
  ok(JSON.stringify(await deMensajes("authenticated")) === JSON.stringify(["error_detalle"]), "de los mensajes, todo menos el detalle tecnico", await deMensajes("authenticated"));
  ok((await deMensajes("anon")).length === 14, "y anon, ninguna columna", await deMensajes("anon"));
  const rls = await q(`SELECT tablename FROM pg_tables WHERE rowsecurity AND tablename LIKE '%\\_meta' ORDER BY 1`);
  ok(rls.length === 4, "RLS encendida en las 4 tablas", rls);
  const ejecuta = async (rol) =>
    (await q(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND (p.proname LIKE '%\\_meta' OR p.proname LIKE 'meta\\_%') AND has_function_privilege($1, p.oid, 'EXECUTE') ORDER BY 1`, [rol])).map((r) => r.proname);
  ok(JSON.stringify(await ejecuta("anon")) === JSON.stringify(["ingerir_webhook_meta"]), "anon solo ejecuta ingerir", await ejecuta("anon"));
  ok(
    JSON.stringify(await ejecuta("authenticated")) ===
      JSON.stringify([
        "cambiar_estado_canal_meta", "cerrar_envio_meta", "conectar_canal_meta", "eliminar_canal_meta", "guardar_perfil_conversacion_meta",
        "ingerir_webhook_meta", "marcar_leida_conversacion_meta", "preparar_envio_meta",
      ]),
    "authenticated no ejecuta los ayudantes",
    await ejecuta("authenticated"),
  );
  const sueltas = await q(`SELECT proname FROM pg_proc WHERE (proname LIKE '%\\_meta' OR proname LIKE 'meta\\_%') AND NOT (coalesce(proconfig, '{}') @> ARRAY['search_path=""'])`);
  ok(sueltas.length === 0, "todas las funciones fijan search_path vacio", sueltas);
  const pub = (await q(`SELECT tablename FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename LIKE '%\\_meta' ORDER BY 1`)).map((r) => r.tablename);
  ok(JSON.stringify(pub) === JSON.stringify(["conversaciones_meta", "mensajes_meta"]), "en vivo: conversaciones y mensajes", pub);

  console.log("== el equipo conecta las cuentas");
  const conectar = `SELECT public.conectar_canal_meta($1,$2,$3,$4,$5) id`;
  await esperaError("authenticated", A, conectar, [A, "messenger", PAGINA, PAGINA, "Panaderia Ana"], "42501", "un vendedor no se conecta solo");
  await esperaError("authenticated", D, conectar, [C, "messenger", PAGINA, PAGINA, null], "22023", "no a un perfil sin modo vendedor");
  await esperaError("authenticated", D, conectar, [A, "telegram", PAGINA, PAGINA, null], "22023", "solo instagram o messenger");
  await esperaError("authenticated", D, conectar, [A, "messenger", "abc", PAGINA, null], "22023", "id con letras");
  await esperaError("authenticated", D, conectar, [A, "messenger", PAGINA_B, PAGINA, null], "22023", "en messenger la cuenta es la pagina");
  const canalMs = (await como("authenticated", D, conectar, [A, "messenger", PAGINA, PAGINA, " Panaderia Ana "]))[0].id;
  const canalIg = (await como("authenticated", D, conectar, [A, "instagram", IG, PAGINA, "@panaderia.ana"]))[0].id;
  ok(canalMs !== canalIg, "Ana queda con Messenger e Instagram");
  ok((await como("authenticated", D, conectar, [A, "messenger", PAGINA, PAGINA, "Panaderia Ana"]))[0].id === canalMs, "repetirlo no crea otro");
  // Dos admins con la misma pagina a la vez: sin el candado, los dos pasarian la
  // comprobacion y el segundo creeria haberla conectado a su negocio.
  const [{ candados }] = await como("authenticated", D, `SELECT public.conectar_canal_meta($1,'messenger',$2,$2,'Panaderia Ana') id,
      (SELECT count(*)::int FROM pg_locks WHERE locktype = 'advisory') candados`, [A, PAGINA]);
  ok(candados === 1, "conectar va de uno en uno", candados);
  await esperaError("authenticated", D, conectar, [B, "messenger", PAGINA, PAGINA, null], "23505", "la misma pagina no va a otro negocio");
  await esperaError("authenticated", D, conectar, [A, "messenger", PAGINA_B, PAGINA_B, null], "23505", "un negocio, una pagina");
  ok((await como("authenticated", A, `SELECT nombre_mostrado FROM public.canales_meta ORDER BY plataforma`)).length === 2, "Ana ve sus dos canales");
  ok((await como("authenticated", B, `SELECT id FROM public.canales_meta`)).length === 0, "Beto no ve los de Ana");
  ok((await como("authenticated", D, `SELECT id FROM public.canales_meta`)).length === 2, "el admin los ve");

  console.log("== firma");
  const hola = aviso("messenger", [mensaje("messenger", { mid: nuevoMid(), text: "Hola, tienen pan?" })]);
  await esperaError("anon", null, `SELECT public.ingerir_webhook_meta($1,$2)`, [firmar(hola), hola], "55000", "sin secreto en el Vault");
  await q(`INSERT INTO vault.secrets (name, secret) VALUES ('whatsapp_app_secret', $1)`, [SECRETO]);
  for (const [firma, nombre] of [[null, "sin firma"], ["sha256=zz", "mal formada"], [firmar(hola, "otro"), "de otro secreto"], [firmar(hola + " "), "de otro cuerpo"]]) {
    await esperaError("anon", null, `SELECT public.ingerir_webhook_meta($1,$2)`, [firma, hola], "P0401", `firma ${nombre}`);
  }
  const noEsJson = await ingerir("{no").catch((e) => ({ error: e.code }));
  ok(noEsJson.fallidos === 1 && noEsJson.codigo === "22P02", "un cuerpo firmado que no se entiende se acepta y se avisa: repetirlo daria lo mismo", noEsJson);
  ok((await q(`SELECT count(*)::int n FROM public.eventos_webhook_meta`))[0].n === 0, "nada quedo escrito");
  let r = await ingerir(hola);
  ok(r.nuevos === 1 && r.duplicado === false, "sirve el secreto de WhatsApp: es la misma app de Meta", r);
  await q(`INSERT INTO vault.secrets (name, secret) VALUES ('meta_app_secret', 'uno-propio')`);
  const conPropio = aviso("messenger", [mensaje("messenger", { mid: nuevoMid(), text: "y conchas?" })]);
  await esperaError("anon", null, `SELECT public.ingerir_webhook_meta($1,$2)`, [firmar(conPropio), conPropio], "P0401", "con meta_app_secret, manda ese");
  ok((await ingerir(conPropio, firmar(conPropio, "uno-propio"))).nuevos === 1, "y con el se acepta");
  await q(`DELETE FROM vault.secrets WHERE name = 'meta_app_secret'`);

  console.log("== entrantes");
  r = await ingerir(hola);
  ok(r.duplicado === true && r.nuevos === 0, "el mismo aviso dos veces cuenta una", r);
  const repetido = nuevoMid("ig");
  r = await ingerir(aviso("instagram", [mensaje("instagram", { mid: repetido, text: "Buenas" }), mensaje("instagram", { mid: repetido, text: "Buenas" })]));
  ok(r.nuevos === 1 && r.ignorados === 1, "el mismo mensaje dos veces en un aviso cuenta una", r);
  const eventos = await q(`SELECT * FROM public.eventos_webhook_meta`);
  ok(!JSON.stringify(eventos).includes("Buenas") && !("cuerpo" in eventos[0]), "de cada aviso queda su huella y sus conteos, no su contenido", Object.keys(eventos[0]));
  const tipos = [
    [{ attachments: [{ type: "image", payload: { url: "https://cdn.example/foto" } }] }, "image", null],
    [{ attachments: [{ type: "audio", payload: { url: "https://cdn.example/a" } }] }, "audio", null],
    [{ text: "mira", attachments: [{ type: "ig_reel", payload: { url: "https://cdn.example/r" } }] }, "share", "mira"],
    [{ attachments: [{ type: "story_mention", payload: { url: "https://cdn.example/s" } }] }, "story_mention", null],
    [{ text: "que rico", reply_to: { story: { url: "https://cdn.example/s", id: "1" } } }, "story_reply", "que rico"],
    [{ is_unsupported: true }, "unsupported", null],
    [{ attachments: [{ type: "algo_nuevo" }] }, "unknown", null],
  ];
  for (const [i, [cuerpo, tipo, texto]] of tipos.entries()) {
    const mid = nuevoMid("ig");
    await ingerir(aviso("instagram", [mensaje("instagram", { mid, ...cuerpo }, { ts: HACE_UNA_HORA + 1000 * (i + 1) })]));
    const fila = await porMid(mid);
    ok(fila?.tipo === tipo && fila.texto === texto, `${Object.keys(cuerpo).join("+")} -> ${tipo}`, fila && [fila.tipo, fila.texto]);
  }
  ok(!JSON.stringify(await q(`SELECT * FROM public.mensajes_meta`)).includes("cdn.example"), "no se guarda ninguna direccion de adjunto");
  let cIg = await conv(CLIENTE_IG);
  ok(cIg.no_leidos === 8 && cIg.ultimo_mensaje_texto === "[unknown]" && cIg.plataforma === "instagram", "la lista: sin leer y ultimo mensaje", cIg);
  const midPostback = nuevoMid();
  r = await ingerir(aviso("messenger", [{ ...lados("messenger"), timestamp: String(Math.floor(HACE_UNA_HORA / 1000) + 5), postback: { mid: midPostback, title: "Ver precios", payload: "PRECIOS" } }]));
  const boton = await porMid(midPostback);
  ok(r.nuevos === 1 && boton.tipo === "postback" && boton.texto === "Ver precios", "un boton cuenta como mensaje suyo", boton);
  ok(Math.abs(new Date(boton.marca_tiempo).getTime() - (HACE_UNA_HORA + 5000)) < 1000, "su hora en segundos se entiende igual que en milisegundos", boton.marca_tiempo);
  const midFuturo = nuevoMid();
  await ingerir(aviso("messenger", [mensaje("messenger", { mid: midFuturo, text: "del futuro" }, { ts: Date.now() + 86400_000 * 30, contacto: "7000000000000009" })]));
  ok(new Date((await porMid(midFuturo)).marca_tiempo).getTime() < Date.now() + 6 * 60_000, "una hora del futuro no deja la ventana abierta un mes");
  const largo = nuevoMid();
  await ingerir(aviso("messenger", [mensaje("messenger", { mid: largo, text: "x".repeat(25_000) }, { contacto: "7000000000000009" })]));
  ok((await porMid(largo)).texto.length === 20_000, "un texto enorme se recorta en vez de perderse");
  const conNul = nuevoMid();
  await ingerir(aviso("messenger", [mensaje("messenger", { mid: conNul, text: "con nulo \u0000 dentro" }, { contacto: "7000000000000009" })]));
  ok((await porMid(conNul))?.texto === "con nulo  dentro", "un caracter nulo no tira el aviso");
  // Lo que JSON admite y jsonb no. Un 400 aqui haria que Meta lo repitiera igual
  // hasta dar de baja la pagina.
  for (const [nombre, escrito, guardado] of [
    ["dos nulos seguidos", "a\u0000\u0000b", "ab"],
    ["un nulo tras una barra", "c:\\\u0000d", "c:\\d"],
    ["un nulo, y \\u0000 escrito por la persona", "\\u0000 y \u0000 fin", "\\u0000 y  fin"],
    ["medio emoji al final", "hola \ud83d", "hola"],
    ["la otra mitad al principio", "\ude00 hola", "hola"],
    ["medio emoji pegado a uno entero", "\ud83d\ud83d\ude00 si", "\ud83d\ude00 si"],
  ]) {
    const mid = nuevoMid();
    r = await ingerir(soloAscii(aviso("messenger", [mensaje("messenger", { mid, text: escrito }, { contacto: "7000000000000009" })]))).catch((e) => ({ error: e.code }));
    ok(r.nuevos === 1 && (await porMid(mid))?.texto === guardado, nombre, [r, (await porMid(mid))?.texto]);
  }

  console.log("== lo que no es para la bandeja");
  for (const [nombre, evento] of [
    ["una reaccion", { ...lados("instagram"), timestamp: HACE_UNA_HORA, reaction: { mid: repetido, action: "react", emoji: "x" } }],
    ["un mensaje sin mid", mensaje("instagram", { text: "sin id" })],
    ["un remitente que no es un id", mensaje("instagram", { mid: nuevoMid("ig"), text: "x" }, { contacto: "abc" })],
    ["la cuenta escribiendose a si misma", mensaje("instagram", { mid: nuevoMid("ig"), text: "x" }, { contacto: IG })],
  ]) {
    r = await ingerir(aviso("instagram", [evento]));
    ok(r.ignorados === 1 && r.nuevos === 0, nombre, r);
  }
  r = await ingerir(aviso("messenger", [mensaje("messenger", { mid: nuevoMid(), text: "secreto ajeno" }, { cuenta: "999999999999" })], "999999999999"));
  ok(r.sin_canal === 1 && r.nuevos === 0 && !(await conv("999999999999")), "una pagina sin conectar no guarda nada", r);
  r = await ingerir(aviso("instagram", [mensaje("instagram", { mid: nuevoMid("ig"), text: "x" }, { cuenta: PAGINA })], PAGINA));
  ok(r.sin_canal === 1, "la pagina no pasa por cuenta de Instagram", r);
  r = await ingerir(JSON.stringify({ object: "page", entry: [{ id: PAGINA, standby: [mensaje("messenger", { mid: nuevoMid(), text: "x" })] }] }));
  ok(r.en_espera === 1 && r.nuevos === 0, "si otra app lleva la conversacion, se cuenta y no se guarda", r);
  for (const cuerpo of [{ object: "whatsapp_business_account", entry: [] }, { object: "page", entry: { no: "lista" } }, { object: "page", entry: [7, null, { id: PAGINA, messaging: ["x", null, {}] }] }, []]) {
    r = await ingerir(JSON.stringify(cuerpo));
    ok(r.nuevos === 0 && r.ignorados >= 1, `forma rara sin romper: ${JSON.stringify(cuerpo).slice(0, 50)}`, r);
  }

  await q(`ALTER TABLE public.mensajes_meta ADD CONSTRAINT solo_de_prueba CHECK (texto IS DISTINCT FROM 'veneno')`);
  const bueno = nuevoMid();
  r = await ingerir(aviso("messenger", ["veneno", "detras del malo"].map((text, i) => mensaje("messenger", { mid: i ? bueno : nuevoMid(), text }, { contacto: "7000000000000009" }))));
  ok(r.fallidos === 1 && r.codigo === "23514" && r.nuevos === 1 && Boolean(await porMid(bueno)), "un evento que la base no admite no tira a los demas, y dice su codigo", r);
  await q(`ALTER TABLE public.mensajes_meta DROP CONSTRAINT solo_de_prueba`);

  console.log("== quien ve que");
  ok((await como("authenticated", A, `SELECT id FROM public.conversaciones_meta`)).length === 3, "Ana ve sus conversaciones");
  for (const [quien, nombre] of [[B, "otro negocio"], [D, "el admin"]]) {
    ok((await como("authenticated", quien, `SELECT id FROM public.conversaciones_meta`)).length === 0, `${nombre} no ve conversaciones`);
    ok((await como("authenticated", quien, `SELECT id FROM public.mensajes_meta`)).length === 0, `${nombre} no ve mensajes`);
  }
  await esperaError("anon", null, `SELECT * FROM public.mensajes_meta`, [], "42501", "anon no lee mensajes");
  await esperaError("authenticated", A, `SELECT * FROM public.eventos_webhook_meta`, [], "42501", "nadie lee los avisos");
  await esperaError("authenticated", A, `UPDATE public.conversaciones_meta SET no_leidos = 0`, [], "42501", "ni escribe directo");
  await esperaError("authenticated", A, `INSERT INTO public.mensajes_meta (conversacion_id, negocio_id, direccion, tipo, estado, marca_tiempo) VALUES ($1,$2,'saliente','text','enviado',now())`, [cIg.id, A], "42501", "ni inventa un mensaje");

  console.log("== contestar");
  const cMs = await conv(CLIENTE_MS);
  await esperaError("authenticated", B, `SELECT public.preparar_envio_meta($1,$2)`, [cMs.id, "hola"], "P0002", "otro negocio no contesta");
  await esperaError("authenticated", A, `SELECT public.preparar_envio_meta($1,$2)`, [cMs.id, "   "], "22023", "vacio");
  await esperaError("authenticated", A, `SELECT public.preparar_envio_meta($1,$2)`, [cMs.id, "x".repeat(2001)], "22023", "Messenger: 2001 caracteres");
  await esperaError("authenticated", A, `SELECT public.preparar_envio_meta($1,$2)`, [cIg.id, "\u00f1".repeat(501)], "22023", "Instagram: 501 enies son 1002 bytes");
  let p = await preparar(A, cMs.id, "  Si,\r\nrecien hecho  ");
  ok(p.plataforma === "messenger" && p.pagina_id === PAGINA && p.contacto_id === CLIENTE_MS && p.texto === "Si,\nrecien hecho", "preparar da a donde y que mandar", p);
  let fila = await filaMsg(p.mensaje_id);
  ok(fila.estado === "pendiente" && fila.mid === null && fila.enviado_por === A, "queda pendiente y con autor", fila);
  ok((await conv(CLIENTE_MS)).ultimo_mensaje_texto !== "Si,\nrecien hecho", "lo pendiente todavia no sale en la lista");
  ok((await cerrar(B, p.mensaje_id, nuevoMid())) === false, "otro negocio no lo cierra");
  await esperaError("authenticated", A, `SELECT public.cerrar_envio_meta($1,$2)`, [p.mensaje_id, "con espacios"], "22023", "identificador invalido");
  const midEnviado = nuevoMid();
  ok((await cerrar(A, p.mensaje_id, midEnviado)) === true && (await filaMsg(p.mensaje_id)).estado === "enviado", "cerrar lo deja enviado");
  ok((await conv(CLIENTE_MS)).ultimo_mensaje_texto === "Si,\nrecien hecho", "y ya es el ultimo de la lista");
  ok((await cerrar(A, p.mensaje_id, midEnviado)) === true, "cerrarlo otra vez no lo cambia");
  const pInstagram = await preparar(A, cIg.id, "\u00f1".repeat(500));
  ok(pInstagram.pagina_id === PAGINA && pInstagram.contacto_id === CLIENTE_IG, "Instagram sale por la pagina, con mil bytes justos");
  ok((await cerrar(A, pInstagram.mensaje_id, null, 2534022, "  fuera de la ventana  ")) === true, "un rechazo se cierra");
  fila = await filaMsg(pInstagram.mensaje_id);
  ok(fila.estado === "fallido" && fila.error_codigo === 2534022 && fila.error_detalle === "fuera de la ventana", "como fallido y con su codigo", fila);
  ok((await cerrar(A, pInstagram.mensaje_id, nuevoMid())) === false, "un fallido no revive");
  await q(`UPDATE public.conversaciones_meta SET ultimo_entrante_at = now() - interval '25 hours' WHERE id = $1`, [cIg.id]);
  const eVentana = await esperaError("authenticated", A, `SELECT public.preparar_envio_meta($1,$2)`, [cIg.id, "hola"], "55000", "fuera de las 24 horas no sale");
  ok(/24 horas/.test(eVentana?.message ?? ""), "y dice por que");
  await q(`UPDATE public.conversaciones_meta SET ultimo_entrante_at = now() - interval '1 hour' WHERE id = $1`, [cIg.id]);
  await q(`UPDATE public.profiles SET is_hidden = true WHERE id = $1`, [A]);
  await esperaError("authenticated", A, `SELECT public.preparar_envio_meta($1,$2)`, [cIg.id, "hola"], "55000", "con la cuenta suspendida no se contesta");
  await q(`UPDATE public.profiles SET is_hidden = false WHERE id = $1`, [A]);
  await como("authenticated", D, `SELECT public.cambiar_estado_canal_meta($1, false)`, [canalIg]);
  await esperaError("authenticated", A, `SELECT public.preparar_envio_meta($1,$2)`, [cIg.id, "hola"], "55000", "con el canal en pausa tampoco");
  r = await ingerir(aviso("instagram", [mensaje("instagram", { mid: nuevoMid("ig"), text: "sigues ahi?" }, { ts: Date.now() - 30_000 })]));
  ok(r.nuevos === 1, "pero lo que llega se guarda", r);
  await como("authenticated", D, `SELECT public.cambiar_estado_canal_meta($1, true)`, [canalIg]);
  await esperaError("authenticated", A, `SELECT public.cambiar_estado_canal_meta($1, true)`, [canalIg], "42501", "el negocio no quita la pausa");

  console.log("== lo que el negocio contesta desde Instagram o Facebook");
  const desdeLaApp = nuevoMid("ig");
  r = await ingerir(aviso("instagram", [mensaje("instagram", { mid: desdeLaApp, text: "Te contesto desde el telefono", is_echo: true }, { ts: Date.now() })]));
  fila = await porMid(desdeLaApp);
  cIg = await conv(CLIENTE_IG);
  ok(r.ecos === 1 && r.nuevos === 0 && fila.direccion === "saliente" && fila.estado === "enviado" && fila.enviado_por === null, "sale como suyo, no como del cliente", fila);
  ok(cIg.no_leidos === 0 && cIg.ultimo_mensaje_texto === "Te contesto desde el telefono", "y la deja leida: contesto un rato despues de lo ultimo que le escribieron", cIg);
  ok((await q(`SELECT count(*)::int n FROM public.conversaciones_meta WHERE contacto_id = $1`, [IG]))[0].n === 0, "ni abre una conversacion consigo mismo");

  console.log("== el aviso de Meta y nuestro cierre llegan en cualquier orden");
  const salientes = async (texto) => q(`SELECT id, mid, estado, enviado_por FROM public.mensajes_meta WHERE texto = $1 AND direccion = 'saliente' ORDER BY created_at`, [texto]);
  const eco = (mid, text, ts = Date.now()) => ingerir(aviso("messenger", [mensaje("messenger", { mid, text, is_echo: true, app_id: 1 }, { ts })]));

  p = await preparar(A, cMs.id, "Primero el aviso");
  let mid = nuevoMid();
  await eco(mid, "Primero el aviso");
  ok((await filaMsg(p.mensaje_id)).mid === mid, "el aviso llega antes: cierra el pendiente");
  ok((await cerrar(A, p.mensaje_id, mid)) === true && (await salientes("Primero el aviso")).length === 1, "y nuestro cierre no lo duplica");

  p = await preparar(A, cMs.id, "Primero el cierre");
  mid = nuevoMid();
  await cerrar(A, p.mensaje_id, mid);
  r = await eco(mid, "Primero el cierre");
  ok(r.ecos === 0 && (await salientes("Primero el cierre")).length === 1, "el aviso llega despues: ya estaba", r);

  p = await preparar(A, cMs.id, "Se corto la red");
  await eco(nuevoMid(), "Se corto la red");
  ok((await filaMsg(p.mensaje_id)).estado === "enviado", "sin cierre nuestro, el aviso quita la duda");

  p = await preparar(A, cMs.id, "Meta lo cambio");
  mid = nuevoMid();
  await eco(mid, "Meta lo cambi\u00f3");
  ok((await salientes("Meta lo cambi\u00f3")).length === 1, "si Meta cambio el texto, el aviso crea otra fila");
  await cerrar(A, p.mensaje_id, mid);
  ok((await salientes("Meta lo cambi\u00f3")).length === 0 && (await filaMsg(p.mensaje_id)).mid === mid, "y el cierre la quita: queda una");

  // El primero no salio y se mando otra vez: el aviso del segundo cierra el
  // primero, y el cierre del segundo se lo devuelve.
  const primero = await preparar(A, cMs.id, "Repetido");
  const segundo = await preparar(A, cMs.id, "Repetido");
  mid = nuevoMid();
  await eco(mid, "Repetido");
  await cerrar(A, segundo.mensaje_id, mid);
  ok((await filaMsg(segundo.mensaje_id)).mid === mid && (await filaMsg(segundo.mensaje_id)).estado === "enviado", "el que salio queda enviado");
  fila = await filaMsg(primero.mensaje_id);
  ok(fila.estado === "pendiente" && fila.mid === null, "el que no se sabe sigue sin confirmar", fila);

  // Los dos salieron, y sus avisos llegan al reves: cada uno acaba con el suyo.
  const uno = await preparar(A, cMs.id, "Gemelo");
  const dos = await preparar(A, cMs.id, "Gemelo");
  const [midUno, midDos] = [nuevoMid(), nuevoMid()];
  await eco(midDos, "Gemelo");
  await cerrar(A, uno.mensaje_id, midUno);
  ok((await filaMsg(uno.mensaje_id)).mid === midUno && (await filaMsg(dos.mensaje_id)).mid === midDos, "con el mismo texto, el id ajeno pasa a su mensaje");
  await eco(midUno, "Gemelo");
  await cerrar(A, dos.mensaje_id, midDos);
  const gemelos = await salientes("Gemelo");
  ok(gemelos.length === 2 && gemelos.every((g) => g.estado === "enviado"), "y no sobra ni falta ninguno", gemelos);

  // Los dos ya cerrados por sus avisos, cruzados.
  const tres = await preparar(A, cMs.id, "Trillizo");
  const cuatro = await preparar(A, cMs.id, "Trillizo");
  const [midTres, midCuatro] = [nuevoMid(), nuevoMid()];
  await eco(midCuatro, "Trillizo");
  await eco(midTres, "Trillizo");
  await cerrar(A, tres.mensaje_id, midTres);
  await cerrar(A, cuatro.mensaje_id, midCuatro);
  const trillizos = await salientes("Trillizo");
  ok(
    trillizos.length === 2 && trillizos.every((g) => g.estado === "enviado") &&
      (await filaMsg(tres.mensaje_id)).mid === midTres && (await filaMsg(cuatro.mensaje_id)).mid === midCuatro,
    "cruzados y ya cerrados, se cambian entre si",
    trillizos,
  );
  await esperaError("authenticated", A, `SELECT public.cerrar_envio_meta($1,$2)`, [tres.mensaje_id, midPostback], "22023", "el id de un mensaje del cliente no cierra un envio");
  ok(Boolean(await porMid(midPostback)), "ni lo borra");
  // Cerrar corrige lo que acaba de pasar, no el historial.
  const envejecer = (id) => q(`UPDATE public.mensajes_meta SET created_at = now() - interval '16 minutes' WHERE id = $1`, [id]);
  p = await preparar(A, cMs.id, "Sin confirmar de hace rato");
  await envejecer(p.mensaje_id);
  ok((await cerrar(A, p.mensaje_id, nuevoMid())) === false && (await filaMsg(p.mensaje_id)).estado === "pendiente", "un envio de hace rato ya no se cierra");
  mid = nuevoMid();
  await eco(mid, "Contestado hace rato desde el telefono");
  await envejecer((await porMid(mid)).id);
  p = await preparar(A, cMs.id, "Uno de ahora");
  await esperaError("authenticated", A, `SELECT public.cerrar_envio_meta($1,$2)`, [p.mensaje_id, mid], "22023", "ni con el id de uno que ya estaba en la bandeja");
  ok((await porMid(mid))?.texto === "Contestado hace rato desde el telefono", "que sigue ahi");
  ok((await cerrar(A, cuatro.mensaje_id, null, 1, "x")) === false && (await filaMsg(cuatro.mensaje_id)).estado === "enviado", "un fallo tardio no deshace lo que el aviso confirmo");

  const viejo = await preparar(A, cMs.id, "Hola de hace rato");
  await q(`UPDATE public.mensajes_meta SET marca_tiempo = now() - interval '3 hours' WHERE id = $1`, [viejo.mensaje_id]);
  await eco(nuevoMid(), "Hola de hace rato");
  ok((await filaMsg(viejo.mensaje_id)).estado === "pendiente" && (await salientes("Hola de hace rato")).length === 2, "un pendiente de hace horas no se da por enviado");

  console.log("== entregado y leido");
  const estado = async (id) => (await filaMsg(id)).estado;
  p = await preparar(A, cMs.id, "Va con marcas");
  await cerrar(A, p.mensaje_id, nuevoMid());
  const marca = (que, valor, plataforma = "messenger") => ingerir(aviso(plataforma, [{ ...lados(plataforma), timestamp: Date.now(), [que]: valor }]));
  await marca("delivery", { watermark: Date.now() - 86400_000 });
  ok((await estado(p.mensaje_id)) === "enviado", "una marca vieja no lo toca");
  await marca("delivery", { mids: [], watermark: Date.now() + 1000 });
  ok((await estado(p.mensaje_id)) === "entregado", "entregado");
  ok((await estado(viejo.mensaje_id)) === "pendiente", "un pendiente no pasa a entregado");
  await marca("read", { watermark: Date.now() + 1000 });
  ok((await estado(p.mensaje_id)) === "leido", "leido");
  await marca("delivery", { watermark: Date.now() + 2000 });
  ok((await estado(p.mensaje_id)) === "leido", "no regresa a entregado");
  r = await marca("read", {});
  ok(r.ignorados === 0 || r.estados === 0, "una lectura sin marca no rompe", r);
  p = await preparar(A, cMs.id, "Leido antes de cerrar");
  await marca("read", { watermark: Date.now() + 5000 });
  await cerrar(A, p.mensaje_id, nuevoMid());
  ok((await estado(p.mensaje_id)) === "leido", "la lectura que gana la carrera al cierre no se pierde");
  p = await preparar(A, cIg.id, "Para Instagram");
  mid = nuevoMid("ig");
  await cerrar(A, p.mensaje_id, mid);
  await marca("read", { mid }, "instagram");
  ok((await estado(p.mensaje_id)) === "leido", "Instagram dice cual se leyo, no hasta cuando");

  console.log("== borrar y editar");
  const secreto = nuevoMid("ig");
  await ingerir(aviso("instagram", [mensaje("instagram", { mid: secreto, text: "mi numero es 2221234567" }, { ts: Date.now() + 2000 })]));
  ok((await conv(CLIENTE_IG)).ultimo_mensaje_texto === "mi numero es 2221234567", "llega y sale en la lista");
  await ingerir(aviso("instagram", [mensaje("instagram", { mid: secreto, is_deleted: true }, { ts: Date.now() + 3000 })]));
  fila = await porMid(secreto);
  ok(fila.tipo === "deleted" && fila.texto === null, "si lo borra, su texto se va", fila);
  ok((await conv(CLIENTE_IG)).ultimo_mensaje_texto === "[deleted]", "tambien de la lista");
  ok(!JSON.stringify([await q(`SELECT * FROM public.eventos_webhook_meta`), await q(`SELECT * FROM public.mensajes_meta`), await q(`SELECT * FROM public.conversaciones_meta`)]).includes("2221234567"), "y no queda en ninguna tabla");
  const alReves = nuevoMid("ig");
  await ingerir(aviso("instagram", [mensaje("instagram", { mid: alReves, is_deleted: true })]));
  await ingerir(aviso("instagram", [mensaje("instagram", { mid: alReves, text: "ya lo habia borrado" })]));
  ok((await porMid(alReves)).texto === null, "si el borrado llega antes que el mensaje, tampoco se guarda");
  const editado = nuevoMid();
  await ingerir(aviso("messenger", [mensaje("messenger", { mid: editado, text: "3 conchas" }, { ts: Date.now() + 4000 })]));
  const editar = (text, num_edit) => ingerir(aviso("messenger", [{ ...lados("messenger"), timestamp: Date.now(), message_edit: { mid: editado, text, num_edit } }]));
  await editar("5 conchas", 2);
  await editar("4 conchas", 1);
  ok((await porMid(editado)).texto === "5 conchas", "gana la ultima edicion aunque lleguen al reves");
  ok((await conv(CLIENTE_MS)).ultimo_mensaje_texto === "5 conchas", "y la lista la dice");
  const edicion = (mid, text, num_edit, resto = {}) =>
    aviso("instagram", [{ ...lados("instagram", resto), timestamp: Date.now() + 6000, message_edit: { mid, text, num_edit } }]);
  const adelantada = nuevoMid("ig");
  const sinLeer = (await conv(CLIENTE_IG)).no_leidos;
  ok((await ingerir(edicion(adelantada, "a las 6, no a las 5", 1))).nuevos === 1, "una edicion que llega antes que su mensaje entra como mensaje");
  r = await ingerir(aviso("instagram", [mensaje("instagram", { mid: adelantada, text: "a las 5" }, { ts: Date.now() + 5000 })]));
  fila = await porMid(adelantada);
  ok(r.ignorados === 1 && fila.texto === "a las 6, no a las 5" && fila.direccion === "entrante" && fila.ediciones === 1, "y el original que llega despues no la pisa", { r, fila });
  cIg = await conv(CLIENTE_IG);
  ok(cIg.no_leidos === sinLeer + 1 && cIg.ultimo_mensaje_texto === "a las 6, no a las 5", "cuenta un solo mensaje sin leer", cIg);
  await ingerir(edicion(adelantada, "mejor a las 7", 2));
  ok((await porMid(adelantada)).texto === "mejor a las 7" && (await conv(CLIENTE_IG)).no_leidos === sinLeer + 1, "y otra edicion la corrige, sin contar otro mensaje");
  await ingerir(edicion(nuevoMid("ig"), "Hola, soy nueva", 1, { contacto: "8000000000000077" }));
  ok((await conv("8000000000000077"))?.no_leidos === 1, "tambien si es lo primero que escribe esa persona");
  const delNegocio = nuevoMid("ig");
  r = await ingerir(edicion(delNegocio, "lo corregi desde mi telefono", 1, { eco: true }));
  ok(r.ignorados === 1 && !(await porMid(delNegocio)), "lo que corrige el negocio en su telefono no entra como si le escribieran", r);
  r = await ingerir(edicion(nuevoMid("ig"), undefined, 1));
  ok(r.ignorados === 1, "una edicion sin texto no deja un mensaje vacio", r);
  const sinNumero = nuevoMid("ig");
  r = await ingerir(edicion(sinNumero, "hola", "dos"));
  ok(r.ignorados === 1 && !(await porMid(sinNumero)), "ni una sin un numero de edicion valido", r);
  r = await ingerir(edicion(alReves, "sigo aqui", 3));
  ok(r.ignorados === 1 && (await porMid(alReves)).texto === null, "y lo borrado sigue borrado", r);

  console.log("== leer y nombres");
  const leer = async (quien, id) => (await como("authenticated", quien, `SELECT public.marcar_leida_conversacion_meta($1) r`, [id]))[0].r;
  ok((await leer(B, cIg.id)) === null && (await conv(CLIENTE_IG)).no_leidos > 0, "otro negocio no la marca");
  r = await leer(A, cIg.id);
  ok(r.plataforma === "instagram" && r.pagina_id === PAGINA && r.contacto_id === CLIENTE_IG, "leerla dice a quien avisarle", r);
  ok((await conv(CLIENTE_IG)).no_leidos === 0 && (await leer(A, cIg.id)) === null, "y solo una vez");
  await ingerir(aviso("instagram", [mensaje("instagram", { mid: nuevoMid("ig"), text: "¿siguen abiertos?" })]));
  await q(`UPDATE public.profiles SET is_hidden = true WHERE id = $1`, [A]);
  ok((await conv(CLIENTE_IG)).no_leidos === 1 && (await leer(A, cIg.id)) === null, "con la cuenta suspendida no se le avisa a quien escribio");
  ok((await conv(CLIENTE_IG)).no_leidos === 0, "aunque aqui si queda leida");
  await q(`UPDATE public.profiles SET is_hidden = false WHERE id = $1`, [A]);
  const nombrar = `SELECT public.guardar_perfil_conversacion_meta($1,$2,$3) r`;
  ok((await como("authenticated", B, nombrar, [cIg.id, "Otro", null]))[0].r === false, "otro negocio no le pone nombre");
  await como("authenticated", A, nombrar, [cIg.id, "  Clara  ", "clara.pan"]);
  cIg = await conv(CLIENTE_IG);
  ok(cIg.nombre_perfil === "Clara" && cIg.usuario_perfil === "clara.pan" && cIg.perfil_consultado_at !== null, "su negocio si", cIg);
  await como("authenticated", A, nombrar, [cIg.id, null, "<script>"]);
  cIg = await conv(CLIENTE_IG);
  ok(cIg.nombre_perfil === "Clara" && cIg.usuario_perfil === "clara.pan", "una respuesta vacia o rara no borra el nombre", cIg);
  const pedido = async (contacto) => (await conv(contacto)).perfil_consultado_at !== null;
  await ingerir(aviso("instagram", [mensaje("instagram", { mid: nuevoMid(), text: "Otra vez yo" })]));
  ok(await pedido(CLIENTE_IG), "con nombre, otro mensaje suyo no lo vuelve a pedir");
  await como("authenticated", A, nombrar, [cMs.id, null, null]);
  ok(await pedido(CLIENTE_MS), "Meta no dio el nombre: queda apuntado que ya se pidio");
  await ingerir(aviso("messenger", [mensaje("messenger", { mid: nuevoMid(), text: "Hola de nuevo" })]));
  ok(!(await pedido(CLIENTE_MS)), "y con su siguiente mensaje se vuelve a pedir");

  console.log("== ritmo");
  await q(`UPDATE public.mensajes_meta SET created_at = now() - interval '5 minutes'`);
  for (let i = 0; i < 30; i++) await preparar(A, cMs.id, `rafaga ${i}`);
  await esperaError("authenticated", A, `SELECT public.preparar_envio_meta($1,$2)`, [cMs.id, "la 31"], "55000", "30 por minuto y por negocio");

  console.log("== lo viejo se borra solo");
  // pg_cron guarda la orden sin revisarla: aqui corren las de la migracion.
  const purgas = [...sql.matchAll(/\$\$(DELETE FROM [\s\S]*?)\$\$/g)].map((m) => m[1]);
  ok(purgas.length === 3, "tres purgas: avisos, mensajes y conversaciones", purgas);
  const vieja = (await conv("7000000000000009")).id;
  const cuantas = async () =>
    (await q(`SELECT (SELECT count(*)::int FROM public.eventos_webhook_meta) avisos, (SELECT count(*)::int FROM public.mensajes_meta) mensajes,
       (SELECT count(*)::int FROM public.mensajes_meta WHERE conversacion_id = $1) viejos, (SELECT count(*)::int FROM public.conversaciones_meta) conversaciones`, [vieja]))[0];
  const antes = await cuantas();
  for (const orden of purgas) await q(orden);
  ok(JSON.stringify(await cuantas()) === JSON.stringify(antes), "lo reciente se queda", antes);
  await q(`UPDATE public.mensajes_meta SET marca_tiempo = now() - interval '181 days' WHERE conversacion_id = $1`, [vieja]);
  await q(`UPDATE public.conversaciones_meta SET ultimo_mensaje_at = now() - interval '181 days' WHERE id = $1`, [vieja]);
  await q(`UPDATE public.eventos_webhook_meta SET recibido_at = now() - interval '8 days' WHERE huella = (SELECT min(huella) FROM public.eventos_webhook_meta)`);
  for (const orden of purgas) await q(orden);
  const despues = await cuantas();
  ok(
    antes.viejos > 0 && despues.viejos === 0 && despues.avisos === antes.avisos - 1 &&
      despues.mensajes === antes.mensajes - antes.viejos && despues.conversaciones === antes.conversaciones - 1,
    "lo viejo se va, y nada mas",
    { antes, despues },
  );

  console.log("== desconectar, dar de baja y deshacer");
  const quitar = `SELECT public.eliminar_canal_meta($1) r`;
  await esperaError("authenticated", A, quitar, [canalIg], "42501", "el negocio no desconecta");
  r = (await como("authenticated", D, quitar, [canalIg]))[0].r;
  ok(r.pagina_id === PAGINA && r.quedan === true && !(await conv(CLIENTE_IG)), "quitar Instagram borra lo suyo y deja Messenger", r);
  r = (await como("authenticated", D, quitar, [canalMs]))[0].r;
  ok(r.quedan === false && (await q(`SELECT count(*)::int n FROM public.mensajes_meta`))[0].n === 0, "quitar el ultimo dice que la pagina ya no se usa", r);
  ok((await como("authenticated", D, quitar, [canalMs]))[0].r === null, "quitarlo otra vez no hace nada");
  const anotadas = await q(`SELECT actor_id, target_id FROM public.audit_log WHERE action = 'disconnect_meta_channel' ORDER BY target_id`);
  ok(JSON.stringify(anotadas) === JSON.stringify([canalIg, canalMs].sort().map((c) => ({ actor_id: D, target_id: c }))), "y cada una quedo anotada una vez", anotadas);
  await como("authenticated", D, conectar, [B, "messenger", PAGINA_B, PAGINA_B, "Taller"]);
  await ingerir(aviso("messenger", [mensaje("messenger", { mid: nuevoMid(), text: "hola taller" }, { cuenta: PAGINA_B })], PAGINA_B));
  await q(`DELETE FROM public.profiles WHERE id = $1`, [B]);
  ok((await q(`SELECT (SELECT count(*) FROM public.canales_meta) + (SELECT count(*) FROM public.conversaciones_meta) + (SELECT count(*) FROM public.mensajes_meta) AS n`))[0].n == 0, "al borrar la cuenta no queda nada suyo");
  await db.exec(`CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    INSERT INTO supabase_migrations.schema_migrations VALUES ('20261222210000'), ('20261222235500'), ('20261223235800'),
      ('20261228000000'), ('20261228001000'), ('20261229000300'), ('20261231000600'), ('20261231001100'), ('20261231004500'), ('20261231006000');`);
  // Primero las de las que siguieron, de la ultima a la primera.
  for (const archivo of [...SIGUIENTES].reverse()) await db.exec(fs.readFileSync(path.join(RAIZ, "docs", "rollback", `${sinExtension(archivo)}_rollback.sql`), "utf8"));
  const reversionSegunda = fs.readFileSync(REVERSION_SEGUNDA, "utf8");
  await db.exec(reversionSegunda);
  await db.exec(reversionSegunda);
  ok((await cuerpos()) === deLaPrimera, "la reversion de la segunda deja las funciones como las puso la primera, y se puede repetir");
  const reversion = fs.readFileSync(REVERSION, "utf8");
  await db.exec(reversion);
  await db.exec(reversion);
  const restos = await q(`SELECT proname AS n FROM pg_proc WHERE proname LIKE '%\\_meta' OR proname LIKE 'meta\\_%' UNION ALL SELECT tablename FROM pg_tables WHERE tablename LIKE '%\\_meta'`);
  ok(restos.length === 0, "la reversion no deja restos, y se puede repetir", restos);
  const ledger = await q(`SELECT version FROM supabase_migrations.schema_migrations`);
  ok(ledger.length === 1 && ledger[0].version === "20261222210000", "quita solo su version del ledger", ledger);
  ok((await q(`SELECT count(*)::int n FROM pg_tables WHERE tablename LIKE '%\\_whatsapp'`))[0].n === 5, "y no toca WhatsApp");

  console.log(`\n${total - fallos}/${total} comprobaciones bien`);
  await db.close();
  process.exit(fallos ? 1 : 0);
}

principal().catch((e) => {
  console.error("ERROR", e);
  process.exit(1);
});
