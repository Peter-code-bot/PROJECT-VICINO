/**
 * Migracion de organizadores (20261207100000): la vista previa de un enlace de invitacion
 * (vista_invitacion_comunidad, seccion 2.5) y la marca de moderacion del evento que la vista respeta
 * (community_events.oculto_por_moderacion y el trigger evento_sigue_moderacion_del_hilo, seccion 1.14),
 * con las funciones REALES de comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts).
 * Los eventos y la verificacion del organizador se escriben directo en las tablas: sus RPC llegan en las
 * Tareas 4 y 7. El hilo se oculta y se restaura con moderate_set_content_hidden, la RPC del panel de
 * moderacion, cargada de su migracion. Crear, revocar, listar y canjear enlaces:
 * test-comunidades-invitaciones-sql.ts.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-invitaciones-vista-sql.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { comoUsuario, crearBaseConOrganizadores, darRol, esperaError, extraerFuncion, nuevaComunidad,
  nuevoPerfil } from "./lib/pglite-comunidades";

/** Tupla de `N` ids, para `const [owner, vecino] = await perfiles(2)`. */
type Ids<N extends number, T extends string[] = []> = T["length"] extends N ? T : Ids<N, [...T, string]>;
interface EnlaceCreado { invite_id: string; token: string; expira_at: string }
interface OpcionesEvento { cancelado?: boolean; postId?: string }
/** Una fila de vista_invitacion_comunidad. */
interface FilaVista {
  estado: string; nombre: string | null; foto_path: string | null; categoria_id: string | null;
  es_privada: boolean | null; miembros_count: number | null; organizador_id: string | null;
  organizador_nombre: string | null; evento_titulo: string | null; evento_inicia_at: Date | null;
  evento_lugar: string | null;
}

/** Lo que la vista previa dice, ademas del estado, solo de un enlace vigente. */
const DETALLE = ["nombre", "foto_path", "categoria_id", "es_privada", "miembros_count", "organizador_id",
  "organizador_nombre", "evento_titulo", "evento_inicia_at", "evento_lugar"] as const;
const SIN_DETALLE = Object.fromEntries(DETALLE.map((campo) => [campo, null]));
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

/** El valor de una RPC de un solo valor, como esa persona: `select public.<fn>($1, ...) as r`. */
async function rpc<T>(userId: string, fn: string, args: unknown[]): Promise<T> {
  const marcas = args.map((_, i) => `$${i + 1}`).join(", ");
  return sola((await como<{ r: T }>(userId, `select public.${fn}(${marcas}) as r`, args)).rows).r;
}
/** La unica fila de una consulta como postgres (sin RLS). */
const fila = async <T>(sql: string, params: unknown[] = []): Promise<T> => sola((await db.query<T>(sql, params)).rows);

/** true si `instante` cae a menos de 2 minutos de now() + `desdeAhora`. */
async function cerca(instante: string | Date, desdeAhora: string): Promise<boolean> {
  const sql = "select abs(extract(epoch from ($1::timestamptz - (now() + $2::interval)))) < 120 as ok";
  return (await fila<{ ok: boolean }>(sql, [instante, desdeAhora])).ok;
}

/** crear_invitacion_comunidad: sin tope, con los valores por omision; con tope, 30 dias y entrada directa. */
const crearEnlace = (u: string, comunidad: string, o: { maxUsos?: number } = {}) =>
  o.maxUsos === undefined
    ? rpc<EnlaceCreado>(u, "crear_invitacion_comunidad", [comunidad])
    : rpc<EnlaceCreado>(u, "crear_invitacion_comunidad", [comunidad, 30, o.maxUsos, true]);
const canjear = (u: string, token: string) => rpc<unknown>(u, "canjear_invitacion_comunidad", [token]);
const revocar = (u: string, inviteId: string) => rpc<unknown>(u, "revocar_invitacion_comunidad", [inviteId]);
/** El enlace caduca sin esperar: su expira_at queda en el pasado. */
const caducar = (inviteId: string) =>
  db.query("update public.community_invites set expira_at = now() - interval '1 minute' where id = $1", [inviteId]);

/** La vista previa como la pide el servidor: service_role, sin sesion. */
const vista = async (token: string | null): Promise<FilaVista[]> =>
  (await como<FilaVista>(null, "select * from public.vista_invitacion_comunidad($1)", [token], "service_role")).rows;

/** El estado de la vista previa; sin vigente, comprueba que no diga nada mas. */
async function estadoDeVista(token: string): Promise<string> {
  const { estado, ...resto } = sola(await vista(token));
  if (estado !== "vigente") assert.deepEqual(resto, SIN_DETALLE, `la vista ${estado} no debe decir mas`);
  return estado;
}
/** El titulo del evento que muestra la vista previa de un enlace vigente, o null. */
const eventoDeVista = async (token: string): Promise<string | null> => sola(await vista(token)).evento_titulo;

