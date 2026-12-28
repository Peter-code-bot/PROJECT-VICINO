// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231001900_verificacion_consentimiento_nivel_y_bitacora: el consentimiento se contesta solo a quien pregunta y al
// servidor, el sello nunca baja un nivel de confianza ganado y un cambio de estado hecho a mano deja su renglon.
//
// Las tablas, disparadores y funciones salen de las migraciones (lib/pglite-moderacion.ts).
//
//   pnpm exec tsx scripts/test-verificacion-consentimiento-y-nivel-sql.ts
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, darRol, extraerTrigger, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, bitacora, crearBaseModeracion, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir,
} from "./lib/pglite-moderacion";

const NOMBRE = "20261231001900_verificacion_consentimiento_nivel_y_bitacora";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;

const CONSENTIMIENTO = "public.tiene_consentimiento_biometrico(uuid)";
const CAMBIAN = [CONSENTIMIENTO, "public.update_profile_trust_level()", "public.update_trust_level_from_points()"];

/** Como corre en produccion: la del repo dice lo mismo, sin ser de su dueno. */
const NIVEL_EN_VIVO = `create or replace function public.update_profile_trust_level() returns trigger
 language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
BEGIN
  UPDATE profiles SET trust_level = NEW.current_level, updated_at = NOW()
  WHERE id = NEW.user_id;
  RETURN NEW;
END;
$function$;`;

