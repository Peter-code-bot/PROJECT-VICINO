// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231004200_verificaciones_se_deciden_con_sus_funciones: con una sesion, cada quien escribe nada mas su propia
// solicitud y siempre pendiente; la de otra persona se decide con aprobar_verificacion_con_fotos y rechazar_verificacion_con_fotos.
// El analisis automatico y la purga de documentos (service_role) escriben como siempre.
//
// Las tablas, politicas, permisos y disparadores salen de las migraciones (lib/pglite-moderacion.ts).
//
//   pnpm exec tsx scripts/test-verificaciones-se-deciden-con-funciones-sql.ts
import assert from "node:assert/strict";
import { comoUsuario, darRol, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, crearBaseModeracion, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir,
} from "./lib/pglite-moderacion";

const NOMBRE = "20261231004200_verificaciones_se_deciden_con_sus_funciones";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const PREVIAS = [
  "20261221201500_moderacion_permisos_del_equipo",
  "20261223235930_bitacora_de_verificaciones",
  "20261226000200_decidir_verificacion_con_fotos",
  "20261226000300_decidir_verificacion_permisos",
  "20261228000600_verificacion_con_lo_que_se_enseno",
];

const PONER = "update public.seller_verification set status = $2::public.verification_status where id = $1 returning id";
const CREAR = `insert into public.seller_verification (user_id, status, ine_front_url, ine_back_url, selfie_url, submitted_at)
  values ($1, $2::public.verification_status, 'frente', 'reverso', 'selfie', now()) returning id`;
