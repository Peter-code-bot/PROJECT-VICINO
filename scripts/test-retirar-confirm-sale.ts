// PostgreSQL en WASM, sin red, cuentas ni claves reales.
//
// Comprueba 20261206231500_retirar_confirm_sale_y_cancel_sale.sql y su
// reversion. Las dos funciones se crean con la reversion (docs/rollback/), que
// copia el texto de pg_get_functiondef leido en produccion el 6-dic-2026 (solo
// lectura). Despues:
//   - la migracion, aplicada como scripts/apply-migration.mjs (BEGIN ... COMMIT),
//     las quita a ellas y a nada mas, y se puede reaplicar;
//   - la reversion las devuelve con la misma definicion y los mismos permisos;
//   - su guarda se niega si otra funcion las nombra, y su verificacion final si
//     queda otra funcion con esos nombres en public.
// PGlite no es Supabase: no acredita la aplicacion remota.
//
//   pnpm exec tsx scripts/test-retirar-confirm-sale.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../", import.meta.url));
const VERSION = "20261206231500";
const ARCHIVO_MIGRACION = `supabase/migrations/${VERSION}_retirar_confirm_sale_y_cancel_sale.sql`;
const ARCHIVO_REVERSION = `docs/rollback/${VERSION}_retirar_confirm_sale_y_cancel_sale_rollback.sql`;
const CONFIRM = "public.confirm_sale(uuid)";
const CANCEL = "public.cancel_sale(uuid, text)";

// Lo que se leyo en produccion el 6-dic-2026. El md5 es el de pg_get_functiondef
// con CRLF pasado a LF: alli los cuerpos llevan CRLF y el repo guarda LF.
const ACL_PRODUCCION = "{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}";
const PRODUCCION = [
  {
    nombre: "public.cancel_sale",
    identidad: "p_sale_id uuid, p_reason text",
    argumentos: "p_sale_id uuid, p_reason text DEFAULT NULL::text",
    md5: "dd8409ec79b9c8e1bcf67c17d18e2314",
  },
  {
    nombre: "public.confirm_sale",
    identidad: "p_sale_id uuid",
    argumentos: "p_sale_id uuid",
    md5: "42b80d17fcff484560f1325c5a28d257",
  },
];

// Lo minimo de Supabase que hace falta: los roles de PostgREST, auth.uid(), el
// tipo sale_status que declaran los cuerpos y los privilegios por defecto que
// Supabase da a toda funcion nueva de public (por eso la reversion revoca a anon).
// otro.confirm_sale tiene la misma firma en otro esquema: la migracion no la toca.
const ESQUEMA = `
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
    AS $$SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
  GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
  CREATE TYPE public.sale_status AS ENUM ('pending_confirmation', 'completed', 'cancelled', 'expired');
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  CREATE SCHEMA otro;
  CREATE FUNCTION otro.confirm_sale(p_sale_id uuid) RETURNS void LANGUAGE plpgsql AS $$BEGIN END$$;
`;

type Foto = {
  nombre: string;
  identidad: string;
  argumentos: string;
  resultado: string;
  definer: boolean;
  volatilidad: string;
  config: string[] | null;
  dueno: string;
  lenguaje: string;
  acl: string | null;
  md5: string;
};

let checks = 0;
async function check(nombre: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log(`PASS ${nombre}`);
}

