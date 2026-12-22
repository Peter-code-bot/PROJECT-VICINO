// PostgreSQL en WASM (PGlite); sin red, cuentas ni claves reales.
//
// Comprueba 20261223100000_segundo_factor_acciones_admin: suspender o restaurar
// una cuenta, registrar una denuncia y resolver una disputa piden una sesion
// aal2 tambien dentro de la base, venga la llamada de donde venga. El resto del
// panel, los reportes de cualquier persona y el servidor siguen igual.
//
// Las tablas protegidas y las funciones salen de las migraciones que las
// crearon. De cada funcion de moderacion se carga la ULTIMA definicion del
// repo: si una migracion posterior la cambia, esta prueba usa la nueva.
//
//   pnpm exec tsx scripts/test-segundo-factor-acciones-sql.ts
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { extraerFuncion } from "./lib/pglite-comunidades";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (archivo: string) => (await readFile(path.join(root, archivo), "utf8")).replace(/\r/g, "");

const NOMBRE = "20261223100000_segundo_factor_acciones_admin";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const FIRMA_DISPUTA = "public.resolve_dispute_admin(uuid, public.dispute_status, text)";
/** Cuerpo vigente de resolve_dispute_admin en produccion y staging (21-dic-2026), sin retornos de carro. */
const MD5_DISPUTA_VIVO = "791c987b323fb6e27e9c5fee28520575";
/** El mismo codigo tal como esta en el repo, con sus comentarios. */
const MD5_DISPUTA_REPO = "f9faa822beda510ca66e0a6c366b1c67";

const md5 = (texto: string) => createHash("md5").update(texto, "utf8").digest("hex");

const persona = "00000000-0000-4000-8000-000000000001";
const vecino = "00000000-0000-4000-8000-000000000002";
const moderador = "00000000-0000-4000-8000-000000000003";
const admin = "00000000-0000-4000-8000-000000000004";
const venta = "10000000-0000-4000-8000-000000000001";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

type ErrorPg = { code?: string; message?: string; hint?: string };
/** El rechazo que la app traduce a «Esta acción pide tu segundo factor». */
const pideSegundoFactor = (error: ErrorPg) => error.code === "42501" && error.hint === "segundo_factor";
/** El rechazo de siempre por rol: no habla del segundo factor. */
const faltaRol = (error: ErrorPg) => /forbidden/.test(error.message ?? "") && error.hint !== "segundo_factor";
const sinPolitica = (error: ErrorPg) =>
  error.code === "42501" && /row-level security policy.*critical_reports/.test(error.message ?? "");

