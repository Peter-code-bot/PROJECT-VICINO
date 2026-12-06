/**
 * Prueba del arnes PGlite de comunidades (scripts/lib/pglite-comunidades.ts):
 * el extractor de definiciones y que las funciones REALES de las migraciones
 * corren sobre las tablas del arnes.
 *
 * Correr: pnpm exec tsx --test scripts/test-pglite-comunidades.ts
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  comoUsuario,
  crearBaseComunidades,
  esperaError,
  extraerFuncion,
  nuevaComunidad,
  nuevoMiembro,
  nuevoPerfil,
} from "./lib/pglite-comunidades";

let db: PGlite;

before(async () => {
  db = await crearBaseComunidades();
});

after(async () => {
  await db?.close();
});

/** La unica fila de un resultado. */
function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}

test("extraerFuncion devuelve la ultima definicion y salta comentarios", () => {
  const sql = [
    "create or replace function public.f(p int) returns int language sql as $$ select 1 $$;",
    "grant execute on function public.f(int) to authenticated;",
    "CREATE FUNCTION public.f(p int) RETURNS int",
    "LANGUAGE plpgsql AS $cuerpo$",
    "BEGIN",
    "  RETURN 2;",
    "END;",
    "$cuerpo$;",
    "create function public.f_otra(p int) returns int language sql as $$ select 4 $$;",
    "-- create or replace function public.f(p int) returns int language sql as $$ select 3 $$;",
  ].join("\n");

  const f = extraerFuncion(sql, "public.f");
  assert.ok(f, "debe encontrar public.f");
  assert.match(f, /^CREATE FUNCTION public\.f\(p int\)/);
  assert.match(f, /RETURN 2;/);
  assert.match(f, /\$cuerpo\$;$/);
  assert.doesNotMatch(f, /select [134]/);
  assert.equal(extraerFuncion(sql, "public.g"), null);
});

test("alternar_membresia_comunidad real: entra a una publica", async () => {
  const owner = await nuevoPerfil(db);
  const vecino = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);

  const { rows } = await comoUsuario(db, vecino, () =>
    db.query<{ r: { soy_miembro: boolean; miembros_count: number } }>(
      "select public.alternar_membresia_comunidad($1) as r",
      [comunidad],
    ),
  );

  const { r } = sola(rows);
  assert.equal(r.soy_miembro, true);
  assert.equal(r.miembros_count, 2);
});

test("publicar_en_comunidad y feed_muro_comunidad reales", async () => {
  const owner = await nuevoPerfil(db);
  const miembro = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, miembro);

  await comoUsuario(db, miembro, () =>
    db.query("select public.publicar_en_comunidad($1, $2)", [comunidad, "hola"]),
  );
  const { rows } = await comoUsuario(db, miembro, () =>
    db.query<{ cuerpo: string; author_id: string }>(
      "select * from public.feed_muro_comunidad($1)",
      [comunidad],
    ),
  );

  const post = sola(rows);
  assert.equal(post.cuerpo, "hola");
  assert.equal(post.author_id, miembro);
});

test("solicitar_union_comunidad real en una privada avisa al dueno", async () => {
  const owner = await nuevoPerfil(db);
  const vecino = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });

  await comoUsuario(db, vecino, () =>
    esperaError(
      db.query("select public.alternar_membresia_comunidad($1)", [comunidad]),
      /Esta comunidad es privada/,
      "42501",
    ),
  );
  const { rows } = await comoUsuario(db, vecino, () =>
    db.query<{ r: { status: string; community_id: string } }>(
      "select public.solicitar_union_comunidad($1, $2) as r",
      [comunidad, "Hola, soy del barrio"],
    ),
  );

  const { r } = sola(rows);
  assert.equal(r.status, "pendiente");
  assert.equal(r.community_id, comunidad);
  const avisos = await db.query<{ n: number }>(
    "select count(*)::int as n from public.notifications where user_id = $1 and tipo = 'comunidad_solicitud'",
    [owner],
  );
  assert.equal(sola(avisos.rows).n, 1);
});

test("anon no lee community_members", async () => {
  await comoUsuario(
    db,
    null,
    () => esperaError(db.query("select * from public.community_members"), /permission denied/, "42501"),
    "anon",
  );
});
