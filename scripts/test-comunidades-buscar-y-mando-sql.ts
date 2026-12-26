/**
 * Buscar comunidades por su nombre, pasárselas a otra persona, quién las hereda y a quién se le avisa al hacer pública
 * una privada (20261229001500), con las funciones REALES de comunidades cargadas en PGlite
 * (scripts/lib/pglite-comunidades.ts). PGlite tiene una sola conexión: dos personas a la vez se prueban una después de
 * la otra, que es como las deja la llave comunidad:mando. Que la llave se toma se mira en pg_locks, y lo que cambia
 * mientras alguien la espera se finge al pedirla.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-buscar-y-mando-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConEventosDosOrganizadores, crearBaseConOrganizadores, esperaError,
  MIGRACION_BUSCAR_Y_MANDO as MIGRACION, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, bloque, comentar, conOtraLinea, definicion, escapar, foto, md5DelCuerpo, revertir, sinDejarHuella,
  sola } from "./lib/probar-migracion";

const REVERSION = "docs/rollback/20261229001500_comunidades_buscar_y_mando_rollback.sql";
const BUSCAR = "public.buscar_comunidades(text, double precision, double precision, integer)";
const PASAR = "public.pasar_mando_comunidad(uuid, uuid)";
const TRASPASA = "public.comunidad_traspasa_mando(uuid, uuid)";
const NOMBRAR = "public.nombrar_moderador_comunidad(uuid, uuid)";
const VISIBILIDAD = "public.editar_visibilidad_comunidad(uuid, boolean)";

const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const SUSPENDIDA = /^Tu cuenta esta suspendida\.$/;
const LARGO = /^Escribe de 3 a 60 letras\.$/;
const UBICACION = /^Ubicacion invalida\.$/;
const FALTAN_DATOS = /^Faltan datos\.$/;
const SOLO_QUIEN_ADMINISTRA = /^Solo quien administra la comunidad puede pasarla\.$/;
const NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const NO_ES_MIEMBRO = /^Esa persona no es miembro de la comunidad\.$/;
const NO_PUEDE = /^Esa persona no puede administrar otra comunidad por ahora\.$/;
const SOLO_QUIEN_ADMINISTRA_NOMBRA = /^Solo quien administra la comunidad puede nombrar moderadores\.$/;

type Rol = "owner" | "moderator" | "member";
/** Tupla de `N` ids, para `const [duena, ana] = await personas(2)`. */
type Ids<N extends number, T extends string[] = []> = T["length"] extends N ? T : Ids<N, [...T, string]>;
type Donde = readonly [number | null, number | null];
interface Encontrada {
  id: string; nombre: string; distancia_m: number | null; es_privada: boolean; soy_miembro: boolean; mi_rol: Rol | null;
  solicitud_pendiente: boolean; puedo_entrar: boolean; foto_path: string | null;
}
interface Aviso { tipo: string; titulo: string; mensaje: string; data: { community_id?: string } }

let db: PGlite;
before(async () => { db = await crearBaseConOrganizadores(); });
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba ----------------------------------------------------------

const como = <T>(u: string | null, sql: string, params: unknown[] = [], base = db, rol?: "anon" | "service_role") =>
  comoUsuario(base, u, async () => (await base.query<T>(sql, params)).rows, rol);
const fila = async <T>(sql: string, params: unknown[] = [], base = db): Promise<T> =>
  sola((await base.query<T>(sql, params)).rows);
const personas = <N extends number>(n: N) =>
  Promise.all(Array.from({ length: n }, () => nuevoPerfil(db))) as unknown as Promise<Ids<N>>;

/** Donde está quien busca. Las comunidades nacen aquí y `km` las aleja hacia el norte (el radio de descubrir es de 5). */
const AQUI: Donde = [19.04, -98.2];
const SIN_UBICACION: Donde = [null, null];
const alNorte = (km: number): Donde => [19.04 + km / 111, -98.2];
async function fundar(
  quien: string, nombre: string, { km = 0, ...o }: { privada?: boolean; oculta?: boolean; archivada?: boolean; km?: number } = {},
): Promise<string> {
  const id = await nuevaComunidad(db, quien, o);
  await db.query("update public.communities set nombre = $2, centro = point(-98.2, $3)::public.geography where id = $1",
    [id, nombre, alNorte(km)[0]]);
  return id;
}
const buscar = (u: string | null, texto: string | null, donde: Donde = AQUI, tope: number | null = null) =>
  como<Encontrada>(u, "select * from public.buscar_comunidades($1, $2, $3, $4)", [texto, ...donde, tope]);
const nombres = async (...args: Parameters<typeof buscar>) => (await buscar(...args)).map((c) => c.nombre);
const pedirEntrar = (u: string, comunidad: string) => como(u, "select public.solicitar_union_comunidad($1, null)", [comunidad]);

const pasar = async (u: string | null, comunidad: string | null, persona: string | null) =>
  sola(await como<{ r: { community_id: string; user_id: string; mi_rol: Rol } }>(
    u, "select public.pasar_mando_comunidad($1, $2) as r", [comunidad, persona])).r;
/** Entrar o salir: el mismo botón. */
const alternar = (u: string, comunidad: string) => como(u, "select public.alternar_membresia_comunidad($1)", [comunidad]);
const borrarCuenta = (u: string) => como(null, "select public.delete_user_data($1)", [u], db, "service_role");
const nombrar = (u: string, comunidad: string, persona: string) =>
  como(u, "select public.nombrar_moderador_comunidad($1, $2)", [comunidad, persona]);

