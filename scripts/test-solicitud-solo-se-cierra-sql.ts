// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231002100_una_solicitud_solo_se_cierra: quien la pidio la cierra mientras sigue abierta, y no le cambia nada mas.
// La tarea que las vence y el servidor siguen igual.
//
// Las tablas, sus reglas y sus permisos salen de las migraciones que los crearon; la orden de la tarea, de la suya.
//
//   pnpm exec tsx scripts/test-solicitud-solo-se-cierra-sql.ts
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir } from "./lib/pglite-moderacion";
import { crearBaseSolicitudes, nuevaSolicitud, ofertar } from "./lib/pglite-solicitudes";

const NOMBRE = "20261231002100_una_solicitud_solo_se_cierra";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

/** Lo que manda «Cerrar solicitud». */
const CERRAR = "update public.purchase_requests set status = 'closed' where id = $1 and buyer_id = $2 and status = 'open' returning id";
const NO_PUEDE = /permission denied for table purchase_requests/;
const NO_PASA = /row-level security/;

async function main() {
  const { check, terminar } = crearMarcador();
  const db: PGlite = await crearBaseSolicitudes();
  try {
    await aplicar(db, "supabase/migrations/20261231000100_solicitudes_para_quien_oferto.sql");
    const [duena, beto, otra] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
    const escribe = async (rol: string) => (await db.query<{ c: string }>(
      `select attname::text as c from pg_attribute where attrelid = 'public.purchase_requests'::regclass and attnum > 0 and not attisdropped
        and has_column_privilege($1, attrelid, attnum, 'UPDATE') order by 1`, [rol])).rows.map((f) => f.c);
    const fila = async (id: string) => (await db.query("select * from public.purchase_requests where id = $1", [id])).rows[0];
    const estatus = async (id: string) => (await fila(id) as { status: string }).status;
    const conEstado = async (valor: string) => {
      const id = await nuevaSolicitud(db, duena);
      await db.query("update public.purchase_requests set status = $2::public.request_status where id = $1", [id, valor]);
      return id;
    };
    const antes = { ...(await estado(db)), columnas: await escribe("authenticated") };
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    await check("el texto no lleva ninguna orden de borrar, y una columna que ya no existe no la detiene", () => deshaciendo(db, async () => {
      assert.doesNotMatch(await leerDelRepo(MIGRACION), /delete|drop|truncate/i);
      await db.exec("alter table public.purchase_requests add column sobra int; alter table public.purchase_requests drop column sobra");
      await db.exec(await leerDelRepo(MIGRACION));
      assert.deepEqual(await escribe("authenticated"), ["status"]);
    }));

    await check("se aplica, y otra vez encima; solo cambian su regla de escritura y las columnas que se escriben", async () => {
      await aplicar(db, MIGRACION);
      const despues = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
      assert.deepEqual(despues.funciones, antes.funciones);
      const cambian = despues.permisos.filter((linea) => !antes.permisos.includes(linea));
      assert.equal(cambian.length, 2, cambian.join("\n"));
      assert.equal(cambian[0], "columna public.purchase_requests.status authenticated:UPDATE");
      assert.match(cambian[1]!, /^politica purchase_requests\.purchase_requests_update UPDATE \{public\} /);
      assert.deepEqual(await escribe("authenticated"), ["status"]);
      assert.deepEqual(await escribe("anon"), []);
      assert.deepEqual(await escribe("service_role"), antes.columnas);
    });

    await prueba("quien la pidio la cierra una vez, aunque ya se le haya pasado la hora, y quien oferto recibe su aviso", async () => {
      const [id, tarde] = [await nuevaSolicitud(db, duena), await nuevaSolicitud(db, duena)];
      await ofertar(db, beto, id);
      await db.query("update public.purchase_requests set created_at = now() - interval '4 days', expires_at = now() - interval '1 minute' where id = $1", [tarde]);
      for (const cual of [id, tarde]) {
        const cerrar = async (quien: string) => (await comoUsuario(db, quien, () => db.query(CERRAR, [cual, quien]))).rows.length;
        assert.equal(await cerrar(otra), 0);
        const ajena = await comoUsuario(db, otra, () => db.query("update public.purchase_requests set status = 'closed' where id = $1 returning id", [cual]));
        assert.equal(ajena.rows.length, 0);
        assert.equal(await cerrar(duena), 1);
        assert.equal(await cerrar(duena), 0);
        assert.equal(await estatus(cual), "closed");
      }
      const { rows } = await db.query("select 1 from public.notifications where user_id = $1 and titulo = 'Solicitud cerrada'", [beto]);
      assert.equal(rows.length, 1);
    });

    await prueba("cerrada o vencida, se queda asi", async () => {
      for (const valor of ["closed", "expired"]) {
        const id = await conEstado(valor);
        for (const nuevo of ["open", "closed", "expired"]) {
          const { rows } = await comoUsuario(db, duena, () => db.query(
            "update public.purchase_requests set status = $2::public.request_status where id = $1 returning id", [id, nuevo]));
          assert.equal(rows.length, 0, `${valor} -> ${nuevo}`);
        }
        assert.equal(await estatus(id), valor);
      }
    });

    await prueba("abierta, solo pasa a cerrada: vencerla es de la tarea", async () => {
      const id = await nuevaSolicitud(db, duena);
      for (const nuevo of ["open", "expired"]) {
        await comoUsuario(db, duena, () => rechaza(
          db, "update public.purchase_requests set status = $2::public.request_status where id = $1", [id, nuevo], "42501", NO_PASA));
      }
      assert.equal(await estatus(id), "open");
    });

    await prueba("lo demas queda como se publico, tambien al cerrarla", async () => {
      const id = await nuevaSolicitud(db, duena);
      const igual = await fila(id);
      const cambios: Record<string, string> = {
        id: "gen_random_uuid()", buyer_id: `'${otra}'`, created_at: "now()", expires_at: "now() + interval '1 year'", title: "'Otra cosa'",
        description: "'Otra'", budget_estimated: "1", image_url: "'https://a/1.jpg'", ubicacion_geo: "null", updated_at: "now()",
      };
      assert.deepEqual(Object.keys(cambios).sort(), antes.columnas.filter((c) => c !== "status"), "todas las columnas");
      for (const [columna, valor] of Object.entries(cambios)) {
        for (const extra of ["", ", status = 'closed'"]) {
          await comoUsuario(db, duena, () => rechaza(
            db, `update public.purchase_requests set ${columna} = ${valor}${extra} where id = $1`, [id], "42501", NO_PUEDE));
        }
      }
      assert.deepEqual(await fila(id), igual);
    });

    await prueba("ni sin sesion, ni con la cuenta suspendida", async () => {
      const id = await nuevaSolicitud(db, duena);
      await comoUsuario(db, null, () => rechaza(db, CERRAR, [id, duena], "42501", NO_PUEDE), "anon");
      await db.query("update public.profiles set is_hidden = true where id = $1", [duena]);
      await comoUsuario(db, duena, () => rechaza(db, CERRAR, [id, duena], "42501", NO_PASA));
    });

    await prueba("la tarea vence las que ya pasaron de su hora, y el servidor sigue pudiendo corregir una", async () => {
      const cron = (await leerDelRepo("supabase/migrations/20260826190000_cron_expire_purchase_requests.sql")).match(/\$job\$([\s\S]*?)\$job\$/);
      assert.ok(cron?.[1], "la orden de la tarea ya no esta en su migracion");
      const [vencida, vigente] = [await nuevaSolicitud(db, duena), await nuevaSolicitud(db, duena)];
      await db.query("update public.purchase_requests set created_at = now() - interval '4 days', expires_at = now() - interval '1 minute' where id = $1", [vencida]);
      await db.exec(cron[1]);
      assert.equal(await estatus(vencida), "expired");
      assert.equal(await estatus(vigente), "open");
      await comoUsuario(db, null, () => db.query(
        "update public.purchase_requests set status = 'open', expires_at = now() + interval '1 day', title = 'Corregida' where id = $1", [vencida]), "service_role");
      assert.equal(await estatus(vencida), "open");
    });

    await check("se niega si hay otra regla de escritura o si la suya ya no mira la suspension", async () => {
      await revertir(db, REVERSION);
      for (const [cambio, deshacer] of [
        ["create policy otra on public.purchase_requests for update using (true)", "drop policy otra on public.purchase_requests"],
        ["create policy otra on public.purchase_requests for all using (true)", "drop policy otra on public.purchase_requests"],
        ["alter policy purchase_requests_update on public.purchase_requests with check (buyer_id = auth.uid())", ""],
      ] as const) {
        await db.exec(cambio);
        await assert.rejects(aplicar(db, MIGRACION), /no son las revisadas/);
        if (deshacer) await db.exec(deshacer);
      }
      await revertir(db, REVERSION);
    });

    await check("el regreso deja todo como estaba, se puede repetir y la migracion vuelve a entrar", async () => {
      await aplicar(db, MIGRACION);
      const aplicada = await estado(db);
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual({ ...(await estado(db)), columnas: await escribe("authenticated") }, antes);
      }
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), aplicada);
      assert.deepEqual(await escribe("authenticated"), ["status"]);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
