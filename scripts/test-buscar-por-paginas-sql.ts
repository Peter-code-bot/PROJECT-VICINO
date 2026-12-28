// PostgreSQL en WASM, sin red, cuentas ni llaves reales. PostGIS es de mentira: la distancia va en línea recta.
//
// 20261229000100_buscar_por_paginas: la base filtra, ordena y corta cada página de /buscar. Que con más publicaciones que
// los topes de search_nearby_products_v4 salga la única que cumple; que entre dos páginas ninguna se repita ni se salte; y
// que cada quien vea lo mismo que hoy: lo que dan esa función en una zona y las reglas de lectura de la tabla sin ella.
//
// 20261229000900_buscar_por_palabras: que encuentre como escribe la gente (en plural, con las palabras sueltas, con faltas)
// sin traer lo que no viene al caso.
//
// Todo se prueba con la última versión del buscador, la que está instalada. Los sinónimos y los errores de tecleo de
// 20261230005000 tienen su propia prueba: test-buscar-sinonimos-sql.ts.
//
//   pnpm exec tsx scripts/test-buscar-por-paginas-sql.ts
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { buscarPublicaciones } from "../apps/web/lib/catalogo/buscar-publicaciones";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (ruta: string) => (await readFile(path.join(root, ruta), "utf8")).replaceAll("\r\n", "\n");
const migracion = (nombre: string) => leer(`supabase/migrations/${nombre}.sql`);
const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no está en la migración: ${desde}`);
  return texto.slice(i, j + hasta.length);
};
const POR_PAGINAS = "20261229000100_buscar_por_paginas";
const POR_PALABRAS = "20261229000900_buscar_por_palabras";
/** Todas las migraciones que tocan el buscador, en orden. Las pruebas corren con la última. */
const VERSIONES = [POR_PAGINAS, POR_PALABRAS, "20261230005000_buscar_por_sinonimos_y_errores"];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, TIENDA, ANA, EQUIPO] = [1, 2, 3, 4].map(id) as [string, string, string, string];
const [COMIDA, BELLEZA, APAGADA] = [901, 902, 903].map(id) as [string, string, string];
/** Las publicaciones empiezan en el mil: su número dice cuál es. */
const pub = (n: number) => id(1000 + n);
const numero = (uuid: string) => Number(uuid.slice(-12)) - 1000;

const CENTRO = { p_lat: 19.04, p_lng: -98.2 };
const ORDENES = ["nearest", "newest", "price_asc", "price_desc", "most_sold"] as const;

type Argumentos = Record<string, unknown>;
interface Pagina { total: number; ids: string[] }
let db: PGlite;

/** Corre algo como lo haría la app: con el rol y la sesión de esa persona. Sin persona, como quien no ha entrado. */
const como = <T>(persona: string | null, hacer: (tx: Transaction) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.exec(`SET LOCAL ROLE ${persona ? "authenticated" : "anon"}; SELECT set_config('request.jwt.claim.sub', '${persona ?? ""}', true);`);
    return hacer(tx);
  }) as Promise<T>;

/** Los parámetros de buscar_publicaciones, como los convierte PostgREST del JSON que manda supabase-js. */
const TIPOS: Record<string, string> = {
  p_texto: "text", p_categoria: "text", p_tipo: "text", p_precio_min: "numeric", p_precio_max: "numeric", p_solo_de: "uuid[]",
  p_lat: "double precision", p_lng: "double precision", p_radio: "integer", p_orden: "text", p_desde: "integer", p_cuantas: "integer",
};
const buscar = (argumentos: Argumentos = {}, persona: string | null = null): Promise<Pagina> => como(persona, async (tx) => {
  const nombres = Object.keys(argumentos);
  const { rows } = await tx.query<Pagina>(nombres.length === 0 ? "SELECT * FROM public.buscar_publicaciones()" : `
    SELECT b.* FROM json_to_record($1::json) AS a(${nombres.map((n) => `${n} ${TIPOS[n]}`).join(", ")}),
      public.buscar_publicaciones(${nombres.map((n) => `${n} => a.${n}`).join(", ")}) AS b`,
  nombres.length === 0 ? [] : [JSON.stringify(argumentos)]);
  assert.equal(rows.length, 1, "siempre un renglón");
  return rows[0]!;
});
const numeros = async (argumentos?: Argumentos, persona?: string | null) => (await buscar(argumentos, persona)).ids.map(numero);
const codigo = (error: unknown) => (error as { code: string }).code;

interface Publicacion {
  de?: string; titulo?: string; descripcion?: string | null; precio?: number | null; tipo?: string; ventas?: number | null;
  /** Días antes del 20 de diciembre; null, sin fecha. */
  dias?: number | null;
  /** Kilómetros al norte del centro; null, sin ubicación. */
  km?: number | null;
  estatus?: string; oculta?: boolean; categorias?: [slug: string, principal: boolean][];
}
const GRADOS_POR_KM = 1 / 111;
/** Publica con el número que le toca y lo devuelve. */
async function publicar(n: number, p: Publicacion = {}): Promise<number> {
  const { de = VENDE, titulo = `Publicación ${n}`, descripcion = null, precio = 100, tipo = "producto", ventas = 0, dias = 0, km = 0,
    estatus = "disponible", oculta = false, categorias = [["comida", true]] } = p;
  await db.query(
    `INSERT INTO public.products_services (id, creador_id, titulo, descripcion, precio, tipo, ventas_count, created_at, ubicacion_geo, estatus, is_hidden)
     VALUES ($1, $2, $3, $4, $5, $6, $7, timestamptz '2026-12-20 12:00+00' - $8::integer * interval '1 day',
             CASE WHEN $9::float8 IS NOT NULL THEN point(${CENTRO.p_lng}, ${CENTRO.p_lat} + $9::float8 * ${GRADOS_POR_KM}) END, $10, $11)`,
    [pub(n), de, titulo, descripcion, precio, tipo, ventas, dias, km, estatus, oculta]);
  for (const [slug, principal] of categorias) {
    await db.query("INSERT INTO public.product_categories (product_id, categoria_id, is_primary) SELECT $1, c.id, $3 FROM public.categories c WHERE c.slug = $2", [pub(n), slug, principal]);
  }
  return n;
}
/** De la 1 a la `cuantas`, todas de comida, a la vuelta del centro y de hoy: empatan en precio, ventas, fecha y distancia. */
const muchas = (cuantas: number) => db.exec(`
  INSERT INTO public.products_services (id, creador_id, titulo, descripcion, precio, created_at, ubicacion_geo)
  SELECT ('00000000-0000-4000-8000-' || lpad((1000 + n)::text, 12, '0'))::uuid, '${VENDE}', 'Pan ' || n, 'Recién hecho', 10 + n % 3,
         '2026-12-20 12:00+00', point(${CENTRO.p_lng}, ${CENTRO.p_lat} + (n % 4) * ${GRADOS_POR_KM}) FROM generate_series(1, ${cuantas}) n;
  INSERT INTO public.product_categories (product_id, categoria_id, is_primary)
  SELECT p.id, '${COMIDA}', p.precio <> 11 FROM public.products_services p;`);

const aplicar = async (nombre: string) => db.exec(`BEGIN; ${await migracion(nombre)}
  INSERT INTO supabase_migrations.schema_migrations VALUES ('${nombre.slice(0, 14)}') ON CONFLICT DO NOTHING; COMMIT;`);
const revertir = async (nombre: string) => db.exec(await leer(`docs/rollback/${nombre}_rollback.sql`));
/** Las funciones del buscador que hay, con la huella de la principal. */
const funciones = async () => (await db.query<{ nombre: string }>(`SELECT proname || CASE proname WHEN 'buscar_publicaciones'
  THEN ' ' || left(md5(prosrc), 6) ELSE '' END AS nombre FROM pg_proc WHERE proname LIKE 'buscar\\_%' ORDER BY 1`)).rows.map(({ nombre }) => nombre);

before(async () => {
  db = new PGlite();
  const enums = await migracion("20260320000001_extensions_enums");
  await db.exec(`
    SET TIME ZONE 'UTC';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE SCHEMA vicino_guard; GRANT USAGE ON SCHEMA vicino_guard TO anon, authenticated;
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    ${["app_role", "listing_status", "listing_type"].map((tipo) => tramo(enums, `CREATE TYPE ${tipo} AS ENUM`, ";")).join("\n")}

    CREATE DOMAIN public.geometry AS point; CREATE DOMAIN public.geography AS point;
    CREATE FUNCTION public.ST_X(public.geometry) RETURNS float8 IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT ($1::point)[0] $$;
    CREATE FUNCTION public.ST_Y(public.geometry) RETURNS float8 IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT ($1::point)[1] $$;
    CREATE FUNCTION public.ST_MakePoint(float8, float8) RETURNS public.geometry IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT point($1, $2)::public.geometry $$;
    CREATE FUNCTION public.ST_SetSRID(public.geometry, integer) RETURNS public.geometry IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT $1 $$;
    CREATE FUNCTION public.ST_Distance(public.geography, public.geography) RETURNS float8 IMMUTABLE STRICT LANGUAGE sql AS
      $$ SELECT sqrt(power((($1::point)[0] - ($2::point)[0]) * 105000, 2) + power((($1::point)[1] - ($2::point)[1]) * 111000, 2)) $$;
    CREATE FUNCTION public.ST_DWithin(public.geography, public.geography, float8) RETURNS boolean IMMUTABLE STRICT LANGUAGE sql AS
      $$ SELECT public.ST_Distance($1, $2) <= $3 $$;

    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    CREATE TABLE public.user_blocks (blocker_id uuid NOT NULL, blocked_id uuid NOT NULL);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, nombre text NOT NULL, es_vendedor boolean DEFAULT true, seller_type text DEFAULT 'casual',
      nombre_negocio text, trust_level text DEFAULT 'nuevo', average_rating numeric, reviews_count integer, is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE public.categories (id uuid PRIMARY KEY, slug text NOT NULL UNIQUE, nombre text, activo boolean DEFAULT true);
    CREATE TABLE public.products_services (id uuid PRIMARY KEY, creador_id uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
      titulo text NOT NULL, descripcion text, precio numeric(10, 2), precio_negociable boolean DEFAULT false, modo_precio text DEFAULT 'fijo',
      tipo public.listing_type NOT NULL DEFAULT 'producto', tipo_entrega text, categoria text, slug text, imagen_principal text,
      ventas_count integer DEFAULT 0, created_at timestamptz DEFAULT now(), ubicacion_geo public.geography,
      estatus public.listing_status DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE public.product_categories (product_id uuid NOT NULL REFERENCES public.products_services ON DELETE CASCADE,
      categoria_id uuid NOT NULL REFERENCES public.categories, is_primary boolean NOT NULL DEFAULT false, PRIMARY KEY (product_id, categoria_id));
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.products_services ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON public.profiles TO anon, authenticated;
    GRANT SELECT (id, creador_id, titulo, precio, estatus, is_hidden) ON public.products_services TO anon, authenticated;
    CREATE POLICY "block_aware_profiles_select" ON public.profiles FOR SELECT USING (false);
    CREATE POLICY "block_aware_products_select" ON public.products_services FOR SELECT USING (false);`);

  // La celda pública, el nombre que se enseña, los bloqueos, las reglas de lectura y la función de siempre salen de sus migraciones.
  await db.exec(tramo(await migracion("20260320000002_profiles"), "CREATE OR REPLACE FUNCTION has_role(", "SECURITY DEFINER;"));
  await db.exec(tramo(await migracion("20260930220000_mapa_publicaciones_aproximadas"), "ALTER TABLE public.products_services ADD COLUMN ubicacion_mapa", "STORED;"));
  const nombres = await migracion("20261003213000_identidad_publica_modo_tienda");
  await db.exec(nombres.slice(0, nombres.indexOf("DO $migration$")));
  const bloqueos = await migracion("20260912100000_bloqueo_bidireccional_desde_helper");
  await db.exec(tramo(bloqueos, "create or replace function vicino_guard.bloqueados_conmigo()", "$function$;"));
  await db.exec(tramo(bloqueos, 'alter policy "block_aware_profiles_select"', "\n  );"));
  await db.exec(tramo(await migracion("20260913130000_catalogo_coordenada_exacta_y_vendedor_suspendido"), 'ALTER POLICY "block_aware_products_select"', "\n  );"));
  await db.exec(tramo(await migracion("20261206230000_cerca_de_ti_sobre_el_punto_publico"), "CREATE OR REPLACE FUNCTION public.search_nearby_products_v4(", "$function$;"));
  await db.exec(`INSERT INTO public.categories VALUES ('${COMIDA}', 'comida', 'Comida', true), ('${BELLEZA}', 'belleza', 'Belleza', true), ('${APAGADA}', 'apagada', 'Apagada', false);`);
  for (const nombre of VERSIONES) await aplicar(nombre);
});
after(() => db.close());
beforeEach(() => db.exec(`
  DELETE FROM public.user_blocks; DELETE FROM public.user_roles; DELETE FROM public.profiles;
  INSERT INTO public.profiles (id, nombre, seller_type, nombre_negocio) VALUES ('${VENDE}', 'Vende', 'casual', NULL),
    ('${TIENDA}', 'María Pérez', 'business', 'Jardín Āndrea'), ('${ANA}', 'Ana', 'casual', NULL), ('${EQUIPO}', 'Equipo', 'casual', NULL);
  INSERT INTO public.user_roles VALUES ('${EQUIPO}', 'admin');`));

test("con 600 publicaciones en la zona, la única que cumple sale", async () => {
  await muchas(600);
  const unica = await publicar(700, {
    titulo: "Uñas", tipo: "servicio", precio: 5000, dias: 90, km: 9, categorias: [["belleza", true]],
  });

  // Lo que pasaba: ni entre las 300 más cercanas ni entre las 500 más nuevas, y los filtros iban después.
  for (const tope of ["sort_by_distance => true, result_limit => 300", "sin_limite => true"]) {
    const { rows } = await db.query<{ id: string }>(`SELECT id FROM public.search_nearby_products_v4(${CENTRO.p_lat}, ${CENTRO.p_lng}, 10000, ${tope})`);
    assert.ok(rows.length < 601 && !rows.some((fila) => fila.id === pub(unica)), tope);
  }

  for (const zona of [CENTRO, {}]) {
    for (const p_orden of ORDENES) {
      for (const filtro of [{ p_categoria: "belleza" }, { p_tipo: "servicio" }, { p_precio_min: 1000 }, { p_texto: "unas" }]) {
        assert.deepEqual(await buscar({ ...zona, ...filtro, p_orden }), { total: 1, ids: [pub(unica)] }, JSON.stringify({ zona, filtro, p_orden }));
      }
    }
    assert.equal((await buscar(zona)).total, 601);
  }
});

test("una página sigue donde se quedó la otra: ninguna se repite ni se salta", async () => {
  await muchas(600);
  for (const p_orden of ORDENES) {
    for (const filtro of [CENTRO, { ...CENTRO, p_categoria: "comida" }, { p_categoria: "comida" }]) {
      const vistas: string[] = [];
      for (let p_desde = 0; p_desde < 600; p_desde += 50) {
        const { total, ids } = await buscar({ ...filtro, p_orden, p_desde, p_cuantas: 50 });
        assert.deepEqual([total, ids.length], [600, 50]);
        vistas.push(...ids);
      }
      assert.equal(new Set(vistas).size, 600, JSON.stringify({ filtro, p_orden }));
      assert.deepEqual((await buscar({ ...filtro, p_orden, p_desde: 340 })).ids, vistas.slice(340, 360), "de veinte en veinte, y el orden no depende de cómo se corte");
    }
  }
  assert.deepEqual(await buscar({ ...CENTRO, p_desde: 590 }).then(({ total, ids }) => [total, ids.length]), [600, 10]);
  assert.deepEqual(await buscar({ ...CENTRO, p_desde: 600 }), { total: 600, ids: [] }, "más allá de la última dice cuántas hay");
});

test("el orden: el que se pide, luego lo más nuevo y luego el id; sin precio o sin fecha, al final", async () => {
  await publicar(1, { precio: 50, ventas: 3, dias: 5, km: 4 });
  await publicar(2, { precio: 50, ventas: null, dias: 1, km: 0 });
  await publicar(3, { precio: null, ventas: 9, dias: 2, km: 8 });
  await publicar(4, { precio: 20, ventas: 0, dias: 1, km: 0 });
  await publicar(5, { precio: 90, ventas: 3, dias: null, km: 0 });
  const esperado = {
    nearest: [4, 2, 5, 1, 3], newest: [4, 2, 3, 1, 5], price_asc: [4, 2, 1, 5, 3], price_desc: [5, 2, 1, 4, 3], most_sold: [3, 1, 5, 4, 2],
  };
  for (const p_orden of ORDENES) assert.deepEqual(await numeros({ ...CENTRO, p_orden }), esperado[p_orden], p_orden);
  for (const p_orden of ["nearest", "uno que no existe", null]) assert.deepEqual(await numeros({ p_orden }), esperado.newest, `${p_orden} sin zona`);
});

test("en una categoría van primero las que la tienen como principal, salvo por cercanía", async () => {
  await publicar(1, { precio: 10, ventas: 9, dias: 0, km: 0, categorias: [["belleza", true], ["comida", false]] });
  await publicar(2, { precio: 30, ventas: 5, dias: 2, km: 3 });
  await publicar(3, { precio: 20, dias: 1, km: 6 });
  await publicar(4, { categorias: [["belleza", true]] });
  const deComida = (p_orden: string) => numeros({ ...CENTRO, p_categoria: "comida", p_orden });
  assert.deepEqual(await deComida("newest"), [3, 2, 1]);
  assert.deepEqual(await deComida("price_asc"), [3, 2, 1]);
  assert.deepEqual(await deComida("price_desc"), [2, 3, 1]);
  assert.deepEqual(await deComida("most_sold"), [2, 3, 1]);
  assert.deepEqual(await deComida("nearest"), [1, 2, 3]);
  // Una categoría que no existe o está apagada no enseña nada, nunca todo.
  await publicar(5, { categorias: [["apagada", true]] });
  for (const p_categoria of ["apagada", "nada", ""]) assert.deepEqual(await buscar({ p_categoria }), { total: 0, ids: [] }, p_categoria);
});

/** De todo un poco: ocultas, pausadas, suspendidas, sin ubicación, lejos. */
async function surtido() {
  for (let n = 1; n <= 60; n += 1) {
    await publicar(n, { de: n % 3 === 0 ? TIENDA : n % 7 === 0 ? ANA : VENDE, km: (n % 14) - 2, dias: n % 5, precio: n % 9 === 0 ? null : n % 6 });
  }
  await publicar(70, { estatus: "pausado" });
  await publicar(71, { oculta: true });
  await publicar(72, { km: null });
}

test("en una zona salen las mismas que daba la función de siempre, y por cercanía en el mismo orden", async () => {
  await surtido();
  await db.exec(`INSERT INTO public.user_blocks VALUES ('${TIENDA}', '${ANA}');`);
  for (const persona of [null, VENDE, ANA, TIENDA, EQUIPO]) {
    for (const p_radio of [0, 1000, 2500, 10_000, 50_000, 90_000]) {
      const deSiempre = await como(persona, async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM public.search_nearby_products_v4($1, $2, $3,
        sort_by_distance => true, result_limit => 300) ORDER BY distance_meters, created_at DESC NULLS LAST, id DESC`, [CENTRO.p_lat, CENTRO.p_lng, p_radio])).rows);
      const ahora = await buscar({ ...CENTRO, p_radio, p_orden: "nearest", p_cuantas: 100 }, persona);
      assert.ok(ahora.total > 0 && ahora.total < 100);
      assert.deepEqual(ahora.ids, deSiempre.map((fila) => fila.id), `${persona} a ${p_radio} m`);
    }
  }
});

