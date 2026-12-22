/** Topes de largo en los textos de products_services, en PGlite aislado.
 *
 * La app corta los textos de una publicacion (titulo en 120, descripcion en
 * 5000, color en 40, la galeria en 10 archivos de hasta 2048 caracteres;
 * packages/shared/src/validators/product.ts y
 * apps/web/lib/media/validate-product-gallery.ts), pero el vendedor escribe
 * products_services por PostgREST con su sesion: un INSERT o UPDATE directo se
 * salta esos topes, y la base no tenia ninguno. Esta prueba fija:
 *   - la consulta de medicion para produccion
 *     (scripts/sql/medir-largo-de-textos-de-publicaciones.sql): corre en una
 *     transaccion READ ONLY, mide bien y no imprime textos ni ids;
 *   - la migracion 20261214010500: cada tope vale para todos los roles, el
 *     tope exacto entra (tambien con emojis), una fila en el tope se sigue
 *     editando, y la migracion se niega si alguna fila ya pasa de un tope. Se
 *     puede reaplicar y revertir;
 *   - la migracion 20261221193000, que va encima: lo mismo para el tope de
 *     2048 caracteres de cada URL de la galeria.
 *
 * La base es la cadena real de migraciones que arma products_services, sin
 * PostGIS (ubicacion_geo queda como text). estado se creo fuera de banda y aqui
 * es text. authenticated escribe columna por columna, como dice CLAUDE.md, y
 * no edita categoria, que queda fija desde el INSERT (vender/actions.ts): el
 * tope de categoria se prueba con un INSERT. Las filas 31 a 33 de la medicion
 * dicen los grants de produccion. Cada intento corre con SET LOCAL ROLE y el
 * claim del JWT, como pide CLAUDE.md; cada caso vive en su propia transaccion
 * y termina en ROLLBACK.
 * Los casos describen el comportamiento SEGURO: sin la migracion
 * (SIN_ARREGLO=1) los de los huecos salen en rojo y los de control en verde.
 * MOSTRAR_MEDICION=1 imprime lo que devuelve la consulta sobre esta base.
 * Sin base remota, credenciales ni archivos .env. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const isolatedRequire = createRequire(path.join(root, "package.json"));
const { PGlite } = isolatedRequire(process.env.S04_PGLITE_MODULE ?? "@electric-sql/pglite");
const db = new PGlite();

const ARREGLO = "20261214010500_publicaciones_topes_de_largo.sql";
const MEDICION = "scripts/sql/medir-largo-de-textos-de-publicaciones.sql";
const REVERSION = "docs/rollback/20261214010500_publicaciones_topes_de_largo_rollback.sql";
const POR_URL = "20261221193000_publicaciones_tope_por_url_de_galeria.sql";
const REVERSION_POR_URL = "docs/rollback/20261221193000_publicaciones_tope_por_url_de_galeria_rollback.sql";

const V = "00000000-0000-4000-8000-000000000001"; // vendedora, duena de pv
const W = "00000000-0000-4000-8000-000000000002"; // otro vendedor
const pv = "20000000-0000-4000-8000-000000000001";
const pa = "20000000-0000-4000-8000-000000000002";
const pb = "20000000-0000-4000-8000-000000000003";

/** Un tope: su CHECK, su columna y dos valores en SQL, el que entra justo y el
 *  primero que ya no entra. La lista es la de la migracion, escrita aparte a
 *  proposito: si la migracion cambia un numero, esta prueba lo nota. */
type Tope = { restriccion: string; columna: string; enElTope: string; pasado: string };
const TEXTOS: Array<[string, number]> = [
  ["titulo", 120], ["titulo_en", 120], ["descripcion", 5000], ["descripcion_en", 5000],
  ["color", 40], ["ubicacion", 500], ["categoria", 50], ["tipo_entrega", 50],
  ["estado", 50], ["gallery_layout", 50], ["slug", 200], ["imagen_principal", 2048],
];
const TOPES: Tope[] = [
  ...TEXTOS.map(([columna, tope]) => ({
    restriccion: `products_services_${columna}_hasta_${tope}`,
    columna,
    enElTope: `repeat('x', ${tope})`,
    pasado: `repeat('x', ${tope + 1})`,
  })),
  { restriccion: "products_services_galeria_hasta_10_archivos", columna: "galeria_imagenes",
    enElTope: "array_fill('https://a.b/c.jpg'::text, ARRAY[10])",
    pasado: "array_fill('https://a.b/c.jpg'::text, ARRAY[11])" },
  // 10 archivos de 2048: 20480 en total. Pasado: 9 de 2048 y uno de 2049.
  { restriccion: "products_services_galeria_hasta_20480", columna: "galeria_imagenes",
    enElTope: "array_fill(repeat('u', 2048), ARRAY[10])",
    pasado: "array_fill(repeat('u', 2048), ARRAY[9]) || repeat('u', 2049)" },
  // {"a": "..."} mide 9 caracteres mas el contenido.
  { restriccion: "products_services_gallery_sizes_hasta_2000", columna: "gallery_sizes",
    enElTope: "jsonb_build_object('a', repeat('x', 1991))",
    pasado: "jsonb_build_object('a', repeat('x', 1992))" },
];
/** El CHECK de 20261221193000. */
const TOPE_POR_URL = "products_services_galeria_url_hasta_2048";
/** Galerias con una sola URL de mas de 2048. Caben en los 10 archivos y en los
 *  20480 del total, asi que solo puede frenarlas el tope por URL. */
