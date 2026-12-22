/**
 * Migracion de organizadores, seccion 3, segunda parte (20261214120000): editar y cancelar eventos, los avisos
 * "cambio" y "cancelado", y el evento frente a la moderacion y el borrado de su hilo, con las funciones REALES de
 * comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts). El hilo se oculta y se restaura con
 * moderate_set_content_hidden, la RPC del panel de moderacion, cargada de su migracion. PGlite tiene una sola
 * conexion: el orden de llaves y filas (cabecera de la migracion) se fija en la definicion de cada RPC. Crear,
 * asistir y el aviso "nuevo": test-comunidades-eventos-sql.ts; las lecturas: test-comunidades-eventos-lecturas-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-eventos-editar-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, crearBaseConOrganizadores, darRol, esperaError, extraerFuncion, nuevaComunidad,
  nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";

/** Tupla de `N` ids, para `const [owner, vecino] = await perfiles(2)`. */
type Ids<N extends number, T extends string[] = []> = T["length"] extends N ? T : Ids<N, [...T, string]>;
interface Creado { event_id: string; post_id: string }
interface Editado { aviso_cambio: boolean; post_id: string | null }
/** Datos de crear o editar un evento; `inicia` y `termina` son intervalos desde now(). */
interface DatosEvento {
  titulo?: string; inicia?: string | null; lugar?: string; descripcion?: string; termina?: string | null;
  direccion?: string | null; lat?: number | null; lng?: number | null; foto?: string | null; cupo?: number | null;
}
/** Un evento como esta guardado, con las fechas en texto: vuelven a la RPC sin perder microsegundos. */
interface Guardado {
  titulo: string; inicia: string; lugar: string; descripcion: string; termina: string | null;
  direccion: string | null; lat: number | null; lng: number | null; foto: string | null; cupo: number | null;
}
interface Estado { post_id: string | null; cancelado: boolean; oculto: boolean; ultimo_aviso: boolean; asistentes: number }
interface Aviso { user_id: string; titulo: string; mensaje: string; data: unknown }

// Mensajes exactos de la base (plan, "Mensajes de la base").
const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const FALTAN_DATOS = /^Faltan datos\.$/;
const SUSPENDIDA = /^Tu cuenta esta suspendida\.$/;
const NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const SOLO_MANDO = /^Solo quien administra la comunidad puede hacer esto\.$/;
const TITULO = /^El titulo debe tener entre 3 y 120 caracteres\.$/;
const DESCRIPCION = /^La descripcion no puede pasar de 2000 caracteres\.$/;
const FUTURO = /^El evento debe empezar en el futuro\.$/;
const UN_ANO = /^El evento no puede ser dentro de mas de un ano\.$/;
const FIN = /^El fin debe ser despues del inicio y a lo mas 14 dias despues\.$/;
const LUGAR = /^El lugar debe tener entre 3 y 120 caracteres\.$/;
const DIRECCION = /^La direccion no puede pasar de 200 caracteres\.$/;
const UBICACION = /^Ubicacion invalida\.$/;
const FOTO = /^Foto invalida\.$/;
const CUPO = /^El cupo va de 1 a 100000\.$/;
const CUPO_MENOR = /^Ya van 2 personas: el cupo no puede ser menor\.$/;
const EVENTO_NO_DISPONIBLE = /^Ese evento no esta disponible\.$/;
const YA_PASO = /^Ese evento ya paso\.$/;
const CANCELADO = /^Ese evento esta cancelado\.$/;
const SIN_LUGARES = /^Ya no hay lugares para este evento\.$/;

const EDITAR_FIRMA = "public.editar_evento_comunidad(uuid, text, timestamptz, text, text, timestamptz, text, "
  + "double precision, double precision, text, integer)";
const CANCELAR_FIRMA = "public.cancelar_evento_comunidad(uuid)";
const MODERACION = "supabase/migrations/20260912220000_comunidades_moderacion.sql";

let db: PGlite;
before(async () => {
  db = await crearBaseConOrganizadores();
  // La RPC con la que el panel oculta y restaura una publicacion: la unica via de la app.
  const moderacion = extraerFuncion(await readFile(MODERACION, "utf8"), "public.moderate_set_content_hidden");
  assert.ok(moderacion !== null, `no encontre moderate_set_content_hidden en ${MODERACION}`);
  await db.exec(moderacion);
});
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba (los de test-comunidades-eventos-sql.ts, mas editar y cancelar) -------------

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

/** Una consulta como esa persona (authenticated); `null` = sin sesion. */
const como = <T>(userId: string | null, sql: string, params: unknown[]) =>
  comoUsuario(db, userId, () => db.query<T>(sql, params));