test("con un origen de muchas cifras redondea y da margen igual que la función de siempre", async () => {
  await surtido();
  for (let n = 0; n < 40; n += 1) {
    const [p_lat, p_lng] = [CENTRO.p_lat + 0.0137 * (n % 7 - 3) + 0.00043 * n, CENTRO.p_lng + 0.0119 * (n % 5 - 2) + 0.00037 * n];
    for (const p_radio of [1450, 3120, 6000]) {
      const { rows } = await db.query<{ n: number }>(
        "SELECT count(*)::integer AS n FROM public.search_nearby_products_v4($1, $2, $3, result_limit => 300)", [p_lat, p_lng, p_radio]);
      assert.equal((await buscar({ p_lat, p_lng, p_radio })).total, rows[0]!.n, `${p_lat}, ${p_lng} a ${p_radio} m`);
    }
  }
});

test("sin zona salen las mismas que la tabla le deja leer a cada quien", async () => {
  await surtido();
  await db.exec(`INSERT INTO public.user_blocks VALUES ('${TIENDA}', '${ANA}');`);
  for (const persona of [null, VENDE, ANA, TIENDA]) {
    const leidas = await como(persona, async (tx) => (await tx.query<{ id: string }>(
      "SELECT id FROM public.products_services WHERE estatus = 'disponible' AND is_hidden = false ORDER BY id")).rows);
    const { total, ids } = await buscar({ p_cuantas: 100 }, persona);
    assert.deepEqual([...ids].sort(), leidas.map((fila) => fila.id), String(persona));
    assert.equal(total, leidas.length);
  }
});

