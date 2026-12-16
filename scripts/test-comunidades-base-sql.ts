/**
 * Migracion de organizadores, parte 1 (20261214120000): las seis tablas
 * nuevas, las columnas de organizador, los topes nuevos de comunidades_limite
 * y el veto que garantiza la base (triggers), con las funciones REALES de
 * comunidades cargadas en PGlite (scripts/lib/pglite-comunidades.ts).
 *
 * Los eventos, las asistencias y los vetos se escriben aqui directo en las
 * tablas: sus RPC llegan en las tareas siguientes. Lo que se prueba es lo que
 * la base garantiza por su cuenta, pase por la puerta que pase.
 *
 * Correr: pnpm exec tsx --test scripts/test-comunidades-base-sql.ts
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  comoUsuario,
  crearBaseConOrganizadores,
  esperaError,
  nuevaComunidad,
  nuevoMiembro,
  nuevoPerfil,
} from "./lib/pglite-comunidades";

/** Las seis tablas nuevas (D1). Lista cerrada: se interpola en el SQL. */
const TABLAS_NUEVAS = [
  "community_bans",
  "community_event_rsvps",
  "community_events",
  "community_invite_redemptions",
  "community_invites",
  "community_post_pins",
] as const;

/** Ayudantes y funciones de trigger: sin grant para ningun cliente. */
const FUNCIONES_INTERNAS = [
  "public.comunidad_evento_fin(timestamptz, timestamptz)",
  "public.comunidad_veto_bloquea_membresia()",
  "public.comunidad_veto_bloquea_solicitud()",
  "public.comunidad_evento_cuenta_asistentes()",
  "public.comunidad_salida_borra_asistencias()",
] as const;

const COLUMNAS_ORGANIZADOR = [
  "organizador_id",
  "organizador_verificado_at",
  "organizador_verificado_por",
] as const;

/** Las 20 claves que ya tenia comunidades_limite (20260916140000). */
const CLAVES_VIEJAS: Readonly<Record<string, number>> = {
  comunidades_fundadas_vivas: 3,
  comunidades_fundadas_24h: 1,
  separacion_propias_metros: 1000,
  membresias_vivas: 20,
  membresias_altas_24h: 10,
  publicaciones_24h: 10,
  comentarios_24h: 60,
  reacciones_24h: 300,
  descripciones_24h: 10,
  pagina_muro: 30,
  pagina_descubrir: 30,
  radio_descubrir_metros: 5000,
  solicitudes_union_24h: 10,
  moderadores_por_comunidad: 5,
  centros_24h: 2,
  centro_radio_metros: 1000,
  pagina_solicitudes: 30,
  moderadores_24h: 10,
  imagenes_por_publicacion: 4,
  ruta_imagen_caracteres: 512,
};

/** Las 6 claves nuevas (D9). */
const CLAVES_NUEVAS: Readonly<Record<string, number>> = {
  invitaciones_vigentes: 10,
  invitaciones_24h: 20,
  eventos_24h: 5,
  eventos_proximos: 30,
  fijadas: 3,
  aviso_cambio_minutos: 60,
};

/** El mensaje del veto: el mismo texto y codigo que el del bloqueo. */
const VETO = /^No puedes unirte a esa comunidad\.$/;

const ROLES_CLIENTE = ["anon", "authenticated"] as const;

let db: PGlite;

before(async () => {
  db = await crearBaseConOrganizadores();
});

after(async () => {
  await db?.close();
});

// ---------------------------------------------------------------------------
// Ayudantes de esta prueba
// ---------------------------------------------------------------------------

/** La unica fila de un resultado. */
function sola<T>(rows: T[]): T {
  assert.equal(rows.length, 1, "se esperaba exactamente una fila");
  return rows[0] as T;
}

/** Un numero de una consulta de una sola fila y una sola columna `n`. */
async function numero(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await db.query<{ n: number }>(sql, params);
  return sola(rows).n;
}

/** Veto directo, como lo dejara expulsar_miembro_comunidad (Tarea 8). */
async function vetar(comunidad: string, userId: string, por: string): Promise<void> {
  await db.query(
    "insert into public.community_bans (community_id, user_id, vetado_por) values ($1, $2, $3)",
    [comunidad, userId, por],
  );
}