/** Una RPC de un solo valor como esa persona: `select public.<fn>($1, ...) as r`. */
function rpc<T>(userId: string | null, fn: string, args: unknown[]) {
  const marcas = args.map((_, i) => `$${i + 1}`).join(", ");
  return como<{ r: T }>(userId, `select public.${fn}(${marcas}) as r`, args);
}
/** El valor `r` de una RPC que salio bien. */
const valor = async <T>(p: Promise<{ rows: { r: T }[] }>): Promise<T> => sola((await p).rows).r;
/** La unica fila, o el numero `n`, de una consulta como postgres (sin RLS). */
const fila = async <T>(sql: string, params: unknown[] = []): Promise<T> => sola((await db.query<T>(sql, params)).rows);
const numero = async (sql: string, params: unknown[]): Promise<number> => (await fila<{ n: number }>(sql, params)).n;
/** El texto de una funcion como lo guarda Postgres. */
const definicion = async (firma: string): Promise<string> =>
  (await fila<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [firma])).d;

/** La fecha de un aviso en hora de Puebla (UTC-6 todo el ano), como `24/12/2026, 7:30 p.m.`. */
function fechaDeAviso(instante: Date): string {
  const p = new Date(instante.getTime() - 6 * 3_600_000);
  const dos = (n: number) => String(n).padStart(2, "0");
  const h = p.getUTCHours();
  return `${dos(p.getUTCDate())}/${dos(p.getUTCMonth() + 1)}/${p.getUTCFullYear()}, `
    + `${h % 12 === 0 ? 12 : h % 12}:${dos(p.getUTCMinutes())} ${h < 12 ? "a.m." : "p.m."}`;
}

const CREAR = `select public.crear_evento_comunidad($1, $2, now() + $3::interval, $4, $5, now() + $6::interval,
  $7, $8, $9, $10, $11) as r`;
/** crear_evento_comunidad como esa persona; sin opciones, un evento valido dentro de 3 dias. */
const crearEvento = (u: string, comunidad: string, o: DatosEvento = {}) =>
  valor(como<{ r: Creado }>(u, CREAR, [comunidad, o.titulo ?? "Limpieza del parque", o.inicia ?? "3 days",
    o.lugar ?? "Parque del barrio", o.descripcion ?? "", o.termina ?? null, o.direccion ?? null, o.lat ?? null,
    o.lng ?? null, o.foto ?? null, o.cupo ?? null]));

const GUARDADO = `select titulo, inicia_at::text as inicia, lugar_nombre as lugar, descripcion,
  termina_at::text as termina, lugar_direccion as direccion, lugar_lat as lat, lugar_lng as lng, foto_path as foto, cupo
  from public.community_events where id = $1`;
const EDITAR = `select public.editar_evento_comunidad($1, $2, $3::timestamptz, $4, $5, $6::timestamptz, $7, $8, $9,
  $10, $11) as r`;
/** now() + `intervalo`, en texto. */
const desdeAhora = async (intervalo: string): Promise<string> =>
  (await fila<{ t: string }>("select (now() + $1::interval)::text as t", [intervalo])).t;
/**
 * editar_evento_comunidad como esa persona. Reemplaza todo, como el formulario: lo que `c` no trae va con el valor
 * guardado.
 */
async function pedirEditar(u: string | null, evento: string, c: DatosEvento = {}) {
  const g = await fila<Guardado>(GUARDADO, [evento]);
  const d = { ...g, ...c };
  const fecha = (intervalo: string | null | undefined, guardada: string | null) =>
    intervalo === undefined ? guardada : intervalo === null ? null : desdeAhora(intervalo);
  return como<{ r: Editado }>(u, EDITAR, [evento, d.titulo, await fecha(c.inicia, g.inicia), d.lugar, d.descripcion,
    await fecha(c.termina, g.termina), d.direccion, d.lat, d.lng, d.foto, d.cupo]);
}
const editar = (u: string, evento: string, c?: DatosEvento) => valor(pedirEditar(u, evento, c));
const pedirCancelar = (u: string | null, evento: string | null) =>
  rpc<{ cancelado: boolean }>(u, "cancelar_evento_comunidad", [evento]);
const cancelar = (u: string, evento: string) => valor(pedirCancelar(u, evento));

const pedirAsistir = (u: string, evento: string, si: boolean) => rpc<unknown>(u, "alternar_asistencia_evento", [evento, si]);
const asistir = (u: string, evento: string, si: boolean) => valor(pedirAsistir(u, evento, si));
/** Oculta (true) o restaura (false) una publicacion como el panel: moderate_set_content_hidden. */
const moderar = (moderador: string, publicacion: string, ocultar: boolean) =>
  como(moderador, "select public.moderate_set_content_hidden('community_post', $1, $2)", [publicacion, ocultar]);

/** Evento insertado directo, sin hilo, para fechas que la RPC no deja crear; `inicia` es un intervalo. */
const eventoDirecto = async (comunidad: string, inicia: string) =>
  (await fila<{ id: string }>(
    `insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre)
     values ($1, 'Evento directo', now() + $2::interval, 'Parque del barrio') returning id`, [comunidad, inicia])).id;