test("lo oculto, lo pausado, lo de una cuenta suspendida y lo de un bloqueo no salen para nadie", async () => {
  await publicar(1);
  await publicar(2, { oculta: true });
  await publicar(3, { estatus: "pausado" });
  await publicar(4, { de: TIENDA });
  // Ni a su dueño ni al equipo: buscar no es donde se revisan.
  for (const persona of [null, VENDE, EQUIPO]) assert.deepEqual(await numeros({}, persona), [4, 1]);

  for (const [quien, aQuien] of [[ANA, TIENDA], [TIENDA, ANA]]) {
    await db.exec(`DELETE FROM public.user_blocks; INSERT INTO public.user_blocks VALUES ('${quien}', '${aQuien}');`);
    for (const zona of [CENTRO, {}]) assert.deepEqual(await buscar(zona, ANA), { total: 1, ids: [pub(1)] }, "tampoco cuenta");
    assert.deepEqual(await numeros({}, VENDE), [4, 1], "a los demás no les cambia nada");
  }
  await db.exec(`UPDATE public.profiles SET is_hidden = true WHERE id = '${TIENDA}'`);
  assert.deepEqual(await numeros({}, VENDE), [1]);
});

test("el texto se busca en el título, la descripción y el nombre que enseña la cuenta, sin acentos y con cada signo tal cual", async () => {
  await publicar(1, { titulo: "Piñatas y jabón Ōkami", descripcion: "Al 50% de su precio" });
  await publicar(2, { de: TIENDA, titulo: "Maceta", descripcion: "Barro_negro" });
  await publicar(3, { titulo: "Otra cosa" });
  const con = (p_texto: string) => numeros({ p_texto });
  for (const texto of ["pinata", "inata", "PIÑATA", "piñâtás", " okami ", "jabon", "50%", "50_", "%"]) assert.deepEqual(await con(texto), [1], texto);
  for (const texto of ["jardin", "andrea", "barro_n", "barro%"]) assert.deepEqual(await con(texto), [2], texto);
  // El nombre de la persona detrás de una tienda no se busca: nadie lo ve.
  for (const texto of ["María", "\\", ".*", "o'", "b%z"]) assert.deepEqual(await con(texto), [], texto);
  assert.deepEqual(await con("   "), [3, 2, 1], "en blanco no filtra");
});

