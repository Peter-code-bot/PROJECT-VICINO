/**
 * 20261231002700: los índices que usa la base cuando se va una cuenta, una publicación, un chat, un mensaje o una venta.
 *
 * En PGlite, con cada tabla reducida a las columnas que citan a otra: lo que se mira es si la búsqueda que hace la base entra por
 * el índice. La lista es la de las llaves que el revisor de Supabase marcó sin índice; cada una entra aquí o dice por qué no.
 *
 *   pnpm exec tsx scripts/test-indices-para-borrar-sql.ts
 */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test, { after, before } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { leerDelRepo } from "./lib/pglite-moderacion";
import { aplicar, revertir } from "./lib/probar-migracion";

const NOMBRE = "20261231002700_indices_para_borrar_en_cascada";
const MIGRACION = `supabase/migrations/${NOMBRE}.sql`;
const REGRESO = `docs/rollback/${NOMBRE}_rollback.sql`;

/** Las que reciben su índice: la tabla y sus columnas. */
const ENTRAN: Record<string, string[]> = {
  "public.messages": ["sale_confirmation_id"],
  "public.sale_confirmations": ["chat_id"],
  "public.loyalty_programs": ["seller_id"],
  "public.loyalty_events": ["actor_id"],
  "public.loyalty_redemptions": ["confirmed_by", "event_id"],
  "public.wallet_update_jobs": ["membership_id"],
  "public.canales_whatsapp": ["conectado_por"],
  "public.estados_huerfanos_whatsapp": ["negocio_id"],
  "redes_privadas.habilitados": ["habilitado_por"],
  "redes_privadas.llaves": ["canal_whatsapp_id", "canal_meta_id"],
  "actividad_panel_privada.interacciones_accesos": ["admin_id", "usuario_id"],
  "metricas_privadas.auditoria": ["actor"],
  "metricas_privadas.contextos": ["comprador", "vendedor", "publicacion_id"],
  "metricas_privadas.episodios": ["publicacion_id"],
  "metricas_privadas.hechos": ["publicacion_id", "contexto_id"],
  "metricas_privadas.senales": ["sesion_id"],
};

/** Las que ya tenían uno que sirve, y cómo lo escribe su migración. */
const YA_TENIAN: Record<string, RegExp> = {
  "communities.organizador_id": /on public\.communities \(organizador_id\)\s+where organizador_id is not null/i,
  "communities.organizador_verificado_por": /on public\.communities \(organizador_verificado_por\)\s+where organizador_verificado_por is not null/i,
  "community_events.post_id": /on public\.community_events \(post_id\)\s+where post_id is not null/i,
  "community_join_requests.resolved_by": /on public\.community_join_requests \(resolved_by\)\s+where resolved_by is not null/i,
  "community_post_pins.post_id": /community_post_pins_pkey primary key \(post_id\)/i,
  "community_posts.parent_post_id": /on public\.community_posts \(parent_post_id, community_id\)\s+where parent_post_id is not null/i,
  "canales_meta.conectado_por": /ON public\.canales_meta \(conectado_por\)\s+WHERE conectado_por IS NOT NULL/i,
  "conversaciones_meta.canal_id": /UNIQUE \(canal_id, contacto_id\)/i,
  "conversaciones_whatsapp.canal_id": /UNIQUE \(canal_id, wa_id\)/i,
  "conversaciones_whatsapp.unida_a": /ON public\.conversaciones_whatsapp \(unida_a\)\s+WHERE unida_a IS NOT NULL/i,
  "mensajes_meta.conversacion_id": /ON public\.mensajes_meta \(conversacion_id, marca_tiempo DESC\)/i,
  "mensajes_meta.enviado_por": /ON public\.mensajes_meta \(enviado_por, created_at DESC\)\s+WHERE enviado_por IS NOT NULL/i,
  "mensajes_whatsapp.conversacion_id": /ON public\.mensajes_whatsapp \(conversacion_id, marca_tiempo DESC\)/i,
  "mensajes_whatsapp.enviado_por": /ON public\.mensajes_whatsapp \(enviado_por\)\s+WHERE enviado_por IS NOT NULL/i,
  "messages.metricas_respuesta_a": /ON public\.messages\(metricas_respuesta_a\)\s+WHERE metricas_respuesta_a IS NOT NULL/i,
  "sale_confirmations.purchase_intent_message_id": /ON public\.sale_confirmations\(purchase_intent_message_id\)\s+WHERE purchase_intent_message_id IS NOT NULL/i,
  "interacciones_eventos.publicacion_id": /ON actividad_panel_privada\.interacciones_eventos \(publicacion_id\)\s+WHERE publicacion_id IS NOT NULL/i,
  "senales.exposicion_id": /ON metricas_privadas\.senales\(exposicion_id\) WHERE exposicion_id IS NOT NULL/i,
};

