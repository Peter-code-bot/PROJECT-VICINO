// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261118230000_product_media_sin_listado_anonimo: el bucket
// product-media deja de listarse sin sesion. "Public read for product media"
// era FOR SELECT sin TO, o sea tambien para anon, y con la clave publica se
// podia listar el bucket entero: una carpeta por vendedor, con su id.
//
// La foto de cada publicacion no pasa por aqui: el bucket es publico y Storage
// la sirve por su URL publica sin mirar RLS. Eso lo ensaya contra la API de
// Storage real scripts/staging/probar-product-media-sin-listado.mjs.
//
// Las policies de storage.objects se crean aqui como estan en produccion
// (leidas el 6-dic-2026, solo lectura), que es tambien el estado final del
// repo (20260320000017, 20260425000002, 20260602000001, 20260714000003 y
// 20261022181937).
//
//   pnpm exec tsx scripts/test-product-media-sin-listado.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const ARCHIVO = "supabase/migrations/20261118230000_product_media_sin_listado_anonimo.sql";
const REVERSION = "docs/rollback/20261118230000_product_media_sin_listado_anonimo_rollback.sql";
const vendedor = "00000000-0000-4000-8000-0000000000a1";
const otra = "00000000-0000-4000-8000-0000000000b2";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

const ESQUEMA = `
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

  -- product-media, como en produccion.
  CREATE POLICY "Public read for product media" ON storage.objects
    FOR SELECT USING (bucket_id = 'product-media');
  CREATE POLICY "Owner upload product media" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'product-media' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
  CREATE POLICY "Authenticated upload product media" ON storage.objects
    FOR INSERT
    WITH CHECK (bucket_id = 'product-media' AND auth.uid()::text = (storage.foldername(name))[1]);
  CREATE POLICY "Owner delete product media" ON storage.objects
    FOR DELETE
    USING (bucket_id = 'product-media' AND auth.uid()::text = (storage.foldername(name))[1]);
  CREATE POLICY media_processed_service_insert ON storage.objects AS RESTRICTIVE
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id <> 'product-media' OR coalesce((storage.foldername(name))[2], '') <> 'processed');

  -- El control: otro bucket publico que esta migracion no toca.
  CREATE POLICY "Public read review media" ON storage.objects
    FOR SELECT USING (bucket_id = 'review-media');

  INSERT INTO storage.objects (bucket_id, name, owner) VALUES
    ('product-media', '${vendedor}/foto-1.jpg', '${vendedor}'),
    ('product-media', '${vendedor}/foto-2.jpg', '${vendedor}'),
    ('product-media', '${otra}/foto-1.jpg', '${otra}'),
    -- Lo deja el worker de video con la clave de servicio, sin owner.
    ('product-media', '${otra}/processed/video.mp4', NULL),
    ('review-media', '${otra}/resena.jpg', '${otra}');
`;

const TODO_PRODUCT_MEDIA = [
  `${vendedor}/foto-1.jpg`,
  `${vendedor}/foto-2.jpg`,
  `${otra}/foto-1.jpg`,
  `${otra}/processed/video.mp4`,
].sort();

