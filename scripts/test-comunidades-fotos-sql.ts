/**
 * Las fotos de comunidades (20261223230000), con las funciones y las reglas REALES en PGlite:
 * - la foto la lee quien puede ver la publicacion, el comentario o el evento que la lleva;
 * - toda foto que devuelve una lectura de la app la puede firmar quien la pidio;
 * - la sesion no quita archivos, y subir sigue igual;
 * - la migracion se aplica solo sobre las reglas que espera, se puede repetir y su reversion las devuelve.
 *
 * Para el almacen, firmar o bajar una foto es un SELECT sobre storage.objects con la sesion de quien la
 * pide; quitarla, un DELETE; subirla, un INSERT.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-fotos-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  bloquear, comoUsuario, crearBaseConOrganizadores, darRol, esperaError, extraerFuncion, nuevaComunidad,
  nuevoMiembro, nuevoPerfil,
} from "./lib/pglite-comunidades";
import { aplicar, leerDelRepo as leer, revertir } from "./lib/pglite-moderacion";

const MIGRACION = "supabase/migrations/20261223230000_fotos_de_comunidades.sql";
const REVERSION = "docs/rollback/20261223230000_fotos_de_comunidades_rollback.sql";
const IMAGENES = "supabase/migrations/20260916140000_comunidades_sin_limites_y_con_imagenes.sql";
const GUARDADAS = "supabase/migrations/20261220140000_comunidades_publicaciones_guardadas.sql";

const LEER = "community media: leer lo de mis comunidades";
const QUITAR = "community media: borrar lo mio";
const SUBIR = "community media: subir a mi carpeta";

const ALMACEN = `
create schema supabase_migrations;
create table supabase_migrations.schema_migrations (version text primary key, name text);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null,
  name text not null,
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated, service_role;
grant select on storage.objects to anon;
create function storage.foldername(name text) returns text[] language sql immutable
  as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
create policy "de prueba: otro bucket" on storage.objects for all to authenticated
  using (bucket_id = 'otro') with check (bucket_id = 'otro');
`;

/** La base de hoy, con el bucket y sus tres reglas tal como las dejo la migracion que las escribio. */
async function crearBase(): Promise<PGlite> {
  const [imagenes, guardadas] = [await leer(IMAGENES), await leer(GUARDADAS)];
  const base = await crearBaseConOrganizadores();
  await base.transaction(async (tx) => { await tx.exec(guardadas); });
  await base.exec(ALMACEN);
  for (const [nombre, firma] of [
    ["public.comentarios_de_publicacion", "(uuid, timestamptz, uuid, integer)"],
    ["public.es_miembro_de_comunidad_por_ruta", "(text)"],
    ["public.puedo_ver_media_de_comunidad", "(text)"],
  ] as const) {
    const sql = extraerFuncion(imagenes, nombre);
    assert.ok(sql, `${IMAGENES} ya no define ${nombre}`);
    await base.exec(`${sql}
      revoke all on function ${nombre}${firma} from public, anon, authenticated, service_role;
      grant execute on function ${nombre}${firma} to authenticated;`);
  }
  for (const politica of [SUBIR, LEER, QUITAR]) {
    const sql = imagenes.match(new RegExp(String.raw`^create policy "${politica}"[\s\S]*?;`, "m"));
    assert.ok(sql, `${IMAGENES} ya no trae la regla ${politica}`);
    await base.exec(sql[0]);
  }
  return base;
}

let db: PGlite;
before(async () => {
  db = await crearBase();
  await aplicar(db, MIGRACION);
});
after(async () => { await db?.close(); });

// --- Ayudantes ------------------------------------------------------------------------

