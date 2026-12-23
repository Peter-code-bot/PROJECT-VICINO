// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261227000600_chats_por_paginas: la lista de chats de treinta en treinta y la cuenta de lo que falta por leer. Que lo
// que está sin leer vaya siempre en la primera página, que entre dos páginas no se repita ni se salte un chat aunque
// llegue un mensaje en medio, y que cada quien reciba solo lo suyo. Que la web (lib/chat/lista-core.ts) enseñe la misma
// lista con las funciones que sin ellas. Y que el globo de la app y el ícono del teléfono (send-push) digan lo que suman
// los renglones de esa lista.
//
//   pnpm exec tsx --tsconfig apps/web/tsconfig.json scripts/test-chats-por-paginas-sql.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { filaDeChat } from "../apps/web/lib/chat/fila-de-chat";
import { listaDeChats, masChats, unirChats } from "../apps/web/lib/chat/lista-core";
import { contarNoLeidos } from "../apps/web/lib/chat/nucleos/no-leidos";
import { ocultarChat } from "../apps/web/lib/chat/nucleos/ocultar";
import { contarNoLeidos as contarEnElIcono } from "../supabase/functions/send-push/avisos";

const root = fileURLToPath(new URL("../", import.meta.url));
const leer = async (ruta: string) => (await readFile(path.join(root, ruta), "utf8")).replaceAll("\r\n", "\n");
const migracion = (nombre: string) => leer(`supabase/migrations/${nombre}.sql`);
const sinTransaccion = (sql: string) => sql.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
const tramo = (texto: string, desde: string, hasta: string) => {
  const i = texto.indexOf(desde);
  const j = texto.indexOf(hasta, i);
  assert.ok(i >= 0 && j >= 0, `no esta en la migracion: ${desde}`);
  return texto.slice(i, j + hasta.length);
};
const MIGRACION = "20261227000600_chats_por_paginas";
const REVERSION = `docs/rollback/${MIGRACION}_rollback.sql`;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [VENDE, ANA, BETO, CARLA, EXTRANO] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];

type Fila = Record<string, unknown>;
interface Corte { fecha: string; id: string; desde: string }
interface Pagina { de: string | null; chats: Array<Fila & { id: string; updated_at: string | null }>; siguiente: Corte | null }
let db: PGlite;

/** Corre algo como lo haría la app: con el rol y la sesión de esa persona, y con la RLS puesta. */
const como = <T>(persona: string | null, hacer: (tx: Transaction) => Promise<T>, rol = "authenticated"): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.exec(`SET LOCAL ROLE ${rol}; SELECT set_config('request.jwt.claim.sub', '${persona ?? ""}', true);`);
    return hacer(tx);
  }) as Promise<T>;

/** Los parámetros de mis_chats, como los convierte PostgREST del JSON que manda supabase-js. */
const TIPOS: Record<string, string> = {
  p_antes_de: "timestamptz", p_antes_de_id: "uuid", p_clientes: "uuid[]", p_desde: "timestamptz", p_limite: "integer",
};
const llamar = async (tx: Transaction, argumentos: Fila): Promise<Pagina> => {
  const nombres = Object.keys(argumentos);
  const { rows } = await tx.query<{ pagina: Pagina }>(nombres.length === 0 ? "SELECT public.mis_chats() AS pagina" : `
    SELECT public.mis_chats(${nombres.map((n) => `${n} => a.${n}`).join(", ")}) AS pagina
      FROM json_to_record($1::json) AS a(${nombres.map((n) => `${n} ${TIPOS[n]}`).join(", ")})`,
  nombres.length === 0 ? [] : [JSON.stringify(argumentos)]);
  return rows[0]!.pagina;
};
const pedir = (persona: string | null, argumentos: Fila = {}, rol?: string) => como(persona, (tx) => llamar(tx, argumentos), rol);
const seguir = (persona: string, { fecha, id: antes, desde }: Corte, mas: Fila = {}) =>
  pedir(persona, { p_antes_de: fecha, p_antes_de_id: antes, p_desde: desde, ...mas });
const ids = (pagina: Pagina) => pagina.chats.map((chat) => chat.id);
const codigo = (error: unknown) => (error as { code: string }).code;

/** Un mensaje que llega, con los disparadores de verdad: sube el chat, cuenta uno sin leer y lo desoculta. */
const llega = (chat: string, autor: string, texto = "Hola") =>
  db.query("INSERT INTO public.messages (chat_id, autor_id, texto) VALUES ($1, $2, $3)", [chat, autor, texto]);

const persona = (n: number) => id(1000 + n);
const chat = (n: number) => id(5000 + n);
/**
 * `cuantos` clientes le escribieron a VENDE. El chat 1 es el más nuevo y cada uno es un minuto más viejo que el anterior.
 * `sinLeer` dice cuántos mensajes le faltan por leer en cada uno.
 */
const clientes = (cuantos: number, sinLeer: Record<number, number> = {}) => db.exec(`
  INSERT INTO public.profiles (id, nombre) SELECT ('00000000-0000-4000-8000-' || lpad((1000 + n)::text, 12, '0'))::uuid, 'Cliente ' || n
    FROM generate_series(1, ${cuantos}) n;
  INSERT INTO public.chats (id, comprador_id, vendedor_id, no_leidos_vendedor, updated_at)
  SELECT ('00000000-0000-4000-8000-' || lpad((5000 + n)::text, 12, '0'))::uuid, ('00000000-0000-4000-8000-' || lpad((1000 + n)::text, 12, '0'))::uuid,
         '${VENDE}', coalesce(('${JSON.stringify(sinLeer)}'::jsonb ->> n::text)::integer, 0),
         timestamptz '2026-12-01 12:00:00.123456+00' - n * interval '1 minute'
    FROM generate_series(1, ${cuantos}) n;`);

