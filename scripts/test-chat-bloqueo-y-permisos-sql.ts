/** Huecos de permisos del chat (informe del 6-dic-2026) en PGlite aislado.
 *
 * Da a chats y messages los privilegios que 20260827110000 documento para
 * produccion (arwdxt a anon y authenticated, sin TRUNCATE) y aplica la cadena
 * real de migraciones del chat. Cada intento corre con SET LOCAL ROLE y el
 * claim del JWT, como pide CLAUDE.md; cada caso vive en su propia transaccion
 * y termina en ROLLBACK.
 *
 * Los casos describen el comportamiento SEGURO: sin la migracion del arreglo
 * (SIN_ARREGLO=1), los de los huecos salen en rojo y los de control en verde.
 * Los controles con bloqueo fijan que cada RPC SECURITY DEFINER conserva su
 * propia regla.
 * MOSTRAR_AUDITORIA=1 imprime lo que la consulta de auditoria de produccion
 * devuelve sobre esta base (lo que el repo predice).
 * Sin base remota, credenciales ni archivos .env. */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const isolatedRequire = createRequire(path.join(root, "package.json"));
const { PGlite } = isolatedRequire(process.env.S04_PGLITE_MODULE ?? "@electric-sql/pglite");
const db = new PGlite();

const ARREGLO = "20261206200000_chat_bloqueo_y_permisos.sql";
const AUDITORIA = "scripts/sql/auditar-permisos-chat-produccion.sql";
const REVERSION = "docs/rollback/20261206200000_chat_bloqueo_y_permisos_rollback.sql";
const LECTURA = "20261223235900_mensajes_lectura_por_columnas.sql";
const LECTURA_REVERSION = "docs/rollback/20261223235900_mensajes_lectura_por_columnas_rollback.sql";

const A = "00000000-0000-4000-8000-000000000001"; // comprador
const B = "00000000-0000-4000-8000-000000000002"; // vendedor
const C = "00000000-0000-4000-8000-000000000003"; // tercero
const chat = "10000000-0000-4000-8000-000000000001";
const pb = "20000000-0000-4000-8000-000000000002"; // producto de B
const pc = "20000000-0000-4000-8000-000000000003"; // producto oculto de C

const migration = (name: string) => readFile(path.join(root, "supabase/migrations", name), "utf8");
const aplicadas: string[] = [];
async function aplicar(name: string, transformar: (sql: string) => string = (sql) => sql) {
  await db.exec(transformar(await migration(name)));
  aplicadas.push(name.slice(0, 14));
}

/** Trozo de una migracion entre dos sentencias; falla si no estan en orden. */
function entre(desde: string, hasta: string) {
  return (sql: string) => {
    const inicio = sql.indexOf(desde);
    const fin = sql.indexOf(hasta, inicio + 1);
    if (inicio < 0 || fin < 0) throw new Error(`recorte vacio: no encuentro "${desde}" ... "${hasta}"`);
    return sql.slice(inicio, fin);
  };
}

/** La reversion trae su BEGIN/COMMIT para el SQL Editor; dentro de un caso no. */
function sinTransaccion(sql: string) {
  const limpio = sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
  if (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/im.test(limpio)) throw new Error("control de transaccion inesperado");
  return limpio;
}

async function scalar(sql: string, params: unknown[] = []) {
  const result = await db.query(sql, params);
  return Object.values(result.rows[0] ?? {})[0] as any;
}

type Intento = { ok: true; valor: any } | { ok: false; code: string; message: string };

/** Corre `sql` como `actor` dentro de la transaccion del caso, en un savepoint. */
async function como(actor: string | null, sql: string, params: unknown[] = [], rol = "authenticated"): Promise<Intento> {
  await db.exec(`SAVEPOINT intento; SET LOCAL ROLE ${rol};`);
  await db.query("SELECT set_config('request.jwt.claims', $1, true)",
    [JSON.stringify(actor ? { sub: actor, role: rol } : { role: rol })]);
  try {
    const valor = await scalar(sql, params);
    await db.exec("RESET ROLE; RELEASE SAVEPOINT intento;");
    return { ok: true, valor };
  } catch (error: any) {
    await db.exec("ROLLBACK TO SAVEPOINT intento; RELEASE SAVEPOINT intento;");
    return { ok: false, code: error.code, message: error.message };
  }
}

function rechazado(intento: Intento, code: string, queHizo: string): string {
  if (intento.ok) throw new Error(`${queHizo}: entro y debio fallar con ${code}`);
  assert.equal(intento.code, code, `${queHizo}: fallo con ${intento.code} (${intento.message}); se esperaba ${code}`);
  return intento.message;
}

function aceptado(intento: Intento, queHizo: string) {
  if (intento.ok) return intento.valor;
  throw new Error(`${queHizo}: fallo con ${intento.code} (${intento.message})`);
}

/** Lo que cada pantalla pide a messages, sacado del codigo de la web: asi se
 *  prueban sus consultas de verdad. Un select vacio pide todas las columnas.
 *  Tambien cuenta lo que se pide incrustado en otra tabla, como el ultimo
 *  mensaje de cada chat: messages!llave(columnas). */
