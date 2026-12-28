// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261231006100_solicitudes_de_borrado_en_el_panel: el equipo atiende desde el panel a quien pide que se borre lo suyo. Ve las
// solicitudes abiertas sin saber de quien son, encuentra una conversacion por la palabra que se acaba de mandar, sin leer nada, la
// vacia, y cierra las que no tienen nada que borrar. Solo el servidor, a nombre de un administrador, y queda en la bitacora.
//
//   pnpm exec tsx scripts/test-solicitudes-de-borrado-en-el-panel-sql.ts
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { aplicar, leerDelRepo, revertir } from "./lib/pglite-moderacion";
import {
  ADMIN, EN_EL_PANEL, REVERSION_DE_EN_EL_PANEL, avisoDeMeta, avisoDeWhatsApp, cargarCofre, crearBaseDeRedes, foto, idDeMeta, lasQueSiguen, llamar,
  nuevaTienda, pagina, pasosEn, rechaza, telefono, type Cofre, type Fila, type Red,
} from "./lib/pglite-redes";
import { entrante, haceMinutos, texto, wamid } from "./lib/pglite-whatsapp";

const LISTA = "solicitudes_de_borrado_abiertas";
const BUSCAR = "buscar_conversacion_para_vaciar";
const VACIAR = "vaciar_conversacion_de_red";
const CERRAR = "cerrar_solicitud_de_borrado";
const FIRMAS = [`public.${LISTA}()`, `public.${BUSCAR}(uuid,text)`, `public.${VACIAR}(uuid,text,uuid)`, `public.${CERRAR}(uuid,text)`];
const NO_LLEGA = /^permission denied for function/;
const SOLO_ADMIN = "Solo un administrador puede hacer esto.";
const secreto = randomBytes(16).toString("hex");

let db: PGlite;
let cofre: Cofre;
let pasos: ReturnType<typeof pasosEn>;

/** La base de hoy, con o sin esta. */
async function crear(conEsta = true): Promise<PGlite> {
  const base = await crearBaseDeRedes();
  for (const migracion of lasQueSiguen()) if (conEsta || migracion !== EN_EL_PANEL) await aplicar(base, migracion);
  return base;
}

before(async () => {
  cofre = await cargarCofre();
  db = await crear();
  pasos = pasosEn(db, cofre);
  await db.query("insert into vault.secrets (name, secret) values ('whatsapp_app_secret', $1)", [secreto]);
});
after(async () => { await db?.close(); });

const filas = async <T = Fila>(sql: string, valores: unknown[] = [], base = db) => (await base.query<T>(sql, valores)).rows;
const servidor = <T>(funcion: string, argumentos: Fila = {}) => llamar<T>(db, "service_role", null, funcion, argumentos);

interface Abiertas { sin_anotar: number; solicitudes: Array<{ codigo: string; encontrada: boolean; recibida_at: string; redes: Red[] }> }
interface Encontradas { demasiadas: boolean; conversaciones: Array<Record<"id" | "red" | "tienda" | "nombre" | "usuario" | "termina_en" | "escribio_at", string | null>> }
const abiertas = () => servidor<Abiertas>(LISTA);
const buscar = (p_palabra: string | null, p_actor_id: string | null = ADMIN) => servidor<Encontradas>(BUSCAR, { p_actor_id, p_palabra });
const vaciar = (p_red: string | null, p_conversacion_id: string | null, p_actor_id: string | null = ADMIN) =>
  servidor<null>(VACIAR, { p_actor_id, p_red, p_conversacion_id });
const cerrar = (p_codigo: string | null, p_actor_id: string | null = ADMIN) => servidor<null>(CERRAR, { p_actor_id, p_codigo });
const anotado = (accion: string) => filas("select actor_id, target_type, target_id, metadata from public.audit_log where action = $1 order by created_at", [accion]);

