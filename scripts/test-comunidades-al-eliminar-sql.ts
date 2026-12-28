/**
 * Migracion "al eliminar" (20261222235000): que pasa cuando el owner elimina su comunidad (archivar_comunidad), con
 * las funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts):
 * - los eventos que faltan por terminar se cancelan y se avisa a quien marco "Asistire", con los filtros de
 *   cancelar_evento_comunidad y un solo aviso por persona (20261223190000), que nombra dos y cuenta los demas
 *   (20261227000500);
 * - la solicitud pendiente de una comunidad que ya no se ve deja de salir en "Solicitudes pendientes";
 * - eliminar la comunidad y nombrar o quitar moderadores piden una cuenta activa, como las demas puertas del mando.
 * PGlite tiene una sola conexion: el orden de llaves y filas se fija en la definicion. El freno, el verify y la
 * reversion: test-comunidades-al-eliminar-migracion-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-al-eliminar-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, darRol, esperaError, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";

/** Tupla de `N` ids, para `const [owner, vecino] = await perfiles(2)`. */
type Ids<N extends number, T extends string[] = []> = T["length"] extends N ? T : Ids<N, [...T, string]>;
interface Archivada { id: string; archivada: boolean }
interface Aviso { user_id: string; tipo: string; titulo: string; mensaje: string; data: unknown }
interface OpcionesDeEvento { titulo?: string; inicia?: string; termina?: string | null; cambio?: string }

const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const SUSPENDIDA = /^Tu cuenta esta suspendida\.$/;
const NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const SOLO_MANDO = /^Solo quien administra la comunidad puede archivarla\.$/;
const CANCELADO = /^Ese evento esta cancelado\.$/;

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba ------------------------------------------------

/** La unica fila de un resultado. */
function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}
/** `n` perfiles nuevos, creados uno tras otro. */
async function perfiles<N extends number>(n: N): Promise<Ids<N>> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await nuevoPerfil(db));
  return ids as Ids<N>;
}
/** Una RPC de un solo valor como esa persona (authenticated); `null` = sin sesion. */
function rpc<T>(userId: string | null, fn: string, args: unknown[]) {
  const marcas = args.map((_, i) => `$${i + 1}`).join(", ");
  return comoUsuario(db, userId, () => db.query<{ r: T }>(`select public.${fn}(${marcas}) as r`, args));
}
const archivar = (u: string | null, comunidad: string) => rpc<Archivada>(u, "archivar_comunidad", [comunidad]);
/** La unica fila de una consulta como postgres (sin RLS). */
const fila = async <T>(sql: string, params: unknown[] = []): Promise<T> => sola((await db.query<T>(sql, params)).rows);

/** Un evento sin hilo, como postgres; sin opciones, dentro de 3 dias. `cambio` es un SET mas para esa fila. */
async function evento(comunidad: string, o: OpcionesDeEvento = {}): Promise<string> {
  const { id } = await fila<{ id: string }>(
    `insert into public.community_events (community_id, titulo, inicia_at, termina_at, lugar_nombre)
     values ($1, $2, now() + $3::interval, now() + $4::interval, 'Parque del barrio') returning id`,
    [comunidad, o.titulo ?? "Limpieza del parque", o.inicia ?? "3 days", o.termina ?? null]);
  if (o.cambio !== undefined) await db.query(`update public.community_events set ${o.cambio} where id = $1`, [id]);
  return id;
}
const vaA = (persona: string, id: string) =>
  db.query("insert into public.community_event_rsvps (event_id, user_id) values ($1, $2)", [id, persona]);
const suspender = (u: string, si = true) =>
  db.query("update public.profiles set is_hidden = $2 where id = $1", [u, si]);
const archivada = async (comunidad: string): Promise<boolean> =>
  (await fila<{ a: boolean }>("select archived_at is not null as a from public.communities where id = $1",
    [comunidad])).a;
/** cancelado_at y updated_at como texto (al microsegundo): sirve para ver si la fila se movio. */
const sello = (id: string) =>
  fila<{ cancelado: string | null; escrito: string }>(
    "select cancelado_at::text as cancelado, updated_at::text as escrito from public.community_events where id = $1",
    [id]);
/** Los avisos de una persona, del mas viejo al mas nuevo y por mensaje. */
const avisosDe = async (persona: string): Promise<Aviso[]> =>
  (await db.query<Aviso>(
    "select user_id, tipo, titulo, mensaje, data from public.notifications where user_id = $1 order by created_at, mensaje",
    [persona])).rows;
const totalDeAvisos = async (): Promise<number> =>
  (await fila<{ n: number }>("select count(*)::int as n from public.notifications")).n;