test("encuentra como escribe la gente, y no lo que no viene al caso", async () => {
  const titulos = ["Taza de barro", "Tacos al pastor", "Departamento amueblado a dos calles de la BUAP", "Reparación de celulares", "Plomería y gas",
    "Lápices de colores", "Hamburguesa doble", "Funda para iPhone 13", "Uñas acrílicas", "Una mesa con algunas marcas", "Veladora artesanal",
    "Clases de guitarra a domicilio", "Luz para tu recámara", "Ropa de niño", "Fotógrafo de bodas", "Celular Samsung", "Pan con gluten", "Pan sin gluten", "Flores para ti",
    "Pares de aretes"];
  for (const [i, titulo] of titulos.entries()) await publicar(i + 1, { titulo });
  const casos: Record<string, number[]> = {
    "tazas": [1], "taza barro": [1], "Barro, TAZA": [1], "tasa de barro": [1], "venta de tazas": [1], "taza  de  barro": [1],
    "taco": [2], "tacos pastor": [2],
    "depas": [3], "busco departamentos cerca de la buap": [3],
    "celulares": [4, 16], "celular": [4, 16], "reparar celular": [4], "reparasion de celulares": [4], "samsung celulares": [16],
    "plomero": [5], "plomeros": [5], "plomerias": [5], "plomeria gas": [5],
    "lapiz": [6], "lápiz de color": [6],
    "hamburgesas": [7], "amburguesa": [7],
    // Lo contrario de lo que pide, no.
    "pan sin gluten": [18], "panes sin gluten": [18], "pan gluten": [17, 18],
    "pares": [20], "par de aretes": [20],
    "iphone13": [8], "IPHONE 13": [8], "fundas iphone": [8],
    "uñas": [9], "uña": [9], "unas acrilicas": [9],
    "mesas": [10],
    "beladoras": [11],
    "clase guitarras": [12],
    "luces": [13],
    "ninos": [14], "ropa niña": [14],
    "fotografía": [15], "fotografia de bodas": [15],
    // Solo palabras que unen: la frase tal cual.
    "de la": [3],
    // Tienen que estar todas las palabras; con una de más, no es eso.
    "taza pastor": [], "tacos de guitarra": [], "reloj": [], "taza de vidrio": [],
  };
  for (const [texto, esperadas] of Object.entries(casos)) {
    assert.deepEqual((await numeros({ p_texto: texto })).sort((a, b) => a - b), esperadas, texto);
  }
});

