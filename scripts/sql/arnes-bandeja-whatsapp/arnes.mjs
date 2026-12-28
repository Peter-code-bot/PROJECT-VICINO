// Arnes local de la bandeja de WhatsApp: levanta un Postgres embebido (PGlite,
// con pgcrypto), imita lo minimo de Supabase que la migracion toca y ejercita
// los RPC con roles reales. Nada de esto toca produccion. Ver README.md.
//
// Hasta el 16-dic-2026 usaba embedded-postgres + pg, que se instalaban aparte
// con npm. Ahora usa @electric-sql/pglite, que ya es devDependency de la raiz
// (lo usan los demas arneses SQL), asi que basta con el pnpm install del repo.
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { funcionDe, sinCargar } from "../../lib/migraciones.mjs";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = path.resolve(process.argv[2] ?? path.join(AQUI, "..", "..", "..", "supabase", "migrations", "20261217100000_bandeja_whatsapp.sql"));
const RAIZ = path.join(AQUI, "..", "..", "..");
const MIGRACIONES = path.join(RAIZ, "supabase", "migrations");
// De esta, solo las tres funciones de los numeros: lo demas es de las comunidades.
const BITACORA = "20261223160000_bitacora_comunidades_y_whatsapp";
const POR_COLUMNAS = "20261231005200_mensajes_whatsapp_lectura_por_columnas";
const DE_LOS_NUMEROS = ["conectar_canal_whatsapp", "cambiar_estado_canal_whatsapp", "eliminar_canal_whatsapp"];
// Lo que vino despues de la bandeja, en orden. Va encima, como en la base real: con la ultima quedan las funciones de hoy.
const POSTERIORES = [
  "20261222003000_whatsapp_envio_y_cierre",
  "20261222235500_bandeja_meta",
  BITACORA,
  "20261223235500_whatsapp_estado_por_id_propio",
  "20261223235800_redes_edicion_y_visto",
  "20261227000700_whatsapp_sin_numero",
  "20261227000800_whatsapp_telefono_y_ediciones",
  "20261228000000_redes_del_vendedor",
  "20261228001000_redes_soltar_una_cuenta",
  "20261229000300_avisos_de_meta",
  "20261231000600_redes_whatsapp_al_dia",
  "20261231001100_borrar_en_las_redes",
  "20261231004400_whatsapp_leida_con_la_cuenta_suspendida",
  "20261231004500_redes_respuestas_automaticas",
  POR_COLUMNAS,
].map((n) => path.join(MIGRACIONES, `${n}.sql`));
for (const archivo of [MIGRACION, ...POSTERIORES]) {
  if (!fs.existsSync(archivo)) {
    console.error(`No existe la migracion: ${archivo}`);
    process.exit(2);
  }
}
// La regla de cuenta que comparte el chat, el nombre con que se ve una tienda y la baja de una cuenta, tal cual estan en sus migraciones.
const DE_OTRAS = [
  funcionDe("20260912120000_suspension_impide_escribir", "vicino_guard.cuenta_suspendida"),
  funcionDe("20261003213000_identidad_publica_modo_tienda", "public.profile_public_name"),
  funcionDe("20261223233000_baja_conserva_disputas", "public.delete_user_data"),
  "REVOKE ALL ON FUNCTION public.delete_user_data(uuid) FROM PUBLIC, anon, authenticated;",
  "GRANT EXECUTE ON FUNCTION public.delete_user_data(uuid) TO service_role;",
].join("\n");

const A = "00000000-0000-4000-8000-00000000000a"; // negocio con numero
const B = "00000000-0000-4000-8000-00000000000b"; // otro negocio (recibira un segundo numero)
const C = "00000000-0000-4000-8000-00000000000c"; // comprador (no vendedor)
const D = "00000000-0000-4000-8000-00000000000d"; // admin
const E = "00000000-0000-4000-8000-00000000000e"; // vendedor sin numero (para la FK compuesta)
const SECRETO = "secreto-de-prueba";
const PHONE = "123456789012345";
const PHONE_B = "555000111222333";
const WABA = "987654321098765";
const BASE_TS = Math.floor(Date.now() / 1000) - 3600; // hace una hora, en segundos Unix

const firmar = (cuerpo) => "sha256=" + crypto.createHmac("sha256", SECRETO).update(cuerpo, "utf8").digest("hex");

// Con `de: null` el cliente no ensena su numero: solo llega su identificador (bsuid) y, si tiene, su nombre de usuario.
const payloadMensaje = ({ wamid, de = "5215512345678", bsuid, usuario, nombre = "Cliente Uno", texto = "Hola, tienen pan?", ts = String(BASE_TS), tipo = "text", extra = {}, phone = PHONE, contacts }) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      id: WABA,
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "15550253483", phone_number_id: phone },
          contacts: contacts === undefined ? [{ profile: { name: nombre, username: usuario }, wa_id: de ?? undefined, user_id: bsuid }] : contacts,
          messages: [{ from: de ?? undefined, from_user_id: bsuid, id: wamid, timestamp: ts, type: tipo, ...(tipo === "text" ? { text: { body: texto } } : extra) }],
        },
      }],
    }],
  });

// `propio`: el identificador que mandamos con el envio y Meta repite en cada estado.
const payloadEstado = ({ wamid, status, errors, phone = PHONE, propio }) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      id: WABA,
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "15550253483", phone_number_id: phone },
          statuses: [{ id: wamid, status, timestamp: String(BASE_TS + 100), recipient_id: "5215512345678", ...(errors ? { errors } : {}), ...(propio === undefined ? {} : { biz_opaque_callback_data: propio }) }],
        },
      }],
    }],
  });

let fallos = 0;
const ok = (cond, msg, detalle) => {
  if (cond) console.log("  ok  ", msg);
  else { fallos++; console.log("  FALLO", msg, detalle === undefined ? "" : JSON.stringify(detalle)); }
};

