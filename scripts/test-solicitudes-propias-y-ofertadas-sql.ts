/**
 * Quien ofertó sigue viendo la solicitud cuando se cierra o vence, con su oferta y nada más, y recibe un aviso cuando se
 * cierra. Quien la pidió lee todas las suyas y puede recuperar su zona (20261231000100).
 *
 * PostgreSQL en WASM (PGlite): sin red, cuentas ni claves reales. Las tablas y sus políticas salen de las migraciones que
 * las crearon, y cada llamada entra con el rol del cliente.
 *
 *   pnpm exec tsx scripts/test-solicitudes-propias-y-ofertadas-sql.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { bloquear, comoUsuario, esperaError, nuevoPerfil } from "./lib/pglite-comunidades";
import { aplicar, crearMarcador, deshaciendo, estado, leerDelRepo, rechaza, revertir } from "./lib/pglite-moderacion";
import { crearBaseSolicitudes, nuevaSolicitud, ofertar, ofertasQueLee } from "./lib/pglite-solicitudes";

const MIGRACION = "supabase/migrations/20261231000100_solicitudes_para_quien_oferto.sql";
const REVERSION = "docs/rollback/20261231000100_solicitudes_para_quien_oferto_rollback.sql";
/** Cada función nueva y otra versión suya, con otro cuerpo. */
const FUNCIONES: Readonly<Record<string, string>> = {
  "vicino_guard.solicitudes_que_oferte()": "returns uuid[] language sql as 'select null::uuid[]'",
  "public.notify_request_closed()": "returns trigger language plpgsql as 'begin return new; end'",
  "public.zona_de_mi_solicitud(p_solicitud uuid)": "returns jsonb language sql as 'select null::jsonb'",
};
const NUEVAS = Object.keys(FUNCIONES).map((firma) => firma.replace("p_solicitud ", ""));

const rolDe = (quien: string | null) => (quien ? "authenticated" : "anon");

/** Lo que esa persona lee al abrir una solicitud: su estado, cuántas categorías y de quién son las ofertas. */
async function abre(db: PGlite, quien: string | null, solicitud: string) {
  const { estatus, categorias } = await comoUsuario(db, quien, async () => ({
    estatus: (await db.query<{ status: string }>("select status from public.purchase_requests where id = $1", [solicitud])).rows[0]?.status ?? null,
    categorias: (await db.query("select categoria_id from public.purchase_request_categories where request_id = $1", [solicitud])).rows.length,
  }), rolDe(quien));
  return { estatus, categorias, ofertas: await ofertasQueLee(db, quien, solicitud) };
}

const NADA = { estatus: null, categorias: 0, ofertas: [] };

/** Las de una persona, como las pide «Mis solicitudes». */
const lasDe = (db: PGlite, dueno: string, quien: string) => comoUsuario(db, quien, async () => (await db.query<{ id: string }>(
  "select id from public.purchase_requests where buyer_id = $1 order by created_at desc, id desc", [dueno])).rows.map((f) => f.id));

/** El mismo cambio que manda «Cerrar solicitud». Devuelve cuántas cerró. */
const cerrar = (db: PGlite, quien: string, solicitud: string) => comoUsuario(db, quien, async () => (await db.query(
  "update public.purchase_requests set status = 'closed' where id = $1 and buyer_id = $2 and status = 'open' returning id", [solicitud, quien])).rows.length);

/** Sin pasar por la app, como la tarea que las vence. */
const pasarA = (db: PGlite, solicitud: string, estatus: "open" | "closed" | "expired") =>
  db.query("update public.purchase_requests set status = $2::public.request_status where id = $1", [solicitud, estatus]);

interface Aviso { tipo: string; titulo: string; mensaje: string; data: Record<string, unknown> }
/** Los avisos que esa persona ve en su campana sobre una solicitud. */
const avisosDe = (db: PGlite, quien: string, solicitud: string) => comoUsuario(db, quien, async () => (await db.query<Aviso>(
  "select tipo, titulo, mensaje, data from public.notifications where data ->> 'request_id' = $1 order by created_at", [solicitud])).rows);

