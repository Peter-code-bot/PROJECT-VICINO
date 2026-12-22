// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261223235930_bitacora_de_verificaciones: cada cambio de estado que una persona hace
// en la verificacion de otra deja una fila en audit_log, una sola y sin nada del documento.
//
// Las tablas, politicas, permisos, disparadores y funciones salen de las migraciones
// (lib/pglite-moderacion.ts). Cada comprobacion corre en una transaccion que se deshace.
//
//   pnpm exec tsx scripts/test-bitacora-de-verificaciones-sql.ts
import assert from "node:assert/strict";
import { comoUsuario, darRol, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearBaseModeracion, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir,
} from "./lib/pglite-moderacion";

const PREVIA = "supabase/migrations/20261221201500_moderacion_permisos_del_equipo.sql";
const NOMBRE = "20261223235930_bitacora_de_verificaciones";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

const FUNCION = "vicino_guard.cambio_de_verificacion_se_anota()";
const DISPARADOR = "trg_seller_verification_anota_cambio";
const DEL_PANEL = ["public.approve_verification_atomic(uuid,uuid)", "public.reject_verification_atomic(uuid,text)"];

const PONER = "update public.seller_verification set status = $2::public.verification_status where id = $1 returning id";
const CREAR = `insert into public.seller_verification
    (user_id, status, document_type, university_name, ine_front_url, ine_back_url, selfie_url, submitted_at)
  values ($1, $2::public.verification_status, 'Credencial Universitaria', 'BUAP', 'frente', 'reverso', 'selfie', now())
  returning id`;

