/**
 * Editar un evento entre dos (20261227001100): editar_evento_comunidad_v2 guarda solo si el evento sigue como se abrio,
 * con las funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts). PGlite tiene una sola
 * conexion: que se compara con la llave tomada se fija en la definicion. Lo que valida y avisa al guardar es de
 * editar_evento_comunidad: test-comunidades-eventos-editar-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-eventos-dos-organizadores-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConEventosAlCerrar, crearBaseConOrganizadores, darRol, esperaError, extraerFuncion,
  MIGRACION_EVENTOS_DOS_ORGANIZADORES as MIGRACION, nuevaComunidad, nuevoMiembro, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, bloque, conOtraLinea, definicion, escapar, foto, md5DelCuerpo, revertir, sinComentarios, sinDejarHuella,
  sola } from "./lib/probar-migracion";

const REVERSION = "docs/rollback/20261227001100_comunidades_eventos_dos_organizadores_rollback.sql";
const MODERACION = "supabase/migrations/20260912220000_comunidades_moderacion.sql";
const DATOS = "uuid, text, timestamptz, text, text, timestamptz, text, double precision, double precision, text, integer";
const DE_SIEMPRE = `public.editar_evento_comunidad(${DATOS})`;
const NUEVA = `public.editar_evento_comunidad_v2(${DATOS}, jsonb)`;

const CAMBIO = /^Alguien mas cambio este evento mientras lo editabas\.$/;
const CANCELADO = /^Ese evento esta cancelado\.$/;
const EVENTO_NO_DISPONIBLE = /^Ese evento no esta disponible\.$/;
const COMUNIDAD_NO_DISPONIBLE = /^Esa comunidad no esta disponible\.$/;
const SOLO_MANDO = /^Solo quien administra la comunidad puede hacer esto\.$/;
const SIN_SESION = /^Necesitas iniciar sesion\.$/;
const TITULO = /^El titulo debe tener entre 3 y 120 caracteres\.$/;

/** Lo que llena el formulario, con los nombres de la base. Las fechas, en texto: con sus microsegundos. */
interface Campos {
  titulo: string; descripcion: string; inicia_at: string; termina_at: string | null; lugar_nombre: string;
  lugar_direccion: string | null; lugar_lat: number | null; lugar_lng: number | null; foto_path: string | null;
  cupo: number | null;
}
interface Editado { aviso_cambio: boolean; post_id: string | null }

let db: PGlite;
before(async () => {
  db = await crearBaseConOrganizadores();
  // La RPC con la que el panel oculta y restaura una publicacion: la unica via de la app.
  const moderacion = extraerFuncion(await readFile(MODERACION, "utf8"), "public.moderate_set_content_hidden");
  assert.ok(moderacion !== null, `no encontre moderate_set_content_hidden en ${MODERACION}`);
  await db.exec(moderacion);
});
after(async () => { await db?.close(); });

// --- Ayudantes de esta prueba ----------------------------------------------------------

const como = <T>(u: string | null, sql: string, params: unknown[], base = db) =>
  comoUsuario(base, u, async () => (await base.query<T>(sql, params)).rows);
const fila = async <T>(sql: string, params: unknown[] = [], base = db): Promise<T> =>
  sola((await base.query<T>(sql, params)).rows);

/** Lee el evento con `de` y se queda con sus diez datos, en el JSON de la base. */
async function leer(u: string, evento: string, de: string, base: PGlite): Promise<Campos> {
  const { d } = sola(await como<{ d: Campos }>(u, `select to_jsonb(d) as d from ${de} d where d.id = $1`, [evento], base));
  const { titulo, descripcion, inicia_at, termina_at, lugar_nombre, lugar_direccion, lugar_lat, lugar_lng, foto_path, cupo } = d;
  return { titulo, descripcion, inicia_at, termina_at, lugar_nombre, lugar_direccion, lugar_lat, lugar_lng, foto_path, cupo };
}
/** El evento al abrir el formulario: sale de la lista de Administrar. */
const abrir = (u: string, evento: string, base = db) =>
  leer(u, evento, "public.eventos_de_comunidad((select community_id from public.detalle_evento($1)))", base);
/** El evento como quedo, para quien no pudo guardar. */
const comoQuedo = (u: string, evento: string) => leer(u, evento, "public.detalle_evento($1)", db);

const POR_NOMBRE = `p_event_id => $1, p_titulo => $2, p_descripcion => $3, p_inicia_at => $4::timestamptz,
  p_termina_at => $5::timestamptz, p_lugar_nombre => $6, p_lugar_direccion => $7, p_lugar_lat => $8, p_lugar_lng => $9,
  p_foto_path => $10, p_cupo => $11`;