const zona = (db: PGlite, quien: string | null, solicitud: string | null) => comoUsuario(db, quien, async () =>
  (await db.query<{ z: unknown }>("select public.zona_de_mi_solicitud($1) as z", [solicitud])).rows[0]?.z, rolDe(quien));

async function main() {
  const { check, terminar } = crearMarcador();
  const db = await crearBaseSolicitudes();
  for (const anterior of ["20261222190000_aviso_de_oferta_recibida", "20261229000700_contar_ofertas", "20261229000800_ofertas_de_sus_dos_lados"]) {
    await aplicar(db, `supabase/migrations/${anterior}.sql`);
  }
  const [duena, beto, caro, dani, visita] = [
    await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db), await nuevoPerfil(db)];
  const categoria = randomUUID();
  await db.query("insert into public.categories (id) values ($1)", [categoria]);
  /** Una solicitud de la dueña, con su categoría y las ofertas de esas personas. */
  const pedir = async (titulo: string, ...ofertan: string[]) => {
    const id = await nuevaSolicitud(db, duena, titulo);
    await db.query("insert into public.purchase_request_categories (request_id, categoria_id) values ($1, $2)", [id, categoria]);
    for (const quien of ofertan) await ofertar(db, quien, id);
    return id;
  };
  const [abierta, cerrada, vencida] = [await pedir("Busco silla", beto, dani), await pedir("Busco mesa", beto, dani), await pedir("Busco plomero", beto, dani)];
  await pasarA(db, cerrada, "closed");
  await pasarA(db, vencida, "expired");
  const antes = await estado(db);

  await check("hasta aquí, quien ofertó deja de ver la solicitud cuando se cierra o vence", async () => {
    assert.deepEqual(await abre(db, beto, abierta), { estatus: "open", categorias: 1, ofertas: [beto] });
    for (const id of [cerrada, vencida]) assert.deepEqual(await abre(db, beto, id), { ...NADA, ofertas: [beto] });
  });

  await check("se aplica, y otra vez sobre sí misma; solo agrega lo suyo", async () => {
    await aplicar(db, MIGRACION);
    const despues = await estado(db);
    await aplicar(db, MIGRACION);
    assert.deepEqual(await estado(db), despues);
    assert.deepEqual(despues.funciones.filter((f) => !NUEVAS.includes(f.firma)), antes.funciones);
    assert.equal(despues.funciones.length, antes.funciones.length + NUEVAS.length);
    assert.deepEqual(antes.permisos.filter((linea) => !despues.permisos.includes(linea)), [], "no quita nada");
    const agregadas = despues.permisos.filter((linea) => !antes.permisos.includes(linea));
    assert.equal(agregadas.length, 3, agregadas.join("\n"));
    assert.match(agregadas[0]!, /^disparador purchase_requests CREATE TRIGGER on_request_closed_notify AFTER UPDATE OF status /);
    assert.match(agregadas[1]!, /^politica purchase_request_categories\.prc_select_oferte SELECT \{authenticated\} using /);
    assert.match(agregadas[2]!, /^politica purchase_requests\.purchase_requests_select_oferte SELECT \{authenticated\} using /);
  });

  await check("no pisa una versión posterior de ninguna de sus funciones", async () => {
    const migracion = await leerDelRepo(MIGRACION);
    for (const [firma, otra] of Object.entries(FUNCIONES)) {
      await db.exec(`begin; create or replace function ${firma} ${otra};`);
      try {
        await assert.rejects(db.exec(migracion), /FRENO: \S+ ya existe con otro cuerpo/, firma);
      } finally {
        await db.exec("rollback");
      }
    }
  });

  await check("quien ofertó la ve abierta, cerrada y vencida, con sus categorías y solo su oferta", async () => {
    for (const quien of [beto, dani]) {
      for (const [id, estatus] of [[abierta, "open"], [cerrada, "closed"], [vencida, "expired"]] as const) {
        assert.deepEqual(await abre(db, quien, id), { estatus, categorias: 1, ofertas: [quien] });
      }
    }
  });

  await check("los demás, igual que antes: la abierta sí, la cerrada y la vencida no", async () => {
    for (const quien of [visita, null]) {
      assert.deepEqual(await abre(db, quien, abierta), { estatus: "open", categorias: 1, ofertas: [] });
      for (const id of [cerrada, vencida]) assert.deepEqual(await abre(db, quien, id), NADA);
    }
  });

  await check("quien la pidió lee todas las suyas con todas sus ofertas, y nadie más las encuentra", async () => {
    assert.deepEqual((await lasDe(db, duena, duena)).sort(), [abierta, cerrada, vencida].sort());
    assert.deepEqual(await lasDe(db, duena, visita), [abierta]);
    for (const id of [abierta, cerrada, vencida]) assert.deepEqual((await ofertasQueLee(db, duena, id)).sort(), [beto, dani].sort());
  });

  await check("con un bloqueo, con la cuenta de quien pidió oculta o sin su oferta, no la ve", async () => {
    const sinBeto = async (pasa: () => Promise<unknown>, ofertas: string[] = [beto]) => deshaciendo(db, async () => {
      await pasa();
      for (const id of [cerrada, vencida]) assert.deepEqual(await abre(db, beto, id), { ...NADA, ofertas });
    });
    await sinBeto(() => bloquear(db, duena, beto));
    await sinBeto(() => bloquear(db, beto, duena));
    await sinBeto(() => db.query("update public.profiles set is_hidden = true where id = $1", [duena]));
    await sinBeto(() => comoUsuario(db, beto, () => db.query("delete from public.request_responses where seller_id = $1", [beto])), []);
  });

  await check("cerrada, sigue sin poder ofertar, cambiar su oferta, tocar la solicitud ni leer dónde vive quien pidió", async () => {
    await esperaError(ofertar(db, visita, cerrada), /row-level security/, "42501");
    const como = (quien: string, sql: string) => comoUsuario(db, quien, async () => (await db.query(sql, [cerrada])).rows.length);
    await esperaError(como(beto, "update public.request_responses set message_offer = 'Otra' where request_id = $1"), /row-level security/, "42501");
    assert.equal(await como(beto, "update public.purchase_requests set status = 'open' where id = $1 returning id"), 0);
    assert.equal(await como(beto, "delete from public.purchase_requests where id = $1 returning id"), 0);
    await esperaError(como(beto, "select ubicacion_geo from public.purchase_requests where id = $1"), /permission denied/, "42501");
  });

  await check("al cerrarla, un aviso a cada quien que tiene una oferta en ella", async () => {
    const id = await pedir('Mesa "grande"', beto, caro, dani);
    await comoUsuario(db, caro, () => db.query("delete from public.request_responses where request_id = $1", [id]));
    assert.equal(await cerrar(db, visita, id), 0, "solo la cierra quien la pidió");
    assert.deepEqual(await avisosDe(db, beto, id), []);
    assert.equal(await cerrar(db, duena, id), 1);
    const aviso = { tipo: "solicitud_oferta", titulo: "Solicitud cerrada", mensaje: 'Ya se cerró la solicitud "Mesa "grande""', data: { request_id: id } };
    assert.deepEqual(await avisosDe(db, beto, id), [aviso]);
    assert.deepEqual(await avisosDe(db, dani, id), [aviso]);
    for (const quien of [caro, visita]) assert.deepEqual(await avisosDe(db, quien, id), []);
    assert.deepEqual((await avisosDe(db, duena, id)).map(({ titulo }) => titulo), ["Nueva oferta", "Nueva oferta", "Nueva oferta"], "los suyos no cambian");
    assert.deepEqual(await abre(db, beto, id), { estatus: "closed", categorias: 1, ofertas: [beto] }, "y el aviso abre algo que sí ve");

    await comoUsuario(db, duena, () => pasarA(db, id, "open"));
    assert.equal(await cerrar(db, duena, id), 1);
    assert.deepEqual(await avisosDe(db, beto, id), [aviso], "uno por persona y solicitud, aunque se cierre dos veces");
  });

  await check("no avisa al vencer ni si ya había vencido, ni si no la cierra quien la pidió, ni entre cuentas con un bloqueo", async () => {
    const [porVencer, interna, conBloqueos] = [await pedir("Busco pintor", beto), await pedir("Busco cama", beto), await pedir("Busco taza", beto, caro, dani)];
    // Con la sesión de quien la pidió, para que lo único que cambie sea de qué estado a cuál pasa.
    await comoUsuario(db, duena, () => pasarA(db, porVencer, "expired"));
    assert.equal(await cerrar(db, duena, porVencer), 0);
    await comoUsuario(db, duena, () => pasarA(db, porVencer, "closed"));
    await pasarA(db, interna, "closed");
    await deshaciendo(db, async () => {
      await bloquear(db, duena, beto);
      await bloquear(db, caro, duena);
      await comoUsuario(db, duena, () => pasarA(db, conBloqueos, "closed"));
      for (const quien of [beto, caro]) assert.deepEqual(await avisosDe(db, quien, conBloqueos), []);
      assert.equal((await avisosDe(db, dani, conBloqueos)).length, 1);
    });
    for (const id of [porVencer, interna]) assert.deepEqual(await avisosDe(db, beto, id), []);
  });

  await check("si se borra la cuenta de quien pidió, no avisa a nadie", () => deshaciendo(db, async () => {
    const contar = async () => (await db.query("select 1 from public.notifications where user_id = $1", [beto])).rows.length;
    const habia = await contar();
    await db.query("delete from public.profiles where id = $1", [duena]);
    assert.equal(await contar(), habia);
    assert.deepEqual(await abre(db, beto, abierta), NADA);
  }));

  await check("si avisar falla, la solicitud se cierra igual", async () => {
    const id = await pedir("Busco sillón", beto);
    await deshaciendo(db, async () => {
      await db.exec("alter table public.notifications add constraint sin_avisos check (titulo <> 'Solicitud cerrada') not valid");
      assert.equal(await cerrar(db, duena, id), 1);
      assert.deepEqual(await avisosDe(db, beto, id), []);
      assert.equal((await abre(db, duena, id)).estatus, "closed");
    });
  });

  await check("la zona de una solicitud solo se la da a quien la pidió", async () => {
    for (const id of [abierta, cerrada, vencida]) assert.deepEqual(await zona(db, duena, id), { lat: 19.04, lng: -98.2 });
    for (const quien of [beto, visita]) assert.equal(await zona(db, quien, abierta), null);
    for (const id of [randomUUID(), null]) assert.equal(await zona(db, duena, id), null);
    await deshaciendo(db, async () => {
      await db.query("update public.purchase_requests set ubicacion_geo = null where id = $1", [cerrada]);
      assert.equal(await zona(db, duena, cerrada), null);
    });
    await esperaError(zona(db, null, abierta), /permission denied/, "42501");
  });

  await check("lo interno no se puede llamar desde fuera", () => deshaciendo(db, async () => {
    await db.exec("set local role anon");
    await rechaza(db, "select vicino_guard.solicitudes_que_oferte()", [], "42501", /permission denied/);
    await rechaza(db, "select public.notify_request_closed()", [], "42501", /permission denied/);
    await db.exec("set local role authenticated");
    await rechaza(db, "select public.notify_request_closed()", [], "42501", /permission denied/);
  }));

  await check("la reversión la deja como estaba", async () => {
    await revertir(db, REVERSION);
    assert.deepEqual(await estado(db), antes);
    for (const id of [cerrada, vencida]) assert.deepEqual(await abre(db, beto, id), { ...NADA, ofertas: [beto] });
  });

  await db.close();
  terminar();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
