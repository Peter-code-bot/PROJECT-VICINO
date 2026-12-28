// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261231005130_nivel_de_confianza_al_aprobar_y_al_perder_puntos: el nivel del sello llega al perfil tambien la primera
// vez, perder puntos no baja del nivel del sello mientras siga puesto, y una sesion entrega sus pruebas pero no escribe el nivel.
//
// Las tablas, disparadores y funciones salen de las migraciones (lib/pglite-moderacion.ts).
//
//   pnpm exec tsx scripts/test-nivel-al-aprobar-y-al-perder-puntos-sql.ts
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, darRol, extraerTrigger, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearBaseModeracion, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir } from "./lib/pglite-moderacion";

const NOMBRE = "20261231005130_nivel_de_confianza_al_aprobar_y_al_perder_puntos";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const CAMBIAN = ["public.update_profile_trust_level()", "public.update_trust_level_from_points()"];

async function crearBase(): Promise<PGlite> {
  const db = await crearBaseModeracion();
  const migracion = (archivo: string) => leerDelRepo(`supabase/migrations/${archivo}`);
  await db.exec(`create function auth.role() returns text language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;`);
  const tabla = (await migracion("20260826285000_constancia_objetos_creados_fuera_de_banda.sql"))
    .match(/create table if not exists public\.verification_consent \([\s\S]*?\n\);/);
  assert.ok(tabla, "ya no esta la tabla del consentimiento");
  await db.exec(tabla[0]);
  await db.exec(await migracion("20260826290000_rpc_consentimiento_biometrico.sql"));
  await db.exec(await migracion("20260528000001_fix_trust_level_notification_rls.sql"));
  await db.exec(extraerTrigger(await migracion("20260320000018_trust_level_engine.sql"), "auto_update_trust_level") ?? "");
  // Las columnas que una sesion puede cambiar de su ficha.
  const ficha = (await migracion("20260827110000_el_cliente_no_escribe_el_veredicto.sql"))
    .match(/REVOKE INSERT, UPDATE, DELETE ON public\.trust_level_verification FROM anon;[\s\S]*?\) ON public\.trust_level_verification TO authenticated;/);
  assert.ok(ficha, "ya no estan los permisos de la ficha");
  await db.exec(`grant select, insert, update on public.trust_level_verification to authenticated; ${ficha[0]}`);
  // La politica del admin consulta user_roles con la sesion: cada quien lee los suyos.
  const propios = (await migracion("20260320000002_profiles.sql")).match(/CREATE POLICY "Users can view own roles"[\s\S]*?;/);
  assert.ok(propios, "ya no esta la politica de los roles propios");
  await db.exec(`${propios[0]} grant select on public.user_roles to authenticated;`);
  for (const archivo of ["20261221201500_moderacion_permisos_del_equipo.sql", "20261223235930_bitacora_de_verificaciones.sql",
    "20261231001900_verificacion_consentimiento_nivel_y_bitacora.sql"]) {
    await aplicar(db, `supabase/migrations/${archivo}`);
  }
  return db;
}

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBase();
  try {
    const [admin, ana] = [await nuevoPerfil(db), await nuevoPerfil(db)];
    await darRol(db, admin, "admin");
    const antes = await estado(db);
    await aplicar(db, MIGRACION);
    const despues = await estado(db);
    const prueba = (nombre: string, fn: () => Promise<void>) => check(nombre, () => deshaciendo(db, fn));

    const nivel = async (id: string) =>
      (await db.query<{ n: string }>("select trust_level::text as n from public.profiles where id = $1", [id])).rows[0]?.n;
    const puntos = (id: string, n: number) => db.query("update public.profiles set trust_points = $2 where id = $1", [id, n]);
    const avisos = async (id: string) =>
      (await db.query("select 1 from public.notifications where user_id = $1 and tipo = 'trust_upgrade'", [id])).rows.length;
    const solicitud = async (dueno: string) => (await db.query<{ id: string }>(
      `insert into public.seller_verification (user_id, status, ine_front_url, ine_back_url, selfie_url, submitted_at)
       values ($1, 'pending', 'frente', 'reverso', 'selfie', now()) returning id`, [dueno])).rows[0]?.id ?? "";
    const aprobar = (id: string, dueno: string) => comoUsuario(db, admin, () =>
      db.query("select public.approve_verification_atomic($1, $2)", [id, dueno]));
    const rechazar = (id: string) => comoUsuario(db, admin, () =>
      db.query("select public.reject_verification_atomic($1, 'Foto borrosa')", [id]));

    await prueba("aprobar a quien no tenia ficha deja su nivel en el perfil, sin bajar a quien ya tenia mas", async () => {
      for (const [n, espera] of [[0, "verificado"], [60, "verificado"], [250, "confiable"], [1000, "elite"]] as const) {
        const quien = await nuevoPerfil(db);
        await puntos(quien, n);
        const avisosAntes = await avisos(quien);
        const id = await solicitud(quien);
        await aprobar(id, quien);
        assert.equal(await nivel(quien), espera, `con ${n} puntos`);
        await aprobar(id, quien);
        assert.equal(await nivel(quien), espera, `otra vez, con ${n} puntos`);
        assert.equal(await avisos(quien), avisosAntes, "aprobar no avisa de un nivel ganado por puntos");
      }
    });

    await prueba("perder puntos no baja del nivel del sello mientras siga puesto", async () => {
      await aprobar(await solicitud(ana), ana);
      await puntos(ana, 27);
      assert.equal(await nivel(ana), "verificado");
      await puntos(ana, 210);
      assert.equal(await nivel(ana), "confiable");
      await puntos(ana, 10);
      assert.equal(await nivel(ana), "verificado");
    });

    await prueba("sin sello, perder puntos recalcula como siempre; y perderlos nunca sube", async () => {
      await puntos(ana, 60);
      assert.equal(await nivel(ana), "verificado");
      await puntos(ana, 40);
      assert.equal(await nivel(ana), "nuevo");
      await db.query("update public.profiles set is_verified = true where id = $1", [ana]);
      await puntos(ana, 30);
      assert.equal(await nivel(ana), "nuevo");
    });

    await prueba("al retirar el sello se va el nivel que dio, y se queda el ganado por encima", async () => {
      for (const [n, espera] of [[0, "nuevo"], [250, "confiable"]] as const) {
        const quien = await nuevoPerfil(db);
        await puntos(quien, n);
        const id = await solicitud(quien);
        await aprobar(id, quien);
        await rechazar(id);
        assert.equal(await nivel(quien), espera, `con ${n} puntos`);
      }
    });

    await prueba("una sesion entrega sus pruebas en su ficha; el nivel y las marcas no los escribe", async () => {
      await comoUsuario(db, ana, async () => {
        for (const [columna, valor] of [["current_level", "'elite'"], ["id_verified", "true"], ["reviewer_notes", "'ok'"]]) {
          await rechaza(db, `insert into public.trust_level_verification (user_id, ${columna}) values ($1, ${valor})`, [ana], "42501", /permission denied/);
        }
        await db.query("insert into public.trust_level_verification (user_id, phone_number, selfie_url) values ($1, '2220000000', 'selfie')", [ana]);
        await db.query("update public.trust_level_verification set selfie_url = 'otra' where user_id = $1", [ana]);
        await rechaza(db, "update public.trust_level_verification set current_level = 'elite' where user_id = $1", [ana], "42501", /permission denied/);
      });
      assert.equal(await nivel(ana), "nuevo");
      const otro = await nuevoPerfil(db);
      await puntos(otro, 250);
      await comoUsuario(db, otro, () => db.query("insert into public.trust_level_verification (user_id) values ($1)", [otro]));
      assert.equal(await nivel(otro), "confiable", "abrir la ficha no baja el nivel");
    });

    await check("solo cambian las dos funciones, el disparador y lo que una sesion escribe al abrir su ficha; se puede repetir", async () => {
      const cambiaron = despues.funciones.filter((f, i) => f.cuerpo !== antes.funciones[i]?.cuerpo).map((f) => f.firma);
      assert.deepEqual(cambiaron, CAMBIAN);
      for (const [i, f] of despues.funciones.entries()) assert.equal(f.permisos, antes.funciones[i]?.permisos, f.firma);
      const nuevas = despues.permisos.filter((l) => !antes.permisos.includes(l));
      const quitadas = antes.permisos.filter((l) => !despues.permisos.includes(l));
      assert.deepEqual(nuevas.filter((l) => l.startsWith("columna")).map((l) => l.replace("columna public.trust_level_verification.", "")), [
        "address_proof_url authenticated:INSERT", "id_back_url authenticated:INSERT", "id_front_url authenticated:INSERT",
        "phone_number authenticated:INSERT", "selfie_url authenticated:INSERT", "user_id authenticated:INSERT"]);
      assert.equal(nuevas.length, 7);
      assert.match(nuevas.find((l) => l.startsWith("disparador")) ?? "", /sync_trust_level AFTER INSERT OR UPDATE OF current_level /);
      assert.equal(quitadas.length, 2);
      assert.ok(quitadas.includes("tabla public.trust_level_verification authenticated:INSERT"));
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
    });

    await check("se niega si un cuerpo no es el revisado", async () => {
      const freno = (await leerDelRepo(MIGRACION)).match(/DO \$freno\$[\s\S]*?\$freno\$;/)?.[0];
      assert.ok(freno);
      for (const firma of CAMBIAN) {
        await deshaciendo(db, async () => {
          const { rows } = await db.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma]);
          await db.exec((rows[0]?.d ?? "").replace("$function$\n", "$function$\n  -- otra\n"));
          await rechaza(db, `do $x$ begin execute $y$${freno}$y$; end $x$`, [], "P0001", /no es el revisado/);
        });
      }
    });

    await check("el regreso lo deja como estaba, se puede repetir y la migracion vuelve a entrar", async () => {
      for (let vez = 0; vez < 2; vez++) {
        await revertir(db, REVERSION);
        assert.deepEqual(await estado(db), antes);
      }
      await aplicar(db, MIGRACION);
      assert.deepEqual(await estado(db), despues);
    });
  } finally {
    await db.close();
  }
  terminar();
}

void main();