async function crearBase(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  const migracion = (archivo: string) => leerDelRepo(`supabase/migrations/${archivo}`);
  await db.exec(`create function auth.role() returns text language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;`);
  await db.exec(await migracion("20260826285000_constancia_objetos_creados_fuera_de_banda.sql").then((sql) => {
    const tabla = sql.match(/create table if not exists public\.verification_consent \([\s\S]*?\n\);/);
    assert.ok(tabla, "ya no esta la tabla del consentimiento");
    return tabla[0];
  }));
  await db.exec(await migracion("20260826290000_rpc_consentimiento_biometrico.sql"));
  await db.exec(await migracion("20260528000001_fix_trust_level_notification_rls.sql"));
  await db.exec(extraerTrigger(await migracion("20260320000018_trust_level_engine.sql"), "auto_update_trust_level") ?? "");
  // La politica del admin en verificaciones consulta user_roles con la sesion: cada quien lee los suyos.
  const propios = (await migracion("20260320000002_profiles.sql")).match(/CREATE POLICY "Users can view own roles"[\s\S]*?;/);
  assert.ok(propios, "ya no esta la politica de los roles propios");
  await db.exec(`${propios[0]} grant select on public.user_roles to authenticated;`);
  for (const archivo of ["20261221201500_moderacion_permisos_del_equipo.sql", "20261223235930_bitacora_de_verificaciones.sql"]) {
    await aplicar(db, `supabase/migrations/${archivo}`);
  }
  return db;
}

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBase();
  try {
    const [admin, ana, beto] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
    await darRol(db, admin, "admin");
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    await check("con el cuerpo del repo o con el de produccion se aplica, y otra vez encima; solo cambian las tres funciones y el disparador", async () => {
      await aplicar(db, MIGRACION);
      const conElDelRepo = await estado(db);
      await revertir(db, REVERSION);
      await db.exec(NIVEL_EN_VIVO);
      const antes = await estado(db);
      await aplicar(db, MIGRACION);
      const despues = await estado(db);
      assert.deepEqual(despues, conElDelRepo);
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
      const cambiaron = despues.funciones.filter((f, i) => f.cuerpo !== antes.funciones[i]?.cuerpo).map((f) => f.firma);
      assert.deepEqual(cambiaron.sort(), [...CAMBIAN].sort());
      for (const [i, f] of despues.funciones.entries()) assert.equal(f.permisos, antes.funciones[i]?.permisos, f.firma);
      const nuevas = despues.permisos.filter((l) => !antes.permisos.includes(l));
      assert.equal(nuevas.length, 1);
      assert.match(nuevas[0] ?? "", /^disparador .*trg_seller_verification_anota_cambio /);
    });

    // --- Consentimiento
    const pregunta = async (quien: string | null, por: string, rol?: "anon" | "service_role") => {
      await db.query("select set_config('request.jwt.claim.role', $1, true)", [rol ?? "authenticated"]);
      return (await comoUsuario(db, quien, () =>
        db.query<{ r: boolean | null }>("select public.tiene_consentimiento_biometrico($1) as r", [por]), rol)).rows[0]?.r;
    };
    const consiente = (quien: string) => comoUsuario(db, quien, () =>
      db.query("select public.registrar_consentimiento_biometrico('2026-08')"));

    await prueba("el consentimiento se contesta por quien pregunta; por otra persona no se dice ni si ni no", async () => {
      await consiente(ana);
      assert.equal(await pregunta(ana, ana), true);
      assert.equal(await pregunta(beto, beto), false);
      assert.equal(await pregunta(beto, ana), null, "consintio");
      assert.equal(await pregunta(ana, beto), null, "no ha consentido");
      assert.equal(await pregunta(admin, ana), null);
    });

    await prueba("el servidor pregunta por cualquiera, y sin sesion no se puede llamar", async () => {
      await consiente(ana);
      assert.equal(await pregunta(null, ana, "service_role"), true);
      assert.equal(await pregunta(null, beto, "service_role"), false);
      await comoUsuario(db, null, () =>
        rechaza(db, "select public.tiene_consentimiento_biometrico($1)", [ana], "42501", /permission denied for function/), "anon");
    });

    // --- Nivel
    const nivel = async (id: string) =>
      (await db.query<{ n: string }>("select trust_level::text as n from public.profiles where id = $1", [id])).rows[0]?.n;
    const puntos = (id: string, n: number) => db.query("update public.profiles set trust_points = $2 where id = $1", [id, n]);
    const solicitud = async (dueno: string) => (await db.query<{ id: string }>(
      `insert into public.seller_verification (user_id, status, ine_front_url, ine_back_url, selfie_url, submitted_at)
       values ($1, 'pending', 'frente', 'reverso', 'selfie', now()) returning id`, [dueno])).rows[0]?.id ?? "";
    const aprobar = (id: string, dueno: string) => comoUsuario(db, admin, () =>
      db.query("select public.approve_verification_atomic($1, $2)", [id, dueno]));
    const rechazar = (id: string) => comoUsuario(db, admin, () =>
      db.query("select public.reject_verification_atomic($1, 'Foto borrosa')", [id]));
    const conFicha = (dueno: string) =>
      db.query("insert into public.trust_level_verification (user_id) values ($1)", [dueno]);

    await prueba("aprobar deja «verificado» a quien empieza, y no baja a quien ya tenia mas", async () => {
      for (const [n, espera] of [[0, "verificado"], [60, "verificado"], [250, "confiable"], [600, "estrella"], [1000, "elite"]] as const) {
        const quien = await nuevoPerfil(db);
        await conFicha(quien);
        await puntos(quien, n);
        await aprobar(await solicitud(quien), quien);
        assert.equal(await nivel(quien), espera, `con ${n} puntos`);
      }
    });

    await prueba("tampoco baja un nivel puesto por encima de sus puntos, ni al aprobar otra vez", async () => {
      await conFicha(ana);
      await db.query("update public.profiles set trust_level = 'estrella' where id = $1", [ana]);
      const id = await solicitud(ana);
      await aprobar(id, ana);
      assert.equal(await nivel(ana), "estrella");
      await aprobar(id, ana);
      assert.equal(await nivel(ana), "estrella");
    });

    await prueba("ganar puntos no quita el nivel del sello; perderlos si recalcula", async () => {
      await conFicha(ana);
      await aprobar(await solicitud(ana), ana);
      await puntos(ana, 40);
      assert.equal(await nivel(ana), "verificado");
      await puntos(ana, 210);
      assert.equal(await nivel(ana), "confiable");
      await puntos(ana, 190);
      assert.equal(await nivel(ana), "verificado");
      await puntos(ana, 10);
      assert.equal(await nivel(ana), "nuevo");
    });

    await prueba("subir de nivel sigue avisando una vez, y quedarse igual no avisa", async () => {
      const avisos = async () => (await db.query<{ m: string }>(
        "select mensaje as m from public.notifications where user_id = $1 and tipo = 'trust_upgrade'", [ana])).rows.map((f) => f.m);
      await puntos(ana, 200);
      assert.deepEqual(await avisos(), ["Ahora eres Confiable 🟢"]);
      await puntos(ana, 220);
      assert.equal((await avisos()).length, 1);
    });

    await prueba("retirar el sello quita lo que el dio, y no lo ganado por puntos", async () => {
      for (const [n, espera] of [[0, "nuevo"], [250, "confiable"], [1000, "elite"]] as const) {
        const quien = await nuevoPerfil(db);
        await conFicha(quien);
        await puntos(quien, n);
        const id = await solicitud(quien);
        await aprobar(id, quien);
        await rechazar(id);
        assert.equal(await nivel(quien), espera, `con ${n} puntos`);
      }
    });

    // --- Bitacora
    await prueba("un cambio de estado a mano en la base queda anotado, sin persona", async () => {
      const id = await solicitud(ana);
      await db.query("update public.seller_verification set status = 'approved' where id = $1", [id]);
      await db.query("update public.seller_verification set university_name = 'UDLAP' where id = $1", [id]);
      assert.deepEqual(await bitacora(db), [{
        actor_id: null, action: "change_verification_status", target_type: "verification", target_id: id,
        metadata: { userId: ana, from: "pending", to: "approved" },
      }]);
    });

    await prueba("lo del panel se anota una sola vez, y lo del servidor y lo propio siguen sin anotarse", async () => {
      const [una, otra] = [await solicitud(ana), await solicitud(beto)];
      await aprobar(una, ana);
      await rechazar(una);
      assert.deepEqual((await bitacora(db)).map((f) => [f.actor_id, f.action]),
        [[admin, "approve_verification"], [admin, "reject_verification"]]);
      await comoUsuario(db, null, () =>
        db.query("update public.seller_verification set status = 'rejected' where id = $1", [otra]), "service_role");
      await comoUsuario(db, beto, () =>
        db.query("update public.seller_verification set status = 'pending' where id = $1", [otra]));
      assert.equal((await bitacora(db)).length, 2);
    });

    await check("se niega si un cuerpo no es el revisado", async () => {
      for (const firma of [...CAMBIAN, "vicino_guard.cambio_de_verificacion_se_anota()"]) {
        await deshaciendo(db, async () => {
          const { rows } = await db.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma]);
          await db.exec((rows[0]?.d ?? "").replace("$function$\n", "$function$\n  -- otra\n"));
          await rechaza(db, `do $x$ begin execute ${"$y$"}${(await leerDelRepo(MIGRACION)).match(/DO \$freno\$[\s\S]*?\$freno\$;/)?.[0]}${"$y$"}; end $x$`,
            [], "P0001", /no es el revisado/);
        });
      }
    });

    await check("el regreso deja todo como en produccion, se puede repetir y la migracion vuelve a entrar", async () => {
      const aplicada = await estado(db);
      await revertir(db, REVERSION);
      const regresada = await estado(db);
      await revertir(db, REVERSION);
      assert.deepEqual(await estado(db), regresada);
      assert.ok(!regresada.ledger.includes("20261231001900"));
      await db.exec(NIVEL_EN_VIVO);
      assert.deepEqual(await estado(db), regresada, "el cuerpo que queda es el vivo");
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), aplicada);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();