const nombreDe = async (comunidad: string): Promise<string> =>
  (await fila<{ n: string }>("select nombre as n from public.communities where id = $1", [comunidad])).n;
/** La fecha de un evento en hora de Puebla (UTC-6 todo el ano), como `24/12/2026, 7:30 p.m.`. */
async function fechaDeAviso(id: string): Promise<string> {
  const { i } = await fila<{ i: Date }>("select inicia_at as i from public.community_events where id = $1", [id]);
  const p = new Date(i.getTime() - 6 * 3_600_000);
  const dos = (n: number) => String(n).padStart(2, "0");
  const h = p.getUTCHours();
  return `${dos(p.getUTCDate())}/${dos(p.getUTCMonth() + 1)}/${p.getUTCFullYear()}, `
    + `${h % 12 === 0 ? 12 : h % 12}:${dos(p.getUTCMinutes())} ${h < 12 ? "a.m." : "p.m."}`;
}
const aviso = async (persona: string, comunidad: string, id: string, titulo = "Limpieza del parque"): Promise<Aviso> => ({
  user_id: persona,
  tipo: "comunidad_evento",
  titulo: `Evento cancelado en ${await nombreDe(comunidad)}`,
  mensaje: `${titulo} (${await fechaDeAviso(id)}) fue cancelado: la comunidad ya no existe.`,
  data: { accion: "cancelado" },
});
/** El de quien iba a varios: uno solo, con los dos primeros en el orden en que iban a ser y la cuenta de los demas. */
async function avisoDeVarios(
  persona: string, comunidad: string, iba: readonly (readonly [string, string])[],
): Promise<Aviso> {
  const cuales = await Promise.all(iba.slice(0, 2).map(async ([id, titulo]) => `${titulo} (${await fechaDeAviso(id)})`));
  const demas = iba.length > 2 ? ` y ${iba.length - 2} más` : "";
  return {
    user_id: persona,
    tipo: "comunidad_evento",
    titulo: `Eventos cancelados en ${await nombreDe(comunidad)}`,
    mensaje: `Se cancelaron ${iba.length} eventos a los que ibas: ${cuales.join(", ")}${demas}. La comunidad ya no existe.`,
    data: { accion: "cancelado" },
  };
}

// --- Los eventos -------------------------------------------------------------------

test("eliminar la comunidad cancela su evento proximo y avisa a quien va", async () => {
  const [owner, ana, luis, sinIr] = await perfiles(4);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [ana, luis, sinIr]) await nuevoMiembro(db, comunidad, m);
  const id = await evento(comunidad);
  for (const m of [ana, luis]) await vaA(m, id);

  assert.deepEqual(sola((await archivar(owner, comunidad)).rows).r, { id: comunidad, archivada: true });

  assert.equal(await archivada(comunidad), true);
  assert.notEqual((await sello(id)).cancelado, null);
  // El aviso no lleva community_id ni event_id: esas paginas ya no abren, y sin ellos la app va a la lista.
  for (const m of [ana, luis]) assert.deepEqual(await avisosDe(m), [await aviso(m, comunidad, id)]);
  assert.deepEqual(await avisosDe(sinIr), []);
  // Las asistencias se quedan, como al cancelar un solo evento.
  assert.equal((await fila<{ n: number }>("select asistentes_count as n from public.community_events where id = $1",
    [id])).n, 2);
});

test("solo cambian los eventos que faltan por terminar, uno por uno", async () => {
  const [owner, ana] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  const otra = await nuevaComunidad(db, owner);
  for (const c of [comunidad, otra]) await nuevoMiembro(db, c, ana);
  const proximo = await evento(comunidad, { titulo: "Bazar" });
  // Empezo hace una hora: sin hora de fin termina 4 h despues de empezar.
  const enCurso = await evento(comunidad, { titulo: "Clase de baile", inicia: "-1 hour" });
  const largo = await evento(comunidad, { titulo: "Feria", inicia: "-2 days", termina: "1 day" });
  const terminado = await evento(comunidad, { titulo: "Posada", inicia: "-5 hours" });
  const cancelado = await evento(comunidad, { titulo: "Carrera", cambio: "cancelado_at = now() - interval '1 day'" });
  const ajeno = await evento(otra, { titulo: "Cine" });
  const todos = [proximo, enCurso, largo, terminado, cancelado, ajeno];
  for (const id of todos) await vaA(ana, id);
  const intactos = await Promise.all([terminado, cancelado, ajeno].map(sello));

  await archivar(owner, comunidad);

  for (const id of [proximo, enCurso, largo]) assert.notEqual((await sello(id)).cancelado, null);
  assert.deepEqual(await Promise.all([terminado, cancelado, ajeno].map(sello)), intactos);
  assert.deepEqual(await avisosDe(ana),
    [await avisoDeVarios(ana, comunidad, [[largo, "Feria"], [enCurso, "Clase de baile"], [proximo, "Bazar"]])]);
});

