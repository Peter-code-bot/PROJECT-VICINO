/** Nadie crea su fila de profiles desde el cliente, en PGlite aislado.
 *
 * El perfil lo crea el alta (handle_new_user, SECURITY DEFINER de postgres) al
 * nacer la cuenta, y las semillas con service_role. Pero authenticated tenia
 * INSERT en 23 columnas de profiles (20260826171000 y 20260826250000) y la
 * politica «Allow trigger insert profiles» solo pide auth.uid() = id. Una
 * cuenta que se queda sin perfil (un borrado de cuenta a medias, o un alta
 * vieja que se tragaba sus errores) podia crearse uno por PostgREST con lo que
 * quisiera: el correo de otra persona, el user_id y el @ que eligiera (tambien
 * uno reservado), una tienda sin confirmar los terminos ni la visibilidad
 * (guard_seller_confirmation solo mira UPDATE), el onboarding por visto y una
 * antiguedad inventada. Esta prueba fija:
 *   - la consulta de revision para produccion
 *     (scripts/sql/revisar-quien-crea-perfiles.sql): corre en una transaccion
 *     READ ONLY, ve los privilegios efectivos, la politica, los triggers, el
 *     alta y las vistas y reglas que escriben en profiles con los permisos de
 *     su dueno, y no imprime ids, correos ni textos de perfil;
 *   - la migracion 20261214014119: authenticated, anon y PUBLIC se quedan sin
 *     INSERT en profiles y la politica de INSERT desaparece; el alta, las
 *     semillas de service_role y lo demas de profiles siguen igual; se niega,
 *     sin dejar nada a medias, si authenticated seguiria pudiendo insertar por
 *     otro camino (un privilegio heredado o de otro concedente, una vista sin
 *     security_invoker, una regla), si otra politica cubre el INSERT o si
 *     handle_new_user no podria crear perfiles sin la politica. Se puede
 *     reaplicar y revertir.
 *
 * La base es la cadena real de migraciones que arma profiles, sus grants y su
 * alta, mas los triggers BEFORE que produccion tiene en profiles: la tienda
 * con nombre (20261003213000), la confirmacion del vendedor y la revision del
 * onboarding (20261011120000) y el nivel de confianza (20260320000018). Cada
 * intento corre con SET LOCAL ROLE y el claim del JWT, como pide CLAUDE.md;
 * cada caso vive en su propia transaccion y termina en ROLLBACK. Los casos
 * describen el comportamiento SEGURO: sin la migracion (SIN_ARREGLO=1) los del
 * hueco y los de la migracion salen en rojo y los de revision y control en
 * verde. MOSTRAR_REVISION=1 imprime lo que devuelve la consulta sobre esta
 * base. Sin base remota, credenciales ni archivos .env. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const isolatedRequire = createRequire(path.join(root, "package.json"));
const { PGlite } = isolatedRequire(process.env.S04_PGLITE_MODULE ?? "@electric-sql/pglite");
const db = new PGlite();

const ARREGLO = "20261214014119_el_cliente_no_crea_perfiles.sql";
const REVISION = "scripts/sql/revisar-quien-crea-perfiles.sql";
const REVERSION = "docs/rollback/20261214014119_el_cliente_no_crea_perfiles_rollback.sql";
/** El alta que esta en produccion. */
const ALTA = "20260714000001_fix_handle_new_user_fail_loudly.sql";
/** El alta de la rama de topes de largo; la revision la reconoce si llega antes. */
const ALTA_CON_TOPES = "20261221182000_perfiles_topes_de_largo.sql";
const POLITICA = "Allow trigger insert profiles";

const V = "00000000-0000-4000-8000-000000000001"; // tiene perfil y lo usa
const W = "00000000-0000-4000-8000-000000000002"; // otra persona con perfil
const X = "00000000-0000-4000-8000-000000000003"; // su cuenta sigue viva y su perfil ya no esta
/** Las altas de cada caso. */
const nueva = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Las 23 columnas con INSERT para authenticated: 22 de 20260826171000 y
 *  username de 20260826250000. Escritas aparte a proposito: si alguien abre
 *  otra columna, la revision lo nota. */
const COLUMNAS_INSERT = ["id", "user_id", "email", "nombre", "display_name", "foto", "bio", "telefono",
  "ubicacion", "ubicacion_lat", "ubicacion_lng", "es_vendedor", "seller_type", "nombre_negocio",
  "categoria_negocio", "descripcion_negocio", "metodos_pago_aceptados", "fcm_token", "has_seen_onboarding",
  "last_seen_at", "created_at", "updated_at", "username"];
/** Un valor valido, como literal SQL, para cada columna que no sea id ni email. */
const VALORES: Record<string, string> = {
  user_id: "'U7654321'", nombre: "'Persona X'", display_name: "'X'", foto: "'https://a.b/x.jpg'",
  bio: "'Hola'", telefono: "'2220000000'", ubicacion: "'Puebla'", ubicacion_lat: "19.04",
  ubicacion_lng: "-98.2", es_vendedor: "true", seller_type: "'casual'", nombre_negocio: "'Tienda X'",
  categoria_negocio: "'ropa'", descripcion_negocio: "'Vendo'", metodos_pago_aceptados: "'Efectivo'",
  fcm_token: "'token-x'", has_seen_onboarding: "true", last_seen_at: "'2020-01-01T00:00:00Z'",
  created_at: "'2020-01-01T00:00:00Z'", updated_at: "'2020-01-01T00:00:00Z'", username: "'persona_x'",
};

const migrationPath = (name: string) => path.join(root, "supabase/migrations", name);
const migration = (name: string) => readFile(migrationPath(name), "utf8");
const leerSiExiste = (ruta: string) => readFile(ruta, "utf8").catch(() => null);
const aplicadas: string[] = [];
async function aplicar(name: string) {
  await db.exec(await migration(name));
  aplicadas.push(name.slice(0, 14));
}

/** El trozo de `sql` que va de `desde` hasta el primer `hasta` que le sigue,
 *  ambos incluidos; falla si no esta, para notar que la migracion cambio. */
function trozo(sql: string, desde: string, hasta: string) {
  const inicio = sql.indexOf(desde);
  const fin = inicio < 0 ? -1 : sql.indexOf(hasta, inicio);
  if (fin < 0) throw new Error(`no encuentro "${desde}" ... "${hasta}" en la migracion`);
  return sql.slice(inicio, fin + hasta.length);
}

/** El cuerpo de handle_new_user tal como lo deja `nombre` (entre sus $etiqueta$). */
async function cuerpoDeAlta(nombre: string) {
  const sql = await migration(nombre);
  const inicio = sql.search(/FUNCTION (public\.)?handle_new_user\(\)/);
  const abre = inicio < 0 ? null : /\$(\w*)\$/g;
  if (abre) abre.lastIndex = inicio;
  const marca = abre?.exec(sql);
  const cierra = marca ? sql.indexOf(marca[0], marca.index + marca[0].length) : -1;
  if (!marca || cierra < 0) throw new Error(`no encuentro el cuerpo de handle_new_user en ${nombre}`);
  return sql.slice(marca.index + marca[0].length, cierra);
}

