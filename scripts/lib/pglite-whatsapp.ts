/**
 * Lo que comparten las pruebas de base de la bandeja de WhatsApp: lo minimo de Supabase que tocan sus migraciones, el
 * webhook firmado como lo firma Meta y las consultas hechas como las hace la app, con su rol y su sesion.
 *
 * Lo nuevo nace con los permisos que Supabase da por defecto, que son los que cada migracion tiene que quitar.
 */
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { sinCargar as sinCargarDe } from "./migraciones.mjs";
import { extraerFuncion, extraerFuncionTalCual } from "./pglite-comunidades";

const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
export const delRepo = async (ruta: string) => (await readFile(path.join(RAIZ, ruta), "utf8")).replaceAll("\r\n", "\n");
export const migracion = (nombre: string) => delRepo(`supabase/migrations/${nombre}.sql`);
export const reversion = (nombre: string) => delRepo(`docs/rollback/${nombre}_rollback.sql`);

/** Las de la bandeja que ya existian antes de atender a quien no ensena su numero. */
export const BASE = ["20261217100000_bandeja_whatsapp", "20261222003000_whatsapp_envio_y_cierre", "20261223235500_whatsapp_estado_por_id_propio"];
const BORRAR = "20261231001100_borrar_en_las_redes";
/** Las que siguen a la de lo que se contesta desde el telefono: dos vuelven a escribir el webhook, y necesitan las otras. */
export const HASTA_HOY = [
  "20261222235500_bandeja_meta", "20261223235800_redes_edicion_y_visto", "20261228000000_redes_del_vendedor",
  "20261228001000_redes_soltar_una_cuenta", "20261229000300_avisos_de_meta", "20261231000600_redes_whatsapp_al_dia", BORRAR,
  "20261231004400_whatsapp_leida_con_la_cuenta_suspendida",
  "20261231004500_redes_respuestas_automaticas",
];

const LA_BANDEJA = /^public\.(?:(?:ingerir_webhook|preparar_envio|cerrar_envio)_whatsapp|whatsapp_\w+)$/;
/** Las migraciones que escriben una de esas funciones y no se cargaron: con una que falte se prueba la de antes. */
export const sinCargar = (cargadas: readonly string[], funciones = LA_BANDEJA) => sinCargarDe(cargadas, (funcion) => funciones.test(funcion));

export const ANA = "00000000-0000-4000-8000-00000000000a";
export const BETO = "00000000-0000-4000-8000-00000000000b";
/** El numero de cada negocio, como lo identifica Meta. */
export const NUMERO_DE: Readonly<Record<string, string>> = { [ANA]: "123456789012345", [BETO]: "555000111222333" };

