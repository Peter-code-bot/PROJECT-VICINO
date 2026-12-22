/**
 * Migracion de organizadores, seccion 3 (20261214120000): quien ve un evento y que ve (eventos_de_comunidad,
 * detalle_evento, eventos_de_publicaciones y asistentes_de_evento), salir de la comunidad y los permisos de las
 * RPC de eventos, con las funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts).
 * Toda lectura filtra con comunidad_ve_eventos y oculto_por_moderacion, con los datos del propio evento y sin
 * mirar su hilo (D3). Crear, topes, validaciones, asistir y el aviso "nuevo": test-comunidades-eventos-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-eventos-lecturas-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, esperaError, nuevaComunidad, nuevoMiembro,
  nuevoPerfil } from "./lib/pglite-comunidades";

/** Tupla de `N` ids, para `const [owner, vecino] = await perfiles(2)`. */
type Ids<N extends number, T extends string[] = []> = T["length"] extends N ? T : Ids<N, [...T, string]>;
interface Creado { event_id: string; post_id: string }
/** Las columnas de evento que comparten las lecturas. */
interface FilaEvento {
  id: string; community_id: string; titulo: string; descripcion: string; inicia_at: Date; termina_at: Date | null;
  lugar_nombre: string; lugar_direccion: string | null; lugar_lat: number | null; lugar_lng: number | null;
  foto_path: string | null; cupo: number | null; asistentes_count: number; cancelado_at: Date | null;
  post_id: string | null; yo_asisto: boolean;
}
interface FilaDetalle extends FilaEvento {
  community_nombre: string; es_privada: boolean; soy_miembro: boolean; soy_mando: boolean;
}
interface FilaAsistente { user_id: string; nombre: string; foto: string | null; desde: string }
interface OpcionesDirecto { cancelado?: boolean; oculto?: boolean }

const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const FALTAN_DATOS = /^Faltan datos\.$/;
const SOLO_MANDO = /^Solo quien administra la comunidad puede hacer esto\.$/;
const EVENTO_NO_DISPONIBLE = /^Ese evento no esta disponible\.$/;
const UNETE = /^Unete a la comunidad para asistir\.$/;

/** Las seis RPC de sesion y las dos ayudas internas, con su firma. */
const RPC_DE_SESION = [
  "public.crear_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, double precision, "
    + "double precision, text, integer)",
  "public.alternar_asistencia_evento(uuid, boolean)", "public.eventos_de_comunidad(uuid, boolean, integer)",
  "public.detalle_evento(uuid)", "public.eventos_de_publicaciones(uuid[])",
  "public.asistentes_de_evento(uuid, integer, timestamptz, uuid)",
] as const;
const AYUDAS = ["public.comunidad_notifica_varios(uuid[], text, text, text, jsonb)",
  "public.comunidad_ve_eventos(uuid)"] as const;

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

/** Una consulta como esa persona: authenticated, o el rol que se pida. */
const como = <T>(userId: string | null, sql: string, params: unknown[], rol?: Parameters<typeof comoUsuario>[3]) =>
  comoUsuario(db, userId, () => db.query<T>(sql, params), rol);
/** El valor `r` de una RPC de un solo valor, como esa persona. */
async function rpc<T>(userId: string, fn: string, args: unknown[]): Promise<T> {
  const marcas = args.map((_, i) => `$${i + 1}`).join(", ");
  return sola((await como<{ r: T }>(userId, `select public.${fn}(${marcas}) as r`, args)).rows).r;
}
/** La unica fila de una consulta como postgres (sin RLS). */
const fila = async <T>(sql: string, params: unknown[] = []): Promise<T> => sola((await db.query<T>(sql, params)).rows);

/** Un evento valido dentro de 3 dias, creado por el mando con la RPC. */
const crearEvento = (u: string, comunidad: string) =>
  rpc<Creado>(u, "crear_evento_comunidad", [comunidad, "Limpieza del parque", new Date(Date.now() + 3 * 86_400_000),
    "Parque del barrio"]);