const aplicar = async () => db.exec(`BEGIN; ${await migracion(MIGRACION)} COMMIT;`);
const existe = async (funcion: string) =>
  (await db.query<{ si: boolean }>("SELECT to_regprocedure($1) IS NOT NULL AS si", [funcion])).rows[0]!.si;

before(async () => {
  db = new PGlite();
  await db.exec(`
    SET TIME ZONE 'UTC';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE SCHEMA vicino_guard; GRANT USAGE ON SCHEMA vicino_guard TO anon, authenticated;
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE TYPE public.listing_status AS ENUM ('borrador', 'disponible', 'pausado', 'agotado', 'eliminado');
    CREATE TYPE public.report_target_type AS ENUM ('listing', 'user', 'message', 'review');
    CREATE TYPE public.report_status AS ENUM ('pending', 'reviewed', 'resolved', 'dismissed');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    CREATE TABLE public.reports (target_type public.report_target_type, target_id uuid, status public.report_status);
    CREATE TABLE public.user_blocks (blocker_id uuid NOT NULL, blocked_id uuid NOT NULL, UNIQUE (blocker_id, blocked_id));
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, nombre text NOT NULL, foto text, es_vendedor boolean DEFAULT false,
      seller_type text DEFAULT 'casual', nombre_negocio text, is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE public.products_services (id uuid PRIMARY KEY, creador_id uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
      titulo text NOT NULL, estatus public.listing_status NOT NULL DEFAULT 'disponible', is_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE public.sale_confirmations (id uuid PRIMARY KEY, chat_id uuid);
    CREATE FUNCTION public.handle_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
    ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.products_services ENABLE ROW LEVEL SECURITY;`);

  // chats y messages, sus disparadores y sus reglas de lectura salen de las migraciones: son lo que decide que ve cada quien.
  await db.exec(tramo(await migracion("20260320000002_profiles"), "CREATE OR REPLACE FUNCTION has_role(", "SECURITY DEFINER;"));
  await db.exec(tramo(await migracion("20260425000001_fix_security_definer_search_path"), "ALTER FUNCTION public.has_role(uuid, app_role)", ";"));
  await db.exec((await migracion("20260320000009_chats_messages")).replace(/ALTER PUBLICATION supabase_realtime ADD TABLE \w+;/g, ""));
  await db.exec(await migracion("20260501000001_messages_unique_sale_confirmed"));
  await db.exec(`ALTER TABLE public.messages ADD COLUMN is_hidden boolean NOT NULL DEFAULT false, ADD COLUMN metricas_contexto_id uuid;
    DROP POLICY "Participants can view messages" ON public.messages;
    CREATE POLICY "block_aware_messages_select" ON public.messages FOR SELECT USING (false);
    CREATE POLICY "block_aware_profiles_select" ON public.profiles FOR SELECT USING (false);
    CREATE POLICY "block_aware_products_select" ON public.products_services FOR SELECT USING (false);`);
  const cascada = await migracion("20260505000001_fix_delete_user_cascade");
  await db.exec(tramo(cascada, "ALTER TABLE chats DROP CONSTRAINT chats_comprador_id_fkey;", "REFERENCES profiles(id) ON DELETE CASCADE;"));
  await db.exec(tramo(cascada, "ALTER TABLE chats DROP CONSTRAINT chats_vendedor_id_fkey;", "REFERENCES profiles(id) ON DELETE CASCADE;"));
  await db.exec(tramo(cascada, "ALTER TABLE chats DROP CONSTRAINT chats_ultimo_producto_id_fkey;", "ON DELETE SET NULL;"));
  await db.exec(tramo(await migracion("20260602000001_optimize_rls_performance"), 'ALTER POLICY "Participants can view own chats"', "vendedor_id);"));
  await db.exec(await migracion("20260604000004_drop_chats_updated_at_trigger"));
  const bloqueos = await migracion("20260912100000_bloqueo_bidireccional_desde_helper");
  await db.exec(tramo(bloqueos, "create or replace function vicino_guard.bloqueados_conmigo()", "$function$;"));
  await db.exec(tramo(bloqueos, 'alter policy "block_aware_profiles_select"', "\n  );"));
  await db.exec(tramo(await migracion("20260913130000_catalogo_coordenada_exacta_y_vendedor_suspendido"), 'ALTER POLICY "block_aware_products_select"', "\n  );"));
  await db.exec(sinTransaccion(await migracion("20261015164501_mcs_chat_personal_state_security")));
  const moderacion = await migracion("20261215200000_permisos_admin_moderador_y_bitacora");
  await db.exec(tramo(moderacion, "CREATE OR REPLACE FUNCTION vicino_guard.mensaje_tiene_reporte_activo(", "$function$;"));
  await db.exec(tramo(moderacion, 'ALTER POLICY "block_aware_messages_select"', "\n  );"));
  // Privilegios como en la base de verdad: messages se lee por columnas, y de chats cada quien cambia solo sus marcas.
  await db.exec(`BEGIN; ${await migracion("20261223235900_mensajes_lectura_por_columnas")} COMMIT;`);
  await db.exec(tramo(await migracion("20261206200000_chat_bloqueo_y_permisos"),
    "REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER\n  ON public.chats", "ON public.chats TO authenticated;"));
  await aplicar();
});
after(() => db.close());
beforeEach(() => db.exec(`
  DELETE FROM public.user_blocks; DELETE FROM public.user_roles; DELETE FROM public.profiles;
  INSERT INTO public.profiles (id, nombre) VALUES ('${VENDE}', 'Vende'), ('${ANA}', 'Ana'), ('${BETO}', 'Beto'), ('${CARLA}', 'Carla'), ('${EXTRANO}', 'Extraño');`));