/** Publicacion de muro insertada directo, para ser el hilo de un evento. */
const PUBLICACION = `insert into public.community_posts (community_id, author_id, cuerpo)
  values ($1, $2, 'Hilo del evento') returning id`;
const nuevaPublicacion = async (comunidad: string, autor: string) =>
  (await fila<{ id: string }>(PUBLICACION, [comunidad, autor])).id;

/** Evento insertado directo; devuelve su id. `inicia` es un intervalo desde now(); sin hora de fin. */
const nuevoEvento = async (comunidad: string, titulo: string, inicia: string, o: OpcionesEvento = {}) =>
  (await fila<{ id: string }>(
    `insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre, post_id, cancelado_at)
     values ($1, $2, now() + $3::interval, 'Parque del barrio', $4, case when $5::boolean then now() end)
     returning id`,
    [comunidad, titulo, inicia, o.postId ?? null, o.cancelado ?? false],
  )).id;

/** Oculta (true) o restaura (false) una publicacion como el panel: moderate_set_content_hidden. */
const moderar = (moderador: string, publicacion: string, ocultar: boolean) =>
  como(moderador, "select public.moderate_set_content_hidden('community_post', $1, $2)", [publicacion, ocultar]);
/** La marca de moderacion de un evento y su hilo, como postgres. */
const marcaDe = (evento: string) =>
  fila<{ oculto: boolean; post_id: string | null }>(
    "select oculto_por_moderacion as oculto, post_id from public.community_events where id = $1", [evento]);

/** Comunidad publica de un owner, con un enlace vigente y un moderador global de VICINO. */
async function escenario() {
  const [owner, moderador] = await perfiles(2);
  await darRol(db, moderador, "moderator");
  const comunidad = await nuevaComunidad(db, owner);
  const { token } = await crearEnlace(owner, comunidad);
  return { owner, moderador, comunidad, token };
}

// --- Pruebas del plan (Tarea 3, paso 1) ---------------------------------------

test("vista previa solo para service_role", async () => {
  const [owner, vecino] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  const enlace = await crearEnlace(owner, comunidad);
  const sql = "select * from public.vista_invitacion_comunidad($1)";

  await esperaError(como(null, sql, [enlace.token], "anon"), /permission denied/, "42501");
  await esperaError(como(vecino, sql, [enlace.token]), /permission denied/, "42501");

  // service_role: vigente, con lo que pinta la pagina.
  const { nombre } = await fila<{ nombre: string }>("select nombre from public.communities where id = $1", [comunidad]);
  assert.deepEqual(sola(await vista(enlace.token)), {
    ...SIN_DETALLE, estado: "vigente", nombre, categoria_id: "otros", es_privada: false, miembros_count: 1,
  });

  // Token desconocido o con otra forma: cero filas.
  for (const token of ["0".repeat(64), enlace.token.toUpperCase(), enlace.token.slice(1), "", null]) {
    assert.deepEqual(await vista(token), []);
  }

  // Los estados, en el orden de canjear: no disponible, revocada, caducada,
  // agotada. Sin vigente, la vista no dice nada mas.
  const usado = await crearEnlace(owner, comunidad, { maxUsos: 1 });
  await canjear(vecino, usado.token);
  assert.equal(await estadoDeVista(usado.token), "agotada");
  await caducar(usado.invite_id);
  assert.equal(await estadoDeVista(usado.token), "caducada");
  await revocar(owner, usado.invite_id);
  assert.equal(await estadoDeVista(usado.token), "revocada");
  await db.query("update public.communities set is_hidden = true where id = $1", [comunidad]);
  assert.equal(await estadoDeVista(usado.token), "no_disponible");
  assert.equal(await estadoDeVista(enlace.token), "no_disponible");

  const archivada = await nuevaComunidad(db, owner);
  const deArchivada = await crearEnlace(owner, archivada);
  await db.query("update public.communities set archived_at = now() where id = $1", [archivada]);
  assert.equal(await estadoDeVista(deArchivada.token), "no_disponible");
});

