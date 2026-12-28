/**
 * El segundo en que empieza a valer un texto legal: qué enseña la web, qué se le pide a
 * cada persona y qué se guarda, justo antes y justo después.
 *
 * Son de verdad las funciones de la base (PostgreSQL en memoria, PGlite) y el lector de la
 * web con supabase-js. Lo único fingido es PostgREST: pasa a SQL lo que supabase-js manda.
 * Sin red, cuentas ni credenciales.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { cargarReal, sentryEspia } from "../apps/web/lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Peticion, type RespuestaFalsa } from "../apps/web/lib/pruebas/supabase-falso";
import { conTextosLegales } from "../apps/web/lib/pruebas/textos-legales";
import { funcionDe } from "./lib/migraciones.mjs";
import { aplicar, bloque, md5DelCuerpo, revertir, sinDejarHuella } from "./lib/probar-migracion";

type Documento = "terminos" | "aviso";
const ANA = "00000000-0000-4000-8000-00000000000a";
/** Los que inserta la migración, y los que se van a anunciar aquí. */
const HOY = { terminos: "1.1", aviso: "2.2" };
const NUEVOS = { terminos: "91.1", aviso: "92.1" };
const DIA = 86_400;
const AL_VENDER = "20261231002800_confirmacion_legal_al_empezar_a_vender";
const APLICAR = resolve(__dirname, `../supabase/migrations/${AL_VENDER}.sql`);
const REGRESO = resolve(__dirname, `../docs/rollback/${AL_VENDER}_rollback.sql`);
const EDITAR = "public.update_profile_and_pause_products(uuid,text,text,text,text,boolean,text,text,text,text)";

const db = new PGlite();
let pasan = 0;
async function comprobar(nombre: string, prueba: () => Promise<void>): Promise<void> {
  await prueba();
  pasan++;
  console.log(`PASA ${nombre}`);
}
const migracion = (nombre: string) => readFile(resolve(__dirname, "../supabase/migrations", nombre), "utf8");

async function preparar(): Promise<void> {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY,user_id text UNIQUE,nombre text NOT NULL DEFAULT 'Vecino',bio text,foto text,
      ubicacion text,es_vendedor boolean DEFAULT false,has_seen_onboarding boolean DEFAULT false,seller_type text DEFAULT 'casual',
      categoria_negocio text,nombre_negocio text,descripcion_negocio text,metodos_pago_aceptados text,alta_vendedor_paso text);
    CREATE TABLE categories(slug text PRIMARY KEY,activo boolean NOT NULL);
    CREATE TABLE products_services(creador_id uuid,estatus text);
  `);
  for (const nombre of [
    "20260521000011_rpc_update_profile_and_pause.sql", "20260826250000_profiles_username_editable.sql",
    "20260826251000_rpc_set_username.sql", "20260905100000_onboarding_por_pasos.sql",
    "20260714000002_onboarding_rpc_fail_loudly.sql", "20260903240000_registro_manual_activar_modo_vendedor.sql",
    "20260826380000_registro_y_aviso_de_cambios_legales.sql", "20261010120000_onboarding_por_dato_y_usuario.sql",
    "20261011120000_confirmacion_cuenta_y_checkpoint.sql",
  ]) await db.exec(await migracion(nombre));
  await db.query("INSERT INTO profiles(id,user_id,nombre) VALUES($1,'U0000001','Ana')", [ANA]);
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [ANA]);
  // Guardar el perfil: la función de hoy y, encima, la de esta migración.
  await db.exec(`CREATE FUNCTION public.guardar_enlaces_negocio(jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT $1 $$;
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`);
  await db.exec(funcionDe("20261230006000_editar_perfil_parcial", "public.update_profile_and_pause_products"));
  for (let i = 0; i < 2; i++) await aplicar(db, APLICAR);
  // Ana ya había confirmado lo que vale hoy.
  await db.query("SELECT confirmar_documentos_cuenta($1,$2,true,true)", [HOY.terminos, HOY.aviso]);
}

/** Anuncia cambios que valen dentro de esos segundos (negativos: ya valen). */
async function anunciar(cambios: Partial<Record<Documento, number>>): Promise<void> {
  for (const [documento, segundos] of Object.entries(cambios)) {
    await db.query(
      `INSERT INTO legal_documents(documento,version,publicado_en,vigente_desde,sustancial,resumen)
       VALUES($1,$2,now()+make_interval(secs=>$3)-interval '30 days',now()+make_interval(secs=>$3),true,'Cambio de prueba')`,
      [documento, NUEVOS[documento as Documento], segundos],
    );
  }
}

/** En una transacción now() no se mueve: aquí un segundo antes es exactamente un segundo antes. */
async function aEsaHora(cambios: Partial<Record<Documento, number>>, prueba: () => Promise<void>): Promise<void> {
  await db.exec("BEGIN");
  try {
    await anunciar(cambios);
    await prueba();
  } finally {
    await db.exec("ROLLBACK");
  }
}

/** Con los permisos de quien entra a la web, no con los del dueño. */
async function como<T>(rol: "anon" | "authenticated", hacer: () => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE ${rol}`);
  try {
    return await hacer();
  } finally {
    await db.exec("RESET ROLE");
  }
}