const marcar = (evento: string, cambio: string) =>
  db.query(`update public.community_events set ${cambio} where id = $1`, [evento]);
const suspender = (u: string) => db.query("update public.profiles set is_hidden = true where id = $1", [u]);
const nombreDe = async (comunidad: string) =>
  (await fila<{ nombre: string }>("select nombre from public.communities where id = $1", [comunidad])).nombre;
const iniciaDe = async (evento: string) =>
  (await fila<{ i: Date }>("select inicia_at as i from public.community_events where id = $1", [evento])).i;

/** Lo que editar y cancelar escriben en el evento, como postgres. */
const estado = (evento: string) =>
  fila<Estado>(
    `select post_id, cancelado_at is not null as cancelado, oculto_por_moderacion as oculto,
            ultimo_aviso_cambio_at is not null as ultimo_aviso, asistentes_count as asistentes
       from public.community_events where id = $1`, [evento]);
const asistentes = async (evento: string): Promise<string[]> =>
  (await db.query<{ user_id: string }>(
    "select user_id from public.community_event_rsvps where event_id = $1 order by user_id", [evento],
  )).rows.map((f) => f.user_id);
/** Los avisos de un evento con esa accion. */
const avisos = async (evento: string, accion: string): Promise<Aviso[]> =>
  (await db.query<Aviso>(
    `select user_id, titulo, mensaje, data from public.notifications
      where tipo = 'comunidad_evento' and data->>'event_id' = $1::uuid::text and data->>'accion' = $2
      order by user_id`, [evento, accion])).rows;
const avisados = async (evento: string, accion: string) => (await avisos(evento, accion)).map((a) => a.user_id);
const ordenados = (ids: string[]) => [...ids].sort();

/** Cuantas veces sale el evento en detalle_evento, eventos_de_comunidad y eventos_de_publicaciones (su hilo). */
async function lecturas(u: string, comunidad: string, evento: string, hilo: string | null): Promise<number[]> {
  const veces = async (sql: string, args: unknown[]) =>
    (await como<{ id: string }>(u, sql, args)).rows.filter((f) => f.id === evento).length;
  return [await veces("select id from public.detalle_evento($1)", [evento]),
    await veces("select id from public.eventos_de_comunidad($1)", [comunidad]),
    await veces("select id from public.eventos_de_publicaciones($1::uuid[])", [[hilo]])];
}
const TODAS = [1, 1, 1];
const NINGUNA = [0, 0, 0];

// --- Pruebas del plan (Tarea 5, paso 1) ---------------------------------------

test("cambiar la hora avisa a quien va, una vez por hora", async () => {
  const [owner, moderador, a, b, bloqueador] = await perfiles(5);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  for (const m of [a, b, bloqueador]) await nuevoMiembro(db, comunidad, m);
  const { event_id, post_id } = await crearEvento(owner, comunidad);
  // Sin nadie que vaya no sale aviso, y la hora del ultimo aviso no se mueve: el siguiente cambio si avisa.
  assert.deepEqual(await editar(moderador, event_id, { inicia: "3 days 2 hours" }), { aviso_cambio: false, post_id });
  assert.equal((await estado(event_id)).ultimo_aviso, false);
  // Van a y b, quien edita y alguien con bloqueo con quien edita: el aviso es solo para a y b.
  for (const u of [a, b, moderador, bloqueador]) await asistir(u, event_id, true);
  await bloquear(db, bloqueador, moderador);

  assert.deepEqual(await editar(moderador, event_id, { inicia: "4 days", lugar: "  Kiosko del parque " }),
    { aviso_cambio: true, post_id });
  const nombre = await nombreDe(comunidad);
  const fecha = fechaDeAviso(await iniciaDe(event_id));
  const cambio = await avisos(event_id, "cambio");
  assert.deepEqual(ordenados(cambio.map((x) => x.user_id)), ordenados([a, b]));
  for (const x of cambio) {
    assert.deepEqual(x, { user_id: x.user_id, titulo: `Cambio en un evento de ${nombre}`,
      mensaje: `Limpieza del parque: ahora es el ${fecha} en Kiosko del parque`,
      data: { community_id: comunidad, event_id, accion: "cambio" } });
  }
  assert.equal((await estado(event_id)).ultimo_aviso, true);

  // Otro cambio de hora dentro de la hora: ningun aviso nuevo.
  assert.deepEqual(await editar(moderador, event_id, { inicia: "5 days" }), { aviso_cambio: false, post_id });
  await marcar(event_id, "ultimo_aviso_cambio_at = now() - interval '59 minutes'");
  assert.deepEqual(await editar(moderador, event_id, { inicia: "6 days" }), { aviso_cambio: false, post_id });
  assert.equal((await avisos(event_id, "cambio")).length, 2);

  // Pasada la hora, cada cambio de fecha, hora o lugar vuelve a avisar.
  const cambios: DatosEvento[] = [{ inicia: "7 days" }, { termina: "7 days 3 hours" }, { lugar: "Kiosko norte" },
    { direccion: "Calle 3 Sur 10" }, { lat: 19.05, lng: -98.21 }];
  for (const c of cambios) {
    await marcar(event_id, "ultimo_aviso_cambio_at = now() - interval '61 minutes'");
    assert.deepEqual(await editar(moderador, event_id, c), { aviso_cambio: true, post_id }, JSON.stringify(c));
  }
  assert.deepEqual(ordenados(await avisados(event_id, "cambio")),
    ordenados(Array.from({ length: 1 + cambios.length }, () => [a, b]).flat()));
  // Cada aviso mueve la hora del ultimo, tambien si ya tenia una: otro cambio enseguida no avisa.
  assert.deepEqual(await editar(moderador, event_id, { lugar: "Kiosko sur" }), { aviso_cambio: false, post_id });
});

