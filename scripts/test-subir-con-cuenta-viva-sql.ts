// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231004100_subir_archivos_con_cuenta_viva: solo sube archivos quien tiene su cuenta. Una sesion dura hasta
// una hora mas que la cuenta, y lo que delete-account ya barrio no se vuelve a llenar. Las reglas de cada bucket siguen mandando.
//
//   pnpm exec tsx scripts/test-subir-con-cuenta-viva-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const NOMBRE = "20261231004100_subir_archivos_con_cuenta_viva";
const leer = (archivo: string) => readFile(path.join(root, archivo), "utf8");
const REGLA = "subir_con_cuenta_viva";
const ANA = "11111111-1111-4111-8111-111111111111";
const BETO = "22222222-2222-4222-8222-222222222222";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

const ESQUEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE SCHEMA vicino_private; CREATE SCHEMA supabase_migrations;
  GRANT USAGE ON SCHEMA auth, storage, vicino_private TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA vicino_private GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('prueba.uid', true), '')::uuid $$;
  CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
  -- Sin permiso de lectura para nadie: la regla no puede depender de lo que cada quien ve de un perfil.
  CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_hidden boolean NOT NULL DEFAULT false);
  ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
  CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
  GRANT ALL ON storage.objects TO anon, authenticated, service_role;
  CREATE POLICY "avatar_upload" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'avatars' AND split_part(name, '/', 1) = auth.uid()::text);
  CREATE POLICY "leer" ON storage.objects FOR SELECT TO authenticated USING (true);
  INSERT INTO public.profiles (id, is_hidden) VALUES ('${ANA}', false), ('${BETO}', true);
`;

async function main() {
  const db = new PGlite();
  await db.exec(ESQUEMA);
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const aplicar = () => db.exec(`BEGIN; ${migracion}\nCOMMIT;`);

  const sube = async (quien: string | null, ruta: string, rol = "authenticated", bucket = "avatars") => {
    await db.exec(`SET ROLE ${rol}; SELECT set_config('prueba.uid', '${quien ?? ""}', false);`);
    try {
      await db.query("INSERT INTO storage.objects (bucket_id, name) VALUES ($1, $2)", [bucket, ruta]);
      return true;
    } catch (e) {
      assert.equal((e as { code?: string }).code, "42501");
      assert.match(String(e), /row-level security/);
      return false;
    } finally {
      await db.exec("RESET ROLE");
    }
  };
  const seVa = (quien: string) => db.query("DELETE FROM public.profiles WHERE id = $1", [quien]);
  const vuelve = (quien: string) => db.query("INSERT INTO public.profiles (id) VALUES ($1)", [quien]);

  await check("se aplica dos veces y queda una sola regla", async () => {
    await aplicar();
    await aplicar();
    const r = await db.query("SELECT permissive, roles::text, cmd FROM pg_policies WHERE schemaname = 'storage' AND policyname = $1", [REGLA]);
    assert.deepEqual(r.rows, [{ permissive: "RESTRICTIVE", roles: "{authenticated}", cmd: "INSERT" }]);
  });

  await check("con su cuenta se sube igual que antes, tambien si esta oculta", async () => {
    assert.equal(await sube(ANA, `${ANA}/a.jpg`), true);
    assert.equal(await sube(BETO, `${BETO}/a.jpg`), true);
  });

  await check("no abre nada: la carpeta ajena, otro bucket y quien no tiene sesion siguen fuera", async () => {
    assert.equal(await sube(ANA, `${BETO}/a.jpg`), false);
    assert.equal(await sube(ANA, `${ANA}/a.jpg`, "authenticated", "otro"), false);
    assert.equal(await sube(null, `${ANA}/a.jpg`, "anon"), false);
  });

  await check("sin su cuenta ya no se sube nada, y leer sigue igual", async () => {
    await seVa(ANA);
    assert.equal(await sube(ANA, `${ANA}/tarde.jpg`), false);
    await db.exec(`SET ROLE authenticated; SELECT set_config('prueba.uid', '${ANA}', false);`);
    const r = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM storage.objects");
    await db.exec("RESET ROLE");
    assert.equal(r.rows[0]?.n, 2);
    await vuelve(ANA);
    assert.equal(await sube(ANA, `${ANA}/otra.jpg`), true);
  });

  await check("el servidor sube lo suyo sin cuenta (el proceso de video)", async () => {
    assert.equal(await sube(null, `${ANA}/processed/v.mp4`, "service_role", "product-media"), true);
  });

  await check("la funcion solo la usa quien sube, y no depende de su search_path", async () => {
    const r = await db.query<{ rol: string; puede: boolean }>(
      "SELECT r AS rol, has_function_privilege(r, 'vicino_private.mi_cuenta_existe()', 'EXECUTE') AS puede FROM unnest(ARRAY['anon','authenticated','service_role']) r");
    assert.deepEqual(Object.fromEntries(r.rows.map((f) => [f.rol, f.puede])), { anon: false, authenticated: true, service_role: false });
    const f = await db.query("SELECT prosecdef, proconfig FROM pg_proc WHERE oid = 'vicino_private.mi_cuenta_existe()'::regprocedure");
    assert.deepEqual(f.rows, [{ prosecdef: true, proconfig: ['search_path=""'] }]);
  });

  await check("la reversion quita la regla y su renglon, se repite, y se puede volver a aplicar", async () => {
    await db.query("INSERT INTO supabase_migrations.schema_migrations VALUES ($1), ('otra')", [NOMBRE.slice(0, 14)]);
    await db.exec(reversion);
    await db.exec(reversion);
    const r = await db.query("SELECT version FROM supabase_migrations.schema_migrations");
    assert.deepEqual(r.rows, [{ version: "otra" }]);
    await seVa(ANA);
    assert.equal(await sube(ANA, `${ANA}/sin-regla.jpg`), true, "sin la regla, sube");
    await aplicar();
    assert.equal(await sube(ANA, `${ANA}/con-regla.jpg`), false);
  });

  await db.close();
  console.log(`\n${checks} comprobaciones en verde`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