test("la primera página trae los treinta más recientes y dice desde dónde seguir", async () => {
  await clientes(70);

  const primera = await pedir(VENDE);
  assert.deepEqual(ids(primera), Array.from({ length: 30 }, (_, n) => chat(n + 1)));
  assert.equal(primera.de, VENDE, "dice de quien es la lista: la pantalla la compara con la cuenta que esta viendo");

  const segunda = await seguir(VENDE, primera.siguiente!);
  assert.deepEqual(ids(segunda), Array.from({ length: 30 }, (_, n) => chat(n + 31)));
  const tercera = await seguir(VENDE, segunda.siguiente!);
  assert.deepEqual(ids(tercera), Array.from({ length: 10 }, (_, n) => chat(n + 61)));
  assert.equal(tercera.siguiente, null, "ya no hay mas");
});

test("si caben justos, no ofrece una página vacía", async () => {
  await clientes(30);
  const unica = await pedir(VENDE);
  assert.equal(unica.chats.length, 30);
  assert.equal(unica.siguiente, null);
  assert.deepEqual(await pedir(EXTRANO), { de: EXTRANO, chats: [], siguiente: null });
});

test("lo que está sin leer va siempre en la primera página, aunque sea lo más viejo, y no le quita lugar a lo demás", async () => {
  await clientes(100, { 5: 1, 40: 2, 99: 1, 100: 7 });

  const primera = await pedir(VENDE);
  assert.deepEqual(ids(primera), [...Array.from({ length: 31 }, (_, n) => n + 1), 40, 99, 100].map(chat), "treinta leidos y todo lo pendiente, por fecha");
  assert.deepEqual(primera.chats.filter((c) => c.no_leidos_vendedor !== 0).map((c) => c.no_leidos_vendedor), [1, 2, 1, 7]);

  const todos = ids(primera);
  for (let corte = primera.siguiente; corte; ) {
    const pagina = await seguir(VENDE, corte);
    todos.push(...ids(pagina));
    corte = pagina.siguiente;
  }
  assert.equal(todos.length, 100, "lo que ya salio en la primera no vuelve a salir");
  assert.equal(new Set(todos).size, 100);
});

test("aunque llegue un mensaje entre una página y otra, no se salta ningún chat", async () => {
  await clientes(60);
  const primera = await pedir(VENDE);
  // Al 45 le escriben: ya no es de los viejos. Vende le escribe al 50: tampoco, y ese no queda pendiente.
  await llega(chat(45), persona(45), "¿Sigue disponible?");
  await llega(chat(50), VENDE, "Ya llegó");

  const segunda = await seguir(VENDE, primera.siguiente!);
  assert.equal(segunda.siguiente, null);
  assert.deepEqual(new Set([...ids(primera), ...ids(segunda)]), new Set(Array.from({ length: 60 }, (_, n) => chat(n + 1))));
  assert.deepEqual(ids(segunda).slice(0, 2), [chat(50), chat(45)], "los que se movieron van primero: son los mas nuevos");
  assert.equal(segunda.chats[1]!.no_leidos_vendedor, 1);
});

test("aunque llegue un mensaje entre una página y otra, ninguno sale dos veces en la parte vieja", async () => {
  await clientes(60);
  const primera = await pedir(VENDE);
  await llega(chat(10), persona(10));

  const segunda = await seguir(VENDE, primera.siguiente!);
  // El 10 ya estaba: vuelve una vez, con su mensaje nuevo, para que la pantalla ponga al dia el que tiene.
  assert.deepEqual(ids(segunda), [chat(10), ...Array.from({ length: 30 }, (_, n) => chat(n + 31))]);
  const tercera = await seguir(VENDE, { ...primera.siguiente!, desde: segunda.chats[0]!.updated_at! });
  assert.deepEqual(ids(tercera), Array.from({ length: 30 }, (_, n) => chat(n + 31)), "y desde ahi ya no");
});

test("un mensaje que tarda en guardarse tampoco se salta, aunque su hora sea anterior a la de lo último que ya salió", async () => {
  await clientes(60);
  await llega(chat(10), persona(10));
  const primera = await pedir(VENDE);
  assert.equal(ids(primera)[0], chat(10));
  // El mensaje del 45 empezo a guardarse dos segundos antes que el del 10 y termino despues de que saliera la primera pagina.
  await db.exec(`UPDATE public.chats SET updated_at = (SELECT updated_at FROM public.chats WHERE id = '${chat(10)}') - interval '2 seconds' WHERE id = '${chat(45)}'`);

  const segunda = await seguir(VENDE, primera.siguiente!);
  assert.deepEqual(new Set([...ids(primera), ...ids(segunda)]), new Set(Array.from({ length: 60 }, (_, n) => chat(n + 1))));
});

test("con la misma fecha hasta el microsegundo, el id decide y el corte cae donde debe", async () => {
  await clientes(12);
  // En la mitad es Vende quien compra: cada lado se corta por su cuenta.
  await db.exec(`UPDATE public.chats SET updated_at = '2026-12-01 10:00:00.123457+00';
    UPDATE public.chats SET comprador_id = vendedor_id, vendedor_id = comprador_id WHERE id IN (${[2, 3, 5, 8, 9, 12].map((n) => `'${chat(n)}'`).join()})`);
  const vistos: string[] = [];
  let pagina = await pedir(VENDE, { p_limite: 5 });
  vistos.push(...ids(pagina));
  while (pagina.siguiente) {
    assert.equal(pagina.siguiente.fecha, "2026-12-01T10:00:00.123457+00:00", "sin perder los microsegundos");
    pagina = await seguir(VENDE, pagina.siguiente, { p_limite: 5 });
    vistos.push(...ids(pagina));
  }
  assert.deepEqual(vistos, Array.from({ length: 12 }, (_, n) => chat(12 - n)));
});