const GALERIAS_PASADAS: Array<[string, string]> = [
  ["la unica", "ARRAY[repeat('u', 2049)]"],
  ["la ultima de 10", "array_fill('https://a.b/c.jpg'::text, ARRAY[9]) || repeat('u', 2049)"],
  ["de 2049 emojis", "ARRAY[repeat('\u{1F600}', 2049)]"],
  ["de 2048 y un espacio al final", "ARRAY[repeat('u', 2048) || ' ']"],
  ["de 2048 y un salto de linea al final", "ARRAY[repeat('u', 2048) || chr(10)]"],
  ["despues de un NULL", "ARRAY[NULL, repeat('u', 2049)]"],
  ["en un arreglo que empieza en el indice 5", "('[5:6]={a,' || repeat('u', 2049) || '}')::text[]"],
  ["en un arreglo de dos dimensiones", "ARRAY[ARRAY['a', 'b'], ARRAY['c', repeat('u', 2049)]]"],
];
const GALERIAS_QUE_ENTRAN: Array<[string, string]> = [
  ["10 URLs de 2048", "array_fill(repeat('u', 2048), ARRAY[10])"],
  ["una URL de 2048 emojis", "ARRAY[repeat('\u{1F600}', 2048)]"],
  ["una URL corta con un espacio al final", "ARRAY['https://a.b/c.jpg ']"],
  ["un elemento NULL", "ARRAY['https://a.b/c.jpg', NULL]"],
  ["un arreglo que empieza en el indice 5", "'[5:6]={a,b}'"],
  ["un arreglo de dos dimensiones", "ARRAY[ARRAY['a', 'b'], ARRAY['c', 'd']]"],
  ["una galeria vacia", "'{}'"],
  ["NULL", "NULL"],
];
/** Las columnas que mide la consulta (filas 30 a 34 y 41). */
const MEDIDAS = [...new Set([...TEXTOS.map(([c]) => c), "galeria_imagenes", "gallery_sizes"])];
/** Las que authenticated puede editar: todas menos categoria. */
const EDITABLES = MEDIDAS.filter((c) => c !== "categoria");

const migrationPath = (name: string) => path.join(root, "supabase/migrations", name);
const migration = (name: string) => readFile(migrationPath(name), "utf8");
const leerSiExiste = (ruta: string) => readFile(ruta, "utf8").catch(() => null);
const aplicadas: string[] = [];
async function aplicar(name: string, transformar: (sql: string) => string = (sql) => sql) {
  await db.exec(transformar(await migration(name)));
  aplicadas.push(name.slice(0, 14));
}

/** Cambia un trozo de una migracion; falla si ya no esta, para notar el cambio. */
function reemplazar(sql: string, de: string, a: string) {
  if (!sql.includes(de)) throw new Error(`no encuentro "${de}" en la migracion`);
  return sql.split(de).join(a);
}

/** La reversion trae su BEGIN/COMMIT para el SQL Editor; dentro de un caso no. */
function sinTransaccion(sql: string) {
  const limpio = sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
  if (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/im.test(limpio)) throw new Error("control de transaccion inesperado");
  return limpio;
}

/** Un archivo que el caso necesita; si falta, el caso falla en rojo. */
function requerir(sql: string | null, nombre: string): string {
  if (sql === null) throw new Error(`falta ${nombre}`);
  return sql;
}

async function scalar(sql: string, params: unknown[] = []) {
  const result = await db.query(sql, params);
  return Object.values(result.rows[0] ?? {})[0] as any;
}

type Intento = { ok: true; valor: any } | { ok: false; code: string; message: string };

/** Corre `sql` como `actor` dentro de la transaccion del caso, en un savepoint. */
async function como(actor: string | null, sql: string, params: unknown[] = [], rol = "authenticated"): Promise<Intento> {
  await db.exec(`SAVEPOINT intento; SET LOCAL ROLE ${rol};`);
  await db.query("SELECT set_config('request.jwt.claims', $1, true)",
    [JSON.stringify(actor ? { sub: actor, role: rol } : { role: rol })]);
  try {
    const valor = await scalar(sql, params);
    await db.exec("RESET ROLE; RELEASE SAVEPOINT intento;");
    return { ok: true, valor };
  } catch (error: any) {
    await db.exec("ROLLBACK TO SAVEPOINT intento; RELEASE SAVEPOINT intento;");
    return { ok: false, code: error.code, message: error.message };
  }
}

/** Corre un archivo entero como postgres, en un savepoint del caso. */
async function intentar(sql: string): Promise<Intento> {
  await db.exec("SAVEPOINT archivo");
  try {
    await db.exec(sql);
    await db.exec("RELEASE SAVEPOINT archivo");
    return { ok: true, valor: null };
  } catch (error: any) {
    await db.exec("ROLLBACK TO SAVEPOINT archivo; RELEASE SAVEPOINT archivo;");
    return { ok: false, code: error.code, message: error.message };
  }
}

function rechazado(intento: Intento, code: string, queHizo: string): string {
  if (intento.ok) throw new Error(`${queHizo}: entro y debio fallar con ${code}`);
  assert.equal(intento.code, code, `${queHizo}: fallo con ${intento.code} (${intento.message}); se esperaba ${code}`);
  return intento.message;
}

