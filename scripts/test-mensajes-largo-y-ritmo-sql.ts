/** Largo de messages.texto y ritmo de mensajes por autor, en PGlite aislado.
 *
 * sendMessage (apps/web/app/(marketplace)/chat/actions.ts) corta el texto en
 * 2000 caracteres y aplica writeRateLimit, pero un INSERT directo por
 * PostgREST con la sesion del usuario no pasa por ahi. Esta prueba fija:
 *   - la consulta de medicion para produccion
 *     (scripts/sql/medir-largo-y-ritmo-de-mensajes.sql): corre en una
 *     transaccion READ ONLY, mide bien y no imprime textos ni ids.
 *
 * La base es la misma cadena real de migraciones del chat que
 * scripts/test-chat-bloqueo-y-permisos-sql.ts, con los privilegios por
 * defecto que 20260827110000 documento para produccion. Cada intento corre con
 * SET LOCAL ROLE y el claim del JWT, como pide CLAUDE.md; cada caso vive en su
 * propia transaccion y termina en ROLLBACK.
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
const MEDICION = "scripts/sql/medir-largo-y-ritmo-de-mensajes.sql";

const A = "00000000-0000-4000-8000-000000000001"; // comprador
const B = "00000000-0000-4000-8000-000000000002"; // vendedor
const C = "00000000-0000-4000-8000-000000000003"; // tercero
const chat = "10000000-0000-4000-8000-000000000001";
const pb = "20000000-0000-4000-8000-000000000002"; // producto de B
const pc = "20000000-0000-4000-8000-000000000003"; // producto oculto de C

const migrationPath = (name: string) => path.join(root, "supabase/migrations", name);
const migration = (name: string) => readFile(migrationPath(name), "utf8");
const existe = (ruta: string) => access(ruta).then(() => true, () => false);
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

async function scalar(sql: string, params: unknown[] = []) {
  const result = await db.query(sql, params);
  return Object.values(result.rows[0] ?? {})[0] as any;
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

async function main() {
  await montarBase();
  const hayBloqueo = await existe(migrationPath(BLOQUEO));
  if (hayBloqueo) await aplicar(BLOQUEO);
  else console.log(`(sin ${BLOQUEO} en este arbol: la medicion se prueba sobre la base de hoy en produccion)\n`);
  await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);");
  for (const version of aplicadas) {
    await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1) ON CONFLICT DO NOTHING", [version]);
  }

  // -- La consulta de medicion para produccion ------------------------------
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