async function roles(comunidad: string): Promise<Record<string, Rol>> {
  const { rows } = await db.query<{ user_id: string; role: Rol }>(
    "select user_id, role from public.community_members where community_id = $1 and left_at is null", [comunidad]);
  return Object.fromEntries(rows.map((m) => [m.user_id, m.role]));
}
/** Quien administra una comunidad. Siempre es una sola persona, la de owner_id; ninguna, solo si ya no queda nadie. */
async function administra(comunidad: string): Promise<string | null> {
  const { owner_id, archivada } = await fila<{ owner_id: string | null; archivada: boolean }>(
    "select owner_id, archived_at is not null as archivada from public.communities where id = $1", [comunidad]);
  const vivos = await roles(comunidad);
  assert.deepEqual(Object.keys(vivos).filter((u) => vivos[u] === "owner"), owner_id === null ? [] : [owner_id]);
  assert.equal(owner_id === null, Object.keys(vivos).length === 0);
  assert.equal(archivada, owner_id === null);
  return owner_id;
}
const avisosDe = async (u: string): Promise<Aviso[]> => (await db.query<Aviso>(
  "select tipo, titulo, mensaje, data from public.notifications where user_id = $1 order by created_at, id", [u])).rows;
/** La comunidad con sus miembros, sus solicitudes y todos los avisos: lo que no se mueve cuando algo se rechaza. */
const todo = (comunidad: string) => fila(
  `select to_jsonb(c) as c, (select jsonb_agg(to_jsonb(m) order by m.user_id) from public.community_members m
                              where m.community_id = c.id) as miembros,
          (select jsonb_agg(to_jsonb(r) order by r.id) from public.community_join_requests r where r.community_id = c.id) as solicitudes,
          (select count(*)::int from public.notifications) as avisos
     from public.communities c where c.id = $1`, [comunidad]);
/** De estas llaves, las que la transacción abierta ya tomó. */
const tomadas = async (llaves: string[]): Promise<string[]> => (await db.query<{ llave: string }>(
  `select l.llave from unnest($1::text[]) with ordinality as l(llave, orden)
    where exists (select 1 from pg_locks p where p.locktype = 'advisory' and p.granted
                     and ((p.classid::bigint << 32) | p.objid::bigint) = hashtextextended(l.llave, 0))
    order by l.orden`, [llaves])).rows.map((f) => f.llave);
/** Desde aquí y hasta el final de la transacción, ningún aviso se puede guardar. */
const avisosDescompuestos = () => db.exec(`
  create function public.aviso_descompuesto() returns trigger language plpgsql as $$ begin raise exception 'sin avisos'; end $$;
  create trigger aviso_descompuesto before insert on public.notifications for each row execute function public.aviso_descompuesto()`);

// --- 1. Buscar por nombre ----------------------------------------------------------------

test("encuentra por cualquier parte del nombre, sin acentos, mayúsculas ni espacios de más", async () => {
  const [duena, ana] = await personas(2);
  await fundar(duena, "Ángeles de la Peña");
  // Con la tilde escrita aparte y dos espacios, como la manda algún teclado.
  await fundar(duena, "Nin\u0303os  del Quiosco");
  for (const texto of ["angeles", "ÁNGELES", "ängeles", "a\u0301ngeles", "geles de", "  de   la  pena ", "PEÑA"]) {
    assert.deepEqual(await nombres(ana, texto), ["Ángeles de la Peña"], texto);
  }
  for (const texto of ["niños", "NINOS DEL", "ninos\tdel\nquiosco"]) {
    assert.deepEqual(await nombres(ana, texto), ["Nin\u0303os  del Quiosco"], texto);
  }
  assert.deepEqual(await nombres(ana, "angelitos"), []);
});

test("un nombre con letras de adorno sale con las del teclado, y al revés", async () => {
  const [duena, ana] = await personas(2);
  for (const [nombre, texto] of [
    ["𝗕𝗮𝗿𝗿𝗶𝗼 𝗱𝗲 𝗦𝗮𝗻𝘁𝗶𝗮𝗴𝗼", "barrio de santiago"], ["Ｔｉａｎｇｕｉｓ", "tianguis"], ["Privada 1️⃣2️⃣", "privada 12"],
    ["Cuetlaxcōāpan", "cuetlaxcoapan"], ["❤️ Xonaca", "❤\ufe0e xonaca"],
  ] as const) {
    await fundar(duena, nombre);
    for (const escrito of [texto, texto.toUpperCase(), nombre]) assert.deepEqual(await nombres(ana, escrito), [nombre], escrito);
  }
});

test("%, _ y \\ son letras como las demás", async () => {
  const [duena, ana] = await personas(2);
  for (const nombre of ["Rebaja 100% barrio", "Rebaja 1000 barrio", "Club a_b", "Club axb", "Ruta c\\d", "Ruta cxd"]) {
    await fundar(duena, nombre);
  }
  assert.deepEqual(await nombres(ana, "100%"), ["Rebaja 100% barrio"]);
  assert.deepEqual(await nombres(ana, "a_b"), ["Club a_b"]);
  assert.deepEqual(await nombres(ana, "c\\d"), ["Ruta c\\d"]);
  for (const comodin of ["%%%", "___", "\\\\\\", "a%b", "%club%"]) assert.deepEqual(await nombres(ana, comodin), [], comodin);
});

test("primero las que empiezan igual; luego la más cercana o, sin ubicación, la de más miembros", async () => {
  const [duena, ana] = await personas(2);
  for (const [nombre, km, miembros] of [
    ["Amigos del jardín", 0, 40], ["El jardín grande", 3.2, 90], ["Jardín norte", 4.2, 5], ["Jardín sur", 1.2, 2],
    ["Jardín sureste", 1.3, 3],
  ] as const) {
    const id = await fundar(duena, nombre, { km });
    await db.query("update public.communities set miembros_count = $2 where id = $1", [id, miembros]);
  }
  // Sur y sureste quedan en el mismo tramo de 500 metros: entre ellas deciden los miembros.
  assert.deepEqual(await nombres(ana, "jardin"),
    ["Jardín sureste", "Jardín sur", "Jardín norte", "Amigos del jardín", "El jardín grande"]);
  assert.deepEqual((await buscar(ana, "jardin")).map((c) => c.distancia_m), [1500, 1500, 4500, 0, 3500]);
  assert.deepEqual(await nombres(ana, "jardin", SIN_UBICACION),
    ["Jardín norte", "Jardín sureste", "Jardín sur", "El jardín grande", "Amigos del jardín"]);
  assert.deepEqual((await buscar(ana, "jardin", SIN_UBICACION)).map((c) => c.distancia_m), [null, null, null, null, null]);
});