function como<T>(quien: string | null, sql: string, params: unknown[] = [], rol?: "anon" | "authenticated" | "service_role") {
  return comoUsuario(db, quien, () => db.query<T>(sql, params), rol);
}
/** Un archivo ya subido por esa persona en esa comunidad. */
async function archivo(comunidad: string, autor: string): Promise<string> {
  const ruta = `${comunidad}/${autor}/${randomUUID()}.webp`;
  await db.query("insert into storage.objects (bucket_id, name) values ('community-media', $1)", [ruta]);
  return ruta;
}
/** Una publicacion, o un comentario de `madre`, con una foto. */
async function publicar(comunidad: string, autor: string, madre: string | null = null) {
  const [id, foto] = [randomUUID(), await archivo(comunidad, autor)];
  await db.query(
    `insert into public.community_posts (id, community_id, author_id, cuerpo, parent_post_id, imagenes)
     values ($1, $2, $3, 'Aviso', $4, array[$5])`,
    [id, comunidad, autor, madre, foto],
  );
  return { id, foto };
}
/** Un evento dentro de 3 dias con foto, creado por la RPC como esa persona del mando. */
async function evento(comunidad: string, mando: string) {
  const foto = await archivo(comunidad, mando);
  const { rows } = await como<{ r: { event_id: string; post_id: string } }>(mando,
    `select public.crear_evento_comunidad($1, 'Limpieza del parque', now() + interval '3 days', 'Parque del barrio',
                                          p_foto_path => $2) as r`, [comunidad, foto]);
  return { id: rows[0]!.r.event_id, hilo: rows[0]!.r.post_id, foto };
}
/** Las fotos del bucket que esa sesion puede firmar. */
async function legibles(quien: string | null, rol?: "anon" | "authenticated"): Promise<Set<string>> {
  const { rows } = await como<{ name: string }>(quien, "select name from storage.objects where bucket_id = 'community-media'", [], rol);
  return new Set(rows.map((fila) => fila.name));
}
/** Quienes, de esa lista, pueden firmar la foto. */
async function laLeen(foto: string, quienes: Record<string, string>): Promise<string[]> {
  const si: string[] = [];
  for (const [nombre, id] of Object.entries(quienes)) if ((await legibles(id)).has(foto)) si.push(nombre);
  return si;
}
/** Cuantos archivos quita esa sesion al pedirlo por su ruta. */
async function quitar(quien: string, foto: string): Promise<number> {
  const { rows } = await como(quien, "delete from storage.objects where bucket_id = 'community-media' and name = $1 returning name", [foto]);
  return rows.length;
}
const existe = async (foto: string) =>
  (await db.query("select 1 from storage.objects where bucket_id = 'community-media' and name = $1", [foto])).rows.length === 1;
const ocultar = (id: string, oculta = true) =>
  db.query("update public.community_posts set is_hidden = $2 where id = $1", [id, oculta]);

/** Una comunidad con su dueno, un miembro, alguien que ya salio, alguien de fuera y un admin. */
async function vecindario(o: { privada?: boolean } = {}) {
  const [dueno, miembro, salio, ajeno, admin] = [
    await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, dueno, o);
  await nuevoMiembro(db, comunidad, miembro);
  await nuevoMiembro(db, comunidad, salio);
  await db.query("update public.community_members set left_at = now() where community_id = $1 and user_id = $2", [comunidad, salio]);
  await darRol(db, admin, "admin");
  return { comunidad, dueno, miembro, salio, ajeno, admin, todos: { dueno, miembro, salio, ajeno, admin } };
}
const TODOS = ["dueno", "miembro", "salio", "ajeno", "admin"];

// --- Quien la lee -----------------------------------------------------------------------

test("la foto de una publicacion o un comentario la lee quien puede verlo", async () => {
  const publica = await vecindario();
  const privada = await vecindario({ privada: true });
  for (const [v, esperados] of [[publica, TODOS], [privada, ["dueno", "miembro"]]] as const) {
    const madre = await publicar(v.comunidad, v.miembro);
    const comentario = await publicar(v.comunidad, v.dueno, madre.id);
    assert.deepEqual(await laLeen(madre.foto, v.todos), esperados);
    assert.deepEqual(await laLeen(comentario.foto, v.todos), esperados);
    assert.deepEqual([...await legibles(null, "anon")], []);
  }
});

