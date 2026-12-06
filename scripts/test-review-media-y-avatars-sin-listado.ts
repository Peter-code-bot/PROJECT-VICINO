// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261206234500_review_media_y_avatars_sin_listado: los buckets
// review-media y avatars dejan de listarse sin sesion. "Public read review
// media" era FOR SELECT sin TO y "avatar_read" FOR SELECT TO public, o sea
// tambien para anon: con la clave publica se listaba cada bucket entero, una
// carpeta por usuario con su id.
//
// Las fotos no pasan por aqui: los dos buckets son publicos y Storage las sirve
// por su URL publica sin mirar RLS (comprobado en staging el 6-dic-2026 con un
// bucket publico sin ninguna lectura para anon: la URL publica dio 200).
//
// Las policies de los dos buckets se crean como estan en produccion (leidas el
// 6-dic-2026, solo lectura). La base del repo difiere en review-media: su
// INSERT solo pide sesion y no tiene DELETE. El ultimo check corre la
// migracion tambien sobre esa forma.
//
//   pnpm exec tsx scripts/test-review-media-y-avatars-sin-listado.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const ARCHIVO = "supabase/migrations/20261206234500_review_media_y_avatars_sin_listado.sql";
const REVERSION = "docs/rollback/20261206234500_review_media_y_avatars_sin_listado_rollback.sql";
const ana = "00000000-0000-4000-8000-0000000000a1";
const beto = "00000000-0000-4000-8000-0000000000b2";
const ventaAna = "00000000-0000-4000-8000-0000000000c3";
const ventaBeto = "00000000-0000-4000-8000-0000000000d4";
const ventaVieja = "00000000-0000-4000-8000-0000000000e5";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