test("un chat sin fecha no se pierde: sale en la primera página, donde la lista de siempre", async () => {
  await clientes(8);
  await db.exec(`UPDATE public.chats SET updated_at = NULL WHERE id IN ('${chat(3)}', '${chat(4)}', '${chat(5)}')`);
  const primera = await pedir(VENDE, { p_limite: 2 });
  assert.deepEqual(ids(primera), [5, 4, 3, 1, 2].map(chat));
  assert.deepEqual(ids(await seguir(VENDE, primera.siguiente!, { p_limite: 30 })), [6, 7, 8].map(chat));
});

test("junta lo que compra y lo que vende, y a cada lado le cuenta lo suyo", async () => {
  await db.exec(`INSERT INTO public.chats (id, comprador_id, vendedor_id, no_leidos_comprador, no_leidos_vendedor, updated_at) VALUES
    ('${chat(1)}', '${ANA}', '${VENDE}', 0, 3, '2026-12-01 10:00+00'), ('${chat(2)}', '${VENDE}', '${BETO}', 5, 0, '2026-12-01 11:00+00'),
    ('${chat(3)}', '${VENDE}', '${CARLA}', 0, 4, '2026-12-01 12:00+00'), ('${chat(4)}', '${ANA}', '${BETO}', 1, 1, '2026-12-01 13:00+00')`);
  assert.deepEqual(ids(await pedir(VENDE)), [3, 2, 1].map(chat));
  // Con lugar para un solo leido: el 3 lo esta de su lado, aunque a Carla le falten cuatro.
  await db.exec(`UPDATE public.chats SET no_leidos_vendedor = 0 WHERE id = '${chat(1)}'`);
  const una = await pedir(VENDE, { p_limite: 1 });
  assert.deepEqual(ids(una), [3, 2].map(chat));
  assert.deepEqual(ids(await seguir(VENDE, una.siguiente!)), [chat(1)]);
});

test("lo que se quitó de la lista no sale, y vuelve con un mensaje nuevo sin enseñar lo borrado", async () => {
  await clientes(3);
  await llega(chat(2), persona(2), "Lo de antes");
  await como(VENDE, (tx) => tx.query("SELECT public.mark_messages_as_read($1, $2)", [chat(2), VENDE]));
  await db.exec(`UPDATE public.chats SET oculto_para_vendedor = true, deleted_at_vendedor = clock_timestamp() WHERE id = '${chat(2)}'`);
  assert.deepEqual(ids(await pedir(VENDE)), [1, 3].map(chat));
  assert.deepEqual(ids(await pedir(persona(2))), [chat(2)], "solo se le quita a quien lo quito");

  await db.exec(`UPDATE public.chats SET oculto_para_vendedor = false WHERE id = '${chat(2)}'`);
  const sinNada = (await pedir(VENDE)).chats[0]!;
  assert.equal(sinNada.id, chat(2));
  assert.deepEqual(sinNada.messages, [], "lo que borro no viaja");
  assert.ok(!("deleted_at_vendedor" in sinNada));
  assert.equal(((await pedir(persona(2))).chats[0]!.messages as Fila[])[0]!.texto, "Lo de antes", "del otro lado sigue");

  await llega(chat(2), persona(2), "Lo nuevo");
  assert.equal(((await pedir(VENDE)).chats[0]!.messages as Fila[])[0]!.texto, "Lo nuevo");
});

test("nadie recibe lo de otra persona", async () => {
  await clientes(3, { 1: 1 });
  assert.deepEqual((await pedir(EXTRANO)).chats, []);
  assert.deepEqual((await pedir(EXTRANO, { p_clientes: [persona(1), persona(2)] })).chats, []);
  assert.deepEqual(ids(await pedir(persona(1))), [chat(1)], "un cliente ve su chat y no los de los demas");
  await db.exec(`INSERT INTO public.user_roles VALUES ('${EXTRANO}', 'admin')`);
  assert.deepEqual((await pedir(EXTRANO)).chats, [], "ni siquiera el equipo: es la lista de quien pregunta");
  // Una sesion sin persona no es la de nadie.
  assert.deepEqual(await pedir(null), { de: null, chats: [], siguiente: null });
});

test("sin sesión no se puede preguntar", async () => {
  await clientes(1);
  for (const rol of ["anon", "service_role"]) {
    await assert.rejects(pedir(null, {}, rol), (error) => codigo(error) === "42501", `mis_chats con ${rol}`);
    await assert.rejects(como(null, (tx) => tx.query("SELECT * FROM public.mis_chats_sin_leer()"), rol), (error) => codigo(error) === "42501", rol);
  }
  const { rows } = await db.query<Fila>(`SELECT p.proname, p.prosecdef, p.provolatile, p.proconfig FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'mis\\_chats%' ORDER BY 1`);
  assert.deepEqual(rows, ["mis_chats", "mis_chats_sin_leer"].map((proname) => (
    { proname, prosecdef: false, provolatile: "s", proconfig: ['search_path=""'] })), "leen con los permisos de quien pregunta");
});

