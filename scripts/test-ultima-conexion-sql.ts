// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// 20261231001400_ultima_conexion_no_publica: la ultima conexion guardada de un perfil la lee solo el servidor. Lo demas del perfil
// se sigue leyendo igual, la migracion se puede repetir y se frena si el permiso viene de la tabla entera.
//
//   pnpm exec tsx scripts/test-ultima-conexion-sql.ts
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { aplicar, crearMarcador, leerDelRepo, revertir } from "./lib/pglite-moderacion";

const NOMBRE = "20261231001400_ultima_conexion_no_publica";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

type Rol = "anon" | "authenticated" | "service_role";
const DE_FUERA = ["anon", "authenticated"] as const;

async function crearBase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key, name text);
    create table public.profiles (id int, username text, last_seen_at timestamptz);
    insert into public.profiles values (1, 'a', now());
    grant select on public.profiles to service_role;
    grant select (id, username, last_seen_at) on public.profiles to anon, authenticated;`);
  return db;
}

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBase();
  /** Si ese rol lee esa columna. Solo cuenta como «no» el rechazo por permiso. */
  const lee = async (rol: Rol, columna: string): Promise<boolean> => {
    await db.exec(`set role ${rol}`);
    try {
      await db.query(`select ${columna} from public.profiles`);
      return true;
    } catch (error) {
      assert.equal((error as { code?: string }).code, "42501");
      return false;
    } finally {
      await db.exec("reset role");
    }
  };
  const anotada = async () =>
    (await db.query("select 1 from supabase_migrations.schema_migrations where version = '20261231001400'")).rows.length;

  try {
    await check("se aplica dos veces, y solo el servidor lee la ultima conexion", async () => {
      for (let vez = 0; vez < 2; vez++) {
        await aplicar(db, MIGRACION);
        for (const rol of DE_FUERA) {
          assert.equal(await lee(rol, "last_seen_at"), false, rol);
          assert.equal(await lee(rol, "id, username"), true, `${rol}: lo demas se sigue leyendo`);
        }
        assert.equal(await lee("service_role", "last_seen_at"), true);
        assert.equal(await anotada(), 1);
      }
    });

    await check("el regreso devuelve el permiso y quita su renglon; se puede repetir, y la migracion vuelve a entrar", async () => {
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        for (const rol of DE_FUERA) assert.equal(await lee(rol, "last_seen_at"), true, rol);
        assert.equal(await anotada(), 0);
      }
      await aplicar(db, MIGRACION);
      for (const rol of DE_FUERA) assert.equal(await lee(rol, "last_seen_at"), false, rol);
    });

    await check("con permiso de tabla entera no se aplica nada", async () => {
      await revertir(db, REVERSION);
      await db.exec("grant select on public.profiles to anon");
      await assert.rejects(aplicar(db, MIGRACION), /No se aplica nada/);
      assert.equal(await lee("authenticated", "last_seen_at"), true, "se deshizo todo");
      assert.equal(await anotada(), 0);
    });

    await check("si se perdiera un permiso que debe quedarse, tampoco", async () => {
      await db.exec("revoke select on public.profiles from anon; grant select (id, last_seen_at) on public.profiles to anon");
      await assert.rejects(aplicar(db, MIGRACION), /Se perdio un permiso/);
    });

    await check("el texto no lleva ninguna orden de borrar, ni su propia transaccion", async () => {
      const sql = await leerDelRepo(MIGRACION);
      assert.doesNotMatch(sql, /\b(?:delete|drop|truncate)\b/i);
      assert.doesNotMatch(sql, /^\s*(?:begin|commit)\s*;/im);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
