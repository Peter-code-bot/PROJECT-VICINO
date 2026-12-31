// PostgreSQL en WASM, sin red, cuentas ni secretos reales.
//
// 20261231006200_aviso_de_reportes_firmado: el aviso de cada reporte sale de la base con su firma y su hora, ademas del secreto,
// y /api/admin/report-webhook lo acepta tal como pg_net lo manda. Con la base de antes o la de ahora no se pierde ninguno.
//
//   pnpm exec tsx scripts/test-aviso-de-reportes-firmado.ts
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { cargarReal, sentryEspia } from "../apps/web/lib/pruebas/cargar-real";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";

const NOMBRE = "20261231006200_aviso_de_reportes_firmado";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REVERSION = `docs/rollback/${NOMBRE}_rollback.sql`;
const FUNCION = "public.notify_report_created()";
const SECRETO = randomBytes(32).toString("hex");

let db: PGlite;

/** Lo justo: la tabla con sus columnas, el Vault, y pg_net guardando lo que mandaria. La funcion es la de su migracion. */
before(async () => {
  db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema extensions; create extension pgcrypto with schema extensions;
    create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, name text);
    create schema vault; create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
    create schema net; create table net.http_request_queue (id bigint generated always as identity, url text, headers jsonb, body bytea);
    -- Como pg_net: el cuerpo se guarda, y sale, como el texto de ese jsonb.
    create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
      timeout_milliseconds integer default 5000) returns bigint language sql
      as $$ insert into net.http_request_queue (url, headers, body) values (url, headers, convert_to(body::text, 'UTF8')) returning id $$;
    create type public.report_reason as enum ('spam', 'child_safety', 'other');
    create table public.reports (id uuid primary key default gen_random_uuid(), reporter_id uuid, target_type text not null, target_id text not null,
      reason public.report_reason not null, description text, status text not null default 'pending', created_at timestamptz not null default now());
  `);
  await db.query("insert into vault.decrypted_secrets values ('webhook_secret', $1)", [SECRETO]);
  const vigente = /CREATE OR REPLACE FUNCTION public\.notify_report_created\(\)[\s\S]*?\n\$function\$;/.exec(await leerDelRepo("supabase/migrations/20261222160000_reportes_comprobados.sql"));
  await db.exec(vigente![0]);
  await db.exec(`revoke all on function ${FUNCION} from public;
    create trigger "report-notifier" after insert on public.reports for each row execute function ${FUNCION}`);
});
after(async () => { await db?.close(); });

interface Aviso { url: string; headers: Record<string, string>; cuerpo: string }

/** Alguien reporta algo, y eso es lo que sale. */
async function reportar(description: string | null = null, reason = "spam"): Promise<Aviso[]> {
  await db.exec("delete from net.http_request_queue");
  await db.query("insert into public.reports (reporter_id, target_type, target_id, reason, description) values ($1, 'listing', $2, $3::public.report_reason, $4)",
    [randomUUID(), randomUUID(), reason, description]);
  return (await db.query<Aviso>("select url, headers, convert_from(body, 'UTF8') as cuerpo from net.http_request_queue order by id")).rows;
}

/** Lo que contesta la ruta de verdad, y cuantos correos manda. Sin las cabeceras que diga `sin`. */
async function recibir({ url, headers, cuerpo }: Aviso, { sin = [], secreto = SECRETO }: { sin?: string[]; secreto?: string } = {}) {
  const [sentry, correos] = [sentryEspia(), [] as unknown[]];
  const { POST } = await cargarReal<{ POST: (peticion: Request) => Promise<Response> }>("app/api/admin/report-webhook/route.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/rate-limit": { reportIpRateLimit: null, reportUrgenteRateLimit: null, getClientIp: () => "192.0.2.1", check: async () => ({ success: true }) },
      "@/lib/email/resend": { escapeHtml: (s: string | null) => s ?? "", sendAdminEmail: async (correo: unknown) => (correos.push(correo), { sent: true }) },
    },
  });
  const puestas = Object.fromEntries(Object.entries(headers).filter(([cual]) => !sin.includes(cual)));
  process.env.SUPABASE_WEBHOOK_SECRET = secreto;
  const respuesta = await POST(new Request(url, { method: "POST", headers: puestas, body: cuerpo }));
  return { status: respuesta.status, correos: correos.length, avisos: sentry.captureMessage.llamadas.length };
}
const LLEGO = { status: 200, correos: 1, avisos: 0 };
const NO_PASO = { status: 401, correos: 0, avisos: 0 };
const huella = async () => (await db.query<{ h: string }>("select md5(prosrc) || coalesce(proacl::text, '') || array_to_string(proconfig, ',') as h from pg_proc where oid = $1::regprocedure", [FUNCION])).rows[0]!.h;

test("la base de antes no firma, y la ruta de ahora acepta sus avisos", async () => {
  const [aviso, ...mas] = await reportar();
  assert.deepEqual(mas, []);
  assert.deepEqual(Object.keys(aviso!.headers).sort(), ["Content-Type", "x-webhook-secret"]);
  assert.deepEqual(await recibir(aviso!), LLEGO);
});

test("la de ahora firma el cuerpo tal como sale, con su hora: pasa sin el secreto, y con el secreto solo, como la ruta de antes", async () => {
  const antes = await huella();
  await aplicar(db, MIGRACION);
  assert.notEqual(await huella(), antes);
  // Lo que cambia de forma al pasar por jsonb: acentos, comillas, saltos, emojis y claves en otro orden.
  for (const dice of [null, "Ñandú «vende» \"cosas\" \\ raras\n\tcon 🥖 y \u2028 saltos", "x".repeat(500)]) {
    const [aviso] = await reportar(dice);
    const { headers, cuerpo } = aviso!;
    assert.deepEqual(Object.keys(headers).sort(), ["Content-Type", "x-webhook-secret", "x-webhook-signature", "x-webhook-timestamp"]);
    const hora = headers["x-webhook-timestamp"]!;
    assert.ok(Math.abs(Date.now() / 1000 - Number(hora)) < 30);
    assert.equal(headers["x-webhook-signature"], `sha256=${createHmac("sha256", SECRETO).update(`${hora}.${cuerpo}`).digest("hex")}`);
    assert.equal((JSON.parse(cuerpo) as { record: { description: string | null } }).record.description, dice);

    assert.deepEqual(await recibir(aviso!), LLEGO);
    assert.deepEqual(await recibir(aviso!, { sin: ["x-webhook-secret"] }), LLEGO, "basta la firma");
    assert.deepEqual(await recibir(aviso!, { sin: ["x-webhook-signature", "x-webhook-timestamp"] }), LLEGO, "basta el secreto");
    assert.deepEqual(await recibir({ ...aviso!, cuerpo: cuerpo.replace("listing", "profile") }, { sin: ["x-webhook-secret"] }), NO_PASO);
    assert.deepEqual(await recibir(aviso!, { sin: ["x-webhook-secret"], secreto: "otro" }), NO_PASO);
  }
});

test("si no se puede firmar, el aviso sale con el secreto; sin el secreto en el Vault el reporte se guarda igual", async () => {
  await db.exec("alter schema extensions rename to otro");
  try {
    const [aviso] = await reportar(null, "child_safety");
    assert.deepEqual(Object.keys(aviso!.headers).sort(), ["Content-Type", "x-webhook-secret"]);
    assert.deepEqual(await recibir(aviso!), LLEGO);
    await assert.rejects(aplicar(db, MIGRACION), /pgcrypto/);
  } finally {
    await db.exec("alter schema otro rename to extensions");
  }
  await db.query("update vault.decrypted_secrets set name = 'otro'");
  const cuantos = async () => (await db.query<{ n: number }>("select count(*)::int as n from public.reports")).rows[0]!.n;
  const antes = await cuantos();
  assert.deepEqual([await reportar(), await cuantos()], [[], antes + 1]);
  await db.query("update vault.decrypted_secrets set name = 'webhook_secret'");
});

test("se puede aplicar otra vez; la reversion la deja como estaba, dos veces, y vuelve a entrar", async () => {
  const conFirma = await huella();
  await aplicar(db, MIGRACION);
  assert.equal(await huella(), conFirma);
  for (let vez = 0; vez < 2; vez++) await revertir(db, REVERSION);
  assert.notEqual(await huella(), conFirma);
  assert.deepEqual(Object.keys((await reportar())[0]!.headers).sort(), ["Content-Type", "x-webhook-secret"]);
  await aplicar(db, MIGRACION);
  assert.equal(await huella(), conFirma);
});

test("si la funcion no es la que se reviso, o la puede llamar una sesion, no se aplica", async () => {
  const [{ def }] = (await db.query<{ def: string }>("select pg_get_functiondef($1::regprocedure) as def", [FUNCION])).rows as [{ def: string }];
  await db.exec(def.replace("AS $function$", (inicio) => `${inicio}\n  -- Otra cosa.`));
  for (const intento of [() => aplicar(db, MIGRACION), () => revertir(db, REVERSION)]) await assert.rejects(intento(), /notify_report_created/);
  await db.exec(def);
  await db.exec(`grant execute on function ${FUNCION} to authenticated`);
  await assert.rejects(aplicar(db, MIGRACION), /permisos/);
  await db.exec(`revoke execute on function ${FUNCION} from authenticated`);
  await aplicar(db, MIGRACION);
  assert.doesNotMatch(await leerDelRepo(MIGRACION), /\b(?:delete|drop|truncate)\b/i);
});