test("editar solo la descripcion no avisa", async () => {
  const [owner, a] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, a);
  const { event_id, post_id } = await crearEvento(owner, comunidad);
  await asistir(a, event_id, true);

  assert.deepEqual(await editar(owner, event_id, { descripcion: "  Traer guantes  " }), { aviso_cambio: false, post_id });
  // Tampoco el titulo, el cupo, la foto ni volver a guardar lo mismo.
  for (const c of [{ titulo: "Limpieza del parque grande" }, { cupo: 50 }, { foto: `${comunidad}/${owner}/f.webp` }, {}]) {
    assert.deepEqual(await editar(owner, event_id, c), { aviso_cambio: false, post_id }, JSON.stringify(c));
  }
  assert.deepEqual(await avisos(event_id, "cambio"), []);
  assert.deepEqual(await fila("select descripcion, ultimo_aviso_cambio_at from public.community_events where id = $1",
    [event_id]), { descripcion: "Traer guantes", ultimo_aviso_cambio_at: null });
});

test("cancelar avisa y cierra la asistencia", async () => {
  const [owner, moderador, a, b, miembro, admin, moderadorVicino] = await perfiles(7);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  for (const m of [a, b, miembro]) await nuevoMiembro(db, comunidad, m);
  await darRol(db, admin, "admin");
  await darRol(db, moderadorVicino, "moderator");
  const { event_id } = await crearEvento(owner, comunidad);
  for (const u of [a, b, moderador]) await asistir(u, event_id, true);

  // Un miembro no cancela, ni nadie sin sesion.
  await esperaError(pedirCancelar(miembro, event_id), SOLO_MANDO, "42501");
  await esperaError(pedirCancelar(null, event_id), SIN_SESION, "42501");

  assert.deepEqual(await cancelar(moderador, event_id), { cancelado: true });
  const nombre = await nombreDe(comunidad);
  const fecha = fechaDeAviso(await iniciaDe(event_id));
  const cancelados = await avisos(event_id, "cancelado");
  assert.deepEqual(ordenados(cancelados.map((x) => x.user_id)), ordenados([a, b]));
  for (const x of cancelados) {
    assert.deepEqual(x, { user_id: x.user_id, titulo: `Evento cancelado en ${nombre}`,
      mensaje: `Limpieza del parque (${fecha}) fue cancelado.`,
      data: { community_id: comunidad, event_id, accion: "cancelado" } });
  }
  // Cerrado: nadie marca "Asistire", tampoco quien ya iba; dejar de ir si se puede.
  for (const u of [miembro, a]) await esperaError(pedirAsistir(u, event_id, true), CANCELADO, "22023");
  assert.deepEqual(await asistir(a, event_id, false), { asistire: false, asistentes_count: 2 });

  // Cancelar otra vez no avisa de nuevo ni mueve la fecha de cancelacion.
  const cuando = "select cancelado_at::text as c from public.community_events where id = $1";
  const antes = await fila(cuando, [event_id]);
  assert.deepEqual(await cancelar(owner, event_id), { cancelado: true });
  assert.equal((await avisos(event_id, "cancelado")).length, 2);
  assert.deepEqual(await fila(cuando, [event_id]), antes);

  // Un admin o un moderador de VICINO cancela sin ser miembro.
  for (const u of [admin, moderadorVicino]) {
    const otro = (await crearEvento(owner, comunidad)).event_id;
    await asistir(a, otro, true);
    assert.deepEqual(await cancelar(u, otro), { cancelado: true });
    assert.deepEqual(await avisados(otro, "cancelado"), [a]);
  }

  // Faltan datos, un evento que no existe y una cuenta suspendida.
  const abierto = (await crearEvento(owner, comunidad)).event_id;
  await esperaError(pedirCancelar(owner, null), FALTAN_DATOS, "22023");
  await esperaError(pedirCancelar(owner, randomUUID()), EVENTO_NO_DISPONIBLE, "P0002");
  await suspender(moderador);
  await esperaError(pedirCancelar(moderador, abierto), SUSPENDIDA, "42501");
  assert.equal((await estado(abierto)).cancelado, false);
});

