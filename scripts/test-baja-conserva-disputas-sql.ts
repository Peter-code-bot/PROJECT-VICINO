/**
 * La baja de una cuenta conserva las disputas en las que estuvo, sin la persona, y quita
 * su id de las fotos de comunidad y de evento (20261223233000_baja_conserva_disputas.sql).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. Corre el delete_user_data
 * vigente (20261217090500) sobre el arnes de comunidades, con la tabla real de disputes: sus
 * llaves, sus politicas y su RPC.
 *
 *   pnpm exec tsx --test scripts/test-baja-conserva-disputas-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import {
  comoUsuario, crearBaseConOrganizadores, darRol, esperaError, nuevaComunidad, nuevoMiembro, nuevoPerfil,
} from "./lib/pglite-comunidades";

const raiz = fileURLToPath(new URL("../", import.meta.url));
const MIGRACION = "supabase/migrations/20261223233000_baja_conserva_disputas.sql";
const REVERSION = "docs/rollback/20261223233000_baja_conserva_disputas_rollback.sql";
const BAJA_ANTERIOR = "supabase/migrations/20261217090500_pagos_cambios_venta_y_chat.sql";
/** Con \n aunque el checkout de Windows traiga \r\n: la migracion compara el md5 del cuerpo. */
const leer = async (archivo: string): Promise<string> =>
  (await readFile(path.join(raiz, archivo), "utf8")).replace(/\r\n/g, "\n");
const migracion = (nombre: string): Promise<string> => leer(`supabase/migrations/${nombre}`);

/** Lo que el arnes de comunidades no trae, o trae reducido, y aqui hace falta como en produccion. */
const PREVIO = `
  create function public.handle_updated_at() returns trigger language plpgsql as
    $$ begin new.updated_at = now(); return new; end $$;
  create type public.dispute_status as enum ('open', 'under_review', 'resolved_buyer', 'resolved_seller', 'closed');
  create table public.audit_log (
    id uuid primary key default gen_random_uuid(), actor_id uuid references auth.users(id) on delete set null,
    action text not null, target_type text, target_id text, metadata jsonb default '{}'::jsonb,
    created_at timestamptz not null default now()
  );
  alter table public.sale_confirmations
    add column product_id uuid references public.products_services(id) on delete cascade,
    add foreign key (buyer_id) references public.profiles(id) on delete cascade,
    add foreign key (seller_id) references public.profiles(id) on delete cascade;
  drop table public.disputes;
  -- disputes_admin_lectura mira user_roles con la sesion: cada quien lee sus roles, como en produccion.
  grant select on public.user_roles to authenticated;
  create policy "Users can view own roles" on public.user_roles
    for select to authenticated using ((select auth.uid()) = user_id);
  -- Las dos piezas de Pago al recibir que llama delete_user_data: tienen su propia prueba.
  create function public.pagos_bloquea_baja(p_user uuid) returns boolean language sql as $$ select false $$;
  create function public.pagos_anonimizar_usuario(p_user uuid) returns integer language sql as $$ select 0 $$;
`;

/** delete_user_data tal cual esta en un archivo, comentarios incluidos, hasta `cierre`. */
function bajaTalCual(sql: string, cierre = "$function$;"): string {
  const inicio = sql.indexOf("CREATE OR REPLACE FUNCTION public.delete_user_data(target_user_id uuid)");
  const fin = sql.indexOf(cierre, inicio);
  assert.ok(inicio >= 0 && fin > inicio, "no encontre delete_user_data");
  return sql.slice(inicio, fin + cierre.length);
}

function trozos(sql: string, patron: RegExp, cuantos: number, que: string): string {
  const hallados = [...sql.matchAll(patron)].map((m) => m[0]);
  assert.equal(hallados.length, cuantos, que);
  return hallados.join("\n");
}