async function main() {
  const db = new PGlite();
  const migracion = await readFile(path.join(root, ARCHIVO_MIGRACION), "utf8");
  const reversion = await readFile(path.join(root, ARCHIVO_REVERSION), "utf8");

  /** Como scripts/apply-migration.mjs: todo en una transaccion; si falla, no queda nada. */
  async function aplicar(sql: string) {
    try {
      await db.exec(`BEGIN;\n${sql};\nCOMMIT;`);
    } catch (error) {
      await db.exec("ROLLBACK");
      throw error;
    }
  }

  async function foto(): Promise<Foto[]> {
    const { rows } = await db.query<Foto>(`
      SELECT n.nspname || '.' || p.proname AS nombre,
             pg_get_function_identity_arguments(p.oid) AS identidad,
             pg_get_function_arguments(p.oid) AS argumentos,
             pg_get_function_result(p.oid) AS resultado,
             p.prosecdef AS definer,
             p.provolatile::text AS volatilidad,
             p.proconfig AS config,
             pg_get_userbyid(p.proowner) AS dueno,
             l.lanname AS lenguaje,
             p.proacl::text AS acl,
             md5(replace(pg_get_functiondef(p.oid), chr(13) || chr(10), chr(10))) AS md5
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_language l ON l.oid = p.prolang
      WHERE n.nspname = 'public' AND p.proname IN ('confirm_sale', 'cancel_sale')
      ORDER BY n.nspname, p.proname`);
    return rows;
  }

  async function existe(firma: string): Promise<boolean> {
    const { rows } = await db.query<{ existe: boolean }>("SELECT to_regprocedure($1) IS NOT NULL AS existe", [firma]);
    return rows[0]?.existe === true;
  }

  async function puede(rol: string, firma: string): Promise<boolean> {
    const { rows } = await db.query<{ puede: boolean }>("SELECT has_function_privilege($1, $2, 'EXECUTE') AS puede", [rol, firma]);
    return rows[0]?.puede === true;
  }

  async function funcionesEnPublic(): Promise<number> {
    const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace");
    return rows[0].n;
  }

  try {
    await db.exec(ESQUEMA);

    await check("los dos archivos son ASCII y la migracion no usa CASCADE", async () => {
      for (const [nombre, texto] of [[ARCHIVO_MIGRACION, migracion], [ARCHIVO_REVERSION, reversion]]) {
        assert.match(texto, /^[\x00-\x7F]*$/, `${nombre} tiene bytes fuera de ASCII`);
        assert.ok(!texto.includes("\r"), `${nombre} tiene CR`);
      }
      const sinComentarios = migracion.replace(/--.*$/gm, "");
      assert.doesNotMatch(sinComentarios, /\bCASCADE\b/i);
      assert.match(sinComentarios, /DROP FUNCTION IF EXISTS public\.confirm_sale\(uuid\);/);
      assert.match(sinComentarios, /DROP FUNCTION IF EXISTS public\.cancel_sale\(uuid, text\);/);
    });

    await db.exec(reversion);
    const original = await foto();

    await check("la reversion crea las dos funciones tal como estan en produccion", async () => {
      assert.equal(original.length, 2);
      original.forEach((fila, i) => {
        const esperado = PRODUCCION[i];
        assert.equal(fila.nombre, esperado.nombre);
        assert.equal(fila.identidad, esperado.identidad, fila.nombre);
        assert.equal(fila.argumentos, esperado.argumentos, fila.nombre);
        assert.equal(fila.md5, esperado.md5, `${fila.nombre}: la definicion no es la de produccion`);
        assert.equal(fila.resultado, "void", fila.nombre);
        assert.equal(fila.definer, true, fila.nombre);
        assert.equal(fila.volatilidad, "v", fila.nombre);
        assert.deepEqual(fila.config, ["search_path=public, pg_temp"], fila.nombre);
        assert.equal(fila.dueno, "postgres", fila.nombre);
        assert.equal(fila.lenguaje, "plpgsql", fila.nombre);
        assert.equal(fila.acl, ACL_PRODUCCION, `${fila.nombre}: permisos distintos a los de produccion`);
      });
    });

    await check("con la reversion ejecutan authenticated y service_role; anon no", async () => {
      for (const firma of [CONFIRM, CANCEL]) {
        assert.equal(await puede("anon", firma), false, `anon sobre ${firma}`);
        assert.equal(await puede("authenticated", firma), true, `authenticated sobre ${firma}`);
        assert.equal(await puede("service_role", firma), true, `service_role sobre ${firma}`);
      }
    });

    await check("la migracion quita las dos funciones y nada mas", async () => {
      const antes = await funcionesEnPublic();
      await aplicar(migracion);
      assert.equal(await existe(CONFIRM), false, CONFIRM);
      assert.equal(await existe(CANCEL), false, CANCEL);
      assert.deepEqual(await foto(), []);
      assert.equal(await funcionesEnPublic(), antes - 2, "solo se fueron dos funciones de public");
      assert.equal(await existe("otro.confirm_sale(uuid)"), true, "la de otro esquema sigue");
      assert.equal(await existe("auth.uid()"), true);
    });

    await check("la migracion se puede reaplicar sin error", async () => {
      await aplicar(migracion);
      assert.equal(await existe(CONFIRM), false);
      assert.equal(await existe(CANCEL), false);
    });

    await check("la reversion las devuelve con la misma definicion y los mismos permisos", async () => {
      await db.exec(reversion);
      assert.deepEqual(await foto(), original);
      assert.equal(await puede("anon", CONFIRM), false);
      assert.equal(await puede("authenticated", CANCEL), true);
    });

    await check("la guarda se niega si otra funcion las nombra, y no deja nada a medias", async () => {
      await db.exec(`CREATE FUNCTION public.usa_confirm_sale(p uuid) RETURNS void LANGUAGE plpgsql
        AS $$BEGIN PERFORM public.confirm_sale(p); END$$`);
      await assert.rejects(() => aplicar(migracion), /nombran a confirm_sale o cancel_sale: usa_confirm_sale\(uuid\)/);
      assert.deepEqual(await foto(), original, "la migracion fallida no quito nada");
      await db.exec("DROP FUNCTION public.usa_confirm_sale(uuid)");
    });

    await check("la verificacion final se niega si queda otra funcion con esos nombres en public", async () => {
      await db.exec("CREATE FUNCTION public.cancel_sale(p_motivo text) RETURNS void LANGUAGE plpgsql AS $$BEGIN END$$");
      await assert.rejects(() => aplicar(migracion), /sigue habiendo una funcion confirm_sale o cancel_sale en public/);
      assert.equal(await existe(CONFIRM), true, "la migracion fallida no quito nada");
      assert.equal(await existe(CANCEL), true);
      await db.exec("DROP FUNCTION public.cancel_sale(text)");
      assert.deepEqual(await foto(), original);
    });

    await check("despues de todo, la migracion deja la base sin las dos funciones", async () => {
      await aplicar(migracion);
      assert.deepEqual(await foto(), []);
      assert.equal(await existe("otro.confirm_sale(uuid)"), true);
    });
  } finally {
    await db.close();
  }
  console.log(`PASS ${checks}/${checks} retiro de confirm_sale y cancel_sale, y su reversion. No acredita la aplicacion remota.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
