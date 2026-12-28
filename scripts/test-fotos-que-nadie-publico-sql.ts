/**
 * 20261231005900: qué fotos y videos de product-media no quedaron en ninguna publicación. En PGlite: sin red, cuentas ni llaves reales.
 *
 *   pnpm exec tsx scripts/test-fotos-que-nadie-publico-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { aplicar, revertir, sinDejarHuella } from "./lib/probar-migracion";

const NOMBRE = "20261231005900_fotos_y_videos_que_nadie_publico";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REGRESO = `docs/rollback/${NOMBRE}_rollback.sql`;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ANA, BETO, SIN_CUENTA] = [id(1), id(2), id(9)];
const URL_PUBLICA = "https://proyecto.invalid/storage/v1/object/public/product-media/";

let db: PGlite;
before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema storage; create schema auth; create schema limpieza_privada; create schema redes_privadas; create schema cron; create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key);
    insert into supabase_migrations.schema_migrations values ('${NOMBRE.slice(0, 14)}'), ('1');
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb,
      created_at timestamptz default now(), updated_at timestamptz default now(), unique (bucket_id, name));
    create table auth.users (id uuid, raw_user_meta_data jsonb);
    create table cron.job_run_details (command text);
    create table public.profiles (id uuid primary key, foto text);
    create table public.products_services (id uuid default gen_random_uuid(), creador_id uuid, estatus text, imagen_principal text, galeria_imagenes text[]);
    create table public.communities (id uuid default gen_random_uuid(), foto text);
    create table public.sale_confirmations (id uuid default gen_random_uuid(), terms_snapshot jsonb);
    create table public.messages (id uuid default gen_random_uuid(), contenido text);
    create table redes_privadas.programadas (id int, medios json);
    alter table public.messages enable row level security;
    insert into public.profiles (id) values ('${ANA}'), ('${BETO}');`);
  await aplicar(db, MIGRACION);
});
after(() => db.close());

const subir = (ruta: string, dias = 5, bytes = 1000, bucket = "product-media") =>
  db.query(`insert into storage.objects (bucket_id, name, metadata, created_at, updated_at)
    values ($1, $2, $3, now() - make_interval(hours => $4), now() - make_interval(hours => $4))`, [bucket, ruta, JSON.stringify({ size: bytes }), dias * 24]);
const lista = async (margen = "") =>
  Object.fromEntries((await db.query<{ ruta: string; retenido_por: string[] }>(`select ruta, retenido_por from limpieza_privada.medios_sin_publicar(${margen})`))
    .rows.map(({ ruta, retenido_por }) => [ruta, retenido_por]));
const FOTO = `${ANA}/abandonada.jpg`;

test("la que nadie nombra sale; con menos de dos días, o de otro almacén, no", () => sinDejarHuella(db, async () => {
  await subir(FOTO);
  await subir(`${ANA}/de-hoy.jpg`, 1);
  await subir(`${ANA}/chat.jpg`, 5, 1000, "chat-media");
  assert.deepEqual(await lista(), { [FOTO]: [] });
  assert.deepEqual(await lista("interval '6 days'"), {});
  await db.exec("update storage.objects set updated_at = now()");
  assert.deepEqual(await lista(), {}, "se movió hace poco");
}));

const NOMBRADA: Record<string, (ruta: string) => string> = {
  "la principal de otra persona": (r) => `insert into public.products_services (creador_id, imagen_principal) values ('${BETO}', '${URL_PUBLICA}${r}')`,
  "la galería de una publicación eliminada": (r) => `insert into public.products_services (estatus, galeria_imagenes) values ('eliminado', '{"${URL_PUBLICA}otra.jpg","${URL_PUBLICA}${r}?v=2"}')`,
  "una comunidad, sin el enlace": (r) => `insert into public.communities (foto) values ('${r}')`,
  "un perfil": (r) => `update public.profiles set foto = '${URL_PUBLICA}${r}#x' where id = '${BETO}'`,
  "una venta, dentro de un JSON": (r) => `insert into public.sale_confirmations (terms_snapshot) values ('{"a":{"imagen":"${URL_PUBLICA}${r}"}}')`,
  "un mensaje, al final de una frase": (r) => `insert into public.messages (contenido) values ('Mira ${URL_PUBLICA}${r}. ¿Sirve?')`,
  "un mensaje, sin espacio detrás": (r) => `insert into public.messages (contenido) values ('${URL_PUBLICA}${r}.Gracias')`,
  "un mensaje, dentro de otro enlace": (r) => `insert into public.messages (contenido) values ('/_next/image?url=${encodeURIComponent(URL_PUBLICA + r)}&w=640')`,
  "redes, en un esquema privado y con diagonales escapadas": (r) => `insert into redes_privadas.programadas values (1, '["${(URL_PUBLICA + r).replaceAll("/", "\\/")}"]')`,
  "los datos de la cuenta": (r) => `insert into auth.users values ('${ANA}', '{"avatar_url":"${URL_PUBLICA}${r}"}')`,
};
for (const [quien, nombrar] of Object.entries(NOMBRADA)) {
  test(`si la nombra ${quien}, se conserva, y las demás no`, () => sinDejarHuella(db, async () => {
    await subir(FOTO);
    await subir(`${ANA}/otra-abandonada.jpg`);
    await db.exec(nombrar(FOTO));
    assert.deepEqual(await lista(), { [`${ANA}/otra-abandonada.jpg`]: [] });
  }));
}

test("un video y su portada van juntos, nombren a uno o al otro", () => sinDejarHuella(db, async () => {
  for (const v of ["a", "b", "c"]) { await subir(`${ANA}/${v}.mp4`); await subir(`${ANA}/${v}_thumb.jpg`); }
  await db.exec(`insert into public.products_services (imagen_principal) values ('${URL_PUBLICA}${ANA}/a.mp4'), ('${URL_PUBLICA}${ANA}/b_thumb.jpg')`);
  assert.deepEqual(await lista(), { [`${ANA}/c.mp4`]: [], [`${ANA}/c_thumb.jpg`]: [] });
}));

test("fuera de la carpeta de una cuenta se enseña, pero no es candidato", () => sinDejarHuella(db, async () => {
  const ajenas = ["temp/x.jpg", `${ANA}/processed/y.mp4`, `${ANA}/solicitudes-1.jpg`, `${SIN_CUENTA}/z.jpg`];
  for (const ruta of ajenas) await subir(ruta);
  assert.deepEqual(await lista(), Object.fromEntries(ajenas.map((r) => [r, ["ruta_ajena"]])));
  await db.exec(`insert into public.products_services (imagen_principal) values ('${URL_PUBLICA}${ANA}/processed/y.mp4')`);
  assert.equal(`${ANA}/processed/y.mp4` in (await lista()), false, "la nombra una publicación");
}));

test("la cuenta dice lo mismo que la lista, y ninguna de las dos escribe", () => sinDejarHuella(db, async () => {
  await subir(FOTO, 5, 700);
  await subir(`${BETO}/b.jpg`, 3, 300);
  await subir("temp/x.jpg");
  const almacen = async () => (await db.query("select * from storage.objects order by name")).rows;
  const antes = await almacen();
  await db.exec("set transaction read only");
  const { c } = (await db.query<{ c: Record<string, unknown> }>("select limpieza_privada.cuenta_de_medios_sin_publicar() as c")).rows[0]!;
  assert.deepEqual({ ...c, el_mas_antiguo: typeof c.el_mas_antiguo }, { archivos: 2, bytes: 1000, cuentas: 2, el_mas_antiguo: "string", se_conservan_por_su_ruta: 1 });
  assert.deepEqual(await almacen(), antes);
}));

test("menos de dos días, o sin margen, no se acepta", async () => {
  for (const margen of ["interval '47 hours'", "null"]) await assert.rejects(lista(margen), /dos días como mínimo/);
});

test("la app no la puede correr, y quien no lee todo tampoco", async () => {
  for (const rol of ["anon", "authenticated", "service_role"]) {
    await sinDejarHuella(db, async () => {
      await db.exec(`set local role ${rol}`);
      await assert.rejects(lista(), /permission denied/);
    });
  }
  for (const [rol, motivo] of [["a_medias", /un rol que lee todas las filas/], ["casi bypassrls", /no se puede leer .*: la lista saldría de más/]] as const) {
    await sinDejarHuella(db, async () => {
      const nombre = rol.split(" ")[0];
      await db.exec(`create role ${rol}; grant usage on schema limpieza_privada to ${nombre};
        grant execute on function limpieza_privada.medios_sin_publicar(interval) to ${nombre}; set local role ${nombre}`);
      await assert.rejects(lista(), motivo);
    });
  }
});

test("otra vez queda igual; con otro cuerpo no se pisa; y el regreso quita las dos", async () => {
  const funciones = async () => (await db.query(`select p.oid::regprocedure::text as f, p.prosrc, p.proacl::text, obj_description(p.oid) as c
    from pg_proc p where p.pronamespace = 'limpieza_privada'::regnamespace order by 1`)).rows;
  const puestas = await funciones();
  assert.equal(puestas.length, 2);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await funciones(), puestas);
  await sinDejarHuella(db, async () => {
    await db.exec("create or replace function limpieza_privada.cuenta_de_medios_sin_publicar() returns jsonb language sql stable as $$ select '{}'::jsonb $$");
    await assert.rejects(db.exec(await readFile(MIGRACION, "utf8")), /FRENO: .*cuenta_de_medios_sin_publicar/);
  });
  for (let i = 0; i < 2; i++) await revertir(db, REGRESO);
  assert.deepEqual(await funciones(), []);
  assert.deepEqual((await db.query("select version from supabase_migrations.schema_migrations")).rows, [{ version: "1" }]);
});
