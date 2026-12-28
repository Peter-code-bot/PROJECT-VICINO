// PostgreSQL en WASM, sin red ni cuentas reales.
//
// El ranking del mes completo: de las ventas, las reseñas y los chats de apps/web/lib/pruebas/vendedores-con-historia.ts al
// lugar de cada quien, con la ultima version de cada funcion. El resultado (PODIO) es el que pinta la prueba de la pantalla.
// Tambien 20261231006300: dos que empatan en todo no cambian de lugar.
//
// Las tablas van a mano, con las columnas que leen las funciones; seller_rankings sale de su migracion. Sin PostGIS: un punto
// es un `point` y la distancia, 111 km por grado.
//
//   pnpm exec tsx scripts/test-ranking-de-punta-a-punta-sql.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { AQUI, CHATS, COMIDA, EL_DE_LEJOS, EMPATA_A, INTERNA, LA_TIENDA, OCULTA, PERIODO, PERSONAS, PODIO, PUBLICACIONES, RESENAS, ROPA, SIN_PUBLICACIONES, VENTAS } from "../apps/web/lib/pruebas/vendedores-con-historia";
import { extraerFuncionTalCual } from "./lib/pglite-comunidades";
import { aplicar, deshaciendo, leerDelRepo, revertir } from "./lib/pglite-moderacion";

const NOMBRE = "20261231006300_ranking_los_empates_no_se_mueven";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const FUNCION = "public.get_ranking_hiperlocal(uuid,text,double precision,double precision,integer,integer)";

let db: PGlite;

/** La ultima vez que se escribio cada funcion, sin contar la migracion que se prueba: esa se aplica encima. */
async function ultimaVersion(funciones: string[]): Promise<string[]> {
  const archivos = (await readdir(path.join(__dirname, "..", "supabase", "migrations"))).filter((archivo) => archivo.endsWith(".sql") && !archivo.startsWith(NOMBRE)).sort().reverse();
  const textos = await Promise.all(archivos.map((archivo) => leerDelRepo(`supabase/migrations/${archivo}`)));
  return funciones.map((funcion) => {
    for (const texto of textos) {
      const encontrada = texto.toLowerCase().includes(funcion.replace("public.", "")) && extraerFuncionTalCual(texto, funcion);
      if (encontrada) return encontrada;
    }
    throw new Error(`ninguna migracion define ${funcion}`);
  });
}

async function meter(tabla: string, filas: readonly object[]): Promise<void> {
  await db.query(`insert into public.${tabla} select * from jsonb_populate_recordset(null::public.${tabla}, $1::jsonb)`, [JSON.stringify(filas)]);
}

before(async () => {
  db = await PGlite.create();
  const tabla = await leerDelRepo("supabase/migrations/20260526120001_create_seller_rankings.sql");
  await db.exec(`
    set timezone to 'UTC';
    create role anon; create role authenticated; create role service_role;
    create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, name text);
    create domain public.geometry as point; create domain public.geography as point;
    create function public.st_makepoint(float8, float8) returns public.geometry immutable language sql as $$ select point($1, $2)::public.geometry $$;
    create function public.st_distance(public.geography, public.geography) returns float8 immutable language sql as $$ select ($1::point <-> $2::point) * 111000 $$;
    create function public.st_dwithin(public.geography, public.geography, float8) returns boolean immutable language sql as $$ select public.st_distance($1, $2) <= $3 $$;
    create type public.trust_level as enum ('nuevo', 'verificado', 'confiable', 'estrella', 'elite');
    create type public.sale_status as enum ('pending_confirmation', 'completed', 'cancelled', 'disputed', 'expired');
    create type public.review_type as enum ('buyer_to_seller', 'seller_to_buyer');
    create table public.profiles (id uuid primary key, nombre text not null, foto text, es_vendedor boolean, seller_type text, nombre_negocio text,
      trust_points integer default 0, trust_level public.trust_level default 'nuevo', is_hidden boolean not null default false);
    create table public.cuentas_internas (user_id uuid primary key, tipo text not null, motivo text not null);
    create table public.categories (id uuid primary key, nombre text, slug text, activo boolean, orden integer);
    create table public.products_services (id uuid primary key, creador_id uuid not null, categoria_id uuid, estatus text not null,
      is_hidden boolean not null default false, ubicacion_mapa public.geometry, created_at timestamptz not null default now());
    create table public.sale_confirmations (id uuid primary key, product_id uuid not null, buyer_id uuid not null, seller_id uuid not null,
      precio_acordado numeric(10,2) not null check (precio_acordado > 0), cantidad integer not null, status public.sale_status not null, completed_at timestamptz);
    create table public.reviews (id uuid primary key, reviewer_id uuid not null, reviewed_id uuid not null, review_type public.review_type not null,
      rating integer not null, is_hidden boolean not null default false, created_at timestamptz not null);
    create table public.chats (id uuid primary key, comprador_id uuid not null, vendedor_id uuid not null, created_at timestamptz not null);
    create table public.messages (id uuid primary key, chat_id uuid not null, autor_id uuid not null, message_type text not null, is_hidden boolean not null, created_at timestamptz not null);
  `);
  await db.exec(tabla);
  for (const funcion of await ultimaVersion(["public.profile_public_name", "public.recompute_seller_rankings_for_category", "public.recompute_seller_rankings",
    "public.get_ranking_hiperlocal", "public.get_available_ranking_periods"])) await db.exec(funcion);

  await meter("profiles", PERSONAS);
  await meter("cuentas_internas", [{ user_id: INTERNA.id, tipo: "equipo", motivo: "prueba" }]);
  await meter("categories", [COMIDA, ROPA]);
  await meter("products_services", PUBLICACIONES.map(({ id, creador_id, categoria_id, estatus, lat, lng }) =>
    ({ id, creador_id, categoria_id, estatus, is_hidden: false, ubicacion_mapa: `(${lng},${lat})`, created_at: "2026-11-01T00:00:00Z" })));
  await meter("sale_confirmations", VENTAS);
  await meter("reviews", RESENAS.map((una) => ({ ...una, is_hidden: !una.visible })));
  const chats = CHATS.map(({ venta, minutos }) => ({ venta, minutos, id: venta.chat_id!, empezo: Date.parse(venta.created_at) - 86_400_000 }));
  await meter("chats", chats.map(({ venta, id, empezo }) => ({ id, comprador_id: venta.buyer_id, vendedor_id: venta.seller_id, created_at: new Date(empezo) })));
  await meter("messages", chats.flatMap(({ venta, id, empezo, minutos }) => ([[venta.buyer_id, 0], [venta.seller_id, minutos], [venta.seller_id, minutos + 900]] as const)
    .map(([autor_id, tarda]) => ({ id: randomUUID(), chat_id: id, autor_id, message_type: "user_text", is_hidden: false, created_at: new Date(empezo + tarda * 60_000) }))));
  await aplicar(db, MIGRACION);
});
after(async () => { await db?.close(); });

