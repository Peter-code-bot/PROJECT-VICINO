/** Base de la prueba SQL de Pago al recibir (scripts/test-pago-al-recibir-sql.ts): la instancia de
 * PGlite, los ids del fixture, los lectores de migraciones y reversas, los helpers de las pruebas y
 * `montarBase()`, que deja la base como en Supabase antes de las migraciones de pagos.
 *
 * El fixture es copia del de scripts/test-venta-chat-sql.ts (fixture y migraciones, sin sus pruebas;
 * ese archivo corre en CI y no se toca) mas lo que pagos necesita y PGlite no trae como Supabase:
 * rol service_role, auth.role(), la publicacion supabase_realtime (vacia), pgcrypto (el real de
 * PGlite) en el esquema extensions, un Vault de prueba (PGlite no tiene Vault: aqui el secreto se
 * guarda en texto llano), storage.objects, audit_log, cuentas_internas, la campana (notifications)
 * y la funcion que dice si una foto del chat esta en uso. Sin base remota, credenciales ni
 * archivos .env.
 *
 * Transacciones: PGlite tiene una sola conexion. comoRol (asActor, asService, asAnon) y ordenFijada
 * abren y confirman la suya, y sinRastro abre una que termina en ROLLBACK. Dentro de sinRastro los
 * primeros fallan en vez de confirmar en silencio lo que sinRastro debia deshacer; sinRastro no se
 * anida, y fallaCon solo corre dentro de sinRastro. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(__dirname, "../..");
const isolatedRequire = createRequire(path.join(root, "package.json"));
const { PGlite } = isolatedRequire(process.env.S04_PGLITE_MODULE ?? "@electric-sql/pglite");
const { pgcrypto } = isolatedRequire("@electric-sql/pglite/contrib/pgcrypto");
export const db = new PGlite({ extensions: { pgcrypto } });

export const A = "00000000-0000-4000-8000-000000000001"; // Comprador
export const B = "00000000-0000-4000-8000-000000000002"; // Vendedor
export const C = "00000000-0000-4000-8000-000000000003"; // Tercero
export const D = "00000000-0000-4000-8000-000000000004"; // Admin
export const E = "00000000-0000-4000-8000-000000000005"; // Segundo comprador
export const chat = "10000000-0000-4000-8000-000000000001";
export const pa = "20000000-0000-4000-8000-000000000001";
export const pb = "20000000-0000-4000-8000-000000000002";
// Productos de B para pagos.
export const pr = "30000000-0000-4000-8000-000000000001"; // ropa
export const pf = "30000000-0000-4000-8000-000000000002"; // comida
export const pv = "30000000-0000-4000-8000-000000000003"; // vehiculos (no permitida)
export const ps = "30000000-0000-4000-8000-000000000004"; // servicio, eventos
export const NOMBRES: Readonly<Record<string, string>> = { [A]: "A", [B]: "B", [C]: "C", [D]: "D", [E]: "E" };

export const TABLAS_PAGOS = ["pagos_categorias", "pagos_cuentas_vendedor", "ordenes_pago", "ordenes_codigo_entrega",
  "ordenes_historial", "pagos_operaciones", "pagos_eventos", "ordenes_reclamos", "pagos_contracargos",
  "pagos_alertas", "pagos_latido", "pagos_pausa_general"] as const;

let tests = 0;
export const migration = (name: string): Promise<string> =>
  readFile(path.join(root, "supabase/migrations", name), "utf8");
export const reversa = (name: string): Promise<string> => readFile(path.join(root, "docs/rollback", name), "utf8");

/** Las migraciones de pagos, `<version>_pagos_<tema>.sql`, en orden de version. */
export async function migracionesPagos(): Promise<string[]> {
  return (await readdir(path.join(root, "supabase/migrations")))
    .filter((nombre) => /^\d{14}_pagos_\w+\.sql$/.test(nombre)).sort();
}

/** La reversa de una migracion: docs/rollback/<migracion>_rollback.sql. */
export const nombreReversa = (migracion: string): string => migracion.replace(/\.sql$/, "_rollback.sql");

/** Pruebas que pasaron hasta ahora (el runner imprime el total al final). */
export function cuentaPruebas(): number {
  return tests;
}

export async function scalar(sql: string, params: unknown[] = []): Promise<any> {
  const result = await db.query(sql, params);
  return Object.values(result.rows[0] ?? {})[0] as any;
}

// Encendida mientras corre sinRastro (las pruebas corren una tras otra, nunca a la vez).
let dentroDeSinRastro = false;

function fueraDeSinRastro(quien: string): void {
  assert.ok(!dentroDeSinRastro, `${quien} abre su propia transaccion: no va dentro de sinRastro`);
}