test("ocultar la publicacion baja el evento; borrarla no lo devuelve", async () => {
  const [owner, a, moderadorVicino] = await perfiles(3);
  await darRol(db, moderadorVicino, "moderator");
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, a);
  const { event_id, post_id } = await crearEvento(owner, comunidad);
  await asistir(a, event_id, true);

  // Oculta: no sale en ninguna lectura, tampoco al mando, y no se marca "Asistire". Restaurada, vuelve.
  await moderar(moderadorVicino, post_id, true);
  for (const u of [owner, a]) assert.deepEqual(await lecturas(u, comunidad, event_id, post_id), NINGUNA);
  await esperaError(pedirAsistir(a, event_id, true), EVENTO_NO_DISPONIBLE, "P0002");
  await moderar(moderadorVicino, post_id, false);
  for (const u of [owner, a]) assert.deepEqual(await lecturas(u, comunidad, event_id, post_id), TODAS);

  // Oculta otra vez y borrada por su autor: sigue sin salir, y como no se edita, no se le abre un hilo nuevo.
  await moderar(moderadorVicino, post_id, true);
  assert.deepEqual(await valor(rpc(owner, "eliminar_publicacion_comunidad", [post_id])), { borrado: true });
  for (const u of [owner, a]) assert.deepEqual(await lecturas(u, comunidad, event_id, post_id), NINGUNA);
  await esperaError(pedirEditar(owner, event_id, { inicia: "5 days" }), EVENTO_NO_DISPONIBLE, "P0002");
  assert.equal(await numero("select count(*)::int as n from public.community_posts where community_id = $1",
    [comunidad]), 0);

  // Cancelarlo funciona, sin aviso.
  assert.deepEqual(await cancelar(owner, event_id), { cancelado: true });
  assert.deepEqual(await estado(event_id),
    { post_id: null, cancelado: true, oculto: true, ultimo_aviso: false, asistentes: 1 });
  assert.deepEqual([await avisos(event_id, "cambio"), await avisos(event_id, "cancelado")], [[], []]);
});

test("el evento sobrevive a quien lo creo", async () => {
  const [owner, creador, a, b, bloqueador] = await perfiles(5);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, creador, "moderator");
  for (const m of [a, b, bloqueador]) await nuevoMiembro(db, comunidad, m);
  const { event_id, post_id } = await crearEvento(creador, comunidad);
  for (const u of [a, b]) await asistir(u, event_id, true);

  // Ni un bloqueo con quien lo creo ni su suspension lo esconden (D3).
  await bloquear(db, bloqueador, creador);
  assert.deepEqual(await lecturas(bloqueador, comunidad, event_id, post_id), TODAS);
  await suspender(creador);
  for (const u of [owner, a]) assert.deepEqual(await lecturas(u, comunidad, event_id, post_id), TODAS);

  // Deja de ser moderador y borra su publicacion: el evento sigue, sin hilo, sin cancelar y sin avisos.
  await valor(rpc(owner, "quitar_moderador_comunidad", [comunidad, creador]));
  const delEvento = "select count(*)::int as n from public.notifications where data->>'event_id' = $1::uuid::text";
  const avisosAntes = await numero(delEvento, [event_id]);
  assert.deepEqual(await valor(rpc(creador, "eliminar_publicacion_comunidad", [post_id])), { borrado: true });
  assert.deepEqual(await estado(event_id),
    { post_id: null, cancelado: false, oculto: false, ultimo_aviso: false, asistentes: 2 });
  assert.deepEqual(await asistentes(event_id), ordenados([a, b]));
  assert.equal(await numero(delEvento, [event_id]), avisosAntes);
  assert.deepEqual(await lecturas(a, comunidad, event_id, null), [1, 1, 0]);

  // El owner lo edita: el evento estrena hilo, del owner y con el titulo; sigue siendo de quien lo creo.
  const { aviso_cambio, post_id: nuevo } = await editar(owner, event_id, { descripcion: "Nos vemos ahi" });
  assert.equal(aviso_cambio, false);
  assert.ok(nuevo !== null && nuevo !== post_id, "editar abre un hilo nuevo");
  assert.deepEqual(await fila("select post_id, creado_por from public.community_events where id = $1", [event_id]),
    { post_id: nuevo, creado_por: creador });
  assert.deepEqual(await fila(
    "select community_id, author_id, parent_post_id, cuerpo, imagenes, is_hidden from public.community_posts where id = $1",
    [nuevo]), { community_id: comunidad, author_id: owner, parent_post_id: null, cuerpo: "Limpieza del parque",
    imagenes: [], is_hidden: false });
  assert.deepEqual(await lecturas(a, comunidad, event_id, nuevo), TODAS);
});

