// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261223235700_fotos_de_comunidades_sin_uso: la lista de los archivos de
// community-media que ninguna publicacion, comentario ni evento usa. La lee la limpieza diaria
// (apps/web/app/api/cron/limpiar-fotos-comunidad), que es quien los quita.
//
// Las tablas, reglas y funciones salen de las migraciones (lib/pglite-moderacion.ts). Cada
// prueba corre en una transaccion que se deshace.
//
//   pnpm exec tsx --test scripts/test-comunidades-fotos-sin-uso-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, esperaError, nuevaComunidad, nuevoPerfil } from "./lib/pglite-comunidades";
import {
  aplicar, crearBaseModeracion, deshaciendo, estado, nuevaPublicacion, nuevoEvento, nuevoReporte, revertir,
} from "./lib/pglite-moderacion";

const NOMBRE = "20261223235700_fotos_de_comunidades_sin_uso";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const REPORTAR_EVENTOS = "supabase/migrations/20261221203500_reports_tipo_evento.sql";
const INFANTIL = { motivo: "child_safety" };

/** La base de hoy, con la fecha de cada archivo y lo que el servicio ya puede leer en produccion. */
async function crearBase(): Promise<PGlite> {
  const base = await crearBaseModeracion();
  await aplicar(base, REPORTAR_EVENTOS);
  await base.exec(`
    alter table storage.objects add column created_at timestamptz default now();
    grant select on storage.objects, public.community_posts, public.community_events, public.reports to service_role;`);
  return base;
}

let db: PGlite;
let dueno: string;
let comunidad: string;
before(async () => {
  db = await crearBase();
  await aplicar(db, MIGRACION);
  dueno = await nuevoPerfil(db);
  comunidad = await nuevaComunidad(db, dueno);
});
after(async () => { await db?.close(); });

// --- Ayudantes ------------------------------------------------------------------------

/** Un archivo subido hace esos dias por esa persona en esa comunidad. */
async function archivo(dias = 30, persona = dueno, donde = comunidad, bucket = "community-media"): Promise<string> {
  const ruta = `${donde}/${persona}/${randomUUID()}.webp`;
  await db.query(
    "insert into storage.objects (bucket_id, name, created_at) values ($1, $2, now() - make_interval(days => $3))",
    [bucket, ruta, dias],
  );
  return ruta;
}
/** Una publicacion, o un comentario de `madre`, con esa foto. */
async function publicar(foto: string, madre: string | null = null): Promise<string> {
  const id = await nuevaPublicacion(db, comunidad, dueno);
  await db.query("update public.community_posts set imagenes = array[$2], parent_post_id = $3 where id = $1", [id, foto, madre]);
  return id;
}
async function eventoCon(foto: string | null): Promise<{ id: string; hilo: string }> {
  const evento = await nuevoEvento(db, dueno, comunidad);
  await db.query("update public.community_events set foto_path = $2 where id = $1", [evento.id, foto]);
  return evento;
}
const enEstado = (reporte: string, cual: string) =>
  db.query("update public.reports set status = $2::public.report_status where id = $1", [reporte, cual]);
/** Lo que devuelve la funcion a quien la llama: el servicio. */
async function sinUso(limite?: number | null): Promise<string[]> {
  const { rows } = await comoUsuario(db, null, () =>
    limite === undefined
      ? db.query<{ ruta: string }>("select ruta from public.fotos_de_comunidad_sin_uso()")
      : db.query<{ ruta: string }>("select ruta from public.fotos_de_comunidad_sin_uso($1)", [limite]), "service_role");
  return rows.map((r) => r.ruta);
}
const prueba = (nombre: string, fn: () => Promise<void>) => test(nombre, () => deshaciendo(db, fn));

// --- Que devuelve ---------------------------------------------------------------------

prueba("lo que lleva una publicacion, un comentario o un evento no sale; lo que nadie lleva, si", async () => {
  const usadas = [await archivo(), await archivo(), await archivo()];
  const suelta = await archivo();
  const post = await publicar(usadas[0]!);
  await publicar(usadas[1]!, post);
  await eventoCon(usadas[2]!);
  assert.deepEqual(await sinUso(), [suelta]);
});

prueba("lo oculto conserva sus fotos", async () => {
  const [enPost, enEvento] = [await archivo(), await archivo()];
  const post = await publicar(enPost);
  const evento = await eventoCon(enEvento);
  await db.query("update public.community_posts set is_hidden = true where id = $1", [post]);
  await db.query("update public.community_events set oculto_por_moderacion = true where id = $1", [evento.id]);
  assert.deepEqual(await sinUso(), []);
});

prueba("la segunda foto de una publicacion tambien cuenta como usada", async () => {
  const [una, otra] = [await archivo(), await archivo()];
  const post = await publicar(una);
  await db.query("update public.community_posts set imagenes = array[$2, $3] where id = $1", [post, una, otra]);
  assert.deepEqual(await sinUso(), []);
});

prueba("lo que se subio hace menos de una semana se espera: puede ser de algo sin publicar", async () => {
  await archivo(0);
  await archivo(6);
  const vieja = await archivo(8);
  assert.deepEqual(await sinUso(), [vieja]);
});

prueba("solo mira community-media", async () => {
  await archivo(30, dueno, comunidad, "chat-media");
  assert.deepEqual(await sinUso(), []);
});