const calcular = async (periodo = PERIODO) => (await db.query<{ n: number }>("select public.recompute_seller_rankings($1) as n", [periodo])).rows[0]!.n;
/** Lo que recibe la pantalla, como lo pide ella. */
const ranking = async ({ radio = AQUI.radio, categoria = COMIDA.id, periodo = PERIODO, cuantos = 50 } = {}) =>
  (await db.query<Record<string, unknown>>("select * from public.get_ranking_hiperlocal($1, $2, $3, $4, $5, $6)", [categoria, periodo, AQUI.lat, AQUI.lng, radio, cuantos]))
    .rows.map((fila) => ({ ...fila, composite_score: Number(fila.composite_score) }));
/** Lo que se guardo de alguien. */
const guardado = async (quien: string, categoria = COMIDA.id, periodo = PERIODO) =>
  (await db.query<Record<string, unknown>>(`select composite_score::float8 as puntos, ventas_count as ventas, ingresos::float8 as monto, rating_avg::float8 as estrellas, response_avg_minutes as minutos
     from public.seller_rankings where seller_id = $1 and category_id = $2 and period = $3`, [quien, categoria, periodo])).rows[0];
const huella = async () => (await db.query<{ h: string }>("select md5(prosrc) || coalesce(proacl::text, '') || prosecdef || array_to_string(proconfig, ',') as h from pg_proc where oid = $1::regprocedure", [FUNCION])).rows[0]!.h;

test("de las ventas, las reseñas y los chats de diciembre sale el lugar de cada quien", async () => {
  assert.equal(await calcular(), 2, "una vuelta por cada categoria activa");
  assert.deepEqual(await ranking(), PODIO);
  assert.deepEqual((await db.query("select * from public.get_available_ranking_periods()")).rows, [{ period: PERIODO, is_frozen: false }]);
});

test("cuenta lo que se cerro en el mes de Puebla, de esa categoria, y sin el equipo", async () => {
  // Fuera: la pendiente, la cancelada, la expirada, la del 30-nov a las 23:30, la que compro el equipo y la de ropa.
  // Dos piezas por $300 son $300. De las cinco estrellas y las cuatro, ni la que se quito ni la del equipo ni la de noviembre.
  assert.deepEqual(await guardado(LA_TIENDA.id), { puntos: 871.67, ventas: 3, monto: 1551, estrellas: 4.5, minutos: 5 });
  assert.deepEqual(await guardado(EMPATA_A.id), { puntos: 453.33, ventas: 2, monto: 200, estrellas: null, minutos: null });
  assert.equal((await guardado(LA_TIENDA.id, ROPA.id))?.monto, 5000);
  assert.equal(await guardado(INTERNA.id), undefined);
  // La del 31-dic a las 23:59 es de diciembre; la de un minuto despues, de enero. Y la del 30-nov, de noviembre.
  await deshaciendo(db, async () => {
    await calcular("2027-01");
    await calcular("2026-11");
    assert.deepEqual((await db.query("select period, ventas_count from public.seller_rankings where category_id = $1 and period <> $2 order by period", [COMIDA.id, PERIODO])).rows,
      [{ period: "2026-11", ventas_count: 1 }, { period: "2027-01", ventas_count: 1 }]);
  });
});