const ENTORNO = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  CREATE SCHEMA auth; CREATE SCHEMA cron; CREATE SCHEMA extensions; CREATE SCHEMA vault; CREATE SCHEMA vicino_guard; CREATE SCHEMA supabase_migrations;
  GRANT USAGE ON SCHEMA auth, extensions, vicino_guard TO anon, authenticated, service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE TABLE vault.decrypted_secrets (name text PRIMARY KEY, decrypted_secret text, created_at timestamptz DEFAULT now());
  CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
  CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text NOT NULL, command text NOT NULL);
  CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS
    $$ INSERT INTO cron.job VALUES ($1, $2, $3); SELECT 1::bigint $$;
  CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
  CREATE TABLE public.profiles (id uuid PRIMARY KEY, nombre text, username text, nombre_negocio text, seller_type text,
    es_vendedor boolean DEFAULT true, is_hidden boolean NOT NULL DEFAULT false, created_at timestamptz DEFAULT now());
  CREATE TABLE public.user_roles (user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE, role public.app_role);
  CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS
    $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
  CREATE PUBLICATION supabase_realtime;`;

/** Lo que usan de otras migraciones, tal cual esta en ellas: la regla de cuenta que comparte el chat, y como se llama una tienda. */
const PRESTADAS = [
  ["20260912120000_suspension_impide_escribir", "vicino_guard.cuenta_suspendida"],
  ["20261003213000_identidad_publica_modo_tienda", "public.profile_public_name"],
] as const;

/** Dos que tambien cambia la de borrar, de migraciones que aqui no se cargan. Letra por letra: si no son las que reviso, se detiene. */
const ANTES_DE_BORRAR = [
  ["20261223160000_bitacora_comunidades_y_whatsapp", "public.eliminar_canal_whatsapp"],
  ["20261223233000_baja_conserva_disputas", "public.delete_user_data"],
] as const;

export type Fila = Record<string, unknown>;

/** Quien escribe: con su numero, con el identificador que le da Meta, o con los dos. */
export interface Persona {
  numero?: string;
  bsuid?: string;
  usuario?: string;
  nombre?: string;
}

/** Un wamid valido y facil de reconocer. */
export const wamid = (nombre: string) => `wamid.${nombre.toUpperCase().replace(/[^A-Z0-9]/g, "").padEnd(24, "0")}`;
/** La hora de Meta: segundos desde 1970, en texto. */
export const haceMinutos = (minutos: number) => String(Math.floor(Date.now() / 1000) - minutos * 60);

/** Lo que manda Meta cuando `de` escribe. Lo que no se sabe de la persona no viene, ni en null. */
export const entrante = (de: Persona, mensaje: { id: string; timestamp?: string; type?: string; [clave: string]: unknown }) => ({
  contacts: [{ profile: { name: de.nombre, username: de.usuario }, wa_id: de.numero, user_id: de.bsuid }],
  messages: [{ from: de.numero, from_user_id: de.bsuid, timestamp: haceMinutos(1), type: "text", ...mensaje }],
});
export const texto = (body: string) => ({ text: { body } });

export async function crearBandeja(migraciones: string[]) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  const secreto = randomUUID();
  await db.exec(ENTORNO);
  await db.query("INSERT INTO vault.decrypted_secrets (name, decrypted_secret) VALUES ('whatsapp_app_secret', $1)", [secreto]);
  for (const [archivo, funcion] of PRESTADAS) await db.exec(extraerFuncion(await migracion(archivo), funcion) ?? `falta ${funcion}`);
  for (const nombre of migraciones) {
    if (nombre === BORRAR) {
      for (const [archivo, funcion] of ANTES_DE_BORRAR) await db.exec(extraerFuncionTalCual(await migracion(archivo), funcion) ?? `falta ${funcion}`);
      await db.exec("REVOKE ALL ON FUNCTION public.delete_user_data(uuid) FROM PUBLIC, anon, authenticated;");
    }
    await db.exec(`BEGIN; ${await migracion(nombre)} COMMIT;`);
  }

  const filas = async (sql: string, params: unknown[] = []) => (await db.query<Fila>(sql, params)).rows;

  /** Corre una consulta como la app. Devuelve las filas, o el codigo del error. */
  async function como(persona: string | null, sql: string, params: unknown[] = [], rol = persona ? "authenticated" : "anon"): Promise<Fila[] | string> {
    await db.exec(`BEGIN; SET LOCAL ROLE ${rol}; SELECT set_config('request.jwt.claim.sub', '${persona ?? ""}', true);`);
    try {
      const { rows } = await db.query<Fila>(sql, params);
      await db.exec("COMMIT");
      return rows;
    } catch (error) {
      await db.exec("ROLLBACK");
      return (error as { code: string }).code;
    }
  }

  /** Un aviso con todo lo que trae cada cambio, firmado. Devuelve el resumen del webhook. */
  async function avisarCambios(cambios: Array<{ field?: string; value: object }>, negocio = ANA): Promise<Record<string, number | boolean>> {
    const cuerpo = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{
        id: "987654321098765",
        changes: cambios.map(({ field = "messages", value }) => ({
          field,
          value: { messaging_product: "whatsapp", metadata: { phone_number_id: NUMERO_DE[negocio] }, ...value },
        })),
      }],
      // Meta no lo manda: hace distinto cada aviso, para no chocar con el freno de «mismo cuerpo».
      envio: randomUUID(),
    });
    const firma = `sha256=${createHmac("sha256", secreto).update(cuerpo, "utf8").digest("hex")}`;
    const r = await como(null, "SELECT public.ingerir_webhook_whatsapp($1, $2) AS r", [firma, cuerpo]);
    if (typeof r === "string") throw new Error(`el webhook fallo con ${r}`);
    return r[0]!.r as Record<string, number | boolean>;
  }
  const avisar = (value: object, negocio = ANA) => avisarCambios([{ value }], negocio);

  /** Deja a Ana y a Beto con su numero conectado y sin conversaciones. */
  async function empezar(): Promise<void> {
    await db.exec(`
      DELETE FROM public.profiles; DELETE FROM public.eventos_webhook_whatsapp; DELETE FROM public.estados_huerfanos_whatsapp;
      INSERT INTO public.profiles (id, nombre) VALUES ('${ANA}', 'Ana'), ('${BETO}', 'Beto');
      INSERT INTO public.canales_whatsapp (negocio_id, phone_number_id, waba_id)
        VALUES ('${ANA}', '${NUMERO_DE[ANA]}', '987654321098765'), ('${BETO}', '${NUMERO_DE[BETO]}', '987654321098765');`);
  }

  return { db, filas, como, avisar, avisarCambios, empezar };
}
