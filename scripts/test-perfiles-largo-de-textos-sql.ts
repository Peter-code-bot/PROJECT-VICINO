/** Topes de largo en los textos de profiles, en PGlite aislado.
 *
 * La app valida los textos del perfil (nombre y nombre del negocio hasta 100,
 * bio hasta 500, descripcion del negocio hasta 1000...;
 * packages/shared/src/validators/profile.ts) y la base los hace cumplir por
 * cualquier camino que escriba un perfil: el RPC de edicion
 * (update_profile_and_pause_products), el UPDATE directo de foto y fcm_token,
 * el INSERT de service_role (las semillas) y el alta, que copia el nombre y la
 * foto de la metadata de la cuenta. La persona ya no inserta su propia fila:
 * se lo quito 20261214014119. Esta prueba fija:
 *   - la consulta de medicion para produccion
 *     (scripts/sql/medir-largo-de-textos-de-perfiles.sql): corre en una
 *     transaccion READ ONLY, mide bien, reconoce la version de
 *     handle_new_user y no imprime textos, ids ni correos;
 *   - la migracion 20261221182000: cada tope vale para todos los roles y por
 *     cada camino; el alta recorta el nombre y deja sin foto una URL demasiado
 *     larga, en vez de fallar; la migracion se niega si alguna fila ya pasa de
 *     un tope, si handle_new_user no es la version que conoce o si ningun
 *     trigger activo de auth.users la llama. Se puede reaplicar y revertir;
 *   - el repo: otra migracion que redefina handle_new_user conserva el recorte.
 *
 * La base es la cadena real de migraciones que arma profiles y su alta, mas el
 * RPC real de edicion del perfil (20260826390000, envuelto en 20261011120000).
 * Cada intento corre con SET LOCAL ROLE y el claim del JWT, como pide
 * CLAUDE.md; cada caso vive en su propia transaccion y termina en ROLLBACK.
 * Los casos describen el comportamiento SEGURO: sin la migracion
 * (SIN_ARREGLO=1) los de los huecos salen en rojo y los de medicion y control
 * en verde. MOSTRAR_MEDICION=1 imprime lo que devuelve la consulta sobre esta
 * base. Sin base remota, credenciales ni archivos .env. */
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const isolatedRequire = createRequire(path.join(root, "package.json"));
const { PGlite } = isolatedRequire(process.env.S04_PGLITE_MODULE ?? "@electric-sql/pglite");
const db = new PGlite();

const ARREGLO = "20261221182000_perfiles_topes_de_largo.sql";
const MEDICION = "scripts/sql/medir-largo-de-textos-de-perfiles.sql";
const REVERSION = "docs/rollback/20261221182000_perfiles_topes_de_largo_rollback.sql";
/** La version de handle_new_user que la migracion reemplaza. */
const ALTA_ANTERIOR = "20260714000001_fix_handle_new_user_fail_loudly.sql";
/** Todas las que la definian antes de los topes, en orden. */
const ALTAS_ANTERIORES = ["20260320000002_profiles.sql", "20260327000002_fix_signup_and_rls.sql", ALTA_ANTERIOR];

const V = "00000000-0000-4000-8000-000000000001"; // vendedora: edita su perfil
const W = "00000000-0000-4000-8000-000000000002"; // otra persona
const X = "00000000-0000-4000-8000-000000000003"; // se queda sin perfil y se lo insertan
const Y = "00000000-0000-4000-8000-000000000004"; // se registra con metadata larga
/** Las altas de cada caso. */
const nueva = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Por donde se escribe cada columna: la persona, por el RPC de edicion del
 *  perfil o con el UPDATE directo (solo foto y fcm_token tienen grant), y
 *  service_role, que inserta filas enteras (las doce). */
type Camino = "el RPC de edicion" | "UPDATE directo" | "INSERT de service_role";
const RPC: Camino = "el RPC de edicion";
const UPDATE: Camino = "UPDATE directo";
const INSERT: Camino = "INSERT de service_role";

/** Un tope: su CHECK, su columna, su numero y los caminos que la escriben.
 *  La lista es la de la migracion, escrita aparte a proposito: si la migracion
 *  cambia un numero, esta prueba lo nota. */
type Tope = { restriccion: string; columna: string; tope: number; caminos: Camino[] };
const TOPES: Tope[] = ([
  ["nombre", 100, [RPC, INSERT]],
  ["display_name", 100, [INSERT]],
  ["nombre_negocio", 100, [RPC, INSERT]],
  ["bio", 500, [RPC, INSERT]],
  ["descripcion_negocio", 1000, [RPC, INSERT]],
  ["metodos_pago_aceptados", 500, [RPC, INSERT]],
  ["ubicacion", 200, [RPC, INSERT]],
  ["telefono", 30, [INSERT]],
  ["categoria_negocio", 50, [INSERT]],
  ["seller_type", 50, [INSERT]],
  ["foto", 2048, [RPC, UPDATE, INSERT]],
  ["fcm_token", 2048, [UPDATE, INSERT]],
] as Array<[string, number, Camino[]]>).map(([columna, tope, caminos]) => ({
  restriccion: `profiles_${columna}_hasta_${tope}`, columna, tope, caminos,
}));
/** Las columnas que mide la consulta (filas 10 a 21 y 30 a 34). */
const MEDIDAS = TOPES.map((t) => t.columna);

const migrationPath = (name: string) => path.join(root, "supabase/migrations", name);
const migration = (name: string) => readFile(migrationPath(name), "utf8");
const leerSiExiste = (ruta: string) => readFile(ruta, "utf8").catch(() => null);
const aplicadas: string[] = [];
async function aplicar(name: string) {
  await db.exec(await migration(name));
  aplicadas.push(name.slice(0, 14));
}

/** El trozo de `sql` que va de `desde` hasta el primer `hasta` que le sigue,
 *  ambos incluidos; falla si no esta, para notar que la migracion cambio. */
function trozo(sql: string, desde: string, hasta: string) {
  const inicio = sql.indexOf(desde);
  const fin = inicio < 0 ? -1 : sql.indexOf(hasta, inicio);
  if (fin < 0) throw new Error(`no encuentro "${desde}" ... "${hasta}" en la migracion`);
  return sql.slice(inicio, fin + hasta.length);
}

