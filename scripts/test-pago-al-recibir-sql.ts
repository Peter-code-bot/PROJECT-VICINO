/** Pago al recibir (openspec/changes/2026-12-06-pago-al-recibir): contrato SQL en PGlite.
 * Base copiada de scripts/test-venta-chat-sql.ts (fixture y migraciones, sin sus pruebas) mas lo
 * que pagos necesita y PGlite no trae como Supabase: rol service_role, auth.role(), la
 * publicacion supabase_realtime (vacia), pgcrypto (el real de PGlite) en el esquema extensions,
 * un Vault de prueba (PGlite no tiene Vault: aqui el secreto se guarda en texto llano),
 * storage.objects, audit_log y cuentas_internas. Sin base remota, credenciales ni archivos .env.
 *
 * Reglas para el carril DB (T-02..T-07):
 * - Cada tarea agrega sus pruebas antes de la ultima ("reversas") y su reversa AL FINAL de
 *   REVERSAS; la prueba las aplica de la mas nueva a la mas vieja.
 * - Cada prueba deja inertes sus ordenes con `retirar` y prepara lo demas dentro de `sinRastro`.
 *   Las ventas de `nuevaVenta` se quedan (pendientes y sin chat). Los topes y las ordenes vivas se
 *   cuentan por comprador y vendedor (A, B): una orden viva que deje otra prueba los mueve.
 * Comando: pnpm exec tsx scripts/test-pago-al-recibir-sql.ts */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const isolatedRequire = createRequire(path.join(root, "package.json"));
const { PGlite } = isolatedRequire(process.env.S04_PGLITE_MODULE ?? "@electric-sql/pglite");
const { pgcrypto } = isolatedRequire("@electric-sql/pglite/contrib/pgcrypto");
const db = new PGlite({ extensions: { pgcrypto } });

const A = "00000000-0000-4000-8000-000000000001"; // Comprador
const B = "00000000-0000-4000-8000-000000000002"; // Vendedor
const C = "00000000-0000-4000-8000-000000000003"; // Tercero
const D = "00000000-0000-4000-8000-000000000004"; // Admin
const E = "00000000-0000-4000-8000-000000000005"; // Segundo comprador
const chat = "10000000-0000-4000-8000-000000000001";
const pa = "20000000-0000-4000-8000-000000000001";
const pb = "20000000-0000-4000-8000-000000000002";
// Productos de B para pagos.
const pr = "30000000-0000-4000-8000-000000000001"; // ropa
const pf = "30000000-0000-4000-8000-000000000002"; // comida
const pv = "30000000-0000-4000-8000-000000000003"; // vehiculos (no permitida)
const ps = "30000000-0000-4000-8000-000000000004"; // servicio, eventos
const NOMBRES: Readonly<Record<string, string>> = { [A]: "A", [B]: "B", [C]: "C", [D]: "D", [E]: "E" };

const BASE = "20261206120000_pagos_base.sql";
const TABLAS_PAGOS = ["pagos_categorias", "pagos_cuentas_vendedor", "ordenes_pago", "ordenes_codigo_entrega",
  "ordenes_historial", "pagos_operaciones", "pagos_eventos", "ordenes_reclamos", "pagos_contracargos",
  "pagos_alertas", "pagos_latido"] as const;
// Reversas en orden de migracion: cada tarea agrega la suya AL FINAL.
const REVERSAS: readonly string[] = [
  "20261206120000_pagos_base_rollback.sql",
];

let tests = 0;
const migration = (name: string) => readFile(path.join(root, "supabase/migrations", name), "utf8");
const reversa = (name: string) => readFile(path.join(root, "docs/rollback", name), "utf8");

async function scalar(sql: string, params: unknown[] = []) {
  const result = await db.query(sql, params);
  return Object.values(result.rows[0] ?? {})[0] as any;
}

type Rol = "authenticated" | "service_role" | "anon";