/** Evento insertado directo. `inicia` es un intervalo desde now(); sin hora de fin. */
async function nuevoEvento(comunidad: string, inicia: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.community_events (community_id, titulo, inicia_at, lugar_nombre)
     values ($1, 'Limpieza del parque', now() + $2::interval, 'Parque del barrio')
     returning id`,
    [comunidad, inicia],
  );
  return sola(rows).id;
}

/** Asistencia insertada directo. */
async function asistir(evento: string, userId: string): Promise<void> {
  await db.query("insert into public.community_event_rsvps (event_id, user_id) values ($1, $2)", [
    evento,
    userId,
  ]);
}

/** El contador del evento y las filas reales de asistencia. */
async function asistencia(evento: string): Promise<{ contador: number; filas: number }> {
  const { rows } = await db.query<{ contador: number; filas: number }>(
    `select e.asistentes_count as contador,
            (select count(*)::int from public.community_event_rsvps r where r.event_id = e.id) as filas
       from public.community_events e
      where e.id = $1`,
    [evento],
  );
  return sola(rows);
}

async function miembrosCount(comunidad: string): Promise<number> {
  return numero("select miembros_count as n from public.communities where id = $1", [comunidad]);
}

async function esMiembroActivo(comunidad: string, userId: string): Promise<boolean> {
  const { rows } = await db.query<{ activo: boolean }>(
    `select exists (select 1 from public.community_members
                     where community_id = $1 and user_id = $2 and left_at is null) as activo`,
    [comunidad, userId],
  );
  return sola(rows).activo;
}

/** alternar_membresia_comunidad como esa persona; devuelve soy_miembro. */
async function alternar(userId: string, comunidad: string): Promise<boolean> {
  const { rows } = await comoUsuario(db, userId, () =>
    db.query<{ r: { soy_miembro: boolean } }>("select public.alternar_membresia_comunidad($1) as r", [
      comunidad,
    ]),
  );
  return sola(rows).r.soy_miembro;
}

// ---------------------------------------------------------------------------
// Pruebas
// ---------------------------------------------------------------------------

test("ningun cliente lee ni escribe las tablas nuevas", async () => {
  // RLS activa y ninguna policy: aunque alguien conceda un privilegio por
  // descuido, la tabla no devuelve ni una fila.
  const { rows: tablas } = await db.query<{ relname: string; rls: boolean; policies: number }>(
    `select c.relname, c.relrowsecurity as rls,
            (select count(*)::int from pg_policies p
              where p.schemaname = 'public' and p.tablename = c.relname) as policies
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = any($1::text[])
      order by c.relname`,
    [TABLAS_NUEVAS],
  );
  assert.deepEqual(
    tablas.map((t) => t.relname),
    [...TABLAS_NUEVAS],
  );
  for (const t of tablas) {
    assert.equal(t.rls, true, `${t.relname} sin RLS`);
    assert.equal(t.policies, 0, `${t.relname} con policies`);
  }

  // Ni anon ni authenticated: el arnes les da por omision todo lo nuevo, como
  // Supabase, asi que esto solo pasa si la migracion lo revoca.
  const vecino = await nuevoPerfil(db);
  for (const rol of ROLES_CLIENTE) {
    const sesion = rol === "anon" ? null : vecino;
    for (const tabla of TABLAS_NUEVAS) {
      for (const sql of [
        `select * from public.${tabla} limit 1`,
        `insert into public.${tabla} default values`,
        `update public.${tabla} set created_at = now() where created_at is null`,
        `delete from public.${tabla} where created_at is null`,
      ]) {
        await comoUsuario(
          db,
          sesion,
          () => esperaError(db.query(sql), /permission denied/, "42501"),
          rol,
        );
      }
    }
  }

  // Los ayudantes internos y las funciones de trigger tampoco se ejecutan.
  for (const rol of ROLES_CLIENTE) {
    for (const funcion of FUNCIONES_INTERNAS) {
      const { rows } = await db.query<{ puede: boolean }>(
        "select has_function_privilege($1, $2, 'EXECUTE') as puede",
        [rol, funcion],
      );
      assert.equal(sola(rows).puede, false, `${rol} ejecuta ${funcion}`);
    }
  }
});

test("las columnas de organizador no se leen por REST", async () => {
  for (const rol of ROLES_CLIENTE) {
    for (const columna of COLUMNAS_ORGANIZADOR) {
      for (const privilegio of ["SELECT", "INSERT", "UPDATE"]) {
        const { rows } = await db.query<{ tiene: boolean }>(
          "select has_column_privilege($1, 'public.communities', $2, $3) as tiene",
          [rol, columna, privilegio],
        );
        assert.equal(sola(rows).tiene, false, `${rol} tiene ${privilegio} en communities.${columna}`);
      }
    }
  }

  // PostgREST corre como authenticated: pedir la columna muere con 42501.
  const vecino = await nuevoPerfil(db);
  const owner = await nuevoPerfil(db);
  await nuevaComunidad(db, owner);
  await comoUsuario(db, vecino, () =>
    esperaError(
      db.query("select id, organizador_id from public.communities limit 1"),
      /permission denied/,
      "42501",
    ),
  );
});

test("comunidades_limite conserva las 20 claves y suma las 6 nuevas", async () => {
  assert.equal(Object.keys(CLAVES_VIEJAS).length, 20);
  assert.equal(Object.keys(CLAVES_NUEVAS).length, 6);
  const esperado = { ...CLAVES_VIEJAS, ...CLAVES_NUEVAS };

  const vecino = await nuevoPerfil(db);
  const { rows } = await comoUsuario(db, vecino, () =>
    db.query<{ clave: string; valor: number }>(
      "select k as clave, public.comunidades_limite(k) as valor from unnest($1::text[]) as k",
      [Object.keys(esperado)],
    ),
  );
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.clave, r.valor])), esperado);

  await comoUsuario(db, vecino, () =>
    esperaError(db.query("select public.comunidades_limite('x')"), /limite desconocido: x/, "22023"),
  );

  // Misma firma, immutable, search_path vacio, una sola version; anon en cero.
  const { rows: meta } = await db.query<{
    args: string;
    resultado: string;
    lenguaje: string;
    volatilidad: string;
    config: string[] | null;
  }>(
    `select pg_get_function_identity_arguments(p.oid) as args,
            pg_get_function_result(p.oid) as resultado,
            l.lanname as lenguaje, p.provolatile as volatilidad, p.proconfig as config
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       join pg_language l on l.oid = p.prolang
      where n.nspname = 'public' and p.proname = 'comunidades_limite'`,
  );
  assert.deepEqual(sola(meta), {
    args: "p_clave text",
    resultado: "integer",
    lenguaje: "plpgsql",
    volatilidad: "i",
    config: ['search_path=""'],
  });
  await comoUsuario(
    db,
    null,
    () => esperaError(db.query("select public.comunidades_limite('fijadas')"), /permission denied/, "42501"),
    "anon",
  );
});

test("veto: alternar_membresia_comunidad no deja entrar", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const nuevo = await nuevoPerfil(db); // nunca fue miembro: INSERT
  const exmiembro = await nuevoPerfil(db); // entro y salio: ON CONFLICT DO UPDATE
  const dentro = await nuevoPerfil(db); // lo vetaron estando dentro
  const libre = await nuevoPerfil(db); // sin veto: control

  assert.equal(await alternar(exmiembro, comunidad), true);
  assert.equal(await alternar(exmiembro, comunidad), false);
  await nuevoMiembro(db, comunidad, dentro);
  for (const persona of [nuevo, exmiembro, dentro]) await vetar(comunidad, persona, owner);
  const antes = await miembrosCount(comunidad);

  for (const persona of [nuevo, exmiembro]) {
    await comoUsuario(db, persona, () =>
      esperaError(db.query("select public.alternar_membresia_comunidad($1)", [comunidad]), VETO, "42501"),
    );
    assert.equal(await esMiembroActivo(comunidad, persona), false);
  }
  assert.equal(await miembrosCount(comunidad), antes);

  // El veto no encierra: quien ya estaba dentro sale, pero ya no vuelve.
  assert.equal(await alternar(dentro, comunidad), false);
  await comoUsuario(db, dentro, () =>
    esperaError(db.query("select public.alternar_membresia_comunidad($1)", [comunidad]), VETO, "42501"),
  );

  // La puerta sigue abierta para quien no tiene veto.
  assert.equal(await alternar(libre, comunidad), true);
});

test("veto: solicitar_union_comunidad no deja pedir en una privada", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  const vetado = await nuevoPerfil(db);
  const libre = await nuevoPerfil(db);
  await vetar(comunidad, vetado, owner);

  await comoUsuario(db, vetado, () =>
    esperaError(
      db.query("select public.solicitar_union_comunidad($1, $2)", [comunidad, "Hola, soy del barrio"]),
      VETO,
      "42501",
    ),
  );

  // Nada escrito: ni solicitud, ni cuota gastada, ni aviso al mando.
  const solicitudes = "select count(*)::int as n from public.community_join_requests where user_id = $1";
  assert.equal(await numero(solicitudes, [vetado]), 0);
  assert.equal(
    await numero(
      "select count(*)::int as n from public.community_post_quota where user_id = $1 and tipo = 'solicitud'",
      [vetado],
    ),
    0,
  );
  const avisos =
    "select count(*)::int as n from public.notifications where user_id = $1 and tipo = 'comunidad_solicitud'";
  assert.equal(await numero(avisos, [owner]), 0);

  // Control: sin veto se pide igual que siempre.
  const { rows } = await comoUsuario(db, libre, () =>
    db.query<{ r: { status: string } }>("select public.solicitar_union_comunidad($1, null) as r", [comunidad]),
  );
  assert.equal(sola(rows).r.status, "pendiente");
  assert.equal(await numero(avisos, [owner]), 1);
});

test("veto: resolver_solicitud_union no acepta a un vetado", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  const vecino = await nuevoPerfil(db);

  // La pendiente es de antes del veto.
  const { rows } = await comoUsuario(db, vecino, () =>
    db.query<{ r: { id: string; status: string } }>(
      "select public.solicitar_union_comunidad($1, $2) as r",
      [comunidad, "Hola, soy del barrio"],
    ),
  );
  const solicitud = sola(rows).r;
  assert.equal(solicitud.status, "pendiente");
  await vetar(comunidad, vecino, owner);

  await comoUsuario(db, owner, () =>
    esperaError(db.query("select public.resolver_solicitud_union($1, true)", [solicitud.id]), VETO, "42501"),
  );

  const estado = async (): Promise<{ status: string; resolved_at: string | null }> => {
    const r = await db.query<{ status: string; resolved_at: string | null }>(
      "select status, resolved_at from public.community_join_requests where id = $1",
      [solicitud.id],
    );
    return sola(r.rows);
  };
  assert.deepEqual(await estado(), { status: "pendiente", resolved_at: null });
  assert.equal(await esMiembroActivo(comunidad, vecino), false);

  // Rechazarla si se puede: limpia la cola sin abrir la puerta.
  await comoUsuario(db, owner, () =>
    db.query("select public.resolver_solicitud_union($1, false)", [solicitud.id]),
  );
  assert.equal((await estado()).status, "rechazada");
  assert.equal(await esMiembroActivo(comunidad, vecino), false);
});

test("veto: insertar directo en community_members tambien falla", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const vetado = await nuevoPerfil(db);
  const exmiembro = await nuevoPerfil(db);
  const libre = await nuevoPerfil(db);
  await db.query(
    "insert into public.community_members (community_id, user_id, role, left_at) values ($1, $2, 'member', now())",
    [comunidad, exmiembro],
  );
  await vetar(comunidad, vetado, owner);
  await vetar(comunidad, exmiembro, owner);
  const antes = await miembrosCount(comunidad);

  // Como postgres, sin ninguna RPC de por medio.
  await esperaError(
    db.query("insert into public.community_members (community_id, user_id, role) values ($1, $2, 'member')", [
      comunidad,
      vetado,
    ]),
    VETO,
    "42501",
  );
  await esperaError(nuevoMiembro(db, comunidad, vetado), VETO, "42501");
  await esperaError(
    db.query("update public.community_members set left_at = null where community_id = $1 and user_id = $2", [
      comunidad,
      exmiembro,
    ]),
    VETO,
    "42501",
  );

  const filas = "select count(*)::int as n from public.community_members where community_id = $1 and user_id = $2";
  assert.equal(await numero(filas, [comunidad, vetado]), 0);
  assert.equal(await esMiembroActivo(comunidad, exmiembro), false);
  assert.equal(await miembrosCount(comunidad), antes);

  // Control: sin veto, el mismo INSERT pasa.
  await nuevoMiembro(db, comunidad, libre);
  assert.equal(await esMiembroActivo(comunidad, libre), true);
});

test("veto: la rechazada que deja una expulsion si pasa", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner, { privada: true });
  const vetado = await nuevoPerfil(db);
  await vetar(comunidad, vetado, owner);

  // Lo que deja expulsar_miembro_comunidad en una privada (Tarea 8): una
  // rechazada ya resuelta, que revoca el pase. Y una cancelada tambien pasa.
  const { rows } = await db.query<{ id: string }>(
    `insert into public.community_join_requests (community_id, user_id, status, resolved_at, resolved_by)
     values ($1, $2, 'rechazada', now(), $3) returning id`,
    [comunidad, vetado, owner],
  );
  const rechazada = sola(rows).id;
  await db.query(
    `insert into public.community_join_requests (community_id, user_id, status, resolved_at, resolved_by)
     values ($1, $2, 'cancelada', now(), $3)`,
    [comunidad, vetado, owner],
  );
  const { rows: pase } = await db.query<{ vigente: boolean }>(
    "select public.solicitud_aceptada_vigente($1, $2) as vigente",
    [comunidad, vetado],
  );
  assert.equal(sola(pase).vigente, false);

  // Lo que no pasa: que la solicitud de un vetado quede pendiente o aceptada,
  // ni al insertarla ni al cambiarle el estado.
  for (const status of ["pendiente", "aceptada"]) {
    await esperaError(
      db.query(
        `insert into public.community_join_requests (community_id, user_id, status, resolved_at, resolved_by)
         values ($1, $2, $3, case when $3 = 'aceptada' then now() end, case when $3 = 'aceptada' then $4::uuid end)`,
        [comunidad, vetado, status, owner],
      ),
      VETO,
      "42501",
    );
  }
  await esperaError(
    db.query("update public.community_join_requests set status = 'aceptada' where id = $1", [rechazada]),
    VETO,
    "42501",
  );

  const { rows: quedan } = await db.query<{ status: string }>(
    "select status from public.community_join_requests where user_id = $1 order by status",
    [vetado],
  );
  assert.deepEqual(
    quedan.map((r) => r.status),
    ["cancelada", "rechazada"],
  );
});

test("asistentes_count sigue a las filas", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const a = await nuevoPerfil(db);
  const b = await nuevoPerfil(db);
  await nuevoMiembro(db, comunidad, a);
  await nuevoMiembro(db, comunidad, b);
  const evento = await nuevoEvento(comunidad, "2 days");
  assert.deepEqual(await asistencia(evento), { contador: 0, filas: 0 });

  await asistir(evento, a);
  await asistir(evento, b);
  assert.deepEqual(await asistencia(evento), { contador: 2, filas: 2 });

  await db.query("delete from public.community_event_rsvps where event_id = $1 and user_id = $2", [evento, a]);
  assert.deepEqual(await asistencia(evento), { contador: 1, filas: 1 });

  // Nunca baja de 0: con el contador ya en 0 por una deriva, borrar la ultima
  // fila no lo deja en -1 (que ademas chocaria con el CHECK y tiraria el DELETE).
  await db.query("update public.community_events set asistentes_count = 0 where id = $1", [evento]);
  await db.query("delete from public.community_event_rsvps where event_id = $1 and user_id = $2", [evento, b]);
  assert.deepEqual(await asistencia(evento), { contador: 0, filas: 0 });
});

test("salir suelta las asistencias futuras y no las pasadas", async () => {
  const owner = await nuevoPerfil(db);
  const comunidad = await nuevaComunidad(db, owner);
  const otra = await nuevaComunidad(db, owner);
  const sale = await nuevoPerfil(db);
  const sigue = await nuevoPerfil(db);
  await nuevoMiembro(db, comunidad, sale);
  await nuevoMiembro(db, comunidad, sigue);
  await nuevoMiembro(db, otra, sale);

  // Sin hora de fin, un evento termina 4 h despues de empezar.
  const futuro = await nuevoEvento(comunidad, "3 days");
  const enCurso = await nuevoEvento(comunidad, "-1 hour"); // termina en 3 h: no ha terminado
  const pasado = await nuevoEvento(comunidad, "-3 days");
  const deOtra = await nuevoEvento(otra, "3 days");
  for (const evento of [futuro, enCurso, pasado, deOtra]) await asistir(evento, sale);
  await asistir(futuro, sigue);

  assert.equal(await alternar(sale, comunidad), false);

  assert.deepEqual(await asistencia(futuro), { contador: 1, filas: 1 });
  assert.deepEqual(await asistencia(enCurso), { contador: 0, filas: 0 });
  assert.deepEqual(await asistencia(pasado), { contador: 1, filas: 1 });
  assert.deepEqual(await asistencia(deOtra), { contador: 1, filas: 1 });
  const { rows } = await db.query<{ user_id: string }>(
    "select user_id from public.community_event_rsvps where event_id = $1",
    [futuro],
  );
  assert.equal(sola(rows).user_id, sigue);
});

test("salir suelta las asistencias antes de contar miembros", async () => {
  // Salir (alternar o una expulsion) es un UPDATE de community_members. Los
  // AFTER ROW de un mismo evento corren por orden de nombre, en bytes: soltar
  // asistencias (bloquea filas de evento) tiene que correr antes que todo
  // trigger que escriba en communities, o la salida toma communities antes que
  // el evento y se cruza con quien borra, oculta o restaura el hilo de ese
  // evento, que toma la publicacion, el evento y communities (40P01). Un BEFORE
  // que escribiera en communities correria antes que cualquier AFTER: tampoco
  // vale.
  // Cuentan los de UPDATE de cualquier columna: la salida tambien cambia role.
  const { rows } = await db.query<{ nombre: string; antes: boolean; escribe: boolean }>(
    `select t.tgname::text as nombre,
            (t.tgtype & 2) = 2 as antes,
            pg_get_functiondef(t.tgfoid) ~* 'update\\s+(public\\.)?communities\\M' as escribe
       from pg_trigger t
      where t.tgrelid = 'public.community_members'::regclass
        and not t.tgisinternal
        and (t.tgtype & 1) = 1   -- FOR EACH ROW
        and (t.tgtype & 16) = 16 -- dispara en UPDATE
      order by t.tgname collate "C"`,
    [],
  );
  const despues = rows.filter((r) => !r.antes).map((r) => r.nombre);
  const suelta = despues.indexOf("asistencias_sueltas_al_salir");
  assert.ok(suelta >= 0, `falta el AFTER asistencias_sueltas_al_salir; hay: ${despues.join(", ")}`);

  const escritores = rows.filter((r) => r.escribe);
  assert.ok(
    escritores.some((r) => r.nombre === "comunidad_cuenta_miembros"),
    "el detector tiene que ver que comunidad_cuenta_miembros escribe en communities",
  );
  for (const r of escritores) {
    assert.equal(r.antes, false, `${r.nombre} es BEFORE y escribe en communities`);
    assert.ok(
      despues.indexOf(r.nombre) > suelta,
      `${r.nombre} escribe en communities y corre antes de soltar las asistencias`,
    );
  }

  assert.equal(
    await numero(
      `select count(*)::int as n from pg_trigger
        where tgrelid = 'public.community_members'::regclass
          and tgname = 'membresia_suelta_asistencias'`,
      [],
    ),
    0,
    "el nombre anterior del trigger no puede quedar",
  );
});