test("salen 20 a lo más", async () => {
  const [duena, ana] = await personas(2);
  for (let n = 1; n <= 23; n++) await fundar(duena, `Colonia número ${n}`);
  for (const [tope, salen] of [[null, 20], [500, 20], [5, 5], [0, 1], [-3, 1]] as const) {
    assert.equal((await buscar(ana, "colonia numero", AQUI, tope)).length, salen, String(tope));
  }
});

test("no salen las ocultas, las archivadas, las que no tienen a nadie ni las de alguien con quien hay un bloqueo", async () => {
  const [duena, ana, bloqueada, bloqueadora, moderadora] = await personas(5);
  await fundar(duena, "Huerto abierto", { km: 0.2 });
  await fundar(duena, "Huerto oculto", { oculta: true });
  await fundar(duena, "Huerto archivado", { archivada: true });
  const vacia = await fundar(duena, "Huerto vacío");
  await db.query("update public.communities set miembros_count = 0 where id = $1", [vacia]);
  await fundar(bloqueada, "Huerto de quien bloqueé");
  await fundar(bloqueadora, "Huerto de quien me bloqueó");
  // Solo cuenta el bloqueo con quien la administra.
  const conModeradora = await fundar(duena, "Huerto con moderadora", { km: 1.2 });
  await nuevoMiembro(db, conModeradora, moderadora, "moderator");
  await bloquear(db, ana, bloqueada);
  await bloquear(db, bloqueadora, ana);
  await bloquear(db, ana, moderadora);
  assert.deepEqual(await nombres(ana, "huerto"), ["Huerto abierto", "Huerto con moderadora"]);
  assert.deepEqual(await nombres(ana, "huerto", SIN_UBICACION), ["Huerto con moderadora", "Huerto abierto"]);
});

test("las mías también salen, marcadas con mi rol, aunque haya un bloqueo con quien la administra", async () => {
  const [duena, ana] = await personas(2);
  await fundar(ana, "Taller que administro", { km: 0.2 });
  const modero = await fundar(duena, "Taller que modero", { km: 1.2 });
  const soyParte = await fundar(duena, "Taller donde estoy", { km: 2.2 });
  const deje = await fundar(duena, "Taller que dejé", { km: 3.2 });
  await nuevoMiembro(db, modero, ana, "moderator");
  await nuevoMiembro(db, soyParte, ana);
  await nuevoMiembro(db, deje, ana);
  await alternar(ana, deje);
  const mias = async () => (await buscar(ana, "taller")).map((c) => [c.nombre, c.soy_miembro, c.mi_rol, c.puedo_entrar]);
  const conRol = [["Taller que administro", true, "owner", true], ["Taller que modero", true, "moderator", true],
    ["Taller donde estoy", true, "member", true]];
  assert.deepEqual(await mias(), [...conRol, ["Taller que dejé", false, null, true]]);
  await bloquear(db, duena, ana);
  assert.deepEqual(await mias(), conRol);
});

test("una privada no se puede sacar de lejos por su nombre", async () => {
  const [duena, ana, miembro, pidio] = await personas(4);
  const lejana = await fundar(duena, "Reserva del cerro", { privada: true, km: 30 });
  await db.query("update public.communities set foto_path = $2 where id = $1",
    [lejana, `${lejana}/${randomUUID()}/${randomUUID()}.webp`]);
  await fundar(duena, "Reserva pública", { km: 30 });
  await nuevoMiembro(db, lejana, miembro);
  await pedirEntrar(pidio, lejana);

  // Con otra ubicación, sin ella o con media, solo sale la pública.
  for (const donde of [AQUI, SIN_UBICACION, [19.04, null], [null, -98.2]] as const) {
    assert.deepEqual(await nombres(ana, "reserva", donde), ["Reserva pública"], String(donde));
  }
  // Desde allá sí, como en Descubrir: sin su foto y sin poder entrar de un toque.
  const deCerca = (await buscar(ana, "reserva del", alNorte(30)))[0];
  assert.deepEqual([deCerca?.id, deCerca?.es_privada, deCerca?.puedo_entrar, deCerca?.foto_path, deCerca?.distancia_m],
    [lejana, true, false, null, 500]);

  // Quien ya es parte o pidió entrar la encuentra desde donde sea, sin decirle a qué distancia queda.
  const desdeAqui = async (u: string) => {
    const [c] = await buscar(u, "reserva del");
    return c && [c.soy_miembro, c.solicitud_pendiente, c.puedo_entrar, c.foto_path !== null, c.distancia_m];
  };
  assert.deepEqual(await desdeAqui(miembro), [true, false, true, true, null]);
  assert.deepEqual(await desdeAqui(pidio), [false, true, false, false, null]);
  // Rechazada la solicitud, o fuera de la comunidad, deja de salir de lejos.
  await db.query("update public.community_join_requests set status = 'rechazada', resolved_at = now() where community_id = $1", [lejana]);
  await alternar(miembro, lejana);
  assert.deepEqual([await desdeAqui(pidio), await desdeAqui(miembro)], [undefined, undefined]);
});

test("de una comunidad que no es mía dice lo mismo que descubrir_comunidades, con las mismas columnas", async () => {
  const [duena, ana] = await personas(2);
  // Lejos de las otras de este archivo: descubrir_comunidades solo trae las más cercanas.
  const publica = await fundar(duena, "Mirador abierto", { km: 301.2 });
  const privada = await fundar(duena, "Mirador cerrado", { km: 302.2, privada: true });
  const pedida = await fundar(duena, "Mirador pedido", { km: 303.2, privada: true });
  const aceptada = await fundar(duena, "Mirador aceptado", { km: 304.2, privada: true });
  for (const id of [publica, privada]) {
    await db.query("update public.communities set descripcion = 'Con vista', foto_path = $2 where id = $1",
      [id, `${id}/${randomUUID()}/${randomUUID()}.webp`]);
  }
  await pedirEntrar(ana, pedida);
  await db.query("insert into public.community_join_requests (community_id, user_id, status, resolved_at) values ($1, $2, 'aceptada', now())",
    [aceptada, ana]);
  const deDescubrir = await como<Encontrada>(ana, "select * from public.descubrir_comunidades($1, $2, 30)", [...alNorte(300)]);
  assert.deepEqual(deDescubrir.map((c) => c.id), [publica, privada, pedida, aceptada]);
  assert.deepEqual(await buscar(ana, "mirador", alNorte(300)), deDescubrir);

  const { iguales } = await fila<{ iguales: boolean }>(
    `select pg_get_function_result($1::regprocedure)
            = pg_get_function_result('public.descubrir_comunidades(double precision, double precision, integer)'::regprocedure) as iguales`, [BUSCAR]);
  assert.equal(iguales, true);
});