/** Alguien pide en Meta que se borre lo suyo, hace esos dias. */
async function pide(persona: string, dias = 0): Promise<string> {
  const { codigo } = await servidor<{ codigo: string }>("pedir_borrado_de_meta", { p_usuario_meta_id: persona, p_firmada_at: new Date().toISOString() });
  if (dias) await filas("update redes_privadas.solicitudes_de_borrado set recibida_at = recibida_at - make_interval(days => $2) where codigo = $1", [codigo, dias]);
  return codigo;
}

let folio = 0;
/** Le llega un mensaje a esa cuenta. `quien`: el identificador de Meta, un numero de WhatsApp o, si no lo ensena, su usuario. */
async function escribe(red: Red, cuenta: string, quien: string, dice: string): Promise<void> {
  folio += 1;
  const persona = /^\d+$/.test(quien) ? { numero: quien, nombre: "Clara" } : { bsuid: quien, nombre: "Clara" };
  const { firma, cuerpo } = red === "whatsapp"
    ? avisoDeWhatsApp(secreto, [{ numero: cuenta, value: entrante(persona, { id: wamid(`panel${folio}`), timestamp: haceMinutos(0), ...texto(dice) }) }])
    : avisoDeMeta(secreto, red, cuenta, [{ sender: { id: quien }, recipient: { id: cuenta }, timestamp: Date.now(), message: { mid: `mid_panel_${folio}`, text: dice } }]);
  const r = await llamar<Fila>(db, "anon", null, red === "whatsapp" ? "ingerir_webhook_whatsapp" : "ingerir_webhook_meta", { p_firma: firma, p_cuerpo: cuerpo });
  assert.equal(r.nuevos, 1, JSON.stringify(r));
}
async function conectada(red: Red, negocio = "Panadería Ana") {
  const tienda = await nuevaTienda(db, { negocio });
  const cuenta = red === "whatsapp" ? telefono() : pagina();
  const { llave } = await pasos.conectar(tienda, red, cuenta);
  return { tienda, cuenta: cuenta.cuenta_id, llave: llave.id };
}
const anotar = (llave: string, persona: string) => servidor<boolean>("anotar_usuario_de_llave", { p_llave_id: llave, p_usuario_meta_id: persona });
/** Las cuentas que quedan sin decir de quien son estorban a las demas pruebas. */
const anotarTodas = () => filas("update redes_privadas.llaves set usuario_meta_id = '99999' where estado = 'activa' and usuario_meta_id is null");
const textosDe = async (tienda: string) => (await filas<{ texto: string }>(
  "select texto from public.mensajes_meta where negocio_id = $1 union all select texto from public.mensajes_whatsapp where negocio_id = $1 order by 1", [tienda])).map((m) => m.texto);

test("solo las llama el servidor, y las que cambian o buscan algo, a nombre de un administrador", async () => {
  const [tienda, moderador] = [await nuevaTienda(db), await nuevaTienda(db)];
  await filas("insert into public.user_roles values ($1, 'moderator')", [moderador]);
  const id = randomUUID();
  const llamadas: Array<[string, Fila]> = [
    [LISTA, {}], [BUSCAR, { p_actor_id: ADMIN, p_palabra: "jacaranda" }], [VACIAR, { p_actor_id: ADMIN, p_red: "messenger", p_conversacion_id: id }],
    [CERRAR, { p_actor_id: ADMIN, p_codigo: "0".repeat(32) }],
  ];
  for (const [funcion, argumentos] of llamadas) {
    for (const [papel, quien] of [["anon", null], ["authenticated", tienda], ["authenticated", moderador], ["authenticated", ADMIN]] as const) {
      await rechaza(llamar(db, papel, quien, funcion, argumentos), "42501", NO_LLEGA);
    }
  }
  for (const quien of [tienda, moderador, randomUUID()]) {
    await rechaza(buscar("jacaranda", quien), "42501", SOLO_ADMIN);
    await rechaza(vaciar("messenger", id, quien), "42501", SOLO_ADMIN);
    await rechaza(cerrar("0".repeat(32), quien), "42501", SOLO_ADMIN);
  }
  for (const intento of [buscar("jacaranda", null), vaciar("messenger", id, null), cerrar("0".repeat(32), null)]) await rechaza(intento, "22023", "Falta quien lo pide.");
  assert.deepEqual(await filas("select 1 from public.audit_log where action in ('redes.buscar_conversacion', 'redes.vaciar_conversacion', 'redes.cerrar_solicitud')"), []);
});