const BASE = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE ROLE dueno NOSUPERUSER NOBYPASSRLS;
  GRANT anon, authenticated, service_role TO dueno;
  GRANT USAGE, CREATE ON SCHEMA public TO dueno;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  CREATE SCHEMA auth;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role, dueno;
  CREATE TABLE auth.users (id uuid PRIMARY KEY);
  GRANT SELECT, REFERENCES ON auth.users TO dueno;
  -- Como las de Supabase.
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''),
                    nullif(current_setting('request.jwt.claims', true), ''))::jsonb
  $$;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
    SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  $$;
  CREATE SCHEMA vicino_guard AUTHORIZATION dueno;
  GRANT USAGE ON SCHEMA vicino_guard TO anon, authenticated, service_role;

  SET ROLE dueno;
  -- Los privilegios que Supabase da por defecto a lo que se crea en public.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE ON TABLES FROM anon, authenticated;
  CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
  CREATE TYPE public.dispute_status AS ENUM ('open', 'under_review', 'resolved_buyer', 'resolved_seller', 'closed');
  CREATE TYPE public.report_target_type AS ENUM ('listing', 'user', 'message', 'review', 'community_post');
  CREATE TYPE public.report_status AS ENUM ('pending', 'reviewed', 'resolved', 'dismissed');
  CREATE TYPE public.report_reason AS ENUM ('spam', 'harassment', 'fake_profile', 'child_safety', 'other');

  CREATE TABLE public.profiles (
    id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    nombre text NOT NULL DEFAULT '', is_hidden boolean NOT NULL DEFAULT false
  );
  ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
  CREATE POLICY perfiles_lectura ON public.profiles FOR SELECT TO authenticated USING (true);
  CREATE POLICY perfiles_propios ON public.profiles FOR UPDATE TO authenticated
    USING ((SELECT auth.uid()) = id) WITH CHECK ((SELECT auth.uid()) = id);
  -- Como en produccion: el cliente no escribe is_hidden.
  REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM anon, authenticated;
  GRANT UPDATE (nombre) ON public.profiles TO authenticated;

  CREATE TABLE public.user_roles (
    user_id uuid NOT NULL REFERENCES auth.users(id), role public.app_role NOT NULL, UNIQUE (user_id, role)
  );
  ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "Users can view own roles" ON public.user_roles
    FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);

  CREATE TABLE public.sale_confirmations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    buyer_id uuid NOT NULL REFERENCES public.profiles(id), seller_id uuid NOT NULL REFERENCES public.profiles(id)
  );
  CREATE TABLE public.products_services (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creador_id uuid, titulo text, is_hidden boolean NOT NULL DEFAULT false
  );
  CREATE TABLE public.reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reviewer_id uuid, reviewed_id uuid, product_id uuid,
    is_hidden boolean NOT NULL DEFAULT false, visible boolean NOT NULL DEFAULT true
  );
  CREATE TABLE public.messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), chat_id uuid, autor_id uuid, texto text,
    is_hidden boolean NOT NULL DEFAULT false
  );
  CREATE TABLE public.community_posts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), community_id uuid, author_id uuid, parent_post_id uuid,
    cuerpo text, is_hidden boolean NOT NULL DEFAULT false
  );
  -- Ninguna funcion de hoy la lee; la moderacion de eventos mira aqui de quien es el hilo.
  CREATE TABLE public.community_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), community_id uuid, post_id uuid, creado_por uuid,
    oculto_por_moderacion boolean NOT NULL DEFAULT false
  );
  CREATE TABLE public.reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id uuid NOT NULL, target_type public.report_target_type NOT NULL, target_id uuid NOT NULL,
    reason public.report_reason NOT NULL, description text,
    status public.report_status NOT NULL DEFAULT 'pending', reviewed_by uuid, reviewed_at timestamptz,
    resolution_notes text, created_at timestamptz NOT NULL DEFAULT now()
  );
  ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
  CREATE POLICY users_can_create_reports ON public.reports
    FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid()) = reporter_id);
  CREATE POLICY users_see_own_reports ON public.reports
    FOR SELECT TO authenticated USING ((SELECT auth.uid()) = reporter_id);
  CREATE TABLE public.audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
    actor_id uuid, action text NOT NULL, target_type text, target_id text, metadata jsonb DEFAULT '{}'::jsonb
  );
  ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
  CREATE FUNCTION public.handle_updated_at() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
  -- has_role como esta en produccion (ver scripts/test-roles-sin-atajos.ts).
  CREATE FUNCTION public.has_role(_user_id uuid, _role app_role)
   RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
   SET search_path TO 'public', 'pg_temp'
  AS $function$
  BEGIN
    IF _user_id IS DISTINCT FROM (SELECT auth.uid())
       AND NOT EXISTS (SELECT 1 FROM user_roles
                        WHERE user_id = (SELECT auth.uid()) AND role = 'admin'::app_role) THEN
      RETURN false;
    END IF;
    RETURN EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id AND role = _role);
  END;
  $function$;