const BASE = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE SCHEMA auth;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
    AS $$SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;

  CREATE SCHEMA storage;
  GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
  CREATE TABLE storage.objects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    bucket_id text NOT NULL,
    name text NOT NULL,
    owner uuid,
    UNIQUE (bucket_id, name)
  );
  -- Como en Supabase: los tres roles tienen la tabla entera y RLS decide.
  GRANT ALL ON storage.objects TO anon, authenticated, service_role;
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

  -- La de Supabase, tal cual.
  CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE plpgsql AS $function$
  DECLARE
    _parts text[];
  BEGIN
    SELECT string_to_array(name, '/') INTO _parts;
    RETURN _parts[1:array_length(_parts, 1) - 1];
  END
  $function$;

  -- avatars, como en produccion y en el repo.
  CREATE POLICY avatar_read ON storage.objects
    FOR SELECT TO public USING (bucket_id = 'avatars');
  CREATE POLICY avatar_upload ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'avatars' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
  CREATE POLICY avatar_update ON storage.objects
    FOR UPDATE TO authenticated
    USING (bucket_id = 'avatars' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
  CREATE POLICY avatar_delete ON storage.objects
    FOR DELETE TO authenticated
    USING (bucket_id = 'avatars' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

  CREATE POLICY "Public read review media" ON storage.objects
    FOR SELECT USING (bucket_id = 'review-media');

  -- Las restrictivas de produccion, que aplican a todo storage.objects.
  CREATE POLICY media_processed_service_insert ON storage.objects AS RESTRICTIVE
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id <> 'product-media' OR coalesce((storage.foldername(name))[2], '') <> 'processed');
  CREATE POLICY media_processed_service_update ON storage.objects AS RESTRICTIVE
    FOR UPDATE TO authenticated
    USING (bucket_id <> 'product-media' OR coalesce((storage.foldername(name))[2], '') <> 'processed')
    WITH CHECK (bucket_id <> 'product-media' OR coalesce((storage.foldername(name))[2], '') <> 'processed');

  -- El control: product-media, que esta migracion no toca.
  CREATE POLICY "Public read for product media" ON storage.objects
    FOR SELECT USING (bucket_id = 'product-media');

  INSERT INTO storage.objects (bucket_id, name, owner) VALUES
    ('avatars', '${ana}/avatar-1.jpg', '${ana}'),
    ('avatars', '${beto}/avatar-1.jpg', '${beto}'),
    ('review-media', '${ana}/${ventaAna}/1.jpg', '${ana}'),
    ('review-media', '${beto}/${ventaBeto}/1.jpg', '${beto}'),
    -- Formato viejo, {venta}/...: queda uno asi en produccion.
    ('review-media', '${ventaVieja}/vieja.jpg', '${beto}'),
    ('product-media', '${beto}/foto.jpg', '${beto}');
`;

// review-media como en produccion: subir y borrar, solo en la carpeta propia.
const REVIEW_MEDIA_PRODUCCION = `
  CREATE POLICY "Owner upload review media" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'review-media' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
  CREATE POLICY "Owner delete review media" ON storage.objects
    FOR DELETE TO authenticated
    USING (bucket_id = 'review-media' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
`;

// review-media como en el repo (20260320000017 y 20260602000001).
const REVIEW_MEDIA_REPO = `
  CREATE POLICY "Authenticated upload review media" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'review-media' AND (SELECT auth.uid()) IS NOT NULL);
`;

const TODO_AVATARS = [`${ana}/avatar-1.jpg`, `${beto}/avatar-1.jpg`].sort();
const TODO_REVIEW_MEDIA = [
  `${ana}/${ventaAna}/1.jpg`,
  `${beto}/${ventaBeto}/1.jpg`,
  `${ventaVieja}/vieja.jpg`,
].sort();

type Db = InstanceType<typeof PGlite>;

/** Corre `fn` con la clave publica y sin sesion, como lo haria Storage. */
async function sinSesion<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  await db.exec("SET ROLE anon");
  try {
    return await fn();
  } finally {
    await db.exec("RESET ROLE");
  }
}

/** Corre `fn` como `authenticated` con la sesion de `sub`. */
async function conSesion<T>(db: Db, sub: string, fn: () => Promise<T>): Promise<T> {
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [sub]);
  await db.exec("SET ROLE authenticated");
  try {
    return await fn();
  } finally {
    await db.exec("RESET ROLE");
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  }
}

async function visibles(db: Db, bucket: string): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    "SELECT name FROM storage.objects WHERE bucket_id = $1 ORDER BY name",
    [bucket],
  );
  return rows.map((fila) => fila.name);
}

async function existe(db: Db, bucket: string, nombre: string): Promise<boolean> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = $1 AND name = $2",
    [bucket, nombre],
  );
  return rows[0]?.n === 1;
}

/** Lo que la API de Storage hace al subir: INSERT ... RETURNING. */
function subir(db: Db, bucket: string, nombre: string, owner: string) {
  return db.query<{ name: string }>(
    "INSERT INTO storage.objects (bucket_id, name, owner) VALUES ($1, $2, $3) RETURNING name",
    [bucket, nombre, owner],
  );
}

/** Lo que hace al subir con upsert, como el avatar: INSERT ... ON CONFLICT DO UPDATE. */
function subirConUpsert(db: Db, bucket: string, nombre: string, owner: string) {
  return db.query<{ name: string }>(
    `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ($1, $2, $3)
     ON CONFLICT (bucket_id, name) DO UPDATE SET owner = EXCLUDED.owner
     RETURNING name`,
    [bucket, nombre, owner],
  );
}

/** Lo que hace remove(): DELETE ... RETURNING. */
function borrar(db: Db, bucket: string, nombre: string) {
  return db.query<{ name: string }>(
    "DELETE FROM storage.objects WHERE bucket_id = $1 AND name = $2 RETURNING name",
    [bucket, nombre],
  );
}

async function contratoDespues(db: Db) {
  assert.deepEqual(await sinSesion(db, () => visibles(db, "avatars")), [], "avatars sin sesion");
  assert.deepEqual(await sinSesion(db, () => visibles(db, "review-media")), [], "review-media sin sesion");
  assert.deepEqual(
    await conSesion(db, ana, () => visibles(db, "avatars")),
    [`${ana}/avatar-1.jpg`],
    "ana ve solo su avatar",
  );
  assert.deepEqual(
    await conSesion(db, ana, () => visibles(db, "review-media")),
    [`${ana}/${ventaAna}/1.jpg`],
    "ana ve solo sus fotos de resena",
  );
  assert.deepEqual(
    await conSesion(db, beto, () => visibles(db, "avatars")),
    [`${beto}/avatar-1.jpg`],
    "beto ve solo su avatar",
  );
  assert.deepEqual(
    await conSesion(db, beto, () => visibles(db, "review-media")),
    [`${beto}/${ventaBeto}/1.jpg`],
    "beto ve solo su carpeta; la del formato viejo no esta en ella",
  );
}

const esPermisoNegado = (error: { code?: string }) => error.code === "42501";
const esVerificacion = (error: { code?: string }) => error.code === "P0001";

async function main() {
  const migracion = await readFile(path.join(root, ARCHIVO), "utf8");
  const reversion = await readFile(path.join(root, REVERSION), "utf8");
  const verificacion = migracion.match(/DO \$verify\$[\s\S]*?\$verify\$;/)?.[0];

  const db = new PGlite();
  try {
    await db.exec(BASE + REVIEW_MEDIA_PRODUCCION);

    await check("antes de la migracion, sin sesion se listaban avatars y review-media enteros", async () => {
      assert.deepEqual(await sinSesion(db, () => visibles(db, "avatars")), TODO_AVATARS);
      assert.deepEqual(await sinSesion(db, () => visibles(db, "review-media")), TODO_REVIEW_MEDIA);
      assert.deepEqual(
        await conSesion(db, beto, () => visibles(db, "avatars")),
        TODO_AVATARS,
        "y con cualquier sesion, tambien las carpetas ajenas",
      );
    });

    await db.exec(migracion);

    await check("sin sesion ya no se ve ninguna fila de avatars ni de review-media", async () => {
      assert.deepEqual(await sinSesion(db, () => visibles(db, "avatars")), []);
      assert.deepEqual(await sinSesion(db, () => visibles(db, "review-media")), []);
    });

    await check("con sesion solo se ve la carpeta propia", async () => {
      await contratoDespues(db);
    });

    await check("product-media no cambia: se sigue leyendo sin sesion", async () => {
      assert.deepEqual(await sinSesion(db, () => visibles(db, "product-media")), [`${beto}/foto.jpg`]);
    });

    await check("el avatar se sube con upsert a la carpeta propia, tambien sobre uno que ya existe", async () => {
      const nuevo = `${ana}/avatar-2.jpg`;
      const primera = await conSesion(db, ana, () => subirConUpsert(db, "avatars", nuevo, ana));
      assert.deepEqual(primera.rows.map((fila) => fila.name), [nuevo]);
      const encima = await conSesion(db, ana, () => subirConUpsert(db, "avatars", nuevo, ana));
      assert.deepEqual(encima.rows.map((fila) => fila.name), [nuevo], "el reintento sobre el mismo path");
      assert.equal(await existe(db, "avatars", nuevo), true);
    });

    await check("la foto de resena se sube a <uid>/<venta>/ y remove() la retira", async () => {
      const nombre = `${ana}/${ventaAna}/2.jpg`;
      const subida = await conSesion(db, ana, () => subir(db, "review-media", nombre, ana));
      assert.deepEqual(subida.rows.map((fila) => fila.name), [nombre]);
      const retirada = await conSesion(db, ana, () => borrar(db, "review-media", nombre));
      assert.deepEqual(retirada.rows.map((fila) => fila.name), [nombre]);
      assert.equal(await existe(db, "review-media", nombre), false);
    });

    await check("nadie sube a la carpeta de otro", async () => {
      await assert.rejects(
        () => conSesion(db, beto, () => subir(db, "avatars", `${ana}/intruso.jpg`, beto)),
        esPermisoNegado,
      );
      await assert.rejects(
        () => conSesion(db, beto, () => subirConUpsert(db, "avatars", `${ana}/avatar-1.jpg`, beto)),
        esPermisoNegado,
        "ni pisando el avatar de otra cuenta",
      );
      await assert.rejects(
        () => conSesion(db, beto, () => subir(db, "review-media", `${ana}/${ventaAna}/intruso.jpg`, beto)),
        esPermisoNegado,
      );
      assert.equal(await existe(db, "avatars", `${ana}/intruso.jpg`), false);
      assert.equal(await existe(db, "review-media", `${ana}/${ventaAna}/intruso.jpg`), false);
    });

    await check("otra cuenta no le borra nada al dueno", async () => {
      const avatar = await conSesion(db, beto, () => borrar(db, "avatars", `${ana}/avatar-1.jpg`));
      const foto = await conSesion(db, beto, () => borrar(db, "review-media", `${ana}/${ventaAna}/1.jpg`));
      assert.deepEqual([avatar.rows, foto.rows], [[], []]);
      assert.equal(await existe(db, "avatars", `${ana}/avatar-1.jpg`), true);
      assert.equal(await existe(db, "review-media", `${ana}/${ventaAna}/1.jpg`), true);
    });

    // Lo que subio el check del avatar, fuera, para comparar el contrato tal cual.
    await db.query("DELETE FROM storage.objects WHERE name = $1", [`${ana}/avatar-2.jpg`]);

    await check("la migracion es reaplicable y deja el mismo contrato", async () => {
      await db.exec(migracion);
      await contratoDespues(db);
    });

    await check("la verificacion de la migracion falla si vuelve una lectura sin sesion", async () => {
      assert.ok(verificacion, "la migracion trae su bloque de verificacion");
      await db.exec(verificacion);
      const reabiertas = [
        `CREATE POLICY "Public read review media" ON storage.objects
           FOR SELECT USING (bucket_id = 'review-media')`,
        // Con otro nombre, como la crearia el asistente de Studio.
        `CREATE POLICY "Give anon access" ON storage.objects
           FOR SELECT TO anon USING (bucket_id = 'avatars')`,
        // Una que no filtra por bucket tambien alcanza a los dos.
        `CREATE POLICY "Lectura abierta" ON storage.objects
           FOR SELECT TO public USING (true)`,
        // Y una que filtra sin nombrarlos: esta solo la ve el conteo de anon.
        `CREATE POLICY "Todo menos product-media" ON storage.objects
           FOR SELECT TO public USING (bucket_id <> 'product-media')`,
      ];
      for (const crear of reabiertas) {
        const nombre = crear.match(/CREATE POLICY "([^"]+)"/)?.[1] ?? "";
        await db.exec(crear);
        await assert.rejects(() => db.exec(verificacion), esVerificacion, nombre);
        await db.exec(`DROP POLICY "${nombre}" ON storage.objects`);
      }
      await db.exec(verificacion);
    });

    await check("la reversion documentada devuelve el listado anterior, y la migracion lo vuelve a cerrar", async () => {
      await db.exec(reversion);
      assert.deepEqual(await sinSesion(db, () => visibles(db, "avatars")), TODO_AVATARS);
      assert.deepEqual(await sinSesion(db, () => visibles(db, "review-media")), TODO_REVIEW_MEDIA);
      await db.exec(migracion);
      await contratoDespues(db);
    });
  } finally {
    await db.close();
  }

  const repo = new PGlite();
  try {
    await repo.exec(BASE + REVIEW_MEDIA_REPO);

    await check("en la base del repo (review-media sin carpeta en el INSERT) tambien cierra el listado", async () => {
      await repo.exec(migracion);
      await contratoDespues(repo);
      const nombre = `${ana}/${ventaAna}/2.jpg`;
      const subida = await conSesion(repo, ana, () => subir(repo, "review-media", nombre, ana));
      assert.deepEqual(subida.rows.map((fila) => fila.name), [nombre], "el dueno sigue subiendo");
    });

    await check("sin archivos en los buckets, la verificacion tambien ve una lectura publica", async () => {
      assert.ok(verificacion, "la migracion trae su bloque de verificacion");
      // Como un staging vacio: el conteo de anon da 0 aunque la policy este.
      await repo.exec("DELETE FROM storage.objects WHERE bucket_id IN ('review-media', 'avatars')");
      await repo.exec(verificacion);
      await repo.exec(`CREATE POLICY "Public read review media" ON storage.objects
                         FOR SELECT USING (bucket_id = 'review-media')`);
      await assert.rejects(() => repo.exec(verificacion), esVerificacion);
    });
  } finally {
    await repo.close();
  }

  console.log(`\n${checks} checks en verde`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