/** La politica del admin en verificaciones consulta user_roles con la sesion: cada quien lee los suyos. */
async function cadaQuienLeeSusRoles(): Promise<string> {
  const perfiles = await leerDelRepo("supabase/migrations/20260320000002_profiles.sql");
  const politica = perfiles.match(/CREATE POLICY "Users can view own roles"[\s\S]*?;/);
  assert.ok(politica, "ya no esta la politica de los roles propios");
  return `${politica[0]} grant select on public.user_roles to authenticated;`;
}

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseModeracion();
  try {
    await db.exec(await cadaQuienLeeSusRoles());
    await aplicar(db, PREVIA);

    const [adminA, adminB, moderador, ana, beto] = [
      await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
    ];
    for (const id of [adminA, adminB]) await darRol(db, id, "admin");
    await darRol(db, moderador, "moderator");
    const antes = await estado(db);

    /** Lo que se escribe dentro se deshace. */
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));
    const nueva = async (dueno: string, status: string | null = "pending") =>
      (await db.query<{ id: string }>(CREAR, [dueno, status])).rows[0]?.id ?? "";
    const poner = async (quien: string | null, id: string, status: string, rol?: "service_role") =>
      (await comoUsuario(db, quien, () => db.query(PONER, [id, status]), rol)).rows.length;
    const anotado = async () => (await bitacora(db))
      .map((f) => [f.actor_id, f.action, f.target_type, f.target_id, f.metadata]);
    const cambio = (quien: string, id: string, dueno: string, from: string | null, to: string) =>
      [quien, "change_verification_status", "verification", id, { userId: dueno, from, to }];
    /** En una transaccion todas las filas tienen la misma fecha: se comparan sin orden. */
    const seAnoto = async (...filas: unknown[][]) => assert.deepEqual(new Set(await anotado()), new Set(filas));

    await check("se niega si una funcion del panel no corre como su dueno o no anota lo suyo", async () => {
      for (const firma of DEL_PANEL) {
        const { rows } = await db.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma]);
        const original = rows[0]?.d ?? "";
        const variantes = [
          original.replace("SECURITY DEFINER", "SECURITY INVOKER"),
          original.replace("INSERT INTO public.audit_log", "INSERT INTO public.otra_tabla"),
        ];
        for (const variante of variantes) {
          assert.notEqual(variante, original);
          await db.exec(variante);
          try {
            await assert.rejects(aplicar(db, MIGRACION), new RegExp(firma.replace(/[().]/g, "\\$&")));
          } finally {
            await db.exec(original);
          }
        }
      }
      assert.deepEqual(await estado(db), antes);
    });

    await check("se aplica, se puede repetir y solo agrega el disparador y su funcion", async () => {
      await aplicar(db, MIGRACION);
      const despues = await estado(db);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);

      const funcion = despues.funciones.find((f) => f.firma === FUNCION);
      assert.equal(funcion?.permisos, "postgres:EXECUTE");
      assert.match(funcion?.forma ?? "", /^t v search_path="" {2}trigger$/);
      assert.deepEqual(despues.funciones.filter((f) => f !== funcion), antes.funciones);
      const nuevas = despues.permisos.filter((linea) => !antes.permisos.includes(linea));
      assert.equal(nuevas.length, 1);
      assert.match(nuevas[0] ?? "", new RegExp(`^disparador .*seller_verification CREATE TRIGGER ${DISPARADOR} `));
      assert.equal(despues.permisos.length, antes.permisos.length + 1);
    });

    await prueba("queda quien lo cambio, cual, de quien y de que estado a cual", async () => {
      const id = await nueva(ana);
      assert.equal(await poner(adminA, id, "approved"), 1);
      assert.equal(await poner(adminB, id, "rejected"), 1);
      assert.equal(await poner(adminA, id, "pending"), 1);
      await seAnoto(
        cambio(adminA, id, ana, "pending", "approved"),
        cambio(adminB, id, ana, "approved", "rejected"),
        cambio(adminA, id, ana, "rejected", "pending"),
      );
    });

    await prueba("varias en una sola orden dejan una fila cada una", async () => {
      const [una, otra] = [await nueva(ana), await nueva(beto, null)];
      await comoUsuario(db, adminA, () =>
        db.query("update public.seller_verification set status = 'rejected' where id = any($1::uuid[])", [[una, otra]]));
      await seAnoto(cambio(adminA, una, ana, "pending", "rejected"), cambio(adminA, otra, beto, null, "rejected"));
    });

    await prueba("una que se crea ya decidida tambien se anota; una pendiente, no", async () => {
      const crear = (status: string | null) => comoUsuario(db, adminA, () => nueva(ana, status));
      await crear("pending");
      await crear(null);
      await seAnoto();
      const [aprobada, rechazada] = [await crear("approved"), await crear("rejected")];
      await seAnoto(cambio(adminA, aprobada, ana, null, "approved"), cambio(adminA, rechazada, ana, null, "rejected"));
    });

    await prueba("aprobar y rechazar desde el panel se anota una sola vez, como siempre", async () => {
      const [una, otra] = [await nueva(ana), await nueva(beto)];
      await comoUsuario(db, adminA, async () => {
        await db.query("select public.approve_verification_atomic($1, $2)", [una, ana]);
        await db.query("select public.reject_verification_atomic($1, 'Foto borrosa')", [otra]);
      });
      await seAnoto(
        [adminA, "approve_verification", "verification", una, { userId: ana }],
        [adminA, "reject_verification", "verification", otra, { note: "Foto borrosa" }],
      );
    });

    await prueba("lo que cada quien hace con la suya no se anota, tampoco si es del equipo", async () => {
      for (const dueno of [ana, adminA]) {
        for (const status of ["approved", "rejected"]) {
          assert.equal(await poner(dueno, await nueva(dueno, status), "pending"), 1);
        }
        await comoUsuario(db, dueno, () => nueva(dueno));
      }
      await seAnoto();
    });

    await prueba("si el estado sigue igual no se anota, aunque cambie lo demas", async () => {
      const [aprobada, sinEstado] = [await nueva(ana, "approved"), await nueva(beto, null)];
      await comoUsuario(db, adminA, () => db.query(
        "update public.seller_verification set status = 'approved', university_name = 'UDLAP', selfie_url = 'otra' where id = $1", [aprobada]));
      assert.equal(await poner(adminA, sinEstado, "pending"), 1);
      await seAnoto();
    });

    await prueba("el analisis automatico y la purga no llevan persona: no se anotan", async () => {
      const id = await nueva(ana);
      assert.equal(await poner(null, id, "rejected", "service_role"), 1);
      await comoUsuario(db, null, () => db.query(
        "update public.seller_verification set ine_front_url = null, ine_back_url = null, selfie_url = null where id = $1", [id]), "service_role");
      await seAnoto();
    });

    await prueba("quien no puede cambiarla sigue sin poder, y no deja fila", async () => {
      const id = await nueva(ana);
      for (const quien of [moderador, beto]) assert.equal(await poner(quien, id, "approved"), 0);
      await comoUsuario(db, ana, () => rechaza(db, PONER, [id, "approved"], "VC403", /tu propia verificacion/));
      await seAnoto();
    });

    await prueba("si no se puede anotar, el cambio tampoco entra", async () => {
      const id = await nueva(ana);
      await db.exec("alter table public.audit_log add constraint no_cabe check (action <> 'change_verification_status')");
      await comoUsuario(db, adminA, () => rechaza(db, PONER, [id, "approved"], "23514", /no_cabe/));
    });

    await check("al revertir queda como antes, y se puede volver a aplicar", async () => {
      const aplicada = await estado(db);
      await revertir(db, REVERSION);
      assert.deepEqual(await estado(db), antes);
      await revertir(db, REVERSION);
      assert.deepEqual(await estado(db), antes);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), aplicada);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