`;

const DATOS = `
  INSERT INTO auth.users VALUES ('${persona}'), ('${vecino}'), ('${moderador}'), ('${admin}');
  INSERT INTO public.profiles (id, nombre) VALUES ('${persona}', 'Persona'), ('${vecino}', 'Vecino'),
    ('${moderador}', 'Moderador'), ('${admin}', 'Admin');
  INSERT INTO public.user_roles VALUES ('${moderador}', 'moderator'), ('${admin}', 'admin');
  INSERT INTO public.sale_confirmations (id, buyer_id, seller_id) VALUES ('${venta}', '${persona}', '${vecino}');
`;

/**
 * La ultima `create function` de cada nombre entre todas las migraciones del
 * repo, y las de vicino_guard a las que llamen.
 */
async function ultimasDefiniciones(nombres: readonly string[]): Promise<string[]> {
  const carpeta = path.join(root, "supabase/migrations");
  const archivos = (await readdir(carpeta)).filter((a) => a.endsWith(".sql")).sort().reverse();
  const migraciones = await Promise.all(archivos.map((archivo) => leer(`supabase/migrations/${archivo}`)));
  const halladas = new Map<string, string>();
  const buscar = (nombre: string): void => {
    if (halladas.has(nombre)) return;
    const corto = nombre.replace(/^public\./, "");
    let definicion: string | null = null;
    for (const sql of migraciones) {
      definicion = sql.includes(corto) ? extraerFuncion(sql, nombre) : null;
      if (definicion) break;
    }
    assert.ok(definicion, `ninguna migracion define ${nombre}`);
    halladas.set(nombre, definicion);
    for (const [ayudante] of definicion.matchAll(/\bvicino_guard\.\w+(?=\s*\()/g)) buscar(ayudante);
  };
  nombres.forEach(buscar);
  return [...halladas.values()];
}

async function baseComoHoy(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(BASE);
  await db.exec("SET check_function_bodies = off");
  await db.exec(await leer("supabase/migrations/20260429120003_csam_critical_reports.sql"));
  await db.exec(await leer("supabase/migrations/20260429120004_immutable_audit_logs.sql"));
  await db.exec(await leer("supabase/migrations/20260320000013_disputes.sql"));
  await db.exec(await leer("supabase/migrations/20260521000001_resolve_dispute_admin_rpc.sql"));
  // El ACL de 20260827100000 y la escritura retirada en 20261206004100.
  await db.exec(`REVOKE EXECUTE ON FUNCTION ${FIRMA_DISPUTA} FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION ${FIRMA_DISPUTA} TO authenticated, service_role;
    REVOKE INSERT, UPDATE, DELETE ON public.disputes FROM anon, authenticated;`);
  for (const sql of await ultimasDefiniciones([
    "public.moderate_set_content_hidden",
    "public.moderate_resolve_report_atomic",
    "public.handle_child_safety_report",
  ])) await db.exec(sql);
  // Lo que ya hay sobre las mismas tablas: que columnas de reports manda el cliente, y el aviso a la
  // autoridad que se anota solo en audit_log.
  await db.exec(await leer("supabase/migrations/20261221190500_reports_columnas_del_cliente.sql"));
  await db.exec(await leer("supabase/migrations/20261221220500_reportes_ritmo_y_aviso_anotado.sql"));
  await db.exec("RESET check_function_bodies; RESET ROLE");
  await db.exec(DATOS);
  return db;
}

type Sesion = { sub: string | null; aal?: string; rol?: "authenticated" | "anon" | "service_role" };

/** Como lo haria PostgREST: rol y claims de la sesion. */
async function como<T>(db: PGlite, { sub, aal, rol = "authenticated" }: Sesion, fn: () => Promise<T>): Promise<T> {
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub, role: rol, aal })]);
  await db.exec(`SET ROLE ${rol}`);
  try {
    return await fn();
  } finally {
    await db.exec("RESET ROLE");
    await db.query("SELECT set_config('request.jwt.claims', '', false)");
  }
}

/** Como corre una migracion en Supabase: con el dueno de las tablas, que no es superusuario. */
async function comoDueno(db: PGlite, sql: string): Promise<void> {
  const { rows } = await db.query<{ su: string }>("SELECT session_user AS su");
  const sesion = rows[0];
  assert.ok(sesion);
  await db.exec("SET SESSION AUTHORIZATION dueno");
  try {
    await db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
  } catch (error) {
    await db.exec("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    // En PGlite, RESET SESSION AUTHORIZATION se queda en dueno: hay que nombrar al superusuario.
    await db.exec(`SET SESSION AUTHORIZATION "${sesion.su}"`);
  }
}

async function uno<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await db.query<{ v: T }>(sql, params)).rows[0]?.v;
}

const oculto = (db: PGlite, tabla: string, id: string) =>
  uno<boolean>(db, `SELECT is_hidden AS v FROM public.${tabla} WHERE id = $1`, [id]);
const enBitacora = (db: PGlite, accion: string, objetivo: string) =>
  uno<number>(db, "SELECT count(*)::int AS v FROM public.audit_log WHERE action = $1 AND target_id = $2", [accion, objetivo]);

async function nuevaCuenta(db: PGlite): Promise<string> {
  const id = randomUUID();
  await db.query("INSERT INTO auth.users VALUES ($1)", [id]);
  await db.query("INSERT INTO public.profiles (id, nombre) VALUES ($1, 'Cuenta')", [id]);
  return id;
}

async function nuevoReporte(db: PGlite, tipo: string, objetivo: string, razon = "spam"): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.reports (id, reporter_id, target_type, target_id, reason)
     VALUES ($1, $2, $3::public.report_target_type, $4, $5::public.report_reason)`,
    [id, persona, tipo, objetivo, razon],
  );
  return id;
}

