/**
 * La página de una tienda dice cuántas personas la siguen y a cuántas sigue, con una sola llamada (20261229000500).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. La tabla y sus políticas salen de la migración que la
 * creó, y cada llamada entra con el rol del cliente.
 *
 *   pnpm exec tsx scripts/test-contar-seguidores-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, esperaError, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, estado, leerDelRepo, revertir } from "./lib/pglite-moderacion";

const MIGRACION = "supabase/migrations/20261229000500_contar_seguidores.sql";
const REVERSION = "docs/rollback/20261229000500_contar_seguidores_rollback.sql";
const FUNCION = "public.contar_seguidores(uuid)";

async function base(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  await db.exec(await leerDelRepo("supabase/migrations/20260528000005_store_follows.sql"));
  await db.exec("grant select, insert, update, delete on public.store_follows to anon, authenticated;");
  return db;
}

/** Como lo pide la página de la tienda. */
const contar = (db: PGlite, cuenta: string | null, quien: string | null = null) =>
  comoUsuario(db, quien, async () => {
    const { rows } = await db.query<{ seguidores: number; siguiendo: number }>("select * from public.contar_seguidores($1)", [cuenta]);
    assert.equal(rows.length, 1, "siempre un renglón");
    return rows[0]!;
  }, quien ? "authenticated" : "anon");

const seguir = (db: PGlite, quien: string, tienda: string) =>
  comoUsuario(db, quien, () => db.query("insert into public.store_follows (follower_id, store_id) values ($1, $2)", [quien, tienda]));

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await base();
  const antes = await estado(db);
  const [ana, beto, caro, visita] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];

  await check("la migración se aplica, y otra vez sobre sí misma; solo agrega la función", async () => {
    await aplicar(db, MIGRACION);
    const despues = await estado(db);
    await aplicar(db, MIGRACION);
    assert.deepEqual(await estado(db), despues);
    assert.deepEqual(despues.funciones.filter((f) => f.firma !== FUNCION), antes.funciones);
    assert.deepEqual(despues.permisos, antes.permisos);
    const nueva = despues.funciones.find((f) => f.firma === FUNCION);
    assert.equal(nueva?.permisos, "anon:EXECUTE authenticated:EXECUTE postgres:EXECUTE service_role:EXECUTE");
    assert.equal(nueva?.forma, 't s search_path="" p_cuenta uuid TABLE(seguidores integer, siguiendo integer)', "solo lee, y contesta números");
  });

  await check("cuenta a quienes la siguen y a quienes sigue, cada número en su lugar", async () => {
    assert.deepEqual(await contar(db, ana), { seguidores: 0, siguiendo: 0 });
    await seguir(db, beto, ana);
    await seguir(db, caro, ana);
    await seguir(db, ana, beto);
    // Con y sin cuenta, y a la propia tienda, se le dice lo mismo.
    for (const quien of [null, visita, ana, beto]) {
      assert.deepEqual(await contar(db, ana, quien), { seguidores: 2, siguiendo: 1 });
      assert.deepEqual(await contar(db, beto, quien), { seguidores: 1, siguiendo: 1 });
      assert.deepEqual(await contar(db, caro, quien), { seguidores: 0, siguiendo: 1 });
    }
  });

  await check("no depende de lo que pueda leer quien visita", async () => {
    await db.exec("begin; alter policy \"Anyone can view store follows\" on public.store_follows using (false); revoke all on public.store_follows from anon;");
    try {
      const { rows } = await db.query<{ n: number }>("select count(*)::int as n from public.store_follows");
      assert.equal(rows[0]?.n, 3);
      for (const quien of [null, visita]) assert.deepEqual(await contar(db, ana, quien), { seguidores: 2, siguiendo: 1 });
    } finally {
      await db.exec("rollback");
    }
  });

  await check("dejar de seguir baja el número", async () => {
    await comoUsuario(db, caro, () => db.query("delete from public.store_follows where follower_id = $1 and store_id = $2", [caro, ana]));
    assert.deepEqual(await contar(db, ana), { seguidores: 1, siguiendo: 1 });
    assert.deepEqual(await contar(db, caro), { seguidores: 0, siguiendo: 0 });
  });

  await check("una cuenta que no existe, o ninguna, da cero y cero", async () => {
    assert.deepEqual(await contar(db, randomUUID()), { seguidores: 0, siguiendo: 0 });
    assert.deepEqual(await contar(db, null), { seguidores: 0, siguiendo: 0 });
  });

  await check("la reversión la quita y no toca a quién sigue nadie", async () => {
    const siguen = async () => (await db.query("select follower_id, store_id from public.store_follows order by 1, 2")).rows;
    const lista = await siguen();
    await revertir(db, REVERSION);
    assert.deepEqual(await estado(db), antes);
    assert.deepEqual(await siguen(), lista);
    await esperaError(contar(db, ana), /function public\.contar_seguidores\(unknown\) does not exist|does not exist/, "42883");
  });

  await check("si ya hay otra versión, no la pisa", async () => {
    await db.exec(`create function public.contar_seguidores(p_cuenta uuid) returns table (seguidores integer, siguiendo integer)
      language sql as $otra$ select 7, 7 $otra$;`);
    await esperaError(aplicar(db, MIGRACION), /FRENO: contar_seguidores ya existe con otro cuerpo/, "P0001");
    assert.deepEqual(await contar(db, ana), { seguidores: 7, siguiendo: 7 });
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