type Rol = "authenticated" | "service_role" | "anon";

/** Una sentencia en su propia transaccion con el rol y los claims de una peticion de Supabase. */
export async function comoRol(rol: Rol, claims: Readonly<Record<string, string>>, sql: string,
  params: unknown[]): Promise<any> {
  fueraDeSinRastro("comoRol (asActor, asService, asAnon)");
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

export async function asActor(actor: string | null, sql: string, params: unknown[] = []): Promise<any> {
  return comoRol("authenticated",
    { "request.jwt.claim.sub": actor ?? "", "request.jwt.claim.role": "authenticated" }, sql, params);
}

export async function asService(sql: string, params: unknown[] = []): Promise<any> {
  return comoRol("service_role", { "request.jwt.claim.role": "service_role",
    "request.jwt.claims": JSON.stringify({ role: "service_role" }) }, sql, params);
}

export async function asAnon(sql: string, params: unknown[] = []): Promise<any> {
  return comoRol("anon", { "request.jwt.claim.role": "anon",
    "request.jwt.claims": JSON.stringify({ role: "anon" }) }, sql, params);
}

interface ErrorPg { code?: string; hint?: string; message?: string }

export async function rejects(run: () => Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(run, (error: unknown) => {
    const e = (error ?? {}) as ErrorPg;
    assert.equal(e.code, code, `se esperaba ${code} y llego ${e.code}: ${e.message}`);
    return true;
  });
}

export async function rejectsHint(run: () => Promise<unknown>, code: string, hint: string): Promise<void> {
  await assert.rejects(run, (error: unknown) => {
    const e = (error ?? {}) as ErrorPg;
    assert.equal(`${e.code} ${e.hint}`, `${code} ${hint}`, `se esperaba ${code} ${hint}: ${e.message}`);
    return true;
  });
}

export async function test(name: string, run: () => Promise<void>): Promise<void> {
  await run(); tests++; console.log(`PASS ${name}`);
}

/** Texto de `desde` (incluido) a `hasta` (excluido, o al final); falla si falta una marca. */
export function tramo(texto: string, desde: string, hasta?: string): string {
  const i = texto.indexOf(desde);
  const j = hasta === undefined ? texto.length : texto.indexOf(hasta, i + desde.length);
  assert.ok(i >= 0 && j > i, `tramo no encontrado: ${desde}`);
  return texto.slice(i, j);
}

/** El bloque `DO $etiqueta$ ... $etiqueta$;` de una migracion, para volver a correrlo. */
export function bloque(texto: string, etiqueta: string): string {
  const apertura = `DO $${etiqueta}$`;
  const cierre = `$${etiqueta}$;`;
  const i = texto.indexOf(apertura);
  const j = texto.indexOf(cierre, i + apertura.length);
  assert.ok(i >= 0 && j > i, `bloque ${etiqueta} no encontrado`);
  return texto.slice(i, j + cierre.length);
}

export const en = (horas: number): string => new Date(Date.now() + horas * 3_600_000).toISOString();
export const hace = (horas: number): string => en(-horas);

/** Corre `run` dentro de BEGIN ... ROLLBACK: lo que prepara no sobrevive a la prueba.
 * Adentro fallan ordenFijada, los as* y otro sinRastro, que abren su propia transaccion. */
export async function sinRastro(run: () => Promise<void>): Promise<void> {
  fueraDeSinRastro("sinRastro");
  await db.exec("BEGIN");
  dentroDeSinRastro = true;
  try {
    await run();
  } finally {
    dentroDeSinRastro = false;
    await db.exec("ROLLBACK");
  }
}

/** Dentro de sinRastro: quita con su reversa las migraciones de pagos que van despues de esta, de la mas
 * nueva a la mas vieja. Para volver a aplicar una cuyos cuerpos ya cambio otra: su freno no los acepta. */
export async function quitarLoDeDespues(migracion: string): Promise<void> {
  assert.ok(dentroDeSinRastro, "quitarLoDeDespues va dentro de sinRastro");
  const todas = await migracionesPagos();
  assert.ok(todas.includes(migracion), `${migracion} no es una migracion de pagos`);
  for (const nombre of todas.slice(todas.indexOf(migracion) + 1).reverse()) await db.exec(await reversa(nombreReversa(nombre)));
}

/** Dentro de sinRastro: la sentencia debe fallar con `code`; el SAVEPOINT deja viva la transaccion. */
export async function fallaCon(sql: string, params: unknown[], code: string): Promise<void> {
  assert.ok(dentroDeSinRastro, "fallaCon usa un SAVEPOINT: va dentro de sinRastro");
  await db.exec("SAVEPOINT intento");
  await rejects(() => db.query(sql, params), code);
  await db.exec("ROLLBACK TO SAVEPOINT intento");
}

/** Dentro de sinRastro: una sentencia con el rol y los claims de una peticion de Supabase, como
 * comoRol pero en un SAVEPOINT de la transaccion de la prueba: si falla, se deshace solo ella; si
 * pasa, su efecto se queda hasta el ROLLBACK de sinRastro. Vuelve al dueno al terminar. */
export async function rolDentro(rol: Rol, claims: Readonly<Record<string, string>>, sql: string,
  params: unknown[] = []): Promise<any> {
  assert.ok(dentroDeSinRastro, "rolDentro usa un SAVEPOINT: va dentro de sinRastro (fuera, comoRol)");
  await db.exec(`SAVEPOINT como_rol; SET LOCAL ROLE ${rol};`);
  const limpiar = async () => {
    await db.exec("RESET ROLE");
    for (const nombre of ["request.jwt.claim.sub", "request.jwt.claim.role", "request.jwt.claims"])
      await db.query("SELECT set_config($1, '', true)", [nombre]);
  };
  try {
    for (const [nombre, valor] of Object.entries(claims))
      await db.query("SELECT set_config($1, $2, true)", [nombre, valor]);
    const result = await scalar(sql, params);
    await limpiar();
    await db.exec("RELEASE SAVEPOINT como_rol");
    return result;
  } catch (error) {
    await db.exec("ROLLBACK TO SAVEPOINT como_rol; RELEASE SAVEPOINT como_rol;");
    await limpiar();
    throw error;
  }
}

/** asActor dentro de sinRastro. */
export async function actorDentro(actor: string | null, sql: string, params: unknown[] = []): Promise<any> {
  return rolDentro("authenticated",
    { "request.jwt.claim.sub": actor ?? "", "request.jwt.claim.role": "authenticated" }, sql, params);
}

/** asService dentro de sinRastro. */
export async function servicioDentro(sql: string, params: unknown[] = []): Promise<any> {
  return rolDentro("service_role", { "request.jwt.claim.role": "service_role",
    "request.jwt.claims": JSON.stringify({ role: "service_role" }) }, sql, params);
}

/** Dentro de sinRastro: la sentencia debe fallar con `code` y `hint`; el SAVEPOINT deja viva la transaccion. */
export async function fallaConHint(sql: string, params: unknown[], code: string, hint: string): Promise<void> {
  assert.ok(dentroDeSinRastro, "fallaConHint usa un SAVEPOINT: va dentro de sinRastro");
  await db.exec("SAVEPOINT intento");
  await rejectsHint(() => db.query(sql, params), code, hint);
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
export async function nuevaVenta(o: OpcionesVenta = {}): Promise<string> {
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
export async function cuentaPiloto(o: OpcionesCuenta = {}): Promise<void> {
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
 * 'pendiente_pago' nace sin pago_externo_id. Abre y confirma su propia transaccion. */
export async function ordenFijada(venta: string, estado: string,
  extra: Readonly<Record<string, unknown>> = {}): Promise<string> {
  fueraDeSinRastro("ordenFijada");
  await db.exec("BEGIN");
  try {
    const id = await insertarOrden(venta, estado, extra);
    await db.exec("COMMIT");
    return id;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

/** Como ordenFijada, pero dentro de sinRastro: no abre transaccion y se deshace con la prueba. */
export async function ordenDentro(venta: string, estado: string,
  extra: Readonly<Record<string, unknown>> = {}): Promise<string> {
  assert.ok(dentroDeSinRastro, "ordenDentro va dentro de sinRastro (fuera, ordenFijada)");
  return insertarOrden(venta, estado, extra);
}

/** El cuerpo de ordenFijada y ordenDentro: supone una transaccion abierta. */
async function insertarOrden(venta: string, estado: string,
  extra: Readonly<Record<string, unknown>>): Promise<string> {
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
  await db.query("SELECT set_config('vicino.pagos_sistema', 'on', true)");
  await db.query("UPDATE sale_confirmations SET modo_cobro = 'protegido' WHERE id = $1", [venta]);
  const id = await scalar(`INSERT INTO ordenes_pago (${nombres.join(", ")})
    VALUES (${nombres.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, nombres.map((n) => columnas[n]));
  await db.query("SELECT set_config('vicino.pagos_sistema', 'off', true)");
  return id;
}

/** El chat entre las dos personas (uno por pareja), creado como dueno si falta. */
export async function chatEntre(comprador: string, vendedor: string): Promise<string> {
  const existente = await scalar(`SELECT id FROM chats
    WHERE least(comprador_id, vendedor_id) = least($1::uuid, $2::uuid)
      AND greatest(comprador_id, vendedor_id) = greatest($1::uuid, $2::uuid)`, [comprador, vendedor]);
  return existente ?? scalar("INSERT INTO chats(comprador_id, vendedor_id) VALUES ($1, $2) RETURNING id",
    [comprador, vendedor]);
}

/** Cancela como dueno una venta pendiente (con la bandera de pagos): libera su chat, que solo
 * admite una venta pendiente. Sin control de transaccion propio. */
export async function cerrarVenta(venta: string): Promise<void> {
  await db.query("SELECT set_config('vicino.pagos_sistema', 'on', true)");
  await db.query(`UPDATE sale_confirmations SET status = 'cancelled', cancelled_at = now()
    WHERE id = $1 AND status = 'pending_confirmation'`, [venta]);
  await db.query("SELECT set_config('vicino.pagos_sistema', 'off', true)");
}

/** UPDATE directo como dueno, solo para preparar una prueba (se salta la maquina de estados). */
export async function forzarOrden(orden: string, cambios: Readonly<Record<string, unknown>>): Promise<void> {
  const nombres = columnasValidas(cambios);
  assert.ok(nombres.length > 0, "forzarOrden sin cambios");
  const result = await db.query(`UPDATE ordenes_pago SET ${nombres.map((n, i) => `${n} = $${i + 2}`).join(", ")}
    WHERE id = $1`, [orden, ...nombres.map((n) => cambios[n])]);
  assert.equal(result.affectedRows, 1, `forzarOrden: la orden ${orden} no existe`);
}

/** Deja ordenes de una prueba inertes: canceladas, creadas y cerradas hace 200 dias. Asi no
 * cuentan como vivas, ni en los topes de 7 dias, ni bloquean una baja (120 dias). */
export async function retirar(...ordenes: string[]): Promise<void> {
  for (const orden of ordenes)
    await forzarOrden(orden, { estado: "cancelada", creada_at: hace(200 * 24), cerrada_at: hace(200 * 24) });
}

/** Hace fallar un INSERT en la tabla, como si fallara un disparador ajeno a pagos. Dentro de sinRastro. */
export async function fallarAlInsertar(tabla: string, cuando: string): Promise<void> {
  assert.ok(dentroDeSinRastro, "fallarAlInsertar va dentro de sinRastro");
  await db.exec(`CREATE FUNCTION public.falla_de_prueba() RETURNS trigger LANGUAGE plpgsql AS
      $f$ BEGIN RAISE EXCEPTION 'falla de prueba'; END $f$;
    CREATE TRIGGER falla_de_prueba BEFORE INSERT ON public.${tabla} FOR EACH ROW
      WHEN (${cuando}) EXECUTE FUNCTION public.falla_de_prueba()`);
}

/** Fixture hasta antes de las migraciones de pagos: roles, esquemas y stubs de Supabase, las
 * migraciones del chat y la venta, los perfiles A..E, los productos y los privilegios por defecto. */
export async function montarBase(): Promise<void> {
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
    CREATE TYPE app_role AS ENUM ('admin','moderator','user');
    CREATE TABLE profiles (id uuid PRIMARY KEY, nombre text, foto text, trust_level text DEFAULT 'nuevo', es_vendedor boolean DEFAULT false, seller_type text, nombre_negocio text, is_hidden boolean NOT NULL DEFAULT false,
      trust_points integer NOT NULL DEFAULT 0, total_sales integer NOT NULL DEFAULT 0,
      average_rating numeric(3,2) NOT NULL DEFAULT 0, reviews_count integer NOT NULL DEFAULT 0,
      average_rating_as_seller numeric(3,2) NOT NULL DEFAULT 0, reviews_count_as_seller integer NOT NULL DEFAULT 0,
      average_rating_as_buyer numeric(3,2) NOT NULL DEFAULT 0, reviews_count_as_buyer integer NOT NULL DEFAULT 0,
      updated_at timestamptz DEFAULT now());
    CREATE TABLE user_roles (user_id uuid, role app_role);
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

  // Lo que los pagos usan fuera de sus tablas. Va aqui para que nazca con esos permisos.
  await db.exec((await migration("20260320000014_notifications.sql"))
    .replace("ALTER PUBLICATION supabase_realtime ADD TABLE notifications;", ""));
  await db.exec(await migration("20260826310000_notifications_anon_no_pinta_nada.sql"));
  await db.exec(tramo(await migration("20260826420000_cerrar_lo_que_encontro_la_revision.sql"),
    "CREATE OR REPLACE FUNCTION public.ruta_de_chat_referenciada(p_ruta text)", "DROP POLICY IF EXISTS"));
}