test("cada quien recibe un solo aviso, con los eventos a los que iba", async () => {
  const [owner, ana, bea, luis, eva] = await perfiles(5);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [ana, bea, luis, eva]) await nuevoMiembro(db, comunidad, m);
  const bazar = await evento(comunidad, { titulo: "Bazar", inicia: "5 days" });
  const feria = await evento(comunidad, { titulo: "Feria", inicia: "2 days" });
  const oculto = await evento(comunidad, { titulo: "Rifa", cambio: "oculto_por_moderacion = true" });
  for (const id of [bazar, feria, oculto]) await vaA(ana, id);
  for (const id of [feria, bazar]) await vaA(bea, id);
  for (const id of [bazar, oculto]) await vaA(luis, id);
  await vaA(eva, oculto);

  await archivar(owner, comunidad);

  for (const quien of [ana, bea]) {
    assert.deepEqual(await avisosDe(quien),
      [await avisoDeVarios(quien, comunidad, [[feria, "Feria"], [bazar, "Bazar"]])]);
  }
  assert.deepEqual(await avisosDe(luis), [await aviso(luis, comunidad, bazar, "Bazar")]);
  assert.deepEqual(await avisosDe(eva), []);
  for (const id of [bazar, feria, oculto]) assert.notEqual((await sello(id)).cancelado, null);
});

test("quien iba a muchos lee los dos primeros y cuantos mas, y cada quien recibe su propia cuenta", async () => {
  const [owner, ana, bea, luis, eva] = await perfiles(5);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [ana, bea, luis, eva]) await nuevoMiembro(db, comunidad, m);
  const ids: string[] = [];
  for (let dia = 1; dia <= 5; dia++) ids.push(await evento(comunidad, { titulo: `Taller ${dia}`, inicia: `${dia} days` }));
  const iba = (cuales: readonly number[]) => cuales.map((i) => [ids[i]!, `Taller ${i + 1}`] as const);
  // Los dos primeros son los mismos para Ana, Bea y Eva; a Eva no le sobra ninguno.
  const planes: ReadonlyArray<readonly [string, readonly number[]]> =
    [[ana, [0, 1, 2, 3, 4]], [bea, [0, 1, 3]], [luis, [1, 2, 3, 4]], [eva, [0, 1]]];
  for (const [persona, cuales] of planes) for (const i of cuales) await vaA(persona, ids[i]!);

  await archivar(owner, comunidad);

  for (const [persona, cuales] of planes) {
    assert.deepEqual(await avisosDe(persona), [await avisoDeVarios(persona, comunidad, iba(cuales))]);
  }
  const [{ mensaje }] = await avisosDe(ana) as [Aviso];
  assert.match(mensaje, /^Se cancelaron 5 eventos a los que ibas: Taller 1 \([^)]+\), Taller 2 \([^)]+\) y 3 más\. La comunidad ya no existe\.$/);
});

test("los eventos a la misma hora salen por id, sin importar el orden en que la persona dijo que iba", async () => {
  const [owner, ana, bea] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [ana, bea]) await nuevoMiembro(db, comunidad, m);
  // Se guardan del id mayor al menor, al reves de como deben salir, y en una sola sentencia: la misma hora para todos.
  const ids = Array.from({ length: 4 }, () => randomUUID()).sort().reverse();
  const titulos = ["Bazar", "Cine", "Danza", "Feria"];
  await db.query(
    `insert into public.community_events (id, community_id, titulo, inicia_at, lugar_nombre)
     select e.id, $1, e.titulo, now() + interval '2 days', 'Parque del barrio'
       from unnest($2::uuid[], $3::text[]) as e(id, titulo)`, [comunidad, ids, titulos]);
  for (const id of ids) await vaA(ana, id);
  for (const id of [...ids].reverse()) await vaA(bea, id);

  await archivar(owner, comunidad);

  const porId = ids.map((id, i) => [id, titulos[i]!] as const).reverse();
  for (const quien of [ana, bea]) {
    assert.deepEqual(await avisosDe(quien), [await avisoDeVarios(quien, comunidad, porId)]);
  }
});