test("las abiertas, de la mas vieja a la mas nueva, con sus redes y sin decir de quien son; sin ninguna, una lista vacia", async () => {
  assert.deepEqual(await abiertas(), { sin_anotar: 0, solicitudes: [] });
  const [persona, nadie] = [idDeMeta(), idDeMeta()];
  const [suMessenger, suWhatsApp] = [await conectada("messenger"), await conectada("whatsapp")];
  assert.equal((await abiertas()).sin_anotar, 2);
  for (const { llave } of [suMessenger, suWhatsApp]) assert.equal(await anotar(llave, persona), true);
  assert.equal((await abiertas()).sin_anotar, 0);

  const [nueva, vieja] = [await pide(persona), await pide(nadie, 3)];
  const { solicitudes } = await abiertas();
  assert.deepEqual(solicitudes.map(({ codigo, encontrada, redes }) => [codigo, encontrada, redes]), [[vieja, false, []], [nueva, true, ["messenger", "whatsapp"]]]);
  assert.deepEqual(Object.keys(solicitudes[0]!).sort(), ["codigo", "encontrada", "recibida_at", "redes"]);
  for (const suyo of [persona, nadie, suMessenger.cuenta, suMessenger.tienda]) assert.ok(!JSON.stringify(solicitudes).includes(suyo));

  await cerrar(vieja);
  assert.deepEqual((await abiertas()).solicitudes.map(({ codigo }) => codigo), [nueva]);
  // La otra la termina la tarea, cuando ya borro.
  await filas("select redes_privadas.limpiar_mis_redes()");
  assert.deepEqual((await abiertas()).solicitudes, []);
});

test("cerrar es solo para la que no tiene nada que borrar: ni las que termina la tarea, ni mientras alguna cuenta pueda ser suya", async () => {
  await anotarTodas();
  const [conAlgo, sinNada] = [idDeMeta(), idDeMeta()];
  await anotar((await conectada("messenger")).llave, conAlgo);
  const [deLaTarea, deNadie] = [await pide(conAlgo), await pide(sinNada)];
  await rechaza(cerrar(deLaTarea), "22023", /la termina la tarea/);

  const { llave } = await conectada("messenger");
  await rechaza(cerrar(deNadie), "22023", /sin anotar de quién son/);
  // Se vio que era suya y se anoto, pero falta repetir la solicitud.
  await anotar(llave, sinNada);
  await rechaza(cerrar(deNadie), "22023", /repite la solicitud/);
  assert.equal(await pide(sinNada), deNadie);
  await rechaza(cerrar(deNadie), "22023", /la termina la tarea/);

  const otra = await pide(idDeMeta());
  const antes = (await anotado("redes.cerrar_solicitud")).length;
  await cerrar(otra);
  assert.deepEqual((await anotado("redes.cerrar_solicitud")).slice(antes), [{ actor_id: ADMIN, target_type: "solicitud_de_borrado", target_id: otra, metadata: {} }]);
  assert.equal((await servidor<{ terminada: boolean }>("ver_solicitud_de_borrado", { p_codigo: otra })).terminada, true, "su pagina ya lo dice");
  for (const codigo of [otra, "0".repeat(32), "no-es-un-codigo", null]) await rechaza(cerrar(codigo), "22023", "Esa solicitud ya no está abierta.");
  assert.equal((await anotado("redes.cerrar_solicitud")).length, antes + 1);
});