/** La base como esta antes de esta migracion. */
async function baseAnterior(): Promise<PGlite> {
  const db = await crearBaseConOrganizadores();
  await db.exec(PREVIO);
  await db.exec(await migracion("20260320000013_disputes.sql"));
  await db.exec(trozos(await migracion("20260505000001_fix_delete_user_cascade.sql"),
    /ALTER TABLE disputes [\s\S]*?;/g, 6, "las llaves de disputes en 20260505000001"));
  await db.exec(trozos(await migracion("20260602000001_optimize_rls_performance.sql"),
    /ALTER POLICY "[^"]+" ON public\.disputes[\s\S]*?;/g, 3, "las politicas de disputes en 20260602000001"));
  await db.exec(await migracion("20260521000001_resolve_dispute_admin_rpc.sql"));
  const sinEscritura = await migracion("20261206004100_el_cliente_no_escribe_disputas.sql");
  await db.transaction(async (tx) => { await tx.exec(sinEscritura); });
  // Con su descripcion y sus permisos, que es como la deja la reversion.
  await db.exec(bajaTalCual(await leer(BAJA_ANTERIOR), "GRANT EXECUTE ON FUNCTION public.delete_user_data(uuid) TO service_role;"));
  return db;
}

async function aplicar(db: PGlite, sql?: string): Promise<void> {
  const texto = sql ?? (await leer(MIGRACION));
  await db.transaction(async (tx) => { await tx.exec(texto); });
}

async function baseConMigracion(): Promise<PGlite> {
  const db = await baseAnterior();
  await aplicar(db);
  return db;
}

/** delete_user_data como la llama delete-account. Devuelve lo que contesta. */
async function borrarDatos(db: PGlite, usuario: string): Promise<Record<string, number>> {
  const { rows } = await comoUsuario(db, null,
    () => db.query<{ r: { success: boolean; summary: Record<string, number> } }>(
      "select public.delete_user_data($1) as r", [usuario]), "service_role");
  assert.equal(rows[0]?.r.success, true);
  return rows[0]!.r.summary;
}

/** La baja completa: primero los datos, despues la cuenta de Auth. */
async function darDeBaja(db: PGlite, usuario: string): Promise<Record<string, number>> {
  const resumen = await borrarDatos(db, usuario);
  await db.query("delete from auth.users where id = $1", [usuario]);
  return resumen;
}

async function venta(db: PGlite, comprador: string, vendedor: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `with p as (insert into public.products_services (creador_id) values ($2) returning id)
     insert into public.sale_confirmations (buyer_id, seller_id, product_id) select $1, $2, id from p returning id`,
    [comprador, vendedor]);
  return rows[0]!.id;
}

interface Disputa {
  id: string; sale_confirmation_id: string | null; reporter_id: string | null; reported_id: string | null;
  motivo: string; descripcion: string | null; evidencia: string[] | null; status: string;
  resolucion: string | null; admin_id: string | null;
}

/** Una disputa como la dejaria un RPC de servidor: hoy el cliente no puede abrirlas. */
async function disputa(
  db: PGlite, reporta: string, reportado: string, o: { evidencia?: string[]; status?: string; venta?: string } = {},
): Promise<Disputa> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo, descripcion, evidencia, status)
     values ($1, $2, $3, 'No llego', 'Pague y no me entregaron nada', $4, $5::public.dispute_status) returning id`,
    [o.venta ?? (await venta(db, reporta, reportado)), reporta, reportado, o.evidencia ?? [], o.status ?? "open"]);
  return (await leerDisputa(db, rows[0]!.id))!;
}
async function leerDisputa(db: PGlite, id: string): Promise<Disputa | undefined> {
  const { rows } = await db.query<Disputa>(
    `select id, sale_confirmation_id, reporter_id, reported_id, motivo, descripcion, evidencia, status::text,
            resolucion, admin_id from public.disputes where id = $1`, [id]);
  return rows[0];
}
/** Desde aqui, cada UPDATE de una fila de esa tabla deja su id en public.escrituras. */
async function contarEscrituras(db: PGlite, tabla: "disputes" | "community_events"): Promise<void> {
  await db.exec(`
    create table public.escrituras (id uuid);
    create function public.apunta() returns trigger language plpgsql security definer as
      $$ begin insert into public.escrituras values (new.id); return null; end $$;
    create trigger apunta after update on public.${tabla} for each row execute function public.apunta();
  `);
}
async function cuantos(db: PGlite, sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from ${sql}`, params);
  return rows[0]!.n;
}
const visiblesPara = async (db: PGlite, quien: string | null): Promise<string[]> =>
  (await comoUsuario(db, quien, () => db.query<{ id: string }>("select id from public.disputes order by id")))
    .rows.map((r) => r.id);

