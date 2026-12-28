// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231007000_documentos_con_constancia_guardada: los documentos de una verificacion se suben con la constancia de
// consentimiento ya guardada, de cualquier version del aviso, y cambiar un archivo de lugar la pide igual. Los demas buckets, leer y
// quitar lo propio siguen igual.
//
// Las tablas, las reglas y las funciones salen de las migraciones (lib/pglite-moderacion.ts).
//
//   pnpm exec tsx scripts/test-documentos-con-constancia-sql.ts
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, deshaciendo, leerDelRepo, rechaza, revertir } from "./lib/pglite-moderacion";

const NOMBRE = "20261231007000_documentos_con_constancia_guardada";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const REGLAS = ["documentos_con_constancia", "documentos_con_constancia_al_cambiar"];
const SUBIR = "insert into storage.objects (bucket_id, name) values ($1, $2)";
const CAMBIAR = "update storage.objects set bucket_id = $1, name = $2 where name = $3 returning id";
const DOCUMENTOS = "verification-documents";

async function trozo(archivo: string, patron: RegExp): Promise<string> {
  const encontrado = (await leerDelRepo(`supabase/migrations/${archivo}.sql`)).match(patron);
  assert.ok(encontrado, `${archivo} ya no trae ${patron}`);
  return encontrado[0];
}