test("lo oculto no se lee, tampoco quien lo publico, y al restaurarlo se vuelve a leer", async () => {
  const v = await vecindario();
  const madre = await publicar(v.comunidad, v.miembro);
  const comentario = await publicar(v.comunidad, v.miembro, madre.id);

  await ocultar(comentario.id);
  assert.deepEqual(await laLeen(comentario.foto, v.todos), []);
  assert.deepEqual(await laLeen(madre.foto, v.todos), TODOS);
  await ocultar(comentario.id, false);

  await ocultar(madre.id);
  assert.deepEqual(await laLeen(madre.foto, v.todos), []);
  assert.deepEqual(await laLeen(comentario.foto, v.todos), [], "un comentario se ve dentro de su publicacion");

  await ocultar(madre.id, false);
  assert.deepEqual(await laLeen(madre.foto, v.todos), TODOS);
  assert.deepEqual(await laLeen(comentario.foto, v.todos), TODOS);
});

test("lo que ya no esta en ninguna publicacion ni evento no se lee", async () => {
  const v = await vecindario();
  const suelta = await archivo(v.comunidad, v.miembro);
  const quitada = await publicar(v.comunidad, v.miembro);
  await como(v.miembro, "select public.eliminar_publicacion_comunidad($1)", [quitada.id]);
  for (const foto of [suelta, quitada.foto]) {
    assert.equal(await existe(foto), true);
    assert.deepEqual(await laLeen(foto, v.todos), []);
  }
});

test("con un bloqueo en cualquier sentido, o con la cuenta suspendida, no se lee", async () => {
  const v = await vecindario();
  const [bloqueo, bloqueada, suspendida] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  for (const persona of [bloqueo, bloqueada, suspendida]) await nuevoMiembro(db, v.comunidad, persona);
  const fotos = {
    bloqueo: (await publicar(v.comunidad, bloqueo)).foto,
    bloqueada: (await publicar(v.comunidad, bloqueada)).foto,
    suspendida: (await publicar(v.comunidad, suspendida)).foto,
  };
  await bloquear(db, bloqueo, v.miembro);
  await bloquear(db, v.miembro, bloqueada);
  await db.query("update public.profiles set is_hidden = true where id = $1", [suspendida]);

  assert.deepEqual(await laLeen(fotos.bloqueo, v.todos), ["dueno", "salio", "ajeno", "admin"]);
  assert.deepEqual(await laLeen(fotos.bloqueada, v.todos), ["dueno", "salio", "ajeno", "admin"]);
  assert.deepEqual(await laLeen(fotos.suspendida, { ...v.todos, suspendida }), []);
});

test("la foto de un evento la lee quien puede ver el evento", async () => {
  const publica = await vecindario();
  const privada = await vecindario({ privada: true });
  const [e, p] = [await evento(publica.comunidad, publica.dueno), await evento(privada.comunidad, privada.dueno)];
  assert.deepEqual(await laLeen(e.foto, publica.todos), TODOS);
  assert.deepEqual(await laLeen(p.foto, privada.todos), ["dueno", "miembro"]);

  // De fuera y con un bloqueo con quien administra, no ve los eventos.
  await bloquear(db, publica.dueno, publica.ajeno);
  assert.deepEqual(await laLeen(e.foto, publica.todos), ["dueno", "miembro", "salio", "admin"]);

  await db.query("update public.community_events set cancelado_at = now() where id = $1", [e.id]);
  assert.deepEqual(await laLeen(e.foto, publica.todos), ["dueno", "miembro", "salio", "admin"], "un cancelado se sigue viendo");

  await db.query("update public.community_events set oculto_por_moderacion = true where id = $1", [p.id]);
  assert.deepEqual(await laLeen(p.foto, privada.todos), []);

  const otra = await archivo(publica.comunidad, publica.dueno);
  await db.query("update public.community_events set foto_path = $2 where id = $1", [e.id, otra]);
  assert.deepEqual(await laLeen(e.foto, publica.todos), [], "la foto que el evento dejo de usar");
  assert.deepEqual(await laLeen(otra, publica.todos), ["dueno", "miembro", "salio", "admin"]);
});

