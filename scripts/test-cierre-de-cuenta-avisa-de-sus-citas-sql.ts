/**
 * Al cerrar una cuenta, la otra persona de cada cita confirmada lo lee en su campana
 * (20261231005400_cierre_de_cuenta_avisa_de_sus_citas.sql).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. La baja es la vigente: el cuerpo de 20261223233000 con lo
 * que le agrega 20261231001100. La tabla de citas sale de las migraciones que la crearon.
 *
 *   pnpm exec tsx --test scripts/test-cierre-de-cuenta-avisa-de-sus-citas-sql.ts
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConOrganizadores, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";

const NOMBRE = "20261231005400_cierre_de_cuenta_avisa_de_sus_citas";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const migracion = (nombre: string) => leerDelRepo(`supabase/migrations/${nombre}.sql`);

function tramo(sql: string, desde: string, hasta: string): string {
  const inicio = sql.indexOf(desde);
  const fin = sql.indexOf(hasta, inicio + desde.length);
  assert.ok(inicio >= 0 && fin >= 0, `no esta: ${desde}`);
  return sql.slice(inicio, fin + hasta.length);
}

/** Lo que la baja toca y el arnes de comunidades no trae. */
const PREVIO = `
  create schema if not exists supabase_migrations;
  create table if not exists supabase_migrations.schema_migrations (version text primary key, name text);
  alter table public.products_services add column titulo text default 'Corte de prueba';
  alter table public.disputes add column sale_confirmation_id uuid, add column evidencia text[];
  create table public.canales_whatsapp (id uuid primary key, negocio_id uuid);
  create schema redes_privadas;
  create function redes_privadas.vaciar_avisos(p uuid) returns integer language sql as $$ select 0 $$;
  create function public.pagos_bloquea_baja(p_user uuid) returns boolean language sql as $$ select false $$;
  create function public.pagos_anonimizar_usuario(p_user uuid) returns integer language sql as $$ select 0 $$;
`;

async function crearBase(): Promise<PGlite> {
  const db = await crearBaseConOrganizadores();
  await db.exec(PREVIO);
  await db.exec(await migracion("20260412000001_appointments"));
  await db.exec(tramo(await migracion("20260505000001_fix_delete_user_cascade"),
    "ALTER TABLE appointments DROP CONSTRAINT appointments_buyer_id_fkey;", "FOREIGN KEY (seller_id) REFERENCES profiles(id) ON DELETE CASCADE;"));
  await db.exec(await migracion("20261222220000_citas_solo_cambian_de_estado"));
  const cuerpo = await migracion("20261223233000_baja_conserva_disputas");
  await db.exec(tramo(cuerpo, "CREATE OR REPLACE FUNCTION public.delete_user_data(target_user_id uuid)", "$function$;"));
  await db.exec("revoke all on function public.delete_user_data(uuid) from public, anon, authenticated; grant execute on function public.delete_user_data(uuid) to service_role;");
  await db.exec(tramo(await migracion("20261231001100_borrar_en_las_redes"), "DO $baja$", "$baja$;"));
  return db;
}

let db: PGlite;
let quien: { vende: string; ana: string; beto: string };
before(async () => {
  db = await crearBase();
  await aplicar(db, MIGRACION);
});
after(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec("delete from public.notifications; delete from public.appointments;");
  quien = { vende: await nuevoPerfil(db), ana: await nuevoPerfil(db), beto: await nuevoPerfil(db) };
});

/** Una cita a tantas horas de ahora en Puebla. Devuelve como la dice el aviso. */
async function cita(base: PGlite, agenda: string, vende: string, enHoras: number, estado = "confirmed"): Promise<{ dia: string; cuando: string; hora: string }> {
  const { rows } = await base.query<{ dia: string; cuando: string; hora: string }>(
    `with p as (insert into public.products_services (creador_id) values ($2) returning id),
          t as (select date_trunc('minute', now() at time zone 'America/Mexico_City') + make_interval(mins => ($3::numeric * 60)::int) as t)
     insert into public.appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end, status)
     select p.id, $1, $2, t.t::date, t.t::time, t.t::time, $4 from p, t
     returning appointment_date::text as dia, appointment_start::text as hora,
               to_char(appointment_date, 'DD/MM') || ' a las ' || to_char(appointment_start, 'HH12:MI AM') as cuando`,
    [agenda, vende, enHoras, estado]);
  return rows[0]!;
}
async function cerrar(base: PGlite, persona: string): Promise<Record<string, number>> {
  const { rows } = await comoUsuario(base, null, () => base.query<{ r: { success: boolean; summary: Record<string, number> } }>(
    "select public.delete_user_data($1) as r", [persona]), "service_role");
  assert.equal(rows[0]?.r.success, true);
  await base.query("delete from auth.users where id = $1", [persona]);
  return rows[0]!.r.summary;
}
const campana = async (base: PGlite, persona: string) => (await base.query<{ tipo: string; titulo: string; mensaje: string; data: object }>(
  "select tipo, titulo, mensaje, data from public.notifications where user_id = $1 order by mensaje", [persona])).rows;