test("los de unos clientes: solo donde les vende, aunque sean viejos", async () => {
  await clientes(80, { 70: 1 });
  await db.exec(`INSERT INTO public.chats (id, comprador_id, vendedor_id) VALUES ('${chat(900)}', '${VENDE}', '${BETO}')`);
  const primera = await pedir(VENDE);
  const buscados = [persona(3), persona(50), persona(70), persona(77), BETO, EXTRANO];
  assert.deepEqual(ids(await pedir(VENDE, { p_clientes: buscados })), [3, 50, 70, 77].map(chat));
  // La pantalla ya tiene los de su primera pagina: pide los demas desde su corte.
  const viejos = await seguir(VENDE, primera.siguiente!, { p_clientes: buscados });
  assert.deepEqual(ids(viejos), [50, 77].map(chat));
  assert.equal(viejos.siguiente, null);
  const deUnoEnUno = await seguir(VENDE, primera.siguiente!, { p_clientes: buscados, p_limite: 1 });
  assert.deepEqual(ids(deUnoEnUno), [chat(50)]);
  assert.deepEqual(ids(await seguir(VENDE, deUnoEnUno.siguiente!, { p_clientes: buscados, p_limite: 1 })), [chat(77)]);
  assert.deepEqual((await pedir(VENDE, { p_clientes: [] })).chats, []);
});

test("un tamaño raro no rompe ni abre la puerta a pedirlo todo", async () => {
  await clientes(1005);
  for (const [pedido, salen] of [[0, 1], [-5, 1], [null, 30], [2_000_000_000, 1000]] as const) {
    const pagina = await pedir(VENDE, { p_limite: pedido });
    assert.equal(pagina.chats.length, salen, String(pedido));
    assert.ok(pagina.siguiente);
  }
});

test("cuenta los chats que se ven y sus mensajes sin leer, de los dos lados", async () => {
  await clientes(40, { 1: 2, 39: 3, 40: 6 });
  await db.exec(`INSERT INTO public.chats (id, comprador_id, vendedor_id, no_leidos_comprador, no_leidos_vendedor, oculto_para_comprador, oculto_para_vendedor) VALUES
    ('${chat(901)}', '${VENDE}', '${BETO}', 4, 9, NULL, NULL), ('${chat(902)}', '${VENDE}', '${CARLA}', NULL, NULL, false, false),
    -- Vende quitó de su lista este, donde compra, y el 40, donde vende.
    ('${chat(903)}', '${VENDE}', '${ANA}', 8, 7, true, false);
    UPDATE public.chats SET oculto_para_vendedor = true WHERE id = '${chat(40)}'`);
  const cuenta = async (quien: string) => (await como(quien, (tx) => tx.query("SELECT * FROM public.mis_chats_sin_leer()"))).rows;
  assert.deepEqual(await cuenta(VENDE), [{ chats: 3, mensajes: 9 }]);
  assert.deepEqual(await cuenta(BETO), [{ chats: 1, mensajes: 9 }]);
  assert.deepEqual(await cuenta(ANA), [{ chats: 1, mensajes: 7 }], "a la otra persona le sigue contando el suyo");
  assert.deepEqual(await cuenta(EXTRANO), [{ chats: 0, mensajes: 0 }], "sin nada pendiente dice cero, no nada");
});

// Los dos caminos de la web, con supabase-js de verdad y esta base en lugar de la red.
const { createClient } = createRequire(path.join(root, "apps/web/package.json"))("@supabase/supabase-js");
const PERFIL = "id, nombre, foto, es_vendedor, seller_type, nombre_negocio";
/** Lo que la web pide de la tabla mientras no hay función, y con qué SQL lo contesta PostgREST. */
const LISTA_DE_LA_TABLA = {
  select: "id,updated_at,no_leidos_comprador,no_leidos_vendedor,oculto_para_comprador,oculto_para_vendedor,deleted_at_comprador,deleted_at_vendedor," +
    "comprador:profiles!comprador_id(id,nombre,foto,es_vendedor,seller_type,nombre_negocio),vendedor:profiles!vendedor_id(id,nombre,foto,es_vendedor,seller_type,nombre_negocio)," +
    "ultimo_producto:products_services!ultimo_producto_id(titulo),messages!messages_chat_id_fkey(autor_id,texto,attachments,message_type,created_at)",
  sql: `SELECT coalesce(json_agg(t), '[]') AS cuerpo FROM (
    SELECT c.id, c.updated_at, c.no_leidos_comprador, c.no_leidos_vendedor, c.oculto_para_comprador, c.oculto_para_vendedor,
           c.deleted_at_comprador, c.deleted_at_vendedor, row_to_json(comprador) AS comprador, row_to_json(vendedor) AS vendedor,
           row_to_json(producto) AS ultimo_producto, coalesce(mensajes.lista, '[]') AS messages
      FROM public.chats c
      LEFT JOIN LATERAL (SELECT ${PERFIL} FROM public.profiles WHERE id = c.comprador_id) comprador ON true
      LEFT JOIN LATERAL (SELECT ${PERFIL} FROM public.profiles WHERE id = c.vendedor_id) vendedor ON true
      LEFT JOIN LATERAL (SELECT titulo FROM public.products_services WHERE id = c.ultimo_producto_id) producto ON true
      LEFT JOIN LATERAL (SELECT json_agg(m) AS lista FROM (
        SELECT autor_id, texto, attachments, message_type, created_at FROM public.messages
         WHERE chat_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1) m) mensajes ON true
     WHERE c.comprador_id = $1 OR c.vendedor_id = $1 ORDER BY c.updated_at DESC) t`,
};

