/**
 * 20261227000400: invitacion_pide_aprobacion dice si un enlace de invitacion vigente manda una solicitud en vez de dar
 * la entrada, y se calla con cualquier otro. Sobre las funciones REALES de comunidades en PGlite
 * (scripts/lib/pglite-comunidades.ts): lo que dice se compara con lo que hace canjear_invitacion_comunidad.
 * La vista previa del enlace: test-comunidades-invitaciones-vista-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-invitacion-pide-aprobacion-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConEventosAlCerrar, esperaError, MIGRACION_INVITACION_PIDE_APROBACION, nuevaComunidad,
  nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, foto, revertir, sinDejarHuella, sola } from "./lib/probar-migracion";

const FIRMA = "public.invitacion_pide_aprobacion(text)";
const REVERSION = "docs/rollback/20261227000400_comunidades_invitacion_pide_aprobacion_rollback.sql";
const SQL = "select public.invitacion_pide_aprobacion($1) as r";

let db: PGlite;
let antes: string[];
before(async () => {
  db = await crearBaseConEventosAlCerrar();
  antes = await foto(db);
  await aplicar(db, MIGRACION_INVITACION_PIDE_APROBACION);
});
after(async () => { await db?.close(); });

interface Enlace { invite_id: string; token: string }

const rpc = async <T>(usuario: string, fn: string, args: unknown[]): Promise<T> =>
  sola((await comoUsuario(db, usuario, () =>
    db.query<{ r: T }>(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) as r`, args))).rows).r;

/** Lo que contesta la funcion como la pide la pagina: service_role, sin sesion. */
const pideAprobacion = async (token: string | null): Promise<boolean | null> =>
  sola((await comoUsuario(db, null, () => db.query<{ r: boolean | null }>(SQL, [token]), "service_role")).rows).r;

const enlace = (dueno: string, comunidad: string, o: { usos?: number; directo?: boolean } = {}) =>
  rpc<Enlace>(dueno, "crear_invitacion_comunidad", [comunidad, 7, o.usos ?? null, o.directo ?? false]);

/** Lo que pasa de verdad al tocar, con alguien que nunca ha estado ahi. */
const alTocar = async (token: string) =>
  (await rpc<{ resultado: string }>(await nuevoPerfil(db), "canjear_invitacion_comunidad", [token])).resultado;

test("dice lo que va a pasar al tocar: pedir entrar o entrar", async () => {
  const dueno = await nuevoPerfil(db);
  const privada = await nuevaComunidad(db, dueno, { privada: true });
  const publica = await nuevaComunidad(db, dueno);
  for (const [comunidad, directo, pide, resultado] of [
    [privada, false, true, "solicitud"],
    [privada, true, false, "miembro"],
    [publica, false, false, "miembro"],
    [publica, true, false, "miembro"],
  ] as const) {
    const { token } = await enlace(dueno, comunidad, { directo });
    assert.equal(await pideAprobacion(token), pide, `privada=${comunidad === privada} directo=${directo}`);
    assert.equal(await alTocar(token), resultado);
  }
});

test("si la comunidad cambia de privacidad, contesta con la de ahora", async () => {
  const dueno = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, dueno, { privada: true });
  const { token } = await enlace(dueno, comunidad);
  assert.equal(await pideAprobacion(token), true);
  await db.query("update public.communities set es_privada = false where id = $1", [comunidad]);
  assert.equal(await pideAprobacion(token), false);
});

test("un enlace que no existe o ya no esta vigente no dice nada de la comunidad", async () => {
  const dueno = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, dueno, { privada: true });
  const vigente = await enlace(dueno, comunidad);
  for (const token of ["0".repeat(64), vigente.token.toUpperCase(), vigente.token.slice(1), `${vigente.token} `, "", null]) {
    assert.equal(await pideAprobacion(token), null, `token ${String(token).slice(0, 4)}`);
  }

  const casos: Array<[string, (e: Enlace) => Promise<unknown>]> = [
    ["agotado", (e) => db.query("update public.community_invites set usos = max_usos where id = $1", [e.invite_id])],
    ["caducado", (e) => db.query("update public.community_invites set expira_at = now() where id = $1", [e.invite_id])],
    ["revocado", (e) => rpc(dueno, "revocar_invitacion_comunidad", [e.invite_id])],
    ["de una comunidad oculta", () => db.query("update public.communities set is_hidden = true where id = $1", [comunidad])],
    ["de una comunidad cerrada", () => db.query("update public.communities set archived_at = now() where id = $1", [comunidad])],
  ];
  for (const [cual, cerrar] of casos) {
    const e = await enlace(dueno, comunidad, { usos: 1 });
    await sinDejarHuella(db, async () => {
      assert.equal(await pideAprobacion(e.token), true);
      await cerrar(e);
      assert.equal(await pideAprobacion(e.token), null, cual);
    });
  }
});

test("solo la ejecuta el servidor, y ni con permiso para llamarla alcanza para leer un enlace", async () => {
  const dueno = await nuevoPerfil(db);
  const { token } = await enlace(dueno, await nuevaComunidad(db, dueno, { privada: true }));
  await esperaError(comoUsuario(db, null, () => db.query(SQL, [token]), "anon"), /permission denied for function/, "42501");
  for (const persona of [dueno, await nuevoPerfil(db)]) {
    await esperaError(comoUsuario(db, persona, () => db.query(SQL, [token])), /permission denied for function/, "42501");
  }
  // Corre con los permisos de quien llama: un permiso de mas en la funcion no abre las tablas.
  await db.exec(`grant execute on function ${FIRMA} to authenticated`);
  try {
    await esperaError(comoUsuario(db, dueno, () => db.query(SQL, [token])), /^permission denied for (table|function) (?!invitacion_pide)/, "42501");
  } finally {
    await db.exec(`revoke execute on function ${FIRMA} from authenticated`);
  }
});

test("es lo unico que cambia, y se puede aplicar otra vez", async () => {
  const despues = await foto(db);
  assert.deepEqual(despues.filter((linea) => !antes.includes(linea)).map((linea) => linea.split(" | ")[0]), ["invitacion_pide_aprobacion(text)"]);
  assert.deepEqual(antes.filter((linea) => !despues.includes(linea)), []);
  await aplicar(db, MIGRACION_INVITACION_PIDE_APROBACION);
  assert.deepEqual(await foto(db), despues);
});

test("si ya hay otra version de la funcion, se detiene", async () => {
  const sql = await readFile(MIGRACION_INVITACION_PIDE_APROBACION, "utf8");
  await sinDejarHuella(db, async () => {
    await db.exec("create or replace function public.invitacion_pide_aprobacion(p_token text) returns boolean language sql as 'select true'");
    await esperaError(db.exec(sql), /^FRENO: invitacion_pide_aprobacion ya existe con otro cuerpo \(md5 [0-9a-f]{32}\)\. No se aplica nada\.$/);
  });
});

test("la reversion deja todo como estaba, y se puede repetir", async () => {
  await db.exec(`create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (version text primary key);
    insert into supabase_migrations.schema_migrations values ('20261223190000'), ('20261227000400')`);
  for (let vez = 0; vez < 2; vez++) {
    await revertir(db, REVERSION);
    assert.deepEqual(await foto(db), antes);
  }
  const { rows } = await db.query<{ version: string }>("select version from supabase_migrations.schema_migrations");
  assert.deepEqual(rows.map(({ version }) => version), ["20261223190000"]);
  // Y despues se puede volver a aplicar.
  await aplicar(db, MIGRACION_INVITACION_PIDE_APROBACION);
});
