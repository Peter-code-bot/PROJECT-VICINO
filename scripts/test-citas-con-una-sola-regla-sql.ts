/**
 * 20261231005650: una sola regla para cambiar una cita. En PGlite: sin red, cuentas ni llaves reales.
 *
 *   pnpm exec tsx scripts/test-citas-con-una-sola-regla-sql.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { aplicar, revertir } from "./lib/probar-migracion";

const NOMBRE = "20261231005650_citas_con_una_sola_regla_para_cambiarlas";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REGRESO = `docs/rollback/${NOMBRE}_rollback.sql`;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [COMPRA, VENDE, OTRA] = [id(1), id(2), id(3)];
const YO = "(select auth.uid())";

async function base(repetida: string): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create schema auth; create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key);
    grant usage on schema auth to anon, authenticated;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table public.appointments (id uuid primary key, buyer_id uuid, seller_id uuid, status text);
    alter table public.appointments enable row level security;
    grant select, update on public.appointments to anon, authenticated;
    insert into public.appointments values ('${id(10)}', '${COMPRA}', '${VENDE}', 'pending');
    create policy "Participants view appointments" on public.appointments for select to authenticated using (${YO} = buyer_id or ${YO} = seller_id);
    create policy "Participants can update" on public.appointments for update to authenticated using (${YO} = buyer_id or ${YO} = seller_id);
    ${repetida}`);
  return db;
}

/** Lo que cada quien logra: cambiarla, o pasársela a otra persona. */
async function loQuePasa(db: PGlite): Promise<Record<string, unknown>> {
  const todo: Record<string, unknown> = {};
  for (const [persona, quien] of Object.entries({ nadie: null, compra: COMPRA, vende: VENDE, otra: OTRA })) {
    for (const cambio of ["status = 'confirmed'", `buyer_id = '${OTRA}'`, `buyer_id = '${OTRA}', seller_id = '${OTRA}'`]) {
      await db.exec("begin");
      try {
        await db.query("select set_config('request.jwt.claim.sub', $1, true)", [quien ?? ""]);
        await db.exec(`set local role ${quien ? "authenticated" : "anon"}`);
        todo[`${persona}: ${cambio}`] = (await db.query(`update public.appointments set ${cambio}`)).affectedRows;
      } catch (error) {
        todo[`${persona}: ${cambio}`] = (error as { code?: string }).code;
      } finally {
        await db.exec("rollback");
      }
    }
  }
  return todo;
}
const reglas = async (db: PGlite) =>
  (await db.query<{ n: string }>("select policyname as n from pg_policies where tablename = 'appointments' and cmd <> 'SELECT' order by 1")).rows.map(({ n }) => n);

for (const [como, repetida] of Object.entries({
  "igual, al revés": `create policy "Hecha a mano" on public.appointments for update using (seller_id = auth.uid() or auth.uid() = buyer_id);`,
  "con su comprobación": `create policy "Hecha a mano" on public.appointments for update to authenticated using (${YO} = buyer_id or ${YO} = seller_id) with check (${YO} = buyer_id or ${YO} = seller_id);`,
  "escrita con IN": `create policy "Hecha a mano" on public.appointments for update to authenticated using (auth.uid() in (buyer_id, seller_id));`,
  "solo quien vende": `create policy "Hecha a mano" on public.appointments for update to authenticated using (auth.uid() = seller_id);`,
  "ninguna": "",
})) {
  test(`repetida ${como}: queda una y a cada quien le pasa lo mismo`, async () => {
    const db = await base(repetida);
    const antes = await loQuePasa(db);
    assert.equal(antes["compra: status = 'confirmed'"], 1);
    assert.equal(antes["otra: status = 'confirmed'"], 0);
    assert.equal((await reglas(db)).length, repetida ? 2 : 1);
    for (let i = 0; i < 2; i++) {
      await aplicar(db, MIGRACION);
      assert.deepEqual(await reglas(db), ["Participants can update"]);
      assert.deepEqual(await loQuePasa(db), antes);
    }
    await db.exec(`insert into supabase_migrations.schema_migrations values ('${NOMBRE.slice(0, 14)}')`);
    await revertir(db, REGRESO);
    assert.deepEqual(await loQuePasa(db), antes);
    assert.deepEqual((await db.query("select * from supabase_migrations.schema_migrations")).rows, []);
    await db.close();
  });
}

for (const [como, otra] of Object.entries({
  "deja a alguien más": "for update to authenticated using (auth.uid() = buyer_id or status = 'open')",
  "comprueba menos": "for update to authenticated using (auth.uid() = buyer_id) with check (true)",
  "pide algo más": "for update to authenticated using (auth.uid() = buyer_id and status = 'open')",
  "es de todo": "for all to authenticated using (auth.uid() = buyer_id)",
  "es de otro rol": "for update to anon using (auth.uid() = buyer_id)",
})) {
  test(`si la otra ${como}, enseña su texto y no cambia nada`, async () => {
    const db = await base(`create policy "Hecha a mano" on public.appointments ${otra};`);
    await assert.rejects(aplicar(db, MIGRACION), /«Hecha a mano» no dice lo mismo .* No se cambia nada/);
    assert.deepEqual(await reglas(db), ["Hecha a mano", "Participants can update"]);
    await db.close();
  });
}

test("si la de sus dos personas no está o es otra, no cambia nada", async () => {
  for (const cambio of [`drop policy "Participants can update" on public.appointments`,
    `alter policy "Participants can update" on public.appointments using (${YO} = buyer_id)`,
    `drop policy "Participants can update" on public.appointments;
     create policy "Participants can update" on public.appointments for update to authenticated with check (${YO} = buyer_id or ${YO} = seller_id)`]) {
    const db = await base("");
    await db.exec(cambio);
    await assert.rejects(aplicar(db, MIGRACION), /no es la revisada/);
    await db.close();
  }
});