async function crearBase(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  const buckets = "20260320000017_storage_buckets";
  const rendimiento = "20260602000001_optimize_rls_performance";
  await db.exec([
    `create schema if not exists vicino_private; grant usage on schema vicino_private to authenticated;
     create function auth.role() returns text language sql stable
       as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;`,
    await trozo("20260826285000_constancia_objetos_creados_fuera_de_banda", /create table if not exists public\.verification_consent \([\s\S]*?\n\);/),
    await leerDelRepo("supabase/migrations/20260826290000_rpc_consentimiento_biometrico.sql"),
    await trozo("20261231001900_verificacion_consentimiento_nivel_y_bitacora",
      /CREATE OR REPLACE FUNCTION public\.tiene_consentimiento_biometrico[\s\S]*?\n\$function\$;/),
    await trozo(buckets, /CREATE POLICY "Owner read verification docs"[\s\S]*?;/),
    await trozo(buckets, /CREATE POLICY "Owner upload verification docs"[\s\S]*?;/),
    await trozo(rendimiento, /ALTER POLICY "Owner read verification docs"[\s\S]*?;/),
    await trozo(rendimiento, /ALTER POLICY "Owner upload verification docs"[\s\S]*?;/),
    await trozo("20260825000002_verification_docs_storage_update_delete", /CREATE POLICY "Owner delete verification docs"[\s\S]*?;/),
    await trozo("20260825000002_verification_docs_storage_update_delete", /CREATE POLICY "Owner update verification docs"[\s\S]*?;/),
    `create policy "otro bucket" on storage.objects for insert to authenticated with check (bucket_id = 'avatars');
     create policy "otro bucket, leer" on storage.objects for select to authenticated using (bucket_id = 'avatars');
     create policy "otro bucket, cambiar" on storage.objects for update to authenticated using (bucket_id = 'avatars');
     grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;`,
  ].join("\n"));
  await aplicar(db, "supabase/migrations/20261231004100_subir_archivos_con_cuenta_viva.sql");
  return db;
}

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBase();
  try {
    const [ana, beto] = [await nuevoPerfil(db), await nuevoPerfil(db)];
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const consiente = (quien: string, version = "2026-08") =>
      comoUsuario(db, quien, () => db.query("select public.registrar_consentimiento_biometrico($1)", [version]));
    const sube = (quien: string, ruta: string, bucket = DOCUMENTOS) => comoUsuario(db, quien, () => db.query(SUBIR, [bucket, ruta]));
    const noSube = (quien: string | null, ruta: string, bucket = DOCUMENTOS) => comoUsuario(db, quien, () =>
      rechaza(db, SUBIR, [bucket, ruta], "42501", /row-level security/), quien ? "authenticated" : "anon");
    const reglas = async () => (await db.query(
      "select permissive, roles::text, cmd from pg_policies where schemaname = 'storage' and policyname = any($1) order by cmd", [REGLAS])).rows;

    await check("si quien sube no puede preguntar por su constancia, no se aplica nada", async () => {
      await db.exec("revoke execute on function public.tiene_consentimiento_biometrico(uuid) from authenticated");
      await assert.rejects(aplicar(db, MIGRACION), /no es la revisada/);
      assert.deepEqual(await reglas(), []);
      await db.exec("grant execute on function public.tiene_consentimiento_biometrico(uuid) to authenticated");
    });

    await check("se aplica dos veces y quedan las dos reglas, una por subir y otra por cambiar", async () => {
      await aplicar(db, MIGRACION);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await reglas(), ["INSERT", "UPDATE"].map((cmd) => ({ permissive: "RESTRICTIVE", roles: "{authenticated}", cmd })));
    });

    await prueba("primero la constancia y despues la foto, como en la pantalla", async () => {
      await noSube(ana, `${ana}/selfie-1`);
      await consiente(ana);
      for (const ranura of ["selfie", "ine_front", "ine_back"]) await sube(ana, `${ana}/${ranura}-1`);
    });

    await prueba("vale la constancia de otra version del aviso, y repetirla no estorba", async () => {
      await consiente(ana, "2026-01");
      await sube(ana, `${ana}/selfie-1`);
      await consiente(ana, "2026-12");
      await sube(ana, `${ana}/selfie-2`);
    });

    await prueba("la de otra persona no cuenta, y con la propia tampoco se sube en otra carpeta", async () => {
      await consiente(ana);
      await noSube(beto, `${beto}/selfie-1`);
      await noSube(ana, `${beto}/selfie-1`);
      await noSube(null, `${ana}/selfie-1`);
    });

    await prueba("los demas buckets no la piden, ni para subir ni para cambiar de nombre", async () => {
      await sube(beto, `${beto}/foto.jpg`, "avatars");
      const { rows } = await comoUsuario(db, beto, () => db.query(CAMBIAR, ["avatars", `${beto}/otra.jpg`, `${beto}/foto.jpg`]));
      assert.equal(rows.length, 1);
    });

    await prueba("pasar ahi un archivo que ya estaba en otro bucket tambien la pide", async () => {
      await sube(ana, `${ana}/foto.jpg`, "avatars");
      const pasar = [DOCUMENTOS, `${ana}/selfie-1`, `${ana}/foto.jpg`];
      await comoUsuario(db, ana, () => rechaza(db, CAMBIAR, pasar, "42501", /row-level security/));
      await consiente(ana);
      assert.equal((await comoUsuario(db, ana, () => db.query(CAMBIAR, pasar))).rows.length, 1);
    });

    await prueba("leer y quitar lo propio no la pide, y el servidor sube como siempre", async () => {
      await comoUsuario(db, null, () => db.query(SUBIR, [DOCUMENTOS, `${ana}/selfie-0`]), "service_role");
      const contar = (sql: string) => comoUsuario(db, ana, async () => (await db.query(sql, [`${ana}/selfie-0`])).rows.length);
      assert.equal(await contar("select id from storage.objects where name = $1"), 1);
      assert.equal(await contar("delete from storage.objects where name = $1 returning id"), 1);
    });

    await check("la reversion quita las dos reglas y su renglon, se repite, y se puede volver a aplicar", async () => {
      await revertir(db, REVERSION);
      await revertir(db, REVERSION);
      assert.deepEqual(await reglas(), []);
      const anotadas = await db.query("select version from supabase_migrations.schema_migrations where version = $1", [NOMBRE.slice(0, 14)]);
      assert.deepEqual(anotadas.rows, []);
      await deshaciendo(db, async () => { await sube(beto, `${beto}/selfie-1`); });
      await aplicar(db, MIGRACION);
      await deshaciendo(db, () => noSube(beto, `${beto}/selfie-1`));
    });
  } finally {
    await db.close();
  }
  terminar();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
