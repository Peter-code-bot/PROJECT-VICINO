// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231004300_una_verificacion_abierta_por_persona: cada persona tiene a lo mas una solicitud por decidir. La segunda contesta
// 23505, que la pantalla lee como «ya la recibimos». El historial de solicitudes decididas no cuenta.
//
// PGlite tiene una sola conexion: dos envios a la vez se prueban uno detras de otro, y aparte que cada uno toma su turno.
//
//   pnpm exec tsx scripts/test-una-verificacion-abierta-sql.ts
import assert from "node:assert/strict";
import { comoUsuario, darRol, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, crearBaseModeracion, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir,
} from "./lib/pglite-moderacion";

const NOMBRE = "20261231004300_una_verificacion_abierta_por_persona";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const FUNCION = "vicino_guard.una_verificacion_abierta()";

const CREAR = `insert into public.seller_verification (user_id, status, ine_front_url, ine_back_url, selfie_url, submitted_at)
  values ($1, $2::public.verification_status, 'frente', 'reverso', 'selfie', now()) returning id`;
const PONER = "update public.seller_verification set status = $2::public.verification_status, submitted_at = now() where id = $1 returning id";
const YA_HAY = /^Ya hay una solicitud por decidir$/;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseModeracion();
  try {
    const propios = (await leerDelRepo("supabase/migrations/20260320000002_profiles.sql"))
      .match(/CREATE POLICY "Users can view own roles"[\s\S]*?;/);
    assert.ok(propios, "ya no esta la politica de los roles propios");
    await db.exec(`${propios[0]} grant select on public.user_roles to authenticated;`);
    for (const archivo of ["20260826150000_seller_verification_no_self_approval", "20260826151000_seller_verification_insert_pending_only"]) {
      await db.exec(await leerDelRepo(`supabase/migrations/${archivo}.sql`));
    }
    const [ana, beto, admin] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
    await darRol(db, admin, "admin");

    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const crear = async (dueno: string, status: string | null) =>
      (await db.query<{ id: string }>(CREAR, [dueno, status])).rows[0]?.id ?? "";
    const envia = (quien: string, status: string | null = "pending") => comoUsuario(db, quien, () => crear(quien, status));
    const yaHay = (quien: string, sql: string, parametros: unknown[]) =>
      comoUsuario(db, quien, () => rechaza(db, sql, parametros, "23505", YA_HAY));

    const antes = await estado(db);

    // Beto trae dos por decidir desde antes: la migracion no las toca ni se detiene por ellas.
    const [vieja, reciente] = [await crear(beto, "pending"), await crear(beto, null)];

    await check("se aplica con lo que haya, se puede repetir y solo agrega el disparador y su funcion", async () => {
      await aplicar(db, MIGRACION);
      const despues = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
      const nuevas = despues.funciones.filter((f) => !antes.funciones.some((a) => a.firma === f.firma));
      assert.deepEqual(nuevas.map((f) => [f.firma, f.permisos]), [[FUNCION, "postgres:EXECUTE"]]);
      assert.match(nuevas[0]?.forma ?? "", /^f v search_path="" /, "corre con los permisos de quien escribe");
      const lineas = despues.permisos.filter((l) => !antes.permisos.includes(l));
      assert.equal(lineas.length, 1);
      assert.match(lineas[0] ?? "", /^disparador .*una_verificacion_abierta_trg/);
    });

    await prueba("la primera entra; la segunda, desde otro dispositivo, no", async () => {
      for (const [primera, segunda] of [["pending", "pending"], [null, "pending"], ["pending", null]] as const) {
        const quien = await nuevoPerfil(db);
        await envia(quien, primera);
        await yaHay(quien, CREAR, [quien, segunda]);
        const { rows } = await db.query("select id from public.seller_verification where user_id = $1", [quien]);
        assert.equal(rows.length, 1);
      }
    });

    await prueba("cada envio toma su turno por persona antes de mirar", async () => {
      await envia(ana);
      const { rows } = await db.query<{ n: number }>(
        "select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted");
      assert.equal(rows[0]?.n, 1);
    });

    await prueba("ya decidida la anterior, se puede mandar otra", async () => {
      for (const status of ["rejected", "approved"]) {
        const quien = await nuevoPerfil(db);
        await crear(quien, status);
        assert.ok(await envia(quien));
      }
    });

    // La hora va aparte: dentro de una transaccion todas las filas nacen con la misma.
    const naceHace = (id: string, minutos: number) =>
      db.query("update public.seller_verification set created_at = now() - make_interval(mins => $2) where id = $1", [id, minutos]);

    await prueba("volver a mandar la misma se puede siempre; reabrir una anterior con otra por decidir, no", async () => {
      const decidida = await crear(ana, "rejected");
      await naceHace(decidida, 10);
      const abierta = await envia(ana);
      await comoUsuario(db, ana, async () => {
        assert.equal((await db.query(PONER, [abierta, "pending"])).rows.length, 1);
        assert.equal((await db.query(PONER, [abierta, null])).rows.length, 1);
      });
      await yaHay(ana, PONER, [decidida, "pending"]);
      await db.query(PONER, [abierta, "rejected"]);
      await comoUsuario(db, ana, async () => {
        assert.equal((await db.query(PONER, [decidida, "pending"])).rows.length, 1);
      });
    });

    await prueba("la mas reciente, que es la de la pantalla, se vuelve a mandar aunque quede una anterior por decidir", async () => {
      for (const status of ["rejected", "approved"]) {
        const quien = await nuevoPerfil(db);
        const ultima = await crear(quien, status);
        await naceHace(await crear(quien, "pending"), 10);
        await comoUsuario(db, quien, async () => {
          assert.equal((await db.query(PONER, [ultima, "pending"])).rows.length, 1, status);
        });
        await yaHay(quien, CREAR, [quien, "pending"]);
      }
    });

    await prueba("lo de una persona no estorba a otra, ni dice si la tiene", async () => {
      await envia(ana);
      assert.ok(await envia(await nuevoPerfil(db)));
      const ajena = await nuevoPerfil(db);
      await comoUsuario(db, ajena, () => rechaza(db, CREAR, [ana, "pending"], "42501", /row-level security/));
    });

    await prueba("las repetidas de antes se pueden cambiar y decidir", async () => {
      await comoUsuario(db, beto, async () => {
        for (const id of [vieja, reciente]) assert.equal((await db.query(PONER, [id, "pending"])).rows.length, 1);
      });
      for (const id of [vieja, reciente]) {
        assert.equal((await comoUsuario(db, null, () => db.query(PONER, [id, "rejected"]), "service_role")).rows.length, 1);
      }
    });

    await check("la reversion quita la regla, y se puede repetir", async () => {
      await revertir(db, REVERSION);
      await revertir(db, REVERSION);
      assert.deepEqual(await estado(db), antes);
      await deshaciendo(db, async () => {
        await envia(ana);
        assert.ok(await envia(ana));
      });
      await aplicar(db, MIGRACION);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
