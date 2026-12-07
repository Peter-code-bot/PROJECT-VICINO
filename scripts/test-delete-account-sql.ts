// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba la migracion de archivos_de_la_cuenta, la funcion con la que
// delete-account encuentra TODOS los archivos que subio una cuenta, sigan o no
// la convencion de carpetas de su bucket (las fotos viejas de product-media/
// temp/ solo se pueden encontrar asi):
//   - devuelve solo lo de esa cuenta, por owner_id y por la columna vieja owner;
//   - pagina por cursor (bucket/ruta) aunque los nombres traigan caracteres
//     raros, sin repetir ni saltarse ninguno;
//   - no la puede ejecutar ni anon ni authenticated: Supabase le da EXECUTE a
//     las dos en cada funcion nueva de public, y la migracion lo revoca;
//   - corre como quien la llama (SECURITY INVOKER) y con search_path vacio.
//
//   pnpm exec tsx scripts/test-delete-account-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const ARCHIVO = "supabase/migrations/20261207024500_archivos_de_la_cuenta.sql";
const FIRMA = "public.archivos_de_la_cuenta(uuid, text)";
const U = "11111111-1111-4111-8111-111111111111";
const OTRA = "22222222-2222-4222-8222-222222222222";

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

const ESQUEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  -- Lo que hace Supabase con cada funcion nueva de public: EXECUTE para todos.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  CREATE SCHEMA storage;
  GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
  CREATE TABLE storage.objects (
    id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    bucket_id text NOT NULL,
    name      text NOT NULL,
    owner     uuid,
    owner_id  text,
    UNIQUE (bucket_id, name)
  );
  -- Como en Supabase: los tres roles tienen SELECT, la RLS filtra y la
  -- service role se la salta.
  GRANT SELECT ON storage.objects TO anon, authenticated, service_role;
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
`;

async function nueva(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(ESQUEMA);
  await db.exec(await readFile(path.join(root, ARCHIVO), "utf8"));
  return db;
}

async function comoServicio<T>(db: PGlite, fn: () => Promise<T>): Promise<T> {
  await db.exec("SET ROLE service_role");
  try {
    return await fn();
  } finally {
    await db.exec("RESET ROLE");
  }
}

type Fila = { bucket: string; ruta: string };
async function pagina(db: PGlite, usuario: string, despues: string | null): Promise<Fila[]> {
  const r = await db.query<Fila>("SELECT bucket, ruta FROM public.archivos_de_la_cuenta($1, $2)", [usuario, despues]);
  return r.rows;
}

async function main() {
  await check("la migracion se aplica dos veces sin fallar", async () => {
    const db = new PGlite();
    await db.exec(ESQUEMA);
    const sql = await readFile(path.join(root, ARCHIVO), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    await db.close();
  });

  await check("devuelve solo lo de la cuenta, por owner_id y por la columna vieja owner", async () => {
    const db = await nueva();
    await db.query(
      `INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES
        ('avatars', $1 || '/a.jpg', $1::uuid, $1),
        ('product-media', 'temp/1712345678-0.jpg', $1::uuid, $1),
        ('chat-media', 'c/' || $1 || '/vieja.webp', $1::uuid, NULL),
        ('review-media', 'v/solo-owner-id.jpg', NULL, $1),
        ('avatars', $2 || '/b.jpg', $2::uuid, $2),
        ('product-media', $1 || '/processed/video.mp4', NULL, NULL)`,
      [U, OTRA],
    );
    const filas = await comoServicio(db, () => pagina(db, U, ""));
    assert.deepEqual(
      filas.map((f) => `${f.bucket}/${f.ruta}`),
      [`avatars/${U}/a.jpg`, `chat-media/c/${U}/vieja.webp`, "product-media/temp/1712345678-0.jpg", "review-media/v/solo-owner-id.jpg"],
    );
    await db.close();
  });

  await check("pagina por cursor bucket/ruta: 1000 por pagina, sin repetir ni saltar, con nombres raros", async () => {
    const db = await nueva();
    const raros = ["-", ".", "_", "%", " ", "ñ", "Z", "a", "~", "0", "(", "'"];
    await db.query(
      `INSERT INTO storage.objects (bucket_id, name, owner, owner_id)
       SELECT (ARRAY['avatars','chat-media','product-media','review-media'])[1 + i % 4],
              $1 || '/' || ($2::text[])[1 + i % 12] || lpad(i::text, 5, '0') || ($2::text[])[1 + (i * 7) % 12],
              $1::uuid, $1
         FROM generate_series(0, 2499) AS i`,
      [U, raros],
    );
    await db.query(
      "INSERT INTO storage.objects (bucket_id, name, owner_id) SELECT 'avatars', $1 || '/x' || i, $1 FROM generate_series(0, 99) AS i",
      [OTRA],
    );
    const vistas: string[] = [];
    let despues = "";
    let paginas = 0;
    for (;;) {
      const filas = await comoServicio(db, () => pagina(db, U, despues));
      paginas++;
      assert.ok(filas.length <= 1000, `pagina de ${filas.length}`);
      if (filas.length === 0) break;
      for (const f of filas) vistas.push(`${f.bucket}/${f.ruta}`);
      const ultima = filas[filas.length - 1];
      despues = `${ultima.bucket}/${ultima.ruta}`;
      assert.ok(paginas < 10, "el cursor avanza");
    }
    assert.equal(paginas, 4, "1000 + 1000 + 500 + vacia");
    assert.equal(vistas.length, 2500);
    assert.equal(new Set(vistas).size, 2500);
    assert.ok(vistas.every((v) => !v.includes(OTRA)));
    await db.close();
  });

  await check("un cursor null es empezar desde el principio", async () => {
    const db = await nueva();
    await db.query("INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('avatars', $1 || '/a', $1)", [U]);
    const filas = await comoServicio(db, () => pagina(db, U, null));
    assert.equal(filas.length, 1);
    await db.close();
  });

  await check("anon y authenticated no la pueden ejecutar; service_role si", async () => {
    const db = await nueva();
    for (const rol of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${rol}`);
      try {
        await assert.rejects(pagina(db, U, ""), (e: { code?: string }) => e.code === "42501", rol);
      } finally {
        await db.exec("RESET ROLE");
      }
    }
    const permisos = await db.query<{ rol: string; puede: boolean }>(
      `SELECT r AS rol, has_function_privilege(r, '${FIRMA}', 'EXECUTE') AS puede
         FROM unnest(ARRAY['anon','authenticated','service_role']) AS r`,
    );
    assert.deepEqual(
      Object.fromEntries(permisos.rows.map((p) => [p.rol, p.puede])),
      { anon: false, authenticated: false, service_role: true },
    );
    const acl = await db.query<{ acl: string }>(
      `SELECT coalesce(array_to_string(proacl, ','), '') AS acl FROM pg_proc WHERE oid = '${FIRMA}'::regprocedure`,
    );
    assert.ok(!/(^|,)=X\//.test(acl.rows[0].acl), `PUBLIC no ejecuta: ${acl.rows[0].acl}`);
    await db.close();
  });

  await check("corre como quien la llama, estable y con search_path vacio", async () => {
    const db = await nueva();
    const r = await db.query<{ prosecdef: boolean; provolatile: string; proconfig: string[] | null }>(
      `SELECT prosecdef, provolatile, proconfig FROM pg_proc WHERE oid = '${FIRMA}'::regprocedure`,
    );
    assert.equal(r.rows[0].prosecdef, false, "SECURITY INVOKER");
    assert.equal(r.rows[0].provolatile, "s", "STABLE");
    assert.ok((r.rows[0].proconfig ?? []).some((c) => /^search_path=("")?$/.test(c)), JSON.stringify(r.rows[0].proconfig));
    await db.close();
  });

  console.log(`\n${checks} comprobaciones en verde`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