/** Evento insertado directo, para fechas o estados que la RPC no deja crear; `inicia` es un intervalo. */
const eventoDirecto = async (comunidad: string, titulo: string, inicia: string, o: OpcionesDirecto = {}) =>
  (await fila<{ id: string }>(
    `insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre, cancelado_at,
       oculto_por_moderacion)
     values ($1, $2, now() + $3::interval, 'Parque del barrio', case when $4::boolean then now() end, $5)
     returning id`,
    [comunidad, titulo, inicia, o.cancelado ?? false, o.oculto ?? false],
  )).id;
const asistir = (u: string, evento: string, si: boolean) => rpc<unknown>(u, "alternar_asistencia_evento", [evento, si]);
const ocultar = (evento: string, oculto: boolean) =>
  db.query("update public.community_events set oculto_por_moderacion = $2 where id = $1", [evento, oculto]);

// Las cuatro lecturas, como esa persona.
const detalle = async (u: string | null, evento: string): Promise<FilaDetalle[]> =>
  (await como<FilaDetalle>(u, "select * from public.detalle_evento($1)", [evento])).rows;
const eventosDe = async (u: string | null, comunidad: string, pasados: boolean | null = false,
  limite: number | null = 30): Promise<FilaEvento[]> =>
  (await como<FilaEvento>(u, "select * from public.eventos_de_comunidad($1, $2, $3)",
    [comunidad, pasados, limite])).rows;
const deHilos = async (u: string | null, posts: (string | null)[] | null): Promise<FilaEvento[]> =>
  (await como<FilaEvento>(u, "select * from public.eventos_de_publicaciones($1::uuid[])", [posts])).rows;
/** Una pagina de asistentes; el cursor es (desde, desdeUser), los de la ultima fila de la pagina anterior. */
const pedirAsistentes = (u: string | null, evento: string, limite: number | null = 100, desde: string | null = null,
  desdeUser: string | null = null) =>
  como<FilaAsistente>(u, `select user_id, nombre, foto, created_at::text as desde
                            from public.asistentes_de_evento($1, $2, $3::timestamptz, $4::uuid)`,
  [evento, limite, desde, desdeUser]);
const asistentes = async (u: string, evento: string): Promise<string[]> =>
  (await pedirAsistentes(u, evento)).rows.map((f) => f.user_id);
/**
 * Todas las paginas de `limite` en `limite`: pide otra, con el cursor de la ultima fila, mientras la anterior venga
 * llena. La ultima puede venir vacia.
 */
async function paginasDeAsistentes(u: string, evento: string, limite: number): Promise<string[][]> {
  const paginas: string[][] = [];
  let ultima: FilaAsistente | undefined;
  for (let vuelta = 0; vuelta < 20; vuelta++) {
    const filas = (await pedirAsistentes(u, evento, limite, ultima?.desde ?? null, ultima?.user_id ?? null)).rows;
    paginas.push(filas.map((f) => f.user_id));
    if (filas.length < limite) return paginas;
    ultima = filas[filas.length - 1];
  }
  throw new Error("las paginas de asistentes no terminan");
}
/** Fecha la asistencia de una persona. */
const fecharAsistencia = (evento: string, persona: string, cuando: string) =>
  db.query("update public.community_event_rsvps set created_at = $3::timestamptz where event_id = $1 and user_id = $2",
    [evento, persona, cuando]);

/** Cuantas veces sale el evento en detalle_evento, eventos_de_comunidad y eventos_de_publicaciones. */
async function lecturas(u: string | null, comunidad: string, { event_id, post_id }: Creado): Promise<number[]> {
  const enLista = (filas: FilaEvento[]) => filas.filter((f) => f.id === event_id).length;
  return [(await detalle(u, event_id)).length, enLista(await eventosDe(u, comunidad)),
    enLista(await deHilos(u, [post_id]))];
}
const titulos = (filas: FilaEvento[]) => filas.map((f) => f.titulo);

// --- Pruebas del plan (Tarea 4, paso 1) ---------------------------------------