prueba("de lo mas antiguo a lo mas nuevo, y no mas de lo que se pide ni de mil", async () => {
  const [nueva, vieja, media] = [await archivo(10), await archivo(90), await archivo(40)];
  assert.deepEqual(await sinUso(), [vieja, media, nueva]);
  assert.deepEqual(await sinUso(2), [vieja, media]);
  assert.deepEqual(await sinUso(0), [vieja], "al menos una");
  assert.deepEqual(await sinUso(null), [vieja, media, nueva], "sin tope explicito, el de siempre");
  await db.query(
    `insert into storage.objects (bucket_id, name, created_at)
     select 'community-media', format('%s/%s/%s.webp', $1::text, $2::text, n), now() - interval '20 days'
       from generate_series(1, 1200) n`, [comunidad, dueno]);
  assert.equal((await sinUso(5000)).length, 1000);
  assert.equal((await sinUso()).length, 500);
});

// --- Lo que esta en revision ----------------------------------------------------------

prueba("en una comunidad con algo en revision por seguridad infantil no se quita nada", async () => {
  const otra = await nuevaComunidad(db, dueno);
  const [suya, deOtra] = [await archivo(40), await archivo(30, dueno, otra)];
  const post = await nuevaPublicacion(db, comunidad, dueno);
  const evento = await eventoCon(null);
  const quien = await nuevoPerfil(db);
  for (const [tipo, objetivo] of [["community_post", post], ["community_event", evento.id]] as const) {
    const reporte = await nuevoReporte(db, quien, tipo, objetivo, INFANTIL);
    for (const abierto of ["pending", "reviewed", "resolved"]) {
      await enEstado(reporte, abierto);
      assert.deepEqual(await sinUso(), [deOtra], `${tipo} ${abierto}`);
    }
    await enEstado(reporte, "dismissed");
    assert.deepEqual(await sinUso(), [suya, deOtra], `${tipo} desestimado`);
  }
});

prueba("lo de una persona reportada por seguridad infantil se queda, este en la comunidad que este", async () => {
  const [persona, quien, otra] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevaComunidad(db, dueno)];
  await archivo(30, persona);
  await archivo(30, persona, otra);
  const ajena = await archivo();
  await nuevoReporte(db, quien, "user", persona, INFANTIL);
  assert.deepEqual(await sinUso(), [ajena]);
});

prueba("si lo reportado ya no existe, se queda lo que se subio antes del reporte", async () => {
  const quien = await nuevoPerfil(db);
  const [anterior, posterior] = [await archivo(30), await archivo(10)];
  for (const tipo of ["community_post", "community_event"]) {
    const reporte = await nuevoReporte(db, quien, tipo, randomUUID(), INFANTIL);
    await db.query("update public.reports set created_at = now() - interval '20 days' where id = $1", [reporte]);
    assert.deepEqual(await sinUso(), [posterior], tipo);
    await enEstado(reporte, "dismissed");
    assert.deepEqual(await sinUso(), [anterior, posterior], `${tipo} desestimado`);
  }
});

prueba("un reporte desestimado, por otro motivo o de otra cosa no detiene nada", async () => {
  const [suelta, quien] = [await archivo(), await nuevoPerfil(db)];
  const post = await nuevaPublicacion(db, comunidad, dueno);
  await nuevoReporte(db, quien, "community_post", post, { ...INFANTIL, estado: "dismissed" });
  await nuevoReporte(db, await nuevoPerfil(db), "community_post", post, { motivo: "spam" });
  await nuevoReporte(db, quien, "user", dueno, { motivo: "spam" });
  await nuevoReporte(db, quien, "listing", randomUUID(), INFANTIL);
  assert.deepEqual(await sinUso(), [suelta]);
});

// --- Permisos, repeticion y reversion -------------------------------------------------

test("solo la ejecuta el servicio, y con lo que el servicio puede leer", async () => {
  const { rows } = await db.query<{ definer: boolean; volatil: string }>(
    `select prosecdef as definer, provolatile::text as volatil from pg_proc
      where oid = 'public.fotos_de_comunidad_sin_uso(integer)'::regprocedure`);
  assert.deepEqual(rows, [{ definer: false, volatil: "s" }]);
  for (const rol of ["anon", "authenticated"] as const) {
    await esperaError(
      comoUsuario(db, rol === "anon" ? null : dueno, () => db.query("select * from public.fotos_de_comunidad_sin_uso(1)"), rol),
      /permission denied for function/, "42501");
  }
});

test("solo agrega la funcion y dos indices, y se puede repetir", async () => {
  const base = await crearBase();
  try {
    const indices = async () => (await base.query<{ i: string }>(
      "select indexname as i from pg_indexes where schemaname = 'public' order by 1")).rows.map((r) => r.i);
    const [antes, antesIndices] = [await estado(base), await indices()];
    await aplicar(base, MIGRACION);
    const [despues, despuesIndices] = [await estado(base), await indices()];
    assert.deepEqual(despuesIndices.filter((i) => !antesIndices.includes(i)), ["idx_community_events_foto", "idx_community_posts_imagenes"]);
    assert.deepEqual(
      despues.funciones.filter((f) => !antes.funciones.some((a) => a.firma === f.firma)).map((f) => [f.firma, f.permisos]),
      [["public.fotos_de_comunidad_sin_uso(integer)", "postgres:EXECUTE service_role:EXECUTE"]]);
    await aplicar(base, MIGRACION);
    assert.deepEqual([await estado(base), await indices()], [despues, despuesIndices], "repetirla no cambia nada");

    await revertir(base, REVERSION);
    assert.deepEqual(await estado(base), antes, "la reversion quita la funcion y su registro");
    await revertir(base, REVERSION);
    assert.deepEqual(await estado(base), antes, "la reversion se puede repetir");
  } finally {
    await base.close();
  }
});