test("primero las que dicen lo que se busca y luego las de la misma raíz, en cualquier orden y sea o no su categoría principal", async () => {
  await publicar(1, { titulo: "Mes de gimnasio", dias: 0, precio: 10, ventas: 9 });
  await publicar(2, { titulo: "Mesas para fiesta", dias: 5, precio: 90, km: 3, categorias: [["belleza", true], ["comida", false]] });
  for (const p_orden of ORDENES) {
    for (const filtro of [CENTRO, { ...CENTRO, p_categoria: "comida" }]) {
      assert.deepEqual(await numeros({ ...filtro, p_texto: "mesa", p_orden }), [2, 1], JSON.stringify({ filtro, p_orden }));
    }
  }
});

test("palabra por palabra se mira el principio de una descripción larguísima; la frase, en toda", async () => {
  await publicar(1, { titulo: "Varios", descripcion: `${"cosas y más cosas ".repeat(200)} Taza de barro` });
  assert.deepEqual(await numeros({ p_texto: "taza de barro" }), [1]);
  assert.deepEqual(await numeros({ p_texto: "barro taza" }), []);
});

test("el nombre de la categoría también vale, y esas van después de las que lo dicen, en cualquier orden", async () => {
  await publicar(1, { titulo: "Gelatina de limón", dias: 0, precio: 10 });
  await publicar(2, { titulo: "Comida corrida", dias: 5, precio: 90, km: 3 });
  await publicar(3, { titulo: "Corte de cabello", categorias: [["belleza", true]] });
  await publicar(4, { titulo: "Otra cosa", categorias: [["apagada", true]] });
  // «Comer» es de la misma raíz: la que lo dice sigue yendo antes que la que solo está en la categoría.
  for (const p_orden of ORDENES) {
    for (const p_texto of ["comida", "comer"]) {
      assert.deepEqual(await numeros({ p_texto, p_orden, ...CENTRO }), [2, 1], `${p_texto} ${p_orden}`);
    }
  }
  assert.deepEqual(await numeros({ p_texto: "apagada" }), [], "una categoría apagada no se busca");
  assert.deepEqual(await numeros({ p_texto: "comida limon" }), [1]);
  assert.deepEqual(await numeros({ p_texto: "belleza" }), [3]);
  assert.deepEqual(await numeros({ p_texto: "comida", p_categoria: "belleza" }), []);
  assert.deepEqual(await buscar({ p_texto: "comida", p_cuantas: 1, p_desde: 1 }), { total: 2, ids: [pub(1)] });
});