/** Una foto como la guardan la app y sus CHECK: <comunidad>/<persona>/<archivo>.webp. */
const foto = (carpeta: string, persona: string): string => `${carpeta}/${persona}/${randomUUID()}.webp`;

async function evento(
  db: PGlite, comunidad: string, o: { creadoPor: string | null; foto: string | null; va?: string },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.community_events (community_id, creado_por, titulo, inicia_at, lugar_nombre, foto_path)
     values ($1, $2, 'Tianguis de prueba', now() + interval '3 days', 'Parque de prueba', $3) returning id`,
    [comunidad, o.creadoPor, o.foto]);
  const id = rows[0]!.id;
  if (o.va) await db.query("insert into public.community_event_rsvps (event_id, user_id) values ($1, $2)", [id, o.va]);
  return id;
}
async function leerEvento(db: PGlite, id: string): Promise<{ creado_por: string | null; foto_path: string | null } | undefined> {
  return (await db.query<{ creado_por: string | null; foto_path: string | null }>(
    "select creado_por, foto_path from public.community_events where id = $1", [id])).rows[0];
}
async function ponerFoto(db: PGlite, comunidad: string, ruta: string): Promise<void> {
  await db.query("update public.communities set foto_path = $2 where id = $1", [comunidad, ruta]);
}
async function leerComunidad(
  db: PGlite, id: string,
): Promise<{ owner_id: string | null; foto_path: string | null; archivada: boolean } | undefined> {
  return (await db.query<{ owner_id: string | null; foto_path: string | null; archivada: boolean }>(
    "select owner_id, foto_path, archived_at is not null as archivada from public.communities where id = $1", [id])).rows[0];
}

test("antes de la migracion, una disputa impide borrar la cuenta de cualquiera de los dos", async () => {
  const db = await baseAnterior();
  const [comprador, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  await disputa(db, comprador, vendedor);
  for (const persona of [comprador, vendedor]) {
    await esperaError(darDeBaja(db, persona), /disputes_sale_confirmation_id_fkey/, "23503");
    assert.equal(await cuantos(db, "public.profiles where id = $1", [persona]), 1, "y no se borro nada");
  }
  await db.close();
});

test("quien abrio una disputa termina su baja y la disputa se queda sin ella, sin la venta y sin sus archivos", async () => {
  const db = await baseConMigracion();
  const [comprador, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const antes = await disputa(db, comprador, vendedor, { evidencia: [foto(randomUUID(), comprador)] });

  const resumen = await darDeBaja(db, comprador);

  assert.equal(await cuantos(db, "auth.users where id = $1", [comprador]), 0);
  assert.deepEqual(await leerDisputa(db, antes.id),
    { ...antes, sale_confirmation_id: null, reporter_id: null, evidencia: [] });
  assert.equal(await cuantos(db, "public.disputes t where position($1 in t::text) > 0", [comprador]), 0,
    "en la disputa no queda ningun rastro del id de la persona");
  assert.equal(resumen.disputes_anonymized, 1);
  assert.equal("disputes" in resumen, false, "el resumen ya no dice que se borraron");
  assert.equal(resumen.sale_confirmations, 1);
  await db.close();
});

test("quien fue reportado tambien, y las pruebas de quien reporto se quedan", async () => {
  const db = await baseConMigracion();
  const [comprador, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const antes = await disputa(db, comprador, vendedor, {
    evidencia: [foto(randomUUID(), comprador), foto(randomUUID(), vendedor), foto(randomUUID(), comprador)],
  });
  await darDeBaja(db, vendedor);
  assert.deepEqual(await leerDisputa(db, antes.id), {
    ...antes, sale_confirmation_id: null, reported_id: null, evidencia: [antes.evidencia![0], antes.evidencia![2]],
  });
  await db.close();
});

test("si se van los dos, el caso queda sin nadie, el admin lo lee y lo resuelve", async () => {
  const db = await baseConMigracion();
  const [comprador, vendedor, admin, otroAdmin] = [
    await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
  ];
  await darRol(db, admin, "admin");
  await darRol(db, otroAdmin, "admin");
  // Una abierta por cada quien: cuando se va la segunda persona ya no hay venta que la una al caso.
  const conPruebas = () => ({ status: "under_review", evidencia: [comprador, vendedor].map((quien) => foto(randomUUID(), quien)) });
  const antes = await disputa(db, comprador, vendedor, conPruebas());
  const alReves = await disputa(db, vendedor, comprador, conPruebas());
  await darDeBaja(db, comprador);
  await darDeBaja(db, vendedor);
  const sinNadie = (d: Disputa): Disputa => ({ ...d, sale_confirmation_id: null, reporter_id: null, reported_id: null, evidencia: [] });
  const suelta = sinNadie(antes);
  assert.deepEqual(await leerDisputa(db, antes.id), suelta, "lo pendiente sigue pendiente");
  assert.deepEqual(await leerDisputa(db, alReves.id), sinNadie(alReves));

  assert.deepEqual(await visiblesPara(db, admin), [antes.id, alReves.id].sort());
  await comoUsuario(db, admin, () => db.query(
    "select public.resolve_dispute_admin($1, 'closed'::public.dispute_status, 'Las dos cuentas se borraron')", [antes.id]));
  const cerrada = { ...suelta, status: "closed", resolucion: "Las dos cuentas se borraron", admin_id: admin };
  assert.deepEqual(await leerDisputa(db, antes.id), cerrada);

  await darDeBaja(db, admin);
  assert.deepEqual(await leerDisputa(db, antes.id), { ...cerrada, admin_id: null }, "tambien si se va quien la resolvio");
  await db.close();
});

test("la baja no toca las disputas de otras personas", async () => {
  const db = await baseConMigracion();
  const [persona, otra, tercera] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  await disputa(db, persona, otra);
  const ajena = await disputa(db, otra, tercera, { evidencia: [foto(randomUUID(), otra)], status: "resolved_buyer" });
  const fila = async () => (await db.query("select * from public.disputes where id = $1", [ajena.id])).rows;
  const antes = await fila();
  await darDeBaja(db, persona);
  assert.deepEqual(await fila(), antes);
  await db.close();
});

test("una disputa sin una de las personas la ve la otra y el admin, nadie mas", async () => {
  const db = await baseConMigracion();
  const [comprador, vendedor, tercero, admin] = [
    await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db),
  ];
  await darRol(db, admin, "admin");
  const { id } = await disputa(db, comprador, vendedor);
  await darDeBaja(db, comprador);
  // Un token que aun no caduca, de la cuenta ya borrada, y una sesion sin identidad.
  assert.deepEqual(await visiblesPara(db, comprador), []);
  assert.deepEqual(await visiblesPara(db, null), []);
  assert.deepEqual(await visiblesPara(db, tercero), []);
  assert.deepEqual(await visiblesPara(db, vendedor), [id]);
  assert.deepEqual(await visiblesPara(db, admin), [id]);
  for (const quien of [vendedor, admin]) {
    await esperaError(comoUsuario(db, quien, () => db.query("update public.disputes set status = 'closed'")),
      /permission denied for table disputes/, "42501");
  }
  await db.close();
});

test("una venta en disputa sigue sin poder borrarse por otro camino: solo la baja la suelta", async () => {
  const db = await baseConMigracion();
  const [comprador, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const antes = await disputa(db, comprador, vendedor, { status: "closed" });
  // La segunda es borrar la cuenta a mano en el panel de Auth, sin pasar por delete_user_data.
  for (const [sql, id] of [
    ["delete from public.sale_confirmations where id = $1", antes.sale_confirmation_id],
    ["delete from auth.users where id = $1", vendedor],
  ]) {
    await esperaError(db.query(sql!, [id]), /disputes_sale_confirmation_id_fkey/, "23503");
  }
  assert.deepEqual(await leerDisputa(db, antes.id), antes);
  assert.equal(await cuantos(db, "public.sale_confirmations"), 1);

  await darDeBaja(db, vendedor);
  assert.deepEqual(await leerDisputa(db, antes.id), { ...antes, sale_confirmation_id: null, reported_id: null });
  assert.equal(await cuantos(db, "public.sale_confirmations"), 0);
  await db.close();
});

test("una disputa entre otras personas sobre una venta suya tampoco detiene la baja, y las conserva", async () => {
  const db = await baseConMigracion();
  const [persona, otra, tercera] = [await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const antes = await disputa(db, otra, tercera, { venta: await venta(db, otra, persona), evidencia: [foto(randomUUID(), otra)] });
  await darDeBaja(db, persona);
  assert.deepEqual(await leerDisputa(db, antes.id), { ...antes, sale_confirmation_id: null });
  await db.close();
});

test("la fila de una disputa se escribe una sola vez", async () => {
  const db = await baseConMigracion();
  const [comprador, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const { id } = await disputa(db, comprador, vendedor, { evidencia: [foto(randomUUID(), comprador)] });
  await contarEscrituras(db, "disputes");
  await darDeBaja(db, comprador);
  assert.equal(await cuantos(db, "public.escrituras where id = $1", [id]), 1);
  await db.close();
});

test("la foto que la persona puso a una comunidad se quita, la mande hoy ella u otra", async () => {
  const db = await baseConMigracion();
  const [persona, otra] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const heredada = await nuevaComunidad(db, persona);
  await nuevoMiembro(db, heredada, otra);
  await ponerFoto(db, heredada, foto(heredada, persona));
  const sola = await nuevaComunidad(db, persona);
  await ponerFoto(db, sola, foto(sola, persona));
  // La persona la mando antes, ya no esta y su foto sigue puesta.
  const anterior = await nuevaComunidad(db, otra);
  await ponerFoto(db, anterior, foto(anterior, persona));
  const ajena = await nuevaComunidad(db, otra);
  await nuevoMiembro(db, ajena, persona);
  const deOtra = foto(ajena, otra);
  await ponerFoto(db, ajena, deOtra);

  const resumen = await darDeBaja(db, persona);

  assert.deepEqual(await leerComunidad(db, heredada), { owner_id: otra, foto_path: null, archivada: false });
  assert.deepEqual(await leerComunidad(db, sola), { owner_id: null, foto_path: null, archivada: true });
  assert.deepEqual(await leerComunidad(db, anterior), { owner_id: otra, foto_path: null, archivada: false });
  assert.deepEqual(await leerComunidad(db, ajena), { owner_id: otra, foto_path: deOtra, archivada: false });
  assert.equal(resumen.communities_sin_foto, 3);
  assert.equal(await cuantos(db, "public.communities t where position($1 in t::text) > 0", [persona]), 0);
  await db.close();
});

test("la foto que puso a un evento se quita y el evento se queda, lo haya creado ella u otra", async () => {
  const db = await baseConMigracion();
  const [persona, otra] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, otra);
  await nuevoMiembro(db, comunidad, persona, "moderator");
  const suyo = await evento(db, comunidad, { creadoPor: persona, foto: foto(comunidad, persona) });
  const editado = await evento(db, comunidad, { creadoPor: otra, foto: foto(comunidad, persona) });
  const huerfano = await evento(db, comunidad, { creadoPor: null, foto: foto(comunidad, persona) });
  const conFotoDeOtra = foto(comunidad, otra);
  const creado = await evento(db, comunidad, { creadoPor: persona, foto: conFotoDeOtra });
  const ajeno = await evento(db, comunidad, { creadoPor: otra, foto: conFotoDeOtra });
  const sinFoto = await evento(db, comunidad, { creadoPor: otra, foto: null });

  const resumen = await darDeBaja(db, persona);

  assert.deepEqual(await leerEvento(db, suyo), { creado_por: null, foto_path: null });
  assert.deepEqual(await leerEvento(db, editado), { creado_por: otra, foto_path: null });
  assert.deepEqual(await leerEvento(db, huerfano), { creado_por: null, foto_path: null });
  assert.deepEqual(await leerEvento(db, creado), { creado_por: null, foto_path: conFotoDeOtra });
  assert.deepEqual(await leerEvento(db, ajeno), { creado_por: otra, foto_path: conFotoDeOtra });
  assert.deepEqual(await leerEvento(db, sinFoto), { creado_por: otra, foto_path: null });
  assert.equal(resumen.community_events_sin_foto, 3);
  assert.equal(await cuantos(db, "public.community_events t where position($1 in t::text) > 0", [persona]), 0);
  await db.close();
});

test("la fila de un evento suyo con su foto se escribe una sola vez", async () => {
  // Dos escrituras de la misma fila vuelven a correr sus FK con la fila ya tomada: la
  // cabecera de 20261214120000 explica por que eso puede cruzar dos transacciones.
  const db = await baseConMigracion();
  const [persona, otra] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const comunidad = await nuevaComunidad(db, otra);
  await nuevoMiembro(db, comunidad, persona, "moderator");
  const suyo = await evento(db, comunidad, { creadoPor: persona, foto: foto(comunidad, persona) });
  await contarEscrituras(db, "community_events");
  await darDeBaja(db, persona);
  assert.equal(await cuantos(db, "public.escrituras where id = $1", [suyo]), 1);
  await db.close();
});

test("sin disputas ni fotos, el resumen lo dice en cero y la baja sigue igual", async () => {
  const db = await baseConMigracion();
  const persona = await nuevoPerfil(db);
  const resumen = await darDeBaja(db, persona);
  assert.deepEqual(
    [resumen.disputes_anonymized, resumen.communities_sin_foto, resumen.community_events_sin_foto, resumen.profile],
    [0, 0, 0, 1]);
  assert.deepEqual(
    (await db.query<{ summary: unknown }>("select summary from public.account_deletion_log where deleted_user_id = $1", [persona])).rows[0]?.summary,
    resumen, "y es lo que queda en el registro");
  await db.close();
});

/** Las lineas que estan en `a` y no en `b`, respetando el orden (subsecuencia comun mas larga). */
function lineasDeMas(a: readonly string[], b: readonly string[]): string[] {
  const largo = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      largo[i]![j] = a[i] === b[j] ? largo[i + 1]![j + 1]! + 1 : Math.max(largo[i + 1]![j]!, largo[i]![j + 1]!);
    }
  }
  const sobran: string[] = [];
  let [i, j] = [0, 0];
  while (i < a.length) {
    if (j < b.length && a[i] === b[j]) { i++; j++; }
    else if (j < b.length && largo[i]![j + 1]! > largo[i + 1]![j]!) j++;
    else sobran.push(a[i++]!);
  }
  return sobran;
}

test("del cuerpo anterior solo salen el borrado de disputas y un comentario: guardas, candados y borrados siguen", async () => {
  const antes = bajaTalCual(await leer(BAJA_ANTERIOR)).split("\n");
  const ahora = bajaTalCual(await leer(MIGRACION)).split("\n");
  assert.deepEqual(lineasDeMas(antes, ahora).map((l) => l.trim()), [
    "--    que va (asistentes_count) y los de los hilos que escribio (post_id).",
    "-- Disputes",
    "DELETE FROM public.disputes",
    "WHERE reporter_id = target_user_id OR reported_id = target_user_id;",
    "GET DIAGNOSTICS cnt = ROW_COUNT;",
    "deleted_summary := deleted_summary || jsonb_build_object('disputes', cnt);",
    "",
  ]);
  const cuerpo = ahora.join("\n");
  assert.equal(cuerpo.match(/\bFOR UPDATE\b/g)?.length, 3, "conserva los tres FOR UPDATE");
  // Los eventos con foto suya se toman con los demas (paso 5), y sus hilos antes (paso 4).
  const [paso4, paso5] = ["-- 4. Las publicaciones", "-- 5. Los eventos"].map((t) => cuerpo.indexOf(t));
  const condicion = "split_part(e.foto_path, '/', 2) = target_user_id::text";
  const sitios = [...cuerpo.matchAll(/split_part\(e\.foto_path, '\/', 2\) = target_user_id::text/g)].map((m) => m.index);
  assert.equal(sitios.length, 3, condicion);
  assert.ok(sitios[0]! > paso4! && sitios[0]! < paso5!, "en el paso 4");
  assert.ok(sitios[1]! > paso5! && sitios[1]! < cuerpo.indexOf("-- Messages authored by user"), "en el paso 5");
  assert.ok(cuerpo.indexOf("UPDATE public.disputes d") < cuerpo.indexOf("DELETE FROM public.sale_confirmations"), "la disputa suelta la venta antes de que se borre");
});

const retrato = async (db: PGlite): Promise<Record<string, string[]>> => {
  const lineas = async (sql: string) => (await db.query<{ l: string }>(sql)).rows.map((r) => r.l);
  return {
    restricciones: await lineas(`select conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) as l
      from pg_constraint where connamespace = 'public'::regnamespace and contype <> 'n' order by 1`),
    columnas: await lineas(`select attrelid::regclass || ' ' || attname || ' ' || attnotnull as l from pg_attribute
      where attrelid in ('public.disputes'::regclass, 'public.communities'::regclass, 'public.community_events'::regclass)
        and attnum > 0 order by attrelid, attnum`),
    politicas: await lineas(`select tablename || policyname || cmd || coalesce(qual, '') || coalesce(with_check, '') as l
      from pg_policies order by 1`),
    permisos: await lineas(`select relname || ' ' || coalesce(relacl::text, '') as l from pg_class
      where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1`),
    disparadores: await lineas(`select pg_get_triggerdef(oid) || tgenabled::text as l from pg_trigger where not tgisinternal order by 1`),
    funciones: await lineas(`select proname || ' ' || md5(pg_get_functiondef(oid)) || coalesce(proacl::text, '') as l from pg_proc
      where pronamespace in ('public'::regnamespace, 'vicino_guard'::regnamespace) and prokind = 'f' order by 1`),
    comentarios: await lineas(`select objoid::regprocedure || ' ' || md5(description) as l from pg_description
      where classoid = 'pg_proc'::regclass and objoid = 'public.delete_user_data(uuid)'::regprocedure`),
    notas: await lineas(`select objsubid || ' ' || description as l from pg_description
      where classoid = 'pg_class'::regclass and objoid = 'public.disputes'::regclass order by 1`),
  };
};

test("la migracion solo cambia dos llaves, tres columnas y la funcion; se corre dos veces y se revierte", async () => {
  const db = await baseAnterior();
  const antes = await retrato(db);
  await aplicar(db);
  const despues = await retrato(db);
  const cambios = (clave: string) => despues[clave]!.filter((l) => !antes[clave]!.includes(l));
  assert.deepEqual(cambios("restricciones"), [
    "disputes disputes_reported_id_fkey FOREIGN KEY (reported_id) REFERENCES profiles(id) ON DELETE SET NULL",
    "disputes disputes_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES profiles(id) ON DELETE SET NULL",
  ]);
  assert.equal(despues.restricciones!.length, antes.restricciones!.length);
  assert.deepEqual(cambios("columnas"),
    ["disputes sale_confirmation_id false", "disputes reporter_id false", "disputes reported_id false"]);
  assert.equal(cambios("funciones").length, 1);
  assert.match(cambios("funciones")[0]!, /^delete_user_data /);
  for (const igual of ["politicas", "permisos", "disparadores"]) assert.deepEqual(despues[igual], antes[igual], igual);
  for (const [rol, puede] of [["anon", false], ["authenticated", false], ["service_role", true]] as const) {
    const { rows } = await db.query<{ ok: boolean }>(
      "select has_function_privilege($1::name, 'public.delete_user_data(uuid)', 'EXECUTE') as ok", [rol]);
    assert.equal(rows[0]?.ok, puede, rol);
  }

  await aplicar(db);
  assert.deepEqual(await retrato(db), despues, "correrla otra vez no cambia nada");

  await db.exec(await leer(REVERSION));
  assert.deepEqual(await retrato(db), antes, "sin disputas sueltas, la reversion deja todo como estaba");
  await aplicar(db);
  assert.deepEqual(await retrato(db), despues, "y se puede volver a aplicar");
  await db.close();
});

test("al correr, la reversion no toca las disputas sueltas; avisa de que se iran con la persona que queda, y asi es", async () => {
  const db = await baseConMigracion();
  const [comprador, vendedor] = [await nuevoPerfil(db), await nuevoPerfil(db)];
  const { id } = await disputa(db, comprador, vendedor);
  await darDeBaja(db, comprador);
  const suelta = await leerDisputa(db, id);
  const avisos: string[] = [];
  await db.exec(await leer(REVERSION), { onNotice: (n) => { avisos.push(n.message ?? ""); } });
  assert.deepEqual(await leerDisputa(db, id), suelta);
  assert.deepEqual((await retrato(db)).columnas!.filter((l) => /^disputes (sale|reporter|reported)/.test(l)),
    ["disputes sale_confirmation_id false", "disputes reporter_id false", "disputes reported_id true"]);
  assert.ok(avisos.some((a) => /sale_confirmation_id.*1 disputa/.test(a)), JSON.stringify(avisos));
  assert.ok(avisos.some((a) => /reporter_id.*1 disputa/.test(a)), JSON.stringify(avisos));
  assert.ok(avisos.some((a) => /1 disputa.*se borraran?.*se de de baja/.test(a)), JSON.stringify(avisos));
  await darDeBaja(db, vendedor);
  assert.equal(await leerDisputa(db, id), undefined);
  await db.close();
});

test("si delete_user_data no es la que se conoce, ni la migracion ni la reversion la pisan", async () => {
  const otra = `create or replace function public.delete_user_data(target_user_id uuid) returns jsonb language plpgsql
    security definer set search_path to 'public' as $$ begin return '{}'::jsonb; end $$;`;
  const db = await baseAnterior();
  await db.exec(otra);
  const antes = await retrato(db);
  await esperaError(aplicar(db), /delete_user_data no es la conocida/);
  assert.deepEqual(await retrato(db), antes);
  await esperaError(db.exec(await leer(REVERSION)), /delete_user_data no es la conocida/);
  await db.exec("rollback");
  assert.deepEqual(await retrato(db), antes);
  await db.close();
});

test("si algo no queda como debe, la comprobacion final de la migracion lo deshace todo", async () => {
  const sql = await leer(MIGRACION);
  const sin = (trozo: string, otro = ""): string => {
    assert.equal(sql.split(trozo).length, 2, `«${trozo}» aparece una sola vez`);
    return sql.replace(trozo, otro);
  };
  const casos: [string, RegExp][] = [
    [sin("FOREIGN KEY (reporter_id) REFERENCES public.profiles(id) ON DELETE SET NULL",
      "FOREIGN KEY (reporter_id) REFERENCES public.profiles(id) ON DELETE CASCADE"), /reporter_id/],
    [sin("FOREIGN KEY (reported_id) REFERENCES public.profiles(id) ON DELETE SET NULL",
      "FOREIGN KEY (reported_id) REFERENCES public.profiles(id)"), /reported_id/],
    // La llave de la venta tiene que seguir ahi y seguir impidiendo borrarla.
    ...["", ", add constraint disputes_sale_confirmation_id_fkey foreign key (sale_confirmation_id) references public.sale_confirmations(id) on delete set null"]
      .map((otra): [string, RegExp] => [
        `alter table public.disputes drop constraint disputes_sale_confirmation_id_fkey${otra};\n${sql}`, /la llave de disputes\.sale_confirmation_id/]),
    [sin("ALTER COLUMN reported_id DROP NOT NULL", "ALTER COLUMN motivo SET NOT NULL"), /reported_id sigue siendo NOT NULL/],
    [sin("jsonb_build_object('disputes_anonymized', cnt)", "jsonb_build_object('otra', cnt)"), /no quedo con el cuerpo/],
    [sin("REVOKE ALL ON FUNCTION public.delete_user_data(uuid) FROM PUBLIC, anon, authenticated;",
      "GRANT EXECUTE ON FUNCTION public.delete_user_data(uuid) TO authenticated;"), /no debe poder ejecutar/],
    [sin("GRANT EXECUTE ON FUNCTION public.delete_user_data(uuid) TO service_role;",
      "REVOKE ALL ON FUNCTION public.delete_user_data(uuid) FROM service_role;"), /service_role/],
    [`alter table public.disputes disable row level security;\n${sql}`, /sin RLS/],
    [`alter table public.disputes add column otra uuid references public.profiles(id);\n${sql}`, /otra llave/],
  ];
  for (const [mutada, mensaje] of casos) {
    const db = await baseAnterior();
    const antes = await retrato(db);
    await esperaError(aplicar(db, mutada), mensaje);
    assert.deepEqual(await retrato(db), antes, String(mensaje));
    await db.close();
  }
});