const citas = async (base: PGlite) => (await base.query<{ n: number }>("select count(*)::int as n from public.appointments")).rows[0]!.n;

test("si se va quien vende, cada persona con cita lee cuál se canceló, y la cita ya no está", async () => {
  const { vende, ana, beto } = quien;
  const [deAna, deBeto] = [await cita(db, ana, vende, 48), await cita(db, beto, vende, 72)];
  const resumen = await cerrar(db, vende);
  for (const [persona, suya] of [[ana, deAna], [beto, deBeto]] as const) {
    assert.deepEqual(await campana(db, persona), [{
      tipo: "cita_cancelada", titulo: "Cita cancelada", mensaje: `Se canceló tu cita del ${suya.cuando}: la otra persona cerró su cuenta.`,
      data: { appointment_date: suya.dia, appointment_start: suya.hora },
    }]);
  }
  assert.deepEqual([await citas(db), resumen.citas_avisadas, resumen.appointments], [0, 2, 2]);
});

test("si se va quien agendó, lo lee quien vende, y el rato queda libre", async () => {
  const { vende, ana, beto } = quien;
  await cita(db, ana, vende, 48);
  await cita(db, beto, vende, 72);
  await cerrar(db, ana);
  assert.equal((await campana(db, vende)).length, 1);
  assert.deepEqual(await campana(db, beto), []);
  assert.equal(await citas(db), 1, "la de otra persona sigue");
});

test("no avisa de las que ya empezaron, se cancelaron o se completaron, ni a quien no tiene cita", async () => {
  const { vende, ana, beto } = quien;
  await cita(db, ana, vende, -1);
  await cita(db, ana, vende, 24, "cancelled");
  await cita(db, ana, vende, 25, "completed");
  const resumen = await cerrar(db, vende);
  assert.deepEqual([await campana(db, ana), await campana(db, beto)], [[], []]);
  assert.deepEqual([resumen.citas_avisadas, resumen.appointments], [0, 3]);
});

test("el aviso no dice quién era", async () => {
  const { vende, ana } = quien;
  await cita(db, ana, vende, 48);
  await cerrar(db, vende);
  assert.equal(JSON.stringify(await campana(db, ana)).includes(vende), false);
});

test("si se van las dos personas, ninguna baja se detiene", async () => {
  const { vende, ana } = quien;
  await cita(db, ana, vende, 48);
  await cerrar(db, vende);
  await cerrar(db, ana);
  assert.equal((await db.query("select 1 from public.profiles where id = any($1)", [[vende, ana]])).rows.length, 0);
});

test("si el aviso no se puede guardar, la cuenta se cierra igual", async () => {
  const { vende, ana } = quien;
  await cita(db, ana, vende, 48);
  await db.exec("alter table public.notifications add constraint de_prueba check (tipo <> 'cita_cancelada') not valid");
  try {
    assert.equal((await cerrar(db, vende)).citas_avisadas, 0);
  } finally {
    await db.exec("alter table public.notifications drop constraint de_prueba");
  }
  assert.equal(await citas(db), 0);
});

test("la baja la sigue llamando solo el servidor", async () => {
  for (const rol of ["anon", "authenticated"] as const) {
    await assert.rejects(comoUsuario(db, quien.ana, () => db.query("select public.delete_user_data($1)", [quien.ana]), rol),
      (error: { code?: string }) => error.code === "42501");
  }
});

test("aplicarla otra vez no cambia nada; la reversion deja la baja como estaba; con otra version se detiene", async () => {
  const base = await crearBase();
  const huella = async () => (await base.query("select prosrc, proacl::text, proconfig, prosecdef from pg_proc where oid = 'public.delete_user_data(uuid)'::regprocedure")).rows;
  try {
    const antes = await huella();
    await aplicar(base, MIGRACION);
    const puesta = await huella();
    assert.notDeepEqual(puesta, antes);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await huella(), puesta);
    for (const _ of ["una", "otra vez"]) {
      await revertir(base, REVERSION);
      assert.deepEqual(await huella(), antes);
    }
    assert.equal((await base.query("select 1 from supabase_migrations.schema_migrations where version = '20261231005400'")).rows.length, 0);
    const [vende, ana] = [await nuevoPerfil(base), await nuevoPerfil(base)];
    await cita(base, ana, vende, 48);
    await cerrar(base, vende);
    assert.deepEqual(await campana(base, ana), [], "sin la migracion, no hay aviso");

    await base.exec("create or replace function public.delete_user_data(target_user_id uuid) returns jsonb language sql as $$ select '{}'::jsonb $$");
    await assert.rejects(aplicar(base, MIGRACION), /no es la revisada/);
    await assert.rejects(revertir(base, REVERSION), /no es la que dejó/);
  } finally {
    await base.close();
  }
});