/** La web de `quien`. Con `conFunciones: false`, la base de antes de esta migración. */
function web(quien: string, conFunciones: boolean) {
  const pedidas: string[] = [];
  const contestar = async (url: URL, cuerpo?: string): Promise<Response> => {
    const recurso = url.pathname.replace("/rest/v1/", "");
    pedidas.push(recurso);
    if (recurso.startsWith("rpc/")) {
      if (!conFunciones) return Response.json({ code: "PGRST202", message: "Could not find the function in the schema cache" }, { status: 404 });
      if (recurso === "rpc/mis_chats") return Response.json(await pedir(quien, JSON.parse(cuerpo!)));
      return Response.json((await como(quien, (tx) => tx.query("SELECT * FROM public.mis_chats_sin_leer()"))).rows[0]);
    }
    // El ícono suma además la campana y otras redes: aquí no hay nada pendiente en ellas.
    if (recurso !== "chats") return Response.json([], { headers: { "Content-Range": "*/0" } });
    const pide = Object.fromEntries(url.searchParams);
    if (pide.id) {
      // Quitar un chat de la lista: de quién es y, después, sus marcas.
      const cual = pide.id.replace("eq.", "");
      if (!cuerpo) return Response.json((await como(quien, (tx) => tx.query(`SELECT ${pide.select} FROM public.chats WHERE id = $1`, [cual]))).rows[0]);
      const marcas = Object.keys(JSON.parse(cuerpo)).join();
      await como(quien, (tx) => tx.query(`UPDATE public.chats SET (${marcas}) = (SELECT ${marcas} FROM json_populate_record(NULL::public.chats, $1::json)) WHERE id = $2`, [cuerpo, cual]));
      return new Response(null, { status: 204 });
    }
    if (pide.select!.startsWith("no_leidos_")) {
      const lado = pide.select!.replace("no_leidos_", "");
      assert.deepEqual(pide, { select: pide.select, [`${lado}_id`]: `eq.${quien}`, [`oculto_para_${lado}`]: "not.is.true" });
      return Response.json((await como(quien, (tx) => tx.query(
        `SELECT ${pide.select} FROM public.chats WHERE ${lado}_id = $1 AND NOT (oculto_para_${lado} IS TRUE)`, [quien]))).rows);
    }
    assert.deepEqual(pide, {
      select: LISTA_DE_LA_TABLA.select, or: `(comprador_id.eq.${quien},vendedor_id.eq.${quien})`, order: "updated_at.desc",
      "messages.order": "created_at.desc,id.desc", "messages.limit": "1",
    });
    return Response.json((await como(quien, (tx) => tx.query<{ cuerpo: unknown }>(LISTA_DE_LA_TABLA.sql, [quien]))).rows[0]!.cuerpo);
  };
  const supabase = createClient("https://sintetico.supabase.invalid", "anon-sintetica", {
    accessToken: async () => "token-sintetico",
    global: { fetch: (entrada: string | URL, init?: { body?: string }) => contestar(new URL(entrada), init?.body) },
  });
  return { ctx: { supabase, userId: quien }, pedidas };
}