/** El cuerpo de handle_new_user tal como lo deja `nombre` (entre sus $$). */
async function cuerpoDeAlta(nombre: string) {
  const sql = await migration(nombre);
  const inicio = sql.search(/FUNCTION (public\.)?handle_new_user\(\)/);
  const abre = inicio < 0 ? -1 : sql.indexOf("$$", inicio);
  const cierra = abre < 0 ? -1 : sql.indexOf("$$", abre + 2);
  if (cierra < 0) throw new Error(`no encuentro el cuerpo de handle_new_user en ${nombre}`);
  return sql.slice(abre + 2, cierra);
}

/** Reemplaza handle_new_user con `cuerpo`, con el resto de su definicion viva. */
const ponerAlta = (cuerpo: string) => db.exec(`CREATE OR REPLACE FUNCTION public.handle_new_user()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $cuerpo$${cuerpo}$cuerpo$;`);

/** El CREATE FUNCTION de handle_new_user que trae `sql` (el ultimo, si hay
 *  varios), listo para correr; null si no trae. Los comentarios no cuentan. */
function definicionDeAlta(nombre: string, sql: string): string | null {
  const codigo = sql.replace(/^\s*--.*$|--[^'\n]*$|\/\*[\s\S]*?\*\//gm, "");
  const inicio = [...codigo.matchAll(
    /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?=(?:"?public"?\s*\.\s*)?"?handle_new_user"?\s*\()/gi)].pop();
  if (!inicio) return null;
  const resto = codigo.slice(inicio.index + inicio[0].length);
  const definicion = /^[\s\S]*?\bAS\s+(\$\w*\$)[\s\S]*?\1[^;]*;/i.exec(resto)?.[0];
  if (!definicion) throw new Error(`no se leer la definicion de handle_new_user en ${nombre}`);
  return `CREATE OR REPLACE FUNCTION ${definicion}`;
}

/** La reversion trae su BEGIN/COMMIT para el SQL Editor; dentro de un caso no. */
function sinTransaccion(sql: string) {
  const limpio = sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
  // El BEGIN de un cuerpo plpgsql ($$ ... $$ o $etiqueta$ ... $etiqueta$) no es
  // control de transaccion: la revision mira el archivo sin esos cuerpos.
  const fueraDeCuerpos = limpio.replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, "");
  if (/^\s*(BEGIN|COMMIT|ROLLBACK|END|START\s+TRANSACTION)\b/im.test(fueraDeCuerpos)) {
    throw new Error("control de transaccion inesperado");
  }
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

/** Entro y toco su fila. Cada intento devuelve algo de la fila (RETURNING id o
 *  el jsonb del RPC): sin esa comprobacion, un UPDATE que la RLS o los grants
 *  dejan en 0 filas tambien "entraria". */
function aceptado(intento: Intento, queHizo: string) {
  if (!intento.ok) throw new Error(`${queHizo}: fallo con ${intento.code} (${intento.message})`);
  assert.ok(intento.valor != null, `${queHizo}: no toco ninguna fila`);
  return intento.valor;
}

/** Valores validos para el RPC de edicion, que reescribe el perfil entero. */
const PERFIL_VALIDO: Record<string, string | null> = {
  nombre: "Vendedora V", bio: "Hola", foto: "https://a.b/v.jpg", ubicacion: "Puebla",
  nombre_negocio: "Tienda V", descripcion_negocio: "Vendo cosas", metodos_pago_aceptados: "Efectivo",
};

/** V edita su perfil por el RPC de la app, con `columna` = `valor` y lo demas
 *  valido. Como vendedora de negocio, para que el RPC guarde los campos de la
 *  tienda. */
function editarPerfil(columna: string, valor: string | null) {
  const p = { ...PERFIL_VALIDO, [columna]: valor };
  return como(V, `SELECT public.update_profile_and_pause_products(p_user_id => $1, p_nombre => $2, p_bio => $3,
      p_foto => $4, p_ubicacion => $5, p_es_vendedor => true, p_seller_type => 'business',
      p_nombre_negocio => $6, p_descripcion_negocio => $7, p_metodos_pago_aceptados => $8)`,
  [V, p.nombre, p.bio, p.foto, p.ubicacion, p.nombre_negocio, p.descripcion_negocio, p.metodos_pago_aceptados]);
}

/** Un UPDATE directo de la fila de V: authenticated con su sesion, o
 *  service_role o postgres sin sesion. */
const actualizar = (columna: string, valor: string | null, rol = "authenticated") =>
  como(rol === "authenticated" ? V : null,
    `UPDATE public.profiles SET ${columna} = $2 WHERE id = $1 RETURNING id`, [V, valor], rol);

/** El perfil de X, que no lo tiene (como tras delete_user_data, que borra el
 *  perfil antes que la cuenta): lo inserta service_role, o X con su sesion. */
async function insertarFila(columna: string, valor: string | null, rol = "service_role") {
  await db.query("DELETE FROM public.profiles WHERE id = $1", [X]);
  const columnas = columna === "nombre" ? ["nombre"] : ["nombre", columna];
  const valores = columna === "nombre" ? [valor] : ["Persona X", valor];
  return como(rol === "authenticated" ? X : null, `INSERT INTO public.profiles (id, email, ${columnas.join(", ")})
    VALUES ($1, 'x@example.test', ${valores.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id`,
  [X, ...valores], rol);
}

const porCamino = (camino: Camino, columna: string, valor: string | null) =>
  camino === RPC ? editarPerfil(columna, valor)
    : camino === UPDATE ? actualizar(columna, valor)
      : insertarFila(columna, valor);

/** Un alta como la de GoTrue: la fila de auth.users dispara handle_new_user.
 *  Devuelve lo que el alta copio al perfil. */
async function alta(id: string, email: string, metadata: Record<string, unknown> | null) {
  await db.query("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)",
    [id, email, metadata === null ? null : JSON.stringify(metadata)]);
  const { rows } = await db.query("SELECT email, nombre, foto FROM public.profiles WHERE id = $1", [id]);
  return rows[0] as { email: string; nombre: string; foto: string } | undefined;
}

/** Que les pasa a las altas con textos largos si handle_new_user es
 *  `definicion`. Vacio: conserva el recorte. */
async function fallosConElAlta(definicion: string): Promise<string[]> {
  const largo = "n".repeat(300);
  const altas: Array<[string, Record<string, string>, string]> = [
    ["un full_name de 300", { full_name: largo }, largo.slice(0, 100)],
    ["un name de 300", { name: largo }, largo.slice(0, 100)],
    ["una foto de 3000", { full_name: "Ana", avatar_url: "https://a.b/".padEnd(3000, "p") }, "Ana"],
  ];
  const fallos: string[] = [];
  for (const [i, [cual, metadata, nombre]] of altas.entries()) {
    await db.exec("SAVEPOINT otra_alta");
    try {
      await db.exec(definicion);
      const perfil = await alta(nueva(50 + i), `otra${i}@example.test`, metadata);
      if (perfil?.nombre !== nombre || perfil.foto.length > 2048) {
        fallos.push(`con ${cual} guarda un nombre de ${perfil?.nombre.length ?? 0} y una foto de ${perfil?.foto.length ?? 0}`);
      }
    } catch (error: any) {
      fallos.push(`con ${cual} el alta falla (${error.code} ${error.message})`);
    }
    await db.exec("ROLLBACK TO SAVEPOINT otra_alta; RELEASE SAVEPOINT otra_alta;");
  }
  return fallos;
}

/** Lo que esta mal en cada migracion que redefine handle_new_user. El numero no
 *  dice cual entra despues a produccion: una con numero menor tambien cuenta. */
async function revisarAltas(redefiniciones: Array<[nombre: string, definicion: string]>): Promise<string[]> {
  const mal: string[] = [];
  for (const [nombre, definicion] of redefiniciones) {
    if (nombre < ARREGLO) {
      mal.push(`${nombre} va antes que ${ARREGLO}, que se negaria en una base armada desde el repo: hay que `
        + "renumerarla; si ya esta en produccion, la de los topes tiene que partir de ella y va en ALTAS_ANTERIORES");
    }
    mal.push(...(await fallosConElAlta(definicion)).map((fallo) => `${nombre}: ${fallo}`));
  }
  return mal;
}

/** Lo que la migracion toca y lo que no debe tocar: CHECK, indices, triggers,
 *  politicas y ACL de profiles, el trigger de alta y handle_new_user (su
 *  cuerpo con los espacios normalizados, como lo compara la migracion). La
 *  reversion lo tiene que dejar como estaba. */
async function estado(): Promise<Map<string, string>> {
  const { rows } = await db.query(`
    SELECT 'restriccion ' || conname AS k, convalidated::text || ' ' || pg_get_constraintdef(oid) AS v
      FROM pg_constraint WHERE conrelid = 'public.profiles'::regclass
    UNION ALL
    SELECT 'indice ' || c.relname, pg_get_indexdef(c.oid)
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE i.indrelid = 'public.profiles'::regclass
    UNION ALL
    SELECT 'trigger ' || tgrelid::regclass::text || ' ' || tgname, tgenabled::text || ' ' || tgfoid::regprocedure::text
      FROM pg_trigger WHERE tgrelid IN ('public.profiles'::regclass, 'auth.users'::regclass) AND NOT tgisinternal
    UNION ALL
    SELECT 'politica ' || polname, polcmd::text || ' ' || coalesce(pg_get_expr(polqual, polrelid), '-')
           || ' ' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')
      FROM pg_policy WHERE polrelid = 'public.profiles'::regclass
    UNION ALL
    SELECT 'acl profiles', coalesce(relacl::text, '-') || ' rls ' || relrowsecurity::text
      FROM pg_class WHERE oid = 'public.profiles'::regclass
    UNION ALL
    SELECT 'acl profiles.' || attname, coalesce(attacl::text, '-')
      FROM pg_attribute WHERE attrelid = 'public.profiles'::regclass AND attnum > 0 AND NOT attisdropped
    UNION ALL
    SELECT 'funcion ' || oid::regprocedure::text,
           md5(btrim(regexp_replace(prosrc, '\\s+', ' ', 'g'))) || ' definer ' || prosecdef::text
           || ' ' || coalesce(array_to_string(proconfig, ';'), '-') || ' ' || coalesce(proacl::text, '-')
      FROM pg_proc WHERE proname = 'handle_new_user'`);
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

/** profiles y su alta como las dejan las migraciones del repo. */
async function montarBase() {
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    -- Como en Supabase: lo que postgres crea en public nace con todos los
    -- privilegios para los tres roles. Por eso 20260826171000 y 20260826240000
    -- tienen que quitar el INSERT y el UPDATE de tabla.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE SCHEMA auth;
    -- Las columnas de GoTrue que un alta puede leer.
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, phone text, raw_app_meta_data jsonb,
                             raw_user_meta_data jsonb, created_at timestamptz DEFAULT now());
    -- Como el auth.uid() de Supabase: claim suelto o dentro de request.jwt.claims.
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    GRANT USAGE ON SCHEMA public, auth TO authenticated, anon, service_role;
    -- Lo que 20260320000002 usa de 20260320000001.
    CREATE TYPE trust_level AS ENUM ('nuevo', 'verificado', 'confiable', 'estrella', 'elite');
    CREATE TYPE app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE FUNCTION handle_updated_at() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
    -- 20260327000002 le pone una politica.
    CREATE TABLE trust_level_verification (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
  `);

  await aplicar("20260320000002_profiles.sql");
  await aplicar("20260327000002_fix_signup_and_rls.sql");
  await aplicar("20260411000004_seller_type.sql");
  // 20260412000002 trae tambien un bucket de storage y una columna de
  // publicaciones: aqui solo su columna de profiles.
  await db.exec("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ DEFAULT NOW();");
  await aplicar("20260604000001_add_fcm_token.sql");
  await aplicar("20260629000001_add_onboarding_column.sql");
  await aplicar(ALTA_ANTERIOR);
  await aplicar("20260826171000_profiles_insert_table_revoke_then_columns.sql");
  await aplicar("20260826240000_reconciliar_column_locks_de_profiles.sql");
  await aplicar("20260826250000_profiles_username_editable.sql");
  await aplicar("20261214014119_el_cliente_no_crea_perfiles.sql");

  // La edicion del perfil: el cuerpo de 20260826390000 y el envoltorio de
  // 20261011120000, que lo renombra a _internal. Lo demas de esas migraciones
  // (onboarding, confirmacion legal) no cambia estos topes: el onboarding ya
  // limita y recorta lo que guarda.
  await db.exec(`
    CREATE TABLE products_services (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creador_id uuid, estatus text);
    -- La confirmacion legal vive en 20261011120000; aqui siempre esta confirmada.
    CREATE FUNCTION public.exigir_confirmacion_legal() RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
  `);
  await db.exec(trozo(await migration("20260826390000_argumentos_opcionales_para_que_el_codegen_diga_la_verdad.sql"),
    "CREATE OR REPLACE FUNCTION public.update_profile_and_pause_products(", "$function$;"));
  await db.exec(trozo(await migration("20261011120000_confirmacion_cuenta_y_checkpoint.sql"),
    "ALTER FUNCTION public.update_profile_and_pause_products(", "TO authenticated;"));

  await alta(V, "v@example.test", { full_name: "Vendedora V" });
  await alta(W, "w@example.test", { name: "Vendedor W" });
  await alta(X, "x@example.test", { full_name: "Persona X" });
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
    WHERE attrelid = 'public.profiles'::regclass AND attname = ANY($1::text[])`, [columnas]);

const fila10a21 = (columna: string, tope: number) => `${columna}: largo maximo / p99 / filas de mas de ${tope}`;
const FILA_ALTA = "handle_new_user: version del cuerpo / SECURITY DEFINER / config";
const FILA_TRIGGERS_DE_AUTH = "triggers de auth.users y su funcion";
const FILA_TOPES_APLICADA = "migracion perfiles_topes_de_largo (topes de perfiles) aplicada";
const FILA_OTRAS_MIGRACIONES = "contexto: migraciones publicaciones_topes_de_largo (topes de publicaciones)"
  + " / mensajes_largo_y_ritmo (tope de messages) aplicadas";

async function casosDeMedicion() {
  await caso("medicion: corre completa en una transaccion READ ONLY", async () => {
    await db.exec("SET TRANSACTION READ ONLY");
    const { filas, fila } = await medir();
    assert.equal(filas.length, 33, `se esperaban 33 filas, salieron ${filas.length}`);
    assert.equal(fila("corre como"), "postgres (ve todas las filas de profiles)");
    assert.match(fila("profiles: filas y primer y ultimo dia"), /^3 filas; del \d{4}-\d\d-\d\d al \d{4}-\d\d-\d\d$/);
    assert.match(fila("profiles: tamano en disco (tabla, indices y toast)"), /^\d+ (bytes|kB|MB)$/);
    assert.equal(fila(FILA_TOPES_APLICADA), "no");
    assert.equal(fila(FILA_OTRAS_MIGRACIONES), "no / no");
    // Lo que pide el encabezado de la consulta: en una base sana, todas en 0.
    for (const r of filas.filter((f) => f.n >= 10 && f.n <= 21)) {
      assert.match(r.resultado, / \/ 0$/, `fila ${r.n} (${r.comprobacion}): ${r.resultado}`);
    }
    assert.equal(fila(fila10a21("nombre", 100)), "11 / 11 / 0");
    assert.equal(fila(fila10a21("display_name", 100)), "- / - / 0");
    assert.equal(fila(fila10a21("seller_type", 50)), "6 / 6 / 0");
    assert.equal(fila(fila10a21("foto", 2048)), "0 / 0 / 0", "el alta guarda '' cuando no hay foto");
    assert.equal(fila("contexto: foto de mas de 500, lo que rechaza la app (filas)"), "0");
    assert.equal(fila("contexto, sin tope: email / user_id, largo maximo"), "14 / 8");
    assert.equal(fila("contexto: cuentas en auth.users"), "3");
    assert.equal(fila("contexto: nombre en la metadata de auth.users, largo maximo / cuentas de mas de 100"), "11 / 0");
    assert.equal(fila("contexto: avatar_url en la metadata de auth.users, largo maximo / cuentas de mas de 2048"), "0 / 0");
    assert.equal(fila("tipos de las columnas medidas"),
      (await enOrden(MEDIDAS)).split(", ").map((c: string) => `${c} text`).join(", "));
    assert.equal(fila("authenticated: INSERT de tabla / UPDATE de tabla"), "no / no");
    assert.equal(fila("authenticated puede INSERT en (columnas medidas)"), "(ninguna)");
    assert.equal(fila("authenticated puede UPDATE en (columnas medidas)"), "foto, fcm_token");
    assert.equal(fila("anon puede INSERT o UPDATE en (columnas medidas)"), "(ninguna)");
    assert.equal(fila(FILA_ALTA), "20260714000001 / si / search_path public, pg_temp");
    assert.equal(fila(FILA_TRIGGERS_DE_AUTH), "on_auth_user_created -> handle_new_user()");
    assert.equal(fila("CHECK de profiles"), "profiles_username_formato");
    assert.equal(fila("columnas medidas que ya tienen un CHECK de largo"), "(ninguna)");
    assert.equal(fila("triggers BEFORE INSERT o UPDATE de profiles, en orden de disparo"),
      "profiles_updated_at, set_user_id");
    assert.equal(fila("indices sobre columnas medidas"), "idx_profiles_fcm_token");
  });

  await caso("medicion: reconoce cada migracion por su numero o por su nombre, aunque se renumere", async () => {
    // apply-migration.mjs guarda (version, name); el nombre sobrevive a una
    // renumeracion, y una fila sin nombre se reconoce por el numero.
    await db.exec(`INSERT INTO supabase_migrations.schema_migrations(version, name) VALUES
      ('20991231000001', 'perfiles_topes_de_largo'),
      ('20991231000002', 'publicaciones_topes_de_largo'),
      ('20261214004500', NULL)`);
    const { fila } = await medir();
    assert.equal(fila(FILA_TOPES_APLICADA), "si");
    assert.equal(fila(FILA_OTRAS_MIGRACIONES), "si / si");
  });

  await caso("medicion: cuenta las filas por encima de cada tope sin imprimir textos, ids ni correos", async () => {
    const marca = "MARCA-QUE-NO-DEBE-SALIR";
    const otraMarca = "OTRA-MARCA-DEL-ALTA";
    // V: nombre de 101 con la marca, una fila por encima de cada otro tope, y
    // nombre_negocio justo en el tope (no cuenta). La descripcion son 1001
    // emojis: 4004 bytes y 2002 unidades UTF-16.
    await db.query(`UPDATE public.profiles SET nombre = $2, display_name = repeat('d', 101),
        nombre_negocio = repeat('n', 100), bio = repeat('b', 501), descripcion_negocio = $3,
        metodos_pago_aceptados = repeat('m', 501), ubicacion = repeat('u', 201), telefono = repeat('9', 31),
        categoria_negocio = repeat('c', 51), seller_type = repeat('s', 51), foto = repeat('f', 2049),
        fcm_token = repeat('t', 2049)
      WHERE id = $1`, [V, marca + "x".repeat(101 - marca.length), "\u{1F600}".repeat(1001)]);
    // Y se registra con un nombre de 150 y una foto de 3000: sin la migracion,
    // el alta los copia tal cual.
    await alta(Y, "y@example.test",
      { full_name: otraMarca + "y".repeat(150 - otraMarca.length), avatar_url: "https://a.b/" + "p".repeat(3000 - 12) });
    await db.exec("SET TRANSACTION READ ONLY");
    const { filas, fila } = await medir();
    assert.match(fila("profiles: filas y primer y ultimo dia"), /^4 filas; /);
    assert.equal(fila(fila10a21("nombre", 100)), "150 / 150 / 2");
    assert.equal(fila(fila10a21("display_name", 100)), "101 / 101 / 1");
    assert.equal(fila(fila10a21("nombre_negocio", 100)), "100 / 100 / 0");
    assert.equal(fila(fila10a21("bio", 500)), "501 / 501 / 1");
    assert.equal(fila(fila10a21("descripcion_negocio", 1000)), "1001 / 1001 / 1",
      "char_length cuenta caracteres, no bytes ni unidades UTF-16");
    assert.equal(fila(fila10a21("metodos_pago_aceptados", 500)), "501 / 501 / 1");
    assert.equal(fila(fila10a21("ubicacion", 200)), "201 / 201 / 1");
    assert.equal(fila(fila10a21("telefono", 30)), "31 / 31 / 1");
    assert.equal(fila(fila10a21("categoria_negocio", 50)), "51 / 51 / 1");
    assert.equal(fila(fila10a21("seller_type", 50)), "51 / 51 / 1");
    assert.equal(fila(fila10a21("foto", 2048)), "3000 / 3000 / 2");
    assert.equal(fila(fila10a21("fcm_token", 2048)), "2049 / 2049 / 1");
    assert.equal(fila("contexto: foto de mas de 500, lo que rechaza la app (filas)"), "2");
    assert.equal(fila("contexto: cuentas en auth.users"), "4");
    assert.equal(fila("contexto: nombre en la metadata de auth.users, largo maximo / cuentas de mas de 100"), "150 / 1");
    assert.equal(fila("contexto: avatar_url en la metadata de auth.users, largo maximo / cuentas de mas de 2048"), "3000 / 1");
    const todo = JSON.stringify(filas);
    for (const prohibido of [marca, marca.toLowerCase(), otraMarca, "@example.test", V, W, X, Y]) {
      assert.ok(!todo.includes(prohibido), `la medicion imprimio ${prohibido}`);
    }
  });

  await caso("medicion: lista solo los triggers BEFORE ROW de INSERT o UPDATE, en orden de disparo", async () => {
    await db.exec(`
      CREATE TRIGGER aa_antes_del_nombre BEFORE UPDATE OF nombre ON public.profiles
        FOR EACH ROW EXECUTE FUNCTION handle_updated_at();
      CREATE TRIGGER zz_despues AFTER INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION handle_updated_at();
      CREATE TRIGGER zz_al_borrar BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION handle_updated_at();
      CREATE TRIGGER zz_por_sentencia BEFORE UPDATE ON public.profiles
        FOR EACH STATEMENT EXECUTE FUNCTION handle_updated_at();`);
    const { fila } = await medir();
    assert.equal(fila("triggers BEFORE INSERT o UPDATE de profiles, en orden de disparo"),
      "aa_antes_del_nombre, profiles_updated_at, set_user_id");
  });

  await caso("medicion: ve los privilegios de tabla y los de columna", async () => {
    await db.exec(`GRANT INSERT (telefono) ON public.profiles TO authenticated;
      REVOKE UPDATE (fcm_token) ON public.profiles FROM authenticated;
      GRANT UPDATE (bio) ON public.profiles TO anon;`);
    const porColumna = await medir();
    assert.equal(porColumna.fila("authenticated: INSERT de tabla / UPDATE de tabla"), "no / no");
    assert.equal(porColumna.fila("authenticated puede INSERT en (columnas medidas)"), "telefono");
    assert.equal(porColumna.fila("authenticated puede UPDATE en (columnas medidas)"), "foto");
    assert.equal(porColumna.fila("anon puede INSERT o UPDATE en (columnas medidas)"), "bio");
    // Un grant de tabla abre todas las columnas, aunque ninguna lo tenga suyo.
    await db.exec("GRANT INSERT, UPDATE ON public.profiles TO authenticated; GRANT INSERT ON public.profiles TO anon;");
    const deTabla = await medir();
    assert.equal(deTabla.fila("authenticated: INSERT de tabla / UPDATE de tabla"), "SI / SI");
    for (const comprobacion of ["authenticated puede INSERT en", "authenticated puede UPDATE en", "anon puede INSERT o UPDATE en"]) {
      assert.equal(deTabla.fila(`${comprobacion} (columnas medidas)`), await enOrden(MEDIDAS), comprobacion);
    }
  });

  await caso("medicion: reconoce cada version de handle_new_user, tambien con CRLF, y avisa si es otra", async () => {
    const version = async () => (await medir()).fila(FILA_ALTA);
    for (const [archivo, etiqueta] of [
      ["20260320000002_profiles.sql", "20260320000002"],
      ["20260327000002_fix_signup_and_rls.sql", "20260327000002 (se traga los errores)"],
      [ALTA_ANTERIOR, "20260714000001"],
    ]) {
      await ponerAlta(await cuerpoDeAlta(archivo));
      assert.equal(await version(), `${etiqueta} / si / search_path public, pg_temp`, archivo);
    }
    const anterior = await cuerpoDeAlta(ALTA_ANTERIOR);
    await ponerAlta(anterior.replace(/\n/g, "\r\n"));
    assert.equal(await version(), "20260714000001 / si / search_path public, pg_temp", "el panel guarda CRLF");
    await ponerAlta(anterior.replace("RETURN NEW;", "RAISE LOG 'otra cosa'; RETURN NEW;"));
    assert.match(await version(), /^otra \(md5 [0-9a-f]{32}\) \/ si \/ search_path public, pg_temp$/);
    await db.exec("ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created");
    assert.equal((await medir()).fila(FILA_TRIGGERS_DE_AUTH), "on_auth_user_created -> handle_new_user() (desactivado)");
    await db.exec("DROP FUNCTION public.handle_new_user() CASCADE");
    const { fila } = await medir();
    assert.equal(fila(FILA_ALTA), "(no existe)");
    assert.equal(fila(FILA_TRIGGERS_DE_AUTH), "(ninguno)");
  });
}

async function casosDeLargo() {
  for (const t of TOPES) {
    for (const camino of t.caminos) {
      await caso(`largo: ${t.restriccion}: por ${camino}, pasado del tope, falla con 23514`, async () => {
        rechazadoPor(await porCamino(camino, t.columna, "x".repeat(t.tope + 1)), t.restriccion,
          `${t.columna} paso del tope por ${camino}`);
      });
    }
  }
  await caso("largo: los topes valen tambien para service_role y postgres", async () => {
    for (const rol of ["service_role", "postgres"]) {
      for (const t of TOPES) {
        rechazadoPor(await actualizar(t.columna, "x".repeat(t.tope + 1), rol), t.restriccion,
          `${rol} paso ${t.columna} del tope`);
      }
    }
  });
  // La app cuenta unidades UTF-16 (zod y .length): un emoji vale 2 alli y 1
  // en char_length. La base nunca es mas estricta que la app.
  await caso("largo: el tope cuenta caracteres: entran 100 emojis de 4 bytes en el nombre y 101 no", async () => {
    aceptado(await editarPerfil("nombre", "\u{1F600}".repeat(100)), "V se pone un nombre de 100 emojis (400 bytes)");
    rechazadoPor(await editarPerfil("nombre", "\u{1F600}".repeat(101)), "profiles_nombre_hasta_100",
      "V se puso un nombre de 101 emojis");
  });
  await caso("control: la persona no inserta su propia fila (20261214014119): ese camino no necesita tope", async () => {
    rechazado(await insertarFila("nombre", "Persona X", "authenticated"), "42501", "X inserto su propio perfil");
  });
  await caso("control: en el tope exacto entra cada columna, por cada camino", async () => {
    for (const t of TOPES) {
      for (const camino of t.caminos) {
        aceptado(await porCamino(camino, t.columna, "x".repeat(t.tope)), `${t.columna} en el tope por ${camino}`);
      }
    }
  });
  await caso("control: con todo en el tope, el perfil se sigue editando", async () => {
    await db.query(`UPDATE public.profiles SET ${TOPES.map((t) => `${t.columna} = repeat('x', ${t.tope})`).join(", ")}
      WHERE id = $1`, [V]);
    aceptado(await actualizar("fcm_token", "token-nuevo"), "V renueva su token de FCM");
    aceptado(await actualizar("last_seen_at", new Date().toISOString(), "service_role"), "service_role marca su ultima vez");
    aceptado(await actualizar("trust_points", "5", "service_role"), "service_role le suma puntos");
    aceptado(await editarPerfil("bio", "Otra bio"), "V edita su perfil");
  });
  await caso("control: NULL pasa en las columnas opcionales", async () => {
    for (const t of TOPES.filter((tope) => tope.columna !== "nombre")) {
      aceptado(await actualizar(t.columna, null, "service_role"), `${t.columna} en NULL`);
    }
  });
  await caso("tope: sin filas por encima, los CHECK se pueden validar despues (VALIDATE CONSTRAINT)", async () => {
    for (const t of TOPES) {
      await db.exec(`ALTER TABLE public.profiles VALIDATE CONSTRAINT ${t.restriccion}`);
    }
    assert.equal(Number(await scalar(
      "SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.profiles'::regclass AND conname = ANY($1::text[]) AND convalidated",
      [TOPES.map((t) => t.restriccion)])), TOPES.length);
  });
}

async function casosDeAlta() {
  await caso("alta: un nombre de 5000 caracteres en la metadata se recorta a 100 y el alta no falla", async () => {
    const nombre = "Ñandú " + "x".repeat(4994);
    assert.equal((await alta(nueva(1), "a1@example.test", { full_name: nombre }))?.nombre, nombre.slice(0, 100));
  });
  await caso("alta: sin full_name toma name, tambien recortado a 100", async () => {
    assert.equal((await alta(nueva(2), "a2@example.test", { name: "y".repeat(300) }))?.nombre, "y".repeat(100));
  });
  await caso("alta: el recorte cuenta caracteres: 101 emojis quedan en 100", async () => {
    assert.equal((await alta(nueva(3), "a3@example.test", { full_name: "\u{1F600}".repeat(101) }))?.nombre,
      "\u{1F600}".repeat(100));
  });
  await caso("alta: una foto de mas de 2048 deja el perfil sin foto, y una de 2048 se conserva", async () => {
    const enElTope = "https://a.b/" + "p".repeat(2048 - 12);
    assert.equal((await alta(nueva(4), "a4@example.test", { avatar_url: enElTope + "p" }))?.foto, "");
    assert.equal((await alta(nueva(5), "a5@example.test", { avatar_url: enElTope }))?.foto, enElTope);
  });
  await caso("control: el alta normal copia correo, nombre y foto como antes", async () => {
    assert.deepEqual({ ...(await alta(nueva(6), "ana@example.test",
      { full_name: "Ana Pérez", avatar_url: "https://a.b/ana.jpg" })) },
    { email: "ana@example.test", nombre: "Ana Pérez", foto: "https://a.b/ana.jpg" });
    assert.deepEqual({ ...(await alta(nueva(7), "sin@example.test", {})) },
      { email: "sin@example.test", nombre: "", foto: "" });
    assert.deepEqual({ ...(await alta(nueva(8), "nulo@example.test", null)) },
      { email: "nulo@example.test", nombre: "", foto: "" });
    assert.equal((await alta(nueva(9), "a9@example.test", { full_name: "z".repeat(100) }))?.nombre, "z".repeat(100));
  });
}

/** Si otra migracion redefine handle_new_user sin el recorte, el tope del nombre
 *  rechazaria el alta de quien traiga uno largo. */
async function casosDeOtrasAltas() {
  await caso("repo: otra migracion que redefina handle_new_user conserva el recorte", async () => {
    const definen: Array<[string, string]> = [];
    for (const nombre of (await readdir(migrationPath(""))).filter((n) => n.endsWith(".sql")).sort()) {
      const definicion = definicionDeAlta(nombre, await migration(nombre));
      if (definicion !== null) definen.push([nombre, definicion]);
    }
    assert.deepEqual(definen.map(([nombre]) => nombre).filter((n) => ALTAS_ANTERIORES.includes(n)), ALTAS_ANTERIORES,
      "la revision ya no encuentra las definiciones de antes de los topes");
    const mal = await revisarAltas(definen.filter(([n]) => n !== ARREGLO && !ALTAS_ANTERIORES.includes(n)));
    assert.deepEqual(mal, [], `${mal.join("; ")}. Hay que conservar los recortes de handle_new_user de ${ARREGLO}; `
      + "si el error no es 23514, a montarBase le falta algo que esa alta usa");
  });
  await caso("control: esa revision nota un alta sin recorte o con numero menor, y deja pasar la que recorta", async () => {
    const definicion = async (nombre: string) => definicionDeAlta(nombre, await migration(nombre)) ?? "";
    const sinRecorte = await definicion(ALTA_ANTERIOR);
    const conRecorte = await definicion(ARREGLO);
    const mal = await revisarAltas([["29990101000000_no_recorta.sql", sinRecorte]]);
    for (const cual of ["un full_name de 300", "un name de 300", "una foto de 3000"]) {
      assert.ok(mal.some((m) => m.startsWith(`29990101000000_no_recorta.sql: con ${cual} `)), `no noto ${cual}: ${mal.join("; ")}`);
    }
    assert.deepEqual(await revisarAltas([["29990101000000_recorta.sql", conRecorte]]), []);
    const antes = await revisarAltas([["20261201000000_recorta.sql", conRecorte]]);
    assert.equal(antes.length, 1);
    assert.match(antes[0], /^20261201000000_recorta\.sql va antes que 20261221182000/);
    for (const comentada of [sinRecorte.replace(/^/gm, "-- "), `/* ${sinRecorte} */`, "SELECT 1; -- CREATE FUNCTION handle_new_user()"]) {
      assert.equal(definicionDeAlta("comentada.sql", comentada), null);
    }
    assert.equal(definicionDeAlta("con_asterisco.sql", `-- ver app/api/*\n${sinRecorte}\n-- */`), sinRecorte);
    assert.throws(() => definicionDeAlta("rara.sql", "CREATE FUNCTION public.handle_new_user() RETURNS trigger AS 'x';"), /no se leer/);
  });
}

/** Lo que la migracion exige y como se deshace. */
async function casosDeLaMigracion(arreglo: string | null, reversion: string | null,
                                  antes: Map<string, string>, con: Map<string, string>) {
  /** La lista "nombre (filas)" del aviso de la migracion. */
  const fuera = (mensaje: string) => /por encima del tope en: (.*)\. Con el CHECK/.exec(mensaje)?.[1] ?? mensaje;
  const revertir = () => db.exec(sinTransaccion(requerir(reversion, REVERSION)));
  const sinTopes = async () => assert.equal(Number(await scalar(
    "SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.profiles'::regclass AND conname = ANY($1::text[])",
    [TOPES.map((t) => t.restriccion)])), 0, "la migracion dejo CHECK a medias");

  for (const t of TOPES) {
    await caso(`migracion: se niega si una fila ya pasa de ${t.restriccion}`, async () => {
      await revertir();
      await db.query(`UPDATE public.profiles SET ${t.columna} = repeat('x', ${t.tope + 1}) WHERE id = $1`, [V]);
      const mensaje = rechazado(await intentar(requerir(arreglo, ARREGLO)), "P0001",
        `la migracion se aplico con ${t.columna} por encima del tope`);
      assert.equal(fuera(mensaje), `${t.restriccion} (1)`);
      await sinTopes();
    });
  }
  await caso("migracion: el aviso cuenta las filas fuera de cada tope, y no las que estan justo en el tope", async () => {
    await revertir();
    await db.query("UPDATE public.profiles SET nombre = repeat('x', 101), bio = repeat('b', 501) WHERE id = $1", [V]);
    await db.query("UPDATE public.profiles SET nombre = repeat('w', 120), bio = repeat('b', 500) WHERE id = $1", [W]);
    const mensaje = rechazado(await intentar(requerir(arreglo, ARREGLO)), "P0001", "la migracion se aplico");
    assert.equal(fuera(mensaje), "profiles_nombre_hasta_100 (2), profiles_bio_hasta_500 (1)");
  });
  // Una version es el cuerpo y tambien sus atributos: CREATE OR REPLACE los
  // pisaria, y la reversion ya no dejaria lo que habia.
  const OTRAS_VERSIONES: Array<[string, () => Promise<unknown>]> = [
    ["tiene otro cuerpo", async () => ponerAlta(
      (await cuerpoDeAlta(ALTA_ANTERIOR)).replace("RETURN NEW;", "RAISE LOG 'otra cosa'; RETURN NEW;"))],
    ["es SECURITY INVOKER", () => db.exec("ALTER FUNCTION public.handle_new_user() SECURITY INVOKER")],
    ["tiene otro search_path", () => db.exec("ALTER FUNCTION public.handle_new_user() SET search_path = ''")],
    ["no fija el search_path", () => db.exec("ALTER FUNCTION public.handle_new_user() RESET search_path")],
  ];
  for (const [cual, cambiar] of OTRAS_VERSIONES) {
    await caso(`migracion: se niega si handle_new_user ${cual}, sin tocar nada`, async () => {
      await revertir();
      await cambiar();
      assert.match(rechazado(await intentar(requerir(arreglo, ARREGLO)), "P0001",
        "la migracion reemplazo un alta que no conoce"), /handle_new_user\(\) no es la version de 20260714000001/);
      await sinTopes();
    });
    await caso(`reversion: se niega si handle_new_user ${cual}`, async () => {
      await cambiar();
      assert.match(rechazado(await intentar(sinTransaccion(requerir(reversion, REVERSION))), "P0001",
        "la reversion piso un cambio posterior del alta"), /handle_new_user no es la de 20261221182000/);
    });
  }
  // Si el alta la escribe otra funcion, recortar en handle_new_user no la libra
  // de los CHECK.
  for (const [cual, sql] of [
    ["llama a otra funcion", `CREATE FUNCTION public.otra_alta() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
      DROP TRIGGER on_auth_user_created ON auth.users;
      CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
        FOR EACH ROW EXECUTE FUNCTION public.otra_alta();`],
    ["esta desactivado", "ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created"],
  ]) {
    await caso(`migracion: se niega si el trigger del alta ${cual}, sin tocar nada`, async () => {
      await revertir();
      await db.exec(sql);
      assert.match(rechazado(await intentar(requerir(arreglo, ARREGLO)), "P0001",
        "la migracion se aplico con un alta que no pasa por handle_new_user"), /ningun trigger activo de auth\.users/);
      await sinTopes();
    });
  }
  await caso("migracion: se niega si handle_new_user no existe", async () => {
    await revertir();
    await db.exec("DROP FUNCTION public.handle_new_user() CASCADE");
    const mensaje = rechazado(await intentar(requerir(arreglo, ARREGLO)), "P0001",
      "la migracion creo un handle_new_user que no existia");
    assert.match(mensaje, /handle_new_user/);
  });
  await caso("migracion: acepta el cuerpo de 20260714000001 guardado con CRLF, como lo deja el panel", async () => {
    await revertir();
    await ponerAlta((await cuerpoDeAlta(ALTA_ANTERIOR)).replace(/\n/g, "\r\n"));
    await db.exec(requerir(arreglo, ARREGLO));
    assert.equal((await medir()).fila(FILA_ALTA), "20261221182000 / si / search_path public, pg_temp");
  });
  await caso("migracion: cierra profiles antes de revisar las filas, con lock_timeout", async () => {
    const sql = requerir(arreglo, ARREGLO);
    const candado = sql.indexOf("LOCK TABLE public.profiles IN ACCESS EXCLUSIVE MODE");
    assert.ok(candado >= 0 && candado < sql.indexOf("DO $topes$"),
      "sin el candado antes de la revision, una fila larga podria entrar entre la revision y el CHECK");
    await db.exec(sql);
    assert.equal(await scalar("SELECT current_setting('lock_timeout')"), "5s");
    assert.equal(Number(await scalar(`SELECT count(*) FROM pg_locks
      WHERE relation = 'public.profiles'::regclass AND mode = 'AccessExclusiveLock' AND granted`)), 1);
  });
  await caso("medicion: tras la migracion ve los CHECK, sus columnas, la marca y el alta nueva", async () => {
    const { fila } = await medir();
    assert.equal(fila(FILA_TOPES_APLICADA), "si");
    const checks = fila("CHECK de profiles");
    for (const t of TOPES) assert.ok(checks.includes(`${t.restriccion} (NOT VALID)`), `falta ${t.restriccion}: ${checks}`);
    assert.equal(fila("columnas medidas que ya tienen un CHECK de largo"), await enOrden(MEDIDAS));
    assert.equal(fila(FILA_ALTA), "20261221182000 / si / search_path public, pg_temp");
    assert.equal(fila(FILA_TRIGGERS_DE_AUTH), "on_auth_user_created -> handle_new_user()");
  });
  await caso("idempotencia: aplicar la migracion otra vez no cambia nada", async () => {
    await db.exec(requerir(arreglo, ARREGLO));
    const otraVez = diferencias(con, await estado());
    assert.deepEqual(otraVez, [], `la segunda aplicacion cambio algo:\n${otraVez.join("\n")}`);
  });
  await caso("reversion: deja profiles y handle_new_user como antes y la migracion se puede reaplicar", async () => {
    await revertir();
    const tras = diferencias(antes, await estado());
    assert.deepEqual(tras, [], `la reversion no deja todo como estaba:\n${tras.join("\n")}`);
    await db.exec(requerir(arreglo, ARREGLO));
    const reaplicada = diferencias(con, await estado());
    assert.deepEqual(reaplicada, [], `reaplicar tras revertir no da lo mismo:\n${reaplicada.join("\n")}`);
  });
}

async function main() {
  await montarBase();
  await db.exec("CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);");
  for (const version of aplicadas) {
    await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1) ON CONFLICT DO NOTHING", [version]);
  }

  // La medicion va antes de la migracion: siembra filas por encima de los topes.
  await casosDeMedicion();

  const arreglo = process.env.SIN_ARREGLO ? null : await leerSiExiste(migrationPath(ARREGLO));
  const reversion = process.env.SIN_ARREGLO ? null : await leerSiExiste(path.join(root, REVERSION));
  const antes = await estado();
  let con = antes;
  if (arreglo) {
    // Como scripts/apply-migration.mjs: el archivo entero en una transaccion.
    await db.exec(`BEGIN;\n${arreglo}\n;COMMIT;`);
    await db.query("INSERT INTO supabase_migrations.schema_migrations(version) VALUES ($1)", [ARREGLO.slice(0, 14)]);
    con = await estado();
  } else {
    console.log(`\n(sin ${ARREGLO}: los casos de los huecos deben salir en rojo)\n`);
  }
  await casosDeLargo();
  await casosDeAlta();
  await casosDeOtrasAltas();
  await casosDeLaMigracion(arreglo, reversion, antes, con);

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