test("un texto enorme no cuelga la búsqueda", async () => {
  await muchas(300);
  const antes = performance.now();
  assert.equal((await buscar({ p_texto: "pan recién hecho ".repeat(20_000) })).total, 300);
  assert.equal((await buscar({ p_texto: "z9".repeat(200_000) })).total, 0);
  assert.ok(performance.now() - antes < 20_000, "tardó demasiado");
});

test("las de una universidad: solo de esas cuentas, y ninguna cuenta es ninguna publicación", async () => {
  await publicar(1);
  await publicar(2, { de: TIENDA, titulo: "Vende macetas" });
  await publicar(3, { de: ANA });
  assert.deepEqual(await numeros({ p_solo_de: [TIENDA, ANA] }), [3, 2]);
  assert.deepEqual(await numeros({ p_solo_de: [TIENDA, ANA], p_texto: "vende" }), [2], "el texto no mete a otras cuentas");
  for (const zona of [CENTRO, {}]) assert.deepEqual(await buscar({ ...zona, p_solo_de: [] }), { total: 0, ids: [] });
});

test("la zona se mide sobre la celda pública: mover el punto exacto dentro de ella no cambia nada", async () => {
  await publicar(1, { km: 2 });
  await publicar(2, { km: 3 });
  const probar = async () => {
    const vistas: Pagina[] = [];
    for (let metros = 1000; metros <= 5000; metros += 100) vistas.push(await buscar({ ...CENTRO, p_radio: metros, p_orden: "nearest" }));
    return vistas;
  };
  const antes = await probar();
  assert.ok(new Set(antes.map(({ total }) => total)).size > 1, "el radio sí cuenta");
  await db.exec("UPDATE public.products_services SET ubicacion_geo = point((ubicacion_geo::point)[0] + 0.0031, (ubicacion_mapa::point)[1] - 0.0042)");
  assert.deepEqual(await probar(), antes);
});