test("pide de 3 a 60 letras y una ubicación que exista", async () => {
  const [ana] = await personas(1);
  for (const texto of [null, "", "  ", " ab ", "a\u0301b", "1️⃣2️⃣", "ab\u00b4", "x".repeat(61)]) {
    await esperaError(buscar(ana, texto), LARGO, "22023");
  }
  assert.deepEqual(await buscar(ana, ` ${"x".repeat(60)} `), []);
  for (const donde of [[91, -98.2], [19.04, -181], [Number.NaN, -98.2], [19.04, Number.POSITIVE_INFINITY]] as const) {
    await esperaError(buscar(ana, "vecinos", donde), UBICACION, "22023");
  }
});

test("buscar es solo para quien tiene sesión", async () => {
  await esperaError(buscar(null, "vecinos"), SIN_SESION, "42501");
  await esperaError(como(null, "select * from public.buscar_comunidades('vecinos')", [], db, "anon"),
    /^permission denied for function buscar_comunidades$/, "42501");
});

// --- 2. Pasar la comunidad ---------------------------------------------------------------

test("quien la administra se la pasa a un miembro, se queda como moderador y le llega un aviso", async () => {
  const [duena, ana, beto] = await personas(3);
  const comunidad = await fundar(duena, "Vecinos del Portal");
  for (const u of [ana, beto]) await nuevoMiembro(db, comunidad, u);
  assert.deepEqual(await pasar(duena, comunidad, ana), { community_id: comunidad, user_id: ana, mi_rol: "moderator" });
  assert.equal(await administra(comunidad), ana);
  assert.deepEqual(await roles(comunidad), { [duena]: "moderator", [ana]: "owner", [beto]: "member" });
  assert.deepEqual(await avisosDe(ana), [{
    tipo: "comunidad_moderador", titulo: "Ahora administras una comunidad",
    mensaje: "Te pasaron la comunidad Vecinos del Portal. Ahora la administras tú.", data: { community_id: comunidad },
  }]);
  assert.deepEqual([await avisosDe(duena), await avisosDe(beto)], [[], []]);
  // Quién la fundó no cambia, y solo quien la recibió puede regresarla.
  assert.equal((await fila<{ f: string }>("select fundador_id as f from public.communities where id = $1", [comunidad])).f, duena);
  await esperaError(pasar(duena, comunidad, beto), SOLO_QUIEN_ADMINISTRA, "42501");
  assert.equal((await pasar(ana, comunidad, duena)).mi_rol, "moderator");
  assert.equal(await administra(comunidad), duena);
});

test("si ya no caben moderadores se queda como miembro, salvo que se la pase a uno de ellos", async () => {
  const [duena, ana, ...moderan] = await personas(7);
  const comunidad = await fundar(duena, "Vecinos del Molino");
  await nuevoMiembro(db, comunidad, ana);
  for (const u of moderan) await nuevoMiembro(db, comunidad, u, "moderator");
  assert.equal(moderan.length, 5);
  assert.equal((await pasar(duena, comunidad, ana)).mi_rol, "member");
  assert.deepEqual(await roles(comunidad),
    { [duena]: "member", [ana]: "owner", ...Object.fromEntries(moderan.map((u) => [u, "moderator"])) });
  // Quien moderaba deja su lugar, y lo ocupa quien la pasa.
  assert.equal((await pasar(ana, comunidad, moderan[0] as string)).mi_rol, "moderator");
  assert.equal(await administra(comunidad), moderan[0]);
  assert.equal((await roles(comunidad))[ana], "moderator");
});

test("solo la pasa quien la administra hoy, y a nadie más se le dice si existe", async () => {
  const [duena, ana, moderador, ajeno] = await personas(4);
  const comunidad = await fundar(duena, "Vecinos del Arco");
  await nuevoMiembro(db, comunidad, ana);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  const antes = await todo(comunidad);
  for (const u of [ana, moderador, ajeno]) {
    for (const cual of [comunidad, randomUUID(), await fundar(duena, "Oculta de otra", { oculta: true }),
      await fundar(duena, "Archivada de otra", { archivada: true })]) {
      await esperaError(pasar(u, cual, duena), SOLO_QUIEN_ADMINISTRA, "42501");
    }
  }
  await esperaError(pasar(null, comunidad, ana), SIN_SESION, "42501");
  await esperaError(como(null, "select public.pasar_mando_comunidad($1, $2)", [comunidad, ana], db, "anon"),
    /^permission denied for function pasar_mando_comunidad$/, "42501");
  await esperaError(pasar(duena, null, ana), FALTAN_DATOS, "22023");
  await esperaError(pasar(duena, comunidad, null), FALTAN_DATOS, "22023");
  await esperaError(pasar(duena, comunidad, duena), /^Elige a otra persona\.$/, "22023");
  await db.query("update public.profiles set is_hidden = true where id = $1", [duena]);
  await esperaError(pasar(duena, comunidad, ana), SUSPENDIDA, "42501");
  assert.deepEqual(await todo(comunidad), antes);
});

test("oculta o archivada no se puede pasar", async () => {
  const [duena, ana] = await personas(2);
  for (const o of [{ oculta: true }, { archivada: true }]) {
    const comunidad = await fundar(duena, "Vecinos del Puente", o);
    await nuevoMiembro(db, comunidad, ana);
    const antes = await todo(comunidad);
    await esperaError(pasar(duena, comunidad, ana), NO_DISPONIBLE, "P0002");
    assert.deepEqual(await todo(comunidad), antes);
  }
});

