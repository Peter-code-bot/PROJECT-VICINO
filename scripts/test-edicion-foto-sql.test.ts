import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const ana = "00000000-0000-4000-8000-000000000001";
const ben = "00000000-0000-4000-8000-000000000002";
const origin = "https://vicino-test.supabase.co";
const folder = "/storage/v1/object/public/avatars/";
const newName = "avatar-00000000-0000-4000-8000-000000000001.jpg";
const legacyName = "avatar-1796084237661.jpg";
const expected = `${origin}${folder}${ana}/${newName}`;
const historical = "https://photos.example.test/foto-historica.jpg";

test("la migración aplica la pertenencia de fotos e impide listar avatares de otras cuentas", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE SCHEMA storage;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
      $$ SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    CREATE FUNCTION storage.foldername(path text) RETURNS text[] LANGUAGE sql IMMUTABLE AS
      $$ SELECT regexp_split_to_array(regexp_replace(path, '/[^/]*$', ''), '/') $$;
    CREATE TABLE auth.users (id uuid, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, email text, nombre text, foto text);
    CREATE TABLE storage.buckets (id text PRIMARY KEY, public boolean);
    INSERT INTO storage.buckets VALUES ('avatars', true);
    CREATE TABLE storage.objects (bucket_id text, name text, owner_id text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE POLICY avatar_read ON storage.objects FOR SELECT USING (bucket_id = 'avatars');
    GRANT USAGE ON SCHEMA auth, storage TO authenticated, anon;
    GRANT SELECT ON storage.objects, public.profiles TO authenticated, anon;
    GRANT INSERT (id, foto), UPDATE (foto, nombre) ON public.profiles TO authenticated;
  `);
  const migration = await readFile(path.join(__dirname, "../supabase/migrations/20261225000300_editar_perfil_parcial.sql"), "utf8");
  const start = migration.indexOf("-- Avatares del perfil.");
  const lastStatement = "EXECUTE FUNCTION vicino_private.validar_foto_perfil();";
  const end = migration.indexOf(lastStatement, start);
  assert.ok(start >= 0 && end > start);
  await db.exec(migration.slice(start, end + lastStatement.length));
  await db.exec("CREATE TRIGGER create_profile AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user()");
  await db.query("INSERT INTO public.profiles (id, foto) VALUES ($1, $3), ($2, $3)", [ana, ben, historical]);
  await db.query("INSERT INTO storage.objects VALUES ('avatars', $1, $2), ('avatars', $3, $2), ('avatars', $4, $5)", [
    `${ana}/${newName}`, ana, `${ana}/${legacyName}`, `${ben}/${newName}`, ben,
  ]);

  async function asRole(role: "authenticated" | "anon", run: () => Promise<unknown>) {
    await db.exec(`BEGIN; SET LOCAL ROLE ${role};`);
    try {
      if (role === "authenticated") {
        await db.query("SELECT set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: ana, iss: `${origin}/auth/v1`, role }),
        ]);
      }
      return await run();
    } finally {
      await db.exec("ROLLBACK");
    }
  }

  await t.test("una edición de otro dato conserva la URL histórica", async () => {
    await asRole("authenticated", async () => {
      const { rows } = await db.query("UPDATE profiles SET nombre = 'Ana' WHERE id = $1 RETURNING foto", [ana]);
      assert.deepEqual(rows, [{ foto: historical }]);
    });
  });

  await t.test("valida el origen y exige un objeto existente de la cuenta, incluso con escritura directa", async () => {
    const write = (photo: string) => asRole("authenticated", async () => {
      const { rows } = await db.query("UPDATE profiles SET foto = $2 WHERE id = $1 RETURNING foto", [ana, photo]);
      assert.deepEqual(rows, [{ foto: photo }]);
    });
    await write(expected);
    await write(`${origin}${folder}${ana}/${legacyName}`);
    for (const invalid of [
      `${origin}${folder}${ben}/${newName}`,
      `${origin}${folder}${ana}/avatar-1111111111111.jpg`,
      `https://otro-proyecto.supabase.co${folder}${ana}/${newName}`,
    ]) {
      await assert.rejects(write(invalid), { code: "22023", detail: "foto" });
    }
    await db.query("UPDATE storage.objects SET owner_id = $2 WHERE name = $1", [`${ana}/${newName}`, ben]);
    await assert.rejects(write(expected), { code: "22023", detail: "foto" });
    await db.query("UPDATE storage.objects SET owner_id = $2 WHERE name = $1", [`${ana}/${newName}`, ana]);
  });

  await t.test("el listado requiere sesión y sólo ve los objetos propios", async () => {
    const anon = await asRole("anon", async () => (await db.query("SELECT name FROM storage.objects")).rows);
    assert.deepEqual(anon, []);
    const owned = await asRole("authenticated", async () => (await db.query("SELECT name FROM storage.objects ORDER BY name")).rows);
    assert.deepEqual(owned, [{ name: `${ana}/${newName}` }, { name: `${ana}/${legacyName}` }]);
    assert.deepEqual((await db.query("SELECT public FROM storage.buckets WHERE id = 'avatars'")).rows, [{ public: true }]);
  });

  await t.test("sólo el alta OAuth de Google precarga una foto de su CDN", async () => {
    const correo = "00000000-0000-4000-8000-000000000003";
    const google = "00000000-0000-4000-8000-000000000004";
    const googleFoto = "https://lh3.googleusercontent.com/a/perfil=s96-c";
    await assert.rejects(asRole("authenticated", () => db.query("INSERT INTO profiles (id, foto) VALUES ($1, $2)", [correo, historical])), {
      code: "42501",
    });
    await db.query("INSERT INTO auth.users VALUES ($1, '', $2, $3), ($4, '', $2, $5)", [
      correo, JSON.stringify({ avatar_url: googleFoto }), JSON.stringify({ provider: "email" }), google,
      JSON.stringify({ provider: "google" }),
    ]);
    assert.deepEqual((await db.query("SELECT foto FROM profiles WHERE id IN ($1, $2) ORDER BY id", [correo, google])).rows, [
      { foto: "" }, { foto: googleFoto },
    ]);
  });
});