test("un evento de una privada no sale de ella", async () => {
  const [owner, miembro, ajeno] = await perfiles(3);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  await nuevoMiembro(db, privada, miembro);
  const creado = await crearEvento(owner, privada);

  assert.deepEqual(await lecturas(miembro, privada, creado), [1, 1, 1]);
  const { nombre } = await fila<{ nombre: string }>("select nombre from public.communities where id = $1", [privada]);
  const d = sola(await detalle(miembro, creado.event_id));
  assert.deepEqual([d.community_nombre, d.es_privada, d.soy_miembro, d.soy_mando, d.yo_asisto],
    [nombre, true, true, false, false]);

  // Quien no es miembro, con sesion: cero filas, y para el el evento no existe.
  assert.deepEqual(await lecturas(ajeno, privada, creado), [0, 0, 0]);
  await esperaError(rpc(ajeno, "alternar_asistencia_evento", [creado.event_id, true]), EVENTO_NO_DISPONIBLE, "P0002");
  // Quien sale deja de verlo.
  await rpc(miembro, "alternar_membresia_comunidad", [privada]);
  assert.deepEqual(await lecturas(miembro, privada, creado), [0, 0, 0]);
});

test("publica: lo ve toda sesion salvo bloqueo con el dueno; anon no", async () => {
  const [owner, vecino, bloqueado, bloqueador, miembro] = await perfiles(5);
  const publica = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, publica, miembro);
  await bloquear(db, owner, bloqueado);
  await bloquear(db, bloqueador, owner);
  await bloquear(db, miembro, owner);
  const creado = await crearEvento(owner, publica);

  assert.deepEqual(await lecturas(vecino, publica, creado), [1, 1, 1]);
  const d = sola(await detalle(vecino, creado.event_id));
  assert.deepEqual([d.es_privada, d.soy_miembro, d.soy_mando, d.yo_asisto, d.titulo], [false, false, false, false,
    "Limpieza del parque"]);
  // El bloqueo con el dueno, en cualquier sentido, lo esconde a quien no es miembro.
  for (const u of [bloqueado, bloqueador]) assert.deepEqual(await lecturas(u, publica, creado), [0, 0, 0]);
  // Un miembro lo ve aunque tenga bloqueo con el dueno.
  assert.deepEqual(await lecturas(miembro, publica, creado), [1, 1, 1]);

  // anon no ejecuta ninguna lectura; sin sesion, authenticated no ve nada.
  const sinSesion: [string, unknown[]][] = [
    ["select * from public.detalle_evento($1)", [creado.event_id]],
    ["select * from public.eventos_de_comunidad($1)", [publica]],
    ["select * from public.eventos_de_publicaciones($1::uuid[])", [[creado.post_id]]],
    ["select * from public.asistentes_de_evento($1)", [creado.event_id]],
  ];
  for (const [sql, args] of sinSesion) await esperaError(como(null, sql, args, "anon"), /permission denied/, "42501");
  assert.deepEqual(await lecturas(null, publica, creado), [0, 0, 0]);
  await esperaError(pedirAsistentes(null, creado.event_id), SIN_SESION, "42501");

  // Con la comunidad archivada u oculta no lo ve nadie, tampoco el mando.
  for (const cambio of ["archived_at = now()", "archived_at = null, is_hidden = true"]) {
    await db.query(`update public.communities set ${cambio} where id = $1`, [publica]);
    for (const u of [owner, vecino, miembro]) assert.deepEqual(await lecturas(u, publica, creado), [0, 0, 0]);
  }
});

test("salir de la comunidad suelta la asistencia", async () => {
  const [owner, vecino, otro] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  await rpc(vecino, "alternar_membresia_comunidad", [comunidad]);
  await nuevoMiembro(db, comunidad, otro);
  const { event_id } = await crearEvento(owner, comunidad);
  await asistir(vecino, event_id, true);
  await asistir(otro, event_id, true);
  assert.deepEqual(await asistentes(owner, event_id), [vecino, otro]);
  assert.equal(sola(await detalle(vecino, event_id)).yo_asisto, true);

  // Sale por la puerta de siempre: baja el contador y ya no esta en la lista.
  await rpc(vecino, "alternar_membresia_comunidad", [comunidad]);
  assert.equal(sola(await detalle(owner, event_id)).asistentes_count, 1);
  assert.deepEqual(await asistentes(owner, event_id), [otro]);
  // La comunidad es publica: lo sigue viendo, ya sin ir, y para volver a ir tiene que unirse.
  const visto = sola(await detalle(vecino, event_id));
  assert.deepEqual([visto.yo_asisto, visto.asistentes_count], [false, 1]);
  await esperaError(rpc(vecino, "alternar_asistencia_evento", [event_id, true]), UNETE, "42501");
});

