// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261225000200_fotos_de_resenas_solo_en_su_carpeta sobre las dos formas que tiene review-media:
// la del repo (cualquier sesión sube donde quiera, nadie borra) y la de producción. Al final, las dos iguales.
//
//   pnpm exec tsx scripts/test-fotos-de-resenas-en-su-carpeta-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = (archivo: string) => readFile(path.join(root, archivo), "utf8");
const NOMBRE = "20261225000200_fotos_de_resenas_solo_en_su_carpeta";
const ana = "00000000-0000-4000-8000-0000000000a1";
const beto = "00000000-0000-4000-8000-0000000000b2";

type Db = InstanceType<typeof PGlite>;

const BASE = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE SCHEMA auth;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
    AS $$SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
  CREATE SCHEMA supabase_migrations;
  CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
  CREATE SCHEMA storage;
  GRANT USAGE ON SCHEMA storage TO anon, authenticated;
  CREATE TABLE storage.objects (bucket_id text NOT NULL, name text NOT NULL, UNIQUE (bucket_id, name));
  -- Como en Supabase: los roles tienen la tabla entera y RLS decide.
  GRANT ALL ON storage.objects TO anon, authenticated;
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
  CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql
    AS $$SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]$$;
  CREATE POLICY "Owner read review media" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'review-media' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
  -- El control: otras cubetas, que la migración no toca. La segunda está así en producción.
  CREATE POLICY avatar_upload ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'avatars' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
  CREATE POLICY "community media: borrar lo mio" ON storage.objects FOR DELETE TO authenticated USING (false);
`;

const FORMAS = {
  repo: `CREATE POLICY "Authenticated upload review media" ON storage.objects FOR INSERT TO authenticated
           WITH CHECK (bucket_id = 'review-media' AND (SELECT auth.uid()) IS NOT NULL);`,
  "producción": `
    CREATE POLICY "Owner upload review media" ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'review-media' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
    CREATE POLICY "Owner delete review media" ON storage.objects FOR DELETE TO authenticated
      USING (bucket_id = 'review-media' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);`,
};

async function como<T>(db: Db, persona: string | null, hacer: () => Promise<T>): Promise<T> {
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [persona ?? ""]);
  await db.exec(`SET ROLE ${persona ? "authenticated" : "anon"}`);
  try {
    return await hacer();
  } finally {
    await db.exec("RESET ROLE");
  }
}

/** Como la API de Storage: INSERT ... RETURNING al subir y DELETE ... RETURNING en remove(). */
const subir = (db: Db, ruta: string) =>
  db.query("INSERT INTO storage.objects (bucket_id, name) VALUES ('review-media', $1) RETURNING name", [ruta]);
const retirar = async (db: Db, ruta: string) =>
  (await db.query("DELETE FROM storage.objects WHERE bucket_id = 'review-media' AND name = $1 RETURNING name", [ruta])).rows.length;
const quedan = async (db: Db) =>
  (await db.query<{ name: string }>("SELECT name FROM storage.objects ORDER BY name")).rows.map(({ name }) => name);
const politicas = async (db: Db) =>
  (await db.query("SELECT policyname, cmd, permissive, roles::text, qual, with_check FROM pg_policies ORDER BY policyname")).rows;

const negado = (error: { code?: string }) => error.code === "42501";
let revisados = 0;
const bien = (nombre: string) => { revisados += 1; console.log(`PASS ${nombre}`); };

async function main() {
  const migracion = await leer(`supabase/migrations/${NOMBRE}.sql`);
  const reversion = await leer(`docs/rollback/${NOMBRE}_rollback.sql`);
  const finales: unknown[] = [];

  for (const [forma, crear] of Object.entries(FORMAS)) {
    const db = new PGlite();
    try {
      await db.exec(BASE + crear);
      const antes = await politicas(db);
      if (forma === "repo") {
        await como(db, ana, () => subir(db, `${ana}/venta/1.jpg`));
        assert.equal(await como(db, ana, () => retirar(db, `${ana}/venta/1.jpg`)), 0);
        await db.exec("DELETE FROM storage.objects");
        bien("repo: antes, retirar una foto propia no borraba nada");
      }

      await db.exec(migracion);
      await db.exec(migracion);
      if (forma === "producción") {
        assert.deepEqual(await politicas(db), antes);
        bien("producción: las políticas quedan idénticas");
      }

      await como(db, ana, () => subir(db, `${ana}/venta/1.jpg`));
      await assert.rejects(como(db, beto, () => subir(db, `${ana}/venta/2.jpg`)), negado);
      await assert.rejects(como(db, null, () => subir(db, `${ana}/venta/3.jpg`)), negado);
      assert.equal(await como(db, beto, () => retirar(db, `${ana}/venta/1.jpg`)), 0);
      assert.equal(await como(db, null, () => retirar(db, `${ana}/venta/1.jpg`)), 0);
      assert.deepEqual(await quedan(db), [`${ana}/venta/1.jpg`]);
      assert.equal(await como(db, ana, () => retirar(db, `${ana}/venta/1.jpg`)), 1);
      assert.deepEqual(await quedan(db), []);
      bien(`${forma}: cada quien sube y retira solo lo de su carpeta`);

      for (const sobra of [
        `CREATE POLICY sobra ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'review-media')`,
        `CREATE POLICY sobra ON storage.objects FOR DELETE USING (true)`,
        `CREATE POLICY sobra ON storage.objects FOR ALL TO authenticated USING (true) WITH CHECK (true)`,
      ]) {
        await db.exec(sobra);
        await assert.rejects(db.exec(`BEGIN; ${migracion}`), /otra política alcanza review-media: sobra/, sobra);
        await db.exec("ROLLBACK; DROP POLICY sobra ON storage.objects;");
      }
      bien(`${forma}: la migración se detiene si otra política abre la cubeta`);

      finales.push(await politicas(db));
      await db.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261225000200')`);
      await db.exec(reversion);
      assert.deepEqual(await politicas(db), finales.at(-1));
      assert.equal((await db.query("SELECT 1 FROM supabase_migrations.schema_migrations")).rows.length, 0);
      bien(`${forma}: la reversión quita la fila del historial y no reabre la subida`);
    } finally {
      await db.close();
    }
  }
  assert.deepEqual(finales[0], finales[1]);
  bien("las dos formas terminan iguales");
  console.log(`\n${revisados} comprobaciones en verde`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