test("en una comunidad oculta o archivada no se lee ninguna", async () => {
  for (const cambio of ["is_hidden = true", "archived_at = now()"]) {
    const v = await vecindario();
    const fotos = [(await publicar(v.comunidad, v.miembro)).foto, (await evento(v.comunidad, v.dueno)).foto];
    await db.query(`update public.communities set ${cambio} where id = $1`, [v.comunidad]);
    for (const foto of fotos) assert.deepEqual(await laLeen(foto, v.todos), [], cambio);
  }
});

test("toda foto que devuelve una lectura de la app la puede firmar quien la pidio", async () => {
  const [publica, privada] = [await vecindario(), await vecindario({ privada: true })];
  const conBloqueo = await nuevoPerfil(db);
  const suspendida = await nuevoPerfil(db);
  await bloquear(db, publica.miembro, conBloqueo);
  const posts: string[] = [];
  const eventos: Array<{ id: string; hilo: string }> = [];
  for (const v of [publica, privada]) {
    await nuevoMiembro(db, v.comunidad, conBloqueo);
    await nuevoMiembro(db, v.comunidad, suspendida);
    await nuevoMiembro(db, v.comunidad, publica.miembro);
    for (const autor of [v.dueno, v.miembro, conBloqueo, suspendida]) {
      const madre = await publicar(v.comunidad, autor);
      for (const otro of [v.dueno, conBloqueo, suspendida]) await publicar(v.comunidad, otro, madre.id);
      await ocultar((await publicar(v.comunidad, autor, madre.id)).id);
      posts.push(madre.id);
    }
    await ocultar((await publicar(v.comunidad, v.miembro)).id);
    eventos.push(await evento(v.comunidad, v.dueno), await evento(v.comunidad, v.dueno));
    await db.query("update public.community_events set oculto_por_moderacion = true where id = $1", [eventos.at(-1)!.id]);
    await como(v.dueno, "select public.fijar_publicacion_comunidad($1, true)", [posts.at(-4)]);
    await como(publica.miembro, "select public.establecer_publicacion_guardada($1, true)", [posts.at(-4)]);
  }
  await db.query("update public.profiles set is_hidden = true where id = $1", [suspendida]);

  const comunidades = [publica.comunidad, privada.comunidad];
  const lecturas: Array<[string, unknown[][]]> = [
    ["select imagenes as fotos from public.feed_muro_comunidad($1)", comunidades.map((c) => [c])],
    ["select imagenes as fotos from public.feed_comunidades_explorar()", [[]]],
    ["select imagenes as fotos from public.publicaciones_fijadas_de_comunidad($1)", comunidades.map((c) => [c])],
    ["select imagenes as fotos from public.publicaciones_guardadas()", [[]]],
    ["select imagenes as fotos from public.comentarios_de_publicacion($1)", posts.map((p) => [p])],
    ["select array[foto_path] as fotos from public.eventos_de_comunidad($1)", comunidades.map((c) => [c])],
    ["select array[foto_path] as fotos from public.eventos_de_publicaciones($1::uuid[])", [[eventos.map((e) => e.hilo)]]],
    ["select array[foto_path] as fotos from public.detalle_evento($1)", eventos.map((e) => [e.id])],
  ];
  const quienes = { ...publica.todos, conBloqueo, suspendida, duenoPrivada: privada.dueno, ajenoPrivada: privada.ajeno };
  for (const [sql, argumentos] of lecturas) {
    let devueltas = 0;
    for (const [nombre, id] of Object.entries(quienes)) {
      const puede = await legibles(id);
      for (const params of argumentos) {
        const fotos = await como<{ fotos: string[] }>(id, sql, params).then(
          ({ rows }) => rows.flatMap((fila) => fila.fotos),
          (error: { message?: string }) => {
            assert.match(error.message ?? "", /^Solicita unirte a la comunidad/);
            return [];
          },
        );
        devueltas += fotos.length;
        assert.deepEqual(fotos.filter((foto) => !puede.has(foto)), [], `${nombre}: ${sql}`);
      }
    }
    assert.ok(devueltas > 0, `sin fotos que comparar: ${sql}`);
  }
});