test("solo a quien es parte de la comunidad", async () => {
  const [duena, ajeno, seFue] = await personas(3);
  const comunidad = await fundar(duena, "Vecinos del Faro");
  await nuevoMiembro(db, comunidad, seFue);
  await alternar(seFue, comunidad);
  for (const u of [ajeno, seFue, randomUUID()]) await esperaError(pasar(duena, comunidad, u), NO_ES_MIEMBRO, "P0002");
  assert.equal(await administra(comunidad), duena);
});

test("a quien no puede administrarla no se le pasa, y siempre se contesta lo mismo", async () => {
  const [duena, suspendida, bloqueada, bloqueadora, llena] = await personas(5);
  const comunidad = await fundar(duena, "Vecinos del Reloj");
  for (const u of [suspendida, bloqueada, bloqueadora, llena]) await nuevoMiembro(db, comunidad, u, "moderator");
  await db.query("update public.profiles set is_hidden = true where id = $1", [suspendida]);
  await bloquear(db, duena, bloqueada);
  await bloquear(db, bloqueadora, duena);
  const suyas = [await fundar(llena, "Suya uno"), await fundar(llena, "Suya dos"), await fundar(llena, "Suya tres")];
  const antes = await todo(comunidad);
  for (const u of [suspendida, bloqueada, bloqueadora, llena]) await esperaError(pasar(duena, comunidad, u), NO_PUEDE, "23514");
  assert.deepEqual(await todo(comunidad), antes);
  // Las archivadas no cuentan para el tope: con una menos, ya la puede recibir.
  await db.query("update public.communities set archived_at = now() where id = $1", [suyas[0]]);
  await pasar(duena, comunidad, llena);
  assert.equal(await administra(comunidad), llena);
});

test("a quien fundó tres y pasó una se le puede regresar", async () => {
  const [duena, ana] = await personas(2);
  const suyas = [await fundar(duena, "Primera"), await fundar(duena, "Segunda"), await fundar(duena, "Tercera")];
  const comunidad = suyas[0] as string;
  await nuevoMiembro(db, comunidad, ana);
  await pasar(duena, comunidad, ana);
  await pasar(ana, comunidad, duena);
  assert.equal(await administra(comunidad), duena);
});

test("si el aviso no se puede guardar, la comunidad se pasa igual", async () => {
  const [duena, ana] = await personas(2);
  const comunidad = await fundar(duena, "Vecinos del Kiosco");
  await nuevoMiembro(db, comunidad, ana);
  await sinDejarHuella(db, async () => {
    await avisosDescompuestos();
    await pasar(duena, comunidad, ana);
    assert.equal(await administra(comunidad), ana);
    assert.deepEqual(await avisosDe(ana), []);
  });
});

test("decide con la llave de la comunidad y las de quien la recibe ya tomadas", async () => {
  const [duena, ana] = await personas(2);
  const comunidad = await fundar(duena, "Vecinos del Candil");
  await nuevoMiembro(db, comunidad, ana);
  const LLAVES = [`comunidad:fundar:${ana}`, `comunidad:membresia:${ana}`, `comunidad:mando:${comunidad}`];
  await sinDejarHuella(db, async () => {
    assert.deepEqual(await tomadas(LLAVES), []);
    await pasar(duena, comunidad, ana);
    assert.deepEqual(await tomadas(LLAVES), LLAVES);
  });
  // Y en ese orden, antes de leer nada de la comunidad.
  const def = await definicion(db, PASAR);
  const lugares = ["'comunidad:fundar:'", "'comunidad:membresia:'", "'comunidad:mando:'", "public.community_members", "public.communities"]
    .map((texto) => def.indexOf(texto));
  assert.ok(lugares.every((n) => n > 0));
  assert.deepEqual([...lugares.slice(0, 4)].sort((a, b) => a - b), lugares.slice(0, 4));
  assert.ok((lugares[4] as number) > (lugares[2] as number));
});

test("dos a la vez: la segunda decide con lo que dejó la primera y siempre queda una sola persona al mando", async () => {
  const [duena, ana, beto] = await personas(3);
  const nueva = async () => {
    const id = await fundar(duena, "Vecinos de la Fuente");
    for (const u of [ana, beto]) await nuevoMiembro(db, id, u);
    return id;
  };
  // Se la pasa a dos personas: la recibe la primera.
  const uno = await nueva();
  await pasar(duena, uno, ana);
  await esperaError(pasar(duena, uno, beto), SOLO_QUIEN_ADMINISTRA, "42501");
  assert.equal(await administra(uno), ana);
  // La pasa y se va: la conserva quien la recibió. Se va y luego la pasa: ya no puede.
  await alternar(duena, uno);
  assert.equal(await administra(uno), ana);
  await alternar(ana, uno);
  assert.equal(await administra(uno), beto);
  await esperaError(pasar(ana, uno, duena), SOLO_QUIEN_ADMINISTRA, "42501");
  // Quien la iba a recibir se fue antes: se queda donde estaba.
  await alternar(ana, uno);
  await alternar(ana, uno);
  await esperaError(pasar(beto, uno, ana), NO_ES_MIEMBRO, "P0002");
  assert.equal(await administra(uno), beto);
});

