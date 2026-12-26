/**
 * Lo guardado que se pausó, se agotó o se eliminó dice qué era (20261229001600), solo a quien lo guardó, y nada de lo
 * que la app esconde por otro motivo. Y solo se guarda lo que en ese momento se puede leer.
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. La tabla de guardados, las reglas que esconden una
 * publicación y la de los bloqueos salen de las migraciones que las crearon, y cada llamada entra con el rol del cliente.
 *
 *   pnpm exec tsx scripts/test-que-era-lo-guardado-sql.ts
 */
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { REGLA_DE_GUARDAR } from "../apps/web/app/(marketplace)/favoritos/clasificar-favorito";
import { bloquear, comoUsuario, esperaError } from "./lib/pglite-comunidades";
import { aplicar, crearMarcador, estado, leerDelRepo, revertir } from "./lib/pglite-moderacion";

const MIGRACION = "supabase/migrations/20261229001600_que_era_lo_guardado.sql";
const REVERSION = "docs/rollback/20261229001600_que_era_lo_guardado_rollback.sql";
const FUNCION = "public.titulos_de_mis_guardados()";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, ANA, BETO, CARO] = [id(1), id(2), id(3), id(4)] as const;
const [SILLA, MESA] = [id(11), id(12)] as const;

/** Un trozo de una migración, o falla diciendo cuál se movió. */
function tramo(sql: string, desde: string, hasta: string): string {
  const inicio = sql.indexOf(desde);
  const fin = sql.indexOf(hasta, inicio);
  assert.ok(inicio >= 0 && fin >= 0, `ya no está en la migración: ${desde}`);
  return sql.slice(inicio, fin + hasta.length);
}

async function base(): Promise<PGlite> {
  const db = new PGlite();
  const leer = (archivo: string) => leerDelRepo(`supabase/migrations/${archivo}`);
  const tipos = await leer("20260320000001_extensions_enums.sql");
  const moderacion = await leer("20260429120001_moderation_rls.sql");
  const bloqueos = await leer("20260912100000_bloqueo_bidireccional_desde_helper.sql");
  const suspendidos = await leer("20260913130000_catalogo_coordenada_exacta_y_vendedor_suspendido.sql");
  const rapidas = await leer("20260602000001_optimize_rls_performance.sql");
  for (const sql of [
    `create role anon; create role authenticated; create role service_role bypassrls;
     -- Lo que Supabase da por defecto a lo que se crea en public.
     alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
     alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
     create schema auth; create schema vicino_guard; create schema supabase_migrations;
     grant usage on schema auth to anon, authenticated, service_role;
     create table supabase_migrations.schema_migrations (version text primary key, name text);
     create table auth.users (id uuid primary key);
     create function auth.uid() returns uuid language sql stable as
       $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
     create type public.app_role as enum ('user', 'moderator', 'admin');
     create table public.user_roles (user_id uuid not null, role public.app_role not null);
     create function public.has_role(uuid, public.app_role) returns boolean language sql stable security definer as
       $$ select exists (select 1 from public.user_roles r where r.user_id = $1 and r.role = $2) $$;`,
    tramo(tipos, "CREATE TYPE listing_status AS ENUM", ";"),
    `create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, is_hidden boolean not null default false);
     create table public.user_blocks (blocker_id uuid not null, blocked_id uuid not null);
     create table public.products_services (
       id uuid primary key, creador_id uuid not null references public.profiles (id) on delete cascade,
       titulo text not null, precio numeric, estatus public.listing_status default 'disponible', is_hidden boolean not null default false);
     alter table public.products_services enable row level security;`,
    tramo(bloqueos, "create or replace function vicino_guard.bloqueados_conmigo()",
      "grant execute on function vicino_guard.bloqueados_conmigo() to anon, authenticated;"),
    tramo(moderacion, 'CREATE POLICY "block_aware_products_select"', "\n  );"),
    tramo(suspendidos, 'ALTER POLICY "block_aware_products_select"', "\n  );"),
    await leer("20260320000010_favorites.sql"),
    tramo(rapidas, 'ALTER POLICY "Users can view own favorites"',
      '"Users can remove favorites" ON public.favorites\n  TO authenticated\n  USING ((select auth.uid()) = usuario_id);'),
    `insert into auth.users select unnest(array['${VENDE}', '${ANA}', '${BETO}', '${CARO}']::uuid[]);
     insert into public.profiles (id) select id from auth.users;
     insert into public.products_services (id, creador_id, titulo, precio) values
       ('${SILLA}', '${VENDE}', 'Silla de madera', 450), ('${MESA}', '${VENDE}', 'Mesa de pino', 900);`,
  ]) await db.exec(sql);
  // Cada quien guarda lo suyo, como desde la app. Caro no guarda nada; quien vende, algo propio.
  for (const [quien, que] of [[ANA, SILLA], [ANA, MESA], [BETO, MESA], [VENDE, SILLA]] as const) await guardar(db, quien, que);
  return db;
}