test("un dato raro no rompe la búsqueda ni la abre", async () => {
  await muchas(130);
  assert.equal((await buscar({ p_cuantas: 1_000_000 })).ids.length, 100);
  for (const p_cuantas of [0, -5]) assert.equal((await buscar({ p_cuantas })).ids.length, 1);
  assert.deepEqual(await buscar({ p_cuantas: null, p_desde: null, p_radio: null, ...CENTRO }), await buscar(CENTRO));
  assert.deepEqual(await buscar({ p_desde: -20 }), await buscar());
  assert.deepEqual(await buscar({ p_desde: 2_147_483_647 }), { total: 130, ids: [] });
  assert.equal((await buscar({ ...CENTRO, p_radio: 2_147_483_647 })).total, 130);
  for (const zona of [{ p_lat: 19 }, { p_lng: -98 }, { p_lat: 91, p_lng: 0 }, { p_lat: 0, p_lng: 181 }]) {
    await assert.rejects(buscar(zona), (error) => codigo(error) === "22023", JSON.stringify(zona));
  }
});

test("la web pide con los nombres y los tipos de la función", async () => {
  await publicar(1, { titulo: "Uñas", tipo: "servicio", precio: 350, km: 2, categorias: [["belleza", true]] });
  await publicar(2, { titulo: "Uñas", tipo: "servicio", precio: 900, km: 2, categorias: [["belleza", true]] });
  // Como PostgREST: el JSON que manda supabase-js, sin lo que va vacío, y `.single()` da el renglón o el error.
  const cliente = {
    rpc: (nombre: string, argumentos: Argumentos) => ({
      single: async () => {
        assert.equal(nombre, "buscar_publicaciones");
        return { data: await buscar(JSON.parse(JSON.stringify(argumentos)) as Argumentos, ANA), error: null };
      },
    }),
  } as unknown as Parameters<typeof buscarPublicaciones>[0];
  const escrito = { q: "UNAS", tipo: "servicio", price_min: "100", price_max: "899.5" };
  const zona = { lat: CENTRO.p_lat, lng: CENTRO.p_lng, radio: 5000 };
  assert.deepEqual(
    await buscarPublicaciones(cliente, escrito, { categoria: "belleza", soloDe: [VENDE], zona, orden: "nearest", desde: 0, cuantas: 20 }),
    { total: 1, ids: [pub(1)] },
  );
  assert.deepEqual(await buscarPublicaciones(cliente, {}, { zona: null, orden: "newest", desde: 1, cuantas: 1 }), { total: 2, ids: [pub(1)] });
});

