// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231005000_una_solicitud_se_publica_con_su_funcion: una solicitud se publica con create_purchase_request_v2, y
// leerla, cerrarla y ofertar siguen igual.
//
// Las tablas, sus reglas, sus permisos y la funcion salen de las migraciones que los crearon. Sin PostGIS: un punto es un point.
//
//   pnpm exec tsx scripts/test-publicar-solicitud-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir } from "./lib/pglite-moderacion";
import { crearBaseSolicitudes, ofertar } from "./lib/pglite-solicitudes";

const NOMBRE = "20261231005000_una_solicitud_se_publica_con_su_funcion";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const FIRMA = "(uuid,text,float8,float8,text[],text,numeric,text,integer)";

/** Lo que manda «Publicar solicitud». */
const PUBLICAR = "select public.create_purchase_request_v2($1, $2, 19.04, -98.2, array['hogar'], 'De madera', 300, null, 72) as id";
const DIRECTO = `insert into public.purchase_requests (id, buyer_id, title, ubicacion_geo, expires_at)
  values ($1, $2, 'Busco silla', point(-98.2, 19.04)::public.geography, now() + interval '3 days')`;
const NO_PUEDE = /permission denied for table purchase_requests/;

/** La base como quedo despues de 20261231002600, con la funcion que publica. */
async function crearBase(): Promise<PGlite> {
  const db = await crearBaseSolicitudes();
  await aplicar(db, "supabase/migrations/20261231000100_solicitudes_para_quien_oferto.sql");
  await aplicar(db, "supabase/migrations/20261231002100_una_solicitud_solo_se_cierra.sql");
  const publicar = await leerDelRepo("supabase/migrations/20261014054632_solicitudes_categorias_atomicas_feed.sql");
  const desde = publicar.indexOf("CREATE TABLE IF NOT EXISTS vicino_guard.request_creation_operations(");
  const fin = `GRANT EXECUTE ON FUNCTION public.create_purchase_request_v2${FIRMA} TO authenticated;`;
  const hasta = publicar.indexOf(fin);
  assert.ok(desde > 0 && hasta > desde, "la funcion que publica ya no esta en su migracion");
  await db.exec(`
    alter table public.categories add column if not exists slug text, add column if not exists nombre text, add column if not exists activo boolean default true;
    insert into public.categories (id, slug, nombre, activo) values (gen_random_uuid(), 'hogar', 'Hogar', true);
    ${publicar.slice(desde, hasta + fin.length)}
    alter policy purchase_requests_insert on public.purchase_requests with check (
      (select auth.uid()) is not null and buyer_id = (select auth.uid()) and not (select vicino_guard.cuenta_suspendida()));`);
  return db;
}

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBase();
  try {
    const [duena, beto] = [await nuevoPerfil(db), await nuevoPerfil(db)];
    const antes = await estado(db);
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const publicar = async (quien: string, id = randomUUID()) =>
      (await comoUsuario(db, quien, () => db.query<{ id: string }>(PUBLICAR, [id, "Busco silla"]))).rows[0]?.id;

    await check("se aplica, y otra vez encima; solo cambian su regla para agregar y el permiso", async () => {
      assert.doesNotMatch(await leerDelRepo(MIGRACION), /delete|drop|truncate/i);
      await aplicar(db, MIGRACION);
      const despues = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
      assert.deepEqual(despues.funciones, antes.funciones);
      assert.deepEqual(despues.permisos.filter((linea) => !antes.permisos.includes(linea)),
        ["politica purchase_requests.purchase_requests_insert INSERT {public} using  check false"]);
      const quitados = antes.permisos.filter((linea) => !despues.permisos.includes(linea));
      assert.equal(quitados.length, 2, quitados.join("\n"));
      assert.ok(quitados.includes("tabla public.purchase_requests authenticated:INSERT"));
    });

    await prueba("con su funcion se publica igual, una sola vez, y su duena la lee y la cierra", async () => {
      const id = await publicar(duena);
      assert.equal(await publicar(duena, id), id);
      await comoUsuario(db, duena, async () => {
        const { rows } = await db.query("select title, status::text from public.purchase_requests where buyer_id = $1", [duena]);
        assert.deepEqual(rows, [{ title: "Busco silla", status: "open" }]);
      });
      assert.equal((await db.query("select 1 from public.purchase_request_categories where request_id = $1", [id])).rows.length, 1);
      assert.equal((await ofertar(db, beto, id!)).length, 1);
      const cierra = await comoUsuario(db, duena, () =>
        db.query("update public.purchase_requests set status = 'closed' where id = $1 returning id", [id]));
      assert.equal(cierra.rows.length, 1);
    });

    await prueba("agregar la fila a mano no se puede, ni a su nombre, ni al de otra persona, ni sin sesion", async () => {
      for (const [quien, de] of [[duena, duena], [duena, beto], [null, duena]] as const) {
        await comoUsuario(db, quien, () => rechaza(db, DIRECTO, [randomUUID(), de], "42501", NO_PUEDE), quien ? "authenticated" : "anon");
      }
      await comoUsuario(db, duena, () => rechaza(
        db, "insert into public.purchase_requests (title) values ('Busco silla')", [], "42501", NO_PUEDE));
    });

    await prueba("aunque alguien devuelva el permiso, la regla no deja pasar", async () => {
      await db.exec("grant insert on public.purchase_requests to authenticated");
      await comoUsuario(db, duena, () => rechaza(db, DIRECTO, [randomUUID(), duena], "42501", /row-level security/));
    });

    await prueba("con la cuenta suspendida o sin sesion la funcion sigue diciendo que no, y el servidor agrega", async () => {
      await db.query("update public.profiles set is_hidden = true where id = $1", [beto]);
      await comoUsuario(db, beto, () => rechaza(db, PUBLICAR, [randomUUID(), "Busco silla"], "42501", /no puede publicar/));
      await comoUsuario(db, null, () => rechaza(db, PUBLICAR, [randomUUID(), "Busco silla"], "42501", /permission denied/), "anon");
      await comoUsuario(db, null, () => db.query(DIRECTO, [randomUUID(), duena]), "service_role");
    });

    await check("se niega si hay otra regla para agregar o si la funcion corre con los permisos de quien la llama", async () => {
      await revertir(db, REVERSION);
      for (const [cambio, deshacer, dice] of [
        ["create policy otra on public.purchase_requests for insert with check (true)", "drop policy otra on public.purchase_requests", /reglas para agregar/],
        ["create policy otra on public.purchase_requests for all using (true)", "drop policy otra on public.purchase_requests", /reglas para agregar/],
        [`alter function vicino_guard.create_purchase_request_v2${FIRMA} security invoker`,
          `alter function vicino_guard.create_purchase_request_v2${FIRMA} security definer`, /la funcion que las publica/],
      ] as const) {
        await db.exec(cambio);
        await assert.rejects(aplicar(db, MIGRACION), dice);
        await db.exec(deshacer);
      }
    });

    await check("el regreso deja todo como estaba, se puede repetir y la migracion vuelve a entrar", async () => {
      await aplicar(db, MIGRACION);
      const aplicada = await estado(db);
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
      }
      await deshaciendo(db, async () => { await comoUsuario(db, duena, () => db.query(DIRECTO, [randomUUID(), duena])); });
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), aplicada);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
