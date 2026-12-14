/** Largo de messages.texto y ritmo de mensajes por autor, en PGlite aislado.
 *
 * sendMessage (apps/web/app/(marketplace)/chat/actions.ts) corta el texto en
 * 2000 caracteres y aplica writeRateLimit, pero un INSERT directo por
 * PostgREST con la sesion del usuario no pasa por ahi. Esta prueba fija:
 *   - la consulta de medicion para produccion
 *     (scripts/sql/medir-largo-y-ritmo-de-mensajes.sql): corre en una
 *     transaccion READ ONLY, mide bien y no imprime textos ni ids;
 *   - la migracion 20261214004500: el tope de 2000 caracteres vale para
 *     todos, y el limite de 30 mensajes por minuto y 300 por hora frena al
 *     cliente sin tocar a los RPC SECURITY DEFINER ni a service_role. Se puede
 *     reaplicar y revertir, y se niega a aplicarse si sus premisas no se cumplen;
 *   - la migracion 20261214011500: valida ese tope y no cambia nada mas. Se
 *     puede reaplicar, y con el tope ya validado no pide candados. Falla sin
 *     cambiar nada si falta el tope, si su condicion es otra o si queda un
 *     texto viejo de mas de 2000.
 *
 * La base es la misma cadena real de migraciones del chat que
 * scripts/test-chat-bloqueo-y-permisos-sql.ts, con los privilegios por
 * defecto que 20260827110000 documento para produccion. Cada intento corre con
 * SET LOCAL ROLE y el claim del JWT, como pide CLAUDE.md; cada caso vive en su
 * propia transaccion y termina en ROLLBACK.
 * Los casos describen el comportamiento SEGURO: sin la migracion
 * (SIN_ARREGLO=1) los de los huecos salen en rojo y los de control en verde.
 * Con SIN_VALIDAR=1 falta solo 20261214011500 y salen en rojo los casos de la
 * validacion.
 * MOSTRAR_MEDICION=1 imprime lo que devuelve la consulta sobre esta base.
 * Sin base remota, credenciales ni archivos .env. */
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const isolatedRequire = createRequire(path.join(root, "package.json"));
const { PGlite } = isolatedRequire(process.env.S04_PGLITE_MODULE ?? "@electric-sql/pglite");
const db = new PGlite();

const BLOQUEO = "20261206200000_chat_bloqueo_y_permisos.sql";
const ARREGLO = "20261214004500_mensajes_largo_y_ritmo.sql";
const MEDICION = "scripts/sql/medir-largo-y-ritmo-de-mensajes.sql";
const REVERSION = "docs/rollback/20261214004500_mensajes_largo_y_ritmo_rollback.sql";
const VALIDAR = "20261214011500_mensajes_validar_tope_de_largo.sql";
const REVERSION_VALIDAR = "docs/rollback/20261214011500_mensajes_validar_tope_de_largo_rollback.sql";
const POR_MINUTO = 30;
const POR_HORA = 300;

const A = "00000000-0000-4000-8000-000000000001"; // comprador
const B = "00000000-0000-4000-8000-000000000002"; // vendedor
const C = "00000000-0000-4000-8000-000000000003"; // tercero
const chat = "10000000-0000-4000-8000-000000000001";
const pb = "20000000-0000-4000-8000-000000000002"; // producto de B
const pc = "20000000-0000-4000-8000-000000000003"; // producto oculto de C

const migrationPath = (name: string) => path.join(root, "supabase/migrations", name);
const migration = (name: string) => readFile(migrationPath(name), "utf8");
const existe = (ruta: string) => access(ruta).then(() => true, () => false);
const leerSiExiste = (ruta: string) => readFile(ruta, "utf8").catch(() => null);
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