test("la cuenta oculta, quien esta lejos y quien ya no tiene nada publicado no salen, y no dejan huecos en los lugares", async () => {
  assert.equal((await guardado(OCULTA.id))?.puntos, 820, "tiene puntos: sin ocultarse seria la segunda");
  assert.equal((await guardado(SIN_PUBLICACIONES.id))?.puntos, 170);
  assert.deepEqual(await ranking({ radio: 50_000 }), [...PODIO, EL_DE_LEJOS]);
  assert.deepEqual(await ranking({ cuantos: 2 }), PODIO.slice(0, 2));
  assert.deepEqual((await ranking({ categoria: ROPA.id })).map(({ rank, seller_id }) => [rank, seller_id]), [[1, LA_TIENDA.id]]);
  assert.deepEqual(await ranking({ periodo: "2026-10" }), []);
});

test("si una venta se cae, el siguiente calculo la quita; un mes congelado ya no cambia", async () => {
  await deshaciendo(db, async () => {
    await db.query("update public.sale_confirmations set status = 'cancelled' where seller_id = $1", [EMPATA_A.id]);
    await calcular();
    assert.equal(await guardado(EMPATA_A.id), undefined);
    assert.deepEqual((await ranking()).map(({ rank, display_name }) => [rank, display_name]), [PODIO[0]!, PODIO[2]!, PODIO[3]!].map(({ display_name }, i) => [i + 1, display_name]));
  });
  await deshaciendo(db, async () => {
    await db.exec("update public.seller_rankings set is_frozen = true");
    await db.query("update public.sale_confirmations set status = 'cancelled' where seller_id = $1", [EMPATA_A.id]);
    await calcular();
    assert.deepEqual(await ranking(), PODIO);
  });
});

/** Quien va segundo y tercero segun como esten guardados los dos que empatan. */
async function segundoYTercero(): Promise<unknown[][]> {
  const ordenes: unknown[][] = [];
  for (const { seller_id } of [PODIO[1]!, PODIO[2]!]) {
    // Su fila pasa al final de la tabla, como cuando sale de un calculo y vuelve en otro.
    await db.query("with suya as (delete from public.seller_rankings where seller_id = $1 returning *) insert into public.seller_rankings select * from suya", [seller_id]);
    ordenes.push((await ranking()).slice(1, 3).map((fila) => fila.seller_id));
  }
  return ordenes;
}

test("dos que empatan en todo no cambian de lugar: ni en otra visita ni en otro calculo", async () => {
  const siempre = [PODIO[1]!.seller_id, PODIO[2]!.seller_id];
  assert.deepEqual(await segundoYTercero(), [siempre, siempre]);
  await calcular();
  assert.deepEqual(await ranking(), PODIO);
});

test("se puede aplicar otra vez; la reversion la deja como estaba, dos veces, y vuelve a entrar", async () => {
  const nueva = await huella();
  await aplicar(db, MIGRACION);
  assert.equal(await huella(), nueva);
  for (let vez = 0; vez < 2; vez++) await revertir(db, REVERSION);
  assert.notEqual(await huella(), nueva);
  const [uno, otro] = await segundoYTercero();
  assert.notDeepEqual(uno, otro, "sin la migracion, el lugar depende de como esten guardadas");
  await aplicar(db, MIGRACION);
  assert.equal(await huella(), nueva);
  assert.deepEqual(await ranking(), PODIO);
});

test("si la funcion no es la que se reviso, o ya no se puede llamar sin sesion, no se aplica", async () => {
  const { def } = (await db.query<{ def: string }>("select pg_get_functiondef($1::regprocedure) as def", [FUNCION])).rows[0]!;
  await db.exec(def.replace("AS $function$", (inicio) => `${inicio}\n-- Otra cosa.`));
  for (const intento of [() => aplicar(db, MIGRACION), () => revertir(db, REVERSION)]) await assert.rejects(intento(), /get_ranking_hiperlocal/);
  await db.exec(def);
  await db.exec(`revoke execute on function ${FUNCION} from public`);
  await assert.rejects(aplicar(db, MIGRACION), /permisos/);
  assert.doesNotMatch(await leerDelRepo(MIGRACION), /\b(?:delete|drop|truncate)\b/i);
});