test("el recorrido entero en las tres redes: con la palabra sale su conversacion, sin lo que escribio; se vacia solo esa, y queda anotado", async () => {
  for (const [red, clienta, otra] of [
    ["messenger", "900000000000011", "900000000000012"], ["instagram", "900000000000011", "900000000000012"],
    ["whatsapp", "5212220000011", "5212220000012"], ["whatsapp", "MX.1000000000011", "MX.1000000000012"],
  ] as const) {
    const { tienda, cuenta } = await conectada(red);
    const palabra = `jacaranda${folio}`;
    await escribe(red, cuenta, clienta, "¿Tienen pan de muerto?");
    await escribe(red, cuenta, clienta, `Va la palabra: ${palabra.toUpperCase()}`);
    await escribe(red, cuenta, otra, "¿A qué hora abren?");

    const antes = [(await anotado("redes.buscar_conversacion")).length, (await anotado("redes.vaciar_conversacion")).length] as const;
    const { demasiadas, conversaciones } = await buscar(palabra);
    assert.equal(demasiadas, false);
    const conNumero = /^521/.test(clienta);
    assert.deepEqual(conversaciones.map(({ red: cual, tienda: deQuien, termina_en }) => [cual, deQuien, termina_en]), [[red, "Panadería Ana", conNumero ? "0011" : null]]);
    const dicho = JSON.stringify(conversaciones);
    for (const suyo of ["pan de muerto", "Va la palabra", palabra, palabra.toUpperCase(), clienta, tienda]) assert.ok(!dicho.includes(suyo), `${red}: ${suyo}`);
    assert.deepEqual((await anotado("redes.buscar_conversacion")).slice(antes[0]), [{ actor_id: ADMIN, target_type: "conversacion_de_red", target_id: null, metadata: { encontradas: 1 } }]);

    const id = conversaciones[0]!.id!;
    await rechaza(vaciar(red === "whatsapp" ? "messenger" : "whatsapp", id), "22023", "Esa conversación ya no está. Búscala otra vez.");
    assert.equal((await textosDe(tienda)).length, 3);
    await vaciar(red, id);
    assert.deepEqual(await textosDe(tienda), ["¿A qué hora abren?"], red);
    assert.deepEqual((await anotado("redes.vaciar_conversacion")).slice(antes[1]), [{ actor_id: ADMIN, target_type: "conversacion_de_red", target_id: id, metadata: { red, userId: tienda } }]);
    assert.deepEqual(await buscar(palabra), { demasiadas: false, conversaciones: [] });
    const crudo = JSON.stringify(await filas("select cuerpo from public.eventos_webhook_whatsapp"));
    assert.ok(!crudo.toLowerCase().includes(palabra), "tampoco en lo que mando Meta");
  }
  for (const [red, id] of [["messenger", randomUUID()], ["telegram", randomUUID()], [null, null]] as const) await rechaza(vaciar(red, id), "22023", /ya no está/);
});

test("la palabra tiene que ser inventada: ni corta, ni con espacios, ni una que sale en muchas; y solo lo que escribio la persona en los ultimos 7 dias", async () => {
  for (const palabra of [null, "", "gracias", "dos palabras", "a".repeat(41)]) await rechaza(buscar(palabra), "22023", "Usa una sola palabra inventada, de 8 a 40 letras.");
  const { tienda, cuenta } = await conectada("messenger");
  for (let i = 0; i < 6; i++) await escribe("messenger", cuenta, `90000000000010${i}`, "Muchísimas felicidades, buenos días");
  assert.deepEqual(await buscar("felicidades"), { demasiadas: true, conversaciones: [] });
  assert.deepEqual((await anotado("redes.buscar_conversacion")).at(-1)!.metadata, { encontradas: 6 });
  // Los comodines de una busqueda no valen: se busca tal cual.
  for (const comodin of ["%%%%%%%%", "________", "felicid_des"]) assert.deepEqual(await buscar(comodin), { demasiadas: false, conversaciones: [] }, comodin);

  await escribe("messenger", cuenta, "900000000000201", "bugambilia77");
  assert.equal((await buscar("bugambilia77")).conversaciones.length, 1);
  await filas("update public.mensajes_meta set created_at = now() - interval '8 days' where negocio_id = $1", [tienda]);
  assert.equal((await buscar("bugambilia77")).conversaciones.length, 0);
  await filas("update public.mensajes_meta set created_at = now(), direccion = 'saliente', estado = 'enviado' where negocio_id = $1", [tienda]);
  assert.equal((await buscar("bugambilia77")).conversaciones.length, 0, "si la escribio la tienda no dice de quien es");
});