/** Reemplaza handle_new_user con `cuerpo`, con el resto de su definicion viva. */
const ponerAlta = (cuerpo: string) => db.exec(`CREATE OR REPLACE FUNCTION public.handle_new_user()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $cuerpo$${cuerpo}$cuerpo$;`);

/** Lo que queda de `sql` fuera de los cuerpos $etiqueta$ ... $etiqueta$: su
 *  BEGIN no es control de transaccion. */
const fueraDeCuerpos = (sql: string) => sql.replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, "");
const CONTROL_DE_TRANSACCION = /^\s*(BEGIN|COMMIT|ROLLBACK|END|START\s+TRANSACTION)\b/im;

/** La reversion trae su BEGIN/COMMIT para el SQL Editor; dentro de un caso no. */
function sinTransaccion(sql: string) {
  const limpio = sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
  if (CONTROL_DE_TRANSACCION.test(fueraDeCuerpos(limpio))) throw new Error("control de transaccion inesperado");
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

/** Lo freno la falta de privilegio, no la RLS ni un trigger (los tres dan 42501). */
function sinPermiso(intento: Intento, queHizo: string) {
  const mensaje = rechazado(intento, "42501", queHizo);
  assert.match(mensaje, /^permission denied for (table|column) /, `${queHizo}: lo freno otra cosa (${mensaje})`);
}

/** Entro y toco una fila: cada intento devuelve algo de ella (RETURNING id). */
function aceptado(intento: Intento, queHizo: string) {
  if (!intento.ok) throw new Error(`${queHizo}: fallo con ${intento.code} (${intento.message})`);
  assert.ok(intento.valor != null, `${queHizo}: no toco ninguna fila`);
  return intento.valor;
}

/** X, que tiene sesion y ya no tiene perfil, inserta su fila por PostgREST con
 *  `valores` (literales SQL) ademas de su id y su correo. */
function xInserta(valores: Record<string, string>) {
  const fila = { id: `'${X}'`, email: "'x@example.test'", ...valores };
  return como(X, `INSERT INTO public.profiles (${Object.keys(fila).join(", ")})
    VALUES (${Object.values(fila).join(", ")}) RETURNING id`);
}

/** Un alta como la de GoTrue: la fila de auth.users dispara handle_new_user.
 *  Devuelve lo que el alta dejo en el perfil. */
async function alta(id: string, email: string, metadata: Record<string, unknown> | null) {
  await db.query("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)",
    [id, email, metadata === null ? null : JSON.stringify(metadata)]);
  const { rows } = await db.query("SELECT email, nombre, user_id, username FROM public.profiles WHERE id = $1", [id]);
  return rows[0] as { email: string; nombre: string; user_id: string; username: string } | undefined;
}

/** Lo que la migracion toca y lo que no debe tocar: politicas (con su
 *  comando, tipo y roles), privilegios de profiles y de cada columna (por
 *  rol, privilegio y concedente, en orden), RLS, triggers de profiles y de
 *  auth.users y handle_new_user. La reversion lo tiene que dejar como estaba. */
async function estado(): Promise<Map<string, string>> {
  const { rows } = await db.query(`
    WITH acl AS (
      SELECT 'acl tabla' AS k, c.relacl AS a FROM pg_class c WHERE c.oid = 'public.profiles'::regclass
      UNION ALL
      SELECT 'acl columna ' || attname, attacl
        FROM pg_attribute WHERE attrelid = 'public.profiles'::regclass AND attnum > 0 AND NOT attisdropped
    )
    SELECT acl.k, coalesce((
             SELECT string_agg(z.e, ',' ORDER BY z.e)
               FROM (SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                            || '=' || x.privilege_type || CASE WHEN x.is_grantable THEN '*' ELSE '' END
                            || '/' || x.grantor::regrole::text AS e
                       FROM aclexplode(acl.a) x) z), '-') AS v
      FROM acl
    UNION ALL
    SELECT 'politica ' || polname, polcmd::text || ' ' || CASE WHEN polpermissive THEN 'permisiva' ELSE 'restrictiva' END
           || ' ' || (SELECT string_agg(z.r, ',' ORDER BY z.r)
                        FROM (SELECT CASE WHEN rid = 0 THEN 'public' ELSE rid::regrole::text END AS r
                                FROM unnest(polroles) rid) z)
           || ' ' || coalesce(pg_get_expr(polqual, polrelid), '-')
           || ' ' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')
      FROM pg_policy WHERE polrelid = 'public.profiles'::regclass
    UNION ALL
    SELECT 'rls profiles', relrowsecurity::text || ' forzada ' || relforcerowsecurity::text
      FROM pg_class WHERE oid = 'public.profiles'::regclass
    UNION ALL
    SELECT 'trigger ' || tgrelid::regclass::text || ' ' || tgname,
           tgenabled::text || ' ' || tgtype::text || ' ' || tgfoid::regprocedure::text
      FROM pg_trigger WHERE tgrelid IN ('public.profiles'::regclass, 'auth.users'::regclass) AND NOT tgisinternal
    UNION ALL
    SELECT 'funcion ' || oid::regprocedure::text,
           md5(btrim(regexp_replace(prosrc, '\\s+', ' ', 'g'))) || ' definer ' || prosecdef::text
           || ' dueno ' || pg_get_userbyid(proowner) || ' ' || coalesce(array_to_string(proconfig, ';'), '-')
           || ' ' || coalesce(proacl::text, '-')
      FROM pg_proc WHERE proname = 'handle_new_user'`);
  return new Map((rows as any[]).map((r) => [r.k as string, r.v as string]));
}

function diferencias(esperado: Map<string, string>, real: Map<string, string>) {
  return [...new Set([...esperado.keys(), ...real.keys()])]
    .filter((k) => esperado.get(k) !== real.get(k))
    .map((k) => `${k}: se esperaba ${esperado.get(k) ?? "(nada)"}, quedo ${real.get(k) ?? "(nada)"}`);
}

/** Una ACL normalizada de estado() sin la entrada `entrada`. */
function sinEntrada(acl: string, entrada: string) {
  const resto = acl === "-" ? [] : acl.split(",").filter((e) => e !== entrada);
  return resto.length ? resto.join(",") : "-";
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

/** profiles, sus grants, su alta y sus triggers como los dejan las migraciones del repo. */
async function montarBase() {
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    -- Como en Supabase: lo que postgres crea en public nace con todos los
    -- privilegios para los tres roles. Por eso 20260826171000 y 20260826240000
    -- tienen que quitar el INSERT y el UPDATE de tabla.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE SCHEMA auth;
    -- Las columnas de auth que lee la revision.
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb,
                             created_at timestamptz DEFAULT now(), banned_until timestamptz,
                             deleted_at timestamptz);
    CREATE TABLE auth.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL);
    -- En GoTrue, refresh_tokens.user_id es varchar(255), no uuid.
    CREATE TABLE auth.refresh_tokens (id bigserial PRIMARY KEY, user_id varchar(255), revoked boolean);
    -- Como el auth.uid() de Supabase: claim suelto o dentro de request.jwt.claims.
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    GRANT USAGE ON SCHEMA public, auth TO authenticated, anon, service_role;
    -- Lo que 20260320000002 usa de 20260320000001.
    CREATE TYPE trust_level AS ENUM ('nuevo', 'verificado', 'confiable', 'estrella', 'elite');
    CREATE TYPE app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE FUNCTION handle_updated_at() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
    -- 20260327000002 le pone una politica.
    CREATE TABLE trust_level_verification (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
  `);

  await aplicar("20260320000002_profiles.sql");
  // El nivel de confianza: de 20260320000018, solo su trigger de profiles.
  await db.exec(trozo(await migration("20260320000018_trust_level_engine.sql"),
    "CREATE OR REPLACE FUNCTION update_trust_level_from_points()", "EXECUTE FUNCTION update_trust_level_from_points();"));
  await aplicar("20260327000002_fix_signup_and_rls.sql");
  await aplicar("20260411000004_seller_type.sql");
  // 20260412000002 trae tambien un bucket de storage y una columna de
  // publicaciones: aqui solo su columna de profiles.
  await db.exec("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ DEFAULT NOW();");
  // 20260602000001 deja las politicas de UPDATE y de INSERT de profiles solo
  // para authenticated, con (select auth.uid()).
  const rendimiento = await migration("20260602000001_optimize_rls_performance.sql");
  for (const politica of ["Users can update own profile", POLITICA]) {
    await db.exec(trozo(rendimiento, `ALTER POLICY "${politica}" ON public.profiles`,
      "WITH CHECK ((select auth.uid()) = id);"));
  }
  await aplicar("20260604000001_add_fcm_token.sql");
  await aplicar("20260629000001_add_onboarding_column.sql");
  await aplicar(ALTA);
  await aplicar("20260826171000_profiles_insert_table_revoke_then_columns.sql");
  await aplicar("20260826240000_reconciliar_column_locks_de_profiles.sql");
  await aplicar("20260826250000_profiles_username_editable.sql");
  // El onboarding por pasos: de 20260905100000, solo sus columnas de profiles.
  await db.exec(trozo(await migration("20260905100000_onboarding_por_pasos.sql"),
    "alter table public.profiles\n  add column if not exists onboarding_camino text;",
    "array_position(intereses, null) is null)\n  );"));
  // La tienda con nombre, de 20261003213000.
  await db.exec(trozo(await migration("20261003213000_identidad_publica_modo_tienda.sql"),
    "CREATE OR REPLACE FUNCTION public.require_store_name()", "EXECUTE FUNCTION public.require_store_name();"));
  // El user_id del alta, de 20261010120000.
  await db.exec(trozo(await migration("20261010120000_onboarding_por_dato_y_usuario.sql"),
    "CREATE OR REPLACE FUNCTION public.generate_user_id()", "$generated$;"));
  // La confirmacion de cuenta, de 20261011120000: sus columnas de profiles y
  // sus dos triggers BEFORE UPDATE. Aqui nadie confirmo los documentos.
  const confirmacion = await migration("20261011120000_confirmacion_cuenta_y_checkpoint.sql");
  await db.exec(`CREATE FUNCTION public.exigir_confirmacion_legal() RETURNS void LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Confirma los Términos y el Aviso de Privacidad para continuar.' USING ERRCODE = '42501'; END $$;`);
  await db.exec(trozo(confirmacion, "ALTER TABLE public.profiles\n  ADD COLUMN onboarding_revision",
    "GRANT SELECT (onboarding_revision) ON public.profiles TO authenticated;"));
  await db.exec(trozo(confirmacion, "CREATE FUNCTION public.bump_onboarding_revision()",
    "REVOKE ALL ON FUNCTION public.bump_onboarding_revision() FROM PUBLIC, anon, authenticated;"));
  await db.exec(trozo(confirmacion, "CREATE FUNCTION public.guard_seller_confirmation()",
    "REVOKE ALL ON FUNCTION public.guard_seller_confirmation() FROM PUBLIC, anon, authenticated;"));

  await alta(V, "v@example.test", { full_name: "Vendedora V" });
  await alta(W, "w@example.test", { name: "Persona W" });
  // X se queda sin perfil, como tras un borrado de cuenta a medias:
  // delete_user_data borra el perfil y la cuenta no se llega a borrar.
  await alta(X, "x@example.test", { full_name: "Persona X" });
  await db.query("DELETE FROM public.profiles WHERE id = $1", [X]);
}

/** Corre la consulta de revision y devuelve sus filas por numero. */
async function revisar() {
  const { rows } = await db.query(await readFile(path.join(root, REVISION), "utf8"));
  const filas = rows as Array<{ n: number; comprobacion: string; resultado: string }>;
  if (process.env.MOSTRAR_REVISION) {
    for (const r of filas) console.log(`  ${r.n} | ${r.comprobacion} | ${r.resultado}`);
  }
  const fila = (n: number) => {
    const encontrada = filas.find((r) => Number(r.n) === n);
    if (!encontrada) throw new Error(`la revision no trae la fila ${n}`);
    return encontrada.resultado;
  };
  return { filas, fila };
}

/** Las columnas en el orden de la tabla, como las lista la revision. */
const enOrden = (columnas: string[]) => scalar(
  `SELECT string_agg(attname::text, ', ' ORDER BY attnum) FROM pg_attribute
    WHERE attrelid = 'public.profiles'::regclass AND attname = ANY($1::text[])`, [columnas]);

/** Privilegios de tabla de authenticated que la migracion no toca (fila 24). */
const OTROS_DE_TABLA = "SELECT, TRUNCATE, REFERENCES, TRIGGER";

async function casosDeRevision() {
  await caso("revision: corre completa en una transaccion READ ONLY y describe el hueco", async () => {
    await db.exec("SET TRANSACTION READ ONLY");
    const { filas, fila } = await revisar();
    assert.deepEqual(filas.map((r) => Number(r.n)), Array.from({ length: 25 }, (_, i) => i + 1));
    assert.equal(fila(1), "postgres (ve todas las filas de profiles)");
    assert.equal(fila(2), "no");
    assert.equal(fila(3), "postgres / si / no");
    assert.equal(fila(4), "no / 23");
    assert.equal(fila(5), await enOrden(COLUMNAS_INSERT));
    assert.equal(fila(6), "SI");
    assert.equal(fila(7), "no / no");
    assert.equal(fila(8), "postgres");
    assert.equal(fila(9), "si");
    assert.equal(fila(10), "INSERT / authenticated / permisiva / si");
    assert.equal(fila(11), POLITICA);
    assert.equal(fila(12),
      `${POLITICA} (INSERT), Anyone can view profiles (SELECT), Users can update own profile (UPDATE)`);
    assert.equal(fila(13), "profiles_require_store_name (BEFORE), set_user_id (BEFORE)");
    assert.equal(fila(14),
      "auto_update_trust_level, profiles_onboarding_revision, profiles_seller_confirmation, profiles_updated_at");
    assert.equal(fila(15), "20260714000001 / si / postgres / si");
    assert.equal(fila(16), "public.handle_new_user (definer)");
    assert.equal(fila(17), "3 / 2 / 0");
    assert.equal(fila(18), "1 / 0 / 0 / 0 / 0");
    for (const n of [19, 20, 21, 22, 23]) assert.equal(fila(n), "0", `fila ${n}`);
    assert.equal(fila(24), OTROS_DE_TABLA);
    assert.equal(fila(25), "(ninguno)");
  });

  await caso("revision: cuenta las senales de un perfil que no creo el alta, sin imprimir ids, correos ni textos", async () => {
    const marca = "MARCA-QUE-NO-DEBE-SALIR";
    const [Y1, Y2, Y3, Y4, Z] = [1, 2, 3, 4, 5].map(nueva);
    // Cuatro cuentas sin perfil: una con sesion, una con refresh token vivo,
    // una bloqueada (con un token revocado, que no cuenta) y una borrada.
    for (const [i, y] of [Y1, Y2, Y3, Y4].entries()) {
      await alta(y, `y${i + 1}@example.test`, { full_name: `Persona Y${i + 1}` });
      await db.query("DELETE FROM public.profiles WHERE id = $1", [y]);
    }
    await db.query("INSERT INTO auth.sessions (user_id) VALUES ($1)", [Y1]);
    await db.query("INSERT INTO auth.refresh_tokens (user_id, revoked) VALUES ($1, false), ($2, true)", [Y2, Y3]);
    await db.query("UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = $1", [Y3]);
    await db.query("UPDATE auth.users SET deleted_at = now() WHERE id = $1", [Y4]);
    // Los perfiles que deja el hueco: X se crea uno con el correo de W, el
    // user_id y el @ que quiso y una antiguedad inventada; Z, una tienda que
    // nunca confirmo su visibilidad.
    await db.query(`INSERT INTO public.profiles (id, email, nombre, bio, user_id, username, created_at)
      VALUES ($1, 'w@example.test', $2, $2, 'U12', 'soporte', '2020-01-01T00:00:00Z')`, [X, marca]);
    await alta(Z, "z@example.test", { full_name: "Persona Z" });
    await db.query("DELETE FROM public.profiles WHERE id = $1", [Z]);
    await db.query(`INSERT INTO public.profiles (id, email, nombre, es_vendedor, seller_type, nombre_negocio)
      VALUES ($1, 'z@example.test', 'Persona Z', true, 'business', $2)`, [Z, marca]);
    const { filas, fila } = await revisar();
    assert.equal(fila(17), "8 / 4 / 0");
    assert.equal(fila(18), "4 / 1 / 1 / 1 / 1");
    assert.equal(fila(19), "1", "X dice existir desde 2020");
    assert.equal(fila(20), "1", "el user_id de X no es U y 7 digitos");
    assert.equal(fila(21), "1", "X es @soporte");
    assert.equal(fila(22), "1", "X tiene el correo de W");
    assert.equal(fila(23), "1", "Z vende sin confirmar su visibilidad");
    const todo = JSON.stringify(filas);
    for (const prohibido of [marca, "@example.test", "soporte", "U12", V, W, X, Y1, Y2, Y3, Y4, Z]) {
      assert.ok(!todo.includes(prohibido), `la revision imprimio ${prohibido}`);
    }
    assert.ok(!todo.includes("="), "la revision imprimio un signo igual");
  });

  await caso("revision: ve un INSERT dado a PUBLIC, uno concedido por otro rol y otra politica que aplica a INSERT", async () => {
    await db.exec(`
      GRANT INSERT (bio) ON public.profiles TO PUBLIC;
      CREATE ROLE otro_concedente NOLOGIN;
      GRANT INSERT (nombre) ON public.profiles TO otro_concedente WITH GRANT OPTION;
      SET ROLE otro_concedente;
      GRANT INSERT (nombre) ON public.profiles TO authenticated;
      RESET ROLE;
      CREATE POLICY "otra para todo" ON public.profiles FOR ALL TO authenticated USING (true) WITH CHECK (true);`);
    const { fila } = await revisar();
    assert.equal(fila(7), "SI / SI");
    assert.equal(fila(8), "otro_concedente, postgres");
    assert.equal(fila(11), `${POLITICA}, otra para todo`);
    assert.ok(fila(12).includes("otra para todo (ALL)"), fila(12));
  });

  await caso("revision: avisa si la politica de INSERT cambio, si un trigger de INSERT esta apagado y si la RLS esta forzada", async () => {
    await db.exec(`
      ALTER POLICY "${POLITICA}" ON public.profiles TO public WITH CHECK (true);
      ALTER TABLE public.profiles DISABLE TRIGGER profiles_require_store_name;
      ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY;`);
    const { fila } = await revisar();
    assert.match(fila(10), /^INSERT \/ public \/ permisiva \/ NO \(md5 de su WITH CHECK [0-9a-f]{32}\)$/);
    assert.equal(fila(13), "profiles_require_store_name (BEFORE) (desactivado), set_user_id (BEFORE)");
    assert.equal(fila(3), "postgres / si / SI");
  });

  await caso("revision: ve las vistas y reglas por las que el cliente escribe en profiles con los permisos de su dueno", async () => {
    // Lo que postgres crea en public nace con todo para anon y authenticated
    // (el ALTER DEFAULT PRIVILEGES de montarBase, como en Supabase). Cuentan
    // la vista sin security_invoker, la que se monta sobre ella y la regla de
    // otra tabla, tambien si el cliente las escribe con un privilegio de
    // columna (como en products_services); no la vista security_invoker, ni la
    // que no es actualizable, ni la que el cliente no puede escribir, ni una
    // regla de DELETE de una tabla que el cliente no toca.
    await db.exec(`
      CREATE VIEW public.perfiles_puerta AS SELECT id, email, nombre FROM public.profiles;
      CREATE VIEW public.perfiles_puerta_2 AS SELECT id, email FROM public.perfiles_puerta;
      CREATE VIEW public.perfiles_invoker WITH (security_invoker = true) AS SELECT id, email FROM public.profiles;
      CREATE VIEW public.perfiles_conteo AS SELECT count(*) AS n FROM public.profiles;
      CREATE VIEW public.perfiles_solo_lectura AS SELECT id, email FROM public.profiles;
      REVOKE INSERT, UPDATE, DELETE ON public.perfiles_solo_lectura FROM anon, authenticated;
      CREATE VIEW public.perfiles_por_columna AS SELECT id, email, nombre FROM public.profiles;
      REVOKE ALL ON public.perfiles_por_columna FROM anon, authenticated;
      GRANT INSERT (id, email), UPDATE (nombre) ON public.perfiles_por_columna TO authenticated;
      CREATE TABLE public.buzon (id uuid, email text);
      CREATE RULE buzon_a_perfiles AS ON INSERT TO public.buzon
        DO INSTEAD INSERT INTO public.profiles (id, email) VALUES (NEW.id, NEW.email);
      CREATE TABLE public.buzon_por_columna (id uuid, email text);
      REVOKE ALL ON public.buzon_por_columna FROM anon, authenticated;
      GRANT INSERT (id, email) ON public.buzon_por_columna TO anon;
      CREATE RULE buzon_por_columna_a_perfiles AS ON INSERT TO public.buzon_por_columna
        DO INSTEAD INSERT INTO public.profiles (id, email) VALUES (NEW.id, NEW.email);
      CREATE TABLE public.buzon_cerrado (id uuid, email text);
      REVOKE ALL ON public.buzon_cerrado FROM anon, authenticated;
      CREATE RULE buzon_cerrado_al_borrar AS ON DELETE TO public.buzon_cerrado
        DO ALSO INSERT INTO public.profiles (id, email) VALUES (OLD.id, OLD.email);`);
    const { fila } = await revisar();
    assert.equal(fila(25), "regla buzon_a_perfiles en public.buzon (INSERT), "
      + "regla buzon_por_columna_a_perfiles en public.buzon_por_columna (INSERT), "
      + "vista public.perfiles_por_columna (INSERT, UPDATE), "
      + "vista public.perfiles_puerta (INSERT, UPDATE, DELETE), "
      + "vista public.perfiles_puerta_2 (INSERT, UPDATE, DELETE)");
  });

  await caso("revision: reconoce cada version de handle_new_user, tambien con CRLF, y avisa si es otra, si cambio de dueno o si no existe", async () => {
    const version = async () => (await revisar()).fila(15);
    const versiones: Array<[string, string]> = [
      ["20260320000002_profiles.sql", "20260320000002"],
      ["20260327000002_fix_signup_and_rls.sql", "20260327000002 (se traga los errores)"],
      [ALTA, "20260714000001"],
    ];
    if (await leerSiExiste(migrationPath(ALTA_CON_TOPES))) versiones.push([ALTA_CON_TOPES, "20261221182000"]);
    else console.log(`     (sin ${ALTA_CON_TOPES} en esta rama: su huella no se comprueba aqui)`);
    for (const [archivo, etiqueta] of versiones) {
      await ponerAlta(await cuerpoDeAlta(archivo));
      assert.equal(await version(), `${etiqueta} / si / postgres / si`, archivo);
    }
    const actual = await cuerpoDeAlta(ALTA);
    await ponerAlta(actual.replace(/\n/g, "\r\n"));
    assert.equal(await version(), "20260714000001 / si / postgres / si", "el panel guarda CRLF");
    await ponerAlta(actual.replace("RETURN NEW;", "RAISE LOG 'otra cosa'; RETURN NEW;"));
    assert.match(await version(), /^otra \(md5 [0-9a-f]{32}\) \/ si \/ postgres \/ si$/);
    await ponerAlta(actual);
    await db.exec(`CREATE ROLE dueno_sin_permisos NOLOGIN;
      ALTER FUNCTION public.handle_new_user() OWNER TO dueno_sin_permisos;`);
    assert.equal(await version(), "20260714000001 / si / dueno_sin_permisos / NO");
    await db.exec("ALTER FUNCTION public.handle_new_user() SECURITY INVOKER");
    assert.equal(await version(), "20260714000001 / NO / dueno_sin_permisos / NO");
    await db.exec("DROP FUNCTION public.handle_new_user() CASCADE");
    const { fila } = await revisar();
    assert.equal(fila(15), "(no existe)");
    assert.equal(fila(16), "(ninguna)");
  });
}

/** El hueco: X tiene sesion y ya no tiene perfil. */
async function casosDelHueco() {
  await caso("hueco: X, sin perfil, se crea uno con el correo de W", async () => {
    sinPermiso(await xInserta({ email: "'w@example.test'", nombre: "'Persona X'" }),
      "X se creo un perfil con el correo de W");
  });
  await caso("hueco: X elige su user_id en vez del que sortea el alta", async () => {
    sinPermiso(await xInserta({ user_id: "'U0000001'" }), "X eligio su user_id");
  });
  await caso("hueco: X se pone de @ 'soporte', que set_username rechaza por reservado", async () => {
    sinPermiso(await xInserta({ username: "'soporte'" }), "X se puso de @ soporte");
  });
  await caso("hueco: X se vuelve tienda sin confirmar terminos ni visibilidad (guard_seller_confirmation solo mira UPDATE)", async () => {
    sinPermiso(await xInserta({ es_vendedor: "true", seller_type: "'business'", nombre_negocio: "'Tienda X'" }),
      "X se volvio tienda sin confirmar");
  });
  await caso("hueco: X se salta el onboarding (has_seen_onboarding)", async () => {
    sinPermiso(await xInserta({ has_seen_onboarding: "true" }), "X marco el onboarding como visto");
  });
  await caso("hueco: X se inventa antiguedad y ultima conexion (created_at, last_seen_at)", async () => {
    sinPermiso(await xInserta({ created_at: "'2020-01-01T00:00:00Z'", last_seen_at: "'2020-01-01T00:00:00Z'" }),
      "X se invento antiguedad");
  });
  await caso("hueco: ninguna de las 23 columnas que tenia authenticated le alcanza a X para crear su fila", async () => {
    const entraron: string[] = [];
    for (const columna of COLUMNAS_INSERT) {
      await db.query("DELETE FROM public.profiles WHERE id = $1", [X]);
      const intento = await xInserta(columna in VALORES ? { [columna]: VALORES[columna] } : {});
      if (intento.ok) entraron.push(columna);
      else sinPermiso(intento, `X inserto su fila con ${columna}`);
    }
    assert.deepEqual(entraron, [], `X creo su fila con: ${entraron.join(", ")}`);
  });
}

/** Lo que tiene que seguir igual, con o sin la migracion. */
async function casosDeControl() {
  await caso("control: el alta sigue creando el perfil con el correo de la cuenta, un user_id U y 7 digitos y ese @", async () => {
    const perfil = await alta(nueva(1), "ana@example.test", { full_name: "Ana Pérez" });
    if (!perfil) throw new Error("el alta no creo el perfil");
    assert.equal(perfil.email, "ana@example.test");
    assert.equal(perfil.nombre, "Ana Pérez");
    assert.match(perfil.user_id, /^U\d{7}$/);
    assert.equal(perfil.username, perfil.user_id);
  });
  await caso("control: sin la politica, el alta crea el perfil aunque el dueno no sea superusuario: le basta ser dueno de profiles", async () => {
    // En Supabase, postgres no es superusuario: salta la RLS por ser dueno de
    // profiles (o por BYPASSRLS), no por ser superusuario como en PGlite.
    await db.exec(`CREATE ROLE dueno_como_en_supabase NOLOGIN;
      ALTER TABLE public.profiles OWNER TO dueno_como_en_supabase;
      ALTER FUNCTION public.handle_new_user() OWNER TO dueno_como_en_supabase;
      DROP POLICY IF EXISTS "${POLITICA}" ON public.profiles;`);
    assert.equal((await alta(nueva(2), "bea@example.test", { full_name: "Bea" }))?.email, "bea@example.test");
  });
  await caso("control: service_role sigue creando filas de profiles (las semillas)", async () => {
    aceptado(await como(null, `INSERT INTO public.profiles (id, email, nombre)
      VALUES ('${X}', 'x@example.test', 'Persona X') RETURNING id`, [], "service_role"), "service_role crea el perfil de X");
  });
  await caso("control: V sigue cambiando su foto y su fcm_token y leyendo su perfil", async () => {
    aceptado(await como(V, `UPDATE public.profiles SET foto = 'https://a.b/v2.jpg', fcm_token = 'token-v2'
      WHERE id = $1 RETURNING id`, [V]), "V cambia su foto y su token");
    const leida = await como(V, "SELECT foto FROM public.profiles WHERE id = $1", [V]);
    assert.equal(aceptado(leida, "V lee su perfil"), "https://a.b/v2.jpg");
  });
  await caso("control: anon no crea filas de profiles", async () => {
    sinPermiso(await como(null, `INSERT INTO public.profiles (id, email)
      VALUES ('${X}', 'x@example.test') RETURNING id`, [], "anon"), "anon creo un perfil");
  });
  await caso("contexto: por UPDATE, volverse tienda sin confirmar lo frena guard_seller_confirmation", async () => {
    // authenticated no tiene UPDATE de es_vendedor: aqui va como lo haria un
    // RPC con la sesion de V. Por INSERT no habia ningun trigger que lo frenara.
    const intento = await como(V, `UPDATE public.profiles SET es_vendedor = true, seller_type = 'business',
      nombre_negocio = 'Tienda V' WHERE id = $1 RETURNING id`, [V], "service_role");
    assert.match(rechazado(intento, "42501", "V se volvio tienda sin confirmar por UPDATE"), /Confirma/);
  });
}

/** Lo que la migracion exige, lo que no toca y como se deshace. */
async function casosDeLaMigracion(arreglo: string | null, reversion: string | null,
                                  antes: Map<string, string>, con: Map<string, string>) {
  const revertir = () => db.exec(sinTransaccion(requerir(reversion, REVERSION)));
  const aplicarArreglo = () => intentar(requerir(arreglo, ARREGLO));
  /** Si la migracion se nego, no dejo nada a medias: la politica sigue y authenticated tambien. */
  const nadaAMedias = async () => {
    assert.equal(Number(await scalar("SELECT count(*) FROM pg_policy WHERE polrelid = 'public.profiles'::regclass AND polname = $1",
      [POLITICA])), 1, "la migracion quito la politica y se nego");
    assert.equal(await scalar("SELECT has_column_privilege('authenticated', 'public.profiles', 'nombre', 'INSERT')"), true,
      "la migracion quito el INSERT y se nego");
  };

  await caso("migracion: no trae BEGIN ni COMMIT; la transaccion la pone quien la aplica", async () => {
    assert.ok(!CONTROL_DE_TRANSACCION.test(fueraDeCuerpos(requerir(arreglo, ARREGLO))),
      "la migracion trae control de transaccion");
  });
  await caso("migracion: pide lock_timeout de 5s antes de tocar profiles", async () => {
    await revertir();
    const sql = requerir(arreglo, ARREGLO);
    const espera = sql.indexOf("SET LOCAL lock_timeout = '5s';");
    assert.ok(espera >= 0 && espera < sql.indexOf("DROP POLICY") && espera < sql.indexOf("REVOKE"),
      "sin lock_timeout, esperar el candado de profiles frena a todo el que lo lee");
    await db.exec(sql);
    assert.equal(await scalar("SELECT current_setting('lock_timeout')"), "5s");
  });
  await caso("migracion: solo quita la politica de INSERT y el INSERT de authenticated; lo demas de profiles queda igual", async () => {
    requerir(arreglo, ARREGLO);
    const cambios = [...new Set([...antes.keys(), ...con.keys()])].filter((k) => antes.get(k) !== con.get(k)).sort();
    assert.deepEqual(cambios, [`politica ${POLITICA}`, ...COLUMNAS_INSERT.map((c) => `acl columna ${c}`)].sort());
    for (const c of COLUMNAS_INSERT) {
      const k = `acl columna ${c}`;
      assert.equal(con.get(k), sinEntrada(antes.get(k) ?? "-", "authenticated=INSERT/postgres"), k);
    }
  });
  await caso("migracion: tambien cierra un INSERT de tabla de authenticated o de anon y uno de columna de PUBLIC", async () => {
    await revertir();
    await db.exec(`GRANT INSERT ON public.profiles TO authenticated, anon;
      GRANT INSERT (bio) ON public.profiles TO PUBLIC;`);
    const aplicada = await aplicarArreglo();
    if (!aplicada.ok) throw new Error(`la migracion se nego: ${aplicada.code} ${aplicada.message}`);
    for (const rol of ["authenticated", "anon"]) {
      assert.equal(await scalar("SELECT has_any_column_privilege($1, 'public.profiles', 'INSERT')", [rol]), false, rol);
    }
    sinPermiso(await xInserta({}), "X creo su fila");
  });
  await caso("migracion: se niega si authenticated hereda INSERT de otro rol", async () => {
    await revertir();
    await db.exec(`CREATE ROLE puerta_trasera NOLOGIN; GRANT INSERT ON public.profiles TO puerta_trasera;
      GRANT puerta_trasera TO authenticated;`);
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion se aplico con un INSERT heredado"), /authenticated/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si queda un INSERT de columna que concedio otro rol", async () => {
    await revertir();
    await db.exec(`CREATE ROLE otro_concedente NOLOGIN;
      GRANT INSERT (nombre) ON public.profiles TO otro_concedente WITH GRANT OPTION;
      SET ROLE otro_concedente; GRANT INSERT (nombre) ON public.profiles TO authenticated; RESET ROLE;`);
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion se aplico con un INSERT de otro concedente"),
      /authenticated/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si otra politica para authenticated aplica a INSERT", async () => {
    await revertir();
    await db.exec(`CREATE POLICY "otra para todo" ON public.profiles FOR ALL TO authenticated
      USING (true) WITH CHECK (true);`);
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion dejo otra politica de INSERT"), /otra para todo/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si una politica de INSERT es para todos o para un rol que anon o authenticated heredan", async () => {
    // Como la RLS: una politica aplica a quien tiene los privilegios de su rol.
    await revertir();
    await db.exec(`CREATE ROLE puerta_anon NOLOGIN; GRANT puerta_anon TO anon;
      CREATE ROLE puerta_auth NOLOGIN; GRANT puerta_auth TO authenticated;
      CREATE POLICY "para todos" ON public.profiles FOR INSERT TO public WITH CHECK (true);
      CREATE POLICY "heredada por anon" ON public.profiles FOR INSERT TO puerta_anon WITH CHECK (true);
      CREATE POLICY "heredada por authenticated" ON public.profiles FOR INSERT TO puerta_auth WITH CHECK (true);`);
    const mensaje = rechazado(await aplicarArreglo(), "P0001", "la migracion dejo politicas de INSERT");
    for (const politica of ["para todos", "heredada por anon", "heredada por authenticated"]) {
      assert.ok(mensaje.includes(`"${politica}"`), `no nombro "${politica}": ${mensaje}`);
    }
    await nadaAMedias();
  });
  await caso("migracion: se niega si el dueno de handle_new_user no podria crear perfiles sin la politica", async () => {
    await revertir();
    await db.exec(`CREATE ROLE dueno_sin_permisos NOLOGIN;
      ALTER FUNCTION public.handle_new_user() OWNER TO dueno_sin_permisos;`);
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion dejo el alta sin poder crear perfiles"),
      /handle_new_user/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si el dueno de handle_new_user puede insertar pero no se salta la RLS", async () => {
    await revertir();
    await db.exec(`CREATE ROLE dueno_con_insert NOLOGIN; GRANT INSERT ON public.profiles TO dueno_con_insert;
      ALTER FUNCTION public.handle_new_user() OWNER TO dueno_con_insert;`);
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion dejo el alta frenada por la RLS"),
      /handle_new_user/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si la RLS de profiles esta forzada y el dueno del alta no es superusuario", async () => {
    await revertir();
    await db.exec(`CREATE ROLE dueno_como_en_supabase NOLOGIN;
      ALTER TABLE public.profiles OWNER TO dueno_como_en_supabase;
      ALTER FUNCTION public.handle_new_user() OWNER TO dueno_como_en_supabase;
      ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY;`);
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion dejo el alta frenada por la RLS forzada"),
      /handle_new_user/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si handle_new_user no es SECURITY DEFINER", async () => {
    await revertir();
    await db.exec("ALTER FUNCTION public.handle_new_user() SECURITY INVOKER");
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion se aplico con el alta como INVOKER"),
      /handle_new_user/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si handle_new_user no existe", async () => {
    await revertir();
    await db.exec("DROP FUNCTION public.handle_new_user() CASCADE");
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion se aplico sin alta"), /handle_new_user/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si una vista sin security_invoker deja a authenticated insertar en profiles", async () => {
    await revertir();
    await db.exec("CREATE VIEW public.perfiles_puerta AS SELECT id, email, nombre FROM public.profiles;");
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion dejo una vista que inserta en profiles"),
      /perfiles_puerta/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si la puerta es una vista montada sobre otra que el cliente no puede escribir", async () => {
    // Por perfiles_puerta_2 se inserta con los permisos de su dueno en
    // perfiles_puerta, y por esta con los de su dueno en profiles.
    await revertir();
    await db.exec(`CREATE VIEW public.perfiles_puerta AS SELECT id, email, nombre FROM public.profiles;
      REVOKE INSERT, UPDATE, DELETE ON public.perfiles_puerta FROM anon, authenticated;
      CREATE VIEW public.perfiles_puerta_2 AS SELECT id, email FROM public.perfiles_puerta;`);
    const mensaje = rechazado(await aplicarArreglo(), "P0001", "la migracion dejo una vista sobre otra vista");
    assert.match(mensaje, /perfiles_puerta_2/);
    assert.doesNotMatch(mensaje, /perfiles_puerta(?!_2)/, "nombro la vista que el cliente no puede escribir");
    await nadaAMedias();
  });
  await caso("migracion: se niega si una regla de otra tabla escribe en profiles", async () => {
    await revertir();
    await db.exec(`CREATE TABLE public.buzon (id uuid, email text);
      CREATE RULE buzon_a_perfiles AS ON INSERT TO public.buzon
        DO INSTEAD INSERT INTO public.profiles (id, email) VALUES (NEW.id, NEW.email);`);
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion dejo una regla que inserta en profiles"),
      /buzon_a_perfiles/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si la vista sin security_invoker da el INSERT por columna", async () => {
    // Como en products_services, el privilegio puede darse columna por columna:
    // has_table_privilege no lo ve.
    await revertir();
    await db.exec(`CREATE VIEW public.perfiles_por_columna AS SELECT id, email, nombre FROM public.profiles;
      REVOKE ALL ON public.perfiles_por_columna FROM anon, authenticated;
      GRANT INSERT (id, email, nombre) ON public.perfiles_por_columna TO authenticated;`);
    assert.match(rechazado(await aplicarArreglo(), "P0001", "la migracion dejo una vista con INSERT por columna"),
      /perfiles_por_columna/);
    await nadaAMedias();
  });
  await caso("migracion: se niega si una regla se dispara con un privilegio de columna, de INSERT o de UPDATE", async () => {
    await revertir();
    await db.exec(`CREATE TABLE public.buzon_por_columna (id uuid, email text);
      REVOKE ALL ON public.buzon_por_columna FROM anon, authenticated;
      GRANT INSERT (id, email) ON public.buzon_por_columna TO anon;
      CREATE RULE buzon_por_columna_a_perfiles AS ON INSERT TO public.buzon_por_columna
        DO INSTEAD INSERT INTO public.profiles (id, email) VALUES (NEW.id, NEW.email);
      CREATE TABLE public.ajustes_por_columna (id uuid, email text);
      REVOKE ALL ON public.ajustes_por_columna FROM anon, authenticated;
      GRANT UPDATE (email) ON public.ajustes_por_columna TO authenticated;
      CREATE RULE ajustes_a_perfiles AS ON UPDATE TO public.ajustes_por_columna
        DO ALSO INSERT INTO public.profiles (id, email) VALUES (NEW.id, NEW.email);`);
    const mensaje = rechazado(await aplicarArreglo(), "P0001", "la migracion dejo reglas que se disparan por columna");
    assert.match(mensaje, /buzon_por_columna_a_perfiles/);
    assert.match(mensaje, /ajustes_a_perfiles/);
    await nadaAMedias();
  });
  await caso("migracion: no la frenan una vista invoker, una no actualizable o que el cliente no escribe, una regla que no dispara ni una politica restrictiva; por la invoker X ya no crea su fila", async () => {
    await revertir();
    await db.exec(`CREATE VIEW public.perfiles_invoker WITH (security_invoker = true) AS SELECT id, email FROM public.profiles;
      CREATE VIEW public.perfiles_conteo AS SELECT count(*) AS n FROM public.profiles;
      CREATE VIEW public.perfiles_solo_lectura AS SELECT id, email FROM public.profiles;
      REVOKE INSERT, UPDATE, DELETE ON public.perfiles_solo_lectura FROM anon, authenticated;
      CREATE TABLE public.buzon_cerrado (id uuid, email text);
      REVOKE ALL ON public.buzon_cerrado FROM anon, authenticated;
      CREATE RULE buzon_cerrado_a_perfiles AS ON INSERT TO public.buzon_cerrado
        DO INSTEAD INSERT INTO public.profiles (id, email) VALUES (NEW.id, NEW.email);
      CREATE RULE buzon_cerrado_al_borrar AS ON DELETE TO public.buzon_cerrado
        DO ALSO INSERT INTO public.profiles (id, email) VALUES (OLD.id, OLD.email);
      CREATE POLICY "solo restringe" ON public.profiles AS RESTRICTIVE FOR INSERT TO authenticated
        WITH CHECK (false);`);
    const aplicada = await aplicarArreglo();
    if (!aplicada.ok) throw new Error(`la migracion se nego: ${aplicada.code} ${aplicada.message}`);
    sinPermiso(await como(X, `INSERT INTO public.perfiles_invoker (id, email)
      VALUES ('${X}', 'x@example.test') RETURNING id`), "X creo su fila por la vista invoker");
  });
  await caso("contexto: una vista sin security_invoker creada DESPUES reabriria la puerta; la fila 25 la ve", async () => {
    // Por eso la revision se vuelve a correr despues de aplicar, y cada vez
    // que alguien cree una vista sobre profiles desde el panel.
    requerir(arreglo, ARREGLO);
    await db.exec("CREATE VIEW public.perfiles_puerta AS SELECT id, email, nombre FROM public.profiles;");
    aceptado(await como(X, `INSERT INTO public.perfiles_puerta (id, email, nombre)
      VALUES ('${X}', 'x@example.test', 'Persona X') RETURNING id`), "X crea su fila por la vista");
    assert.equal((await revisar()).fila(25), "vista public.perfiles_puerta (INSERT, UPDATE, DELETE)");
  });
  await caso("revision: tras la migracion ve el INSERT cerrado, sin politica de INSERT y el alta intacta", async () => {
    requerir(arreglo, ARREGLO);
    await db.exec("SET TRANSACTION READ ONLY");
    const { fila } = await revisar();
    assert.equal(fila(2), "si");
    assert.equal(fila(4), "no / 0");
    assert.equal(fila(5), "(ninguna)");
    assert.equal(fila(6), "no");
    assert.equal(fila(7), "no / no");
    assert.equal(fila(8), "(nadie)");
    assert.equal(fila(9), "si");
    assert.equal(fila(10), "(no existe)");
    assert.equal(fila(11), "(ninguna)");
    assert.equal(fila(12), "Anyone can view profiles (SELECT), Users can update own profile (UPDATE)");
    assert.equal(fila(15), "20260714000001 / si / postgres / si");
    assert.equal(fila(24), OTROS_DE_TABLA);
    assert.equal(fila(25), "(ninguno)");
  });
  await caso("revision: tras la migracion ve un INSERT que authenticated hereda de otro rol", async () => {
    requerir(arreglo, ARREGLO);
    await db.exec(`CREATE ROLE puerta_trasera NOLOGIN; GRANT INSERT ON public.profiles TO puerta_trasera;
      GRANT puerta_trasera TO authenticated;`);
    const { fila } = await revisar();
    assert.equal(fila(6), "SI");
    assert.match(fila(4), /^SI \/ \d+$/);
    assert.equal(fila(8), "(nadie)");
  });
  await caso("idempotencia: aplicar la migracion otra vez no cambia nada", async () => {
    await db.exec(requerir(arreglo, ARREGLO));
    const otraVez = diferencias(con, await estado());
    assert.deepEqual(otraVez, [], `la segunda aplicacion cambio algo:\n${otraVez.join("\n")}`);
  });
  await caso("reversion: deja profiles como antes, X vuelve a poder crear su fila y la migracion se reaplica igual", async () => {
    await revertir();
    const tras = diferencias(antes, await estado());
    assert.deepEqual(tras, [], `la reversion no deja todo como estaba:\n${tras.join("\n")}`);
    aceptado(await xInserta({ nombre: "'Persona X'" }), "tras revertir, X crea su fila como antes");
    await db.query("DELETE FROM public.profiles WHERE id = $1", [X]);
    await db.exec(requerir(arreglo, ARREGLO));
    const reaplicada = diferencias(con, await estado());
    assert.deepEqual(reaplicada, [], `reaplicar tras revertir no da lo mismo:\n${reaplicada.join("\n")}`);
  });
}

async function main() {
  await montarBase();
  await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);");
  for (const version of aplicadas) {
    await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1) ON CONFLICT DO NOTHING", [version]);
  }

  // La revision va primero: describe el estado de hoy, con el hueco abierto.
  await casosDeRevision();

  const arreglo = process.env.SIN_ARREGLO ? null : await leerSiExiste(migrationPath(ARREGLO));
  const reversion = process.env.SIN_ARREGLO ? null : await leerSiExiste(path.join(root, REVERSION));
  const antes = await estado();
  let con = antes;
  if (arreglo) {
    // Como scripts/apply-migration.mjs: el archivo entero en una transaccion.
    await db.exec(`BEGIN;\n${arreglo}\n;COMMIT;`);
    await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1)", [ARREGLO.slice(0, 14)]);
    con = await estado();
  } else {
    console.log(`\n(sin ${ARREGLO}: los casos del hueco y de la migracion deben salir en rojo)\n`);
  }
  await casosDelHueco();
  await casosDeControl();
  await casosDeLaMigracion(arreglo, reversion, antes, con);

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