/** Fallo por el CHECK de largo que toca, no por otro. */
function rechazadoPor(intento: Intento, restriccion: string, queHizo: string) {
  const mensaje = rechazado(intento, "23514", queHizo);
  assert.ok(mensaje.includes(`"${restriccion}"`), `${queHizo}: lo freno otro CHECK (${mensaje})`);
}

/** Entro y toco su fila. Cada intento trae RETURNING id: sin esa comprobacion,
 *  un UPDATE que la RLS o los grants dejan en 0 filas tambien "entraria". */
function aceptado(intento: Intento, queHizo: string) {
  if (!intento.ok) throw new Error(`${queHizo}: fallo con ${intento.code} (${intento.message})`);
  assert.ok(intento.valor != null, `${queHizo}: no toco ninguna fila`);
  return intento.valor;
}

/** Lo que la migracion toca y lo que no debe tocar: CHECK, indices, triggers,
 *  politicas y ACL de products_services. La reversion lo tiene que dejar como
 *  estaba. */
async function estado(): Promise<Map<string, string>> {
  const { rows } = await db.query(`
    SELECT 'restriccion ' || conname AS k, convalidated::text || ' ' || pg_get_constraintdef(oid) AS v
      FROM pg_constraint WHERE conrelid = 'public.products_services'::regclass
    UNION ALL
    SELECT 'indice ' || c.relname, pg_get_indexdef(c.oid)
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE i.indrelid = 'public.products_services'::regclass
    UNION ALL
    SELECT 'trigger ' || tgname, tgenabled::text || ' ' || tgfoid::regprocedure::text
      FROM pg_trigger WHERE tgrelid = 'public.products_services'::regclass AND NOT tgisinternal
    UNION ALL
    SELECT 'politica ' || polname, polcmd::text || ' ' || coalesce(pg_get_expr(polqual, polrelid), '-')
           || ' ' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')
      FROM pg_policy WHERE polrelid = 'public.products_services'::regclass
    UNION ALL
    SELECT 'acl products_services', coalesce(relacl::text, '-') || ' rls ' || relrowsecurity::text
      FROM pg_class WHERE oid = 'public.products_services'::regclass
    UNION ALL
    SELECT 'acl products_services.' || attname, coalesce(attacl::text, '-')
      FROM pg_attribute WHERE attrelid = 'public.products_services'::regclass AND attnum > 0 AND NOT attisdropped`);
  return new Map((rows as any[]).map((r) => [r.k as string, r.v as string]));
}

function diferencias(esperado: Map<string, string>, real: Map<string, string>) {
  return [...new Set([...esperado.keys(), ...real.keys()])]
    .filter((k) => esperado.get(k) !== real.get(k))
    .map((k) => `${k}: se esperaba ${esperado.get(k) ?? "(nada)"}, quedo ${real.get(k) ?? "(nada)"}`);
}

const fallidos: string[] = [];
let pasaron = 0;
async function caso(nombre: string, run: () => Promise<void>) {
  await db.exec("BEGIN");
  try {
    await run();
    pasaron++;
    console.log(`PASS ${nombre}`);
  } catch (error: any) {
    fallidos.push(nombre);
    console.log(`FAIL ${nombre}\n     ${String(error.message).split("\n")[0]}`);
  } finally {
    await db.exec("ROLLBACK");
  }
}