async function principal() {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  // Misma forma que el cliente de pg: { rows, rowCount }.
  const q = async (sql, params) => {
    const r = await db.query(sql, params);
    return { rows: r.rows, rowCount: r.affectedRows ?? 0 };
  };

  async function como(rol, sub, fn) {
    await q("BEGIN");
    try {
      await q(`SET LOCAL ROLE ${rol}`);
      const claims = sub ? { sub, role: rol } : { role: rol };
      await q(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
      const r = await fn(q);
      await q("COMMIT");
      return r;
    } catch (e) {
      await q("ROLLBACK");
      throw e;
    }
  }
  async function esperaError(rol, sub, sql, params, codigo, msg) {
    try {
      await como(rol, sub, (q) => q(sql, params));
      ok(false, msg, "no lanzo error");
      return null;
    } catch (e) {
      ok(e.code === codigo, `${msg} [${e.code}: ${String(e.message).slice(0, 100)}]`, e.code);
      return e;
    }
  }
  const ingerir = (cuerpo, firma = firmar(cuerpo)) => como("anon", null, (q) => q(`SELECT public.ingerir_webhook_whatsapp($1,$2) r`, [firma, cuerpo])).then((r) => r.rows[0].r);

  console.log("== imitando lo minimo de Supabase");
  await q(`CREATE ROLE anon NOLOGIN`);
  await q(`CREATE ROLE authenticated NOLOGIN`);
  await q(`CREATE ROLE service_role NOLOGIN BYPASSRLS`);
  await q(`CREATE SCHEMA auth`);
  await q(`CREATE SCHEMA extensions`);
  await q(`CREATE SCHEMA vault`);
  await q(`GRANT USAGE ON SCHEMA extensions, public TO anon, authenticated`);
  await q(`CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
             SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid $f$`);
  await q(`GRANT USAGE ON SCHEMA auth TO anon, authenticated`);
  await q(`CREATE TABLE vault.secrets (id uuid primary key default gen_random_uuid(), name text, description text, secret text, created_at timestamptz default now())`);
  await q(`CREATE VIEW vault.decrypted_secrets AS SELECT id, name, description, secret, secret AS decrypted_secret, created_at FROM vault.secrets`);
  await q(`CREATE FUNCTION vault.create_secret(p_secret text, p_name text default null, p_description text default null) RETURNS uuid LANGUAGE sql AS $f$
             INSERT INTO vault.secrets (name, description, secret) VALUES (p_name, p_description, p_secret) RETURNING id $f$`);
  await q(`CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user')`);
  await q(`CREATE TABLE public.profiles (id uuid primary key, email text not null default '', nombre text not null default '', username text unique, nombre_negocio text, seller_type text, es_vendedor boolean default false, is_hidden boolean not null default false, created_at timestamptz default now())`);
  await q(`ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY`);
  await q(`GRANT SELECT (id, nombre, username, nombre_negocio, es_vendedor) ON public.profiles TO anon, authenticated`);
  await q(`CREATE POLICY p_lee ON public.profiles FOR SELECT TO anon, authenticated USING (true)`);
  await q(`CREATE TABLE public.user_roles (id uuid primary key default gen_random_uuid(), user_id uuid not null references public.profiles(id) on delete cascade, role public.app_role not null default 'user', created_at timestamptz default now(), unique (user_id, role))`);
  await q(`CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $f$
             BEGIN RETURN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role); END $f$`);
  await q(`CREATE SCHEMA vicino_guard`);
  await q(`GRANT USAGE ON SCHEMA vicino_guard TO anon, authenticated`);
  await db.exec(DE_OTRAS);
  await q(`CREATE TABLE public.audit_log (id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(), actor_id uuid, action text not null, target_type text, target_id text, metadata jsonb default '{}'::jsonb)`);
  await q(`CREATE SCHEMA cron`);
  await q(`CREATE TABLE cron.job (jobname text primary key, schedule text not null, command text not null)`);
  await q(`CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS $f$
             INSERT INTO cron.job VALUES ($1, $2, $3); SELECT 1::bigint $f$`);
  await q(`CREATE PUBLICATION supabase_realtime`);
  await q(`INSERT INTO public.profiles (id, nombre, username, nombre_negocio, es_vendedor) VALUES
             ('${A}', 'Ana', 'panaderia-ana', 'Panaderia Ana', true),
             ('${B}', 'Beto', 'taller-beto', 'Taller Beto', true),
             ('${C}', 'Carla', 'carla', null, false),
             ('${D}', 'Admin', 'admin', null, false),
             ('${E}', 'Eva', 'floreria-eva', 'Floreria Eva', true)`);
  await q(`INSERT INTO public.user_roles (user_id, role) VALUES ('${D}', 'admin')`);

  console.log("== aplicando la migracion");
  const sql = fs.readFileSync(MIGRACION, "utf8");
  ok(!/[^\x00-\x7f]/.test(sql), "la migracion es ASCII puro");
  // Varias sentencias: exec usa el protocolo simple, como psql.
  await db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
  console.log("  ok   migracion aplicada sin errores");
  for (const archivo of POSTERIORES) {
    const posterior = fs.readFileSync(archivo, "utf8");
    ok(!/[^\x00-\x7f]/.test(posterior), `${path.basename(archivo)} es ASCII puro`);
    const loSuyo = path.basename(archivo, ".sql") === BITACORA ? DE_LOS_NUMEROS.map((nombre) => funcionDe(BITACORA, `public.${nombre}`)).join("\n") : posterior;
    await db.exec(`BEGIN;\n${loSuyo}\nCOMMIT;`);
    console.log(`  ok   ${path.basename(archivo)} aplicada sin errores`);
  }
  // Si otra vuelve a escribir una de estas funciones y no esta en POSTERIORES, se estaria probando la de antes.
  const faltan = sinCargar([MIGRACION, ...POSTERIORES].map((archivo) => path.basename(archivo, ".sql")), (funcion) => funcion.includes("whatsapp"));
  ok(faltan.length === 0, "las funciones que se prueban son las de hoy", faltan);

  console.log("== privilegios y forma");
  const priv = (await q(`SELECT grantee, table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) p
      FROM information_schema.table_privileges
     WHERE table_name IN ('canales_whatsapp','conversaciones_whatsapp','mensajes_whatsapp','eventos_webhook_whatsapp','estados_huerfanos_whatsapp')
       AND grantee IN ('anon','authenticated') GROUP BY 1,2 ORDER BY 2,1`)).rows;
  ok(JSON.stringify(priv) === JSON.stringify([
    { grantee: "authenticated", table_name: "canales_whatsapp", p: "SELECT" },
    { grantee: "authenticated", table_name: "conversaciones_whatsapp", p: "SELECT" },
  ]), "authenticated lee dos tablas enteras; anon nada; eventos y huerfanos nada", priv);
  const sinLeer = async (rol) =>
    (await q(`SELECT c.column_name c FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = 'mensajes_whatsapp'
       AND NOT has_column_privilege($1, 'public.mensajes_whatsapp', c.column_name, 'SELECT') ORDER BY 1`, [rol])).rows.map((f) => f.c);
  const porColumnas = async (msg, esperado = ["error_detalle"]) => {
    const [suyas, deAnon] = [await sinLeer("authenticated"), (await sinLeer("anon")).length];
    ok(JSON.stringify(suyas) === JSON.stringify(esperado) && deAnon === 16, msg, { suyas, deAnon });
  };
  await porColumnas("de los mensajes, todo menos el detalle tecnico; anon, ninguna columna");
  await esperaError("authenticated", A, "SELECT * FROM public.mensajes_whatsapp", [], "42501", "pedirlos con * se niega");
  // Las que pide el hilo de la web, tal como estan en su pagina.
  const pagina = fs.readFileSync(path.join(RAIZ, "apps", "web", "app", "(marketplace)", "chat", "whatsapp", "[id]", "page.tsx"), "utf8");
  const pide = /\.from\("mensajes_whatsapp"\)\s*\.select\("([^"*]+)"\)/.exec(pagina)?.[1];
  ok(pide !== undefined, "el hilo de la web nombra sus columnas");
  await como("authenticated", A, (q) => q(`SELECT ${pide} FROM public.mensajes_whatsapp WHERE conversacion_id = '${A}' ORDER BY marca_tiempo DESC, created_at DESC`))
    .then(() => ok(true, "y su lectura pasa"), (e) => ok(false, "y su lectura pasa", e.message));
  const conElPermisoDeQuienLlama = (await q(`SELECT p.proname FROM pg_proc p WHERE p.prosrc LIKE '%mensajes_whatsapp%' AND NOT p.prosecdef
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))`)).rows;
  ok(conElPermisoDeQuienLlama.length === 0, "ninguna funcion que llame la app los lee con el permiso de quien la llama", conElPermisoDeQuienLlama);
  await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text primary key)");
  for (const vez of ["una vez", "y otra"]) {
    await db.exec(fs.readFileSync(path.join(RAIZ, "docs", "rollback", `${POR_COLUMNAS}_rollback.sql`), "utf8"));
    await porColumnas(`el regreso devuelve la tabla entera, ${vez}`, []);
  }
  for (const vez of ["vuelve a entrar", "se puede repetir"]) {
    await db.exec(`BEGIN;\n${fs.readFileSync(path.join(MIGRACIONES, `${POR_COLUMNAS}.sql`), "utf8")}\nCOMMIT;`);
    await porColumnas(`la lectura por columnas ${vez}`);
  }
  const fn = async (rol, f) => (await q(`SELECT has_function_privilege($1, $2, 'EXECUTE') v`, [rol, f])).rows[0].v;
  ok(await fn("anon", "public.ingerir_webhook_whatsapp(text,text)") === true, "anon ejecuta ingerir");
  ok(await fn("anon", "public.preparar_envio_whatsapp(uuid,text)") === false, "anon NO ejecuta preparar_envio");
  ok(await fn("anon", "public.conectar_canal_whatsapp(uuid,text,text,text)") === false, "anon NO ejecuta conectar_canal");
  ok(await fn("anon", "public.eliminar_canal_whatsapp(uuid)") === false, "anon NO ejecuta eliminar_canal");
  ok(await fn("anon", "public.whatsapp_texto_de_mensaje(jsonb)") === false, "anon NO ejecuta el ayudante de texto");
  ok(await fn("authenticated", "public.cerrar_envio_whatsapp(uuid,text,integer,text)") === true, "authenticated ejecuta cerrar_envio");
  const pub = (await q(`SELECT tablename FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename LIKE '%\\_whatsapp' ORDER BY 1`)).rows.map((r) => r.tablename);
  ok(JSON.stringify(pub) === JSON.stringify(["conversaciones_whatsapp", "mensajes_whatsapp"]), "publicacion realtime con las dos tablas", pub);
  const rls = (await q(`SELECT tablename FROM pg_tables WHERE rowsecurity AND tablename LIKE '%whatsapp' ORDER BY 1`)).rows.map((r) => r.tablename);
  ok(rls.length === 5, "RLS encendida en las 5 tablas", rls);
  const fks = (await q(`SELECT conname FROM pg_constraint WHERE conname IN ('conversaciones_whatsapp_canal_id_negocio_id_fkey','mensajes_whatsapp_conversacion_id_negocio_id_fkey') ORDER BY 1`)).rows.map((r) => r.conname);
  ok(fks.length === 2, "las dos FK compuestas existen", fks);
  const cfg = (await q(`SELECT prosecdef, proconfig FROM pg_proc WHERE proname = 'ingerir_webhook_whatsapp'`)).rows[0];
  ok(cfg.prosecdef === true && (cfg.proconfig ?? []).some((c) => c.startsWith("search_path=")) && (cfg.proconfig ?? []).some((c) => c.startsWith("statement_timeout=")), "ingerir: definer, search_path vacio y statement_timeout", cfg);

  console.log("== ayudante de texto");
  const texto = async (msg) => (await q(`SELECT public.whatsapp_texto_de_mensaje($1::jsonb) t`, [JSON.stringify(msg)])).rows[0].t;
  ok(await texto({ type: "text", text: { body: "hola" } }) === "hola", "text.body");
  ok(await texto({ type: "image", image: { id: "1", mime_type: "image/jpeg", caption: "mi foto" } }) === "mi foto", "image.caption");
  ok(await texto({ type: "audio", audio: { id: "1" } }) === null, "audio -> null");
  ok(await texto({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "x", title: "Si" } } }) === "Si", "interactive button_reply.title");
  ok(await texto({ type: "reaction", reaction: { message_id: "w", emoji: "❤️" } }) === "❤️", "reaction.emoji");
  ok((await texto({ type: "text", text: { body: "x".repeat(5000) } })).length === 4096, "texto recortado a 4096");

  console.log("== admin conecta el numero");
  await esperaError("authenticated", A, `SELECT public.conectar_canal_whatsapp($1,$2,$3,$4)`, [A, PHONE, WABA, "+1 555 025 3483"], "42501", "un vendedor no admin no puede conectar");
  await esperaError("authenticated", C, `SELECT public.conectar_canal_whatsapp($1,$2,$3,$4)`, [A, PHONE, WABA, null], "42501", "un comprador no puede conectar");
  await esperaError("authenticated", D, `SELECT public.conectar_canal_whatsapp($1,$2,$3,$4)`, [C, PHONE, WABA, null], "22023", "no se conecta a un perfil que no es vendedor");
  const eLetras = await esperaError("authenticated", D, `SELECT public.conectar_canal_whatsapp($1,$2,$3,$4)`, [A, "abc", WABA, null], "22023", "phone_number_id con letras se rechaza");
  ok(eLetras && /número/.test(eLetras.message), "los mensajes de error llevan acentos (E'' con escapes)", eLetras && eLetras.message);
  await esperaError("authenticated", D, `SELECT public.conectar_canal_whatsapp($1,$2,$3,$4)`, [A, PHONE, WABA, "llamame"], "22023", "numero mostrado con letras se rechaza");
  const canalId = (await como("authenticated", D, (q) => q(`SELECT public.conectar_canal_whatsapp($1,$2,$3,$4) id`, [A, ` ${PHONE} `, WABA, "+1 555 025 3483"]))).rows[0].id;
  ok(typeof canalId === "string" && canalId.length === 36, "el admin conecta el numero de prueba a Ana", canalId);
  const canalId2 = (await como("authenticated", D, (q) => q(`SELECT public.conectar_canal_whatsapp($1,$2,$3,$4) id`, [A, PHONE, WABA, "+1 555 025 3483"]))).rows[0].id;
  ok(canalId2 === canalId, "volver a conectar el mismo numero al mismo negocio es idempotente");
  await esperaError("authenticated", D, `SELECT public.conectar_canal_whatsapp($1,$2,$3,$4)`, [B, PHONE, WABA, null], "23505", "el mismo numero no se conecta a otro negocio");
  await esperaError("authenticated", D, `SELECT public.conectar_canal_whatsapp($1,$2,$3,$4)`, [A, PHONE_B, WABA, null], "23505", "un negocio no tiene dos numeros");
  const canalB = (await como("authenticated", D, (q) => q(`SELECT public.conectar_canal_whatsapp($1,$2,$3,$4) id`, [B, PHONE_B, WABA, null]))).rows[0].id;
  ok(typeof canalB === "string", "el admin conecta un segundo numero a Beto");

  const canalesA = (await como("authenticated", A, (q) => q(`SELECT id, negocio_id, estado FROM public.canales_whatsapp`))).rows;
  ok(canalesA.length === 1 && canalesA[0].id === canalId, "Ana ve solo su canal por RLS");
  const canalesD = (await como("authenticated", D, (q) => q(`SELECT id FROM public.canales_whatsapp`))).rows;
  ok(canalesD.length === 2, "el admin ve los canales");

  console.log("== webhook sin secreto en Vault");
  const cuerpo1 = payloadMensaje({ wamid: "wamid.HBgLNTIxNTUxMjM0NTY3OBUCABIYFjNFQjBDMUM3NkY4NkNBNjhBQjQ4RjMA" });
  await esperaError("anon", null, `SELECT public.ingerir_webhook_whatsapp($1,$2)`, [firmar(cuerpo1), cuerpo1], "55000", "sin secreto en Vault -> 55000");
  await q(`SELECT vault.create_secret($1, 'whatsapp_app_secret', 'prueba')`, [SECRETO]);

  console.log("== webhook: firma (codigo propio P0401)");
  await esperaError("anon", null, `SELECT public.ingerir_webhook_whatsapp($1,$2)`, [null, cuerpo1], "P0401", "sin firma -> P0401");
  await esperaError("anon", null, `SELECT public.ingerir_webhook_whatsapp($1,$2)`, ["sha256=zz", cuerpo1], "P0401", "firma mal formada -> P0401");
  await esperaError("anon", null, `SELECT public.ingerir_webhook_whatsapp($1,$2)`, ["sha256=" + "0".repeat(64), cuerpo1], "P0401", "firma que no coincide -> P0401");
  await esperaError("anon", null, `SELECT public.ingerir_webhook_whatsapp($1,$2)`, [firmar(cuerpo1 + " "), cuerpo1], "P0401", "firma de otro cuerpo -> P0401");
  await esperaError("anon", null, `SELECT public.ingerir_webhook_whatsapp($1,$2)`, [firmar("{no es json"), "{no es json"], "22023", "cuerpo no JSON firmado -> 22023");
  const nadaEscrito = (await q(`SELECT count(*)::int n FROM public.eventos_webhook_whatsapp`)).rows[0].n;
  ok(nadaEscrito === 0, "nada se escribio con firmas invalidas");
  const conPrefijoMayus = await ingerir(cuerpo1, firmar(cuerpo1).toUpperCase().replace("SHA256=", "sha256=").replace("sha256=", "SHA256="));
  ok(conPrefijoMayus.nuevos === 1, "la firma se acepta con prefijo y hex en mayusculas", conPrefijoMayus);

  console.log("== webhook: mensajes entrantes");
  let r = await ingerir(cuerpo1);
  ok(r.duplicado === true && r.nuevos === 0, "mismo cuerpo otra vez: duplicado", r);
  r = await ingerir(payloadMensaje({ wamid: "wamid.HBgLNTIxNTUxMjM0NTY3OBUCABIYFjNFQjBDMUM3NkY4NkNBNjhBQjQ4RjMA", texto: "Hola, tienen pan?", ts: String(BASE_TS + 1) }));
  ok(r.nuevos === 0 && r.duplicado === false, "mismo wamid en otro cuerpo: no se duplica el mensaje", r);
  r = await ingerir(payloadMensaje({ wamid: "wamid.SEGUNDO000000000000000000", texto: "y conchas?", ts: String(BASE_TS + 60), nombre: "Cliente Uno Actualizado" }));
  ok(r.nuevos === 1, "segundo mensaje del mismo cliente", r);
  r = await ingerir(payloadMensaje({ wamid: "wamid.IMAGEN00000000000000000000", tipo: "image", extra: { image: { id: "9", mime_type: "image/jpeg", sha256: "x", caption: "foto del pastel" } }, ts: String(BASE_TS + 120) }));
  ok(r.nuevos === 1, "imagen con pie", r);
  r = await ingerir(payloadMensaje({ wamid: "wamid.RARO000000000000000000000", tipo: "lo_que_sea", extra: {}, ts: String(BASE_TS + 180), de: "5219998887766", nombre: "Otro Cliente" }));
  ok(r.nuevos === 1, "tipo desconocido se guarda como unknown", r);
  r = await ingerir(payloadMensaje({ wamid: "wamid.OTRONUMERO000000000000000", phone: "999999999999" }));
  ok(r.sin_canal === 1 && r.nuevos === 0, "numero no conectado: sin_canal", r);
  const recortado = (await q(`SELECT cuerpo FROM public.eventos_webhook_whatsapp WHERE resultado->>'sin_canal' = '1'`)).rows[0].cuerpo;
  ok(recortado.redactado === true && !("entry" in recortado) && JSON.stringify(recortado.phone_number_ids) === JSON.stringify(["999999999999"]), "el evento de un numero no conectado queda recortado (sin contenido)", recortado);
  const completo = (await q(`SELECT cuerpo FROM public.eventos_webhook_whatsapp WHERE resultado->>'nuevos' = '1' LIMIT 1`)).rows[0].cuerpo;
  ok("entry" in completo && !("redactado" in completo), "el evento que si dejo mensajes conserva su cuerpo", Object.keys(completo));
  r = await ingerir(JSON.stringify({ object: "page", entry: [] }));
  ok(r.ignorados === 1 && r.nuevos === 0, "objeto que no es whatsapp_business_account: ignorado", r);
  r = await ingerir(JSON.stringify({ entry: [] }));
  ok(r.ignorados === 1 && r.nuevos === 0, "cuerpo sin 'object': ignorado (IS DISTINCT FROM)", r);
  r = await ingerir(JSON.stringify({ object: "whatsapp_business_account", entry: { no: "array" } }));
  ok(r.ignorados === 1 && r.nuevos === 0, "entry que no es array: ignorado sin error", r);
  r = await ingerir(payloadMensaje({ wamid: "corto", ts: String(BASE_TS + 200) }));
  ok(r.ignorados === 1 && r.nuevos === 0, "wamid invalido: ignorado", r);
  r = await ingerir(payloadMensaje({ wamid: "wamid.DEINVALIDO000000000000000", de: "+52 55 1234", ts: String(BASE_TS + 201) }));
  ok(r.ignorados === 1 && r.nuevos === 0, "from con + y espacios: ignorado", r);
  r = await ingerir(payloadMensaje({ wamid: "wamid.EDIT0000000000000000000000", tipo: "edit", extra: { edit: { original_message_id: "x" } }, ts: String(BASE_TS + 202) }));
  ok(r.ignorados === 1 && r.nuevos === 0, "una edicion que no dice de que mensaje es: ignorada", r);
  r = await ingerir(payloadMensaje({ wamid: "wamid.SINCONTACTS0000000000000", de: "5217771112233", contacts: {}, ts: String(BASE_TS + 203), texto: "sin lista de contactos" }));
  ok(r.nuevos === 1, "contacts que no es array no rompe: el mensaje se guarda", r);
  const sinNombre = (await q(`SELECT nombre_perfil FROM public.conversaciones_whatsapp WHERE wa_id = '5217771112233'`)).rows[0];
  ok(sinNombre.nombre_perfil === null, "y la conversacion queda sin nombre de perfil", sinNombre);
  // "\u0000" en JS es un NUL real; JSON.stringify lo escribe como \u0000 en el cuerpo, igual que Meta.
  r = await ingerir(payloadMensaje({ wamid: "wamid.NUL00000000000000000000000", de: "5217771112233", texto: "con nulo \u0000 dentro", ts: String(BASE_TS + 204) }));
  ok(r.nuevos === 1, "un \\u0000 en el texto no rompe el jsonb", r);
  r = await ingerir(payloadMensaje({ wamid: "wamid.BARRA0000000000000000000000", de: "5217771112233", texto: "ruta C:\\\\u0000 literal", ts: String(BASE_TS + 205) }));
  ok(r.nuevos === 1, "una barra escapada seguida de u0000 (texto literal) tampoco rompe", r);
  const conBarra = (await q(`SELECT texto FROM public.mensajes_whatsapp WHERE wamid = 'wamid.BARRA0000000000000000000000'`)).rows[0];
  // En el JSON iban dos barras escapadas + u0000: al decodificar quedan dos barras literales + u0000.
  ok(conBarra.texto === "ruta C:\\\\u0000 literal", "y el texto literal (barras escapadas) se conserva tal cual", conBarra);
  const sinNul = (await q(`SELECT texto FROM public.mensajes_whatsapp WHERE wamid = 'wamid.NUL00000000000000000000000'`)).rows[0];
  ok(sinNul.texto === "con nulo  dentro", "y se guarda sin el NUL", sinNul);
  r = await ingerir(payloadMensaje({ wamid: "wamid.FUTURO00000000000000000000", de: "5217771112233", ts: "999999999999" }));
  ok(r.nuevos === 1, "timestamp del futuro se acepta", r);
  const futuro = (await q(`SELECT ultimo_entrante_at <= now() + interval '5 minutes' AS acotado FROM public.conversaciones_whatsapp WHERE wa_id = '5217771112233'`)).rows[0];
  ok(futuro.acotado === true, "pero se acota a ahora + 5 minutos", futuro);
  r = await ingerir(payloadMensaje({ wamid: "wamid.VIEJO000000000000000000000", texto: "mensaje viejo que llega tarde", ts: String(BASE_TS - 7200) }));
  ok(r.nuevos === 1, "un aviso viejo fuera de orden se guarda", r);
  const convA1 = (await q(`SELECT ultimo_mensaje_texto, no_leidos FROM public.conversaciones_whatsapp WHERE wa_id = '5215512345678'`)).rows[0];
  ok(convA1.ultimo_mensaje_texto === "foto del pastel", "pero no pisa el texto del ultimo mensaje mas reciente", convA1);

  const convsA = (await como("authenticated", A, (q) => q(`SELECT id, wa_id, nombre_perfil, ultimo_mensaje_texto, no_leidos, ultimo_entrante_at FROM public.conversaciones_whatsapp ORDER BY wa_id`))).rows;
  ok(convsA.length === 3, "Ana ve 3 conversaciones", convsA.map((c) => c.wa_id));
  const c1 = convsA.find((c) => c.wa_id === "5215512345678");
  ok(c1 && c1.no_leidos === 4 && c1.nombre_perfil === "Cliente Uno", "contadores y el nombre del ultimo aviso que lo trajo", c1);
  ok(c1 && new Date(c1.ultimo_entrante_at).getTime() === (BASE_TS + 120) * 1000, "ultimo_entrante_at = timestamp de Meta del ultimo mensaje real", c1 && c1.ultimo_entrante_at);
  const c2 = convsA.find((c) => c.wa_id === "5219998887766");
  ok(c2 && c2.ultimo_mensaje_texto === "[unknown]", "sin texto: el tipo entre corchetes", c2);
  const convsB = (await como("authenticated", B, (q) => q(`SELECT id FROM public.conversaciones_whatsapp`))).rows;
  ok(convsB.length === 0, "Beto no ve conversaciones de Ana");
  const convsD = (await como("authenticated", D, (q) => q(`SELECT id FROM public.conversaciones_whatsapp`))).rows;
  ok(convsD.length === 0, "el admin NO ve conversaciones");
  const msgsA = (await como("authenticated", A, (q) => q(`SELECT tipo, texto, estado, direccion FROM public.mensajes_whatsapp ORDER BY marca_tiempo`))).rows;
  ok(msgsA.length === 9 && msgsA.every((m) => m.estado === "recibido" && m.direccion === "entrante"), "Ana ve sus 9 mensajes entrantes", msgsA.length);
  await esperaError("anon", null, `SELECT * FROM public.eventos_webhook_whatsapp`, [], "42501", "anon no lee eventos");
  await esperaError("authenticated", A, `SELECT * FROM public.estados_huerfanos_whatsapp`, [], "42501", "authenticated no lee estados huerfanos");

  console.log("== responder");
  const convId = c1.id;
  const eAjena = await esperaError("authenticated", B, `SELECT public.preparar_envio_whatsapp($1,$2)`, [convId, "hola"], "P0002", "Beto no puede responder en la conversacion de Ana");
  ok(eAjena && /encontró/.test(eAjena.message), "el P0002 viene con acentos", eAjena && eAjena.message);
  await esperaError("anon", null, `SELECT public.preparar_envio_whatsapp($1,$2)`, [convId, "hola"], "42501", "anon no puede preparar (sin EXECUTE)");
  await esperaError("authenticated", A, `SELECT public.preparar_envio_whatsapp($1,$2)`, [convId, "   "], "22023", "texto vacio se rechaza");
  await esperaError("authenticated", A, `SELECT public.preparar_envio_whatsapp($1,$2)`, [convId, "x".repeat(4097)], "22023", "texto de 4097 se rechaza");
  await q(`UPDATE public.conversaciones_whatsapp SET ultimo_entrante_at = now() - interval '25 hours' WHERE id = $1`, [convId]);
  await esperaError("authenticated", A, `SELECT public.preparar_envio_whatsapp($1,$2)`, [convId, "hola"], "55000", "ventana de 24 h cerrada -> 55000");
  await q(`UPDATE public.conversaciones_whatsapp SET ultimo_entrante_at = now() - interval '1 hour' WHERE id = $1`, [convId]);
  const salientes = async () => (await q(`SELECT count(*)::int n FROM public.mensajes_whatsapp WHERE direccion = 'saliente'`)).rows[0].n;
  await q(`UPDATE public.profiles SET is_hidden = true WHERE id = $1`, [A]);
  const eCuenta = await esperaError("authenticated", A, `SELECT public.preparar_envio_whatsapp($1,$2)`, [convId, "hola"], "55000", "con la cuenta suspendida no se responde, como en el chat de VICINO");
  ok(eCuenta && /cuenta está suspendida/.test(eCuenta.message), "y el mensaje dice por que", eCuenta && eCuenta.message);
  ok((await salientes()) === 0, "y no queda ningun mensaje a medias", await salientes());
  await q(`UPDATE public.profiles SET is_hidden = false WHERE id = $1`, [A]);
  const prep = (await como("authenticated", A, (q) => q(`SELECT public.preparar_envio_whatsapp($1,$2) r`, [convId, "  Claro que si, hay pan recien hecho.  "]))).rows[0].r;
  ok(prep.mensaje_id && prep.phone_number_id === PHONE && prep.wa_id === "5215512345678" && prep.texto === "Claro que si, hay pan recien hecho.", "preparar devuelve id, numero, destino y texto limpio", prep);
  const pend = (await q(`SELECT estado, wamid, enviado_por FROM public.mensajes_whatsapp WHERE id = $1`, [prep.mensaje_id])).rows[0];
  ok(pend.estado === "pendiente" && pend.wamid === null && pend.enviado_por === A, "queda pendiente, sin wamid, con autor", pend);
  const cerradoAjeno = (await como("authenticated", B, (q) => q(`SELECT public.cerrar_envio_whatsapp($1,$2) r`, [prep.mensaje_id, "wamid.ENVIADO0000000000000000000"]))).rows[0].r;
  ok(cerradoAjeno === false, "Beto no puede cerrar el envio de Ana");
  await esperaError("authenticated", A, `SELECT public.cerrar_envio_whatsapp($1,$2)`, [prep.mensaje_id, "mal wamid con espacios"], "22023", "wamid invalido al cerrar -> 22023");

  console.log("== carrera: el estado de Meta llega ANTES de cerrar el envio");
  r = await ingerir(payloadEstado({ wamid: "wamid.ENVIADO0000000000000000000", status: "sent" }));
  ok(r.estados === 0 && r.estados_sin_mensaje === 1, "sent sin fila todavia: queda como huerfano", r);
  r = await ingerir(payloadEstado({ wamid: "wamid.ENVIADO0000000000000000000", status: "delivered" }));
  ok(r.estados === 0 && r.estados_sin_mensaje === 1, "delivered sin fila: huerfano actualizado", r);
  const huerfano = (await q(`SELECT estado FROM public.estados_huerfanos_whatsapp WHERE wamid = 'wamid.ENVIADO0000000000000000000'`)).rows[0];
  ok(huerfano && huerfano.estado === "entregado", "el huerfano guarda el de mayor rango", huerfano);
  const cerrado = (await como("authenticated", A, (q) => q(`SELECT public.cerrar_envio_whatsapp($1,$2) r`, [prep.mensaje_id, "wamid.ENVIADO0000000000000000000"]))).rows[0].r;
  ok(cerrado === true, "Ana cierra el envio");
  const env = (await q(`SELECT m.estado, m.wamid, c.ultimo_mensaje_texto FROM public.mensajes_whatsapp m JOIN public.conversaciones_whatsapp c ON c.id = m.conversacion_id WHERE m.id = $1`, [prep.mensaje_id])).rows[0];
  ok(env.estado === "entregado" && env.wamid === "wamid.ENVIADO0000000000000000000" && env.ultimo_mensaje_texto === "Claro que si, hay pan recien hecho.", "al cerrar se aplica el estado huerfano (entregado) y la conversacion refleja el texto", env);
  const huerfanosRestantes = (await q(`SELECT count(*)::int n FROM public.estados_huerfanos_whatsapp`)).rows[0].n;
  ok(huerfanosRestantes === 0, "y el huerfano se consume", huerfanosRestantes);
  const cerradoOtraVez = (await como("authenticated", A, (q) => q(`SELECT public.cerrar_envio_whatsapp($1,$2) r`, [prep.mensaje_id, "wamid.ENVIADO0000000000000000000"]))).rows[0].r;
  ok(cerradoOtraVez === false, "cerrar dos veces no hace nada");

  console.log("== el cierre y el webhook toman el mismo candado");
  // Sin el, un estado que llega mientras se cierra el envio no ve el wamid, se
  // guarda como huerfano y ya nadie lo aplica. Los candados de transaccion se
  // ven en pg_locks hasta el COMMIT.
  const candados = `SELECT classid::text c, objid::text o, objsubid::text s FROM pg_locks WHERE locktype = 'advisory' AND granted`;
  const cuerpoCandado = payloadEstado({ wamid: "wamid.CANDADO000000000000000000", status: "played" });
  const delWebhook = await como("anon", null, async (q) => {
    await q(`SELECT public.ingerir_webhook_whatsapp($1,$2)`, [firmar(cuerpoCandado), cuerpoCandado]);
    return (await q(candados)).rows;
  });
  const prepCandado = (await como("authenticated", A, (q) => q(`SELECT public.preparar_envio_whatsapp($1,$2) r`, [convId, "con candado"]))).rows[0].r;
  const delCierre = await como("authenticated", A, async (q) => {
    await q(`SELECT public.cerrar_envio_whatsapp($1,$2)`, [prepCandado.mensaje_id, "wamid.CONCANDADO00000000000000000"]);
    return (await q(candados)).rows;
  });
  ok(delWebhook.length === 1 && JSON.stringify(delCierre) === JSON.stringify(delWebhook), "cerrar_envio espera al webhook, y al reves", { delWebhook, delCierre });
  // El orden solo se puede leer: con una conexion no hay quien se cruce.
  const cierre = (await q(`SELECT prosrc FROM pg_proc WHERE oid = 'public.cerrar_envio_whatsapp(uuid,text,integer,text)'::regprocedure`)).rows[0].prosrc;
  ok(/PERFORM pg_advisory_xact_lock[\s\S]*\bFOR UPDATE\b/.test(cierre), "cerrar_envio toma el candado antes de bloquear el mensaje, como el webhook");

  console.log("== estados por webhook");
  r = await ingerir(payloadEstado({ wamid: "wamid.ENVIADO0000000000000000000", status: "sent" }));
  ok(r.estados === 0 && r.estados_sin_mensaje === 0, "sent despues de entregado: no retrocede ni es huerfano", r);
  r = await ingerir(payloadEstado({ wamid: "wamid.ENVIADO0000000000000000000", status: "read" }));
  ok(r.estados === 1, "read -> leido", r);
  r = await ingerir(payloadEstado({ wamid: "wamid.ENVIADO0000000000000000000", status: "played" }));
  ok(r.estados === 0 && r.ignorados === 1, "played (audio) se ignora sin error", r);
  r = await ingerir(payloadEstado({ wamid: "wamid.ENVIADO0000000000000000000", status: "failed", errors: [{ code: 131047, title: "Re-engagement message", message: "Re-engagement message", error_data: { details: "Message failed to send because more than 24 hours have passed since the customer last replied to this number." } }] }));
  ok(r.estados === 1, "failed siempre aplica", r);
  const fallido = (await q(`SELECT estado, error_codigo, error_detalle FROM public.mensajes_whatsapp WHERE id = $1`, [prep.mensaje_id])).rows[0];
  ok(fallido.estado === "fallido" && fallido.error_codigo === 131047 && fallido.error_detalle.startsWith("Re-engagement message Message failed"), "fallido con codigo y detalle", fallido);
  r = await ingerir(payloadEstado({ wamid: "wamid.HBgLNTIxNTUxMjM0NTY3OBUCABIYFjNFQjBDMUM3NkY4NkNBNjhBQjQ4RjMA", status: "read" }));
  ok(r.estados === 0 && r.estados_sin_mensaje === 0, "un estado de un mensaje ENTRANTE no toca nada ni es huerfano", r);
  r = await ingerir(payloadEstado({ wamid: "wamid.ENVIADO0000000000000000000", status: "read", phone: PHONE_B }));
  ok(r.estados === 0 && r.estados_sin_mensaje === 0, "un estado de un mensaje de Ana bajo el numero de Beto no toca nada", r);

  console.log("== read sin delivered y cierre como fallido");
  const prep2 = (await como("authenticated", A, (q) => q(`SELECT public.preparar_envio_whatsapp($1,$2) r`, [convId, "segundo"]))).rows[0].r;
  await como("authenticated", A, (q) => q(`SELECT public.cerrar_envio_whatsapp($1,$2)`, [prep2.mensaje_id, "wamid.SEGUNDOENVIO000000000000000"]));
  r = await ingerir(payloadEstado({ wamid: "wamid.SEGUNDOENVIO000000000000000", status: "read" }));
  const leidoDirecto = (await q(`SELECT estado FROM public.mensajes_whatsapp WHERE id = $1`, [prep2.mensaje_id])).rows[0];
  ok(r.estados === 1 && leidoDirecto.estado === "leido", "read sin delivered previo: salta a leido", leidoDirecto);
  const prep3 = (await como("authenticated", A, (q) => q(`SELECT public.preparar_envio_whatsapp($1,$2) r`, [convId, "tercero"]))).rows[0].r;
  const cerrado3 = (await como("authenticated", A, (q) => q(`SELECT public.cerrar_envio_whatsapp($1, NULL, $2, $3) r`, [prep3.mensaje_id, 190, "  Error validating access token  "]))).rows[0].r;
  const f3 = (await q(`SELECT estado, error_codigo, error_detalle, wamid FROM public.mensajes_whatsapp WHERE id = $1`, [prep3.mensaje_id])).rows[0];
  ok(cerrado3 === true && f3.estado === "fallido" && f3.error_codigo === 190 && f3.error_detalle === "Error validating access token" && f3.wamid === null, "fallo de Meta queda registrado", f3);

  console.log("== un estado encuentra su envio por el identificador que mandamos");
  const wamidDe = (nombre) => `wamid.${nombre.padEnd(27, "0")}`;
  const preparar = async (conversacion, texto) => (await como("authenticated", A, (q) => q(`SELECT public.preparar_envio_whatsapp($1,$2) r`, [conversacion, texto]))).rows[0].r.mensaje_id;
  const mensaje = async (id) => (await q(`SELECT m.estado, m.wamid, m.error_codigo, m.error_detalle, c.ultimo_mensaje_texto ultimo FROM public.mensajes_whatsapp m JOIN public.conversaciones_whatsapp c ON c.id = m.conversacion_id WHERE m.id = $1`, [id])).rows[0];

  // Meta no contesto a tiempo: nadie llamo a cerrar_envio y el mensaje sigue pendiente.
  const dudoso = await preparar(convId, "quedo en duda");
  r = await ingerir(payloadEstado({ wamid: wamidDe("DUDOSO"), status: "sent", propio: dudoso }));
  let m = await mensaje(dudoso);
  ok(r.estados === 1 && r.estados_sin_mensaje === 0 && m.estado === "enviado" && m.wamid === wamidDe("DUDOSO"), "un envio pendiente se confirma con el aviso de Meta, sin cerrar_envio", { r, m });
  ok(m.ultimo === "quedo en duda", "y la conversacion refleja el texto", m);
  r = await ingerir(payloadEstado({ wamid: wamidDe("DUDOSO"), status: "read", propio: dudoso }));
  ok(r.estados === 1 && (await mensaje(dudoso)).estado === "leido", "los estados que siguen lo encuentran por su wamid", r);
  const cierreTarde = (await como("authenticated", A, (q) => q(`SELECT public.cerrar_envio_whatsapp($1,$2) r`, [dudoso, wamidDe("DUDOSO")]))).rows[0].r;
  ok(cierreTarde === false && (await mensaje(dudoso)).estado === "leido", "si cerrar_envio llega despues, no cambia nada", cierreTarde);
  r = await ingerir(payloadEstado({ wamid: wamidDe("OTROWAMID"), status: "sent", propio: dudoso }));
  ok(r.estados === 0 && (await mensaje(dudoso)).wamid === wamidDe("DUDOSO"), "un mensaje ya confirmado no cambia de wamid", r);

  const alReves = await preparar(convId, "llega al reves");
  await ingerir(payloadEstado({ wamid: wamidDe("ALREVES"), status: "delivered", propio: alReves }));
  r = await ingerir(payloadEstado({ wamid: wamidDe("ALREVES"), status: "sent", propio: alReves }));
  ok(r.estados === 0 && r.estados_sin_mensaje === 0 && (await mensaje(alReves)).estado === "entregado", "delivered antes que sent: no retrocede ni queda huerfano", r);

  const juntos = await preparar(convId, "dos estados en un aviso");
  const avisoDoble = JSON.parse(payloadEstado({ wamid: wamidDe("JUNTOS"), status: "sent", propio: juntos }));
  const { statuses } = avisoDoble.entry[0].changes[0].value;
  statuses.push({ ...statuses[0], status: "delivered" });
  r = await ingerir(JSON.stringify(avisoDoble));
  ok(r.estados === 2 && (await mensaje(juntos)).estado === "entregado", "sent y delivered en el mismo aviso: los dos se aplican", r);

  const rechazado = await preparar(convId, "rechazado por Meta");
  r = await ingerir(payloadEstado({ wamid: wamidDe("RECHAZADO"), status: "failed", propio: rechazado, errors: [{ code: 131026, title: "Message undeliverable" }] }));
  m = await mensaje(rechazado);
  ok(r.estados === 1 && m.estado === "fallido" && m.error_codigo === 131026 && m.error_detalle === "Message undeliverable" && m.ultimo === "dos estados en un aviso", "failed: queda fallido con su motivo y no pasa a ser el ultimo mensaje", { r, m });

  const deAna = await preparar(convId, "solo de Ana");
  r = await ingerir(payloadEstado({ wamid: wamidDe("DEOTRO"), status: "sent", propio: deAna, phone: PHONE_B }));
  ok(r.estados === 0 && r.estados_sin_mensaje === 1 && (await mensaje(deAna)).estado === "pendiente", "bajo el numero de otro negocio, el envio de Ana no se toca", r);
  const raros = ["", "no-es-un-id", `${deAna} `, deAna.slice(0, -1), 7, { id: deAna }, null];
  const conRaros = [];
  for (const [i, propio] of raros.entries()) conRaros.push(await ingerir(payloadEstado({ wamid: wamidDe(`RARO${i}`), status: "sent", propio })));
  ok(conRaros.every((x) => x.estados === 0 && x.estados_sin_mensaje === 1) && (await mensaje(deAna)).estado === "pendiente", "un identificador que no es nuestro se guarda como huerfano, sin error", conRaros);

  // Esa conversacion ya tiene un mensaje del cliente con hora posterior.
  const tarde = await preparar(convsA.find((c) => c.wa_id === "5217771112233").id, "se confirma tarde");
  await ingerir(payloadEstado({ wamid: wamidDe("TARDE"), status: "sent", propio: tarde }));
  m = await mensaje(tarde);
  ok(m.estado === "enviado" && m.ultimo === "Hola, tienen pan?", "si el cliente ya escribio despues, su mensaje sigue siendo el ultimo", m);

  console.log("== texto que la base no admite (medio emoji, nulos)");
  // Como lo manda Meta: lo que no es ASCII va escapado.
  const escapar = (cuerpo) => cuerpo.replace(/[\u0080-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  for (const [i, [caso, mandado, guardado]] of [
    ["la primera mitad de un emoji", "pan \ud83e y cafe", "pan  y cafe"],
    ["la segunda mitad de un emoji", "pan \udd50 y cafe", "pan  y cafe"],
    ["dos nulos seguidos", "pan\u0000\u0000 y cafe", "pan y cafe"],
    ["un emoji entero junto a uno roto", "pan \ud83e\udd50\ud83e listo", "pan \ud83e\udd50 listo"],
    ["una barra escrita antes de ud83e", "ruta \\ud83e literal \ud83e", "ruta \\ud83e literal "],
  ].entries()) {
    const wamid = wamidDe(`ROTO${i}`);
    const cuerpo = escapar(payloadMensaje({ wamid, de: "5217771112233", texto: mandado, ts: String(BASE_TS + 210 + i) }));
    const res = await ingerir(cuerpo).catch((e) => ({ codigo: e.code }));
    const texto = (await q(`SELECT texto FROM public.mensajes_whatsapp WHERE wamid = $1`, [wamid])).rows[0]?.texto;
    ok(res.nuevos === 1 && texto === guardado, `${caso}: el mensaje entra`, { res, texto });
  }

  console.log("== ritmo");
  let ritmoError = null;
  for (let i = 0; i < 31; i++) {
    try { await como("authenticated", A, (q) => q(`SELECT public.preparar_envio_whatsapp($1,$2)`, [convId, `msg ${i}`])); }
    catch (e) { ritmoError = e; break; }
  }
  ok(ritmoError && ritmoError.code === "55000", "a los 30 salientes por minuto el RPC frena", ritmoError && ritmoError.code);

  console.log("== marcar leida");
  const leidaB = (await como("authenticated", B, (q) => q(`SELECT public.marcar_leida_conversacion_whatsapp($1) r`, [convId]))).rows[0].r;
  ok(leidaB === null, "Beto no marca ni obtiene wamid");
  const noLeidosAntes = (await q(`SELECT no_leidos FROM public.conversaciones_whatsapp WHERE id = $1`, [convId])).rows[0].no_leidos;
  ok(noLeidosAntes === 4, "no_leidos sigue en 4 tras el intento de Beto", noLeidosAntes);
  const leidaA = (await como("authenticated", A, (q) => q(`SELECT public.marcar_leida_conversacion_whatsapp($1) r`, [convId]))).rows[0].r;
  ok(leidaA === "wamid.IMAGEN00000000000000000000", "Ana obtiene el wamid del ultimo entrante real", leidaA);
  const noLeidosDespues = (await q(`SELECT no_leidos FROM public.conversaciones_whatsapp WHERE id = $1`, [convId])).rows[0].no_leidos;
  ok(noLeidosDespues === 0, "no_leidos en 0", noLeidosDespues);
  await q(`UPDATE public.profiles SET is_hidden = true WHERE id = $1`, [A]);
  const leidaSuspendida = (await como("authenticated", A, (q) => q(`SELECT public.marcar_leida_conversacion_whatsapp($1) r`, [convId]))).rows[0].r;
  ok(leidaSuspendida === null, "con la cuenta suspendida no se confirma la lectura, como en Instagram y Messenger", leidaSuspendida);
  await q(`UPDATE public.profiles SET is_hidden = false WHERE id = $1`, [A]);

  console.log("== pausar (solo admin; sigue recibiendo, no responde)");
  await esperaError("authenticated", A, `SELECT public.cambiar_estado_canal_whatsapp($1,false)`, [canalId], "42501", "el dueno NO puede pausar ni reactivar su canal");
  await esperaError("authenticated", B, `SELECT public.cambiar_estado_canal_whatsapp($1,false)`, [canalId], "42501", "otro vendedor tampoco");
  const pausado = (await como("authenticated", D, (q) => q(`SELECT public.cambiar_estado_canal_whatsapp($1,false) r`, [canalId]))).rows[0].r;
  ok(pausado === true, "el admin pausa el canal de Ana");
  r = await ingerir(payloadMensaje({ wamid: "wamid.PAUSADO0000000000000000000", ts: String(BASE_TS + 300), texto: "escribo durante la pausa" }));
  ok(r.nuevos === 1, "con el canal pausado el webhook SIGUE guardando", r);
  await esperaError("authenticated", A, `SELECT public.preparar_envio_whatsapp($1,$2)`, [convId, "hola"], "55000", "con el canal pausado no se responde");
  const reactivado = (await como("authenticated", D, (q) => q(`SELECT public.cambiar_estado_canal_whatsapp($1,true) r`, [canalId]))).rows[0].r;
  ok(reactivado === true, "el admin reactiva");
  const reconectado = (await como("authenticated", D, (q) => q(`SELECT public.cambiar_estado_canal_whatsapp($1,false) r`, [canalId]))).rows[0].r;
  await como("authenticated", D, (q) => q(`SELECT public.conectar_canal_whatsapp($1,$2,$3,$4)`, [A, PHONE, WABA, null]));
  const estadoTrasReconectar = (await q(`SELECT estado FROM public.canales_whatsapp WHERE id = $1`, [canalId])).rows[0].estado;
  ok(reconectado === true && estadoTrasReconectar === "pausado", "volver a conectar no deshace una pausa del admin", estadoTrasReconectar);
  await como("authenticated", D, (q) => q(`SELECT public.cambiar_estado_canal_whatsapp($1,true)`, [canalId]));

  console.log("== FK compuestas: el negocio de conversaciones y mensajes sigue al canal");
  await q(`UPDATE public.canales_whatsapp SET negocio_id = $1 WHERE id = $2`, [E, canalId]);
  const migrados = (await q(`SELECT (SELECT count(*)::int FROM public.conversaciones_whatsapp WHERE negocio_id = $1) c, (SELECT count(*)::int FROM public.mensajes_whatsapp WHERE negocio_id = $1) m, (SELECT count(*)::int FROM public.conversaciones_whatsapp WHERE negocio_id = $2) viejas`, [E, A])).rows[0];
  ok(migrados.c === 3 && migrados.m > 0 && migrados.viejas === 0, "reasignar el canal a mano arrastra negocio_id en conversaciones y mensajes (ON UPDATE CASCADE)", migrados);
  await q(`UPDATE public.canales_whatsapp SET negocio_id = $1 WHERE id = $2`, [A, canalId]);
  await esperaError("postgres", null, `UPDATE public.conversaciones_whatsapp SET negocio_id = $1 WHERE id = $2`, [B, convId], "23503", "una conversacion no puede apuntar a un negocio distinto del de su canal");

  console.log("== desconectar un canal (solo admin, en cascada)");
  r = await ingerir(payloadMensaje({ wamid: "wamid.PARABETO000000000000000000", phone: PHONE_B, de: "5214445556677", nombre: "Cliente de Beto", ts: String(BASE_TS + 400) }));
  ok(r.nuevos === 1, "un mensaje al numero de Beto se guarda", r);
  await esperaError("authenticated", B, `SELECT public.eliminar_canal_whatsapp($1)`, [canalB], "42501", "el dueno no puede desconectar su canal");
  const eliminado = (await como("authenticated", D, (q) => q(`SELECT public.eliminar_canal_whatsapp($1) r`, [canalB]))).rows[0].r;
  const restosB = (await q(`SELECT (SELECT count(*)::int FROM public.canales_whatsapp WHERE id = $1) c, (SELECT count(*)::int FROM public.conversaciones_whatsapp WHERE negocio_id = $2) v, (SELECT count(*)::int FROM public.mensajes_whatsapp WHERE negocio_id = $2) m`, [canalB, B])).rows[0];
  ok(eliminado === true && restosB.c === 0 && restosB.v === 0 && restosB.m === 0, "el admin desconecta y se borran canal, conversaciones y mensajes", restosB);
  const reconectaB = (await como("authenticated", D, (q) => q(`SELECT public.conectar_canal_whatsapp($1,$2,$3,$4) id`, [E, PHONE_B, WABA, null]))).rows[0].id;
  ok(typeof reconectaB === "string", "y el numero se puede conectar a otro negocio");

  console.log("== quien no ensena su numero (el detalle, en scripts/test-whatsapp-sin-numero-sql.ts)");
  const LUZ = "MX.13491208655302741918";
  const deLuz = (extra) => ({ phone: PHONE_B, de: null, bsuid: LUZ, usuario: "luz.mx", nombre: "Luz", ...extra });
  const comoEva = (sql, params) => como("authenticated", E, (q) => q(sql, params)).then((x) => x.rows);
  const lasDeEva = () => comoEva(`SELECT id, wa_id, bsuid, usuario_perfil, no_leidos FROM public.conversaciones_whatsapp WHERE unida_a IS NULL ORDER BY created_at`);
  const contestar = async (conv) => (await comoEva(`SELECT public.preparar_envio_whatsapp($1, 'claro') r`, [conv]))[0].r;

  r = await ingerir(payloadMensaje(deLuz({ wamid: wamidDe("LUZ1"), ts: String(BASE_TS + 500) })));
  const [luz, ...nadieMas] = await lasDeEva();
  ok(r.nuevos === 1 && nadieMas.length === 0 && luz.wa_id === null && luz.bsuid === LUZ && luz.usuario_perfil === "luz.mx" && luz.no_leidos === 1, "sin numero, con identificador: entra con su nombre de usuario", { r, luz });
  r = await ingerir(payloadMensaje(deLuz({ wamid: wamidDe("NADIE"), bsuid: "no es un identificador" })));
  ok(r.ignorados === 1 && r.nuevos === 0, "sin numero ni identificador: ignorado", r);
  ok((await como("authenticated", A, (q) => q(`SELECT 1 FROM public.conversaciones_whatsapp WHERE id = $1`, [luz.id]))).rows.length === 0, "otro negocio no la ve");

  const aLuz = await contestar(luz.id);
  ok(aLuz.wa_id === null && aLuz.bsuid === LUZ && aLuz.phone_number_id === PHONE_B, "se le contesta a su identificador", aLuz);
  await comoEva(`SELECT public.cerrar_envio_whatsapp($1,$2)`, [aLuz.mensaje_id, wamidDe("ALUZ")]);
  const estadoDeLuz = JSON.parse(payloadEstado({ wamid: wamidDe("ALUZ"), status: "delivered", phone: PHONE_B }));
  estadoDeLuz.entry[0].changes[0].value.statuses[0].recipient_user_id = LUZ;
  delete estadoDeLuz.entry[0].changes[0].value.statuses[0].recipient_id;
  r = await ingerir(JSON.stringify(estadoDeLuz));
  ok(r.estados === 1 && (await mensaje(aLuz.mensaje_id)).estado === "entregado", "y el estado que solo trae el identificador se le aplica", r);

  await ingerir(payloadMensaje({ wamid: wamidDe("LUZNUMERO"), phone: PHONE_B, de: "5212221110000", ts: String(BASE_TS + 400) }));
  ok((await lasDeEva()).length === 2, "desde un numero todavia sin identificador es otra conversacion");
  await ingerir(payloadMensaje(deLuz({ wamid: wamidDe("LUZ2"), de: "5212221110000", ts: String(BASE_TS + 600) })));
  const [junta, ...sobran] = await lasDeEva();
  const suyos = (await q(`SELECT count(*)::int n FROM public.mensajes_whatsapp WHERE conversacion_id = $1`, [junta.id])).rows[0].n;
  ok(sobran.length === 0 && junta.wa_id === "5212221110000" && junta.bsuid === LUZ && junta.no_leidos === 3 && suyos === 4, "cuando llegan los dos, queda una con todos sus mensajes", { junta, suyos });
  ok((await contestar(luz.id)).wa_id === "5212221110000", "y desde la que tenia abierta se le contesta al numero");

  r = await ingerir(payloadMensaje({ wamid: wamidDe("LUZCAMBIA"), phone: PHONE_B, de: "5212221110000", contacts: [], ts: String(BASE_TS + 700), tipo: "system", extra: { system: { type: "user_changed_number", wa_id: "5212229998877", user_id: "MX.555", previous_user_id: LUZ } } }));
  const [cambiada, ...otraVez] = await lasDeEva();
  ok(r.nuevos === 1 && otraVez.length === 0 && cambiada.id === junta.id && cambiada.wa_id === "5212229998877" && cambiada.bsuid === "MX.555" && cambiada.no_leidos === 3, "si cambia de numero, sigue en su conversacion", { r, cambiada });

  console.log("== el telefono del negocio, lo editado y lo eliminado (el detalle, en scripts/test-whatsapp-telefono-sql.ts)");
  const cambioDeEva = (field, value) => ({ field, value: { metadata: { phone_number_id: PHONE_B }, ...value } });
  const avisoDeEva = (...changes) => ingerir(JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: WABA, changes }] }));
  const desdeSuTelefono = (msg) => cambioDeEva("smb_message_echoes", { message_echoes: [{ from: "15550009999", to: "5212229998877", timestamp: String(BASE_TS + 800), type: "text", ...msg }] });
  const delCliente = (msg) => cambioDeEva("messages", { messages: [{ from: "5212229998877", from_user_id: "MX.555", timestamp: String(BASE_TS + 810), type: "text", ...msg }] });
  const cuantos = async () => (await comoEva(`SELECT count(*)::int n FROM public.mensajes_whatsapp WHERE conversacion_id = $1`, [junta.id]))[0].n;
  const elDe = async (nombre) => (await comoEva(`SELECT direccion, texto, estado, enviado_por, editado_at IS NOT NULL editado, eliminado_at IS NOT NULL eliminado FROM public.mensajes_whatsapp WHERE wamid = $1`, [wamidDe(nombre)]))[0];
  const ventanaYPendientes = async () => (await q(`SELECT ultimo_entrante_at::text ventana, no_leidos FROM public.conversaciones_whatsapp WHERE id = $1`, [junta.id])).rows[0];

  const antesDelTelefono = await ventanaYPendientes();
  const habia = await cuantos();
  r = await avisoDeEva(desdeSuTelefono({ id: wamidDe("TELEFONO"), text: { body: "te lo aparto" } }));
  const desdeElTelefono = await elDe("TELEFONO");
  ok(r.ecos === 1 && (await cuantos()) === habia + 1 && desdeElTelefono.direccion === "saliente" && desdeElTelefono.estado === "enviado" && desdeElTelefono.enviado_por === null, "lo que contesta desde su telefono sale como propio", { r, desdeElTelefono });
  const trasElTelefono = await ventanaYPendientes();
  ok(trasElTelefono.ventana === antesDelTelefono.ventana && antesDelTelefono.no_leidos === 3 && trasElTelefono.no_leidos === 0, "sin abrir la ventana ni dejar nada sin leer", { antesDelTelefono, trasElTelefono });
  r = await avisoDeEva({ field: "un_campo_nuevo", value: { lo: "que sea" } }, desdeSuTelefono({ id: wamidDe("TELEFONO"), text: { body: "te lo aparto" } }), delCliente({ id: wamidDe("GRACIAS"), text: { body: "gracias, a las 5" } }));
  ok(r.ignorados === 1 && r.ecos === 0 && r.nuevos === 1 && (await cuantos()) === habia + 2, "repetido no se duplica, y un campo que no conocemos no detiene a los demas", r);

  const porCerrar = await contestar(junta.id);
  await avisoDeEva(desdeSuTelefono({ id: wamidDe("CARRERA"), timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "claro" } }));
  await comoEva(`SELECT public.cerrar_envio_whatsapp($1,$2)`, [porCerrar.mensaje_id, wamidDe("CARRERA")]);
  const deLaCarrera = await elDe("CARRERA");
  ok((await cuantos()) === habia + 3 && deLaCarrera.texto === "claro" && deLaCarrera.enviado_por === E, "lo que mando VICINO y tambien avisa el telefono sale una sola vez", deLaCarrera);

  r = await avisoDeEva(delCliente({ id: wamidDe("EDICION"), type: "edit", edit: { original_message_id: wamidDe("GRACIAS"), message: { type: "text", text: { body: "gracias, a las 6" } } } }));
  const editado = await elDe("GRACIAS");
  ok(r.editados === 1 && editado.texto === "gracias, a las 6" && editado.editado === true, "lo que edita el cliente cambia el texto y lo dice", { r, editado });
  r = await avisoDeEva(desdeSuTelefono({ id: wamidDe("RETIRO"), type: "revoke", revoke: { original_message_id: wamidDe("TELEFONO") } }));
  const retirado = await elDe("TELEFONO");
  ok(r.eliminados === 1 && retirado.texto === null && retirado.eliminado === true, "lo que elimina el negocio se queda sin texto", { r, retirado });
  const rastros = (await q(`SELECT count(*)::int n FROM public.eventos_webhook_whatsapp WHERE cuerpo::text ~ 'aparto|a las 5'`)).rows[0].n;
  ok(rastros === 0, "y lo que decian antes no se queda en los avisos guardados", rastros);

  console.log("== purgas (SQL de los jobs, ejecutado a mano)");
  await q(`UPDATE public.eventos_webhook_whatsapp SET recibido_at = now() - interval '8 days'`);
  const borrados = (await q(`DELETE FROM public.eventos_webhook_whatsapp WHERE recibido_at < now() - interval '7 days'`)).rowCount;
  ok(borrados > 0, `la purga de eventos borra (${borrados})`);
  const borradosMsg = (await q(`DELETE FROM public.mensajes_whatsapp WHERE marca_tiempo < now() - interval '180 days'`)).rowCount;
  ok(borradosMsg === 0, "la purga de mensajes no borra lo reciente");
  const convVieja = (await q(`SELECT id FROM public.conversaciones_whatsapp WHERE wa_id = '5219998887766'`)).rows[0].id;
  await q(`DELETE FROM public.mensajes_whatsapp WHERE conversacion_id = $1`, [convVieja]);
  await q(`UPDATE public.conversaciones_whatsapp SET ultimo_mensaje_at = now() - interval '181 days' WHERE id = $1`, [convVieja]);
  await q(`UPDATE public.conversaciones_whatsapp SET ultimo_mensaje_at = now() - interval '181 days' WHERE id = $1`, [convId]);
  const borradasConv = (await q(`DELETE FROM public.conversaciones_whatsapp c WHERE coalesce(c.ultimo_mensaje_at, c.created_at) < now() - interval '180 days' AND NOT EXISTS (SELECT 1 FROM public.mensajes_whatsapp m WHERE m.conversacion_id = c.id)`)).rowCount;
  const sigueConMensajes = (await q(`SELECT count(*)::int n FROM public.conversaciones_whatsapp WHERE id = $1`, [convId])).rows[0].n;
  ok(borradasConv === 1 && sigueConMensajes === 1, "la purga de conversaciones borra la vieja sin mensajes y conserva la que aun tiene", { borradasConv, sigueConMensajes });

  console.log("== borrar la cuenta del negocio limpia su bandeja");
  // delete_user_data (master) borra la fila de profiles al final; todo lo de
  // la bandeja cuelga de profiles con ON DELETE CASCADE. Aqui se borra el
  // perfil directo, que es lo que esa funcion hace con la bandeja. Los avisos
  // guardados los vacia antes: scripts/test-borrar-avisos-de-whatsapp-sql.ts.
  await q(`INSERT INTO public.estados_huerfanos_whatsapp (wamid, negocio_id, estado) VALUES ('wamid.HUERFANOBORRADO000000000', $1, 'entregado') ON CONFLICT DO NOTHING`, [A]);
  const antes = (await q(`SELECT (SELECT count(*)::int FROM public.canales_whatsapp WHERE negocio_id = $1) k, (SELECT count(*)::int FROM public.conversaciones_whatsapp WHERE negocio_id = $1) c, (SELECT count(*)::int FROM public.mensajes_whatsapp WHERE negocio_id = $1) m, (SELECT count(*)::int FROM public.estados_huerfanos_whatsapp WHERE negocio_id = $1) h`, [A])).rows[0];
  ok(antes.k === 1 && antes.c > 0 && antes.m > 0 && antes.h > 0, "antes del borrado Ana tiene canal, conversaciones, mensajes y un estado huerfano", antes);
  await q(`DELETE FROM public.profiles WHERE id = $1`, [A]);
  const despues = (await q(`SELECT (SELECT count(*)::int FROM public.canales_whatsapp WHERE negocio_id = $1) k, (SELECT count(*)::int FROM public.conversaciones_whatsapp WHERE negocio_id = $1) c, (SELECT count(*)::int FROM public.mensajes_whatsapp WHERE negocio_id = $1) m, (SELECT count(*)::int FROM public.estados_huerfanos_whatsapp WHERE negocio_id = $1) h`, [A])).rows[0];
  ok(despues.k === 0 && despues.c === 0 && despues.m === 0 && despues.h === 0, "al borrar el perfil no queda nada de su bandeja", despues);
  const deOtros = (await q(`SELECT count(*)::int n FROM public.canales_whatsapp`)).rows[0].n;
  ok(deOtros === 1, "el canal de otro negocio sigue en su lugar", deOtros);

  await db.close();
  console.log(fallos === 0 ? "\nTODO EN VERDE" : `\n${fallos} FALLO(S)`);
  process.exit(fallos === 0 ? 0 : 1);
}

principal().catch(async (e) => {
  console.error("ERROR", e.code ?? "", e.message, e.position ? `pos ${e.position}` : "", e.where ?? "");
  process.exit(1);
});