/** Tocar el corazón: guarda la publicación como lo hace la app. */
const guardar = (db: PGlite, quien: string, que: string) =>
  comoUsuario(db, quien, () => db.query("insert into public.favorites (usuario_id, producto_id) values ($1, $2)", [quien, que]));

const quitar = (db: PGlite, quien: string, que: string) =>
  comoUsuario(db, quien, () => db.query("delete from public.favorites where usuario_id = $1 and producto_id = $2", [quien, que]));

/** Los casos en que la app esconde una publicación por algo que no es su estado, y cómo se deshace cada uno. */
function escondida(db: PGlite, quien: string): [string, () => Promise<unknown>, () => Promise<unknown>][] {
  const suspendida = (si: boolean) => db.query("update public.profiles set is_hidden = $2 where id = $1", [VENDE, si]);
  const oculta = (si: boolean) => db.query("update public.products_services set is_hidden = $2 where id = $1", [SILLA, si]);
  const sinBloqueos = () => db.query("delete from public.user_blocks");
  return [
    ["oculta por moderación", () => oculta(true), () => oculta(false)],
    ["de una cuenta suspendida", () => suspendida(true), () => suspendida(false)],
    ["quien la guarda bloqueó a quien vende", () => bloquear(db, quien, VENDE), sinBloqueos],
    ["quien vende bloqueó a quien la guarda", () => bloquear(db, VENDE, quien), sinBloqueos],
  ];
}

interface Guardado { id: string; titulo: string; motivo: string }

const preguntar = (db: PGlite, quien: string | null, rol: "authenticated" | "anon" = "authenticated") =>
  comoUsuario(db, quien, async () => (await db.query<Guardado>("select * from public.titulos_de_mis_guardados() order by id")).rows, rol);

/** Los títulos que la pantalla lee de las tablas, con sus reglas: null si la publicación ya no llega. */
const enLasTablas = (db: PGlite, quien: string) =>
  comoUsuario(db, quien, async () => (await db.query<{ titulo: string | null }>(
    "select p.titulo from public.favorites f left join public.products_services p on p.id = f.producto_id order by f.producto_id")).rows.map(({ titulo }) => titulo));

const poner = (db: PGlite, que: string, estatus: string) =>
  db.query("update public.products_services set estatus = $2::public.listing_status where id = $1", [que, estatus]);