test("la vista previa solo muestra el evento si la comunidad es publica", async () => {
  const owner = await nuevoPerfil(db);
  const publica = await nuevaComunidad(db, owner);
  const privada = await nuevaComunidad(db, owner, { privada: true });
  const dePublica = await crearEnlace(owner, publica);
  const dePrivada = await crearEnlace(owner, privada);
  await nuevoEvento(publica, "Limpieza del parque", "2 days");
  await nuevoEvento(privada, "Reunion de vecinos", "2 days");

  const { estado, evento_titulo, evento_lugar, evento_inicia_at } = sola(await vista(dePublica.token));
  assert.deepEqual([estado, evento_titulo, evento_lugar], ["vigente", "Limpieza del parque", "Parque del barrio"]);
  assert.ok(evento_inicia_at instanceof Date && (await cerca(evento_inicia_at, "2 days")));
  // En la privada el resto si sale (quien tiene el enlace ya fue invitado), el evento no.
  const enPrivada = sola(await vista(dePrivada.token));
  assert.deepEqual([enPrivada.estado, enPrivada.es_privada, Boolean(enPrivada.nombre)], ["vigente", true, true]);
  assert.deepEqual([enPrivada.evento_titulo, enPrivada.evento_inicia_at, enPrivada.evento_lugar], [null, null, null]);
  // Con el enlace revocado, ni el evento.
  await revocar(owner, dePublica.invite_id);
  assert.equal(await estadoDeVista(dePublica.token), "revocada");
});

// --- El organizador (D5) -----------------------------------------------------

test("la vista previa dice el organizador solo con la regla de D5", async () => {
  const owner = await nuevoPerfil(db, { nombre: "Organizadora del barrio" });
  const [admin, otroDueno] = await perfiles(2);
  const comunidad = await nuevaComunidad(db, owner);
  const enlace = await crearEnlace(owner, comunidad);
  const organizador = async (): Promise<[string | null, string | null]> => {
    const f = sola(await vista(enlace.token));
    return [f.organizador_id, f.organizador_nombre];
  };

  // Sin verificar, no se dice quien la fundo.
  assert.deepEqual(await organizador(), [null, null]);

  // Verificada con el dueno de ese momento (lo que hara la Tarea 7).
  const verificar = `update public.communities set organizador_id = owner_id, organizador_verificado_at = now(),
    organizador_verificado_por = $2 where id = $1`;
  await db.query(verificar, [comunidad, admin]);
  assert.deepEqual(await organizador(), [owner, "Organizadora del barrio"]);

  // Con tienda, el nombre visible es el del negocio (profile_public_name).
  const tienda = `update public.profiles set es_vendedor = true, seller_type = 'business',
    nombre_negocio = 'Tienda de la esquina' where id = $1`;
  await db.query(tienda, [owner]);
  assert.deepEqual(await organizador(), [owner, "Tienda de la esquina"]);

  // Perfil oculto: se apaga.
  await db.query("update public.profiles set is_hidden = true where id = $1", [owner]);
  assert.deepEqual(await organizador(), [null, null]);
  await db.query("update public.profiles set is_hidden = false where id = $1", [owner]);
  assert.deepEqual(await organizador(), [owner, "Tienda de la esquina"]);

  // El mando cambia de manos: se apaga hasta que un admin verifique otra vez.
  await db.query("update public.communities set owner_id = $2 where id = $1", [comunidad, otroDueno]);
  assert.deepEqual(await organizador(), [null, null]);
});

// --- El evento y la moderacion de su hilo (D3) ---------------------------------

test("ocultar el hilo de un evento lo baja de la vista previa", async () => {
  const { owner, moderador, comunidad, token } = await escenario();
  const hilo = await nuevaPublicacion(comunidad, owner);
  const feria = await nuevoEvento(comunidad, "Feria del barrio", "2 hours", { postId: hilo });
  const lejano = await nuevoEvento(comunidad, "Evento mas lejano", "3 days");
  assert.equal(await eventoDeVista(token), "Feria del barrio");

  // Un moderador global de VICINO oculta el hilo desde el panel: la vista pasa al siguiente.
  await moderar(moderador, hilo, true);
  assert.equal(await eventoDeVista(token), "Evento mas lejano");
  assert.deepEqual(await marcaDe(feria), { oculto: true, post_id: hilo });
  // Ocultar una publicacion que no es hilo de ningun evento no marca nada.
  await moderar(moderador, await nuevaPublicacion(comunidad, owner), true);
  assert.deepEqual(await marcaDe(lejano), { oculto: false, post_id: null });
  assert.equal(await eventoDeVista(token), "Evento mas lejano");
});