async function main() {
  const db = new PGlite();
  const migracion = await readFile(path.join(root, ARCHIVO), "utf8");
  const reversion = await readFile(path.join(root, REVERSION), "utf8");

  /** Corre `fn` con la clave publica y sin sesion, como lo haria Storage. */
  async function sinSesion<T>(fn: () => Promise<T>): Promise<T> {
    await db.exec("SET ROLE anon");
    try {
      return await fn();
    } finally {
      await db.exec("RESET ROLE");
    }
  }

  /** Corre `fn` como `authenticated` con la sesion de `sub`. */
  async function conSesion<T>(sub: string, fn: () => Promise<T>): Promise<T> {
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [sub]);
    await db.exec("SET ROLE authenticated");
    try {
      return await fn();
    } finally {
      await db.exec("RESET ROLE");
      await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
    }
  }

  async function visibles(bucket: string): Promise<string[]> {
    const { rows } = await db.query<{ name: string }>(
      "SELECT name FROM storage.objects WHERE bucket_id = $1 ORDER BY name",
      [bucket],
    );
    return rows.map((fila) => fila.name);
  }

  async function existe(nombre: string): Promise<boolean> {
    const { rows } = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = 'product-media' AND name = $1",
      [nombre],
    );
    return rows[0]?.n === 1;
  }

  /** Lo que la API de Storage hace al subir: INSERT ... RETURNING. */
  function subir(nombre: string, owner: string) {
    return db.query<{ name: string }>(
      "INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('product-media', $1, $2) RETURNING name",
      [nombre, owner],
    );
  }

  /** Lo que la API de Storage hace al borrar: DELETE ... RETURNING. */
  function borrar(nombre: string) {
    return db.query<{ name: string }>(
      "DELETE FROM storage.objects WHERE bucket_id = 'product-media' AND name = $1 RETURNING name",
      [nombre],
    );
  }

  async function contratoDespues() {
    assert.deepEqual(await sinSesion(() => visibles("product-media")), [], "sin sesion");
    assert.deepEqual(
      await conSesion(vendedor, () => visibles("product-media")),
      [`${vendedor}/foto-1.jpg`, `${vendedor}/foto-2.jpg`],
      "el vendedor ve solo su carpeta",
    );
    assert.deepEqual(
      await conSesion(otra, () => visibles("product-media")),
      [`${otra}/foto-1.jpg`, `${otra}/processed/video.mp4`],
      "la otra cuenta ve solo la suya",
    );
  }

  try {
    await db.exec(ESQUEMA);

    await check("antes de la migracion, sin sesion se listaba product-media entero", async () => {
      assert.deepEqual(await sinSesion(() => visibles("product-media")), TODO_PRODUCT_MEDIA);
      assert.deepEqual(
        await conSesion(otra, () => visibles("product-media")),
        TODO_PRODUCT_MEDIA,
        "y con cualquier sesion, tambien las carpetas ajenas",
      );
    });

    await db.exec(migracion);

    await check("sin sesion ya no se ve ninguna fila de product-media", async () => {
      assert.deepEqual(await sinSesion(() => visibles("product-media")), []);
    });

    await check("con sesion solo se ve la carpeta propia", async () => {
      await contratoDespues();
    });

    await check("review-media no cambia: se sigue leyendo sin sesion", async () => {
      assert.deepEqual(await sinSesion(() => visibles("review-media")), [`${otra}/resena.jpg`]);
    });

    await check("el dueno sigue subiendo a su carpeta (INSERT ... RETURNING)", async () => {
      const nombre = `${vendedor}/nueva.jpg`;
      const { rows } = await conSesion(vendedor, () => subir(nombre, vendedor));
      assert.deepEqual(rows.map((fila) => fila.name), [nombre]);
      assert.equal(await existe(nombre), true);
    });

    await check("nadie sube a la carpeta de otro", async () => {
      await assert.rejects(
        () => conSesion(otra, () => subir(`${vendedor}/intruso.jpg`, otra)),
        (error: { code?: string }) => error.code === "42501",
      );
      assert.equal(await existe(`${vendedor}/intruso.jpg`), false);
    });

    await check("otra cuenta no le borra nada al dueno", async () => {
      const { rows } = await conSesion(otra, () => borrar(`${vendedor}/foto-1.jpg`));
      assert.deepEqual(rows, []);
      assert.equal(await existe(`${vendedor}/foto-1.jpg`), true);
    });

    await check("el dueno borra lo suyo (DELETE ... RETURNING)", async () => {
      const nombre = `${vendedor}/nueva.jpg`;
      const { rows } = await conSesion(vendedor, () => borrar(nombre));
      assert.deepEqual(rows.map((fila) => fila.name), [nombre]);
      assert.equal(await existe(nombre), false);
    });

    await check("la migracion es reaplicable y deja el mismo contrato", async () => {
      await db.exec(migracion);
      await contratoDespues();
    });

    await check("la verificacion de la migracion falla si vuelve una lectura publica", async () => {
      const verificacion = migracion.match(/DO \$verify\$[\s\S]*?\$verify\$;/);
      assert.ok(verificacion, "la migracion trae su bloque de verificacion");
      await db.exec(verificacion[0]);
      const reabiertas = [
        `CREATE POLICY "Public read for product media" ON storage.objects
           FOR SELECT USING (bucket_id = 'product-media')`,
        // Con otro nombre, como la crearia el asistente de Studio.
        `CREATE POLICY "Give anon access" ON storage.objects
           FOR SELECT TO anon USING (bucket_id = 'product-media')`,
      ];
      for (const crear of reabiertas) {
        const nombre = crear.match(/CREATE POLICY "([^"]+)"/)?.[1] ?? "";
        await db.exec(crear);
        await assert.rejects(
          () => db.exec(verificacion[0]),
          (error: { code?: string }) => error.code === "P0001",
          nombre,
        );
        await db.exec(`DROP POLICY "${nombre}" ON storage.objects`);
      }
      await db.exec(verificacion[0]);
    });

    await check("la reversion documentada devuelve el listado anterior, y la migracion lo vuelve a cerrar", async () => {
      await db.exec(reversion);
      assert.deepEqual(await sinSesion(() => visibles("product-media")), TODO_PRODUCT_MEDIA);
      await db.exec(migracion);
      await contratoDespues();
    });

    console.log(`\n${checks} checks en verde`);
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