test("asistentes_de_evento solo para el mando", async () => {
  const [owner, moderador, a, b, oculto, ajeno] = await perfiles(6);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  for (const m of [a, b, oculto]) await nuevoMiembro(db, comunidad, m);
  await db.query(`update public.profiles set es_vendedor = true, seller_type = 'business',
    nombre_negocio = 'Tienda de la esquina', foto = 'perfil-b.webp' where id = $1`, [b]);
  const { event_id } = await crearEvento(owner, comunidad);
  for (const u of [a, oculto, b]) await asistir(u, event_id, true);
  await db.query("update public.profiles set is_hidden = true where id = $1", [oculto]);

  for (const u of [a, ajeno]) await esperaError(pedirAsistentes(u, event_id), SOLO_MANDO, "42501");
  // El mando ve a quien va, por orden de llegada, con su nombre visible y sin perfiles ocultos.
  const { nombre: nombreA } = await fila<{ nombre: string }>("select nombre from public.profiles where id = $1", [a]);
  for (const u of [owner, moderador]) {
    const filas = (await pedirAsistentes(u, event_id)).rows;
    assert.deepEqual(filas.map((f) => [f.user_id, f.nombre, f.foto]),
      [[a, nombreA, null], [b, "Tienda de la esquina", "perfil-b.webp"]]);
  }
  // Paginas por (created_at, user_id): la segunda empieza despues de la ultima de la primera.
  const primera = sola((await pedirAsistentes(owner, event_id, 1)).rows);
  assert.equal(primera.user_id, a);
  assert.deepEqual((await pedirAsistentes(owner, event_id, 1, primera.desde, primera.user_id)).rows
    .map((f) => f.user_id), [b]);
  assert.equal((await pedirAsistentes(owner, event_id, 0)).rows.length, 1);
  // Un evento que no existe.
  await esperaError(pedirAsistentes(owner, randomUUID()), EVENTO_NO_DISPONIBLE, "P0002");
});

test("asistentes_de_evento: dos asistencias a la misma hora en el borde de una pagina salen las dos, una vez", async () => {
  const [owner, moderador, a, b, c, d] = await perfiles(6);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  for (const m of [a, b, c, d]) await nuevoMiembro(db, comunidad, m);
  const { event_id } = await crearEvento(owner, comunidad);
  for (const u of [a, b, c, d]) await asistir(u, event_id, true);
  // a llega primero, b y c en el mismo microsegundo y d al final.
  await fecharAsistencia(event_id, a, "2026-12-14 10:00:00.000001+00");
  await fecharAsistencia(event_id, b, "2026-12-14 10:00:01.000001+00");
  await fecharAsistencia(event_id, c, "2026-12-14 10:00:01.000001+00");
  await fecharAsistencia(event_id, d, "2026-12-14 10:00:02.000001+00");
  // En el empate decide user_id (el texto de un uuid ordena como el uuid).
  const [x, y] = [b, c].sort();

  // De 2 en 2 el empate queda entre la primera y la segunda pagina; de 1 en 1, en cada borde. El dueno y un
  // moderador ven las mismas paginas.
  for (const u of [owner, moderador]) {
    assert.deepEqual(await paginasDeAsistentes(u, event_id, 2), [[a, x], [y, d], []]);
    assert.deepEqual(await paginasDeAsistentes(u, event_id, 1), [[a], [x], [y], [d], []]);
  }
});

