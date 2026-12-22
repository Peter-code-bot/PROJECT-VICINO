// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// El alta, los intereses y los avisos se leen con public.mi_perfil() y ya no de la tabla profiles (20261225000100).
// Corre sobre las migraciones reales del alta y de los avisos: la persona ve y guarda lo suyo igual que antes.
//
//   pnpm exec tsx scripts/test-alta-y-avisos-por-mi-perfil-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const CADENA = ["20260521000011_rpc_update_profile_and_pause.sql", "20260826250000_profiles_username_editable.sql",
  "20260826251000_rpc_set_username.sql", "20260905100000_onboarding_por_pasos.sql", "20260704000002_grant_select_has_seen_onboarding.sql",
  "20260714000002_onboarding_rpc_fail_loudly.sql", "20260903240000_registro_manual_activar_modo_vendedor.sql",
  "20260826380000_registro_y_aviso_de_cambios_legales.sql", "20260916180000_preferencias_de_notificaciones.sql",
  "20261010120000_onboarding_por_dato_y_usuario.sql", "20261011120000_confirmacion_cuenta_y_checkpoint.sql", "20261225000000_mi_perfil.sql"];
const MIGRACION = "supabase/migrations/20261225000100_alta_y_avisos_por_mi_perfil.sql";
const REVERSION = "docs/rollback/20261225000100_alta_y_avisos_por_mi_perfil_rollback.sql";

const COLUMNAS = ["alta_vendedor_paso", "has_seen_onboarding", "intereses", "notification_preferences", "onboarding_camino",
  "onboarding_paso", "onboarding_revision"];
const ANA = "00000000-0000-4000-8000-00000000000a";
const BETO = "00000000-0000-4000-8000-00000000000b";
const operacion = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Fila = Record<string, unknown>;
let db: PGlite;
let migracion: string;

const leer = async (ruta: string) => (await readFile(path.join(root, ruta), "utf8")).replaceAll("\r\n", "\n");
const sinTransaccion = (sql: string) => sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");

/** Corre una consulta como la app: con el rol de la API y la persona en el token. Lo que guarda se queda en el caso. */
async function como(persona: string | null, sql: string, valores: unknown[] = [], rol = "authenticated"): Promise<Fila[] | string> {
  await db.exec(`SAVEPOINT intento; SET LOCAL ROLE ${rol}; SELECT set_config('request.jwt.claims', '${persona ? JSON.stringify({ sub: persona }) : ""}', true);`);
  try {
    const { rows } = await db.query<Fila>(sql, valores);
    await db.exec("RESET ROLE; RELEASE SAVEPOINT intento");
    return rows;
  } catch (error) {
    await db.exec("ROLLBACK TO SAVEPOINT intento; RELEASE SAVEPOINT intento");
    return (error as { code: string }).code;
  }
}

/** Un caso en su propia transaccion, que se deshace al terminar. */
const caso = (nombre: string, correr: () => Promise<void>) => test(nombre, async () => {
  await db.exec("BEGIN");
  try {
    await correr();
  } finally {
    await db.exec("ROLLBACK");
  }
});

/** Lo que la persona ve de si misma. */
async function propio(persona: string): Promise<Fila> {
  const filas = await como(persona, "SELECT * FROM public.mi_perfil()");
  assert.ok(Array.isArray(filas) && filas.length === 1, String(filas));
  return filas[0]!;
}

/** Que columnas de profiles puede leer, crear y cambiar cada rol de la API. */
async function permisos(): Promise<string[]> {
  const { rows } = await db.query<{ permiso: string }>(`
    SELECT rol || ' ' || privilegio || ' ' || a.attname AS permiso
    FROM pg_attribute a, unnest(ARRAY['anon', 'authenticated', 'service_role']) rol, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) privilegio
    WHERE a.attrelid = 'public.profiles'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND has_column_privilege(rol, a.attrelid, a.attnum, privilegio) ORDER BY 1`);
  return rows.map((fila) => fila.permiso);
}