test("si vaciarla falla, tampoco queda anotada", async () => {
  const { tienda, cuenta } = await conectada("messenger");
  await escribe("messenger", cuenta, "900000000000301", "cempasuchil9");
  const [{ id }] = (await buscar("cempasuchil9")).conversaciones as [{ id: string }];
  const antes = await anotado("redes.vaciar_conversacion");
  await db.exec("create function public.no_deja() returns trigger language plpgsql as $$ begin raise exception 'no' using errcode = '55000'; end $$; create trigger no_deja before update on public.conversaciones_meta for each row execute function public.no_deja()");
  try {
    await rechaza(vaciar("messenger", id), "55000");
  } finally {
    await db.exec("drop trigger no_deja on public.conversaciones_meta; drop function public.no_deja()");
  }
  assert.deepEqual([await textosDe(tienda), await anotado("redes.vaciar_conversacion")], [["cempasuchil9"], antes]);
});

// --- Aplicarla y quitarla ---

test("agrega cuatro funciones y nada mas; se puede repetir, y la reversion deja la base como estaba", async () => {
  const base = await crear(false);
  try {
    const antes = await foto(base);
    await aplicar(base, EN_EL_PANEL);
    const conEsta = await foto(base);
    assert.deepEqual(conEsta.funciones.filter(({ firma }) => !FIRMAS.includes(firma)), antes.funciones);
    const nuevas = conEsta.funciones.filter(({ firma }) => FIRMAS.includes(firma));
    assert.equal(nuevas.length, 4);
    for (const { permisos, forma, nota } of nuevas) {
      assert.equal(permisos, "postgres:EXECUTE service_role:EXECUTE");
      assert.match(forma, /search_path=""/);
      assert.match(nota ?? "", /Solo la llama el servidor/);
    }
    for (const que of ["esquemas", "columnas", "restricciones", "indices", "tareas", "permisos"] as const) assert.deepEqual(conEsta[que], antes[que], que);
    await aplicar(base, EN_EL_PANEL);
    assert.deepEqual(await foto(base), conEsta);

    for (let vez = 0; vez < 2; vez++) {
      await revertir(base, REVERSION_DE_EN_EL_PANEL);
      assert.deepEqual(await foto(base), antes);
    }
    await aplicar(base, EN_EL_PANEL);
    assert.deepEqual(await foto(base), conEsta);
  } finally {
    await base.close();
  }
});

test("si alguna no es la que se reviso, no se aplica ni se revierte nada", async () => {
  const base = await crear();
  try {
    for (const firma of [...FIRMAS, "redes_privadas.vaciar_conversacion(text,uuid,timestamptz)"]) {
      const [{ def }] = (await filas<{ def: string }>("select pg_get_functiondef(to_regprocedure($1)) as def", [firma], base)) as [{ def: string }];
      await base.exec(def.replace("AS $function$", (inicio) => `${inicio}\n  -- Otra cosa.`));
      const antes = await foto(base);
      const intentos = [aplicar, ...(FIRMAS.includes(firma) ? [revertir] : [])];
      for (const intento of intentos) {
        const error = await rechaza(intento(base, intento === aplicar ? EN_EL_PANEL : REVERSION_DE_EN_EL_PANEL), "P0001");
        assert.ok(error.message.includes(firma), error.message);
      }
      assert.deepEqual(await foto(base), antes);
      await base.exec(def);
    }
  } finally {
    await base.close();
  }
});

test("el texto no lleva ninguna orden de borrar, ni su propia transaccion", async () => {
  const sql = await leerDelRepo(EN_EL_PANEL);
  assert.doesNotMatch(sql, /\b(?:delete|drop|truncate)\b/i);
  assert.doesNotMatch(sql, /^\s*(?:begin|commit)\s*;/im);
});