// --- Quien la quita y quien la sube -----------------------------------------------------

test("una sesion no quita archivos; el servidor si", async () => {
  const v = await vecindario();
  const [viva, oculta, quitada] = [
    await publicar(v.comunidad, v.miembro), await publicar(v.comunidad, v.miembro), await publicar(v.comunidad, v.miembro)];
  await ocultar(oculta.id);
  await como(v.miembro, "select public.eliminar_publicacion_comunidad($1)", [quitada.id]);
  const suelta = await archivo(v.comunidad, v.miembro);
  for (const foto of [viva.foto, oculta.foto, quitada.foto, suelta]) {
    for (const quien of [v.miembro, v.dueno, v.admin]) assert.equal(await quitar(quien, foto), 0);
    assert.equal(await existe(foto), true);
  }
  const { rows } = await como(null, "delete from storage.objects where name = $1 returning name", [suelta], "service_role");
  assert.equal(rows.length, 1);
});

test("lo oculto y lo que ya no esta le contestan lo mismo a quien lo publico", async () => {
  const v = await vecindario();
  const [oculta, quitada] = [await publicar(v.comunidad, v.miembro), await publicar(v.comunidad, v.miembro)];
  await ocultar(oculta.id);
  await db.query("delete from public.community_posts where id = $1", [quitada.id]);
  const respuesta = async (foto: string) => ({ lee: (await legibles(v.miembro)).has(foto), quita: await quitar(v.miembro, foto) });
  assert.deepEqual(await respuesta(oculta.foto), await respuesta(quitada.foto));
});

test("subir sigue igual: a la carpeta propia de una comunidad de la que se es miembro", async () => {
  const v = await vecindario();
  const sube = (quien: string, ruta: string) =>
    como(quien, "insert into storage.objects (bucket_id, name) values ('community-media', $1)", [ruta]);
  const propia = `${v.comunidad}/${v.miembro}/${randomUUID()}.webp`;
  await sube(v.miembro, propia);
  assert.equal(await existe(propia), true);
  await esperaError(sube(v.miembro, propia), /duplicate key/, "23505");
  await esperaError(sube(v.miembro, `${v.comunidad}/${v.dueno}/${randomUUID()}.webp`), /row-level security/, "42501");
  await esperaError(sube(v.ajeno, `${v.comunidad}/${v.ajeno}/${randomUUID()}.webp`), /row-level security/, "42501");
  const { rows } = await como(v.miembro, "update storage.objects set name = name where name = $1 returning name", [propia]);
  assert.deepEqual(rows, []);
});

test("las reglas de los demas buckets no cambian", async () => {
  const quien = await nuevoPerfil(db);
  await como(quien, "insert into storage.objects (bucket_id, name) values ('otro', 'x')");
  assert.equal((await como(quien, "select 1 from storage.objects where bucket_id = 'otro'")).rows.length, 1);
  assert.equal((await como(quien, "delete from storage.objects where bucket_id = 'otro' returning 1")).rows.length, 1);
});

// --- La migracion -------------------------------------------------------------------------

/** Reglas, funciones con sus permisos, indices y registro: lo que esta migracion puede tocar. */
async function foto(base: PGlite): Promise<string[]> {
  const { rows } = await base.query<{ linea: string }>(`
    select format('regla %s %s %s %s %s | %s', tablename, policyname, cmd, permissive, roles, concat_ws(' / ', qual, with_check)) as linea
      from pg_policies
    union all
    select format('funcion %s %s %s %s %s', p.oid::regprocedure, p.prosecdef, p.provolatile, md5(replace(p.prosrc, chr(13), '')),
                  (select string_agg(x::text, ',' order by x::text) from unnest(p.proacl) x))
      from pg_proc p where p.pronamespace in ('public'::regnamespace, 'vicino_guard'::regnamespace)
    union all
    select format('indice %s', indexdef) from pg_indexes where schemaname = 'public'
    union all
    select format('registro %s', version) from supabase_migrations.schema_migrations`);
  return rows.map((fila) => fila.linea).sort();
}
const reglas = (lineas: string[]) => lineas.filter((l) => l.startsWith("regla objects community media"));