test("no se avisa a quien elimina, a quien tiene bloqueo con esa persona ni a una cuenta suspendida", async () => {
  const [owner, ana, bloqueo, bloqueado, suspendido] = await perfiles(5);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [ana, bloqueo, bloqueado, suspendido]) await nuevoMiembro(db, comunidad, m);
  const id = await evento(comunidad);
  for (const m of [owner, ana, bloqueo, bloqueado, suspendido]) await vaA(m, id);
  await bloquear(db, bloqueo, owner);
  await bloquear(db, owner, bloqueado);
  await suspender(suspendido);

  await archivar(owner, comunidad);

  assert.equal((await avisosDe(ana)).length, 1);
  for (const m of [owner, bloqueo, bloqueado, suspendido]) assert.deepEqual(await avisosDe(m), []);
});

test("lo oculto por moderacion se cancela sin aviso: el evento, o todos si la oculta es la comunidad", async () => {
  const [owner, ana] = await perfiles(2);
  const [visible, oculta] = [await nuevaComunidad(db, owner), await nuevaComunidad(db, owner, { oculta: true })];
  for (const c of [visible, oculta]) await nuevoMiembro(db, c, ana);
  const eventoOculto = await evento(visible, { cambio: "oculto_por_moderacion = true" });
  const enOculta = await evento(oculta);
  for (const id of [eventoOculto, enOculta]) await vaA(ana, id);

  for (const c of [visible, oculta]) await archivar(owner, c);

  for (const id of [eventoOculto, enOculta]) assert.notEqual((await sello(id)).cancelado, null);
  assert.deepEqual(await avisosDe(ana), []);
});

test("un segundo toque da P0002, sin otro aviso y sin mover nada", async () => {
  const [owner, ana] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, ana);
  const id = await evento(comunidad);
  await vaA(ana, id);
  await archivar(owner, comunidad);
  const primera = await sello(id);

  await esperaError(archivar(owner, comunidad), NO_DISPONIBLE, "P0002");
  assert.deepEqual(await sello(id), primera);
  assert.equal((await avisosDe(ana)).length, 1);
});

test("si un admin recupera la comunidad, sus eventos siguen cancelados y ya no se puede asistir", async () => {
  const [owner, ana] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, ana);
  const id = await evento(comunidad);
  await archivar(owner, comunidad);
  await db.query("update public.communities set archived_at = null where id = $1", [comunidad]);
  await esperaError(rpc(ana, "alternar_asistencia_evento", [id, true]), CANCELADO, "22023");
});

// --- Quien puede ---------------------------------------------------------------------

test("con la cuenta suspendida no se elimina la comunidad: no cambia nada y no sale ningun aviso", async () => {
  const [owner, ana] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, ana);
  const id = await evento(comunidad);
  await vaA(ana, id);
  const antes = await sello(id);
  await suspender(owner);

  await esperaError(archivar(owner, comunidad), SUSPENDIDA, "42501");
  assert.equal(await archivada(comunidad), false);
  assert.deepEqual(await sello(id), antes);
  assert.deepEqual(await avisosDe(ana), []);

  await suspender(owner, false);
  await archivar(owner, comunidad);
  assert.equal(await archivada(comunidad), true);
});

test("solo el owner o un admin de VICINO: nadie mas la elimina", async () => {
  const [owner, moderador, vecino, ajeno, moderadorDeVicino, admin] = await perfiles(6);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  await nuevoMiembro(db, comunidad, vecino);
  const id = await evento(comunidad);
  await vaA(vecino, id);
  await darRol(db, moderadorDeVicino, "moderator");
  await darRol(db, admin, "admin");
  const antes = await totalDeAvisos();

  await esperaError(archivar(null, comunidad), SIN_SESION, "42501");
  for (const u of [moderador, vecino, ajeno, moderadorDeVicino]) {
    await esperaError(archivar(u, comunidad), SOLO_MANDO, "42501");
  }
  assert.equal(await archivada(comunidad), false);
  assert.equal((await sello(id)).cancelado, null);
  assert.equal(await totalDeAvisos(), antes);

  // El admin entra sin ser miembro, y quien iba al evento tambien recibe su aviso.
  assert.deepEqual(sola((await archivar(admin, comunidad)).rows).r, { id: comunidad, archivada: true });
  assert.deepEqual(await avisosDe(vecino), [await aviso(vecino, comunidad, id)]);
  // Un id que no existe no se da por eliminado.
  await esperaError(archivar(admin, "00000000-0000-4000-8000-000000000000"), NO_DISPONIBLE, "P0002");
});