test("por los dos caminos la web enseña la misma lista, renglón por renglón, y el globo dice lo que suman", async () => {
  await clientes(75, { 5: 2, 9: 1, 66: 1, 14: 3 });
  const producto = (n: number) => id(9000 + n);
  const foto = JSON.stringify([{ path: "a/b.webp", tipo: "image", w: 10, h: 10 }]);
  const lista = (...cuales: string[]) => cuales.map((uno) => `'${uno}'`).join();
  await db.exec(`
    UPDATE public.profiles SET es_vendedor = true, seller_type = 'negocio', nombre_negocio = 'Café de Ana', foto = 'https://ejemplo.invalid/ana.webp' WHERE id = '${ANA}';
    INSERT INTO public.products_services (id, creador_id, titulo, estatus, is_hidden) VALUES
      ('${producto(1)}', '${VENDE}', 'Bici', 'disponible', false), ('${producto(2)}', '${VENDE}', 'Mesa', 'pausado', false),
      ('${producto(3)}', '${ANA}', 'Café', 'disponible', false), ('${producto(4)}', '${BETO}', 'Silla', 'eliminado', false),
      ('${producto(5)}', '${CARLA}', 'Lámpara', 'disponible', true);
    UPDATE public.chats SET ultimo_producto_id = '${producto(1)}' WHERE id IN (${lista(chat(1), chat(4), chat(40))});
    UPDATE public.chats SET ultimo_producto_id = '${producto(2)}' WHERE id IN (${lista(chat(2), chat(6), chat(41))});
    -- Donde Vende compra: lo del negocio, algo que ya no existe y algo escondido.
    INSERT INTO public.chats (id, comprador_id, vendedor_id, ultimo_producto_id, no_leidos_comprador, no_leidos_vendedor, updated_at) VALUES
      ('${chat(801)}', '${VENDE}', '${ANA}', '${producto(3)}', 2, 1, '2026-12-01 11:30:30+00'),
      ('${chat(802)}', '${VENDE}', '${BETO}', '${producto(4)}', 0, 6, '2026-12-01 11:20:30+00'),
      ('${chat(803)}', '${VENDE}', '${CARLA}', '${producto(5)}', 0, 0, '2026-12-01 11:10:30+00'),
      -- Y uno donde está de los dos lados: es un solo renglón.
      ('${chat(804)}', '${VENDE}', '${VENDE}', NULL, 0, 0, '2026-12-01 11:40:30+00');
    ALTER TABLE public.messages DISABLE TRIGGER USER;
    INSERT INTO public.messages (id, chat_id, autor_id, texto, attachments, message_type, is_hidden, created_at) VALUES
      ('${id(1)}', '${chat(1)}', '${persona(1)}', '¿Sigue disponible?', '[]', 'user_text', false, '2026-11-30 10:00+00'),
      ('${id(2)}', '${chat(1)}', '${VENDE}', 'Sí, claro', '[]', 'user_text', false, '2026-11-30 10:05+00'),
      ('${id(3)}', '${chat(2)}', '${persona(2)}', '', '${foto}', 'user_text', false, '2026-11-30 10:00+00'),
      ('${id(4)}', '${chat(3)}', '${persona(3)}', 'Va largo', '[]', 'sale_proposed', false, '2026-11-30 10:00+00'),
      -- El último lo escondió moderación: se ve el anterior.
      ('${id(5)}', '${chat(8)}', '${persona(8)}', 'Este sí', '[]', 'user_text', false, '2026-11-30 10:00+00'),
      ('${id(6)}', '${chat(8)}', '${persona(8)}', 'Este no', '[]', 'user_text', true, '2026-11-30 10:05+00'),
      -- Vende borró los dos chats a las 10:01.
      ('${id(7)}', '${chat(10)}', '${persona(10)}', 'Lo de antes', '[]', 'user_text', false, '2026-11-30 10:00+00'),
      ('${id(8)}', '${chat(11)}', '${persona(11)}', 'Lo de antes', '[]', 'user_text', false, '2026-11-30 10:00+00'),
      ('${id(9)}', '${chat(11)}', '${persona(11)}', 'Lo nuevo', '[]', 'user_text', false, '2026-11-30 10:02+00'),
      -- A la misma hora manda el id.
      ('${id(11)}', '${chat(12)}', '${persona(12)}', 'El segundo', '[]', 'user_text', false, '2026-11-30 10:00+00'),
      ('${id(10)}', '${chat(12)}', '${persona(12)}', 'El primero', '[]', 'user_text', false, '2026-11-30 10:00+00'),
      -- Con alguien bloqueado queda lo que escribió uno mismo.
      ('${id(12)}', '${chat(6)}', '${VENDE}', 'Buenas', '[]', 'user_text', false, '2026-11-30 10:00+00'),
      ('${id(13)}', '${chat(6)}', '${persona(6)}', 'Ya no', '[]', 'user_text', false, '2026-11-30 10:05+00'),
      ('${id(14)}', '${chat(801)}', '${ANA}', 'Listo tu café', '[]', 'user_text', false, '2026-11-30 10:00+00'),
      ('${id(15)}', '${chat(70)}', '${persona(70)}', 'De los viejos', '[]', 'user_text', false, '2026-11-30 10:00+00');
    ALTER TABLE public.messages ENABLE TRIGGER USER;
    UPDATE public.chats SET deleted_at_vendedor = '2026-11-30 10:01+00' WHERE id IN (${lista(chat(10), chat(11))});
    UPDATE public.profiles SET is_hidden = true WHERE id = '${persona(4)}';
    INSERT INTO public.user_blocks VALUES ('${VENDE}', '${persona(6)}'), ('${persona(7)}', '${VENDE}');
    DELETE FROM public.profiles WHERE id = '${persona(13)}';
    -- Quitados de la lista con mensajes sin leer: el 14 de la de Vende y el 15 de la de su cliente.
    UPDATE public.chats SET oculto_para_vendedor = true WHERE id = '${chat(14)}';
    UPDATE public.chats SET oculto_para_comprador = true, no_leidos_comprador = 4 WHERE id = '${chat(15)}';
    UPDATE public.chats SET updated_at = NULL WHERE id = '${chat(16)}';
    UPDATE public.chats SET no_leidos_comprador = NULL, no_leidos_vendedor = NULL, oculto_para_comprador = NULL, oculto_para_vendedor = NULL WHERE id = '${chat(17)}';
    INSERT INTO public.user_roles VALUES ('${CARLA}', 'admin'), ('${BETO}', 'moderator');`);

  for (const quien of [VENDE, ANA, BETO, CARLA, EXTRANO, ...[1, 4, 6, 7, 8, 10, 14, 15, 16, 17].map(persona)]) {
    const [antes, ahora] = [web(quien, false), web(quien, true)];
    const { value: entera } = await listaDeChats(antes.ctx, 30);
    const { value: primera } = await listaDeChats(ahora.ctx, 30);
    let { visibleChats, siguiente } = primera;
    while (siguiente) {
      const pagina = await masChats(ahora.ctx, siguiente);
      visibleChats = unirChats(visibleChats, pagina.visibleChats);
      siguiente = pagina.siguiente;
    }
    assert.deepEqual(visibleChats, entera.visibleChats, quien);
    assert.deepEqual(primera.visibleChats, entera.visibleChats.filter(({ id: uno }) => primera.visibleChats.some((otro) => otro.id === uno)), "y cada página, en ese orden");
    const cuenta = await contarNoLeidos(ahora.ctx);
    assert.deepEqual(cuenta, await contarNoLeidos(antes.ctx), quien);
    assert.equal(cuenta.count, visibleChats.reduce((suma, uno) => suma + filaDeChat(uno, quien).unread, 0), "el globo es la suma de los renglones");
    assert.equal(await contarEnElIcono(web(quien, false).ctx.supabase, quien), cuenta.count, "y el ícono del teléfono dice lo mismo");

    if (quien !== VENDE) continue;
    // Que la comparación sea sobre lo que dice ser.
    assert.equal(cuenta.count, 6, "cuatro donde vende y dos donde compra");
    assert.deepEqual([entera.visibleChats.length, primera.visibleChats.length], [77, 35], "sin el 13 ni el 14; con los treinta leidos, los cuatro sin leer y el que no tiene fecha");
    assert.deepEqual(antes.pedidas, ["rpc/mis_chats", "chats", "rpc/mis_chats_sin_leer", "chats", "chats"]);
    assert.deepEqual(ahora.pedidas, [...Array(3).fill("rpc/mis_chats"), "rpc/mis_chats_sin_leer"]);
    const uno = (cual: string) => visibleChats.find((c) => c.id === cual) as unknown as { comprador: Fila | null; vendedor: Fila | null; ultimo_producto: Fila | null; ultimo_mensaje: string | null };
    assert.deepEqual([1, 2, 3, 6, 8, 10, 11, 12, 70, 71].map((n) => uno(chat(n)).ultimo_mensaje),
      ["Tú: Sí, claro", "Foto", "Propuesta de venta", "Tú: Buenas", "Este sí", null, "Lo nuevo", "El segundo", "De los viejos", null]);
    assert.deepEqual([4, 5, 6, 7].map((n) => uno(chat(n)).comprador?.nombre), [undefined, "Cliente 5", undefined, undefined], "suspendida y bloqueadas no tienen nombre");
    assert.deepEqual([chat(1), chat(2), chat(5), chat(801), chat(802), chat(803)].map((cual) => uno(cual).ultimo_producto?.titulo), ["Bici", "Mesa", undefined, "Café", undefined, undefined]);
    assert.equal(uno(chat(801)).vendedor?.nombre_negocio, "Café de Ana");
  }
});