test("cambia dos reglas, y agrega una funcion y dos indices", async () => {
  const base = await crearBase();
  try {
    const antes = await foto(base);
    await aplicar(base, MIGRACION);
    const despues = await foto(base);
    const nuevas = despues.filter((l) => !antes.includes(l));
    assert.deepEqual(antes.filter((l) => !despues.includes(l)).map((l) => l.split(" | ")[0]), [
      `regla objects ${QUITAR} DELETE PERMISSIVE {authenticated}`,
      `regla objects ${LEER} SELECT PERMISSIVE {authenticated}`,
    ]);
    assert.deepEqual(nuevas.map((l) => l.split(/ \| | t s /)[0]), [
      "funcion vicino_guard.foto_de_comunidad_a_la_vista(text)",
      "indice CREATE INDEX idx_community_events_foto ON public.community_events USING btree (foto_path) WHERE (foto_path IS NOT NULL)",
      "indice CREATE INDEX idx_community_posts_imagenes ON public.community_posts USING gin (imagenes)",
      "registro 20261223230000",
      `regla objects ${QUITAR} DELETE PERMISSIVE {authenticated}`,
      `regla objects ${LEER} SELECT PERMISSIVE {authenticated}`,
    ]);
    for (const [rol, puede] of [["public", false], ["anon", false], ["authenticated", true], ["service_role", false]] as const) {
      const { rows } = await base.query<{ p: boolean }>(
        "select has_function_privilege($1, 'vicino_guard.foto_de_comunidad_a_la_vista(text)', 'EXECUTE') as p", [rol]);
      assert.equal(rows[0]?.p, puede, rol);
    }

    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), despues, "se puede repetir");
  } finally {
    await base.close();
  }
});

test("sobre una regla que no conoce se detiene y no cambia nada", async () => {
  const base = await crearBase();
  try {
    for (const politica of [LEER, QUITAR]) {
      await base.exec("begin");
      await base.exec(`alter policy "${politica}" on storage.objects using (bucket_id = 'community-media' and name <> '')`);
      const antes = await foto(base);
      await base.exec("savepoint intento");
      await esperaError(leer(MIGRACION).then((sql) => base.exec(sql)), /no es la conocida/);
      await base.exec("rollback to savepoint intento");
      assert.deepEqual(await foto(base), antes);
      await base.exec("rollback");
    }
  } finally {
    await base.close();
  }
});

test("la reversion devuelve las dos reglas, y se puede volver a aplicar", async () => {
  const base = await crearBase();
  try {
    const antes = await foto(base);
    await aplicar(base, MIGRACION);
    const despues = await foto(base);
    await revertir(base, REVERSION);
    assert.deepEqual(await foto(base), antes);
    assert.equal(reglas(await foto(base)).length, 3);
    await revertir(base, REVERSION);
    assert.deepEqual(await foto(base), antes, "la reversion se puede repetir");
    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), despues);
  } finally {
    await base.close();
  }
});

test("la publicacion y el evento de una foto se encuentran por su indice", async () => {
  await db.exec("begin; set local enable_seqscan = off;");
  try {
    for (const [sql, indice] of [
      ["select 1 from public.community_posts p where p.imagenes @> array['x']", "idx_community_posts_imagenes"],
      ["select 1 from public.community_events e where e.foto_path = 'x'", "idx_community_events_foto"],
    ] as const) {
      const { rows } = await db.query<{ "QUERY PLAN": string }>(`explain ${sql}`);
      assert.match(rows.map((fila) => fila["QUERY PLAN"]).join("\n"), new RegExp(indice));
    }
  } finally {
    await db.exec("rollback");
  }
});