test("otro moderador edita un evento con foto ajena", async () => {
  const [owner, modA, modB] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [modA, modB]) await nuevoMiembro(db, comunidad, m, "moderator");
  const fotoDe = async (evento: string) =>
    (await fila<{ f: string | null }>("select foto_path as f from public.community_events where id = $1", [evento])).f;
  const { event_id } = await crearEvento(modA, comunidad, { foto: `${comunidad}/${modA}/x.webp` });

  // La foto que no cambia no se vuelve a validar contra quien edita.
  await editar(modB, event_id, { titulo: "Limpieza del parque y del jardin" });
  assert.equal(await fotoDe(event_id), `${comunidad}/${modA}/x.webp`);
  // Una foto nueva si: va bajo la carpeta de quien edita. Quitarla siempre se puede.
  await esperaError(pedirEditar(modB, event_id, { foto: `${comunidad}/${modA}/y.webp` }), FOTO, "22023");
  await editar(modB, event_id, { foto: `${comunidad}/${modB}/y.webp` });
  assert.equal(await fotoDe(event_id), `${comunidad}/${modB}/y.webp`);
  await editar(modA, event_id, { foto: null });
  assert.equal(await fotoDe(event_id), null);
});

test("el cupo no baja de los que ya van", async () => {
  const [owner, a, b, c] = await perfiles(4);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [a, b, c]) await nuevoMiembro(db, comunidad, m);
  const { event_id } = await crearEvento(owner, comunidad);
  for (const u of [a, b]) await asistir(u, event_id, true);

  await esperaError(pedirEditar(owner, event_id, { cupo: 1 }), CUPO_MENOR, "22023");
  await esperaError(pedirEditar(owner, event_id, { cupo: 0 }), CUPO, "22023");
  // Justo los que van: queda lleno. Sin cupo, entra cualquiera.
  await editar(owner, event_id, { cupo: 2 });
  await esperaError(pedirAsistir(c, event_id, true), SIN_LUGARES, "23514");
  await editar(owner, event_id, { cupo: null });
  assert.deepEqual(await asistir(c, event_id, true), { asistire: true, asistentes_count: 3 });
});

test("editar el titulo reescribe la publicacion", async () => {
  const [owner, moderador] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  const { event_id, post_id } = await crearEvento(owner, comunidad);

  // Lo cambia otro moderador: el hilo es el mismo, sigue siendo de quien lo creo, con el titulo nuevo recortado.
  assert.deepEqual(await editar(moderador, event_id, { titulo: "  Limpieza y convivencia  " }),
    { aviso_cambio: false, post_id });
  assert.deepEqual(await fila(
    `select e.titulo, p.id, p.author_id, p.cuerpo
       from public.community_events e join public.community_posts p on p.id = e.post_id where e.id = $1`, [event_id]),
  { titulo: "Limpieza y convivencia", id: post_id, author_id: owner, cuerpo: "Limpieza y convivencia" });
});

test("no se edita un evento cancelado ni uno que ya paso", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const { event_id } = await crearEvento(owner, comunidad);
  await cancelar(owner, event_id);
  await esperaError(pedirEditar(owner, event_id, { descripcion: "Otra cosa" }), CANCELADO, "22023");

  // Sin hora de fin, uno que empezo hace 5 h ya paso.
  await esperaError(pedirEditar(owner, await eventoDirecto(comunidad, "-5 hours"), { descripcion: "Otra cosa" }),
    YA_PASO, "22023");
  // Uno en curso se corrige sin mover su inicio; un inicio nuevo tiene que ser futuro.
  const enCurso = await eventoDirecto(comunidad, "-1 hour");
  assert.equal((await editar(owner, enCurso, { descripcion: "Seguimos aqui" })).aviso_cambio, false);
  await esperaError(pedirEditar(owner, enCurso, { inicia: "-30 minutes" }), FUTURO, "22023");
  // Con hora de fin, decide el fin.
  const largo = await eventoDirecto(comunidad, "-6 hours");
  await marcar(largo, "termina_at = now() + interval '1 hour'");
  await editar(owner, largo, { descripcion: "Todavia hay tiempo" });
  await marcar(largo, "termina_at = now() - interval '1 minute'");
  await esperaError(pedirEditar(owner, largo, { descripcion: "Ya no" }), YA_PASO, "22023");
});