test("ocultar el hilo y despues borrarlo no devuelve el evento", async () => {
  const { owner, moderador, comunidad, token } = await escenario();
  const hilo = await nuevaPublicacion(comunidad, owner);
  const feria = await nuevoEvento(comunidad, "Feria del barrio", "2 hours", { postId: hilo });
  await moderar(moderador, hilo, true);

  // Su autora borra el hilo oculto con la RPC de siempre: la FK deja post_id en NULL y la marca se queda.
  assert.deepEqual(await rpc(owner, "eliminar_publicacion_comunidad", [hilo]), { borrado: true });
  assert.equal(await eventoDeVista(token), null);
  assert.deepEqual(await marcaDe(feria), { oculto: true, post_id: null });

  // Borrar un hilo que nadie oculto no baja su evento: se queda sin hilo (D3).
  const otroHilo = await nuevaPublicacion(comunidad, owner);
  const limpieza = await nuevoEvento(comunidad, "Limpieza del parque", "3 hours", { postId: otroHilo });
  assert.deepEqual(await rpc(owner, "eliminar_publicacion_comunidad", [otroHilo]), { borrado: true });
  assert.deepEqual(await marcaDe(limpieza), { oculto: false, post_id: null });
  assert.equal(await eventoDeVista(token), "Limpieza del parque");
});

test("restaurar el hilo devuelve el evento", async () => {
  const { owner, moderador, comunidad, token } = await escenario();
  const hilo = await nuevaPublicacion(comunidad, owner);
  const feria = await nuevoEvento(comunidad, "Feria del barrio", "2 hours", { postId: hilo });

  await moderar(moderador, hilo, true);
  await moderar(moderador, hilo, true); // otro reporte que la vuelve a ocultar no cambia nada
  assert.equal(await eventoDeVista(token), null);
  await moderar(moderador, hilo, false);
  assert.deepEqual(await marcaDe(feria), { oculto: false, post_id: hilo });
  assert.equal(await eventoDeVista(token), "Feria del barrio");
});

test("la vista previa nunca muestra un evento cancelado ni uno que ya termino", async () => {
  const { owner, comunidad, token } = await escenario();
  // Sin hora de fin, un evento termina 4 h despues de empezar: este termino hace una hora.
  await nuevoEvento(comunidad, "Evento pasado", "-5 hours");
  await nuevoEvento(comunidad, "Evento cancelado", "1 hour", { cancelado: true });
  assert.equal(await eventoDeVista(token), null);
  // El proximo que no esta cancelado, aunque haya uno cancelado antes.
  await nuevoEvento(comunidad, "Feria del barrio", "3 days");
  assert.equal(await eventoDeVista(token), "Feria del barrio");
  // Uno que empezo hace una hora sin hora de fin todavia cuenta.
  await nuevoEvento(comunidad, "Evento en curso", "-1 hour");
  assert.equal(await eventoDeVista(token), "Evento en curso");
  // Cancelado nunca sale, aunque empiece antes y su hilo este a la vista.
  const hilo = await nuevaPublicacion(comunidad, owner);
  await nuevoEvento(comunidad, "Otro cancelado", "-2 hours", { cancelado: true, postId: hilo });
  assert.equal(await eventoDeVista(token), "Evento en curso");
});

test("el evento toma la moderacion de su hilo en un trigger BEFORE solo de UPDATE", async () => {
  const t = await fila<{ tipo: number; activo: string; def: string }>(
    `select t.tgtype::int as tipo, t.tgenabled::text as activo, pg_get_triggerdef(t.oid) as def
       from pg_trigger t
      where t.tgrelid = 'public.community_posts'::regclass and t.tgname = 'evento_sigue_moderacion_del_hilo'`,
  );
  // ROW (1) + BEFORE (2) + UPDATE (16), sin INSERT (4) ni DELETE (8): borrar el hilo no toca la marca, y al
  // ser BEFORE bloquea el evento antes de que el AFTER publicacion_cuenta bloquee communities.
  assert.equal(t.tipo, 1 + 2 + 16);
  assert.equal(t.activo, "O");
  assert.match(t.def, new RegExp(
    "BEFORE UPDATE OF is_hidden ON public\\.community_posts FOR EACH ROW " +
    "WHEN \\(\\(old\\.is_hidden IS DISTINCT FROM new\\.is_hidden\\)\\) " +
    "EXECUTE FUNCTION (public\\.)?evento_sigue_moderacion_del_hilo\\(\\)$",
  ));

  // Su funcion: SECURITY DEFINER, search_path vacio, y nadie la ejecuta.
  const firma = "public.evento_sigue_moderacion_del_hilo()";
  const f = await fila<{ definer: boolean; config: string[] | null }>(
    "select prosecdef as definer, proconfig as config from pg_proc where oid = $1::regprocedure", [firma]);
  assert.deepEqual(f, { definer: true, config: ['search_path=""'] });
  for (const rol of ["authenticated", "anon", "public"]) {
    const { p } = await fila<{ p: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as p", [rol, firma]);
    assert.equal(p, false, `${rol} ejecuta ${firma}`);
  }
});