/** Lo que PostgREST haría con las peticiones de la web: el valor del filtro va como texto y lo lee Postgres. */
async function postgrest({ recurso, url }: Peticion): Promise<RespuestaFalsa> {
  if (recurso === "rpc/avisos_legales_pendientes") return { status: 200, body: (await db.query("SELECT * FROM avisos_legales_pendientes()")).rows };
  assert.equal(recurso, "legal_documents");
  const { searchParams } = new URL(url);
  const filtro = (columna: string, operador: string) => {
    const valor = searchParams.get(columna) ?? "";
    assert.ok(valor.startsWith(`${operador}.`), `${columna}=${valor}`);
    return valor.slice(operador.length + 1);
  };
  assert.equal(searchParams.get("order"), "vigente_desde.desc,publicado_en.desc");
  const { rows } = await db.query(
    "SELECT documento, version FROM legal_documents WHERE documento = $1 AND vigente_desde <= $2 ORDER BY vigente_desde DESC, publicado_en DESC",
    [filtro("documento", "eq"), filtro("vigente_desde", "lte")],
  );
  return { status: 200, body: rows };
}

/** Una web que trae esos textos, contra esta base. */
async function web(versiones: Record<Documento, string[]>) {
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({ usuario: null, alPedir: postgrest });
  const stubs = { ...conTextosLegales(versiones), "@sentry/nextjs": sentry };
  const { leerTextoVigente, textoAnunciado } = await cargarReal<typeof import("../apps/web/lib/legal/vigentes")>("lib/legal/vigentes.ts", { stubs });
  const { legalStateSchema } = await cargarReal<typeof import("../apps/web/lib/auth/confirmacion-legal")>("lib/auth/confirmacion-legal.ts", { stubs });
  return {
    vigente: async (documento: Documento) => (await como("anon", () => leerTextoVigente(cliente, documento)))?.version,
    viene: async (documento: Documento) => (await como("anon", () => textoAnunciado(cliente, documento)))?.texto.version ?? null,
    /** Si la puerta de cada página deja pasar a Ana. */
    pasa: async () => legalStateSchema.parse(await estado()).confirmed,
    avisos: () => sentry.captureMessage.llamadas.length,
  };
}

const uno = async <T>(sql: string, datos: unknown[] = []): Promise<T> => (await db.query<{ valor: T }>(sql, datos)).rows[0]!.valor;
const estado = () => como("authenticated", () => uno<{ confirmed: boolean; documents: Array<{ documento: Documento; version: string; confirmada: boolean }> }>("SELECT estado_confirmacion_legal() AS valor"));
const porConfirmar = async () => (await estado()).documents.filter(({ confirmada }) => !confirmada).map(({ documento, version }) => `${documento} ${version}`);
const guardadas = () => uno<number>("SELECT count(*)::int AS valor FROM legal_acceptances WHERE user_id=$1", [ANA]);

/** Confirma esas versiones: el código de error si la base dice que no. */
async function confirmar(terminos: string, aviso: string): Promise<string | null> {
  await db.exec("SAVEPOINT antes; SET LOCAL ROLE authenticated");
  try {
    await db.query("SELECT confirmar_documentos_cuenta($1,$2,true,true)", [terminos, aviso]);
    await db.exec("RESET ROLE");
    return null;
  } catch (error) {
    // Volver al punto devuelve también el permiso, que con la transacción rota no se puede quitar.
    await db.exec("ROLLBACK TO SAVEPOINT antes");
    return (error as { code?: string }).code ?? "sin código";
  }
}

/** Ana guarda su perfil: el código de error si la base dice que no. */
async function guardarPerfil(vender: boolean | null, bio: string, quien = ANA): Promise<string | null> {
  await db.exec("SAVEPOINT antes; SET LOCAL ROLE authenticated");
  try {
    await db.query("SELECT update_profile_and_pause_products($1,'Ana',$2,NULL,NULL,$3)", [quien, bio, vender]);
    await db.exec("RESET ROLE");
    return null;
  } catch (error) {
    await db.exec("ROLLBACK TO SAVEPOINT antes");
    return (error as { code?: string }).code ?? "sin código";
  }
}
const perfil = () => uno<string>("SELECT concat_ws(' ', es_vendedor, bio) AS valor FROM profiles WHERE id=$1", [ANA]);