test("editar y cancelar toman la llave de mando antes que la fila del evento", async () => {
  const editarDef = await definicion(EDITAR_FIRMA);
  const cancelarDef = await definicion(CANCELAR_FIRMA);
  for (const [nombre, def] of [["editar", editarDef], ["cancelar", cancelarDef]] as const) {
    assert.equal(def.match(/pg_advisory_xact_lock/g)?.length, 1, `${nombre} toma una sola llave`);
    const llave = def.search(/hashtextextended\(\s*'comunidad:mando:'/);
    assert.ok(llave >= 0, `${nombre} toma la llave comunidad:mando`);
    assert.equal(def.match(/\bFOR UPDATE\b/g)?.length, 1, `${nombre} bloquea una sola fila de evento`);
    assert.ok(def.search(/\bFOR UPDATE\b/) > llave, `${nombre}: la fila del evento va despues de la llave`);
    assert.ok(def.search(/es_moderador_de_comunidad\(/) > llave, `${nombre}: el mando se revisa con la llave tomada`);
    assert.doesNotMatch(def, /comunidad:eventos:/);
    assert.doesNotMatch(def, /UPDATE\s+public\.communities\b/i);
    // Una sola escritura de la fila del evento: una segunda, sobre la version que la misma transaccion ya escribio,
    // vuelve a correr todas sus FK (RI_FKey_fk_upd_check_required) y bloquea sus padres despues del evento.
    assert.equal(def.match(/\bUPDATE\s+public\.community_events\b/gi)?.length, 1,
      `${nombre} escribe la fila del evento una sola vez`);
  }
  // Editar: la publicacion del hilo entre la llave y el evento; el hilo nuevo y la reescritura, despues del evento.
  const evento = editarDef.search(/\bFOR UPDATE\b/);
  const hilo = editarDef.search(/\bFOR NO KEY UPDATE\b/);
  assert.equal(editarDef.match(/\bFOR NO KEY UPDATE\b/g)?.length, 1);
  assert.ok(hilo > editarDef.search(/'comunidad:mando:'/) && hilo < evento, "la publicacion va antes que el evento");
  assert.ok(editarDef.search(/INSERT INTO public\.community_posts/) > evento, "el hilo nuevo va despues del evento");
  assert.ok(editarDef.search(/UPDATE public\.community_posts/) > evento, "la reescritura va despues del evento");
  // Cancelar no toca publicaciones.
  assert.doesNotMatch(cancelarDef, /FOR NO KEY UPDATE|INSERT INTO public\.community_posts|UPDATE public\.community_posts/);
});

// --- Pruebas de esta tarea, ademas de las del plan ---------------------------------

test("editar pide sesion, mando y comunidad viva, y valida como crear", async () => {
  const [owner, moderador, miembro, ajeno] = await perfiles(4);
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  await nuevoMiembro(db, comunidad, miembro);
  const { event_id } = await crearEvento(owner, comunidad);
  const guardado = await fila<Guardado>(GUARDADO, [event_id]);

  await esperaError(pedirEditar(null, event_id), SIN_SESION, "42501");
  for (const u of [miembro, ajeno]) await esperaError(pedirEditar(u, event_id), SOLO_MANDO, "42501");
  const directo = (evento: string | null) => como(owner, EDITAR, [evento, "Titulo valido", guardado.inicia,
    "Lugar valido", "", null, null, null, null, null, null]);
  await esperaError(directo(null), FALTAN_DATOS, "22023");
  await esperaError(directo(randomUUID()), EVENTO_NO_DISPONIBLE, "P0002");
  await esperaError(pedirEditar(owner, event_id, { inicia: null }), FALTAN_DATOS, "22023");

  // Las validaciones de crear, con el texto recortado antes de medirlo.
  const casos: [DatosEvento, RegExp][] = [
    [{ titulo: "   ab   " }, TITULO], [{ titulo: "x".repeat(121) }, TITULO],
    [{ descripcion: "x".repeat(2001) }, DESCRIPCION], [{ inicia: "-1 minute" }, FUTURO], [{ inicia: "366 days" }, UN_ANO],
    [{ termina: "2 days" }, FIN], [{ termina: "18 days" }, FIN], [{ lugar: "  ab " }, LUGAR],
    [{ direccion: "x".repeat(201) }, DIRECCION], [{ lat: 19.04 }, UBICACION], [{ lat: 91, lng: -98.2 }, UBICACION],
    [{ cupo: 100001 }, CUPO], [{ foto: `${comunidad}/${miembro}/x.webp` }, FOTO],
    [{ foto: `${comunidad}/${owner}/../${miembro}/x.webp` }, FOTO],
  ];
  for (const [c, mensaje] of casos) await esperaError(pedirEditar(owner, event_id, c), mensaje, "22023");
  assert.deepEqual(await fila(GUARDADO, [event_id]), guardado);

  await suspender(moderador);
  await esperaError(pedirEditar(moderador, event_id), SUSPENDIDA, "42501");

  // Con la comunidad archivada u oculta no se edita; cancelar si se puede, sin aviso.
  const otro = (await crearEvento(owner, comunidad)).event_id;
  for (const evento of [event_id, otro]) await asistir(miembro, evento, true);
  const estados: [string, string][] = [["archived_at = now()", event_id], ["archived_at = null, is_hidden = true", otro]];
  for (const [cambio, evento] of estados) {
    await db.query(`update public.communities set ${cambio} where id = $1`, [comunidad]);
    await esperaError(pedirEditar(owner, evento), NO_DISPONIBLE, "P0002");
    assert.deepEqual(await cancelar(owner, evento), { cancelado: true });
    assert.deepEqual(await avisos(evento, "cancelado"), []);
  }
});

test("un evento oculto por moderacion se queda como esta; restaurado, se edita otra vez", async () => {
  const [owner, a, moderadorVicino] = await perfiles(3);
  await darRol(db, moderadorVicino, "moderator");
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, a);
  const { event_id, post_id } = await crearEvento(owner, comunidad);
  await asistir(a, event_id, true);
  const hilo = () => fila<{ titulo: string; cuerpo: string }>(
    `select e.titulo, p.cuerpo from public.community_events e join public.community_posts p on p.id = e.post_id
      where e.id = $1`, [event_id]);

  // Oculto, no abre para nadie: el mismo error que uno que no existe, y no cambia nada ni sale ningun aviso.
  const guardado = await fila<Guardado>(GUARDADO, [event_id]);
  await moderar(moderadorVicino, post_id, true);
  const todosLosAvisos = "select coalesce(string_agg(id::text, ',' order by id), '') as ids from public.notifications";
  const avisosAntes = await fila(todosLosAvisos, []);
  for (const cambio of [{ titulo: "Limpieza y convivencia" }, { descripcion: "Otra cosa" }, { inicia: "4 days" }, {}]) {
    await esperaError(pedirEditar(owner, event_id, cambio), EVENTO_NO_DISPONIBLE, "P0002");
  }
  assert.deepEqual(await fila(GUARDADO, [event_id]), guardado);
  assert.deepEqual(await hilo(), { titulo: "Limpieza del parque", cuerpo: "Limpieza del parque" });
  assert.deepEqual(await fila(todosLosAvisos, []), avisosAntes);
  // Restaurado, se edita como cualquiera.
  await moderar(moderadorVicino, post_id, false);
  assert.deepEqual(await editar(owner, event_id, { titulo: "Limpieza de domingo" }), { aviso_cambio: false, post_id });
  assert.deepEqual(await hilo(), { titulo: "Limpieza de domingo", cuerpo: "Limpieza de domingo" });
});

test("cancelar un evento que ya paso no avisa", async () => {
  const [owner, a, exMiembro] = await perfiles(3);
  const comunidad = await nuevaComunidad(db, owner);
  for (const m of [a, exMiembro]) await nuevoMiembro(db, comunidad, m);
  const { event_id } = await crearEvento(owner, comunidad);
  for (const u of [a, exMiembro]) await asistir(u, event_id, true);
  // Ya paso (empezo hace 6 h, sin hora de fin) y despues alguien se fue: su asistencia a un evento terminado se queda.
  await marcar(event_id, "inicia_at = now() - interval '6 hours'");
  await valor(rpc(exMiembro, "alternar_membresia_comunidad", [comunidad]));
  assert.deepEqual(await asistentes(event_id), ordenados([a, exMiembro]));

  // Cancelarlo corrige el registro, sin aviso para nadie.
  assert.deepEqual(await cancelar(owner, event_id), { cancelado: true });
  assert.equal((await estado(event_id)).cancelado, true);
  assert.deepEqual(await avisos(event_id, "cancelado"), []);

  // Uno en curso todavia no termina: ese si avisa.
  const enCurso = (await crearEvento(owner, comunidad)).event_id;
  await asistir(a, enCurso, true);
  await marcar(enCurso, "inicia_at = now() - interval '1 hour'");
  assert.deepEqual(await cancelar(owner, enCurso), { cancelado: true });
  assert.deepEqual(await avisados(enCurso, "cancelado"), [a]);
});

test("permisos: authenticated ejecuta editar y cancelar, con search_path vacio", async () => {
  const puede = async (rol: string, funcion: string): Promise<boolean> =>
    (await fila<{ p: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as p", [rol, funcion])).p;
  for (const funcion of [EDITAR_FIRMA, CANCELAR_FIRMA]) {
    assert.equal(await puede("authenticated", funcion), true, `authenticated no ejecuta ${funcion}`);
    assert.equal(await puede("anon", funcion), false, `anon ejecuta ${funcion}`);
    assert.equal(await puede("public", funcion), false, `PUBLIC ejecuta ${funcion}`);
  }
  // SECURITY DEFINER, search_path vacio y una sola firma de cada una.
  const { rows } = await db.query<{ f: string }>(
    `select p.proname || ' ' || l.lanname || ' ' || p.prosecdef::text || ' ' || p.provolatile::text
            || ' ' || array_to_string(p.proconfig, ',') as f
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
      where n.nspname = 'public' and p.proname in ('editar_evento_comunidad', 'cancelar_evento_comunidad')
      order by p.proname`,
  );
  assert.deepEqual(rows.map((r) => r.f), [
    'cancelar_evento_comunidad plpgsql true v search_path=""',
    'editar_evento_comunidad plpgsql true v search_path=""',
  ]);
});