// Lo que se pide justo cuando la comunidad se le está pasando a Ana. Si termina, la administra ella; si ya no toca, dice
// por qué. Una llamada que falla se deshace entera, y con ella el traspaso fingido.
interface Caso { c: string; duena: string; ana: string; beto: string }
const MIENTRAS_SE_PASA: ReadonlyArray<readonly [que: string, firma: string, pide: (caso: Caso) => Promise<unknown>, error?: RegExp]> = [
  ["nombrarla moderadora", NOMBRAR, ({ c, duena, ana }) => nombrar(duena, c, ana), SOLO_QUIEN_ADMINISTRA_NOMBRA],
  ["nombrar a otra persona", NOMBRAR, ({ c, duena, beto }) => nombrar(duena, c, beto), SOLO_QUIEN_ADMINISTRA_NOMBRA],
  ["quitarla de moderadora", "public.quitar_moderador_comunidad(uuid, uuid)",
    ({ c, duena, ana }) => como(duena, "select public.quitar_moderador_comunidad($1, $2)", [c, ana]), /^El mando no se quita desde aqui\.$/],
  ["pasársela a otra persona", PASAR, ({ c, duena, beto }) => pasar(duena, c, beto), SOLO_QUIEN_ADMINISTRA],
  ["eliminar la comunidad", "public.archivar_comunidad(uuid)",
    ({ c, duena }) => como(duena, "select public.archivar_comunidad($1)", [c]), /^Solo quien administra la comunidad puede archivarla\.$/],
  ["sacar a otra persona", "public.expulsar_miembro_comunidad(uuid, uuid, boolean)",
    ({ c, duena, beto }) => como(duena, "select public.expulsar_miembro_comunidad($1, $2, false)", [c, beto])],
  ["salirse quien la pasa", "public.alternar_membresia_comunidad(uuid)", ({ c, duena }) => alternar(duena, c)],
  ["borrar su cuenta quien la pasa", "public.delete_user_data(uuid)", ({ duena }) => borrarCuenta(duena)],
];
for (const [que, firma, pide, error] of MIENTRAS_SE_PASA) {
  test(`mientras la comunidad se le pasa a Ana, ${que}: queda una sola persona al mando`, async () => {
    const [duena, ana, beto] = await personas(3);
    const comunidad = await fundar(duena, "Vecinos del Sauce");
    // Beto lleva más tiempo: si el traspaso no llegara a pasar, la heredaría él.
    await entra(comunidad, beto, "member", 9);
    await entra(comunidad, ana, "member", 5);
    const deVerdad = await definicion(db, firma);
    const fingida = deVerdad.replaceAll("pg_advisory_xact_lock(", "public.al_pedir_la_llave(");
    assert.notEqual(fingida, deVerdad);
    // La primera vez que se pide la llave de esta comunidad, otra conexión acaba de pasarla y de soltarla.
    await db.exec(`
      create function public.al_pedir_la_llave(p_llave bigint) returns void language plpgsql as $$
      declare v_quien text := current_setting('request.jwt.claim.sub', true);
      begin
        if p_llave = hashtextextended('comunidad:mando:${comunidad}', 0) and current_setting('prueba.pasada', true) is distinct from 'si' then
          perform set_config('prueba.pasada', 'si', true), set_config('request.jwt.claim.sub', '${duena}', true);
          perform public.pasar_mando_comunidad('${comunidad}', '${ana}');
          perform set_config('request.jwt.claim.sub', v_quien, true);
        end if;
      end $$`);
    try {
      await db.exec(fingida);
      const pedido = pide({ c: comunidad, duena, ana, beto });
      await (error ? esperaError(pedido, error) : pedido);
    } finally {
      await db.exec(deVerdad);
      await db.exec("drop function public.al_pedir_la_llave(bigint)");
    }
    assert.equal(await administra(comunidad), error ? duena : ana);
  });
}

// --- 3. Quién la hereda --------------------------------------------------------------------

/** Las tres maneras de irse. La tercera es borrar la cuenta desde el panel de la base, sin delete_user_data. */
const MANERAS_DE_IRSE: ReadonlyArray<readonly [string, (u: string, comunidad: string) => Promise<unknown>]> = [
  ["al salir", alternar],
  ["al borrar su cuenta", borrarCuenta],
  ["al borrarla desde fuera de la app", (u) => db.query("delete from auth.users where id = $1", [u])],
];
/** Entra con ese rol y con esos días de antigüedad. */
async function entra(comunidad: string, u: string, rol: "member" | "moderator", dias: number): Promise<void> {
  await nuevoMiembro(db, comunidad, u, rol);
  await db.query("update public.community_members set joined_at = now() - make_interval(days => $3) where community_id = $1 and user_id = $2",
    [comunidad, u, dias]);
}

for (const [cuando, irse] of MANERAS_DE_IRSE) {
  test(`${cuando}, la hereda quien modera hace más y, sin moderadores, el miembro con más tiempo`, async () => {
    const [duena, ana, beto, modNuevo, modViejo] = await personas(5);
    const comunidad = await fundar(duena, "Vecinos del Olivo");
    await entra(comunidad, ana, "member", 90);
    await entra(comunidad, beto, "member", 50);
    await entra(comunidad, modNuevo, "moderator", 10);
    await entra(comunidad, modViejo, "moderator", 20);
    // Una por una, hasta que no queda nadie.
    const heredan = [modViejo, modNuevo, ana, beto];
    let sale = duena;
    for (const hereda of heredan) {
      await irse(sale, comunidad);
      assert.equal(await administra(comunidad), hereda);
      assert.deepEqual(await avisosDe(hereda), [{
        tipo: "comunidad_moderador", titulo: "Ahora administras una comunidad",
        mensaje: "Quien administraba la comunidad Vecinos del Olivo se fue. Ahora la administras tú.", data: { community_id: comunidad },
      }]);
      for (const espera of heredan.slice(heredan.indexOf(hereda) + 1)) assert.deepEqual(await avisosDe(espera), []);
      sale = hereda;
    }
    await irse(sale, comunidad);
    assert.equal(await administra(comunidad), null);
  });

  test(`${cuando}, un aviso que falla no detiene nada`, async () => {
    const [duena, ana] = await personas(2);
    const comunidad = await fundar(duena, "Vecinos del Nogal");
    await entra(comunidad, ana, "member", 5);
    await sinDejarHuella(db, async () => {
      await avisosDescompuestos();
      await irse(duena, comunidad);
      assert.equal(await administra(comunidad), ana);
      assert.equal((await roles(comunidad))[duena], undefined);
      assert.deepEqual(await avisosDe(ana), []);
    });
  });
}

test("quien hereda se elige con la llave de la comunidad tomada, aunque nadie la haya pedido antes", async () => {
  const [duena, ana] = await personas(2);
  const comunidad = await fundar(duena, "Vecinos del Ciprés");
  await entra(comunidad, ana, "member", 5);
  const LLAVE = `comunidad:mando:${comunidad}`;
  await sinDejarHuella(db, async () => {
    // El único camino que llega al relevo sin haberla tomado él.
    await db.query("delete from auth.users where id = $1", [duena]);
    assert.deepEqual(await tomadas([LLAVE]), [LLAVE]);
  });
});