const enOrden = (evento: string, c: Campos): unknown[] => [evento, c.titulo, c.descripcion, c.inicia_at, c.termina_at,
  c.lugar_nombre, c.lugar_direccion, c.lugar_lat, c.lugar_lng, c.foto_path, c.cupo];
/** Guarda `c` con editar_evento_comunidad_v2, diciendo como estaba el evento al abrirlo. */
const guardar = async (u: string | null, evento: string, c: Campos, abierto: Campos, base = db): Promise<Editado> =>
  sola(await como<{ r: Editado }>(u, `select public.editar_evento_comunidad_v2(${POR_NOMBRE}, p_abierto => $12::jsonb) as r`,
    [...enOrden(evento, c), JSON.stringify(abierto)], base)).r;
/** Guarda `c` sin decirlo. */
const guardarSinVersion = async (u: string, evento: string, c: Campos, fn: string): Promise<Editado> =>
  sola(await como<{ r: Editado }>(u, `select public.${fn}(${POR_NOMBRE}) as r`, enOrden(evento, c))).r;

const asistir = (u: string, evento: string) =>
  como(u, "select public.alternar_asistencia_evento($1, true)", [evento]);
const cancelar = (u: string, evento: string) => como(u, "select public.cancelar_evento_comunidad($1)", [evento]);
const dentroDe = async (intervalo: string): Promise<string> =>
  (await fila<{ t: string }>("select to_jsonb(now() + $1::interval) #>> '{}' as t", [intervalo])).t;

/** El evento entero, el texto de su hilo y todos los avisos: lo que no se mueve cuando no se guarda. */
const todo = (evento: string) => fila(
  `select to_jsonb(e) as evento, (select p.cuerpo from public.community_posts p where p.id = e.post_id) as hilo,
          (select coalesce(jsonb_agg(to_jsonb(n) order by n.id), '[]') from public.notifications n) as avisos
     from public.community_events e where e.id = $1`, [evento]);
/** A quien le llego el aviso de cambio de este evento, y que decia. */
const avisosDeCambio = (evento: string) => db.query<{ user_id: string; mensaje: string }>(
  `select user_id, mensaje from public.notifications
    where tipo = 'comunidad_evento' and data->>'event_id' = $1::uuid::text and data->>'accion' = 'cambio'`,
  [evento]).then((r) => r.rows);

/** Una comunidad con su owner, un moderador y una vecina que va al evento, dentro de 3 dias. */
async function escenario() {
  const [owner, moderador, vecina] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, owner);
  await nuevoMiembro(db, comunidad, moderador, "moderator");
  await nuevoMiembro(db, comunidad, vecina);
  const { r } = sola(await como<{ r: { event_id: string; post_id: string } }>(owner,
    `select public.crear_evento_comunidad($1, 'Limpieza del parque', now() + interval '3 days', 'Parque del barrio',
       'Traer guantes', now() + interval '3 days 2 hours', 'Calle 3 Sur 10', 19.04, -98.2, $2, 50) as r`,
    [comunidad, `${comunidad}/${owner}/a.webp`]));
  await asistir(vecina, r.event_id);
  return { owner, moderador, vecina, comunidad, evento: r.event_id, hilo: r.post_id };
}

// --- Dos a la vez ------------------------------------------------------------------------

test("dos ediciones cruzadas: la segunda no guarda nada; sabiendo como quedo, si", async () => {
  const { owner, moderador, vecina, evento, hilo } = await escenario();
  const [unaPantalla, otraPantalla] = [await abrir(moderador, evento), await abrir(owner, evento)];

  assert.deepEqual(await guardar(moderador, evento, { ...unaPantalla, lugar_nombre: "Kiosko norte" }, unaPantalla),
    { aviso_cambio: true, post_id: hilo });
  const antes = await todo(evento);
  const mio = { ...otraPantalla, titulo: "Limpieza de domingo", inicia_at: await dentroDe("4 days"),
    termina_at: await dentroDe("4 days 2 hours") };
  await esperaError(guardar(owner, evento, mio, otraPantalla), CAMBIO, "PT409");
  assert.deepEqual(await todo(evento), antes);

  // «Guardar lo mio de todos modos» va con lo que hay ahora: reemplaza todo, tambien lo que puso la otra persona.
  const ahora = await comoQuedo(owner, evento);
  assert.equal(ahora.lugar_nombre, "Kiosko norte");
  assert.deepEqual(await guardar(owner, evento, mio, ahora), { aviso_cambio: false, post_id: hilo });
  assert.deepEqual(await abrir(owner, evento), mio);

  // Cambiaron el lugar y despues la fecha: a quien va le llego un solo aviso, el primero.
  const avisos = await avisosDeCambio(evento);
  assert.deepEqual(avisos.map((a) => a.user_id), [vecina]);
  assert.match(sola(avisos).mensaje, / en Kiosko norte$/);

  // Y si vuelve a cambiar entre lo que se vio y lo que se guarda, se vuelve a decir.
  await esperaError(guardar(owner, evento, { ...mio, cupo: 80 }, ahora), CAMBIO, "PT409");
});