test("un admin de VICINO la elimina como antes, tambien con su propia cuenta suspendida", async () => {
  const [owner, admin] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await darRol(db, admin, "admin");
  await suspender(admin);

  assert.deepEqual(sola((await archivar(admin, comunidad)).rows).r, { id: comunidad, archivada: true });
  assert.equal(await archivada(comunidad), true);
});

test("con la cuenta suspendida no se nombra ni se quita a un moderador", async () => {
  const [owner, moderador, vecino] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  await nuevoMiembro(db, comunidad, vecino);
  const roles = async () => (await db.query<{ role: string }>(
    "select role from public.community_members where community_id = $1 and user_id = any($2::uuid[]) order by role",
    [comunidad, [moderador, vecino]])).rows.map((r) => r.role);
  await suspender(owner);

  await esperaError(rpc(owner, "nombrar_moderador_comunidad", [comunidad, vecino]), SUSPENDIDA, "42501");
  await esperaError(rpc(owner, "quitar_moderador_comunidad", [comunidad, moderador]), SUSPENDIDA, "42501");
  assert.deepEqual(await roles(), ["member", "moderator"]);
  assert.deepEqual(await avisosDe(vecino), []);

  // Con la cuenta activa, las dos siguen igual que antes.
  await suspender(owner, false);
  await rpc(owner, "nombrar_moderador_comunidad", [comunidad, vecino]);
  await rpc(owner, "quitar_moderador_comunidad", [comunidad, moderador]);
  assert.deepEqual(await roles(), ["member", "moderator"]);
  assert.equal((await avisosDe(vecino)).length, 1);
});

// --- Las solicitudes pendientes ---------------------------------------------------------

test("la solicitud pendiente de una comunidad eliminada u oculta no sale en mis solicitudes", async () => {
  const [owner, ana, otra] = await perfiles(3);
  const nueva = () => nuevaComunidad(db, owner, { privada: true });
  const [viva, eliminada, oculta] = [await nueva(), await nueva(), await nueva()];
  for (const c of [viva, eliminada, oculta]) await rpc(ana, "solicitar_union_comunidad", [c, null]);
  await rpc(otra, "solicitar_union_comunidad", [viva, null]);
  const mias = async (): Promise<string[]> =>
    (await comoUsuario(db, ana, () => db.query<{ community_id: string; status: string }>(
      "select community_id, status from public.mis_solicitudes_union()"))).rows
      .map((s) => `${s.community_id} ${s.status}`).sort();
  const pendientes = (...ids: string[]) => ids.map((c) => `${c} pendiente`).sort();
  assert.deepEqual(await mias(), pendientes(viva, eliminada, oculta));

  await archivar(owner, eliminada);
  const ocultar = (si: boolean) => db.query("update public.communities set is_hidden = $2 where id = $1", [oculta, si]);
  await ocultar(true);
  assert.deepEqual(await mias(), pendientes(viva));

  // Solo se deja de ensenar: la fila sigue pendiente y vuelve si moderacion restaura la comunidad.
  await ocultar(false);
  assert.deepEqual(await mias(), pendientes(viva, oculta));
});

test("una solicitud ya respondida se queda en el historial aunque la comunidad se elimine", async () => {
  const [owner, ana] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  const { id } = sola((await rpc<{ id: string }>(ana, "solicitar_union_comunidad", [comunidad, null])).rows).r;
  await rpc(owner, "resolver_solicitud_union", [id, false]);
  await archivar(owner, comunidad);
  const { rows } = await comoUsuario(db, ana, () => db.query<{ id: string; status: string }>(
    "select id, status from public.mis_solicitudes_union()"));
  assert.deepEqual(rows, [{ id, status: "rechazada" }]);
});

// --- El orden de llaves y filas ------------------------------------------------------------

test("archivar toma mando, eventos, las filas de evento por id y al final communities", async () => {
  const { d } = await fila<{ d: string }>(
    "select pg_get_functiondef('public.archivar_comunidad(uuid)'::regprocedure) as d");
  const cuerpo = d.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
  const posiciones = [/'comunidad:mando:'/, /'comunidad:eventos:'/, /ORDER BY e\.id\s+FOR UPDATE/,
    /UPDATE (public\.)?community_events/, /UPDATE (public\.)?communities/].map((r) => cuerpo.search(r));
  assert.ok(posiciones.every((p) => p >= 0), `falta un paso: ${posiciones.join(", ")}`);
  assert.deepEqual(posiciones, [...posiciones].sort((a, b) => a - b));
  // Cada fila de evento se escribe una sola vez (cabecera de 20261214120000).
  assert.equal(cuerpo.match(/UPDATE (public\.)?community_events/g)?.length, 1);
});