test("asistentes_de_evento: p_desde_user pide p_desde, y p_desde solo pagina por la hora", async () => {
  const [owner, a, b, c, d, ajeno] = await perfiles(6);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [a, b, c, d]) await nuevoMiembro(db, comunidad, m);
  const { event_id } = await crearEvento(owner, comunidad);
  for (const u of [a, b, c, d]) await asistir(u, event_id, true);
  // a; b y c a la misma hora; d.
  await fecharAsistencia(event_id, a, "2026-12-14 11:00:00.000001+00");
  await fecharAsistencia(event_id, b, "2026-12-14 11:00:01.000001+00");
  await fecharAsistencia(event_id, c, "2026-12-14 11:00:01.000001+00");
  await fecharAsistencia(event_id, d, "2026-12-14 11:00:02.000001+00");

  // p_desde_user sin p_desde: faltan datos (22023), antes de mirar el evento o el mando. Sin sesion, 42501 primero.
  for (const u of [owner, a, ajeno]) {
    await esperaError(pedirAsistentes(u, event_id, 1, null, a), FALTAN_DATOS, "22023");
  }
  await esperaError(pedirAsistentes(owner, randomUUID(), 1, null, a), FALTAN_DATOS, "22023");
  await esperaError(pedirAsistentes(null, event_id, 1, null, a), SIN_SESION, "42501");

  // p_desde solo, como lo manda un cliente que guarda nada mas la hora: exactamente las filas de una hora posterior,
  // tambien cuando la hora es la de un empate o no es la de ninguna fila.
  const filas = (await pedirAsistentes(owner, event_id)).rows;
  assert.deepEqual(filas.map((f) => f.user_id), [a, ...[b, c].sort(), d]);
  for (const desde of [...filas.map((f) => f.desde), "2026-12-14 10:59:59+00", "2026-12-14 11:00:01.5+00"]) {
    const { rows: posteriores } = await db.query<{ user_id: string }>(
      `select user_id from public.community_event_rsvps where event_id = $1 and created_at > $2::timestamptz
        order by created_at, user_id`, [event_id, desde]);
    assert.deepEqual((await pedirAsistentes(owner, event_id, 100, desde)).rows.map((f) => f.user_id),
      posteriores.map((f) => f.user_id), `p_desde = ${desde}`);
  }
  // Los dos, o ninguno.
  assert.deepEqual((await pedirAsistentes(owner, event_id, 100, filas[3]?.desde, filas[3]?.user_id)).rows, []);
  assert.deepEqual((await pedirAsistentes(owner, event_id, 1, null, null)).rows.map((f) => f.user_id), [a]);
});

// --- Mas de lo que piden las lecturas ------------------------------------------

test("eventos_de_comunidad: proximos por inicio con cancelados, pasados al reves, limite de 1 a 50", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const cancelado = await eventoDirecto(comunidad, "Cancelado", "2 days", { cancelado: true });
  await eventoDirecto(comunidad, "Manana", "1 day");
  await eventoDirecto(comunidad, "En curso", "-1 hour");
  await eventoDirecto(comunidad, "Pasado", "-2 days");
  await eventoDirecto(comunidad, "Antiguo", "-5 days");
  await eventoDirecto(comunidad, "Oculto", "3 days", { oculto: true });

  assert.deepEqual(titulos(await eventosDe(owner, comunidad)), ["En curso", "Manana", "Cancelado"]);
  assert.deepEqual(titulos(await eventosDe(owner, comunidad, null, null)), ["En curso", "Manana", "Cancelado"]);
  assert.deepEqual(titulos(await eventosDe(owner, comunidad, true)), ["Pasado", "Antiguo"]);
  // El cancelado sale con su fecha de cancelacion, tambien en el detalle (etiqueta y .ics cancelado).
  assert.ok(sola(await detalle(owner, cancelado)).cancelado_at instanceof Date);

  await db.query(`insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre)
    select $1, 'Viejo ' || g, now() - make_interval(days => 10 + g), 'Parque del barrio'
      from generate_series(1, 55) g`, [comunidad]);
  assert.equal((await eventosDe(owner, comunidad, true, 51)).length, 50);
  assert.equal((await eventosDe(owner, comunidad, true, 0)).length, 1);
  assert.deepEqual(titulos(await eventosDe(owner, comunidad, false, 2)), ["En curso", "Manana"]);
});