async function nuevaDisputa(db: PGlite): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.disputes (id, sale_confirmation_id, reporter_id, reported_id, motivo) VALUES ($1, $2, $3, $4, 'no llego')`,
    [id, venta, persona, vecino],
  );
  return id;
}

const moderar = (db: PGlite, tipo: string, id: string, ocultar: boolean) =>
  db.query("SELECT public.moderate_set_content_hidden($1, $2, $3)", [tipo, id, ocultar]);
const resolverReporte = (db: PGlite, id: string, ocultar: boolean, estado = "resolved") =>
  db.query("SELECT public.moderate_resolve_report_atomic($1, $2, $3, 'nota')", [id, estado, ocultar]);
const resolverDisputa = (db: PGlite, id: string, decision = "closed") =>
  db.query("SELECT public.resolve_dispute_admin($1, $2::public.dispute_status, 'nota')", [id, decision]);
const registrarDenuncia = (db: PGlite, id: string) =>
  db.query(
    `UPDATE public.critical_reports SET authority_notified_at = now(), authority_notification_reference = 'FOLIO-1'
      WHERE id = $1 RETURNING id`,
    [id],
  );

/** Lo que la migracion puede tocar, para comparar antes y despues de la reversion. */
async function catalogo(db: PGlite) {
  const filas = async (sql: string) => (await db.query<{ v: string }>(sql)).rows.map((f) => f.v);
  return {
    disparadores: await filas(`SELECT tgrelid::regclass::text || ' ' || pg_get_triggerdef(oid) AS v FROM pg_trigger
      WHERE NOT tgisinternal ORDER BY 1`),
    politicas: await filas(`SELECT format('%s %s %s %s %s %s %s', tablename, policyname, permissive, cmd, roles, qual, with_check) AS v
      FROM pg_policies WHERE schemaname = 'public' ORDER BY 1`),
    guardias: await filas(`SELECT p.oid::regprocedure::text AS v FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'vicino_guard' ORDER BY 1`),
    disputa: await filas(`SELECT format('%s %s %s %s %s %s', proowner::regrole, proacl, prosecdef, provolatile, proconfig, proargnames) AS v
      FROM pg_proc WHERE oid = '${FIRMA_DISPUTA}'::regprocedure`),
  };
}
const cuerpoDisputa = async (db: PGlite) =>
  (await uno<string>(db, `SELECT prosrc AS v FROM pg_proc WHERE oid = '${FIRMA_DISPUTA}'::regprocedure`)) ?? "";

async function main() {
  const migracion = await leer(MIGRACION);
  const reversion = await leer(REVERSION);
  const verificacion = migracion.match(/DO \$verify\$[\s\S]*?\$verify\$;/)?.[0];
  assert.ok(verificacion, "la migracion trae su bloque de verificacion");

  const db = await baseComoHoy();
  try {
    const antes = await catalogo(db);
    assert.equal(md5(await cuerpoDisputa(db)), MD5_DISPUTA_REPO, "la base parte del cuerpo del repo");
    await comoDueno(db, migracion);

    await check("suspender y restaurar una cuenta piden aal2, tambien llamando a la funcion", async () => {
      const cuenta = await nuevaCuenta(db);
      for (const aal of ["aal1", undefined]) {
        await assert.rejects(() => como(db, { sub: admin, aal }, () => moderar(db, "profile", cuenta, true)), pideSegundoFactor);
      }
      assert.equal(await oculto(db, "profiles", cuenta), false, "la cuenta sigue visible");
      assert.equal(await enBitacora(db, "suspend_user", cuenta), 0, "un rechazo no deja rastro de suspension");
      await como(db, { sub: admin, aal: "aal2" }, () => moderar(db, "profile", cuenta, true));
      assert.equal(await oculto(db, "profiles", cuenta), true);
      assert.equal(await enBitacora(db, "suspend_user", cuenta), 1);

      await assert.rejects(() => como(db, { sub: admin, aal: "aal1" }, () => moderar(db, "profile", cuenta, false)), pideSegundoFactor);
      // Volver a pedir lo que ya esta tambien se rechaza: no hay respuesta distinta que delate el estado.
      await assert.rejects(() => como(db, { sub: admin, aal: "aal1" }, () => moderar(db, "profile", cuenta, true)), pideSegundoFactor);
      assert.equal(await oculto(db, "profiles", cuenta), true, "la cuenta sigue suspendida");
      await como(db, { sub: admin, aal: "aal2" }, () => moderar(db, "profile", cuenta, false));
      assert.equal(await oculto(db, "profiles", cuenta), false);
    });

    await check("resolver un reporte ocultando a la persona pide aal2 y, sin el, no cierra el reporte", async () => {
      const cuenta = await nuevaCuenta(db);
      const reporte = await nuevoReporte(db, "user", cuenta);
      const estado = () => uno<string>(db, "SELECT status::text AS v FROM public.reports WHERE id = $1", [reporte]);
      await assert.rejects(() => como(db, { sub: admin, aal: "aal1" }, () => resolverReporte(db, reporte, true)), pideSegundoFactor);
      assert.equal(await estado(), "pending");
      assert.equal(await oculto(db, "profiles", cuenta), false);
      await como(db, { sub: admin, aal: "aal2" }, () => resolverReporte(db, reporte, true));
      assert.equal(await estado(), "resolved");
      assert.equal(await oculto(db, "profiles", cuenta), true);
    });

    await check("registrar una denuncia pide aal2; leerlas no", async () => {
      await nuevoReporte(db, "user", await nuevaCuenta(db), "child_safety");
      const critico = await uno<string>(db, "SELECT id AS v FROM public.critical_reports WHERE authority_notified_at IS NULL");
      assert.ok(critico);
      const leidos = await como(db, { sub: admin, aal: "aal1" }, () =>
        uno<number>(db, "SELECT count(*)::int AS v FROM public.critical_reports"));
      assert.equal(leidos, 1);
      await assert.rejects(() => como(db, { sub: admin, aal: "aal1" }, () => registrarDenuncia(db, critico)), pideSegundoFactor);
      assert.equal(await uno(db, "SELECT authority_notified_at AS v FROM public.critical_reports WHERE id = $1", [critico]), null);
      assert.equal(await enBitacora(db, "notify_authority", critico), 0, "un rechazo no deja un aviso anotado");
      const hecho = await como(db, { sub: admin, aal: "aal2" }, () => registrarDenuncia(db, critico));
      assert.equal(hecho.rows.length, 1);
      assert.equal(await enBitacora(db, "notify_authority", critico), 1, "el aviso se anota una vez");
    });

    await check("dar de alta una denuncia a mano pide aal2", async () => {
      const alta = (reporte: string) =>
        db.query("INSERT INTO public.critical_reports (report_id, authority_notified_at) VALUES ($1, now())", [reporte]);
      const reporte = await nuevoReporte(db, "user", await nuevaCuenta(db));
      await assert.rejects(() => como(db, { sub: admin, aal: "aal1" }, () => alta(reporte)), sinPolitica);
      await como(db, { sub: admin, aal: "aal2" }, () => alta(reporte));
      // La politica nueva solo suma: con aal2 y sin rol sigue sin entrar.
      const otro = await nuevoReporte(db, "user", await nuevaCuenta(db));
      await assert.rejects(() => como(db, { sub: persona, aal: "aal2" }, () => alta(otro)), sinPolitica);
    });

    await check("resolver una disputa pide aal2", async () => {
      const disputa = await nuevaDisputa(db);
      const estado = () => uno<string>(db, "SELECT status::text AS v FROM public.disputes WHERE id = $1", [disputa]);
      for (const aal of ["aal1", undefined]) {
        await assert.rejects(() => como(db, { sub: admin, aal }, () => resolverDisputa(db, disputa)), pideSegundoFactor);
      }
      assert.equal(await estado(), "open");
      assert.equal(await enBitacora(db, "resolve_dispute", disputa), 0);
      await como(db, { sub: admin, aal: "aal2" }, () => resolverDisputa(db, disputa, "resolved_buyer"));
      assert.equal(await estado(), "resolved_buyer");
      assert.equal(await enBitacora(db, "resolve_dispute", disputa), 1);
      // Y lo que ya decia, lo sigue diciendo.
      await assert.rejects(() => como(db, { sub: admin, aal: "aal2" }, () => resolverDisputa(db, disputa)),
        (error: ErrorPg) => error.code === "P0002" && /already resolved/.test(error.message ?? ""));
      await assert.rejects(() => como(db, { sub: admin, aal: "aal2" }, () => resolverDisputa(db, disputa, "open")), /invalid decision/);
    });

    await check("el segundo factor no sustituye al rol", async () => {
      const cuenta = await nuevaCuenta(db);
      const disputa = await nuevaDisputa(db);
      for (const sub of [moderador, persona]) {
        await assert.rejects(() => como(db, { sub, aal: "aal2" }, () => moderar(db, "profile", cuenta, true)), faltaRol);
        await assert.rejects(() => como(db, { sub, aal: "aal2" }, () => resolverDisputa(db, disputa)), faltaRol);
        // Sin rol, la respuesta es la de siempre: no invita a verificar un segundo factor.
        await assert.rejects(() => como(db, { sub, aal: "aal1" }, () => moderar(db, "profile", cuenta, true)), faltaRol);
        await assert.rejects(() => como(db, { sub, aal: "aal1" }, () => resolverDisputa(db, disputa)), faltaRol);
      }
      assert.equal(await oculto(db, "profiles", cuenta), false);
    });

    await check("el resto de la moderacion sigue igual en aal1", async () => {
      const contenido: ReadonlyArray<[string, string, string]> = [
        ["product", "products_services", "INSERT INTO public.products_services (creador_id) VALUES ($1) RETURNING id AS v"],
        ["review", "reviews", "INSERT INTO public.reviews (reviewer_id) VALUES ($1) RETURNING id AS v"],
        ["message", "messages", "INSERT INTO public.messages (autor_id) VALUES ($1) RETURNING id AS v"],
        ["community_post", "community_posts", "INSERT INTO public.community_posts (author_id) VALUES ($1) RETURNING id AS v"],
      ];
      for (const sub of [admin, moderador]) {
        for (const [tipo, tabla, alta] of contenido) {
          const id = await uno<string>(db, alta, [vecino]);
          assert.ok(id);
          await como(db, { sub, aal: "aal1" }, () => moderar(db, tipo, id, true));
          assert.equal(await oculto(db, tabla, id), true, `${tipo} se oculta`);
          await como(db, { sub, aal: "aal1" }, () => moderar(db, tipo, id, false));
          assert.equal(await oculto(db, tabla, id), false, `${tipo} se restaura`);
        }
        const producto = await uno<string>(db, "INSERT INTO public.products_services (creador_id) VALUES ($1) RETURNING id AS v", [vecino]);
        assert.ok(producto);
        const conOcultar = await nuevoReporte(db, "listing", producto);
        await como(db, { sub, aal: "aal1" }, () => resolverReporte(db, conOcultar, true));
        assert.equal(await oculto(db, "products_services", producto), true);
        // Un reporte de una persona se puede cerrar sin suspenderla.
        const sinOcultar = await nuevoReporte(db, "user", vecino);
        await como(db, { sub, aal: "aal1" }, () => resolverReporte(db, sinOcultar, false));
        const desestimado = await nuevoReporte(db, "user", vecino);
        await como(db, { sub, aal: "aal1" }, () => resolverReporte(db, desestimado, false, "dismissed"));
        assert.equal(await oculto(db, "profiles", vecino), false);
      }
    });

    await check("cualquier persona reporta seguridad infantil y edita su perfil en su sesion normal", async () => {
      const producto = await uno<string>(db, "INSERT INTO public.products_services (creador_id) VALUES ($1) RETURNING id AS v", [vecino]);
      assert.ok(producto);
      // Como /api/reports: la sesion no manda el id, lo devuelve la base.
      const quien = await nuevaCuenta(db);
      const reportar = (tipo: string, objetivo: string) => como(db, { sub: quien, aal: "aal1" }, () => uno<string>(db,
        `INSERT INTO public.reports (reporter_id, target_type, target_id, reason)
         VALUES ($1, $2::public.report_target_type, $3, 'child_safety') RETURNING id AS v`, [quien, tipo, objetivo]));
      for (const reporte of [await reportar("listing", producto), await reportar("user", vecino)]) {
        assert.equal(await uno(db, "SELECT count(*)::int AS v FROM public.critical_reports WHERE report_id = $1", [reporte]), 1,
          "el reporte queda en critical_reports");
      }
      await como(db, { sub: persona, aal: "aal1" }, () =>
        db.query("UPDATE public.profiles SET nombre = 'Persona nueva' WHERE id = $1", [persona]));
      assert.equal(await uno(db, "SELECT nombre AS v FROM public.profiles WHERE id = $1", [persona]), "Persona nueva");
    });

    await check("el servidor y el SQL Editor, que no traen usuario, no cambian", async () => {
      const cuenta = await nuevaCuenta(db);
      await como(db, { sub: null, rol: "service_role" }, () =>
        db.query("UPDATE public.profiles SET is_hidden = true WHERE id = $1", [cuenta]));
      assert.equal(await oculto(db, "profiles", cuenta), true);
      await db.query("UPDATE public.profiles SET is_hidden = false WHERE id = $1", [cuenta]);
      assert.equal(await oculto(db, "profiles", cuenta), false);
      await nuevoReporte(db, "user", cuenta, "child_safety");
      const critico = await uno<string>(db, "SELECT id AS v FROM public.critical_reports WHERE authority_notified_at IS NULL LIMIT 1");
      assert.ok(critico);
      await como(db, { sub: null, rol: "service_role" }, () =>
        db.query("UPDATE public.critical_reports SET notes = 'nota del servidor' WHERE id = $1", [critico]));
    });

    await check("los permisos de resolve_dispute_admin no cambian y la guardia no se puede llamar", async () => {
      const ahora = await catalogo(db);
      assert.deepEqual(ahora.disputa, antes.disputa, "dueno, ACL, SECURITY DEFINER y search_path");
      for (const rol of ["anon", "authenticated", "service_role"]) {
        assert.equal(await uno(db, "SELECT has_function_privilege($1::name, 'vicino_guard.exigir_segundo_factor()', 'EXECUTE') AS v", [rol]), false, rol);
      }
    });

    await check("la migracion se puede repetir sin cambiar nada", async () => {
      const ahora = await catalogo(db);
      const cuerpo = await cuerpoDisputa(db);
      await comoDueno(db, migracion);
      assert.deepEqual(await catalogo(db), ahora);
      assert.equal(await cuerpoDisputa(db), cuerpo);
    });

    await check("la verificacion detecta un disparador apagado y una politica que ya no limita", async () => {
      await comoDueno(db, verificacion);
      await db.exec("ALTER TABLE public.profiles DISABLE TRIGGER aa_exigir_segundo_factor");
      await assert.rejects(() => comoDueno(db, verificacion), /profiles/);
      await db.exec("ALTER TABLE public.profiles ENABLE TRIGGER aa_exigir_segundo_factor");
      await db.exec(`DROP POLICY critical_reports_alta_con_segundo_factor ON public.critical_reports;
        CREATE POLICY critical_reports_alta_con_segundo_factor ON public.critical_reports
          FOR INSERT TO authenticated WITH CHECK (true)`);
      await assert.rejects(() => comoDueno(db, verificacion), /critical_reports/);
      await comoDueno(db, migracion);
      await comoDueno(db, verificacion);
    });

    await check("la reversion deja la base como estaba, con el cuerpo vigente de resolve_dispute_admin", async () => {
      await comoDueno(db, reversion);
      assert.deepEqual(await catalogo(db), antes);
      assert.equal(md5(await cuerpoDisputa(db)), MD5_DISPUTA_VIVO);
      // Repetirla no cambia nada ni se detiene.
      await comoDueno(db, reversion);
      assert.deepEqual(await catalogo(db), antes);
      // Desde el cuerpo vigente (el de produccion) la migracion vuelve a entrar.
      await comoDueno(db, migracion);
      const disputa = await nuevaDisputa(db);
      await assert.rejects(() => como(db, { sub: admin, aal: "aal1" }, () => resolverDisputa(db, disputa)), pideSegundoFactor);
      await comoDueno(db, reversion);
    });

    await check("con retornos de carro en el cuerpo vigente, como en produccion, tambien entra", async () => {
      const definicion = await uno<string>(db, `SELECT pg_get_functiondef('${FIRMA_DISPUTA}'::regprocedure) AS v`);
      assert.ok(definicion);
      await db.exec(definicion.replace(/\n/g, "\r\n"));
      assert.ok((await cuerpoDisputa(db)).includes("\r\n"));
      await comoDueno(db, migracion);
      await comoDueno(db, reversion);
    });

    await check("si alguien cambio resolve_dispute_admin, ni la migracion ni la reversion lo pisan", async () => {
      const definicion = await uno<string>(db, `SELECT pg_get_functiondef('${FIRMA_DISPUTA}'::regprocedure) AS v`);
      assert.ok(definicion);
      await db.exec(definicion.replace("v_updated_id UUID;", "v_updated_id UUID; -- otro cambio"));
      const estado = await catalogo(db);
      for (const sql of [migracion, reversion]) {
        await assert.rejects(() => comoDueno(db, sql), /resolve_dispute_admin/);
        assert.deepEqual(await catalogo(db), estado);
      }
      assert.match(await cuerpoDisputa(db), /otro cambio/);
    });
  } finally {
    await db.close();
  }
  console.log(`PASS ${checks}/${checks} segundo factor: suspender, denunciar y resolver disputas piden aal2 en la base.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