test("si nadie lo toco, se guarda y avisa como siempre", async () => {
  const { owner, vecina, evento, hilo } = await escenario();
  const abierto = await abrir(owner, evento);
  assert.deepEqual(await guardar(owner, evento, { ...abierto, descripcion: "  Traer guantes y agua " }, abierto),
    { aviso_cambio: false, post_id: hilo });
  const despues = await abrir(owner, evento);
  assert.deepEqual(despues, { ...abierto, descripcion: "Traer guantes y agua" });

  assert.deepEqual(await guardar(owner, evento, { ...despues, lugar_nombre: "Kiosko sur" }, despues),
    { aviso_cambio: true, post_id: hilo });
  assert.deepEqual((await avisosDeCambio(evento)).map((a) => a.user_id), [vecina]);
  // Lo que revisa al guardar sigue siendo de editar_evento_comunidad.
  const ultimo = await abrir(owner, evento);
  await esperaError(guardar(owner, evento, { ...ultimo, titulo: "ab" }, ultimo), TITULO, "22023");
});

test("la misma persona en dos pestanas: la segunda tampoco pisa a la primera", async () => {
  const { owner, evento, hilo } = await escenario();
  const pestanas = await abrir(owner, evento);
  await guardar(owner, evento, { ...pestanas, titulo: "Limpieza y convivencia" }, pestanas);
  await esperaError(guardar(owner, evento, { ...pestanas, cupo: 80 }, pestanas), CAMBIO, "PT409");
  assert.deepEqual(await abrir(owner, evento), { ...pestanas, titulo: "Limpieza y convivencia" });

  // Mandar lo mismo que ya quedo no es un choque: es el segundo intento de un guardado que no alcanzo a contestar.
  assert.deepEqual(await guardar(owner, evento, { ...pestanas, titulo: " Limpieza y convivencia  " }, pestanas),
    { aviso_cambio: false, post_id: hilo });
  assert.deepEqual(await avisosDeCambio(evento), []);
});

// --- Que cuenta como un cambio --------------------------------------------------------------

test("cuenta cualquiera de los datos del formulario, y las fechas hasta el microsegundo", async () => {
  const { owner, moderador, comunidad, evento } = await escenario();
  const cambios: Partial<Campos>[] = [{ titulo: "Limpieza de domingo" }, { descripcion: "" },
    { inicia_at: await dentroDe("2 days 23 hours") }, { termina_at: null }, { termina_at: await dentroDe("3 days 3 hours") },
    { lugar_nombre: "Kiosko norte" }, { lugar_direccion: null }, { lugar_lat: 19.05 }, { lugar_lng: -98.21 },
    { lugar_lat: null, lugar_lng: null }, { foto_path: `${comunidad}/${moderador}/b.webp` }, { foto_path: null },
    { cupo: 60 }, { cupo: null }];
  for (const cambio of cambios) {
    const abierto = await abrir(owner, evento);
    await guardar(moderador, evento, { ...abierto, ...cambio }, abierto);
    const mio = { ...abierto, titulo: "Lo mio", descripcion: "Lo mio" };
    await esperaError(guardar(owner, evento, mio, abierto), CAMBIO, "PT409");
    assert.deepEqual(await abrir(owner, evento), { ...abierto, ...cambio }, JSON.stringify(cambio));
  }

  const abierto = await abrir(owner, evento);
  await db.query("update public.community_events set inicia_at = inicia_at + interval '1 microsecond' where id = $1", [evento]);
  await esperaError(guardar(owner, evento, { ...abierto, cupo: 70 }, abierto), CAMBIO, "PT409");
});

test("que alguien se apunte, o que el hilo ya no este, no cuenta", async () => {
  const { owner, moderador, comunidad, evento, hilo } = await escenario();
  const abierto = await abrir(moderador, evento);
  const otro = await nuevoPerfil(db);
  await nuevoMiembro(db, comunidad, otro);
  await asistir(otro, evento);
  await como(owner, "select public.eliminar_publicacion_comunidad($1)", [hilo]);
  await db.query("update public.community_events set updated_at = now() + interval '1 minute' where id = $1", [evento]);
  assert.equal((await guardar(moderador, evento, { ...abierto, cupo: 80 }, abierto)).aviso_cambio, false);
  assert.deepEqual(await abrir(moderador, evento), { ...abierto, cupo: 80 });
});