test("un evento oculto por moderacion no sale en ninguna lectura, tampoco al mando", async () => {
  const [owner, miembro] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, miembro);
  const creado = await crearEvento(owner, comunidad);
  await asistir(miembro, creado.event_id, true);

  await ocultar(creado.event_id, true);
  for (const u of [owner, miembro]) assert.deepEqual(await lecturas(u, comunidad, creado), [0, 0, 0]);
  await esperaError(pedirAsistentes(owner, creado.event_id), EVENTO_NO_DISPONIBLE, "P0002");
  // Se decide con la marca del evento, no con su hilo: el hilo sigue a la vista.
  assert.equal((await fila<{ h: boolean }>("select is_hidden as h from public.community_posts where id = $1",
    [creado.post_id])).h, false);

  await ocultar(creado.event_id, false);
  for (const u of [owner, miembro]) assert.deepEqual(await lecturas(u, comunidad, creado), [1, 1, 1]);
  assert.deepEqual(await asistentes(owner, creado.event_id), [miembro]);
  assert.equal(sola(await detalle(miembro, creado.event_id)).yo_asisto, true);
});

test("eventos_de_publicaciones mira solo las primeras 50", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const creado = await crearEvento(owner, comunidad);
  const relleno = Array.from({ length: 50 }, () => randomUUID());

  assert.deepEqual(await deHilos(owner, [...relleno, creado.post_id]), []);
  const filas = await deHilos(owner, [...relleno.slice(1), creado.post_id, creado.post_id]);
  assert.deepEqual(filas.map((f) => [f.id, f.post_id]), [[creado.event_id, creado.post_id]]);
  assert.deepEqual(await deHilos(owner, [null]), []);
  assert.deepEqual(await deHilos(owner, null), []);
});

test("permisos: authenticated ejecuta las seis RPC y las ayudas no las ejecuta nadie", async () => {
  const puede = async (rol: string, funcion: string): Promise<boolean> =>
    (await fila<{ p: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as p", [rol, funcion])).p;
  for (const funcion of RPC_DE_SESION) {
    assert.equal(await puede("authenticated", funcion), true, `authenticated no ejecuta ${funcion}`);
    assert.equal(await puede("anon", funcion), false, `anon ejecuta ${funcion}`);
    assert.equal(await puede("public", funcion), false, `PUBLIC ejecuta ${funcion}`);
  }
  for (const funcion of AYUDAS) {
    for (const rol of ["authenticated", "anon", "public"]) {
      assert.equal(await puede(rol, funcion), false, `${rol} ejecuta ${funcion}`);
    }
  }

  // SECURITY DEFINER, search_path fijo y una sola firma de cada una.
  const { rows } = await db.query<{ f: string }>(
    `select p.proname || ' ' || l.lanname || ' ' || p.prosecdef::text || ' ' || p.provolatile::text
            || ' ' || array_to_string(p.proconfig, ',') as f
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
      where n.nspname = 'public' and p.proname in ('crear_evento_comunidad', 'alternar_asistencia_evento',
            'eventos_de_comunidad', 'detalle_evento', 'eventos_de_publicaciones', 'asistentes_de_evento',
            'comunidad_notifica_varios', 'comunidad_ve_eventos')
      order by p.proname`,
  );
  assert.deepEqual(rows.map((r) => r.f), [
    "alternar_asistencia_evento plpgsql true v search_path=public",
    "asistentes_de_evento plpgsql true s search_path=public",
    'comunidad_notifica_varios plpgsql true v search_path=""',
    'comunidad_ve_eventos sql true s search_path=""',
    "crear_evento_comunidad plpgsql true v search_path=public",
    "detalle_evento sql true s search_path=public",
    "eventos_de_comunidad sql true s search_path=public",
    "eventos_de_publicaciones sql true s search_path=public",
  ]);
});