test("la llama cualquiera, con sesión o sin ella; la zona de una publicación sigue sin leerse por la API", async () => {
  const { rows } = await db.query(`SELECT p.prosecdef, p.provolatile, p.proconfig,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS con_sesion
    FROM pg_proc p WHERE p.proname = 'buscar_publicaciones'`);
  assert.deepEqual(rows, [{ prosecdef: true, provolatile: "s", proconfig: ['search_path=""', "plan_cache_mode=force_custom_plan"], anon: true, con_sesion: true }]);
  // Las que usa por dentro no se llaman desde la API.
  const { rows: dentro } = await db.query(`SELECT count(*)::integer AS cuantas, count(*) FILTER (WHERE has_function_privilege('anon', p.oid, 'EXECUTE')
      OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))::integer AS abiertas
    FROM pg_proc p WHERE p.pronamespace = 'vicino_guard'::regnamespace AND p.proname LIKE 'buscar\\_%'`);
  assert.deepEqual(dentro, [{ cuantas: 6, abiertas: 0 }]);
  await assert.rejects(como(ANA, (tx) => tx.query("SELECT ubicacion_mapa FROM public.products_services")), (error) => codigo(error) === "42501");
});

test("se prueba la última versión: otra migración que toque el buscador va en VERSIONES y en la prueba de sinónimos", async () => {
  const nombres = (await readdir(path.join(root, "supabase/migrations"))).filter((archivo) => archivo.endsWith(".sql"))
    .map((archivo) => path.basename(archivo, ".sql")).sort();
  // Sin los comentarios: nombrarlo ahí no lo cambia.
  const textos = await Promise.all(nombres.map(async (nombre) => (await migracion(nombre)).replace(/--.*/g, "")));
  assert.deepEqual(nombres.filter((_, i) => /\bbuscar_publicaciones\b|\bvicino_guard\.buscar_/.test(textos[i]!)), VERSIONES);
});

test("se pueden repetir, no pisan una versión posterior, y su reversión deja la de antes", async () => {
  const [conPalabras, soloPaginas] = [
    ["buscar_coincide", "buscar_letras", "buscar_palabras", "buscar_publicaciones 623032", "buscar_raices"], ["buscar_publicaciones 4522ee"],
  ];
  const instaladas = await funciones();
  await publicar(1, { titulo: "Taza de barro" });
  // Son las dos primeras: fuera las que van encima.
  for (const nombre of VERSIONES.slice(2).reverse()) await revertir(nombre);
  await aplicar(POR_PALABRAS);
  assert.deepEqual(await funciones(), conPalabras);
  await assert.rejects(aplicar(POR_PAGINAS), /FRENO: buscar_publicaciones ya existe con otro cuerpo/);
  await db.exec("ROLLBACK");

  await revertir(POR_PALABRAS);
  assert.deepEqual(await funciones(), soloPaginas);
  assert.deepEqual([await numeros({ p_texto: "tazas" }), await numeros({ p_texto: "taza de" })], [[], [1]]);
  await aplicar(POR_PAGINAS);
  assert.deepEqual(await funciones(), soloPaginas);

  await revertir(POR_PAGINAS);
  assert.deepEqual(await funciones(), []);
  assert.deepEqual((await db.query("SELECT * FROM supabase_migrations.schema_migrations")).rows, []);
  await assert.rejects(aplicar(POR_PALABRAS), /FRENO: buscar_publicaciones no es la esperada/);
  await db.exec("ROLLBACK; CREATE FUNCTION public.buscar_publicaciones(p_texto text) RETURNS integer LANGUAGE sql AS 'SELECT 1'");
  for (const nombre of [POR_PAGINAS, POR_PALABRAS]) {
    await assert.rejects(aplicar(nombre), /FRENO/, nombre);
    await db.exec("ROLLBACK");
  }
  await db.exec("DROP FUNCTION public.buscar_publicaciones(text)");
  for (const nombre of VERSIONES) await aplicar(nombre);
  assert.deepEqual(await funciones(), instaladas);
});