/** Una sentencia en su propia transaccion con el rol y los claims de una peticion de Supabase. */
async function comoRol(rol: Rol, claims: Readonly<Record<string, string>>, sql: string, params: unknown[]) {
  await db.exec(`BEGIN; SET LOCAL ROLE ${rol};`);
  try {
    for (const [nombre, valor] of Object.entries(claims))
      await db.query("SELECT set_config($1, $2, true)", [nombre, valor]);
    const result = await scalar(sql, params);
    await db.exec("COMMIT");
    return result;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

async function asActor(actor: string | null, sql: string, params: unknown[] = []) {
  return comoRol("authenticated",
    { "request.jwt.claim.sub": actor ?? "", "request.jwt.claim.role": "authenticated" }, sql, params);
}

async function asService(sql: string, params: unknown[] = []): Promise<any> {
  return comoRol("service_role", { "request.jwt.claim.role": "service_role",
    "request.jwt.claims": JSON.stringify({ role: "service_role" }) }, sql, params);
}

async function asAnon(sql: string, params: unknown[] = []): Promise<any> {
  return comoRol("anon", { "request.jwt.claim.role": "anon",
    "request.jwt.claims": JSON.stringify({ role: "anon" }) }, sql, params);
}

interface ErrorPg { code?: string; hint?: string; message?: string }

async function rejects(run: () => Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(run, (error: unknown) => {
    const e = (error ?? {}) as ErrorPg;
    assert.equal(e.code, code, `se esperaba ${code} y llego ${e.code}: ${e.message}`);
    return true;
  });
}

async function rejectsHint(run: () => Promise<unknown>, code: string, hint: string): Promise<void> {
  await assert.rejects(run, (error: unknown) => {
    const e = (error ?? {}) as ErrorPg;
    assert.equal(`${e.code} ${e.hint}`, `${code} ${hint}`, `se esperaba ${code} ${hint}: ${e.message}`);
    return true;
  });
}

async function test(name: string, run: () => Promise<void>) {
  await run(); tests++; console.log(`PASS ${name}`);
}

/** Texto de `desde` (incluido) a `hasta` (excluido, o al final); falla si falta una marca. */
function tramo(texto: string, desde: string, hasta?: string): string {
  const i = texto.indexOf(desde);
  const j = hasta === undefined ? texto.length : texto.indexOf(hasta, i + desde.length);
  assert.ok(i >= 0 && j > i, `tramo no encontrado: ${desde}`);
  return texto.slice(i, j);
}

/** El bloque `DO $etiqueta$ ... $etiqueta$;` de una migracion, para volver a correrlo. */
function bloque(texto: string, etiqueta: string): string {
  const apertura = `DO $${etiqueta}$`;
  const cierre = `$${etiqueta}$;`;
  const i = texto.indexOf(apertura);
  const j = texto.indexOf(cierre, i + apertura.length);
  assert.ok(i >= 0 && j > i, `bloque ${etiqueta} no encontrado`);
  return texto.slice(i, j + cierre.length);
}

const en = (horas: number) => new Date(Date.now() + horas * 3_600_000).toISOString();
const hace = (horas: number) => en(-horas);

/** Corre `run` dentro de BEGIN ... ROLLBACK: lo que prepara no sobrevive a la prueba.
 * Adentro no se pueden usar ordenFijada ni los as*, que abren su propia transaccion. */
async function sinRastro(run: () => Promise<void>): Promise<void> {
  await db.exec("BEGIN");
  try {
    await run();
  } finally {
    await db.exec("ROLLBACK");
  }
}

/** Dentro de sinRastro: la sentencia debe fallar con `code`; el SAVEPOINT deja viva la transaccion. */
async function fallaCon(sql: string, params: unknown[], code: string): Promise<void> {
  await db.exec("SAVEPOINT intento");
  await rejects(() => db.query(sql, params), code);
  await db.exec("ROLLBACK TO SAVEPOINT intento");
}

function columnasValidas(cambios: Readonly<Record<string, unknown>>): string[] {
  const columnas = Object.keys(cambios);
  for (const c of columnas) assert.match(c, /^[a-z][a-z0-9_]*$/, `columna invalida: ${c}`);
  return columnas;
}

interface OpcionesVenta {
  comprador?: string; iniciador?: string; precio?: number;
  tipoEntrega?: string | null; producto?: string; chat?: string | null;
}

/** Venta pendiente insertada como dueno. Defecto: A compra pr a B, la inicia el vendedor (asi
 * solo el vendedor confirmo, B2), 150 pesos, 'pickup' y sin chat. El vendedor es el dueno del producto. */
async function nuevaVenta(o: OpcionesVenta = {}): Promise<string> {
  const producto = o.producto ?? pr;
  const vendedor = await scalar("SELECT creador_id FROM products_services WHERE id=$1", [producto]);
  assert.ok(vendedor, `nuevaVenta: el producto ${producto} no existe`);
  return scalar(`INSERT INTO sale_confirmations(product_id,buyer_id,seller_id,chat_id,initiated_by,precio_acordado,tipo_entrega)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [producto, o.comprador ?? A, vendedor, o.chat ?? null, o.iniciador ?? vendedor, o.precio ?? 150,
      o.tipoEntrega === undefined ? "pickup" : o.tipoEntrega]);
}

interface OpcionesCuenta {
  user?: string; estado?: string; puedeCobrar?: boolean;
  habilitado?: boolean; ok?: number; cuenta?: string | null;
}

/** Cuenta de cobro (proveedor 'falso') insertada o actualizada como dueno. Defecto: B, 'activa',
 * puede cobrar, habilitado en el piloto, 5 ventas protegidas y 'acct_falso_B' (otra persona:
 * 'acct_falso_<letra>'). */
async function cuentaPiloto(o: OpcionesCuenta = {}): Promise<void> {
  const user = o.user ?? B;
  const cuenta = o.cuenta === undefined ? `acct_falso_${NOMBRES[user] ?? user}` : o.cuenta;
  await db.query(`INSERT INTO pagos_cuentas_vendedor
      (user_id, proveedor, cuenta_externa_id, estado, puede_cobrar, habilitado_piloto, ventas_protegidas_ok)
    VALUES ($1, 'falso', $2, $3, $4, $5, $6)
    ON CONFLICT (user_id) DO UPDATE SET proveedor = EXCLUDED.proveedor,
      cuenta_externa_id = EXCLUDED.cuenta_externa_id, estado = EXCLUDED.estado,
      puede_cobrar = EXCLUDED.puede_cobrar, habilitado_piloto = EXCLUDED.habilitado_piloto,
      ventas_protegidas_ok = EXCLUDED.ventas_protegidas_ok, actualizada_at = now()`,
    [user, cuenta, o.estado ?? "activa", o.puedeCobrar ?? true, o.habilitado ?? true, o.ok ?? 5]);
}

const CON_AUTORIZACION = new Set(["autorizada", "captura_pendiente", "captura_fallida", "cobrada",
  "en_disputa", "reembolsada"]);
const CON_CAPTURA = new Set(["cobrada", "reembolsada"]);
const CON_CIERRE = new Set(["cobrada", "cancelada", "expirada", "reembolsada"]);

/** Orden en `estado` para la venta, como dueno y con vicino.pagos_sistema encendida: pone la venta
 * en modo 'protegido' (sin tocar su status) e inserta la orden con los montos de la venta, la
 * cuenta del vendedor (sin crearla: si no tiene, 'falso'/'acct_falso_<letra>'), la clase de plazo
 * de la categoria y fechas coherentes con el estado: pago externo y plazos desde 'autorizada',
 * captura en 'cobrada' y 'reembolsada', cerrada_at al cerrar. `extra` pisa cualquier columna;
 * 'pendiente_pago' nace sin pago_externo_id. */
async function ordenFijada(venta: string, estado: string, extra: Readonly<Record<string, unknown>> = {}): Promise<string> {
  const datos = (await db.query(`SELECT s.buyer_id, s.seller_id, s.chat_id,
      round(s.precio_acordado * 100)::int AS monto, coalesce(c.clase_plazo, 'general') AS clase,
      cv.proveedor, cv.cuenta_externa_id
    FROM sale_confirmations s
    JOIN products_services p ON p.id = s.product_id
    LEFT JOIN pagos_categorias c ON c.slug = p.categoria
    LEFT JOIN pagos_cuentas_vendedor cv ON cv.user_id = s.seller_id
    WHERE s.id = $1`, [venta])).rows[0] as Record<string, any> | undefined;
  assert.ok(datos, `ordenFijada: la venta ${venta} no existe`);
  const comida = datos.clase === "comida";
  const base = {
    sale_confirmation_id: venta, buyer_id: datos.buyer_id, seller_id: datos.seller_id, chat_id: datos.chat_id,
    proveedor: datos.proveedor ?? "falso",
    cuenta_externa_id: datos.cuenta_externa_id ?? `acct_falso_${NOMBRES[datos.seller_id] ?? datos.seller_id}`,
    estado, clase_plazo: datos.clase, monto_producto: datos.monto, monto_autorizado: datos.monto,
    pagar_antes_de: en(comida ? 0.5 : 12),
  };
  const autorizacion = CON_AUTORIZACION.has(estado) ? {
    pago_externo_id: `pi_falso_${randomUUID().replaceAll("-", "")}`, autorizada_at: en(0),
    entregar_antes_de: en(72), vence_autorizacion_at: en(96), capture_before: en(7 * 24),
  } : {};
  const captura = CON_CAPTURA.has(estado)
    ? { monto_capturado: datos.monto, cobrada_at: en(0), reclamo_hasta: en(comida ? 2 : 24) } : {};
  const reembolso = estado === "reembolsada" ? { monto_reembolsado: datos.monto } : {};
  const cierre = CON_CIERRE.has(estado) ? { cerrada_at: en(0) } : {};
  const columnas: Readonly<Record<string, unknown>> =
    { ...base, ...autorizacion, ...captura, ...reembolso, ...cierre, ...extra };
  const nombres = columnasValidas(columnas);
  await db.exec("BEGIN");
  try {
    await db.query("SELECT set_config('vicino.pagos_sistema', 'on', true)");
    await db.query("UPDATE sale_confirmations SET modo_cobro = 'protegido' WHERE id = $1", [venta]);
    const id = await scalar(`INSERT INTO ordenes_pago (${nombres.join(", ")})
      VALUES (${nombres.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, nombres.map((n) => columnas[n]));
    await db.exec("COMMIT");
    return id;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

/** UPDATE directo como dueno, solo para preparar una prueba (se salta la maquina de estados). */
async function forzarOrden(orden: string, cambios: Readonly<Record<string, unknown>>): Promise<void> {
  const nombres = columnasValidas(cambios);
  assert.ok(nombres.length > 0, "forzarOrden sin cambios");
  const result = await db.query(`UPDATE ordenes_pago SET ${nombres.map((n, i) => `${n} = $${i + 2}`).join(", ")}
    WHERE id = $1`, [orden, ...nombres.map((n) => cambios[n])]);
  assert.equal(result.affectedRows, 1, `forzarOrden: la orden ${orden} no existe`);
}

/** Deja ordenes de una prueba inertes: canceladas, creadas y cerradas hace 200 dias. Asi no
 * cuentan como vivas, ni en los topes de 7 dias, ni bloquean una baja (120 dias). */
async function retirar(...ordenes: string[]): Promise<void> {
  for (const orden of ordenes)
    await forzarOrden(orden, { estado: "cancelada", creada_at: hace(200 * 24), cerrada_at: hace(200 * 24) });
}

async function main() {
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA vicino_guard; CREATE SCHEMA extensions; CREATE SCHEMA vault; CREATE SCHEMA storage;
    CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE
      AS $$SELECT nullif(current_setting('request.jwt.claim.role', true), '')$$;
    GRANT USAGE ON SCHEMA public, auth, vicino_guard TO authenticated, anon;
    GRANT USAGE ON SCHEMA public, auth TO service_role;
    CREATE PUBLICATION supabase_realtime;
    CREATE TYPE sale_status AS ENUM ('pending_confirmation','completed','cancelled','expired');
    CREATE TYPE review_type AS ENUM ('buyer_to_seller','seller_to_buyer');
    CREATE TABLE profiles (id uuid PRIMARY KEY, nombre text, foto text, trust_level text DEFAULT 'nuevo', es_vendedor boolean DEFAULT false, seller_type text, nombre_negocio text, is_hidden boolean NOT NULL DEFAULT false,
      trust_points integer NOT NULL DEFAULT 0, total_sales integer NOT NULL DEFAULT 0,
      average_rating numeric(3,2) NOT NULL DEFAULT 0, reviews_count integer NOT NULL DEFAULT 0,
      average_rating_as_seller numeric(3,2) NOT NULL DEFAULT 0, reviews_count_as_seller integer NOT NULL DEFAULT 0,
      average_rating_as_buyer numeric(3,2) NOT NULL DEFAULT 0, reviews_count_as_buyer integer NOT NULL DEFAULT 0,
      updated_at timestamptz DEFAULT now());
    CREATE TABLE user_roles (user_id uuid, role text);
    CREATE TABLE user_blocks (blocker_id uuid, blocked_id uuid);
    CREATE TABLE products_services (id uuid PRIMARY KEY, creador_id uuid NOT NULL REFERENCES profiles(id),
      titulo text NOT NULL, tipo text DEFAULT 'producto', slug text, categoria text DEFAULT 'otros', precio numeric(10,2), modo_precio text NOT NULL DEFAULT 'precio', precio_negociable boolean NOT NULL DEFAULT false,
      imagen_principal text, estatus text DEFAULT 'disponible', is_hidden boolean DEFAULT false,
      ventas_count integer NOT NULL DEFAULT 0);
    CREATE FUNCTION vicino_guard.cuenta_suspendida() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path=public,pg_temp AS $$ SELECT coalesce((SELECT is_hidden FROM profiles WHERE id=auth.uid()),false) $$;
    CREATE FUNCTION vicino_guard.bloqueados_conmigo() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path=public,pg_temp AS $$ SELECT coalesce(array_agg(CASE WHEN blocker_id=auth.uid() THEN blocked_id ELSE blocker_id END),'{}'::uuid[])
      FROM user_blocks WHERE blocker_id=auth.uid() OR blocked_id=auth.uid() $$;
    CREATE FUNCTION handle_updated_at() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.updated_at=now(); RETURN NEW; END $$;
    -- Vault de prueba: misma forma que el de Supabase, sin cifrado.
    CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE,
      secret text NOT NULL, description text NOT NULL DEFAULT '');
    CREATE VIEW vault.decrypted_secrets AS
      SELECT id, name, description, secret, secret AS decrypted_secret FROM vault.secrets;
    CREATE FUNCTION vault.create_secret(new_secret text, new_name text DEFAULT NULL,
      new_description text DEFAULT '', new_key_id uuid DEFAULT NULL) RETURNS uuid LANGUAGE sql AS
      $$ INSERT INTO vault.secrets (name, secret, description) VALUES (new_name, new_secret, new_description) RETURNING id $$;
    CREATE TABLE storage.objects (bucket_id text, name text);
    -- 20260425000003 y 20261102120000 sin la FK a auth.users, que este fixture no tiene.
    CREATE TABLE audit_log (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      actor_id UUID,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      metadata JSONB DEFAULT '{}'::jsonb);
    CREATE TABLE public.cuentas_internas (
      user_id    uuid PRIMARY KEY,
      tipo       text NOT NULL CHECK (tipo IN ('sintetica', 'equipo', 'prueba')),
      motivo     text NOT NULL CHECK (btrim(motivo) <> ''),
      marcada_en timestamptz NOT NULL DEFAULT now());
  `);

  // Load the real catalog constraints; the fixture must reject the obsolete mode.
  await db.exec(await migration("20260819000000_products_services_modo_precio_column.sql"));
  await db.exec(await migration("20260320000007_sale_confirmations.sql"));
  await db.exec(await migration("20260320000008_reviews.sql"));
  await db.exec((await migration("20260320000009_chats_messages.sql"))
    .replace(/ALTER PUBLICATION supabase_realtime ADD TABLE \w+;/g, ""));
  await db.exec(await migration("20260424000002_one_active_sale_per_chat.sql"));
  await db.exec(await migration("20260501000001_messages_unique_sale_confirmed.sql"));
  await db.exec(await migration("20260604000004_drop_chats_updated_at_trigger.sql"));
  await db.exec(await migration("20260521000012_ratings_delete_trigger.sql"));
  await db.exec("ALTER TABLE messages ADD COLUMN is_hidden boolean NOT NULL DEFAULT false; ALTER TABLE reviews ADD COLUMN is_hidden boolean NOT NULL DEFAULT false;");
  const moderation = await migration("20260429120000_moderation_reports.sql");
  await db.exec(moderation.slice(moderation.indexOf("CREATE OR REPLACE FUNCTION sync_reviews_visibility()"), moderation.indexOf("-- Índices parciales")));
  await db.exec(await migration("20260826120000_sale_confirmations_grant_update.sql"));

  await db.exec(`
    GRANT SELECT ON profiles, products_services, chats, messages, sale_confirmations, reviews, user_roles TO authenticated;
    GRANT INSERT ON messages TO authenticated;
    GRANT UPDATE (ultimo_producto_id,no_leidos_comprador,no_leidos_vendedor,oculto_para_comprador,
      oculto_para_vendedor,deleted_at_comprador,deleted_at_vendedor,updated_at) ON chats TO authenticated;
    GRANT INSERT (product_id,buyer_id,seller_id,chat_id,precio_acordado,cantidad,metodo_pago,notas,tipo_entrega,initiated_by)
      ON sale_confirmations TO authenticated;
    GRANT INSERT (sale_confirmation_id, product_id, reviewer_id, reviewed_id, review_type, rating, comentario, fotos)
      ON reviews TO authenticated;
    GRANT UPDATE (respuesta, respuesta_fecha) ON reviews TO authenticated;
  `);

  await db.exec(await migration("20260912300000_iniciar_conversacion_idempotente.sql"));
  await db.exec(await migration("20260912310000_get_or_create_chat_on_conflict.sql"));

  // Seed fixture
  await db.exec(`INSERT INTO profiles(id,nombre) VALUES ('${A}','Comprador A'),('${B}','Vendedor B'),('${C}','Tercero C');
    INSERT INTO products_services(id,creador_id,titulo,precio,estatus,is_hidden) VALUES
      ('${pa}','${A}','Producto A',25,'disponible',false),
      ('${pb}','${B}','Producto B',30,'disponible',false);
    INSERT INTO chats(id,comprador_id,vendedor_id,ultimo_producto_id) VALUES ('${chat}','${A}','${B}','${pb}');
  `);

  await db.exec(await migration("20260925010000_chat_producto_y_venta_atomica.sql"));
  await db.exec(await migration("20260927160000_resenas_sin_columnas_forjables.sql"));

  await db.exec(await migration("20261015164501_mcs_chat_personal_state_security.sql"));
  const publicIdentity = await migration("20261003213000_identidad_publica_modo_tienda.sql");
  await db.exec(publicIdentity.slice(0, publicIdentity.indexOf("REVOKE ALL")));

  // Actual caller-RLS product visibility must also apply inside operation/review RPCs.
  await db.exec("ALTER TABLE products_services ENABLE ROW LEVEL SECURITY; CREATE POLICY visible_products ON products_services FOR SELECT USING(NOT is_hidden);");
  await db.exec(await migration("20261023010000_venta_chat_y_resenas_local.sql"));
  await db.exec(await migration("20261024181849_venta_chat_precio_fijo_catalogo.sql"));

  // Completar y cancelar ventas como en produccion: 20261102120100 (sin puntos con cuentas
  // internas) y el disparador on_sale_cancellation de 20260320000018, que sigue vigente.
  const neutralizar = await migration("20261102120100_neutralizar_ventas_de_prueba.sql");
  await db.exec(tramo(neutralizar, "CREATE OR REPLACE FUNCTION public.check_sale_completion()",
    "CREATE OR REPLACE FUNCTION public.update_user_rating_on_review()"));
  const confianza = await migration("20260320000018_trust_level_engine.sql");
  await db.exec(tramo(confianza, "CREATE TRIGGER on_sale_cancellation"));

  await db.exec(`INSERT INTO profiles(id,nombre) VALUES ('${D}','Admin D'),('${E}','Comprador E');
    INSERT INTO user_roles(user_id,role) VALUES ('${D}','admin');
    INSERT INTO products_services(id,creador_id,titulo,tipo,categoria,precio,estatus,is_hidden) VALUES
      ('${pr}','${B}','Chamarra','producto','ropa',150,'disponible',false),
      ('${pf}','${B}','Tamales','producto','comida',150,'disponible',false),
      ('${pv}','${B}','Motoneta','producto','vehiculos',150,'disponible',false),
      ('${ps}','${B}','Banquete','servicio','eventos',150,'disponible',false);
  `);

  // Como Supabase: todo objeto nuevo de public nace con ALL para anon, authenticated y service_role.
  await db.exec(`
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
  `);

  // Migraciones de pagos, en orden (T-02..T-07 agregan las suyas aqui).
  await db.exec(await migration(BASE));

  await cuentaPiloto();

  await test("base: tercero y anon no leen ni escriben", async () => {
    const o = await ordenFijada(await nuevaVenta(), "pendiente_pago");
    assert.equal(await asActor(C, "SELECT count(*)::int FROM ordenes_pago"), 0);
    assert.equal(await asActor(A, "SELECT count(*)::int FROM ordenes_pago WHERE id=$1", [o]), 1);
    for (const t of ["ordenes_codigo_entrega","pagos_operaciones","pagos_eventos","pagos_contracargos",
                     "pagos_alertas","pagos_latido","pagos_categorias"])
      await rejects(() => asActor(A, `SELECT count(*) FROM ${t}`), "42501");
    await rejects(() => asAnon("SELECT count(*) FROM ordenes_pago"), "42501");
    await rejects(() => asActor(A, "UPDATE ordenes_pago SET estado='cobrada' WHERE id=$1", [o]), "42501");
    // anon no lee ninguna tabla de pagos y las partes no escriben en ninguna.
    for (const t of TABLAS_PAGOS) {
      await rejects(() => asAnon(`SELECT count(*) FROM ${t}`), "42501");
      await rejects(() => asActor(A, `DELETE FROM ${t}`), "42501");
    }
    await rejects(() => asActor(A, "INSERT INTO ordenes_historial(orden_id,a,evento) VALUES($1,'cobrada','x')", [o]), "42501");
    await rejects(() => asActor(B, "UPDATE pagos_cuentas_vendedor SET habilitado_piloto=true WHERE user_id=$1", [B]), "42501");
    // El canal de servicio lee (el panel /admin/pagos usa la clave de servicio).
    assert.equal(await asService("SELECT count(*)::int FROM ordenes_pago WHERE id=$1", [o]), 1);
    // El DO $verify$ de la migracion pasa tal cual y aborta ante cada permiso o ajuste de mas.
    const verificacion = bloque(await migration(BASE), "verify");
    await db.exec(verificacion);
    for (const romper of [
      "ALTER PUBLICATION supabase_realtime ADD TABLE public.ordenes_pago",
      "GRANT SELECT (capture_before) ON public.ordenes_pago TO authenticated",
      "REVOKE SELECT (estado) ON public.ordenes_pago FROM authenticated",
      "GRANT SELECT (estado) ON public.ordenes_pago TO anon",
      "GRANT INSERT (nota) ON public.pagos_alertas TO authenticated",
      "GRANT DELETE ON public.ordenes_historial TO anon",
      "GRANT UPDATE (modo_cobro) ON public.sale_confirmations TO authenticated",
      "ALTER TABLE public.ordenes_codigo_entrega DISABLE ROW LEVEL SECURITY",
      "GRANT EXECUTE ON FUNCTION public.pagos_historial_inmutable() TO authenticated",
      "GRANT USAGE ON SEQUENCE public.ordenes_historial_id_seq TO anon",
      "ALTER TABLE public.ordenes_historial DISABLE TRIGGER pagos_historial_inmutable",
      "DELETE FROM vault.secrets WHERE name = 'pagos_codigo_llave'",
      "UPDATE vault.secrets SET secret = 'corta' WHERE name = 'pagos_codigo_llave'",
    ]) {
      await db.exec("BEGIN");
      try {
        await db.exec(romper);
        await rejects(() => db.exec(verificacion), "P0001");
      } finally {
        await db.exec("ROLLBACK");
      }
    }
    await retirar(o);
  });

  await test("base: las partes no ven columnas del proveedor", async () => {
    for (const c of ["proveedor","cuenta_externa_id","pago_externo_id","capture_before"])
      await rejects(() => asActor(A, `SELECT ${c} FROM ordenes_pago`), "42501");
    await rejects(() => asActor(B, "SELECT cuenta_externa_id FROM pagos_cuentas_vendedor"), "42501");
    assert.equal(await asActor(B, "SELECT habilitado_piloto FROM pagos_cuentas_vendedor"), true);
    assert.equal(await asActor(C, "SELECT count(*)::int FROM pagos_cuentas_vendedor"), 0);
    await rejects(() => asActor(A, "SELECT codigo_en_chat FROM ordenes_reclamos"), "42501");
    // Lo del contrato si se lee: montos, estado y plazos para las dos partes.
    const o = await ordenFijada(await nuevaVenta(), "autorizada");
    assert.equal(await asActor(A, "SELECT monto_autorizado FROM ordenes_pago WHERE id=$1", [o]), 15000);
    assert.equal(await asActor(B, "SELECT estado FROM ordenes_pago WHERE id=$1", [o]), "autorizada");
    assert.equal(await asActor(B, "SELECT entregar_antes_de IS NOT NULL FROM ordenes_pago WHERE id=$1", [o]), true);
    for (const c of ["resuelto_por", "nota_admin"])
      await rejects(() => asActor(B, `SELECT ${c} FROM ordenes_reclamos`), "42501");
    // Cada vendedor ve solo su fila.
    await cuentaPiloto({ user: E, estado: "pendiente", puedeCobrar: false, habilitado: false, ok: 0, cuenta: null });
    assert.equal(await asActor(B, "SELECT count(*)::int FROM pagos_cuentas_vendedor"), 1);
    assert.equal(await asActor(E, "SELECT habilitado_piloto FROM pagos_cuentas_vendedor"), false);
    await db.query("DELETE FROM pagos_cuentas_vendedor WHERE user_id=$1", [E]);
    await retirar(o);
  });

  await test("base: restricciones de dinero y unicidad", async () => {
    const cobrada = await ordenFijada(await nuevaVenta(), "cobrada"); // 15000 autorizado y capturado
    const autorizada = await ordenFijada(await nuevaVenta(), "autorizada");
    await rejects(() => forzarOrden(cobrada, { monto_capturado: 15001 }), "23514");
    await rejects(() => forzarOrden(cobrada, { monto_reembolsado: 15001 }), "23514");
    await rejects(() => forzarOrden(autorizada, { monto_reembolsado: 1 }), "23514"); // sin captura no hay reembolso
    await rejects(() => forzarOrden(cobrada, { tipo_entrega: "envio" }), "23514");
    await rejects(() => forzarOrden(cobrada, { monto_envio: 100, monto_autorizado: 15100 }), "23514");
    await rejects(() => forzarOrden(cobrada, { comision_vicino: 100 }), "23514");
    await rejects(() => forzarOrden(autorizada, { monto_autorizado: 14000 }), "23514");
    await rejects(() => forzarOrden(autorizada, { monto_producto: 0, monto_autorizado: 0 }), "23514");
    await rejects(() => forzarOrden(autorizada, { estado: "pagada" }), "23514");
    // Una orden por venta y un pago externo por proveedor.
    const venta = await scalar("SELECT sale_confirmation_id FROM ordenes_pago WHERE id=$1", [autorizada]);
    await rejects(() => ordenFijada(venta, "pendiente_pago"), "23505");
    const pago = await scalar("SELECT pago_externo_id FROM ordenes_pago WHERE id=$1", [cobrada]);
    const otraVenta = await nuevaVenta();
    await rejects(() => ordenFijada(otraVenta, "autorizada", { pago_externo_id: pago }), "23505");
    await sinRastro(async () => {
      const operacion = "INSERT INTO pagos_operaciones(orden_id,tipo,monto,estado) VALUES($1,$2,15000,$3)";
      await db.query(operacion, [cobrada, "capturar", "ok"]);
      await fallaCon(operacion, [cobrada, "capturar", "ok"], "23505");
      await db.query(operacion, [cobrada, "anular", "pendiente"]);
      await fallaCon(operacion, [cobrada, "anular", "pendiente"], "23505");
      await db.query(operacion, [cobrada, "reservar", "ok"]);
      await fallaCon(operacion, [cobrada, "reservar", "ok"], "23505");
      await db.query(operacion, [cobrada, "capturar", "fallo"]); // los fallos se acumulan
      await db.query(operacion, [cobrada, "capturar", "fallo"]);
      await fallaCon(operacion, [cobrada, "cobrar", "pendiente"], "23514");
      const evento = `INSERT INTO pagos_eventos(proveedor,evento_externo_id,tipo,cuenta_externa_id,objeto_id,livemode)
        VALUES($1,$2,'pago.capturado','acct_falso_B','pi_falso',false)`;
      await db.query(evento, ["falso", "evt_1"]);
      await fallaCon(evento, ["falso", "evt_1"], "23505");
      await db.query(evento, ["stripe", "evt_1"]); // el id externo es unico por proveedor
      const codigo = "INSERT INTO ordenes_codigo_entrega(orden_id,codigo_hmac,vence_at,revelaciones) VALUES($1,$2,now()+interval '1 hour',$3)";
      await fallaCon(codigo, [autorizada, "123456", 1], "23514"); // el codigo nunca se guarda en claro
      await fallaCon(codigo, [autorizada, "a".repeat(64), 11], "23514");
      await db.query(codigo, [autorizada, "a".repeat(64), 10]);
      const reclamo = "INSERT INTO ordenes_reclamos(orden_id,motivo,descripcion,evidencia) VALUES($1,$2,$3,$4::text::text[])";
      await fallaCon(reclamo, [cobrada, "no_recibido", "corto", "{}"], "23514");
      await fallaCon(reclamo, [cobrada, "no_recibido", "No llego el producto", "{a,b,c,d}"], "23514");
      await fallaCon(reclamo, [cobrada, "arrepentido", "No llego el producto", "{}"], "23514");
      await db.query(reclamo, [cobrada, "no_recibido", "No llego el producto", "{a,b,c}"]);
      await fallaCon(reclamo, [cobrada, "danado", "Llego roto el producto", "{}"], "23505"); // uno abierto por orden
      const alerta = "INSERT INTO pagos_alertas(tipo,orden_id,cuenta_id) VALUES($1,$2,$3)";
      await db.query(alerta, ["trabajador_sin_latido", null, null]);
      await fallaCon(alerta, ["trabajador_sin_latido", null, null], "23505");
      await db.query(alerta, ["captura_fallida", cobrada, null]);
      await fallaCon(alerta, ["captura_fallida", cobrada, null], "23505");
      await db.query(alerta, ["captura_fallida", autorizada, null]);
      await db.query("UPDATE pagos_alertas SET atendida_at=now() WHERE tipo='trabajador_sin_latido'");
      await db.query(alerta, ["trabajador_sin_latido", null, null]); // atendida la anterior, otra puede abrir
      await fallaCon(alerta, ["inventada", null, null], "23514");
      const contracargo = "INSERT INTO pagos_contracargos(orden_id,proveedor,contracargo_externo_id,monto) VALUES($1,'falso',$2,15000)";
      await db.query(contracargo, [cobrada, "du_1"]);
      await fallaCon(contracargo, [cobrada, "du_1"], "23505");
      // Varias cuentas antes del alta (sin cuenta externa, B5), pero cada cuenta externa una vez.
      const cuenta = "INSERT INTO pagos_cuentas_vendedor(user_id,proveedor,cuenta_externa_id) VALUES($1,'falso',$2)";
      await db.query(cuenta, [C, null]);
      await db.query(cuenta, [E, null]);
      await fallaCon(cuenta, [D, "acct_falso_B"], "23505");
      await fallaCon(cuenta, [B, null], "23505"); // una fila por vendedor
    });
    await retirar(cobrada, autorizada);
  });

  await test("base: bitacora solo de insercion", async () => {
    const o = await ordenFijada(await nuevaVenta(), "pendiente_pago");
    const h = await scalar(`INSERT INTO ordenes_historial(orden_id,de,a,evento,actor_id,datos)
      VALUES($1,NULL,'pendiente_pago','orden.creada',$2,'{"origen":"prueba"}') RETURNING id`, [o, A]);
    await rejectsHint(() => db.query("UPDATE ordenes_historial SET evento='orden.otra' WHERE id=$1", [h]), "42501", "bitacora_inmutable");
    await rejectsHint(() => db.query("DELETE FROM ordenes_historial WHERE id=$1", [h]), "42501", "bitacora_inmutable");
    await rejectsHint(() => db.query("UPDATE ordenes_historial SET actor_id=NULL, datos='{}' WHERE id=$1", [h]), "42501", "bitacora_inmutable");
    await rejectsHint(() => db.query("UPDATE ordenes_historial SET actor_id=$2 WHERE id=$1", [h, B]), "42501", "bitacora_inmutable");
    await rejectsHint(() => db.exec("TRUNCATE ordenes_historial"), "42501", "bitacora_inmutable");
    // Tambien para la clave de servicio, que conserva sus permisos de tabla.
    await rejectsHint(() => asService("UPDATE ordenes_historial SET evento='orden.otra' WHERE id=$1", [h]), "42501", "bitacora_inmutable");
    await rejectsHint(() => asService("DELETE FROM ordenes_historial WHERE id=$1", [h]), "42501", "bitacora_inmutable");
    await db.query("UPDATE ordenes_historial SET actor_id=NULL WHERE id=$1", [h]); // la baja (T-06) quita el actor
    assert.equal(await scalar("SELECT actor_id FROM ordenes_historial WHERE id=$1", [h]), null);
    assert.equal(await scalar("SELECT datos->>'origen' FROM ordenes_historial WHERE id=$1", [h]), "prueba");
    await rejects(() => db.query("INSERT INTO ordenes_historial(orden_id,a,evento) VALUES($1,'pagada','x')", [o]), "23514");
    // Las partes ven la bitacora de su orden sin datos ni actor; un tercero no la ve.
    assert.equal(await asActor(A, "SELECT evento FROM ordenes_historial WHERE orden_id=$1", [o]), "orden.creada");
    assert.equal(await asActor(B, "SELECT a FROM ordenes_historial WHERE orden_id=$1", [o]), "pendiente_pago");
    assert.equal(await asActor(C, "SELECT count(*)::int FROM ordenes_historial WHERE orden_id=$1", [o]), 0);
    for (const c of ["datos", "actor_id"])
      await rejects(() => asActor(A, `SELECT ${c} FROM ordenes_historial`), "42501");
    await retirar(o);
  });

  await test("base: modo_cobro legible y sin UPDATE de cliente", async () => {
    const v = await nuevaVenta();
    assert.equal(await asActor(A, "SELECT modo_cobro FROM sale_confirmations WHERE id=$1", [v]), "directo");
    await rejects(() => asActor(A, "UPDATE sale_confirmations SET modo_cobro='protegido' WHERE id=$1", [v]), "42501");
    await rejects(() => asActor(B, "UPDATE sale_confirmations SET modo_cobro='protegido' WHERE id=$1", [v]), "42501");
    await rejects(() => asAnon("UPDATE sale_confirmations SET modo_cobro='protegido' WHERE id=$1", [v]), "42501");
    // El GRANT es por columna: no depende del SELECT de tabla que este fixture da en sale_confirmations.
    assert.match(await scalar(`SELECT attacl::text FROM pg_attribute
      WHERE attrelid='public.sale_confirmations'::regclass AND attname='modo_cobro'`), /authenticated=r\//);
    // Solo 'directo' o 'protegido' (con la bandera de pagos encendida para no topar con guardias).
    await sinRastro(async () => {
      await db.query("SELECT set_config('vicino.pagos_sistema', 'on', true)");
      await fallaCon("UPDATE sale_confirmations SET modo_cobro='mixto' WHERE id=$1", [v], "23514");
    });
  });

  await test("base: semilla de categorias y llave del codigo", async () => {
    assert.equal(await scalar("SELECT count(*)::int FROM pagos_categorias"), 30);
    assert.equal(await scalar("SELECT permitida FROM pagos_categorias WHERE slug='vehiculos'"), false);
    assert.deepEqual((await db.query("SELECT slug FROM pagos_categorias WHERE clase_plazo='comida' ORDER BY 1"))
      .rows.map((r: any) => r.slug), ["alimentos-mayoreo", "comida", "postres"]);
    assert.equal(await scalar("SELECT length(secret) FROM vault.secrets WHERE name='pagos_codigo_llave'"), 64);
    assert.equal(await scalar("SELECT count(*)::int FROM pagos_categorias WHERE permitida"), 29);
    assert.equal(await scalar("SELECT count(*)::int FROM pagos_categorias WHERE slug IN ('eventos','otros','empleos')"), 0);
    // Una sola fila de latido.
    assert.equal(await scalar("SELECT count(*)::int FROM pagos_latido"), 1);
    await rejects(() => db.query("INSERT INTO pagos_latido(id) VALUES(false)"), "23514");
    await rejects(() => db.query("INSERT INTO pagos_latido(id) VALUES(true)"), "23505");
    // Volver a correr el bloque de la llave no la cambia: solo la crea si falta.
    const huella = "SELECT md5(string_agg(id::text || secret, ',')) FROM vault.secrets WHERE name='pagos_codigo_llave'";
    const antes = await scalar(huella);
    await db.exec(bloque(await migration(BASE), "llave"));
    assert.equal(await scalar(huella), antes);
    assert.equal(await scalar("SELECT count(*)::int FROM vault.secrets WHERE name='pagos_codigo_llave'"), 1);
  });

  // ---- Pruebas de T-02 en adelante: aqui, antes de "reversas", que va al final. ----

  await test("reversas: dejan la base como antes", async () => {
    const textos = await Promise.all(REVERSAS.map(reversa));
    // La prueba las corre dentro de su transaccion: un BEGIN o COMMIT propio la romperia.
    textos.forEach((texto, i) => assert.doesNotMatch(texto,
      /^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\b\s*;/im, `${REVERSAS[i]} trae control de transaccion`));
    const ventas = await scalar("SELECT count(*)::int FROM sale_confirmations");
    await db.exec("BEGIN");
    try {
      for (const texto of [...textos].reverse()) await db.exec(texto);
      for (const tabla of TABLAS_PAGOS)
        assert.equal(await scalar("SELECT to_regclass($1) IS NULL", [`public.${tabla}`]), true, `${tabla} sigue`);
      assert.equal(await scalar(`SELECT count(*)::int FROM pg_proc
        WHERE pronamespace='public'::regnamespace AND proname LIKE 'pagos\\_%'`), 0);
      assert.equal(await scalar(`SELECT count(*)::int FROM information_schema.columns
        WHERE table_schema='public' AND table_name='sale_confirmations' AND column_name='modo_cobro'`), 0);
      assert.equal(await scalar("SELECT to_regclass('public.messages_unique_pago_aviso') IS NULL"), true);
      assert.equal(await scalar("SELECT count(*)::int FROM sale_confirmations"), ventas);
      // La llave se queda a proposito: borrarla invalida los codigos vivos.
      assert.equal(await scalar("SELECT count(*)::int FROM vault.secrets WHERE name='pagos_codigo_llave'"), 1);
    } finally {
      await db.exec("ROLLBACK");
    }
    assert.equal(await scalar("SELECT to_regclass('public.ordenes_pago') IS NOT NULL"), true);
  });

  console.log(`\n${tests} pruebas de pagos`);
  await db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