test("una cuenta suspendida solo la hereda si no queda nadie más", async () => {
  const [duena, modSuspendido, ana] = await personas(3);
  const comunidad = await fundar(duena, "Vecinos del Fresno");
  await entra(comunidad, modSuspendido, "moderator", 90);
  await entra(comunidad, ana, "member", 1);
  await db.query("update public.profiles set is_hidden = true where id = $1", [modSuspendido]);
  await alternar(duena, comunidad);
  assert.equal(await administra(comunidad), ana);
  await alternar(ana, comunidad);
  assert.equal(await administra(comunidad), modSuspendido);
});

test("si la comunidad está oculta o archivada, a quien la hereda no se le avisa de algo que no puede abrir", async () => {
  for (const o of [{ oculta: true }, { archivada: true }]) {
    const [duena, ana] = await personas(2);
    const comunidad = await fundar(duena, "Vecinos del Cedro", o);
    await entra(comunidad, ana, "member", 5);
    await borrarCuenta(duena);
    assert.deepEqual(await roles(comunidad), { [ana]: "owner" });
    assert.deepEqual(await avisosDe(ana), []);
  }
});

test("dos personas que se van a la vez no la dejan sin nadie al mando ni con dos", async () => {
  // Quien administra y quien la iba a heredar, en la misma transacción.
  for (const [, irse] of MANERAS_DE_IRSE) {
    const [duena, mod, ana] = await personas(3);
    const comunidad = await fundar(duena, "Vecinos del Laurel");
    await entra(comunidad, mod, "moderator", 9);
    await entra(comunidad, ana, "member", 5);
    await db.exec("begin");
    try {
      await irse(duena, comunidad);
      await irse(mod, comunidad);
    } finally {
      await db.exec("commit");
    }
    assert.equal(await administra(comunidad), ana);
  }
});

// --- 4. Hacer pública una privada -----------------------------------------------------------

const visibilidad = async (u: string, comunidad: string, privada: boolean) =>
  sola(await como<{ r: { id: string; es_privada: boolean; solicitudes_canceladas: number; avisadas: number } }>(
    u, "select public.editar_visibilidad_comunidad($1, $2) as r", [comunidad, privada])).r;

test("al hacerla pública, a quienes esperaban se les avisa que ya pueden entrar, y pueden", async () => {
  const [duena, ana, beto, rechazada, miembro] = await personas(5);
  const comunidad = await fundar(duena, "Vecinos del Lago", { privada: true });
  await nuevoMiembro(db, comunidad, miembro);
  for (const u of [ana, beto, rechazada]) await pedirEntrar(u, comunidad);
  await db.query("update public.community_join_requests set status = 'rechazada', resolved_at = now() where user_id = $1", [rechazada]);
  assert.deepEqual(await visibilidad(duena, comunidad, false),
    { id: comunidad, es_privada: false, solicitudes_canceladas: 2, avisadas: 2 });
  for (const u of [ana, beto]) {
    assert.deepEqual(await avisosDe(u), [{
      tipo: "comunidad_solicitud_resuelta", titulo: "Ya puedes entrar a Vecinos del Lago",
      mensaje: "Ahora es pública: ya no hace falta que te acepten.", data: { community_id: comunidad },
    }]);
    await alternar(u, comunidad);
    assert.equal((await roles(comunidad))[u], "member");
  }
  assert.deepEqual([await avisosDe(rechazada), await avisosDe(miembro)], [[], []]);
  // Repetirla no vuelve a avisar, y cerrarla no avisa a nadie.
  assert.deepEqual(await visibilidad(duena, comunidad, false),
    { id: comunidad, es_privada: false, solicitudes_canceladas: 0, avisadas: 0 });
  assert.deepEqual(await visibilidad(duena, comunidad, true),
    { id: comunidad, es_privada: true, solicitudes_canceladas: 0, avisadas: 0 });
  assert.equal((await avisosDe(ana)).length, 1);
});

test("a quien no podría entrar no se le dice que ya puede", async () => {
  const [duena, ana, suspendida, bloqueada, bloqueadora] = await personas(5);
  const comunidad = await fundar(duena, "Vecinos del Prado", { privada: true });
  const oculta = await fundar(duena, "Vecinos del Monte", { privada: true });
  for (const u of [ana, suspendida, bloqueada, bloqueadora]) {
    await db.query("insert into public.community_join_requests (community_id, user_id) values ($1, $3), ($2, $3)", [comunidad, oculta, u]);
  }
  await db.query("update public.profiles set is_hidden = true where id = $1", [suspendida]);
  await db.query("update public.communities set is_hidden = true where id = $1", [oculta]);
  // El bloqueo cancela sus solicitudes: se vuelven a dejar esperando, como si llegara a la vez.
  await bloquear(db, duena, bloqueada);
  await bloquear(db, bloqueadora, duena);
  await db.query("update public.community_join_requests set status = 'pendiente', resolved_at = null where user_id = any($1)", [[bloqueada, bloqueadora]]);

  assert.deepEqual(await visibilidad(duena, oculta, false), { id: oculta, es_privada: false, solicitudes_canceladas: 4, avisadas: 0 });
  assert.deepEqual(await visibilidad(duena, comunidad, false), { id: comunidad, es_privada: false, solicitudes_canceladas: 4, avisadas: 1 });
  assert.equal((await avisosDe(ana)).length, 1);
  for (const u of [suspendida, bloqueada, bloqueadora]) assert.deepEqual(await avisosDe(u), []);
});

test("si los avisos fallan, la comunidad se hace pública igual", async () => {
  const [duena, ana] = await personas(2);
  const comunidad = await fundar(duena, "Vecinos del Trigo", { privada: true });
  await pedirEntrar(ana, comunidad);
  await sinDejarHuella(db, async () => {
    await avisosDescompuestos();
    assert.deepEqual(await visibilidad(duena, comunidad, false),
      { id: comunidad, es_privada: false, solicitudes_canceladas: 1, avisadas: 0 });
  });
});

// --- 5. La migración -------------------------------------------------------------------------