/** Un archivo que el caso necesita; si falta, el caso falla en rojo. */
function requerir(sql: string | null, nombre: string): string {
  if (sql === null) throw new Error(`falta ${nombre}`);
  return sql;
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

/** Corre un archivo entero como postgres, en un savepoint del caso. */
async function intentar(sql: string): Promise<Intento> {
  await db.exec("SAVEPOINT archivo");
  try {
    await db.exec(sql);
    await db.exec("RELEASE SAVEPOINT archivo");
    return { ok: true, valor: null };
  } catch (error: any) {
    await db.exec("ROLLBACK TO SAVEPOINT archivo; RELEASE SAVEPOINT archivo;");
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

/** Lo que la migracion toca: CHECK, indices y triggers de messages, las
 *  funciones de public y vicino_guard, y los ACL. La reversion lo tiene que
 *  dejar como estaba. */
async function estado(): Promise<Map<string, string>> {
  const { rows } = await db.query(`
    SELECT 'restriccion ' || conname AS k, convalidated::text || ' ' || pg_get_constraintdef(oid) AS v
      FROM pg_constraint WHERE conrelid = 'public.messages'::regclass
    UNION ALL
    SELECT 'indice ' || c.relname, pg_get_indexdef(c.oid)
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE i.indrelid = 'public.messages'::regclass
    UNION ALL
    SELECT 'trigger ' || tgname, tgenabled::text || ' ' || tgfoid::regprocedure::text
      FROM pg_trigger WHERE tgrelid = 'public.messages'::regclass AND NOT tgisinternal
    UNION ALL
    SELECT 'funcion ' || p.oid::regprocedure::text,
           concat_ws(' ', p.prosecdef, p.provolatile, p.proconfig::text, p.proacl::text)
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'vicino_guard')
    UNION ALL
    SELECT 'acl messages', coalesce(relacl::text, '-') FROM pg_class WHERE oid = 'public.messages'::regclass
    UNION ALL
    SELECT 'acl messages.' || attname, coalesce(attacl::text, '-')
      FROM pg_attribute WHERE attrelid = 'public.messages'::regclass AND attnum > 0 AND NOT attisdropped
    UNION ALL
    SELECT 'acl esquema ' || nspname, coalesce(nspacl::text, '-') FROM pg_namespace WHERE nspname = 'vicino_guard'`);
  return new Map((rows as any[]).map((r) => [r.k as string, r.v as string]));
}

function diferencias(esperado: Map<string, string>, real: Map<string, string>) {
  return [...new Set([...esperado.keys(), ...real.keys()])]
    .filter((k) => esperado.get(k) !== real.get(k))
    .map((k) => `${k}: se esperaba ${esperado.get(k) ?? "(nada)"}, quedo ${real.get(k) ?? "(nada)"}`);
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

/** La misma base que scripts/test-chat-bloqueo-y-permisos-sql.ts. */
async function montarBase() {
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA vicino_guard;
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
  await aplicar("20260826370000_fotos_en_chat_base.sql", entre(
    "CREATE OR REPLACE FUNCTION public.chat_attachments_validos", "-- COMPROBACION (tras aplicar):"));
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
    INSERT INTO chats(id,comprador_id,vendedor_id,ultimo_producto_id,created_at)
      VALUES ('${chat}','${A}','${B}','${pb}', now() - interval '30 days');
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
}

/** Corre la consulta de medicion y devuelve sus filas por clave. */
async function medir() {
  const { rows } = await db.query(await readFile(path.join(root, MEDICION), "utf8"));
  const filas = rows as Array<{ n: number; comprobacion: string; resultado: string }>;
  if (process.env.MOSTRAR_MEDICION) {
    for (const r of filas) console.log(`  ${r.n} | ${r.comprobacion} | ${r.resultado}`);
  }
  const fila = (clave: string) => {
    const encontrada = filas.find((r) => r.comprobacion === clave);
    if (!encontrada) throw new Error(`la medicion no trae la fila "${clave}"`);
    return encontrada.resultado;
  };
  return { filas, fila };
}

/** Mete mensajes de `autor` como postgres (sin RLS ni guardias de la API),
 *  uno por cada desfase en segundos hacia atras desde now(). */
async function sembrar(autor: string, desfases: number[], texto = "hola") {
  for (const s of desfases) {
    await db.query(
      "INSERT INTO messages(chat_id, autor_id, texto, created_at) VALUES ($1, $2, $3, now() - make_interval(secs => $4))",
      [chat, autor, texto, s]);
  }
}

/** Mete `cuantos` mensajes de `autor` como postgres: el primero hace `desde`
 *  segundos y cada siguiente `paso` segundos antes. */
async function sembrarEnBloque(autor: string, cuantos: number, desde: number, paso = 1) {
  await db.query(
    `INSERT INTO messages(chat_id, autor_id, texto, created_at)
     SELECT $1, $2, 'sembrado', now() - make_interval(secs => $3 + g * $4)
       FROM generate_series(0, $5 - 1) g`,
    [chat, autor, desde, paso, cuantos]);
}

/** Un mensaje por la API: authenticated con la sesion del autor, o service_role sin sesion. */
const enviar = (autor: string, texto = "hola", rol = "authenticated") =>
  como(rol === "authenticated" ? autor : null,
    "INSERT INTO messages(chat_id,autor_id,texto) VALUES($1,$2,$3) RETURNING id", [chat, autor, texto], rol);
const enviarRepetido = (autor: string, trozo: string, veces: number, rol = "authenticated") =>
  como(rol === "authenticated" ? autor : null,
    "INSERT INTO messages(chat_id,autor_id,texto) VALUES($1,$2,repeat($3,$4)) RETURNING id",
    [chat, autor, trozo, veces], rol);

async function casosDeMedicion(hayBloqueo: boolean) {
  await caso("medicion: corre completa en una transaccion READ ONLY", async () => {
    await db.exec("SET TRANSACTION READ ONLY");
    const { filas, fila } = await medir();
    assert.equal(filas.length, 27, `se esperaban 27 filas, salieron ${filas.length}`);
    assert.match(fila("corre como"), /\(ve todas las filas de messages\)$/);
    assert.equal(fila("texto: filas con mas de 2000 caracteres"), "0");
    assert.equal(fila("algun CHECK ya limita el largo de texto"), "no");
    assert.equal(fila("indice que empieza por (autor_id, created_at)"), "no");
    assert.match(fila("indices de messages"), /idx_messages_autor \(autor_id\)/);
    assert.equal(fila("migracion 20261206200000 (bloqueo y permisos) aplicada"), hayBloqueo ? "si" : "no");
    assert.equal(fila("authenticated puede fijar messages.created_at (el limite necesita no)"), hayBloqueo ? "no" : "SI");
    assert.equal(fila("esquema vicino_guard: USAGE de authenticated"), "si");
  });

  await caso("medicion: cuenta los textos de mas de 2000 sin imprimir texto ni ids", async () => {
    const marca = "MARCA-QUE-NO-DEBE-SALIR";
    await sembrar(A, [100], marca + "x".repeat(2001 - marca.length)); // 2001
    await sembrar(B, [200], "y".repeat(2000)); // justo en el tope: no cuenta
    await sembrar(B, [300], "\u{1F600}".repeat(1500)); // 1500 caracteres, 3000 unidades UTF-16
    await db.exec("SET TRANSACTION READ ONLY");
    const { filas, fila } = await medir();
    assert.equal(fila("texto: filas con mas de 2000 caracteres"), "1");
    assert.equal(fila("texto: filas con mas de 2000, por tipo"), "user_text=1");
    assert.equal(fila("texto: autores distintos con mas de 2000"), "1");
    assert.equal(fila("texto: filas de 1801 a 2000 caracteres"), "1");
    assert.equal(fila("texto: largo maximo por tipo"), "user_text=2001");
    const todo = JSON.stringify(filas);
    for (const prohibido of [marca, A, B, chat]) {
      assert.ok(!todo.includes(prohibido), `la medicion imprimio ${prohibido}`);
    }
  });

  await caso("medicion: el ritmo sale del autor mas rapido en cada ventana", async () => {
    // A: 12 mensajes en 55 s (5 de ellos en 8 s); B: 3 sueltos en una hora.
    await sembrar(A, [0, 1, 2, 4, 8, 15, 20, 25, 30, 40, 50, 55]);
    await sembrar(B, [0, 1200, 2400]);
    await sembrar(A, [7200, 7260]); // dos viejos, fuera de la hora
    const { fila } = await medir();
    assert.equal(fila("ritmo: autores con mensajes / filas del autor con mas mensajes"), "2 / 14");
    assert.equal(fila("ritmo: maximo de un autor en 10 segundos"), "5");
    assert.equal(fila("ritmo: maximo de un autor en 1 minuto"), "12");
    assert.equal(fila("ritmo: maximo de un autor en 1 hora"), "12");
    assert.equal(fila("ritmo: maximo de un autor en 1 dia"), "14");
    assert.equal(fila("ritmo: autores que alguna vez pasaron de N en 1 minuto"), ">10: 1, >20: 0, >30: 0, >60: 0");
    assert.equal(fila("ritmo: autores que alguna vez pasaron de N en 1 hora"), ">100: 0, >300: 0, >600: 0");
  });

  await caso("medicion: cuenta las fechas imposibles (hueco 3 del chat)", async () => {
    await db.query("INSERT INTO messages(chat_id, autor_id, texto, created_at) VALUES ($1,$2,'a', now() + interval '1 day')", [chat, A]);
    await db.query("INSERT INTO messages(chat_id, autor_id, texto, created_at) VALUES ($1,$2,'b', '2020-01-01')", [chat, A]);
    await db.query("INSERT INTO messages(chat_id, autor_id, texto, created_at) VALUES ($1,$2,'c', NULL)", [chat, B]);
    const { fila } = await medir();
    assert.equal(fila("fechas: filas sin fecha / en el futuro / anteriores a su chat"), "1 / 1 / 1");
  });

  await caso("medicion: lista los triggers BEFORE INSERT en el orden en que disparan", async () => {
    const { fila } = await medir();
    const esperados = [
      ...(hayBloqueo ? ["aa_guard_message_block_insert"] : []),
      "on_new_message",
      "trg_messages_purchase_intent_status",
    ];
    assert.equal(fila("triggers BEFORE INSERT de messages, en orden de disparo"), esperados.join(", "));
  });
}

async function casosDeLargo() {
  await caso("largo: un INSERT directo de 2001 caracteres falla con 23514, tambien si son emojis", async () => {
    rechazado(await enviarRepetido(A, "x", 2001), "23514", "A mando 2001 caracteres por INSERT directo");
    rechazado(await enviarRepetido(A, "\u{1F600}", 2001), "23514", "A mando 2001 emojis por INSERT directo");
  });
  await caso("largo: el tope vale para todos: tampoco meten 2001 service_role ni postgres", async () => {
    rechazado(await enviarRepetido(A, "x", 2001, "service_role"), "23514", "service_role metio 2001 caracteres");
    rechazado(await enviarRepetido(A, "x", 2001, "postgres"), "23514", "postgres metio 2001 caracteres");
  });
  // La app cuenta unidades UTF-16 (zod, maxLength y .length): un emoji vale 2
  // alli y 1 en char_length. El tope de la base nunca es mas estricto.
  await caso("control: entran 2000 caracteres, aunque sean emojis de 4 bytes", async () => {
    aceptado(await enviarRepetido(A, "x", 2000), "A manda 2000 caracteres");
    aceptado(await enviarRepetido(A, "\u{1F600}", 2000), "A manda 2000 emojis (8000 bytes)");
  });
  await caso("control: marcar como leido sigue actualizando mensajes con el tope puesto", async () => {
    await sembrar(B, [10, 20], "y".repeat(2000));
    aceptado(await como(A, "SELECT mark_messages_as_read($1,$2)", [chat, A]), "A marca su chat como leido");
    assert.equal(await scalar(
      "SELECT count(*)::int FROM messages WHERE chat_id=$1 AND autor_id=$2 AND NOT leido_por_comprador", [chat, B]), 0);
  });
  await caso("control: sin textos largos, el tope se puede validar despues (VALIDATE CONSTRAINT)", async () => {
    await sembrar(A, [10], "x".repeat(2000));
    await db.exec("ALTER TABLE public.messages VALIDATE CONSTRAINT messages_texto_hasta_2000");
    assert.equal(await scalar(
      "SELECT convalidated FROM pg_constraint WHERE conrelid = 'public.messages'::regclass AND conname = 'messages_texto_hasta_2000'"), true);
  });
}

async function casosDeRitmo() {
  await caso(`ritmo: ${POR_MINUTO} mensajes en un minuto entran y el ${POR_MINUTO + 1} falla con PT429`, async () => {
    await sembrarEnBloque(A, POR_MINUTO - 1, 1); // en los ultimos 29 segundos
    aceptado(await enviar(A), `el mensaje ${POR_MINUTO} del minuto`);
    const mensaje = rechazado(await enviar(A), "PT429", `el mensaje ${POR_MINUTO + 1} del minuto entro`);
    assert.match(mensaje, /Demasiados mensajes seguidos/);
  });
  await caso(`ritmo: ${POR_HORA} mensajes en una hora entran y el ${POR_HORA + 1} falla aunque el minuto este libre`, async () => {
    await sembrarEnBloque(A, POR_HORA - 1, 61, 11); // de 61 s a 3339 s: fuera del minuto, dentro de la hora
    aceptado(await enviar(A), `el mensaje ${POR_HORA} de la hora`);
    rechazado(await enviar(A), "PT429", `el mensaje ${POR_HORA + 1} de la hora entro`);
  });
  await caso("control: lo de hace mas de un minuto no cuenta para el minuto, ni lo de hace mas de una hora para la hora", async () => {
    await sembrarEnBloque(A, 2 * POR_MINUTO, 61);    // 61 a 120 s
    await sembrarEnBloque(A, 2 * POR_HORA, 3601);    // mas de una hora
    aceptado(await enviar(A), "A, con 60 mensajes del minuto anterior y 600 de hace mas de una hora");
  });
  await caso("ritmo: el limite es por autor: con A en el tope, B sigue escribiendo", async () => {
    await sembrarEnBloque(A, POR_MINUTO, 1);
    aceptado(await enviar(B), "B escribe mientras A esta en el tope");
    rechazado(await enviar(A), "PT429", "A paso del tope");
  });
  await caso("ritmo: un INSERT de varias filas cuenta cada fila: 31 de golpe fallan, 30 entran", async () => {
    const deGolpe = (n: number) => como(A, `WITH nuevos AS (
        INSERT INTO messages(chat_id, autor_id, texto)
        SELECT $1, $2, 'fila ' || g FROM generate_series(1, $3) g RETURNING 1)
      SELECT count(*)::int FROM nuevos`, [chat, A, n]);
    rechazado(await deGolpe(POR_MINUTO + 1), "PT429", `un INSERT de ${POR_MINUTO + 1} filas entro`);
    assert.equal(aceptado(await deGolpe(POR_MINUTO), `un INSERT de ${POR_MINUTO} filas`), POR_MINUTO);
    rechazado(await enviar(A), "PT429", `tras ${POR_MINUTO} de golpe, el siguiente entro`);
  });
  // PGlite tiene una sola conexion: dos envios a la vez no se pueden simular,
  // y este caso no lo prueba. Fija lo que los hace seguros: un candado por
  // autor, el conteo escrito despues del candado y una foto nueva para el
  // conteo (helper VOLATILE).
  await caso("ritmo: el conteo va detras de un candado por autor y con foto nueva", async () => {
    const candados = () => scalar(
      "SELECT count(*)::int FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()");
    assert.equal(await candados(), 0);
    aceptado(await enviar(A), "primer envio de A");
    aceptado(await enviar(A), "segundo envio de A");
    assert.equal(await candados(), 1, "A debe tener un candado propio mientras dura su transaccion");
    aceptado(await enviar(B), "envio de B");
    assert.equal(await candados(), 2, "B no debe esperar el candado de A");
    assert.equal(await scalar(
      "SELECT provolatile FROM pg_proc WHERE oid = 'vicino_guard.autor_supera_ritmo_de_mensajes(uuid)'::regprocedure"), "v",
      "con un helper STABLE el conteo usaria la foto de antes del candado y dos envios a la vez pasarian del tope");
    // Sin comentarios, para que una mencion en un comentario no cuente.
    const cuerpo = String(await scalar(
      "SELECT prosrc FROM pg_proc WHERE oid = 'vicino_guard.autor_supera_ritmo_de_mensajes(uuid)'::regprocedure"))
      .replace(/--[^\n]*/g, "");
    const candado = cuerpo.indexOf("pg_advisory_xact_lock(");
    const conteo = cuerpo.indexOf("FROM public.messages");
    assert.ok(candado >= 0 && conteo > candado,
      "el conteo tiene que ir despues del candado: antes, dos envios a la vez del mismo autor pasarian del tope");
  });
  await caso("control: el limite no revela el ritmo ajeno (C escribe como A, con A en el tope)", async () => {
    await sembrarEnBloque(A, POR_MINUTO, 1);
    rechazado(await como(C, "INSERT INTO messages(chat_id,autor_id,texto) VALUES($1,$2,'x') RETURNING id", [chat, A]),
      "42501", "C escribio como A: si sale PT429, el guardia revela el ritmo de A");
  });
  await caso("control: los RPC SECURITY DEFINER no pasan por el limite (aviso de compra con A en el tope)", async () => {
    await sembrarEnBloque(A, POR_MINUTO, 1);
    const r = aceptado(await como(A, "SELECT iniciar_conversacion($1,$2,'compra',gen_random_uuid())", [B, pb]),
      "iniciar_conversacion de A con A en el tope");
    assert.equal(await scalar("SELECT message_type FROM messages WHERE id=$1", [r.message_id]), "purchase_intent");
  });
  await caso("control: service_role no pasa por el limite", async () => {
    await sembrarEnBloque(A, POR_MINUTO, 1);
    aceptado(await enviar(A, "hola", "service_role"), "service_role mete un mensaje de A con A en el tope");
  });
  await caso("control: con bloqueo y en el tope, gana el aviso de bloqueo (PT404)", async () => {
    await sembrarEnBloque(A, POR_MINUTO, 1);
    await db.query("INSERT INTO user_blocks(blocker_id, blocked_id) VALUES ($1,$2)", [B, A]);
    rechazado(await enviar(A), "PT404", "A, bloqueado y en el tope");
  });
}

/** Lo que la migracion exige y como se deshace. */
async function casosDeLaMigracion(arreglo: string | null, reversion: string | null,
                                  antes: Map<string, string>, con: Map<string, string>) {
  await caso("migracion: se niega si ya hay un texto de mas de 2000 (el tope NOT VALID romperia sus UPDATE)", async () => {
    await db.exec(sinTransaccion(requerir(reversion, REVERSION)));
    await sembrar(A, [100], "x".repeat(2001));
    const mensaje = rechazado(await intentar(requerir(arreglo, ARREGLO)), "P0001",
      "la migracion se aplico con un texto de 2001 caracteres");
    assert.match(mensaje, /1 mensaje\(s\) de mas de 2000 caracteres/);
  });
  // El limite cuenta por autor_id y created_at: solo es exacto si el cliente
  // no puede fijarlos, cambiarlos ni borrar mensajes (lo deja 20261206200000).
  const reabiertos = ["INSERT (created_at)", "UPDATE (created_at)", "UPDATE (autor_id)", "DELETE"];
  for (const privilegio of reabiertos) {
    await caso(`migracion: se niega si authenticated tiene ${privilegio} en messages`, async () => {
      await db.exec(sinTransaccion(requerir(reversion, REVERSION)));
      await db.exec(`GRANT ${privilegio} ON public.messages TO authenticated`);
      const mensaje = rechazado(await intentar(requerir(arreglo, ARREGLO)), "P0001",
        `la migracion se aplico con ${privilegio} abierto al cliente`);
      assert.match(mensaje, /20261206200000/);
    });
  }
  await caso("medicion: tras la migracion ve el indice, el tope y el guardia en su orden", async () => {
    const { fila } = await medir();
    assert.equal(fila("indice que empieza por (autor_id, created_at)"), "si");
    assert.match(fila("CHECK de messages"), /messages_texto_hasta_2000 \(NOT VALID\)/);
    assert.equal(fila("algun CHECK ya limita el largo de texto"), "si");
    assert.equal(fila("triggers BEFORE INSERT de messages, en orden de disparo"),
      "aa_guard_message_block_insert, ab_guard_message_rate_insert, on_new_message, trg_messages_purchase_intent_status");
  });
  await caso("idempotencia: aplicar la migracion otra vez no cambia nada", async () => {
    await db.exec(requerir(arreglo, ARREGLO));
    const otraVez = diferencias(con, await estado());
    assert.deepEqual(otraVez, [], `la segunda aplicacion cambio algo:\n${otraVez.join("\n")}`);
  });
  await caso("reversion: deja messages como antes y la migracion se puede reaplicar", async () => {
    await db.exec(sinTransaccion(requerir(reversion, REVERSION)));
    const tras = diferencias(antes, await estado());
    assert.deepEqual(tras, [], `la reversion no deja todo como estaba:\n${tras.join("\n")}`);
    await db.exec(requerir(arreglo, ARREGLO));
    const reaplicada = diferencias(con, await estado());
    assert.deepEqual(reaplicada, [], `reaplicar tras revertir no da lo mismo:\n${reaplicada.join("\n")}`);
  });
}

/** Si el tope de largo esta validado; null si no existe. */
async function topeValidado(): Promise<boolean | null> {
  const { rows } = await db.query(`SELECT convalidated FROM pg_constraint
     WHERE conrelid = 'public.messages'::regclass AND conname = 'messages_texto_hasta_2000'`);
  return rows.length ? (rows[0] as { convalidated: boolean }).convalidated : null;
}

/** Los candados que esta sesion tiene sobre messages, por modo. */
const candadosSobreMessages = () => scalar(`SELECT coalesce(string_agg(mode, ', ' ORDER BY mode), '')
  FROM pg_locks WHERE locktype = 'relation' AND relation = 'public.messages'::regclass
   AND pid = pg_backend_pid()`);

const ledger = () => scalar(
  "SELECT coalesce(string_agg(version, ',' ORDER BY version), '') FROM supabase_migrations.schema_migrations");

/** Version y nombre del ledger, como los saca scripts/apply-migration.mjs del archivo. */
function versionYNombre(archivo: string): [string, string] {
  const partes = /^(\d{14})_([a-z0-9_]+)\.sql$/.exec(archivo);
  if (!partes) throw new Error(`nombre de migracion invalido: ${archivo}`);
  return [partes[1], partes[2]];
}

/** La misma transaccion que arma scripts/apply-migration.mjs: el archivo y su
 *  fila del ledger, o las dos cosas o ninguna. */
function transaccionDeLaHerramienta(sql: string, archivo: string) {
  const [version, nombre] = versionYNombre(archivo);
  return ["BEGIN;", sql.trim().replace(/;\s*$/, "") + ";",
    "INSERT INTO supabase_migrations.schema_migrations (version, name)",
    `VALUES ('${version}', '${nombre}');`, "COMMIT;"].join("\n");
}

/** El archivo y su fila del ledger, dentro de la transaccion del caso. */
async function aplicarConLedger(sql: string, archivo: string) {
  await db.exec(sql);
  await db.query("INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ($1, $2)",
    versionYNombre(archivo));
}

/** 20261214011500 valida el tope que 20261214004500 dejo NOT VALID. Cada caso
 *  parte de 20261214004500 ya aplicada, con el tope sin validar. */
async function casosDeLaValidacion(validar: string | null, reversionValidar: string | null,
                                   reversion: string | null, antes: Map<string, string>) {
  await caso("validacion: deja el tope validado sin cambiar nada mas, y la medicion lo ve", async () => {
    assert.equal(await topeValidado(), false, "el caso tiene que partir del tope NOT VALID de 20261214004500");
    await sembrar(B, [10], "y".repeat(2000)); // justo en el tope: no estorba
    const sinValidar = await estado();
    await aplicarConLedger(requerir(validar, VALIDAR), VALIDAR);
    assert.equal(await topeValidado(), true);
    assert.equal(await scalar("SELECT current_setting('lock_timeout')"), "5s",
      "sin lock_timeout, la migracion esperaria sin limite el candado de messages");
    const cambios = diferencias(sinValidar, await estado());
    assert.deepEqual(cambios.map((d) => d.slice(0, d.indexOf(":"))), ["restriccion messages_texto_hasta_2000"],
      `la migracion cambio mas que el tope:\n${cambios.join("\n")}`);
    const checks = (await medir()).fila("CHECK de messages").split(", ");
    assert.ok(checks.includes("messages_texto_hasta_2000"), `la medicion dice: ${checks.join(", ")}`);
  });
  await caso("validacion: se puede reaplicar, y la segunda vez no cambia nada", async () => {
    await db.exec(requerir(validar, VALIDAR));
    const validada = await estado();
    await db.exec(requerir(validar, VALIDAR));
    const otraVez = diferencias(validada, await estado());
    assert.deepEqual(otraVez, [], `la segunda aplicacion cambio algo:\n${otraVez.join("\n")}`);
  });
  await caso("validacion: se niega si falta el tope (sin 20261214004500)", async () => {
    await db.exec("ALTER TABLE public.messages DROP CONSTRAINT messages_texto_hasta_2000");
    const mensaje = rechazado(await intentar(requerir(validar, VALIDAR)), "P0001",
      "la validacion se aplico sin el tope");
    assert.match(mensaje, /aplicar antes 20261214004500/);
  });
  await caso("validacion: se niega si el tope tiene otra condicion, y no lo valida", async () => {
    await db.exec(`ALTER TABLE public.messages DROP CONSTRAINT messages_texto_hasta_2000;
      ALTER TABLE public.messages ADD CONSTRAINT messages_texto_hasta_2000
        CHECK (char_length(texto) <= 5000) NOT VALID;`);
    const mensaje = rechazado(await intentar(requerir(validar, VALIDAR)), "P0001",
      "la validacion valido un tope de 5000");
    assert.match(mensaje, /no es el tope de 20261214004500/);
    assert.equal(await topeValidado(), false);
  });
  // Lo que la fila 10 de la medicion vigila antes de aplicarla.
  await caso("validacion: con un texto viejo de mas de 2000 falla con 23514 y el tope sigue sin validar", async () => {
    await db.exec("ALTER TABLE public.messages DROP CONSTRAINT messages_texto_hasta_2000");
    await sembrar(A, [100], "x".repeat(2001)); // anterior al tope
    await db.exec(`ALTER TABLE public.messages ADD CONSTRAINT messages_texto_hasta_2000
      CHECK (char_length(texto) <= 2000) NOT VALID`);
    rechazado(await intentar(requerir(validar, VALIDAR)), "23514",
      "la validacion paso con un texto de 2001 caracteres");
    assert.equal(await topeValidado(), false);
  });
  await caso("validacion: la reversion de 20261214004500 sigue quitando el tope ya validado", async () => {
    await db.exec(requerir(validar, VALIDAR));
    await db.exec(sinTransaccion(requerir(reversion, REVERSION)));
    const tras = diferencias(antes, await estado());
    assert.deepEqual(tras, [], `la reversion no deja todo como estaba:\n${tras.join("\n")}`);
  });
  await caso("validacion: su reversion solo borra su fila del ledger, y la migracion se reaplica", async () => {
    await aplicarConLedger(requerir(validar, VALIDAR), VALIDAR);
    const validada = await estado();
    const conFila = String(await ledger());
    await db.exec(sinTransaccion(requerir(reversionValidar, REVERSION_VALIDAR)));
    const [version] = versionYNombre(VALIDAR);
    assert.equal(await ledger(), conFila.split(",").filter((v) => v !== version).join(","),
      `la reversion tiene que borrar solo la fila de ${version}`);
    const tras = diferencias(validada, await estado());
    assert.deepEqual(tras, [], `la reversion no debe tocar messages:\n${tras.join("\n")}`);
    await aplicarConLedger(requerir(validar, VALIDAR), VALIDAR);
    assert.equal(await topeValidado(), true);
  });
}

/** Tras el COMMIT de 20261214011500 la sesion conserva su lock_timeout: con
 *  SET LOCAL los 5 s solo valen dentro de la transaccion de la migracion. */
async function casoDelLockTimeoutTrasConfirmarla(timeoutDeLaSesion: string) {
  await caso("validacion: confirmada, su lock_timeout no se queda en la sesion (SET LOCAL)", async () => {
    assert.equal(await topeValidado(), true, `${VALIDAR} no quedo aplicada`);
    assert.notEqual(timeoutDeLaSesion, "5s", "la sesion ya traia 5s: el caso no distinguiria SET de SET LOCAL");
    assert.equal(await scalar("SELECT current_setting('lock_timeout')"), timeoutDeLaSesion,
      "el lock_timeout de la migracion se quedo en la sesion: tiene que ser SET LOCAL");
  });
}

/** Con 20261214011500 ya confirmada, como quedara en produccion. */
async function casoDeLaValidacionReaplicada(validar: string | null) {
  const validada = await estado(); // fuera del caso: sus candados no cuentan
  await caso("validacion: con el tope ya validado, reaplicarla no pide candados de messages ni cambia nada", async () => {
    assert.equal(await topeValidado(), true, `${VALIDAR} no quedo aplicada`);
    await db.exec(requerir(validar, VALIDAR));
    assert.equal(await candadosSobreMessages(), "",
      "con el tope ya validado no tiene que pedir el candado de messages");
    const tras = diferencias(validada, await estado());
    assert.deepEqual(tras, [], `reaplicarla cambio algo:\n${tras.join("\n")}`);
  });
}

async function main() {
  await montarBase();
  const hayBloqueo = await existe(migrationPath(BLOQUEO));
  if (hayBloqueo) await aplicar(BLOQUEO);
  else console.log(`(sin ${BLOQUEO} en este arbol: la medicion se prueba sobre la base de hoy en produccion)\n`);
  await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);");
  for (const version of aplicadas) {
    await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1) ON CONFLICT DO NOTHING", [version]);
  }

  // La medicion va antes de la migracion: siembra textos de mas de 2000.
  await casosDeMedicion(hayBloqueo);

  const arreglo = process.env.SIN_ARREGLO ? null : await leerSiExiste(migrationPath(ARREGLO));
  const reversion = process.env.SIN_ARREGLO ? null : await leerSiExiste(path.join(root, REVERSION));
  const sinValidar = Boolean(process.env.SIN_ARREGLO || process.env.SIN_VALIDAR);
  const validar = sinValidar ? null : await leerSiExiste(migrationPath(VALIDAR));
  const reversionValidar = sinValidar ? null : await leerSiExiste(path.join(root, REVERSION_VALIDAR));
  if (!hayBloqueo) {
    // Sin el arreglo del chat el cliente aun fija created_at: debe negarse.
    await caso(`migracion: sin ${BLOQUEO} se niega a aplicarse`, async () => {
      const intento = await intentar(requerir(arreglo, ARREGLO));
      assert.match(rechazado(intento, "P0001", "la migracion se aplico sin el arreglo del chat"), /20261206200000/);
    });
  } else {
    const antes = await estado();
    let con = antes;
    if (arreglo) {
      // Como scripts/apply-migration.mjs: el archivo entero en una transaccion.
      await db.exec(`BEGIN;\n${arreglo}\n;COMMIT;`);
      await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1)", [ARREGLO.slice(0, 14)]);
      con = await estado();
    } else {
      console.log(`\n(sin ${ARREGLO}: los casos de los huecos deben salir en rojo)\n`);
    }
    await casosDeLargo();
    await casosDeRitmo();
    await casosDeLaMigracion(arreglo, reversion, antes, con);
    await casosDeLaValidacion(validar, reversionValidar, reversion, antes);

    // Al final, como en produccion: 20261214011500 confirmada en su propia
    // transaccion, tal como la arma scripts/apply-migration.mjs.
    const timeoutDeLaSesion = String(await scalar("SELECT current_setting('lock_timeout')"));
    if (arreglo && validar) {
      try {
        await db.exec(transaccionDeLaHerramienta(validar, VALIDAR));
      } catch (error: any) {
        await db.exec("ROLLBACK");
        console.log(`(no se pudo aplicar ${VALIDAR}: ${error.message})`);
      }
    }
    await casoDelLockTimeoutTrasConfirmarla(timeoutDeLaSesion);
    await casoDeLaValidacionReaplicada(validar);
  }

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