const DE_RLS = /new row violates row-level security policy for table "seller_verification"/;

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseModeracion();
  try {
    // La politica del admin en verificaciones consulta user_roles con la sesion: cada quien lee los suyos.
    const propios = (await leerDelRepo("supabase/migrations/20260320000002_profiles.sql"))
      .match(/CREATE POLICY "Users can view own roles"[\s\S]*?;/);
    assert.ok(propios, "ya no esta la politica de los roles propios");
    await db.exec(`${propios[0]} grant select on public.user_roles to authenticated;
      alter table storage.objects add column updated_at timestamptz default now();`);
    for (const previa of PREVIAS) await aplicar(db, `supabase/migrations/${previa}.sql`);
    for (const archivo of ["20260826150000_seller_verification_no_self_approval", "20260826151000_seller_verification_insert_pending_only"]) {
      await db.exec(await leerDelRepo(`supabase/migrations/${archivo}.sql`));
    }

    const [admin, moderador, ana] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
    await darRol(db, admin, "admin");
    await darRol(db, moderador, "moderator");
    const antes = await estado(db);

    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const nueva = async (dueno: string, status: string | null = "pending") =>
      (await db.query<{ id: string }>(CREAR, [dueno, status])).rows[0]?.id ?? "";
    const quedo = async (id: string) =>
      (await db.query<{ s: string | null; v: boolean }>(
        `select v.status::text as s, p.is_verified as v from public.seller_verification v
           join public.profiles p on p.id = v.user_id where v.id = $1`, [id])).rows[0];

    await check("se aplica, se puede repetir y solo cambia esa politica", async () => {
      await aplicar(db, MIGRACION);
      const despues = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
      assert.deepEqual(despues.funciones, antes.funciones);
      const distintas = despues.permisos.filter((l) => !antes.permisos.includes(l));
      assert.equal(distintas.length, 1);
      assert.match(distintas[0] ?? "", /^politica seller_verification\.Admin can manage verifications ALL .* check false$/s);
    });

    await prueba("la solicitud de otra persona no cambia de estado por la tabla, venga del estado que venga", async () => {
      for (const [de, a] of [["pending", "approved"], ["pending", "rejected"], [null, "rejected"], ["approved", "rejected"],
        ["approved", "pending"], ["rejected", "approved"], ["rejected", "pending"]] as const) {
        const id = await nueva(ana, de);
        await comoUsuario(db, admin, () => rechaza(db, PONER, [id, a], "42501", DE_RLS));
        assert.equal((await quedo(id))?.s, de);
      }
    });

    await prueba("tampoco se crea a nombre de otra persona, ni se le cambian las fotos o los datos", async () => {
      const id = await nueva(ana);
      await comoUsuario(db, admin, async () => {
        for (const status of ["pending", "approved", "rejected"]) await rechaza(db, CREAR, [ana, status], "42501", DE_RLS);
        for (const columna of ["selfie_url", "ine_front_url", "ine_back_url", "university_name", "document_type"]) {
          await rechaza(db, `update public.seller_verification set ${columna} = 'otra' where id = $1`, [id], "42501", DE_RLS);
        }
      });
    });

    await prueba("quien no es admin ni siquiera la alcanza", async () => {
      const id = await nueva(ana);
      for (const quien of [moderador, await nuevoPerfil(db)]) {
        assert.equal((await comoUsuario(db, quien, () => db.query(PONER, [id, "approved"]))).rows.length, 0);
      }
      assert.equal((await quedo(id))?.s, "pending");
    });

    await prueba("el admin sigue leyendo la cola", async () => {
      await nueva(ana);
      const { rows } = await comoUsuario(db, admin, () => db.query("select id from public.seller_verification"));
      assert.equal(rows.length, 1);
    });

    await prueba("con sus funciones se decide igual que siempre", async () => {
      const [una, otra] = [await nueva(ana), await nueva(moderador)];
      const cuando = "2026-12-28T10:00:00.000Z";
      for (const n of ["selfie", "frente", "reverso"]) {
        await db.query("insert into storage.objects (bucket_id, name, updated_at) values ('verification-documents', $1, $2)", [n, cuando]);
      }
      const fotos = JSON.stringify(Object.fromEntries(["selfie", "frente", "reverso"].map((n) => [n, { ruta: n, version: cuando }])));
      await comoUsuario(db, admin, async () => {
        await db.query("select public.aprobar_verificacion_con_fotos($1, $2, $3)", [una, ana, fotos]);
        await db.query("select public.rechazar_verificacion_con_fotos($1, 'Foto borrosa', $2)", [otra, fotos]);
      });
      assert.deepEqual(await quedo(una), { s: "approved", v: true });
      assert.deepEqual(await quedo(otra), { s: "rejected", v: false });
    });

    await prueba("cada quien manda y vuelve a mandar la suya, tambien si es del equipo", async () => {
      for (const dueno of [ana, admin, moderador]) {
        for (const de of ["pending", "rejected", "approved"]) {
          const id = await nueva(dueno, de);
          const { rows } = await comoUsuario(db, dueno, () => db.query(
            "update public.seller_verification set status = 'pending', selfie_url = 'nueva', submitted_at = now() where id = $1 returning id", [id]));
          assert.equal(rows.length, 1, `${de} -> pending`);
        }
        assert.equal((await comoUsuario(db, dueno, () => db.query(CREAR, [dueno, "pending"]))).rows.length, 1);
      }
    });

    await prueba("el servidor escribe el resultado del analisis y vacia las fotos", async () => {
      const id = await nueva(ana);
      for (const sql of ["update public.seller_verification set status = 'rejected', ai_vigente = true where id = $1 returning id",
        "update public.seller_verification set selfie_url = null, ine_front_url = null, ine_back_url = null where id = $1 returning id"]) {
        assert.equal((await comoUsuario(db, null, () => db.query(sql, [id]), "service_role")).rows.length, 1);
      }
      assert.equal((await quedo(id))?.s, "rejected");
    });

    await check("se niega si hay otra politica que deje escribir en la tabla", async () => {
      await db.exec("create policy de_mas on public.seller_verification for update to authenticated using (true);");
      try {
        await assert.rejects(aplicar(db, MIGRACION), /de_mas.*No se aplica nada/s);
      } finally {
        await db.exec("drop policy de_mas on public.seller_verification;");
      }
    });

    await check("se niega si una de las de cada quien no dice con que se escribe", async () => {
      await db.exec(`begin; drop policy "Users can update own verification" on public.seller_verification;
        create policy "Users can update own verification" on public.seller_verification for update to authenticated using ((select auth.uid()) = user_id);`);
      try {
        await assert.rejects(db.exec(await leerDelRepo(MIGRACION)), /Users can update own verification.*No se aplica nada/s);
      } finally {
        await db.exec("rollback;");
      }
    });

    await check("la reversion deja todo como estaba, y se puede repetir", async () => {
      await revertir(db, REVERSION);
      await revertir(db, REVERSION);
      const ahora = await estado(db);
      assert.deepEqual(ahora.funciones, antes.funciones);
      assert.deepEqual(ahora.ledger, antes.ledger);
      const politica = (e: typeof ahora) => e.permisos.filter((l) => l.includes("Admin can manage verifications"));
      assert.equal(politica(ahora).length, 1);
      assert.match(politica(ahora)[0] ?? "", / check $/);
      assert.deepEqual(ahora.permisos.filter((l) => !politica(ahora).includes(l)), antes.permisos.filter((l) => !politica(antes).includes(l)));
      await aplicar(db, MIGRACION);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