async function consultasDeLaWeb(): Promise<Array<{ archivo: string; columnas: string }>> {
  const consultas: Array<{ archivo: string; columnas: string }> = [];
  const archivos: Array<{ nombre: string; codigo: string }> = [];
  for (const carpeta of ["app", "components", "hooks", "lib"]) {
    const base = path.join(root, "apps/web", carpeta);
    for (const nombre of await readdir(base, { recursive: true })) {
      if (!/\.tsx?$/.test(nombre) || /\.(test|spec)\.tsx?$/.test(nombre)) continue;
      archivos.push({ nombre: `${carpeta}/${nombre}`.replaceAll("\\", "/"), codigo: await readFile(path.join(base, nombre), "utf8") });
    }
  }
  for (const { nombre, codigo } of archivos) {
    const pedidos = codigo.matchAll(/\.from\(\s*["'`]messages["'`]\s*\)([\s\S]{0,400}?)\.select\(\s*(?:(["'`])([\s\S]*?)\2|(\w+))?/g);
    for (const [, medio = "", , literal, constante] of pedidos) {
      if (medio.includes(".from(")) continue;
      // La constante puede venir importada: primero en su archivo y luego en los demas.
      const definicion = new RegExp(`const ${constante} = "([^"]+)"`);
      const lista = constante
        ? codigo.match(definicion)?.[1] ?? archivos.map((otro) => otro.codigo.match(definicion)?.[1]).find(Boolean)
        : literal ?? "*";
      if (!lista) throw new Error(`${nombre}: no encuentro la lista de columnas ${constante}`);
      // Lo incrustado, como autor:profiles!autor_id(nombre), sale de otra tabla.
      const columnas = lista.replace(/[\w:!]+\([^)]*\)/g, "").split(",").map((c) => c.trim()).filter(Boolean).join(", ");
      consultas.push({ archivo: nombre, columnas });
    }
    for (const [, , seleccion = ""] of codigo.matchAll(/\.select\(\s*(["'`])([\s\S]*?)\1/g)) {
      for (const [, columnas = ""] of seleccion.matchAll(/\bmessages(?:!\w+)*\(([^)]*)\)/g)) {
        consultas.push({ archivo: nombre, columnas: columnas.trim() });
      }
    }
  }
  return consultas;
}

/** Columnas que una migracion agrega a messages sin dejar que la app las lea. */
function agregadasSinLectura(sql: string): string[] {
  const agregadas = [...sql.matchAll(/ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?:public\.)?messages\b([^;]*)/gi)]
    .flatMap(([, cuerpo = ""]) => [...cuerpo.matchAll(/ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/gi)].map(([, columna]) => columna!));
  const legibles = [...sql.matchAll(/GRANT\s+SELECT\s*\(([^)]*)\)[^;]*\bmessages\b[^;]*\bauthenticated\b/gi)]
    .flatMap(([, lista = ""]) => lista.split(",").map((c) => c.trim()));
  return agregadas.filter((columna) => !legibles.includes(columna));
}

async function columnasCon(tabla: string, privilegio: "SELECT" | "INSERT" | "UPDATE", rol = "authenticated") {
  const { rows } = await db.query(
    `SELECT a.attname FROM pg_attribute a
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND has_column_privilege($2, a.attrelid, a.attnum, $3)
      ORDER BY a.attnum`, [`public.${tabla}`, rol, privilegio]);
  return rows.map((r: any) => r.attname as string);
}

/** Privilegios efectivos de los roles de la API sobre chats y messages, mas el
 *  guardia de bloqueo: lo que la reversion tiene que dejar como estaba. */
async function efectivos(): Promise<Map<string, boolean>> {
  const { rows } = await db.query(`
    WITH roles(r) AS (VALUES ('anon'), ('authenticated'), ('service_role')),
    tablas(t) AS (VALUES ('public.chats'), ('public.messages'))
    SELECT 'tabla ' || t || ' ' || r || ' ' || p AS k, has_table_privilege(r, t, p) AS v
      FROM roles, tablas,
           (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) tp(p)
    UNION ALL
    SELECT 'columna ' || t || '.' || a.attname || ' ' || r || ' ' || p, has_column_privilege(r, a.attrelid, a.attnum, p)
      FROM roles, tablas
      JOIN pg_attribute a ON a.attrelid = t::regclass AND a.attnum > 0 AND NOT a.attisdropped,
           (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) cp(p)
    UNION ALL
    SELECT 'trigger de messages ' || tgname, true
      FROM pg_trigger WHERE tgrelid = 'public.messages'::regclass AND NOT tgisinternal
    UNION ALL
    SELECT 'funcion ' || f, to_regprocedure(f) IS NOT NULL
      FROM (VALUES ('public.guard_message_block_insert()'),
                   ('vicino_guard.mensaje_entre_bloqueados(uuid,uuid)')) fs(f)`);
  return new Map((rows as any[]).map((r) => [r.k as string, r.v as boolean]));
}

function diferencias(esperado: Map<string, boolean>, real: Map<string, boolean>) {
  return [...new Set([...esperado.keys(), ...real.keys()])]
    .filter((k) => esperado.get(k) !== real.get(k))
    .map((k) => `${k}: se esperaba ${esperado.get(k)}, quedo ${real.get(k)}`);
}

const fallidos: string[] = [];
let pasaron = 0;
async function caso(nombre: string, run: () => Promise<void>) {
  await db.exec("BEGIN");
  try {
    await run();
    pasaron++;
    console.log(`PASS ${nombre}`);
  } catch (error: any) {
    fallidos.push(nombre);
    console.log(`FAIL ${nombre}\n     ${String(error.message).split("\n")[0]}`);
  } finally {
    await db.exec("ROLLBACK");
  }
}