test("al quitar un chat de la lista el globo deja de contarlo; si le escriben, vuelve y cuenta solo lo nuevo", async () => {
  const globo = async (quien: string) => {
    const cuenta = await contarNoLeidos(web(quien, true).ctx);
    assert.deepEqual(await contarNoLeidos(web(quien, false).ctx), cuenta, "por los dos caminos");
    return cuenta.count;
  };
  await clientes(3);
  // En el 2, Vende es quien compra.
  await db.exec(`UPDATE public.chats SET comprador_id = vendedor_id, vendedor_id = comprador_id WHERE id = '${chat(2)}'`);

  for (const [n, lado] of [[1, "vendedor"], [2, "comprador"]] as const) {
    for (let veces = 0; veces < 3; veces++) await llega(chat(n), persona(n), "Lo de antes");
    await llega(chat(n), VENDE, "Te contesto al rato");
    assert.equal(await globo(VENDE), 3, lado);

    assert.deepEqual(await ocultarChat(web(VENDE, true).ctx, chat(n)), { success: true });
    assert.ok(!ids(await pedir(VENDE)).includes(chat(n)), lado);
    assert.equal(await globo(VENDE), 0, lado);
    assert.deepEqual([ids(await pedir(persona(n))), await globo(persona(n))], [[chat(n)], 1], "a la otra persona no se le mueve nada");

    await llega(chat(n), persona(n), "Lo nuevo");
    const vuelve = (await pedir(VENDE)).chats[0]!;
    assert.deepEqual([vuelve.id, vuelve[`no_leidos_${lado}`], (vuelve.messages as Fila[])[0]!.texto], [chat(n), 1, "Lo nuevo"]);
    assert.equal(await globo(VENDE), 1, lado);
    await como(VENDE, (tx) => tx.query("SELECT public.mark_messages_as_read($1, $2)", [chat(n), VENDE]));
    assert.equal(await globo(VENDE), 0, "al abrirlo se apaga");
  }
});

test("se puede aplicar dos veces, y se detiene si algo no cuadra", async () => {
  await clientes(2);
  await aplicar();
  assert.equal((await pedir(VENDE)).chats.length, 2);
  assert.deepEqual((await db.query("SELECT current_user::text AS quien, auth.uid() AS sesion")).rows, [{ quien: "postgres", sesion: null }], "deja la sesion como estaba");

  // Con las reglas de la base no contesta: una de sus funciones busca su tabla por el nombre suelto.
  await db.exec("ALTER FUNCTION public.has_role(uuid, public.app_role) RESET search_path");
  await assert.rejects(aplicar(), /user_roles/);
  await db.exec("ROLLBACK; ALTER FUNCTION public.has_role(uuid, public.app_role) SET search_path = public, pg_temp");
  // El nombre ya es de otra funcion.
  await db.exec("CREATE OR REPLACE FUNCTION public.mis_chats_sin_leer() RETURNS TABLE (chats integer, mensajes integer) LANGUAGE sql AS 'SELECT 1, 1'");
  await assert.rejects(aplicar(), /mis_chats_sin_leer/);
  await db.exec("ROLLBACK");
});

test("el regreso no deja nada, y se puede volver a aplicar", async () => {
  await clientes(2);

  await db.exec(`INSERT INTO supabase_migrations.schema_migrations VALUES ('${MIGRACION.slice(0, 14)}'), ('20261226000100')`);
  await db.exec(await leer(REVERSION));
  for (const funcion of ["public.mis_chats(integer,timestamptz,uuid,timestamptz,uuid[])", "public.mis_chats_sin_leer()"]) {
    assert.equal(await existe(funcion), false, funcion);
  }
  assert.deepEqual((await db.query("SELECT version FROM supabase_migrations.schema_migrations")).rows, [{ version: "20261226000100" }]);
  assert.deepEqual((await db.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'chats' ORDER BY 1")).rows.map((r) => r.indexname),
    ["chats_pkey", "idx_chats_comprador", "idx_chats_pair", "idx_chats_updated", "idx_chats_vendedor"]);
  assert.equal((await db.query("SELECT 1 FROM public.chats")).rows.length, 2, "los chats siguen");

  await aplicar();
  assert.equal((await pedir(VENDE)).chats.length, 2, "y se puede volver a poner");
});