/** Las que no se recorren al irse nada de eso. */
const NO_SE_RECORREN = [
  "communities.categoria_id", "interacciones_eventos.categoria_id", "legal_acceptances.documento", "tokens_origen.codigo",
  "pagos_alertas.orden_id", "pagos_alertas.cuenta_id",
];

const PARES = Object.entries(ENTRAN).flatMap(([tabla, columnas]) => columnas.map((columna) => [tabla, columna] as const));

let db: PGlite;
before(async () => {
  db = new PGlite();
  await db.exec(`
    create schema supabase_migrations; create schema redes_privadas; create schema metricas_privadas; create schema actividad_panel_privada;
    create table supabase_migrations.schema_migrations (version text primary key, name text);
    create table public.citada (id int primary key);
    insert into public.citada select generate_series(1, 200);`);
  for (const [tabla, columnas] of Object.entries(ENTRAN)) {
    // Una se va con lo que cita y la otra solo lo suelta: la búsqueda es la misma.
    await db.exec(`
      create table ${tabla} (n serial, ${columnas.map((c) => `${c} int references public.citada(id) on delete set null`).join(", ")});
      insert into ${tabla} (${columnas.join(", ")}) select ${columnas.map(() => "nullif(g % 200, 0)").join(", ")} from generate_series(1, 2000) g;`);
  }
});
after(() => db.close());

/** Las llaves cuya búsqueda, la misma que hace la base al irse lo que citan, lee la tabla entera. */
async function leenTodo(): Promise<string[]> {
  const todas: string[] = [];
  await db.exec("analyze");
  for (const [tabla, columna] of PARES) {
    const { rows } = await db.query<Record<string, string>>(`explain select 1 from only ${tabla} x where ${columna} operator(pg_catalog.=) 7 for key share of x`);
    if (rows.some((r) => /Seq Scan/.test(r["QUERY PLAN"] ?? ""))) todas.push(`${tabla}.${columna}`);
  }
  return todas;
}
const indices = async () => (await db.query<{ d: string }>("select indexdef as d from pg_indexes where indexname like 'idx\\_%' order by 1")).rows.map(({ d }) => d);

test("las 46 que marcó el revisor están aquí: 22 reciben índice, 18 ya tenían y 6 no se recorren", () => {
  assert.deepEqual([PARES.length, Object.keys(YA_TENIAN).length, NO_SE_RECORREN.length], [22, 18, 6]);
  const nombres = [...PARES.map(([t, c]) => `${t.split(".")[1]}.${c}`), ...Object.keys(YA_TENIAN), ...NO_SE_RECORREN];
  assert.equal(new Set(nombres).size, 46);
});

test("las que se dejan fuera porque ya tenían índice lo siguen teniendo", async () => {
  const archivos = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql"));
  const todo = (await Promise.all(archivos.map((f) => leerDelRepo(`supabase/migrations/${f}`)))).join("\n");
  for (const [llave, texto] of Object.entries(YA_TENIAN)) assert.match(todo, texto, llave);
});

test("cada una de las 22 deja de leer la tabla entera, y aplicarla dos veces no cambia nada", async () => {
  assert.deepEqual(await leenTodo(), PARES.map(([t, c]) => `${t}.${c}`));
  await aplicar(db, MIGRACION);
  const deUna = await indices();
  assert.equal(deUna.length, 22);
  await aplicar(db, MIGRACION);
  assert.deepEqual(await indices(), deUna);
  assert.deepEqual(await leenTodo(), []);
});

test("irse una fila sigue soltando a quien la citaba", async () => {
  await db.exec("delete from public.citada where id = 7");
  for (const [tabla, columna] of PARES) {
    const { rows } = await db.query(`select count(*) filter (where ${columna} = 7)::int as quedan, count(*)::int as filas from ${tabla}`);
    assert.deepEqual(rows, [{ quedan: 0, filas: 2000 }], `${tabla}.${columna}`);
  }
});

test("el regreso los quita, y se puede correr dos veces", async () => {
  await db.query("insert into supabase_migrations.schema_migrations (version) values ($1)", [NOMBRE.slice(0, 14)]);
  for (let i = 0; i < 2; i++) await revertir(db, REGRESO);
  assert.deepEqual(await indices(), []);
  assert.deepEqual((await db.query("select version from supabase_migrations.schema_migrations")).rows, []);
});