/** products_services como la dejan las migraciones del repo. */
async function montarBase() {
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    -- Como el auth.uid() de Supabase: claim suelto o dentro de request.jwt.claims.
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    GRANT USAGE ON SCHEMA public, auth TO authenticated, anon, service_role;
    -- Los enums de 20260320000001 que usa la tabla.
    CREATE TYPE listing_type AS ENUM ('producto', 'servicio');
    CREATE TYPE listing_status AS ENUM ('borrador', 'disponible', 'pausado', 'agotado', 'eliminado');
    CREATE TYPE delivery_mode AS ENUM ('pickup', 'envio', 'ambos');
    CREATE TABLE profiles (id uuid PRIMARY KEY, nombre text, nombre_negocio text);
    CREATE TABLE categories (id uuid PRIMARY KEY);
    CREATE FUNCTION handle_updated_at() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
  `);

  // PGlite no trae PostGIS: ubicacion_geo queda como text, sin su indice GIST.
  const hayEspanol = Number(await scalar("SELECT count(*) FROM pg_catalog.pg_ts_config WHERE cfgname = 'spanish'")) > 0;
  await aplicar("20260320000004_products_services.sql", (sql) => {
    let s = reemplazar(sql, "geography(POINT, 4326)", "text");
    s = reemplazar(s, "CREATE INDEX idx_products_location ON products_services USING GIST(ubicacion_geo);", "");
    return hayEspanol ? s : reemplazar(s, "'spanish'", "'simple'");
  });
  await aplicar("20260411000003_expand_delivery_options.sql");
  await aplicar("20260411000007_delivery_radius.sql");
  await aplicar("20260411000008_gallery_layout.sql");
  await aplicar("20260411000009_gallery_sizes.sql");
  // Estas tres migraciones agregan una columna junto con cosas ajenas a esta
  // prueba (citas, buckets, moderacion): aqui solo su ADD COLUMN.
  await db.exec(`
    -- 20260412000001
    ALTER TABLE products_services ADD COLUMN IF NOT EXISTS allow_appointments BOOLEAN DEFAULT false;
    ALTER TABLE products_services ADD COLUMN IF NOT EXISTS appointment_start_time TIME DEFAULT '09:00';
    ALTER TABLE products_services ADD COLUMN IF NOT EXISTS appointment_end_time TIME DEFAULT '18:00';
    ALTER TABLE products_services ADD COLUMN IF NOT EXISTS appointment_duration_minutes INTEGER DEFAULT 60;
    -- 20260412000002
    ALTER TABLE products_services ADD COLUMN IF NOT EXISTS precio_negociable BOOLEAN DEFAULT false;
    -- 20260429120000
    ALTER TABLE public.products_services ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;
  `);
  await aplicar("20260529000003_add_color_column.sql");
  // estado no tiene migracion en el repo: se creo fuera de banda. La fila 30
  // de la medicion dice su tipo en produccion.
  await db.exec("ALTER TABLE public.products_services ADD COLUMN estado text;");
  await aplicar("20260819000000_products_services_modo_precio_column.sql");
  await aplicar("20260819000002_fix_generate_product_slug.sql");
  await aplicar("20260825120000_products_services_sort_order.sql");
  // Privilegios: service_role todo; anon y authenticated leen la tabla (hasta
  // 20260913140000, que pasa la lectura a columnas), y authenticated escribe
  // columna por columna lo que manda la app. categoria va en el INSERT y no en
  // el UPDATE, como en produccion (fila 33 de la medicion; ninguna migracion
  // del repo lo dice): la app la deja fija desde que se publica.
  await db.exec(`
    GRANT ALL ON products_services TO service_role;
    GRANT SELECT ON products_services TO anon, authenticated;
    GRANT INSERT (creador_id, titulo, titulo_en, descripcion, descripcion_en, slug, precio, tipo, categoria,
                  imagen_principal, galeria_imagenes, ubicacion, ubicacion_geo, tipo_entrega, estatus,
                  delivery_radius_km, gallery_layout, gallery_sizes, allow_appointments, appointment_start_time,
                  appointment_end_time, appointment_duration_minutes, precio_negociable, estado, color),
          UPDATE (titulo, titulo_en, descripcion, descripcion_en, slug, precio, tipo,
                  imagen_principal, galeria_imagenes, ubicacion, ubicacion_geo, tipo_entrega, estatus,
                  delivery_radius_km, gallery_layout, gallery_sizes, allow_appointments, appointment_start_time,
                  appointment_end_time, appointment_duration_minutes, precio_negociable, estado, color)
      ON products_services TO authenticated;
    GRANT DELETE ON products_services TO authenticated;
  `);
  await aplicar("20260913140000_ubicacion_geo_deja_de_ser_publica.sql");

  await db.query("INSERT INTO profiles(id, nombre) VALUES ($1, 'Vendedora V'), ($2, 'Vendedor W')", [V, W]);
  await db.query(`INSERT INTO products_services(id, creador_id, titulo, descripcion, precio, categoria)
    VALUES ($1, $2, 'Producto de V', 'Una descripcion corta', 30, 'otros')`, [pv, V]);
}

/** Corre la consulta de medicion y devuelve sus filas por clave. */
async function medir() {
  const { rows } = await db.query(await readFile(path.join(root, MEDICION), "utf8"));
  const filas = rows as Array<{ n: number; comprobacion: string; resultado: string }>;
  if (process.env.MOSTRAR_MEDICION) {
    for (const r of filas) console.log(`  ${r.n} | ${r.comprobacion} | ${r.resultado}`);
  }
  const fila = (clave: string) => {
    const encontrada = filas.find((r) => r.comprobacion === clave);
    if (!encontrada) throw new Error(`la medicion no trae la fila "${clave}"`);
    return encontrada.resultado;
  };
  return { filas, fila };
}

/** Las columnas en el orden de la tabla, como las lista la medicion. */
const enOrden = (columnas: string[]) => scalar(
  `SELECT string_agg(attname::text, ', ' ORDER BY attnum) FROM pg_attribute
    WHERE attrelid = 'public.products_services'::regclass AND attname = ANY($1::text[])`, [columnas]);

const fila10a21 = (columna: string, tope: number) => `${columna}: largo maximo / p99 / filas de mas de ${tope}`;

async function casosDeMedicion() {
  await caso("medicion: corre completa en una transaccion READ ONLY", async () => {
    await db.exec("SET TRANSACTION READ ONLY");
    const { filas, fila } = await medir();
    assert.equal(filas.length, 30, `se esperaban 30 filas, salieron ${filas.length}`);
    assert.match(fila("corre como"), /\(ve todas las filas de products_services\)$/);
    assert.match(fila("products_services: filas y primer y ultimo dia"), /^1 filas; del \d{4}-\d\d-\d\d al \d{4}-\d\d-\d\d$/);
    assert.equal(fila("migracion 20261214010500 (topes de largo) aplicada"), "no");
    assert.equal(fila("migracion 20261221193000 (tope por URL de la galeria) aplicada"), "no");
    // Lo que pide el encabezado de la consulta: en una base sana, todas en 0.
    for (const r of filas.filter((f) => f.n >= 10 && f.n <= 25)) {
      assert.match(r.resultado, / \/ 0$/, `fila ${r.n} (${r.comprobacion}): ${r.resultado}`);
    }
    assert.equal(fila(fila10a21("titulo", 120)), "13 / 13 / 0");
    assert.equal(fila(fila10a21("titulo_en", 120)), "- / - / 0");
    assert.match(fila("tipos de las columnas medidas"),
      /titulo text, .*galeria_imagenes text\[\], .*gallery_sizes jsonb, .*estado text/);
    assert.equal(fila("authenticated: INSERT de tabla / UPDATE de tabla"), "no / no");
    assert.equal(fila("authenticated puede INSERT en (columnas medidas)"), await enOrden(MEDIDAS));
    assert.equal(fila("authenticated puede UPDATE en (columnas medidas)"), await enOrden(EDITABLES));
    assert.equal(fila("anon puede INSERT o UPDATE en (columnas medidas)"), "(ninguna)");
    assert.equal(fila("CHECK de products_services"),
      "products_services_modo_precio_check, products_services_modo_precio_coherente, products_services_precio_check");
    assert.equal(fila("columnas medidas que ya tienen un CHECK de largo"), "(ninguna)");
    assert.equal(fila("contexto: nombre de perfil mas largo / nombre de negocio mas largo"), "11 / 0");
  });

  await caso("medicion: cuenta las filas por encima de cada tope sin imprimir textos ni ids", async () => {
    const marca = "MARCA-QUE-NO-DEBE-SALIR";
    // A: titulo de 121, descripcion de 5001, color de 41 emojis (82 unidades
    // UTF-16), 11 archivos y gallery_sizes de 2001.
    await db.query(`INSERT INTO products_services(id, creador_id, titulo, descripcion, precio, categoria, slug,
        color, galeria_imagenes, gallery_sizes)
      VALUES ($1, $2, $3, repeat('d', 5001), 10, 'otros', 'slug-a', $4,
        array_fill('https://a.b/c.jpg'::text, ARRAY[11]), jsonb_build_object('a', repeat('x', 1992)))`,
      [pa, V, marca + "x".repeat(121 - marca.length), "\u{1F600}".repeat(41)]);
    // B: titulo justo en 120 (no cuenta), slug de 201, imagen_principal de
    // 2049 y una galeria de 10 archivos con 20481 caracteres.
    await db.query(`INSERT INTO products_services(id, creador_id, titulo, descripcion, precio, categoria, slug,
        imagen_principal, galeria_imagenes)
      VALUES ($1, $2, repeat('t', 120), 'd', 10, 'otros', repeat('s', 201), repeat('i', 2049),
        array_fill(repeat('u', 2048), ARRAY[9]) || repeat('u', 2049))`, [pb, W]);
    await db.exec("SET TRANSACTION READ ONLY");
    const { filas, fila } = await medir();
    assert.match(fila("products_services: filas y primer y ultimo dia"), /^3 filas; /);
    assert.equal(fila(fila10a21("titulo", 120)), "121 / 121 / 1");
    assert.equal(fila(fila10a21("descripcion", 5000)), "5001 / 5001 / 1");
    assert.equal(fila(fila10a21("color", 40)), "41 / 41 / 1", "char_length cuenta caracteres, no bytes ni unidades UTF-16");
    assert.equal(fila(fila10a21("slug", 200)), "201 / 201 / 1");
    assert.equal(fila(fila10a21("imagen_principal", 2048)), "2049 / 2049 / 1");
    assert.equal(fila("galeria_imagenes: mas archivos en una publicacion / filas con mas de 10"), "11 / 1");
    assert.equal(fila("galeria_imagenes: URL mas larga / URLs de mas de 2048"), "2049 / 1");
    assert.equal(fila("galeria_imagenes: caracteres en total, maximo / filas de mas de 20480"), "20481 / 1");
    assert.equal(fila("gallery_sizes: largo maximo en caracteres / filas de mas de 2000"), "2001 / 1");
    const todo = JSON.stringify(filas);
    for (const prohibido of [marca, marca.toLowerCase(), "slug-a", V, W, pv, pa, pb]) {
      assert.ok(!todo.includes(prohibido), `la medicion imprimio ${prohibido}`);
    }
  });

  await caso("medicion: lista solo los triggers BEFORE ROW de INSERT o UPDATE, en orden de disparo", async () => {
    await db.exec(`
      CREATE TRIGGER aa_antes_del_titulo BEFORE UPDATE OF titulo ON products_services
        FOR EACH ROW EXECUTE FUNCTION handle_updated_at();
      CREATE TRIGGER zz_despues AFTER INSERT ON products_services FOR EACH ROW EXECUTE FUNCTION handle_updated_at();
      CREATE TRIGGER zz_al_borrar BEFORE DELETE ON products_services FOR EACH ROW EXECUTE FUNCTION handle_updated_at();
      CREATE TRIGGER zz_por_sentencia BEFORE UPDATE ON products_services
        FOR EACH STATEMENT EXECUTE FUNCTION handle_updated_at();`);
    const { fila } = await medir();
    assert.equal(fila("triggers BEFORE INSERT o UPDATE de products_services, en orden de disparo"),
      "aa_antes_del_titulo, products_updated_at, set_product_slug");
  });

  await caso("medicion: ve los privilegios de tabla y los de columna", async () => {
    await db.exec(`REVOKE INSERT (color), UPDATE (slug) ON products_services FROM authenticated;
      GRANT UPDATE (color) ON products_services TO anon;`);
    const porColumna = await medir();
    assert.equal(porColumna.fila("authenticated: INSERT de tabla / UPDATE de tabla"), "no / no");
    assert.equal(porColumna.fila("authenticated puede INSERT en (columnas medidas)"),
      await enOrden(MEDIDAS.filter((c) => c !== "color")));
    assert.equal(porColumna.fila("authenticated puede UPDATE en (columnas medidas)"),
      await enOrden(EDITABLES.filter((c) => c !== "slug")));
    assert.equal(porColumna.fila("anon puede INSERT o UPDATE en (columnas medidas)"), "color");
    // Un grant de tabla abre todas las columnas, tambien las que no tienen uno
    // propio: color en el INSERT; slug y categoria en el UPDATE.
    await db.exec(`GRANT INSERT, UPDATE ON products_services TO authenticated;
      GRANT INSERT ON products_services TO anon;`);
    const deTabla = await medir();
    assert.equal(deTabla.fila("authenticated: INSERT de tabla / UPDATE de tabla"), "SI / SI");
    for (const comprobacion of ["authenticated puede INSERT en", "authenticated puede UPDATE en", "anon puede INSERT o UPDATE en"]) {
      assert.equal(deTabla.fila(`${comprobacion} (columnas medidas)`), await enOrden(MEDIDAS), comprobacion);
    }
  });
}

/** Un UPDATE de pv: authenticated con la sesion de V, o service_role o postgres sin sesion. */
const actualizar = (columna: string, valor: string, rol = "authenticated") =>
  como(rol === "authenticated" ? V : null,
    `UPDATE public.products_services SET ${columna} = ${valor} WHERE id = $1 RETURNING id`, [pv], rol);

/** Una publicacion nueva de V con `titulo` (parametro), por INSERT directo. */
const publicar = (titulo: string) => como(V,
  `INSERT INTO public.products_services(creador_id, titulo, descripcion, precio, categoria)
   VALUES ($1, $2, 'd', 10, 'otros') RETURNING id`, [V, titulo]);

/** Lo que V escribe en la columna de un tope: un UPDATE de pv, salvo en
 *  categoria, que V no edita: esa va en una publicacion nueva. */
const directo = (t: Tope) => (EDITABLES.includes(t.columna) ? "UPDATE" : "INSERT");
const escribir = (t: Tope, valor: string) => directo(t) === "UPDATE"
  ? actualizar(t.columna, valor)
  : como(V, `INSERT INTO public.products_services(creador_id, titulo, descripcion, precio, ${t.columna})
             VALUES ($1, 't', 'd', 10, ${valor}) RETURNING id`, [V]);

async function casosDeLargo() {
  await caso("largo: un INSERT directo con un titulo de 121 caracteres falla con 23514", async () => {
    rechazadoPor(await publicar("x".repeat(121)), "products_services_titulo_hasta_120", "V publico un titulo de 121");
  });
  for (const t of TOPES) {
    await caso(`largo: ${t.restriccion}: un ${directo(t)} directo pasado del tope falla con 23514`, async () => {
      rechazadoPor(await escribir(t, t.pasado), t.restriccion, `V paso ${t.columna} del tope`);
    });
  }
  await caso("largo: los topes valen tambien para service_role y postgres", async () => {
    for (const rol of ["service_role", "postgres"]) {
      for (const t of TOPES) {
        rechazadoPor(await actualizar(t.columna, t.pasado, rol), t.restriccion, `${rol} paso ${t.columna} del tope`);
      }
    }
  });
  // La app cuenta unidades UTF-16 (zod y .length): un emoji vale 2 alli y 1
  // en char_length. La base nunca es mas estricta que la app.
  await caso("largo: el tope cuenta caracteres: entran 120 emojis de 4 bytes y 121 no", async () => {
    aceptado(await publicar("\u{1F600}".repeat(120)), "V publica un titulo de 120 emojis (480 bytes)");
    rechazadoPor(await publicar("\u{1F600}".repeat(121)), "products_services_titulo_hasta_120",
      "V publico un titulo de 121 emojis");
  });
  await caso("control: en el tope exacto entra cada columna, por escritura directa de V", async () => {
    for (const t of TOPES) aceptado(await escribir(t, t.enElTope), `V pone ${t.columna} en el tope`);
  });
  await caso("control: un titulo de 120 caracteres da un slug de 127 como mucho", async () => {
    const id = aceptado(await publicar("Ñandú Ácido " + "b".repeat(108)), "V publica un titulo de 120");
    const largo = await scalar("SELECT char_length(slug) FROM products_services WHERE id = $1", [id]);
    assert.ok(largo > 0 && largo <= 127, `el slug mide ${largo}`);
  });
  await caso("control: con todo en el tope, la publicacion se sigue editando y contando", async () => {
    await db.query(`UPDATE products_services SET ${TOPES
      .filter((t) => t.restriccion !== "products_services_galeria_hasta_10_archivos")
      .map((t) => `${t.columna} = ${t.enElTope}`).join(", ")} WHERE id = $1`, [pv]);
    aceptado(await actualizar("precio", "45"), "V cambia el precio");
    aceptado(await actualizar("estatus", "'pausado'"), "V pausa la publicacion");
    aceptado(await actualizar("ventas_count", "ventas_count + 1", "service_role"), "service_role suma una venta");
  });
  await caso("control: NULL pasa en las columnas opcionales", async () => {
    for (const columna of ["titulo_en", "descripcion_en", "color", "ubicacion", "tipo_entrega", "estado",
      "gallery_layout", "slug", "imagen_principal", "galeria_imagenes", "gallery_sizes"]) {
      aceptado(await actualizar(columna, "NULL"), `V deja ${columna} en NULL`);
    }
  });
  await caso("tope: sin filas por encima, los CHECK se pueden validar despues (VALIDATE CONSTRAINT)", async () => {
    for (const t of TOPES) {
      await db.exec(`ALTER TABLE public.products_services VALIDATE CONSTRAINT ${t.restriccion}`);
    }
    assert.equal(Number(await scalar(
      "SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.products_services'::regclass AND conname = ANY($1::text[]) AND convalidated",
      [TOPES.map((t) => t.restriccion)])), TOPES.length);
  });
}

/** Lo que la migracion exige y como se deshace. */
async function casosDeLaMigracion(arreglo: string | null, reversion: string | null,
                                  antes: Map<string, string>, con: Map<string, string>) {
  /** La lista "nombre (filas)" del aviso de la migracion. */
  const fuera = (mensaje: string) => /por encima del tope en: (.*)\. Con el CHECK/.exec(mensaje)?.[1] ?? mensaje;
  for (const t of TOPES) {
    await caso(`migracion: se niega si una fila ya pasa de ${t.restriccion}`, async () => {
      await db.exec(sinTransaccion(requerir(reversion, REVERSION)));
      await db.query(`UPDATE products_services SET ${t.columna} = ${t.pasado} WHERE id = $1`, [pv]);
      const mensaje = rechazado(await intentar(requerir(arreglo, ARREGLO)), "P0001",
        `la migracion se aplico con ${t.columna} por encima del tope`);
      assert.equal(fuera(mensaje), `${t.restriccion} (1)`);
    });
  }
  await caso("migracion: el aviso cuenta las filas fuera de cada tope", async () => {
    await db.exec(sinTransaccion(requerir(reversion, REVERSION)));
    // Con slug propio: sin el, set_product_slug lo arma del titulo y mediria
    // 307, y el aviso nombraria tambien el tope del slug.
    await db.query(`INSERT INTO products_services(id, creador_id, titulo, descripcion, precio, categoria, color, slug)
      VALUES ($1, $2, repeat('x', 300), 'd', 10, 'otros', repeat('c', 41), 'slug-a')`, [pa, W]);
    await db.query("UPDATE products_services SET titulo = repeat('x', 121) WHERE id = $1", [pv]);
    const mensaje = rechazado(await intentar(requerir(arreglo, ARREGLO)), "P0001", "la migracion se aplico");
    assert.equal(fuera(mensaje), "products_services_titulo_hasta_120 (2), products_services_color_hasta_40 (1)");
  });
  await caso("migracion: cierra products_services antes de revisar las filas, con lock_timeout", async () => {
    const sql = requerir(arreglo, ARREGLO);
    const candado = sql.indexOf("LOCK TABLE public.products_services IN ACCESS EXCLUSIVE MODE");
    assert.ok(candado >= 0 && candado < sql.indexOf("DO $topes$"),
      "sin el candado antes de la revision, una fila larga podria entrar entre la revision y el CHECK");
    await db.exec(sql);
    assert.equal(await scalar("SELECT current_setting('lock_timeout')"), "5s");
    assert.equal(Number(await scalar(`SELECT count(*) FROM pg_locks
      WHERE relation = 'public.products_services'::regclass AND mode = 'AccessExclusiveLock' AND granted`)), 1);
  });
  await caso("medicion: tras la migracion ve los CHECK, sus columnas y la marca de la migracion", async () => {
    const { fila } = await medir();
    assert.equal(fila("migracion 20261214010500 (topes de largo) aplicada"), "si");
    const checks = fila("CHECK de products_services");
    for (const t of TOPES) assert.ok(checks.includes(`${t.restriccion} (NOT VALID)`), `falta ${t.restriccion}: ${checks}`);
    assert.equal(fila("columnas medidas que ya tienen un CHECK de largo"), await enOrden(MEDIDAS));
  });
  await caso("idempotencia: aplicar la migracion otra vez no cambia nada", async () => {
    await db.exec(requerir(arreglo, ARREGLO));
    const otraVez = diferencias(con, await estado());
    assert.deepEqual(otraVez, [], `la segunda aplicacion cambio algo:\n${otraVez.join("\n")}`);
  });
  await caso("reversion: deja products_services como antes y la migracion se puede reaplicar", async () => {
    await db.exec(sinTransaccion(requerir(reversion, REVERSION)));
    const tras = diferencias(antes, await estado());
    assert.deepEqual(tras, [], `la reversion no deja todo como estaba:\n${tras.join("\n")}`);
    await db.exec(requerir(arreglo, ARREGLO));
    const reaplicada = diferencias(con, await estado());
    assert.deepEqual(reaplicada, [], `reaplicar tras revertir no da lo mismo:\n${reaplicada.join("\n")}`);
  });
}

/** El tope por URL de la galeria, encima de los de 20261214010500. */
async function casosDelTopePorUrl({ arreglo, reversion, antes, con }: Aplicado) {
  for (const [cual, galeria] of GALERIAS_PASADAS) {
    await caso(`url: una URL de mas de 2048 (${cual}) falla con 23514, la mande quien la mande`, async () => {
      for (const rol of ["authenticated", "service_role", "postgres"]) {
        rechazadoPor(await actualizar("galeria_imagenes", galeria, rol), TOPE_POR_URL, `${rol} guardo una URL ${cual}`);
      }
    });
  }
  await caso("url: un INSERT directo con una URL de 2049 falla con 23514", async () => {
    rechazadoPor(await como(V,
      `INSERT INTO public.products_services(creador_id, titulo, descripcion, precio, categoria, galeria_imagenes)
       VALUES ($1, 't', 'd', 10, 'otros', ARRAY[repeat('u', 2049)]) RETURNING id`, [V]),
    TOPE_POR_URL, "V publico una URL de 2049");
  });
  await caso("control: las demas galerias entran, se guardan tal cual y la fila se sigue editando", async () => {
    for (const [cual, galeria] of GALERIAS_QUE_ENTRAN) {
      aceptado(await actualizar("galeria_imagenes", galeria), `V guarda ${cual}`);
      aceptado(await actualizar("precio", "45"), `V cambia el precio con ${cual}`);
      assert.equal(await scalar(`SELECT galeria_imagenes IS NOT DISTINCT FROM (${galeria})::text[]
        FROM products_services WHERE id = $1`, [pv]), true, `la galeria no quedo como se mando: ${cual}`);
    }
  });
  await caso("migracion por URL: se niega si una publicacion ya trae una URL de mas de 2048", async () => {
    await db.exec(sinTransaccion(requerir(reversion, REVERSION_POR_URL)));
    aceptado(await actualizar("galeria_imagenes", "ARRAY['a', repeat('u', 2049)]"), "sin el tope, V guarda una URL de 2049");
    rechazadoPor(await intentar(requerir(arreglo, POR_URL)), TOPE_POR_URL, "la migracion se aplico");
  });
  await caso("migracion por URL: espera el candado 5 s como mucho y deja el CHECK validado", async () => {
    await db.exec(requerir(arreglo, POR_URL));
    assert.equal(await scalar("SELECT current_setting('lock_timeout')"), "5s");
    assert.equal(await scalar(`SELECT convalidated FROM pg_constraint
      WHERE conrelid = 'public.products_services'::regclass AND conname = $1`, [TOPE_POR_URL]), true);
  });
  await caso("medicion: tras la migracion por URL ve su CHECK y su marca", async () => {
    const { fila } = await medir();
    assert.equal(fila("migracion 20261221193000 (tope por URL de la galeria) aplicada"), "si");
    const checks = fila("CHECK de products_services").split(", ");
    assert.ok(checks.includes(TOPE_POR_URL), `falta ${TOPE_POR_URL} o no esta validado: ${checks.join(", ")}`);
  });
  await caso("migracion por URL: se puede reaplicar, revertir y volver a aplicar", async () => {
    await db.exec(requerir(arreglo, POR_URL));
    assert.deepEqual(diferencias(con, await estado()), [], "la segunda aplicacion cambio algo");
    await db.exec(sinTransaccion(requerir(reversion, REVERSION_POR_URL)));
    assert.deepEqual(diferencias(antes, await estado()), [], "la reversion no deja todo como estaba");
    await db.exec(requerir(arreglo, POR_URL));
    assert.deepEqual(diferencias(con, await estado()), [], "reaplicar tras revertir no da lo mismo");
  });
}

/** Una migracion, su reversion y el estado de la tabla antes y despues de ella. */
type Aplicado = { arreglo: string | null; reversion: string | null; antes: Map<string, string>; con: Map<string, string> };

/** Aplica la migracion como scripts/apply-migration.mjs: el archivo entero en
 *  una transaccion. Con SIN_ARREGLO=1, o si falta el archivo, no aplica nada. */
async function aplicarArreglo(nombre: string, rutaReversion: string): Promise<Aplicado> {
  const arreglo = process.env.SIN_ARREGLO ? null : await leerSiExiste(migrationPath(nombre));
  const reversion = process.env.SIN_ARREGLO ? null : await leerSiExiste(path.join(root, rutaReversion));
  const antes = await estado();
  if (arreglo) {
    await db.exec(`BEGIN;\n${arreglo}\n;COMMIT;`);
    await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1)", [nombre.slice(0, 14)]);
  } else {
    console.log(`\n(sin ${nombre}: los casos de los huecos deben salir en rojo)\n`);
  }
  return { arreglo, reversion, antes, con: await estado() };
}

async function main() {
  await montarBase();
  await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);");
  for (const version of aplicadas) {
    await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1) ON CONFLICT DO NOTHING", [version]);
  }

  // La medicion va antes de la migracion: siembra filas por encima de los topes.
  await casosDeMedicion();

  const topes = await aplicarArreglo(ARREGLO, REVERSION);
  await casosDeLargo();
  await casosDeLaMigracion(topes.arreglo, topes.reversion, topes.antes, topes.con);
  await casosDelTopePorUrl(await aplicarArreglo(POR_URL, REVERSION_POR_URL));

  console.log(`\n${pasaron} pasaron, ${fallidos.length} fallaron`);
  if (fallidos.length) {
    console.log(`FALLARON:\n - ${fallidos.join("\n - ")}`);
    process.exitCode = 1;
  }
  await db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
