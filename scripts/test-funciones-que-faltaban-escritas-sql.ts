// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231002300_cuatro_funciones_que_faltaban_escritas: donde faltan, nacen iguales a las de produccion y con sus
// permisos; donde ya estan, no se tocan; y si una es otra, la migracion se detiene.
//
//   pnpm exec tsx scripts/test-funciones-que-faltaban-escritas-sql.ts
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, darRol, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, deshaciendo, leerDelRepo, rechaza, revertir } from "./lib/pglite-moderacion";
import { definicion, foto, md5DelCuerpo } from "./lib/probar-migracion";

const NOMBRE = "20261231002300_cuatro_funciones_que_faltaban_escritas";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

/** La huella del cuerpo en produccion el 28-dic-2026, y quien la llama. */
const VIVAS: Readonly<Record<string, readonly [cuerpo: string, permisos: string]>> = {
  "public.increment_product_view(uuid)": ["76b70f3eb34463bf814706f44de91f14", "anon,authenticated,postgres,service_role"],
  "public.get_my_profile()": ["1f3f6e3a106b468c4e5d504e3c97bec0", "authenticated,postgres,service_role"],
  "public.admin_list_users()": ["b376f91149a2f5c80104eaea52b4dd4e", "authenticated,postgres,service_role"],
  "public.admin_get_user(uuid)": ["93b48f57a9c43f78c24fb11b2b1c7f5a", "authenticated,postgres,service_role"],
};
const FIRMAS = Object.keys(VIVAS);

async function main() {
  const { check, terminar } = crearMarcador();
  const db: PGlite = await crearBaseModeracion();
  try {
    await db.exec(`alter table public.products_services add column if not exists estatus text default 'disponible',
                     add column if not exists vistas_count int default 0;
                   alter table public.profiles add column if not exists created_at timestamptz default now();`);
    const [ana, beto, admin] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
    await darRol(db, admin, "admin");
    const antes = await foto(db);
    /** Quien la puede llamar. Con PUBLIC saldria '-'. */
    const permisos = async (firma: string) => (await db.query<{ r: string }>(
      `select string_agg(case when a.grantee = 0 then '-' else a.grantee::regrole::text end, ',' order by a.grantee::regrole::text) as r
         from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = $1::regprocedure and a.privilege_type = 'EXECUTE'`, [firma])).rows[0]?.r;
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    await check("en una base que no las trae, nacen iguales a las de produccion y con sus permisos", async () => {
      await aplicar(db, MIGRACION);
      for (const [firma, [cuerpo, quienes]] of Object.entries(VIVAS)) {
        assert.equal(await md5DelCuerpo(db, firma), cuerpo, firma);
        assert.equal(await permisos(firma), quienes, firma);
      }
      const despues = await foto(db);
      assert.deepEqual(despues.filter((linea) => !antes.includes(linea)).length, FIRMAS.length);
      assert.equal(despues.length, antes.length + FIRMAS.length);
    });

    await check("donde ya estan no cambia nada, ni sus saltos de linea ni sus permisos, y el regreso tampoco las toca", async () => {
      // Como estan en produccion: con los saltos de linea de Windows.
      for (const firma of FIRMAS) await db.exec((await definicion(db, firma)).replace(/\r?\n/g, "\r\n"));
      const crudas = async () => (await db.query(
        "select oid::regprocedure::text as f, prosrc, proacl::text as a, proconfig from pg_proc where oid = any($1::regprocedure[]) order by 1", [FIRMAS])).rows;
      const vivas = await crudas();
      assert.ok(vivas.every((f) => (f as { prosrc: string }).prosrc.includes("\r\n")));
      await aplicar(db, MIGRACION);
      assert.deepEqual(await crudas(), vivas);
      for (let vez = 0; vez < 2; vez++) await revertir(db, REVERSION);
      assert.deepEqual(await crudas(), vivas);
      const { rows } = await db.query("select 1 from supabase_migrations.schema_migrations where version = $1", [NOMBRE.slice(0, 14)]);
      assert.equal(rows.length, 0);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await crudas(), vivas);
    });

    await check("si una tiene otro texto, otros permisos u otra forma de correr, se detiene", async () => {
      const mia = "public.get_my_profile()";
      const sql = await leerDelRepo(MIGRACION);
      for (const cambio of [
        (await definicion(db, mia)).replace("unauthenticated", "otra cosa"),
        `grant execute on function ${mia} to anon`,
        `revoke execute on function ${mia} from authenticated`,
        `alter function ${mia} security invoker`,
        `alter function ${mia} reset search_path`,
        "revoke execute on function public.increment_product_view(uuid) from anon",
      ]) {
        await deshaciendo(db, async () => {
          await db.exec(cambio);
          await assert.rejects(db.exec(sql), /FRENO: \S+ no es la conocida/, cambio.slice(0, 80));
        });
      }
    });

    await prueba("una vista se suma, tambien sin sesion, y solo a una publicacion disponible y visible", async () => {
      const nueva = async (estatus: string, oculta: boolean) => (await db.query<{ id: string }>(
        "insert into public.products_services (creador_id, estatus, is_hidden) values ($1, $2, $3) returning id", [ana, estatus, oculta])).rows[0]!.id;
      for (const [id, vistas] of [[await nueva("disponible", false), 2], [await nueva("vendido", false), 0], [await nueva("disponible", true), 0]] as const) {
        const ver = () => db.query("select public.increment_product_view($1)", [id]);
        await comoUsuario(db, null, ver, "anon");
        await comoUsuario(db, beto, ver);
        assert.equal((await db.query<{ v: number }>("select vistas_count as v from public.products_services where id = $1", [id])).rows[0]?.v, vistas);
      }
    });

    await prueba("cada quien lee su perfil, y los demas solo quien administra", async () => {
      const ids = async (quien: string, sql: string, params: unknown[] = []) =>
        (await comoUsuario(db, quien, () => db.query<{ id: string }>(sql, params))).rows.map((f) => f.id);
      assert.deepEqual(await ids(ana, "select id from public.get_my_profile()"), [ana]);
      assert.deepEqual((await ids(admin, "select id from public.admin_list_users()")).sort(), [ana, beto, admin].sort());
      assert.deepEqual(await ids(admin, "select id from public.admin_get_user($1)", [beto]), [beto]);
      await comoUsuario(db, ana, async () => {
        await rechaza(db, "select id from public.admin_list_users()", [], "P0001", /requiere admin/);
        await rechaza(db, "select id from public.admin_get_user($1)", [ana], "P0001", /requiere admin/);
      });
      await comoUsuario(db, null, async () => {
        for (const llamada of ["get_my_profile()", "admin_list_users()", `admin_get_user('${ana}')`]) {
          await rechaza(db, `select id from public.${llamada}`, [], "42501", /permission denied for function/);
        }
      }, "anon");
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