async function main(): Promise<void> {
  await preparar();
  const nueva = await web({ terminos: [HOY.terminos, NUEVOS.terminos], aviso: [HOY.aviso, NUEVOS.aviso] });
  const vieja = await web({ terminos: [HOY.terminos], aviso: [HOY.aviso] });

  await comprobar("sin cambios anunciados todo sigue como hoy", async () => {
    for (const cual of [nueva, vieja]) {
      assert.deepEqual([await cual.vigente("terminos"), await cual.vigente("aviso")], [HOY.terminos, HOY.aviso]);
      assert.deepEqual([await cual.viene("terminos"), await cual.viene("aviso")], [null, null]);
      assert.equal(await cual.pasa(), true);
    }
  });

  await comprobar("un segundo antes vale el de siempre, se anuncia el nuevo y todavía no se puede aceptar", () => aEsaHora({ terminos: 1 }, async () => {
    assert.equal(await nueva.vigente("terminos"), HOY.terminos);
    assert.equal(await nueva.viene("terminos"), NUEVOS.terminos);
    assert.equal(await nueva.pasa(), true);
    assert.equal(await confirmar(NUEVOS.terminos, HOY.aviso), "22023");
    assert.equal(await confirmar(HOY.terminos, HOY.aviso), null);
  }));

  for (const [cuando, segundos] of [["en el segundo exacto", 0], ["un segundo después", -1]] as const) {
    await comprobar(`${cuando} vale el nuevo, deja de anunciarse y se pide solo ese`, () => aEsaHora({ terminos: segundos }, async () => {
      assert.equal(await nueva.vigente("terminos"), NUEVOS.terminos);
      assert.equal(await nueva.viene("terminos"), null);
      assert.equal(await nueva.vigente("aviso"), HOY.aviso);
      assert.equal(await nueva.pasa(), false);
      assert.deepEqual(await porConfirmar(), [`terminos ${NUEVOS.terminos}`]);
      // Quien dejó abierta la pantalla con el texto anterior no puede confirmarlo ya.
      assert.equal(await confirmar(HOY.terminos, HOY.aviso), "22023");
      assert.equal(await confirmar(NUEVOS.terminos, HOY.aviso), null);
      assert.equal(await nueva.pasa(), true);
      assert.equal(await guardadas(), 3, "lo que había confirmado antes se conserva");
    }));
  }

  await comprobar("con un texto por confirmar, quien ya vende guarda su perfil y se da de baja; para empezar a vender se confirma antes", () => aEsaHora({}, async () => {
    // Lo otro que se confirma al empezar a vender, que esta prueba no mira.
    await db.query("UPDATE profiles SET seller_visibility_confirmed_at=now(), seller_visibility_version='vendedor-v1' WHERE id=$1", [ANA]);
    assert.equal(await guardarPerfil(true, "Empiezo"), null);
    await anunciar({ terminos: -1 });
    assert.deepEqual(await porConfirmar(), [`terminos ${NUEVOS.terminos}`]);
    assert.equal(await guardarPerfil(true, "Vendo pan"), null);
    assert.equal(await perfil(), "t Vendo pan");
    assert.equal(await guardarPerfil(false, "Ya no vendo"), null);
    assert.equal(await perfil(), "f Ya no vendo");
    // Volver a vender es empezar otra vez.
    assert.equal(await guardarPerfil(true, "Vuelvo"), "42501");
    assert.equal(await confirmar(NUEVOS.terminos, HOY.aviso), null);
    assert.equal(await guardarPerfil(true, "Vuelvo"), null);
    assert.equal(await perfil(), "t Vuelvo");
    // El perfil de otra persona sigue siendo de ella.
    assert.equal(await guardarPerfil(true, "Ajeno", "00000000-0000-4000-8000-00000000000b"), "42501");
  }));

  await comprobar("la reversión devuelve la función anterior, y la migración no pisa una que no conozca", async () => {
    await db.query("INSERT INTO supabase_migrations.schema_migrations VALUES($1)", [AL_VENDER.slice(0, 14)]);
    for (let i = 0; i < 2; i++) await revertir(db, REGRESO);
    assert.equal(await md5DelCuerpo(db, EDITAR), "048b62e1c44a0c79cbbe83bba71c9287");
    assert.equal(await uno("SELECT count(*)::int AS valor FROM supabase_migrations.schema_migrations"), 0);
    await sinDejarHuella(db, async () => {
      await db.exec(funcionDe("20261230006000_editar_perfil_parcial", "public.update_profile_and_pause_products").replace("v_resultado jsonb;", "v_resultado jsonb; v_otra int;"));
      await assert.rejects(async () => db.exec(await bloque(APLICAR, "freno")), /no es el revisado/);
    });
    await aplicar(db, APLICAR);
  });

  await comprobar("dos documentos en fechas distintas: cada uno se pide el día que le toca", () => aEsaHora({ terminos: -1, aviso: 15 * DIA }, async () => {
    assert.deepEqual([await nueva.vigente("terminos"), await nueva.vigente("aviso")], [NUEVOS.terminos, HOY.aviso]);
    assert.deepEqual([await nueva.viene("terminos"), await nueva.viene("aviso")], [null, NUEVOS.aviso]);
    assert.deepEqual(await porConfirmar(), [`terminos ${NUEVOS.terminos}`]);
    assert.equal(await confirmar(NUEVOS.terminos, HOY.aviso), null);
    assert.equal(await nueva.pasa(), true);
    // Pasan los quince días.
    await db.exec("UPDATE legal_documents SET vigente_desde=vigente_desde-interval '15 days', publicado_en=publicado_en-interval '15 days' WHERE documento='aviso' AND vigente_desde>now()");
    assert.equal(await nueva.vigente("aviso"), NUEVOS.aviso);
    assert.deepEqual(await porConfirmar(), [`aviso ${NUEVOS.aviso}`]);
    assert.equal(await nueva.pasa(), false);
    assert.equal(await confirmar(NUEVOS.terminos, NUEVOS.aviso), null);
    assert.equal(await nueva.pasa(), true);
  }));

  await comprobar("con la web vieja después de la fecha: nadie se detiene, sigue el texto de antes y no se guarda nada", () => aEsaHora({ terminos: -1 }, async () => {
    const antes = await guardadas();
    assert.equal(await vieja.vigente("terminos"), HOY.terminos);
    assert.equal(await vieja.viene("terminos"), null);
    assert.equal(await vieja.pasa(), true);
    assert.deepEqual(await porConfirmar(), [`terminos ${NUEVOS.terminos}`], "en la base sigue sin confirmar: se pedirá cuando la web lo traiga");
    assert.equal(await confirmar(HOY.terminos, HOY.aviso), "22023");
    assert.equal(await guardadas(), antes);
    assert.ok(vieja.avisos() > 0);
    // Se publica la web con el texto y ahora sí se pide.
    assert.equal(await nueva.pasa(), false);
  }));

  await comprobar("posponer el cambio antes de su fecha deja todo como estaba", () => aEsaHora({ terminos: 1 }, async () => {
    await db.exec("UPDATE legal_documents SET vigente_desde=vigente_desde+interval '60 days' WHERE vigente_desde>now()");
    assert.equal(await nueva.vigente("terminos"), HOY.terminos);
    assert.equal(await nueva.viene("terminos"), NUEVOS.terminos);
    assert.equal(await nueva.pasa(), true);
  }));

  await comprobar("retirarlo antes de su fecha: deja de anunciarse y nunca empieza a valer", () => aEsaHora({ terminos: 1 }, async () => {
    await db.exec("UPDATE legal_documents SET sustancial=false, vigente_desde='infinity' WHERE vigente_desde>now()");
    assert.equal(await nueva.vigente("terminos"), HOY.terminos);
    assert.equal(await nueva.viene("terminos"), null);
    assert.equal(await nueva.pasa(), true);
  }));

  await comprobar("con menos de 30 días de anticipación, la base no lo acepta", async () => {
    await assert.rejects(
      db.exec("INSERT INTO legal_documents(documento,version,publicado_en,vigente_desde,sustancial,resumen) VALUES('terminos','93.1',now(),now()+interval '29 days',true,'Cambio de prueba')"),
      { code: "23514" },
    );
  });

  await comprobar("«now» se resuelve en cada consulta: el cambio llega solo, sin publicar nada", async () => {
    await anunciar({ terminos: 2 });
    assert.equal(await nueva.vigente("terminos"), HOY.terminos);
    await new Promise((seguir) => setTimeout(seguir, 2_500));
    assert.equal(await nueva.vigente("terminos"), NUEVOS.terminos);
    assert.equal(await nueva.viene("terminos"), null);
  });

  console.log(`${pasan} comprobaciones pasan (PGlite, sin red).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => db.close());