// --- Lo que ya no se puede editar, y quien no puede -------------------------------------------

test("cancelado mientras se edita: se dice que esta cancelado y no se guarda, haya cambiado antes o no", async () => {
  for (const cambioAntes of [false, true]) {
    const { owner, moderador, evento } = await escenario();
    const abierto = await abrir(owner, evento);
    if (cambioAntes) await guardar(moderador, evento, { ...abierto, lugar_nombre: "Kiosko norte" }, abierto);
    await cancelar(moderador, evento);
    const antes = await todo(evento);
    await esperaError(guardar(owner, evento, { ...abierto, titulo: "Lo mio" }, abierto), CANCELADO, "22023");
    assert.deepEqual(await todo(evento), antes);
  }
});

test("a quien no lo puede editar se le contesta lo de siempre, no que el evento cambio", async () => {
  const { owner, moderador, vecina, comunidad, evento, hilo } = await escenario();
  const abierto = await abrir(owner, evento);
  await guardar(moderador, evento, { ...abierto, lugar_nombre: "Kiosko norte" }, abierto);
  const antes = await todo(evento);
  const intento = (u: string | null) => guardar(u, evento, { ...abierto, titulo: "Lo mio" }, abierto);
  await esperaError(intento(null), SIN_SESION, "42501");
  for (const u of [vecina, await nuevoPerfil(db)]) await esperaError(intento(u), SOLO_MANDO, "42501");

  // Dejo de ser moderador con el formulario abierto.
  await como(owner, "select public.quitar_moderador_comunidad($1, $2)", [comunidad, moderador]);
  await esperaError(intento(moderador), SOLO_MANDO, "42501");
  assert.deepEqual(await fila("select to_jsonb(e) as evento from public.community_events e where id = $1", [evento]),
    { evento: (antes as { evento: unknown }).evento });

  // Lo oculto moderacion, o se elimino la comunidad.
  const equipo = await nuevoPerfil(db);
  await darRol(db, equipo, "moderator");
  await como(equipo, "select public.moderate_set_content_hidden('community_post', $1, true)", [hilo]);
  await esperaError(intento(owner), EVENTO_NO_DISPONIBLE, "P0002");
  await como(equipo, "select public.moderate_set_content_hidden('community_post', $1, false)", [hilo]);
  await esperaError(intento(owner), CAMBIO, "PT409");
  await db.query("update public.communities set archived_at = now() where id = $1", [comunidad]);
  await esperaError(intento(owner), COMUNIDAD_NO_DISPONIBLE, "P0002");
});

// --- Sin version --------------------------------------------------------------------------------

test("sin decir como estaba se guarda sin comparar: la web que no lo manda sigue igual", async () => {
  for (const fn of ["editar_evento_comunidad", "editar_evento_comunidad_v2"]) {
    const { owner, moderador, vecina, evento, hilo } = await escenario();
    const abierto = await abrir(owner, evento);
    assert.deepEqual(await guardarSinVersion(moderador, evento, { ...abierto, lugar_nombre: "Kiosko norte" }, fn),
      { aviso_cambio: true, post_id: hilo }, fn);
    const mio = { ...abierto, titulo: "Limpieza de domingo" };
    assert.deepEqual(await guardarSinVersion(owner, evento, mio, fn), { aviso_cambio: false, post_id: hilo }, fn);
    assert.deepEqual(await abrir(owner, evento), mio, fn);
    assert.deepEqual((await avisosDeCambio(evento)).map((a) => a.user_id), [vecina], fn);
  }
});

// --- La definicion y los permisos ------------------------------------------------------------------