async function montarBase() {
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA vicino_guard;
    -- Supabase trae otra tabla messages. Una consulta por nombre que mire las dos falla solo en produccion.
    CREATE SCHEMA realtime;
    CREATE TABLE realtime.messages (id uuid, topic text, extension text, payload jsonb, inserted_at timestamptz);
    -- Como el auth.uid() de Supabase: claim suelto o dentro de request.jwt.claims.
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    GRANT USAGE ON SCHEMA public, auth TO authenticated, anon, service_role;
    -- Como 20260912100000: vicino_guard solo para anon y authenticated.
    GRANT USAGE ON SCHEMA vicino_guard TO authenticated, anon;
    CREATE TYPE sale_status AS ENUM ('pending_confirmation','completed','cancelled','expired');
    CREATE TYPE review_type AS ENUM ('buyer_to_seller','seller_to_buyer');
    CREATE TABLE profiles (id uuid PRIMARY KEY, nombre text, foto text, trust_level text DEFAULT 'nuevo', es_vendedor boolean DEFAULT false, seller_type text, nombre_negocio text, is_hidden boolean NOT NULL DEFAULT false,
      trust_points integer NOT NULL DEFAULT 0, total_sales integer NOT NULL DEFAULT 0,
      average_rating numeric(3,2) NOT NULL DEFAULT 0, reviews_count integer NOT NULL DEFAULT 0,
      average_rating_as_seller numeric(3,2) NOT NULL DEFAULT 0, reviews_count_as_seller integer NOT NULL DEFAULT 0,
      average_rating_as_buyer numeric(3,2) NOT NULL DEFAULT 0, reviews_count_as_buyer integer NOT NULL DEFAULT 0,
      updated_at timestamptz DEFAULT now());
    CREATE TABLE user_roles (user_id uuid, role text);
    -- Columnas reales de 20260429120000 (sin la FK a auth.users).
    CREATE TABLE user_blocks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      blocker_id uuid NOT NULL, blocked_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT user_blocks_unique_pair UNIQUE (blocker_id, blocked_id),
      CONSTRAINT user_blocks_no_self CHECK (blocker_id <> blocked_id));
    CREATE TABLE products_services (id uuid PRIMARY KEY, creador_id uuid NOT NULL REFERENCES profiles(id),
      titulo text NOT NULL, tipo text DEFAULT 'producto', slug text, categoria text DEFAULT 'otros', precio numeric(10,2), modo_precio text NOT NULL DEFAULT 'precio', precio_negociable boolean NOT NULL DEFAULT false,
      imagen_principal text, estatus text DEFAULT 'disponible', is_hidden boolean DEFAULT false,
      ventas_count integer NOT NULL DEFAULT 0);
    CREATE FUNCTION vicino_guard.cuenta_suspendida() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path=public,pg_temp AS $$ SELECT coalesce((SELECT is_hidden FROM profiles WHERE id=auth.uid()),false) $$;
    CREATE FUNCTION vicino_guard.bloqueados_conmigo() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path=public,pg_temp AS $$ SELECT coalesce(array_agg(CASE WHEN blocker_id=auth.uid() THEN blocked_id ELSE blocker_id END),'{}'::uuid[])
      FROM user_blocks WHERE blocker_id=auth.uid() OR blocked_id=auth.uid() $$;
    REVOKE ALL ON FUNCTION vicino_guard.bloqueados_conmigo() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION vicino_guard.bloqueados_conmigo() TO anon, authenticated;
    CREATE FUNCTION handle_updated_at() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.updated_at=now(); RETURN NEW; END $$;
  `);

  await aplicar("20260819000000_products_services_modo_precio_column.sql");
  await aplicar("20260320000007_sale_confirmations.sql");
  await aplicar("20260320000008_reviews.sql");
  await aplicar("20260320000009_chats_messages.sql",
    (sql) => sql.replace(/ALTER PUBLICATION supabase_realtime ADD TABLE \w+;/g, ""));
  // Privilegios por defecto de Supabase, como los documento 20260827110000 en
  // produccion: arwdxt a anon y authenticated (sin TRUNCATE), todo a service_role.
  await db.exec(`GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON chats, messages TO anon, authenticated;
    GRANT ALL ON chats, messages TO service_role;`);
  await aplicar("20260424000002_one_active_sale_per_chat.sql");
  await aplicar("20260501000001_messages_unique_sale_confirmed.sql");
  await aplicar("20260604000004_drop_chats_updated_at_trigger.sql");
  await aplicar("20260521000012_ratings_delete_trigger.sql");
  await db.exec("ALTER TABLE messages ADD COLUMN is_hidden boolean NOT NULL DEFAULT false; ALTER TABLE reviews ADD COLUMN is_hidden boolean NOT NULL DEFAULT false;");
  await aplicar("20260429120000_moderation_reports.sql",
    entre("CREATE OR REPLACE FUNCTION sync_reviews_visibility()", "-- Índices parciales"));
  await aplicar("20260826120000_sale_confirmations_grant_update.sql");
  // De 20260827110000 solo el bloque de chats: el resto toca tablas ajenas a esta prueba.
  await aplicar("20260827110000_el_cliente_no_escribe_el_veredicto.sql", entre(
    "REVOKE INSERT, UPDATE, DELETE ON public.chats FROM anon;",
    "REVOKE INSERT, UPDATE, DELETE ON public.trust_level_verification FROM anon;"));
  await db.exec(`
    GRANT SELECT ON profiles, products_services, sale_confirmations, reviews, user_roles TO authenticated;
    GRANT INSERT (product_id,buyer_id,seller_id,chat_id,precio_acordado,cantidad,metodo_pago,notas,tipo_entrega,initiated_by)
      ON sale_confirmations TO authenticated;
    GRANT INSERT (sale_confirmation_id, product_id, reviewer_id, reviewed_id, review_type, rating, comentario, fotos)
      ON reviews TO authenticated;
    GRANT UPDATE (respuesta, respuesta_fecha) ON reviews TO authenticated;
  `);
  await aplicar("20260912300000_iniciar_conversacion_idempotente.sql");
  await aplicar("20260912310000_get_or_create_chat_on_conflict.sql");

  await db.exec(`INSERT INTO profiles(id,nombre) VALUES ('${A}','Comprador A'),('${B}','Vendedor B'),('${C}','Tercero C');
    INSERT INTO products_services(id,creador_id,titulo,precio,estatus,is_hidden) VALUES
      ('${pb}','${B}','Producto B',30,'disponible',false),
      ('${pc}','${C}','Producto oculto de C',40,'disponible',true);
    INSERT INTO chats(id,comprador_id,vendedor_id,ultimo_producto_id) VALUES ('${chat}','${A}','${B}','${pb}');
  `);

  await aplicar("20260925010000_chat_producto_y_venta_atomica.sql");
  await aplicar("20260927160000_resenas_sin_columnas_forjables.sql");
  await aplicar("20261015164501_mcs_chat_personal_state_security.sql");
  await aplicar("20261003213000_identidad_publica_modo_tienda.sql", (sql) => {
    const fin = sql.indexOf("REVOKE ALL");
    if (fin < 0) throw new Error("recorte vacio en 20261003213000");
    return sql.slice(0, fin);
  });
  await db.exec("ALTER TABLE products_services ENABLE ROW LEVEL SECURITY; CREATE POLICY visible_products ON products_services FOR SELECT USING(NOT is_hidden);");
  await aplicar("20261023010000_venta_chat_y_resenas_local.sql");
  await aplicar("20261024181849_venta_chat_precio_fijo_catalogo.sql");
  // De los pagos (20261217090000), confirmar_venta solo mira esta columna.
  await db.exec("ALTER TABLE sale_confirmations ADD COLUMN modo_cobro text NOT NULL DEFAULT 'directo';");
  await aplicar("20261231001000_confirmar_venta_con_bloqueo.sql");
}

async function main() {
  await montarBase();
  const antesDelArreglo = await efectivos();
  const arreglo = process.env.SIN_ARREGLO ? null : await migration(ARREGLO).catch(() => null);
  let conArreglo = antesDelArreglo;
  if (arreglo) {
    await db.exec(arreglo);
    aplicadas.push(ARREGLO.slice(0, 14));
    conArreglo = await efectivos();
  } else {
    console.log(`(sin ${ARREGLO}: los casos de los huecos deben salir en rojo)\n`);
  }
  await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);");
  for (const version of aplicadas) {
    await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1) ON CONFLICT DO NOTHING", [version]);
  }

  const enviar = (autor: string, rol = "authenticated") => como(rol === "authenticated" ? autor : null,
    "INSERT INTO messages(chat_id,autor_id,texto) VALUES($1,$2,'hola') RETURNING id", [chat, autor], rol);
  const estadoChat = async () => (await db.query(
    "SELECT no_leidos_comprador, oculto_para_comprador, updated_at FROM chats WHERE id=$1", [chat])).rows[0] as any;
  const bloquear = (quien: string, a: string) =>
    db.query("INSERT INTO user_blocks(blocker_id, blocked_id) VALUES ($1,$2)", [quien, a]);

  // -- La consulta para produccion --------------------------------------------
  await caso("auditoria: la consulta de produccion corre en una transaccion READ ONLY", async () => {
    await db.exec("SET TRANSACTION READ ONLY");
    const { rows } = await db.query(await readFile(path.join(root, AUDITORIA), "utf8"));
    const fila = (clave: string) => (rows as any[]).find((r) => r.comprobacion === clave)?.resultado ?? "";
    assert.match(fila("chats: privilegios de TABLA"), arreglo ? /authenticated INSERT=no/ : /authenticated INSERT=SI/);
    assert.equal(fila("messages: authenticated puede INSERT en"),
      arreglo ? "chat_id, autor_id, texto, attachments" : await scalar(
        `SELECT string_agg(attname, ', ' ORDER BY attnum) FROM pg_attribute
          WHERE attrelid = 'public.messages'::regclass AND attnum > 0 AND NOT attisdropped`));
    assert.equal(fila("funciones esperadas que NO existen"), arreglo
      ? "public.call_send_push_on_message"
      : "public.call_send_push_on_message, public.guard_message_block_insert, vicino_guard.mensaje_entre_bloqueados");
    if (arreglo) {
      assert.match(fila("funcion public.guard_message_block_insert()"), /^definer false .*bloqueos=true/);
      assert.match(fila("funcion vicino_guard.mensaje_entre_bloqueados(uuid, uuid)"),
        /^definer true .*EXECUTE anon=false authenticated=true service_role=true .*bloqueos=true/);
      assert.equal(fila("esquema vicino_guard: USAGE"), "anon=true, authenticated=true, service_role=true");
      assert.match(fila("trigger messages / aa_guard_message_block_insert"), /^BEFORE INSERT ROW .*definer false .*bloqueos=true/);
    }
    if (process.env.MOSTRAR_AUDITORIA) {
      for (const r of rows as any[]) console.log(`  ${r.n} | ${r.comprobacion} | ${r.resultado}`);
    }
  });

  // -- Hueco 1: el bloqueo no frena mensajes en un chat que ya existia ---------
  await caso("hueco 1: con bloqueo, el bloqueado no puede escribir en el chat que ya existia", async () => {
    await bloquear(A, B);
    await db.query("UPDATE chats SET oculto_para_comprador=true, deleted_at_comprador=now() WHERE id=$1", [chat]);
    const antes = await estadoChat();
    const intento = await enviar(B);
    const despues = await estadoChat();
    const mensaje = rechazado(intento, "PT404", `B, bloqueado por A, le escribio (no leidos de A ${antes.no_leidos_comprador}->${despues.no_leidos_comprador}, chat oculto para A ${antes.oculto_para_comprador}->${despues.oculto_para_comprador})`);
    assert.match(mensaje, /ya no está disponible/);
  });
  await caso("hueco 1: con bloqueo, quien bloqueo tampoco puede escribir", async () => {
    await bloquear(A, B);
    rechazado(await enviar(A), "PT404", "A escribio a B despues de bloquearlo");
  });
  await caso("hueco 1: con bloqueo, tampoco entra un mensaje desde el backend", async () => {
    await bloquear(B, A);
    rechazado(await enviar(A, "service_role"), "PT404", "service_role metio un mensaje de A en un chat bloqueado");
  });
  await caso("control: el guardia no revela bloqueos ajenos (C escribe como A en el chat de A y B)", async () => {
    await bloquear(B, A);
    rechazado(await como(C, "INSERT INTO messages(chat_id,autor_id,texto) VALUES($1,$2,'x') RETURNING id", [chat, A]),
      "42501", "C escribio como A: si sale PT404, el guardia revela que B bloqueo a A");
  });
  await caso("control: sin bloqueo el mensaje entra, sube el no leido y el chat reaparece", async () => {
    await db.query("UPDATE chats SET oculto_para_comprador=true, updated_at='2026-01-01' WHERE id=$1", [chat]);
    const antes = await estadoChat();
    aceptado(await enviar(B), "B escribe a A sin bloqueo");
    const despues = await estadoChat();
    assert.equal(despues.no_leidos_comprador, antes.no_leidos_comprador + 1);
    assert.equal(despues.oculto_para_comprador, false);
    assert.ok(despues.updated_at > antes.updated_at, "el mensaje debe subir el chat en la bandeja");
  });
  await caso("control: al desbloquear se puede volver a escribir", async () => {
    await bloquear(A, B);
    await db.query("DELETE FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2", [A, B]);
    aceptado(await enviar(B), "B escribe a A despues del desbloqueo");
  });
  // Los RPC SECURITY DEFINER aplican su propia regla de bloqueo y el guardia
  // de la API no debe cambiarla: todos rechazan. Todos los casos de
  // confirmar_venta, en scripts/test-confirmar-venta-con-bloqueo-sql.ts.
  const revision = async () => Number(await scalar("SELECT producto_revision FROM chats WHERE id=$1", [chat]));
  const iniciarVenta = async (actor: string) => como(actor,
    "SELECT iniciar_confirmacion_venta($1,$2,$3,gen_random_uuid(),30,1)", [chat, pb, await revision()]);
  for (const [bloquea, bloqueada] of [[A, B], [B, A]] as const) {
    await caso(`control: con bloqueo de ${bloquea === A ? "A a B" : "B a A"}, confirmar_venta no cierra la venta que ya estaba pendiente; al quitarlo, si`, async () => {
      const venta = aceptado(await iniciarVenta(A), "A inicia la confirmacion de venta").confirmation.id as string;
      const confirmar = (quien: string) => como(quien, "SELECT confirmar_venta($1)", [venta]);
      const quedo = async () => [await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [venta]), await scalar(
        "SELECT count(*)::int FROM messages WHERE sale_confirmation_id=$1 AND message_type='sale_confirmed'", [venta])];
      await bloquear(bloquea, bloqueada);
      assert.match(rechazado(await confirmar(B), "PT404", "B cerro la venta con un bloqueo"), /Chat no disponible/);
      assert.equal(aceptado(await confirmar(A), "A repite la suya").alreadyConfirmed, true);
      assert.deepEqual(await quedo(), ["pending_confirmation", 0]);
      await db.query("DELETE FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2", [bloquea, bloqueada]);
      aceptado(await confirmar(B), "B cierra la venta despues del desbloqueo");
      assert.deepEqual(await quedo(), ["completed", 1]);
    });
  }
  // Con un bloqueo de por medio cualquiera de las dos la puede cancelar: sin eso se quedaba atorada hasta vencer.
  for (const [papel, quien, otra] of [["quien compra", A, B], ["quien vende", B, A]] as const) {
    await caso(`con bloqueo, ${papel} puede leer y cancelar la venta pendiente; un tercero no, y no se escribe nada en el chat`, async () => {
      const venta = aceptado(await iniciarVenta(A), "A inicia la confirmacion de venta").confirmation.id as string;
      await bloquear(otra, quien);
      rechazado(await como(quien, "SELECT get_chat_operations($1)", [chat]), "PT404", "el chat con bloqueo dio sus ventas");
      const leer = "SELECT id FROM sale_confirmations WHERE chat_id=$1 AND status='pending_confirmation'";
      assert.equal(aceptado(await como(quien, leer, [chat]), "leer la venta pendiente con bloqueo"), venta);
      assert.equal(aceptado(await como(C, leer, [chat]), "C busca la venta"), undefined, "C leyo una venta ajena");

      // Lo que manda cancelSale, con la sesion de la persona.
      const cancelar = (actor: string) => como(actor,
        `UPDATE sale_confirmations SET status='cancelled', cancelled_at=now(), cancelled_by=$2, cancel_reason='Prueba'
          WHERE id=$1 AND status='pending_confirmation' RETURNING id`, [venta, actor]);
      const mensajes = () => scalar("SELECT count(*)::int FROM messages WHERE chat_id=$1", [chat]);
      const antes = await mensajes();
      assert.equal(aceptado(await cancelar(C), "C intenta cancelar"), undefined, "C cancelo una venta ajena");
      assert.equal(aceptado(await cancelar(quien), "cancelar con bloqueo"), venta);
      assert.equal(await scalar("SELECT status::text FROM sale_confirmations WHERE id=$1", [venta]), "cancelled");
      assert.equal(await mensajes(), antes);
    });
  }
  await caso("control: con bloqueo, iniciar_conversacion sigue rechazando", async () => {
    await bloquear(B, A);
    const mensaje = rechazado(await como(A, "SELECT iniciar_conversacion($1,$2,'compra',gen_random_uuid())", [B, pb]),
      "PT404", "iniciar_conversacion abrio conversacion con un bloqueo de por medio");
    assert.match(mensaje, /vendedor no disponible/);
  });
  await caso("control: con bloqueo, iniciar_confirmacion_venta sigue rechazando", async () => {
    await bloquear(A, B);
    assert.match(rechazado(await iniciarVenta(A), "PT404", "A inicio una venta con B bloqueado"), /Chat no disponible/);
  });
  await caso("control: con bloqueo, seleccionar_producto_chat sigue rechazando", async () => {
    await bloquear(B, A);
    const intento = await como(A, "SELECT seleccionar_producto_chat($1,$2,$3)", [chat, pb, await revision()]);
    assert.match(rechazado(intento, "PT404", "A cambio el producto del chat con un bloqueo"), /Chat no disponible/);
  });
  await caso("control: con bloqueo, responder_intencion_compra sigue rechazando", async () => {
    const solicitud = aceptado(await como(A, "SELECT iniciar_conversacion($1,$2,'compra',gen_random_uuid())", [B, pb]),
      "A pide comprar a B").message_id as string;
    await bloquear(A, B);
    const intento = await como(B, "SELECT responder_intencion_compra($1,'aceptar')", [solicitud]);
    assert.match(rechazado(intento, "PT404", "B respondio con bloqueo la solicitud de A"), /Chat no disponible/);
  });
  // Las filas 81 y 82 de la auditoria miden el hueco 1: solo mensajes de
  // usuario. Los de sistema que dejan los RPC de venta no son abuso.
  await caso("auditoria: las filas 81 y 82 solo cuentan mensajes de usuario escritos tras el bloqueo", async () => {
    const venta = aceptado(await iniciarVenta(A), "A inicia la confirmacion de venta").confirmation.id as string;
    aceptado(await como(B, "SELECT confirmar_venta($1)", [venta]), "B cierra la venta pendiente");
    // Todo el caso vive en una transaccion (mismo now()): el bloqueo va una hora antes, y asi los dos mensajes de la
    // venta quedan escritos tras el.
    await db.query("INSERT INTO user_blocks(blocker_id, blocked_id, created_at) VALUES ($1,$2, now() - interval '1 hour')", [B, A]);
    // Un mensaje de usuario de A tras el bloqueo, como los que dejaba pasar el
    // hueco 1 (como postgres, que no pasa por el guardia de la API).
    await db.query("INSERT INTO messages(chat_id, autor_id, texto) VALUES ($1,$2,'hola')", [chat, A]);
    const { rows } = await db.query(await readFile(path.join(root, AUDITORIA), "utf8"));
    const fila = (clave: string) => (rows as any[]).find((r) => r.comprobacion === clave)?.resultado ?? "(no esta)";
    assert.equal(fila("uso: mensajes de usuario del bloqueado escritos despues del bloqueo"), "1",
      "la fila 81 debe contar el mensaje de usuario de A y no el sale_proposed");
    assert.equal(fila("uso: mensajes de usuario del que bloqueo escritos despues del bloqueo"), "0",
      "la fila 82 no debe contar el sale_confirmed que deja confirmar_venta");
  });

  // -- Hueco 2: INSERT de tabla en chats ----------------------------------------
  await caso("hueco 2: nadie crea chats con INSERT directo (contadores, fechas y estado del otro)", async () => {
    const intento = await como(A, `INSERT INTO chats(comprador_id, vendedor_id, ultimo_producto_id, no_leidos_vendedor,
        oculto_para_vendedor, created_at, updated_at)
      VALUES ($1,$2,$3,99,true,'2020-01-01','2099-01-01') RETURNING id`, [A, C, pc]);
    rechazado(intento, "42501", "A creo por INSERT directo un chat con C: 99 no leidos, oculto para C, producto oculto y fechas forjadas");
  });
  await caso("hueco 2: authenticated no tiene INSERT en ninguna columna de chats", async () => {
    assert.deepEqual(await columnasCon("chats", "INSERT"), []);
  });
  await caso("control: get_or_create_chat sigue creando el chat", async () => {
    assert.ok(aceptado(await como(A, "SELECT get_or_create_chat($1,$2,NULL)", [A, C]), "get_or_create_chat de A con C"));
  });

  // -- Hueco 3: columnas forjables de messages ---------------------------------
  const forjables: Array<[string, string]> = [
    ["created_at", "'2020-01-01T00:00:00Z'"],
    ["leido_por_vendedor", "true"],
    ["is_hidden", "true"],
    ["publicacion_id", `'${pc}'`],
  ];
  for (const [columna, valor] of forjables) {
    await caso(`hueco 3: el cliente no puede fijar messages.${columna}`, async () => {
      const intento = await como(A, `INSERT INTO messages(chat_id,autor_id,texto,${columna}) VALUES($1,$2,'x',${valor}) RETURNING id`, [chat, A]);
      rechazado(intento, "42501", `A envio un mensaje con ${columna}=${valor}`);
    });
  }
  await caso("hueco 3: authenticated solo puede INSERT en chat_id, autor_id, texto y attachments", async () => {
    assert.deepEqual(await columnasCon("messages", "INSERT"), ["chat_id", "autor_id", "texto", "attachments"]);
    assert.deepEqual(await columnasCon("messages", "INSERT", "anon"), []);
    assert.deepEqual(await columnasCon("messages", "UPDATE"), []);
  });
  await caso("control: el envio normal del cliente (texto y fotos) sigue entrando", async () => {
    aceptado(await como(A, "INSERT INTO messages(chat_id,autor_id,texto,attachments) VALUES($1,$2,'hola','[]'::jsonb) RETURNING id", [chat, A]), "envio normal de A");
  });
  await caso("control: los RPC del chat siguen escribiendo mensajes con sus columnas internas", async () => {
    const r = aceptado(await como(A, "SELECT iniciar_conversacion($1,$2,'compra',gen_random_uuid())", [B, pb]), "iniciar_conversacion de A con B");
    assert.equal(await scalar("SELECT message_type FROM messages WHERE id=$1", [r.message_id]), "purchase_intent");
  });

  // -- Hueco 4: chats.updated_at ------------------------------------------------
  await caso("hueco 4: un participante no puede mover la bandeja del otro con updated_at", async () => {
    rechazado(await como(A, "UPDATE chats SET updated_at='2099-01-01' WHERE id=$1 RETURNING id", [chat]),
      "42501", "A fijo el updated_at del chat en 2099");
  });
  await caso("hueco 4: authenticated solo puede UPDATE en su estado personal de chats", async () => {
    assert.deepEqual(await columnasCon("chats", "UPDATE"), ["no_leidos_comprador", "no_leidos_vendedor",
      "oculto_para_comprador", "oculto_para_vendedor", "deleted_at_comprador", "deleted_at_vendedor"]);
  });
  await caso("control: ocultar el chat (hideChat) sigue funcionando", async () => {
    aceptado(await como(A, "UPDATE chats SET oculto_para_comprador=true, deleted_at_comprador=now(), no_leidos_comprador=0 WHERE id=$1 RETURNING id", [chat]), "A oculta su chat");
  });
  await caso("control: marcar como leido sigue funcionando", async () => {
    await db.query("UPDATE chats SET no_leidos_comprador=3 WHERE id=$1", [chat]);
    aceptado(await como(A, "SELECT mark_messages_as_read($1,$2)", [chat, A]), "A marca su chat como leido");
    assert.equal(await scalar("SELECT no_leidos_comprador FROM chats WHERE id=$1", [chat]), 0);
  });

  // -- Idempotencia y reversion --------------------------------------------------
  if (arreglo) {
    await caso("idempotencia: aplicar la migracion otra vez no cambia nada", async () => {
      await db.exec(arreglo);
      const otraVez = diferencias(conArreglo, await efectivos());
      assert.deepEqual(otraVez, [], `la segunda aplicacion cambio permisos:\n${otraVez.join("\n")}`);
    });
  }
  const reversion = arreglo ? await readFile(path.join(root, REVERSION), "utf8") : null;
  if (reversion) {
    await caso("reversion: deja los permisos efectivos como antes y la migracion se puede reaplicar", async () => {
      await db.exec(sinTransaccion(reversion));
      const tras = diferencias(antesDelArreglo, await efectivos());
      assert.deepEqual(tras, [], `la reversion no deja todo como estaba:\n${tras.join("\n")}`);
      await db.exec(arreglo!);
      const reaplicada = diferencias(conArreglo, await efectivos());
      assert.deepEqual(reaplicada, [], `reaplicar tras revertir no da lo mismo:\n${reaplicada.join("\n")}`);
    });
  }

  // -- Orden con 20261202120000 (metricas: en master, aun no en produccion) ----
  await db.exec(`
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email_confirmed_at timestamptz, phone_confirmed_at timestamptz);
    CREATE TABLE public.cuentas_internas (user_id uuid PRIMARY KEY REFERENCES auth.users(id));
    INSERT INTO auth.users(id,email_confirmed_at) SELECT id,now() FROM public.profiles;
  `);
  await aplicar("20260320000010_favorites.sql");
  await aplicar("20261202120000_metricas_comportamiento_privadas.sql");
  const conMetricas = ["chat_id", "autor_id", "texto", "attachments", "metricas_contexto_id", "metricas_respuesta_a"];
  /** Con metricas aplicada: el envio de sendMessage con contexto entra y el
   *  guardia sigue mandando (dispara antes que metricas_validar_contexto). */
  const enviosConMetricas = async () => {
    await db.exec(`UPDATE metricas_privadas.configuracion SET captura = true WHERE id;
      INSERT INTO metricas_privadas.piloto_vendedores(vendedor_id) VALUES ('${B}') ON CONFLICT DO NOTHING;`);
    const contexto = aceptado(await como(A, "SELECT crear_contexto_consulta_metricas($1,$2)", [chat, pb]),
      "A crea el contexto de su consulta").contexto_id as string;
    assert.ok(contexto, "crear_contexto_consulta_metricas no devolvio contexto");
    aceptado(await como(A, `INSERT INTO messages(chat_id,autor_id,texto,attachments,metricas_contexto_id)
      VALUES($1,$2,'hola','[]'::jsonb,$3) RETURNING id`, [chat, A, contexto]), "A envia con contexto de metricas");
    await bloquear(B, A);
    rechazado(await enviar(A), "PT404", "con metricas aplicada, A escribio a B que lo bloqueo");
  };
  await caso("orden arreglo -> metricas: el cliente conserva INSERT en las columnas de metricas", async () => {
    assert.deepEqual(await columnasCon("messages", "INSERT"), conMetricas);
    await enviosConMetricas();
  });
  await caso("orden metricas -> arreglo: sobre la base revertida, el arreglo devuelve las columnas de metricas", async () => {
    if (!reversion) throw new Error(`falta ${REVERSION}`);
    await db.exec(sinTransaccion(reversion));
    assert.ok((await columnasCon("messages", "INSERT")).includes("created_at"), "la reversion no reabrio messages");
    await db.exec(arreglo!);
    assert.deepEqual(await columnasCon("messages", "INSERT"), conMetricas);
    assert.deepEqual(await columnasCon("chats", "INSERT"), []);
    await enviosConMetricas();
  });

  // -- Lectura de messages por columnas (20261223235900) -----------------------
  const leidasAntes = await columnasCon("messages", "SELECT");
  const antesDeLectura = await efectivos();
  const lectura = await migration(LECTURA).catch(() => null);
  if (lectura) await db.exec(lectura);
  await caso("lectura: authenticated lee messages por columnas, sin la interna de metricas", async () => {
    assert.equal(await scalar("SELECT has_table_privilege('authenticated','public.messages','SELECT')"), false);
    assert.deepEqual(await columnasCon("messages", "SELECT"), leidasAntes.filter((columna: string) => columna !== "metricas_contexto_id"));
    for (const quien of [A, B]) {
      rechazado(await como(quien, "SELECT metricas_contexto_id FROM messages LIMIT 1"), "42501", "leyo la columna interna");
      rechazado(await como(quien, "SELECT * FROM messages LIMIT 1"), "42501", "leyo la tabla entera");
    }
  });
  await caso("lectura: entran todas las consultas que la web hace a messages", async () => {
    aceptado(await enviar(A), "A envia");
    const consultas = await consultasDeLaWeb();
    assert.ok(consultas.length >= 6, `solo encontre ${consultas.length} consultas`);
    // La lista de chats lee messages incrustado en chats: que siga a la vista de esta prueba.
    assert.ok(consultas.some(({ archivo }) => archivo === "lib/chat/lista-core.ts"), "no encontre el ultimo mensaje de la lista de chats");
    for (const { archivo, columnas } of consultas) {
      aceptado(await como(B, `SELECT ${columnas} FROM messages WHERE chat_id=$1`, [chat]), `${archivo} pide ${columnas}`);
    }
    // Corre con los permisos de quien llama, no con los de su duenio.
    aceptado(await como(A, "SELECT get_chat_operations($1)", [chat]), "get_chat_operations");
  });
  await caso("lectura: se escribe igual que antes, tambien con metricas encendidas", async () => {
    assert.deepEqual(await columnasCon("messages", "INSERT"), conMetricas);
    await enviosConMetricas();
  });
  await caso("lectura: aplicarla otra vez no cambia nada", async () => {
    const antes = await efectivos();
    await db.exec(lectura!);
    assert.deepEqual(diferencias(antes, await efectivos()), []);
  });
  await caso("lectura: la reversion deja los permisos como estaban", async () => {
    await db.exec(sinTransaccion(await readFile(path.join(root, LECTURA_REVERSION), "utf8")));
    assert.deepEqual(diferencias(antesDeLectura, await efectivos()), []);
  });
  await caso("lectura: una columna nueva de messages trae su GRANT SELECT", async () => {
    const nueva = "ALTER TABLE public.messages ADD COLUMN nueva text;";
    assert.deepEqual(agregadasSinLectura(nueva), ["nueva"]);
    assert.deepEqual(agregadasSinLectura(`${nueva} GRANT SELECT (nueva), INSERT (nueva) ON public.messages TO authenticated;`), []);
    // Hasta 20261215120000 las leia el permiso de tabla; desde entonces, cada una el suyo.
    for (const archivo of (await readdir(path.join(root, "supabase/migrations"))).filter((f) => f > "20261215120001")) {
      assert.deepEqual(agregadasSinLectura(await migration(archivo)), [], `${archivo}: falta GRANT SELECT (columna) ON public.messages TO authenticated`);
    }
  });

  console.log(`\n${pasaron} pasaron, ${fallidos.length} fallaron`);
  if (fallidos.length) {
    console.log(`FALLARON:\n - ${fallidos.join("\n - ")}`);
    process.exitCode = 1;
  }
  await db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