const silla = (motivo: string): Guardado => ({ id: SILLA, titulo: "Silla de madera", motivo });

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await base();
  const antes = await estado(db);

  await check("en pausa, agotada o eliminada, las tablas no le dan ni el título a quien la guardó", async () => {
    assert.deepEqual(await enLasTablas(db, ANA), ["Silla de madera", "Mesa de pino"]);
    for (const estatus of ["pausado", "agotado", "eliminado"]) {
      await poner(db, SILLA, estatus);
      assert.deepEqual(await enLasTablas(db, ANA), [null, "Mesa de pino"], estatus);
    }
    await poner(db, SILLA, "disponible");
  });

  await check("sin su dueño de siempre no se aplica: leería con las reglas de quien pregunta", async () => {
    await db.exec(`create role otra; grant create, usage on schema public to otra; grant usage on schema auth, vicino_guard to otra;
      grant all on schema supabase_migrations to otra; grant all on supabase_migrations.schema_migrations to otra;
      alter table public.favorites owner to otra; set role otra;`);
    try {
      await esperaError(aplicar(db, MIGRACION), /titulos_de_mis_guardados: la función no quedó como debe/, "P0001");
    } finally {
      await db.exec(`reset role; alter table public.favorites owner to current_user;
        revoke all on schema public, auth, vicino_guard, supabase_migrations from otra;
        revoke all on supabase_migrations.schema_migrations from otra; drop role otra;`);
    }
    assert.deepEqual(await estado(db), antes);
  });

  await check("se aplica, y otra vez sobre sí misma; no agrega ni cambia nada más", async () => {
    await aplicar(db, MIGRACION);
    const despues = await estado(db);
    await aplicar(db, MIGRACION);
    assert.deepEqual(await estado(db), despues);
    assert.deepEqual(despues.funciones.filter(({ firma }) => firma !== FUNCION), antes.funciones);
    const [regla, ...otras] = despues.permisos.filter((linea) => !antes.permisos.includes(linea));
    assert.ok(regla?.startsWith(`politica favorites.${REGLA_DE_GUARDAR} INSERT {authenticated} using `), regla);
    assert.deepEqual(otras, [], "de reglas, solo esa");
    assert.deepEqual(despues.permisos.filter((linea) => linea !== regla), antes.permisos, "las que ya había no cambian");
    const nueva = despues.funciones.find(({ firma }) => firma === FUNCION);
    assert.equal(nueva?.permisos, "authenticated:EXECUTE postgres:EXECUTE service_role:EXECUTE");
    assert.equal(nueva?.forma, 't s search_path=""  TABLE(id uuid, titulo text, motivo text)', "solo lee, y contesta tres datos");
  });

  await check("no pisa una versión posterior de la función", async () => {
    await db.exec(`begin; create or replace function public.titulos_de_mis_guardados() returns table(id uuid, titulo text, motivo text)
      language sql as 'select null::uuid, null::text, null::text';`);
    try {
      await assert.rejects(db.exec(await leerDelRepo(MIGRACION)), /FRENO: titulos_de_mis_guardados ya existe con otro cuerpo/);
    } finally {
      await db.exec("rollback");
    }
  });

  await check("si el nombre de la regla ya lo tiene otra que no restringe, no se aplica nada; una de antes se corrige", async () => {
    await db.exec(`drop policy "${REGLA_DE_GUARDAR}" on public.favorites;
      create policy "${REGLA_DE_GUARDAR}" on public.favorites for insert to authenticated with check (true);`);
    await esperaError(aplicar(db, MIGRACION), /ya hay otra regla con el nombre "Se guarda lo que se ve"/, "P0001");
    await db.exec(`drop policy "${REGLA_DE_GUARDAR}" on public.favorites;
      create policy "${REGLA_DE_GUARDAR}" on public.favorites as restrictive for insert to public with check (true);`);
    await aplicar(db, MIGRACION);
    await poner(db, SILLA, "pausado");
    await esperaError(guardar(db, CARO, SILLA), new RegExp(REGLA_DE_GUARDAR), "42501");
    await poner(db, SILLA, "disponible");
  });

  await check("se guarda lo que se ve: guardar una que ya no se ve no cuenta cuál era", async () => {
    const noSeGuarda = async (caso: string) => {
      await esperaError(guardar(db, CARO, SILLA), new RegExp(REGLA_DE_GUARDAR), "42501");
      assert.deepEqual(await preguntar(db, CARO), [], caso);
    };
    for (const estatus of ["pausado", "agotado", "eliminado", "borrador"]) {
      await poner(db, SILLA, estatus);
      await noSeGuarda(estatus);
    }
    await poner(db, SILLA, "disponible");
    for (const [caso, esconder, regresar] of escondida(db, CARO)) {
      await esconder();
      await noSeGuarda(caso);
      await regresar();
    }
    await guardar(db, CARO, SILLA);
    assert.deepEqual(await enLasTablas(db, CARO), ["Silla de madera"], "disponible, se guarda como siempre");
    await poner(db, SILLA, "pausado");
    assert.deepEqual(await preguntar(db, CARO), [silla("pausado")], "y si luego la pausan, sigue sabiendo cuál era");
    await quitar(db, CARO, SILLA);
    assert.deepEqual(await enLasTablas(db, CARO), [], "quitarla no pide poder verla");
    await quitar(db, VENDE, SILLA);
    await guardar(db, VENDE, SILLA);
    await poner(db, SILLA, "disponible");
  });

  await check("lo que sigue disponible no sale: eso sí lo puede leer", async () => {
    assert.deepEqual(await preguntar(db, ANA), []);
  });

  await check("en pausa, agotada o eliminada, quien la guardó lee qué era y qué pasó", async () => {
    for (const estatus of ["pausado", "agotado", "eliminado"]) {
      await poner(db, SILLA, estatus);
      assert.deepEqual(await preguntar(db, ANA), [silla(estatus)]);
    }
    await poner(db, SILLA, "pausado");
    await poner(db, MESA, "agotado");
    assert.deepEqual(await preguntar(db, ANA), [silla("pausado"), { id: MESA, titulo: "Mesa de pino", motivo: "agotado" }]);
  });

  await check("cada quien lee solo lo que guardó", async () => {
    assert.deepEqual((await preguntar(db, BETO)).map((g) => g.id), [MESA]);
    assert.deepEqual(await preguntar(db, CARO), []);
    assert.deepEqual(await preguntar(db, null), []);
    await esperaError(preguntar(db, null, "anon"), /permission denied/, "42501");
  });

  await check("lo propio no sale: quien vende lo sigue leyendo en la tabla", async () => {
    assert.deepEqual(await preguntar(db, VENDE), []);
    assert.deepEqual(await enLasTablas(db, VENDE), ["Silla de madera"]);
  });

  await check("lo que la app esconde por otro motivo sigue escondido", async () => {
    await poner(db, MESA, "disponible");
    const borrador: ReturnType<typeof escondida>[number] =
      ["en borrador", () => poner(db, SILLA, "borrador"), () => poner(db, SILLA, "pausado")];
    for (const [caso, esconder, regresar] of [borrador, ...escondida(db, ANA)]) {
      for (const estatus of ["pausado", "agotado", "eliminado"]) {
        await poner(db, SILLA, estatus);
        await esconder();
        assert.deepEqual(await preguntar(db, ANA), [], `${caso}, ${estatus}`);
        await regresar();
      }
      await poner(db, SILLA, "pausado");
      assert.deepEqual(await preguntar(db, ANA), [silla("pausado")], caso);
    }
    // Un bloqueo entre otras dos personas no tiene que ver.
    await bloquear(db, VENDE, BETO);
    assert.deepEqual(await preguntar(db, ANA), [silla("pausado")]);
    await db.query("delete from public.user_blocks");
  });

  await check("las tablas siguen cerradas: preguntar no deja leer la publicación", async () => {
    assert.deepEqual(await enLasTablas(db, ANA), [null, "Mesa de pino"]);
    assert.deepEqual(await comoUsuario(db, ANA, async () => (await db.query("select 1 from public.products_services where id = $1", [SILLA])).rows), []);
    assert.deepEqual(await comoUsuario(db, ANA, async () => (await db.query("select 1 from public.favorites where usuario_id <> $1", [ANA])).rows), []);
  });

  await check("la reversión quita la función y su regla, y deja lo demás", async () => {
    await revertir(db, REVERSION);
    await revertir(db, REVERSION);
    assert.deepEqual(await estado(db), antes);
    await aplicar(db, MIGRACION);
  });

  await check("al cerrar la cuenta de quien vende se va lo guardado: no queda ni el título", async () => {
    assert.deepEqual(await preguntar(db, ANA), [silla("pausado")]);
    await db.query("delete from auth.users where id = $1", [VENDE]);
    assert.deepEqual(await preguntar(db, ANA), []);
    assert.deepEqual(await enLasTablas(db, ANA), []);
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