test("compara con la llave de mando ya tomada, y despues guarda", async () => {
  const def = await definicion(db, NUEVA);
  assert.equal(def.match(/pg_advisory_xact_lock/g)?.length, 1);
  const [llave, comparar, guardarlo] = [def.search(/hashtextextended\(\s*'comunidad:mando:'/), def.search(/jsonb_to_record\(/),
    def.search(/RETURN public\.editar_evento_comunidad\(/)];
  assert.ok(llave >= 0 && llave < comparar && comparar < guardarlo, "llave, comparar y guardar, en ese orden");
  // La llave va en su propia instruccion: en la misma que compara, se compararia con lo que habia antes de esperarla.
  assert.match(def.slice(llave, comparar), /;/);
  // Es la llave con la que se edita, para que valga hasta que se guarda.
  assert.match(await definicion(db, DE_SIEMPRE), /hashtextextended\(\s*'comunidad:mando:'/);
});

test("permisos: solo con sesion, y sin permisos prestados", async () => {
  const puede = async (rol: string) =>
    (await fila<{ p: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as p", [rol, NUEVA])).p;
  assert.deepEqual([await puede("authenticated"), await puede("anon"), await puede("public")], [true, false, false]);
  assert.deepEqual(await fila(`select prosecdef as definer, provolatile::text as volatilidad, proconfig as config
    from pg_proc where oid = $1::regprocedure`, [NUEVA]), { definer: false, volatilidad: "v", config: ['search_path=""'] });

  // La migracion lo comprueba al aplicarse.
  const verifica = await bloque(MIGRACION, "verifica");
  await db.exec(verifica);
  for (const cambio of [`grant execute on function ${NUEVA} to anon`, `revoke execute on function ${NUEVA} from authenticated`]) {
    await sinDejarHuella(db, async () => {
      await db.exec(cambio);
      await esperaError(db.exec(verifica), /^eventos: permisos inesperados en public\.editar_evento_comunidad_v2\(/);
    });
  }
});

// --- La migracion -------------------------------------------------------------------------------------

const esSuya = (linea: string): boolean => /^(public\.)?editar_evento_comunidad_v2\(/.test(linea);

test("agrega una funcion y no cambia ninguna; otra vez, queda igual", async () => {
  const base = await crearBaseConEventosAlCerrar();
  try {
    const antes = await foto(base);
    await aplicar(base, MIGRACION);
    const despues = await foto(base);
    assert.deepEqual(despues.filter((l) => !esSuya(l)), antes);
    assert.equal(despues.filter(esSuya).length, 1);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), despues);
  } finally {
    await base.close();
  }
});

test("el freno: sobre otra editar_evento_comunidad no aplica nada y lo dice", async () => {
  const sql = await readFile(MIGRACION, "utf8");
  const freno = await bloque(MIGRACION, "freno");
  assert.match(sinComentarios(sql.slice(0, sql.indexOf(freno))), /^SET LOCAL lock_timeout = '5s';$/, "el freno va antes que todo");
  const base = await crearBaseConEventosAlCerrar();
  try {
    const original = await definicion(base, DE_SIEMPRE);
    await base.exec(conOtraLinea(original));
    const antes = await foto(base);
    await esperaError(aplicar(base, MIGRACION),
      new RegExp(`el cuerpo vivo de ${escapar(DE_SIEMPRE)} no es el revisado \\(md5 ${await md5DelCuerpo(base, DE_SIEMPRE)}\\)`));
    assert.deepEqual(await foto(base), antes);
    await sinDejarHuella(base, async () => {
      await base.exec(`drop function ${DE_SIEMPRE}`);
      await esperaError(base.exec(sql), /no es el revisado/);
    });
    // El mismo cuerpo guardado con saltos \r\n es el que espera.
    await base.exec(original.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n"));
    await aplicar(base, MIGRACION);
  } finally {
    await base.close();
  }
});

test("la reversion quita la funcion y nada mas; se puede volver a aplicar", async () => {
  const base = await crearBaseConEventosAlCerrar();
  try {
    await base.exec(`create schema supabase_migrations;
      create table supabase_migrations.schema_migrations (version text primary key);
      insert into supabase_migrations.schema_migrations values ('20261223190000'), ('20261227001100');`);
    const antes = await foto(base);
    await aplicar(base, MIGRACION);
    const conMigracion = await foto(base);
    const owner = await nuevoPerfil(base);
    const comunidad = await nuevaComunidad(base, owner);
    const { id } = await fila<{ id: string }>(`insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre)
      values ($1, 'Bazar', now() + interval '3 days', 'Parque del barrio') returning id`, [comunidad], base);
    const abierto = await abrir(owner, id, base);
    await guardar(owner, id, { ...abierto, cupo: 20 }, abierto, base);
    const evento = () => fila("select to_jsonb(e) as e from public.community_events e", [], base);
    const guardado = await evento();

    await revertir(base, REVERSION);
    assert.deepEqual(await foto(base), antes);
    assert.deepEqual(await evento(), guardado);
    assert.deepEqual((await base.query("select version from supabase_migrations.schema_migrations")).rows,
      [{ version: "20261223190000" }]);
    await aplicar(base, MIGRACION);
    assert.deepEqual(await foto(base), conMigracion);
  } finally {
    await base.close();
  }
});