before(async () => {
  db = new PGlite();
  migracion = await leer(MIGRACION);
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- Como en Supabase: una funcion nueva nace abierta para los tres roles de la API.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    CREATE FUNCTION public.has_role(uuid, text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, user_id text UNIQUE, email text, telefono text, nombre text NOT NULL DEFAULT 'Vecino',
      bio text, foto text, ubicacion text, es_vendedor boolean DEFAULT false, has_seen_onboarding boolean DEFAULT false,
      seller_type text DEFAULT 'casual', categoria_negocio text, nombre_negocio text, descripcion_negocio text,
      metodos_pago_aceptados text, alta_vendedor_paso text, fcm_token text);
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    CREATE POLICY ver ON public.profiles FOR SELECT USING (true);
    CREATE POLICY cambiar ON public.profiles FOR UPDATE TO authenticated USING ((SELECT auth.uid()) = id) WITH CHECK ((SELECT auth.uid()) = id);
    GRANT SELECT (id, nombre, bio, foto, ubicacion, es_vendedor, seller_type, categoria_negocio, nombre_negocio, descripcion_negocio,
      metodos_pago_aceptados) ON public.profiles TO anon, authenticated;
    GRANT SELECT (alta_vendedor_paso) ON public.profiles TO authenticated;
    GRANT UPDATE (foto, fcm_token) ON public.profiles TO authenticated;
    GRANT ALL ON public.profiles TO service_role;
    CREATE TABLE public.categories (slug text PRIMARY KEY, activo boolean NOT NULL);
    INSERT INTO public.categories VALUES ('comida', true), ('hogar', true);
    CREATE TABLE public.products_services (creador_id uuid, estatus text);
  `);
  for (const nombre of CADENA) await db.exec(await leer(`supabase/migrations/${nombre}`));
  // De 20260826390000, solo la funcion del alta de vendedor.
  const avance = await leer("supabase/migrations/20260826390000_argumentos_opcionales_para_que_el_codegen_diga_la_verdad.sql");
  const inicio = avance.indexOf("CREATE OR REPLACE FUNCTION public.avanzar_alta_vendedor(");
  const marca = /\bAS\s+(\$\w*\$)/i.exec(avance.slice(inicio))![1]!;
  const cuerpo = avance.indexOf(marca, inicio);
  await db.exec(avance.slice(inicio, avance.indexOf(";", avance.indexOf(marca, cuerpo + marca.length)) + 1));
  await db.query("INSERT INTO public.profiles (id, user_id, nombre, email) VALUES ($1, 'U0000001', 'Ana', 'ana@example.invalid'), ($2, 'U0000002', 'Beto', 'beto@example.invalid')", [ANA, BETO]);
});

after(async () => {
  await db.close();
});

caso("la tabla ya no da esas columnas a la app, y la funcion da a cada quien las suyas", async () => {
  await db.query("UPDATE public.profiles SET intereses = '{pan}', notification_preferences = '{\"mensajes\": false}' WHERE id = $1", [ANA]);
  const antes = await propio(ANA);
  await db.exec(migracion);
  for (const columna of COLUMNAS) {
    for (const persona of [ANA, BETO]) {
      assert.equal(await como(persona, `SELECT ${columna} FROM public.profiles WHERE id = $1`, [ANA]), "42501", columna);
    }
    assert.equal(await como(ANA, `SELECT id FROM public.profiles WHERE ${columna} IS NOT NULL`), "42501", `filtrar por ${columna}`);
    assert.equal(await como(null, `SELECT ${columna} FROM public.profiles`, [], "anon"), "42501", `${columna} sin sesion`);
  }
  assert.deepEqual(await propio(ANA), antes);
  assert.deepEqual((await propio(ANA)).intereses, ["pan"]);
  assert.equal((await propio(BETO)).intereses, null);
  assert.deepEqual(await como(BETO, "SELECT nombre FROM public.profiles WHERE id = $1", [ANA]), [{ nombre: "Ana" }]);
});

caso("lo demas de profiles se lee y se escribe igual", async () => {
  const antes = await permisos();
  await db.exec(migracion);
  const ahora = await permisos();
  assert.deepEqual(antes.filter((permiso) => !ahora.includes(permiso)), COLUMNAS.map((columna) => `authenticated SELECT ${columna}`));
  assert.deepEqual(ahora.filter((permiso) => !antes.includes(permiso)), []);
  assert.deepEqual(await como(ANA, "UPDATE public.profiles SET foto = 'https://example.invalid/a.jpg' WHERE id = $1 RETURNING foto", [ANA]),
    [{ foto: "https://example.invalid/a.jpg" }]);
});

caso("la persona cambia sus avisos y los ve cambiados", async () => {
  await db.exec(migracion);
  assert.ok(Array.isArray(await como(ANA, "SELECT public.guardar_preferencias_notificaciones('{\"mensajes\": false}')")));
  assert.ok(Array.isArray(await como(ANA, "SELECT public.guardar_preferencias_notificaciones('{\"ventas\": true}')")));
  assert.deepEqual((await propio(ANA)).notification_preferences, { mensajes: false, ventas: true });
  assert.deepEqual((await propio(BETO)).notification_preferences, {});
});

caso("el registro avanza, se guarda y termina", async () => {
  await db.exec(migracion);
  const paso = async (n: number, desde: string, hacia: string, campos: object) => {
    const { onboarding_revision: revision } = await propio(ANA);
    const filas = await como(ANA, "SELECT public.guardar_checkpoint_onboarding_v3($1, $2, $3, $4, 'explorar', $5)",
      [operacion(n), revision, desde, hacia, JSON.stringify(campos)]);
    assert.ok(Array.isArray(filas), `${desde}: ${String(filas)}`);
  };
  assert.ok(Array.isArray(await como(ANA, "SELECT public.confirmar_documentos_cuenta('1.1', '2.2', true, true)")));
  await paso(1, "usuario", "nombre", { username: "ana_prueba" });
  await paso(2, "nombre", "descripcion", { nombre: "Ana Prueba" });
  await paso(3, "intereses", "ubicacion", { intereses: ["comida"] });
  const aMedias = await propio(ANA);
  assert.deepEqual([aMedias.username, aMedias.nombre, aMedias.intereses, aMedias.onboarding_camino, aMedias.has_seen_onboarding],
    ["ana_prueba", "Ana Prueba", ["comida"], "explorar", false]);
  assert.equal(aMedias.onboarding_paso, "ubicacion");
  const fin = await como(ANA, "SELECT public.finalizar_onboarding_v3($1, $2, 'explorar')", [operacion(4), aMedias.onboarding_revision]);
  assert.ok(Array.isArray(fin), String(fin));
  assert.equal((await propio(ANA)).has_seen_onboarding, true);
});

caso("el alta de vendedor avanza y se retoma donde se quedo", async () => {
  await db.query("UPDATE public.profiles SET has_seen_onboarding = true WHERE id = $1", [ANA]);
  await db.exec(migracion);
  assert.ok(Array.isArray(await como(ANA, "SELECT public.confirmar_documentos_cuenta('1.1', '2.2', true, true)")));
  const activar = await como(ANA, "SELECT public.activar_modo_vendedor(p_categoria_negocio => 'comida', p_seller_type => 'business', p_nombre_negocio => 'Pan de Ana')");
  assert.ok(Array.isArray(activar), String(activar));
  const { es_vendedor, alta_vendedor_paso: paso, nombre_negocio } = await propio(ANA);
  assert.deepEqual([es_vendedor, nombre_negocio], [true, "Pan de Ana"]);
  const [avance] = (await como(ANA, "SELECT public.avanzar_alta_vendedor() AS paso")) as Fila[];
  assert.equal((await propio(ANA)).alta_vendedor_paso, avance!.paso);
  assert.notEqual(avance!.paso, paso ?? "sin paso");
});

caso("se puede repetir, y la reversion deja todo como estaba", async () => {
  const antes = await permisos();
  await db.exec(migracion);
  await db.exec(migracion);
  await db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261225000000', 'mi_perfil'), ('20261225000100', 'alta_y_avisos_por_mi_perfil')");
  await db.exec(sinTransaccion(await leer(REVERSION)));
  assert.deepEqual(await permisos(), antes);
  assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "20261225000000" }]);
});

const NEGATIVAS: Array<[string, string, RegExp]> = [
  ["falta la funcion", "ALTER FUNCTION public.mi_perfil() RENAME TO otra", /falta public\.mi_perfil/],
  ["el permiso viene de la tabla entera", "GRANT SELECT ON public.profiles TO authenticated", /por otro lado: authenticated lee has_seen_onboarding, .*authenticated lee onboarding_revision$/],
  ["el permiso viene de PUBLIC", "GRANT SELECT (intereses) ON public.profiles TO PUBLIC", /anon lee intereses, authenticated lee intereses/],
  ["el permiso viene de otro rol", "CREATE ROLE equipo; GRANT equipo TO authenticated; GRANT SELECT (onboarding_paso) ON public.profiles TO equipo", /authenticated lee onboarding_paso/],
  ["una politica usa una de esas columnas", "CREATE POLICY nueva ON public.products_services FOR SELECT USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = creador_id AND p.has_seen_onboarding))", /todavía usan estas columnas: policy nueva/],
  ["una vista usa una de esas columnas", "CREATE VIEW public.vecinos AS SELECT id, intereses FROM public.profiles", /todavía usan estas columnas: rule/],
];
for (const [motivo, preparar, mensaje] of NEGATIVAS) {
  caso(`se niega y no cambia nada si ${motivo}`, async () => {
    await db.exec(preparar);
    const antes = await permisos();
    await db.exec("SAVEPOINT aplicar");
    await assert.rejects(db.exec(migracion), mensaje);
    await db.exec("ROLLBACK TO SAVEPOINT aplicar");
    assert.deepEqual(await permisos(), antes);
  });
}