/** La base de antes, con los comentarios que tienen en producción las dos funciones a las que se les cambia. */
async function baseDeAntes(): Promise<PGlite> {
  const base = await crearBaseConEventosDosOrganizadores();
  await comentar(base, TRASPASA, "supabase/migrations/20260912200000_comunidades_base.sql");
  await comentar(base, VISIBILIDAD, "supabase/migrations/20260912240000_comunidades_correcciones.sql");
  return base;
}

test("aplicar y revertir deja todo como estaba, sin tocar filas, y las dos se pueden repetir", async () => {
  const base = await baseDeAntes();
  try {
    await base.exec(`create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key);
      insert into supabase_migrations.schema_migrations values ('20261229001200'), ('20261229001500')`);
    const antes = await foto(base);
    await aplicar(base, MIGRACION);
    const despues = await foto(base);
    const firma = (linea: string) => linea.split(" | ")[0];
    const permisos = (linea: string) => linea.split(" | ")[3];
    const cambian = despues.filter((linea) => !antes.includes(linea));
    assert.deepEqual(cambian.map(firma), ["buscar_comunidades(text,double precision,double precision,integer)",
      "comunidad_traspasa_mando(uuid,uuid)", "editar_visibilidad_comunidad(uuid,boolean)",
      "nombrar_moderador_comunidad(uuid,uuid)", "pasar_mando_comunidad(uuid,uuid)"]);
    const deAntes = antes.filter((linea) => !despues.includes(linea));
    for (const vieja of deAntes) {
      assert.equal(permisos(cambian.find((linea) => firma(linea) === firma(vieja)) ?? ""), permisos(vieja), vieja);
    }
    assert.equal(deAntes.length, 3);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), despues);

    // Una comunidad que se pasó, y una privada que se hizo pública, se quedan como están.
    const [duena, ana] = [await nuevoPerfil(base), await nuevoPerfil(base)];
    const comunidad = await nuevaComunidad(base, duena);
    await nuevoMiembro(base, comunidad, ana);
    await como(duena, "select public.pasar_mando_comunidad($1, $2)", [comunidad, ana], base);
    const datos = async () => [(await base.query("select * from public.communities")).rows,
      (await base.query("select * from public.community_members order by user_id")).rows,
      (await base.query("select * from public.notifications")).rows];
    const filas = await datos();
    assert.deepEqual(filas.map((f) => f.length), [1, 2, 1]);
    for (let vez = 0; vez < 2; vez++) {
      await revertir(base, REVERSION);
      assert.deepEqual(await foto(base), antes);
      assert.deepEqual(await datos(), filas);
    }
    assert.deepEqual((await base.query("select version from supabase_migrations.schema_migrations")).rows, [{ version: "20261229001200" }]);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), despues);
  } finally {
    await base.close();
  }
});

test("sobre una versión que no conoce se detiene sin cambiar nada; con otros saltos de línea, no", async () => {
  const base = await baseDeAntes();
  try {
    const sql = await readFile(MIGRACION, "utf8");
    const antes = await foto(base);
    const seDetiene = async (cambio: string, firma: string) => {
      await sinDejarHuella(base, async () => {
        await base.exec(cambio);
        await esperaError(base.exec(sql), new RegExp(`^FRENO: ${escapar(firma.replaceAll(", ", ","))} no es la conocida \\(md5 [0-9a-f]{32}\\)`));
      });
    };
    for (const firma of [TRASPASA, NOMBRAR, VISIBILIDAD]) await seDetiene(conOtraLinea(await definicion(base, firma)), firma);
    await seDetiene("create function public.pasar_mando_comunidad(p_community_id uuid, p_user_id uuid) returns jsonb language sql as 'select null::jsonb'", PASAR);
    assert.deepEqual(await foto(base), antes);
    await sinDejarHuella(base, async () => {
      for (const firma of [TRASPASA, NOMBRAR, VISIBILIDAD]) {
        await base.exec((await definicion(base, firma)).replace(/\r?\n/g, "\r\n"));
      }
      await base.exec(sql);
      for (const firma of [BUSCAR, PASAR, TRASPASA, NOMBRAR, VISIBILIDAD]) {
        assert.equal(await md5DelCuerpo(base, firma), await md5DelCuerpo(db, firma), firma);
      }
    });
  } finally {
    await base.close();
  }
});

test("al terminar comprueba cuerpos, dueño y permisos", async () => {
  const verifica = await bloque(MIGRACION, "verifica");
  await db.exec(verifica);
  await db.exec("create role otro_dueno");
  for (const [cambio, firma] of [
    [`grant execute on function ${BUSCAR} to anon`, BUSCAR],
    [`revoke execute on function ${PASAR} from authenticated`, PASAR],
    [`grant execute on function ${TRASPASA} to authenticated`, TRASPASA],
    [`grant execute on function ${VISIBILIDAD} to public`, VISIBILIDAD],
    [`grant execute on function ${NOMBRAR} to anon`, NOMBRAR],
    [conOtraLinea(await definicion(db, NOMBRAR)), NOMBRAR],
    [`alter function ${PASAR} security invoker`, PASAR],
    [`alter function ${BUSCAR} reset search_path`, BUSCAR],
    [`alter function ${TRASPASA} owner to otro_dueno`, TRASPASA],
    [conOtraLinea(await definicion(db, PASAR)), PASAR],
  ] as const) {
    await sinDejarHuella(db, async () => {
      await db.exec(cambio);
      await esperaError(db.exec(verifica), new RegExp(`^${escapar(firma.replaceAll(", ", ","))} no quedó como debe$`));
    });
  }
});

test("se llaman solo con sesión, y el relevo no lo llama nadie", async () => {
  const puede = async (rol: string, firma: string) =>
    (await fila<{ p: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as p", [rol, firma])).p;
  for (const [firma, conSesion] of [[BUSCAR, true], [PASAR, true], [TRASPASA, false], [NOMBRAR, true], [VISIBILIDAD, true]] as const) {
    assert.deepEqual([await puede("authenticated", firma), await puede("anon", firma), await puede("public", firma)],
      [conSesion, false, false], firma);
  }
});
