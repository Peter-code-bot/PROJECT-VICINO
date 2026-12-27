// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261228000800_avisos_de_las_redes_al_telefono: cuando un cliente escribe por WhatsApp, Instagram o Messenger suena el
// telefono de esa tienda, una vez por conversacion mientras no la lea, y el aviso no lleva nada de quien escribio.
//
// Los mensajes entran por los webhooks de sus migraciones. Vault y pg_net son de mentira: lo que saldria hacia send-push
// se queda en net.llamadas.
//
//   pnpm exec tsx scripts/test-avisos-de-las-redes-al-telefono-sql.ts
import assert from "node:assert/strict";
import { createHmac, randomInt } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { textoDelAviso } from "../supabase/functions/send-push/textos.ts";
import {
  ANA, BASE, BETO, HASTA_HOY, crearBandeja, entrante, haceMinutos, migracion, reversion, sinCargar, texto, wamid, type Fila, type Persona,
} from "./lib/pglite-whatsapp";

const VERSION = "20261228000800_avisos_de_las_redes_al_telefono";
/** Con las que siguieron, en su orden y una vez cada una: lo de aqui tiene que seguir valiendo con las funciones de hoy. */
const TODAS = [...new Set([
  ...BASE, "20261223235800_redes_edicion_y_visto", "20261227000700_whatsapp_sin_numero", "20261227000800_whatsapp_telefono_y_ediciones",
  VERSION, "20261228001000_redes_soltar_una_cuenta", ...HASTA_HOY,
])].sort();
/** Lo que mueve una conversacion de las tres redes, y lo que lo avisa. */
const LAS_QUE_SUENAN =
  /^public\.(?:(?:ingerir_webhook|preparar_envio|cerrar_envio|marcar_leida_conversacion)_(?:whatsapp|meta)|(?:whatsapp|meta)_\w+|call_send_push_on_unread_conversation)$/;

const NUMERO = "5215512345678";
const ID = "MX.13491208655302741918";
/** Clara, segun lo que WhatsApp ensena de ella: su numero, su identificador o los dos. */
const CON_NUMERO: Persona = { numero: NUMERO, nombre: "Clara" };
const SIN_NUMERO: Persona = { bsuid: ID, usuario: "clara.mx", nombre: "Clara" };
const CLARA: Persona = { ...SIN_NUMERO, numero: NUMERO };
const DARIO: Persona = { numero: "5215587654321", nombre: "Dario" };

let b: Awaited<ReturnType<typeof crearBandeja>>;
let sql: string;
const aplicar = () => b.db.exec(`BEGIN; ${sql} COMMIT;`);

before(async () => {
  b = await crearBandeja(TODAS);
  await b.db.exec(`
    CREATE SCHEMA net;
    CREATE TABLE net.llamadas (n serial, url text, headers jsonb, body jsonb, espera integer);
    CREATE FUNCTION net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) RETURNS bigint
      LANGUAGE sql AS $$ INSERT INTO net.llamadas (url, headers, body, espera) VALUES ($1, $2, $3, $4); SELECT 1::bigint $$;
    INSERT INTO vault.decrypted_secrets (name, decrypted_secret) VALUES ('service_role_key', 'de-mentira');`);
  sql = await migracion(VERSION);
});
after(() => b.db.close());
beforeEach(async () => {
  await b.empezar();
  await b.db.exec(`
    DELETE FROM net.llamadas;
    INSERT INTO public.canales_meta (negocio_id, plataforma, cuenta_id, pagina_id) VALUES
      ('${ANA}', 'instagram', '${CUENTA.instagram}', '${CUENTA.messenger}'), ('${ANA}', 'messenger', '${CUENTA.messenger}', '${CUENTA.messenger}');`);
});

interface Llamada {
  url: string;
  headers: Record<string, string>;
  body: { type: string; table: string; schema: string; record: Fila; old_record: unknown };
  espera: number;
}
/** Lo que salio hacia send-push desde la ultima vez que se pregunto. */
async function salieron(): Promise<Llamada[]> {
  const filas = await b.filas("SELECT url, headers, body, espera FROM net.llamadas ORDER BY n");
  await b.db.exec("DELETE FROM net.llamadas");
  return filas as unknown as Llamada[];
}
/** Las conversaciones que sonaron. */
const sonaron = async () => (await salieron()).map(({ body }) => body.record.id);

test("las funciones que se prueban son las de hoy", () => {
  assert.deepEqual(sinCargar(TODAS, LAS_QUE_SUENAN), [], "van en HASTA_HOY, de scripts/lib/pglite-whatsapp.ts");
});

// --- WhatsApp ---

const dice = (id: string, minutos = 1) => ({ id: wamid(id), timestamp: haceMinutos(minutos), ...texto(id) });
const escribe = (de: Persona, id: string, { negocio = ANA, minutos = 1 } = {}) => b.avisar(entrante(de, dice(id, minutos)), negocio);
/** Las conversaciones de una tienda, como las ve ella. */
const conversaciones = async (negocio = ANA) =>
  (await b.como(negocio, "SELECT id, wa_id, no_leidos FROM public.conversaciones_whatsapp WHERE unida_a IS NULL ORDER BY created_at")) as Fila[];
const leer = (conversacion: unknown, negocio = ANA) =>
  b.como(negocio, "SELECT public.marcar_leida_conversacion_whatsapp($1) AS r", [conversacion]);
const leerTodo = async () => { for (const { id } of await conversaciones()) await leer(id); };

test("dos mensajes seguidos, un solo aviso; despues de leer vuelve a sonar", async () => {
  await escribe(CLARA, "hola");
  const [{ id }] = (await conversaciones()) as [Fila];
  assert.deepEqual(await sonaron(), [id], "la conversacion nueva suena");
  await escribe(CLARA, "sigues ahi?");
  assert.deepEqual(await sonaron(), [], "mientras siga sin leer, no");
  await leer(id);
  assert.deepEqual(await sonaron(), [], "leer no suena");
  await escribe(CLARA, "otra cosa");
  assert.deepEqual(await sonaron(), [id], "la de siempre, ya leida, si");
  await escribe(CLARA, "gracias");
  assert.deepEqual(await sonaron(), []);
});

test("cada conversacion suena por su cuenta, y varios mensajes en el mismo aviso de Meta suenan una vez", async () => {
  await b.avisarCambios([{ value: entrante(CLARA, dice("uno")) }, { value: entrante(DARIO, dice("buenas")) }, { value: entrante(CLARA, dice("dos")) }]);
  const deAna = await conversaciones();
  assert.deepEqual(deAna.map((c) => c.no_leidos).sort(), [1, 2]);
  assert.deepEqual((await sonaron()).sort(), deAna.map((c) => c.id).sort());
});

test("el aviso solo dice que conversacion es y de que tienda: ni quien escribio ni que dijo", async () => {
  await escribe(CLARA, "busco un pastel para el sabado");
  const [{ id }] = (await conversaciones()) as [Fila];
  assert.deepEqual(await salieron(), [{
    url: "https://oxxdkwywprkfghhbnoto.supabase.co/functions/v1/send-push",
    headers: { "Content-Type": "application/json", Authorization: "Bearer de-mentira" },
    body: {
      type: "UPDATE", table: "conversaciones_whatsapp", schema: "public",
      record: { id, negocio_id: ANA, plataforma: null }, old_record: null,
    },
    espera: 30000,
  }]);
});

test("lo de Ana no le suena a Beto, y lo que tenga sin leer una no calla a la otra", async () => {
  const deQuien = async () => (await salieron()).map(({ body }) => body.record.negocio_id);
  await escribe(CLARA, "a Ana");
  assert.deepEqual(await deQuien(), [ANA]);
  await escribe(CLARA, "a Beto", { negocio: BETO });
  assert.deepEqual(await deQuien(), [BETO]);
  await leerTodo();
  await escribe(CLARA, "otra vez a Ana");
  assert.deepEqual(await deQuien(), [ANA]);
  await escribe(CLARA, "otra vez a Beto", { negocio: BETO });
  assert.deepEqual(await deQuien(), [], "la de Beto sigue sin leer");
});

test("un aviso de Meta repetido no vuelve a sonar, ni despues de leer", async () => {
  await escribe(CLARA, "hola");
  assert.equal((await sonaron()).length, 1);
  assert.equal((await escribe(CLARA, "hola")).nuevos, 0);
  await leerTodo();
  assert.equal((await escribe(CLARA, "hola")).nuevos, 0);
  assert.deepEqual(await sonaron(), []);
});

const TELEFONO_DE_ANA = "5212220000000";
const sistema = (de: Persona, id: string, system: object) =>
  b.avisar({ messages: [{ from: de.numero, from_user_id: de.bsuid, id: wamid(id), timestamp: haceMinutos(0), type: "system", system }] });
const estado = (id: string, status: string, a: Persona = CLARA) =>
  b.avisar({ statuses: [{ id: wamid(id), status, timestamp: haceMinutos(0), recipient_id: a.numero, recipient_user_id: a.bsuid }] });
const edita = (id: string, body: string) => b.avisar(entrante(CLARA, {
  id: wamid(`edicion de ${id}`), type: "edit", edit: { original_message_id: wamid(id), message: { type: "text", ...texto(body) } },
}));
const elimina = (id: string) => b.avisar(entrante(CLARA, {
  id: wamid(`retiro de ${id}`), type: "revoke", revoke: { original_message_id: wamid(id) },
}));
const desdeSuTelefono = (id: string) => b.avisarCambios([{
  field: "smb_message_echoes",
  value: { message_echoes: [{ from: TELEFONO_DE_ANA, to: CLARA.numero, to_user_id: CLARA.bsuid, type: "text", ...dice(id, 0) }] },
}]);

test("solo suena lo que escribe el cliente", async () => {
  await escribe(CLARA, "hola", { minutos: 30 });
  await escribe(CLARA, "adios", { minutos: 29 });
  await leerTodo();
  await salieron();
  const callados: Array<[que: string, cuenta: string, pasa: () => Promise<Record<string, number | boolean>>]> = [
    ["lo que el negocio contesta desde su telefono", "ecos", () => desdeSuTelefono("claro")],
    ["un entregado", "estados", () => estado("claro", "delivered")],
    ["un leido", "estados", () => estado("claro", "read")],
    ["lo editado", "editados", () => edita("hola", "hola!")],
    ["lo eliminado", "eliminados", () => elimina("adios")],
    ["un cambio de identificador", "nuevos", () => sistema(CLARA, "cambio", { type: "user_changed_user_id", user_id: "MX.2222222222", previous_user_id: ID })],
    ["un cambio de numero", "nuevos", () => sistema(CLARA, "otro cambio", { type: "user_changed_number", wa_id: DARIO.numero, user_id: "MX.2222222222" })],
  ];
  for (const [que, cuenta, pasa] of callados) {
    assert.equal((await pasa())[cuenta], 1, `${que}: el aviso no hizo nada`);
    assert.deepEqual(await sonaron(), [], que);
  }
  // Tampoco lo que contesta desde VICINO, ni abrir una conversacion escribiendo primero.
  const [{ id }] = (await conversaciones()) as [Fila];
  const [envio] = (await b.como(ANA, "SELECT public.preparar_envio_whatsapp($1, 'Claro') AS r", [id])) as [Fila];
  await b.como(ANA, "SELECT public.cerrar_envio_whatsapp($1, $2)", [(envio.r as Fila).mensaje_id, wamid("desde VICINO")]);
  await b.avisarCambios([{ field: "smb_message_echoes", value: { message_echoes: [{ from: TELEFONO_DE_ANA, to: "5215500000000", type: "text", ...dice("le escribo yo", 0) }] } }]);
  assert.equal((await conversaciones()).length, 2);
  assert.deepEqual(await sonaron(), []);

  await escribe({ numero: DARIO.numero, bsuid: "MX.2222222222" }, "gracias");
  assert.deepEqual(await sonaron(), [id], "y lo siguiente que escribe suena");
});

test("si lo eliminado llega antes que su mensaje, suena una vez, cuando el mensaje cuenta como sin leer", async () => {
  assert.equal((await elimina("tarde")).eliminados, 1);
  assert.deepEqual(await sonaron(), []);
  await escribe(CLARA, "tarde", { minutos: 5 });
  const [{ id, no_leidos }] = (await conversaciones()) as [Fila];
  assert.equal(no_leidos, 1);
  assert.deepEqual(await sonaron(), [id]);
  await escribe(CLARA, "otro");
  assert.deepEqual(await sonaron(), []);
});

// Clara escribio con su numero y, aparte, con su identificador. Hasta que Meta dice que son la misma persona hay dos
// conversaciones, y al saberlo se juntan en la del numero con lo que falta por leer de las dos.
for (const [leidas, siguen, esperado] of [
  ["ninguna", "las dos", 0],
  ["la que queda", "la otra", 0],
  ["la otra", "la que queda", 0],
  ["las dos", "ninguna", 1],
] as const) {
  test(`al juntarse dos conversaciones no suena otra vez lo que ya sono (leida: ${leidas}; sin leer: ${siguen})`, async () => {
    await escribe(CON_NUMERO, "uno", { minutos: 9 });
    await escribe(SIN_NUMERO, "dos", { minutos: 8 });
    const [queda, sobra] = (await conversaciones()) as [Fila, Fila];
    assert.deepEqual(await sonaron(), [queda.id, sobra.id]);
    if (["la que queda", "las dos"].includes(leidas)) await leer(queda.id);
    if (["la otra", "las dos"].includes(leidas)) await leer(sobra.id);

    await escribe(CLARA, "tres", { minutos: 7 });
    assert.deepEqual((await conversaciones()).map((c) => c.id), [queda.id]);
    assert.deepEqual(await sonaron(), Array(esperado).fill(queda.id));

    await leer(queda.id);
    await escribe(CLARA, "cuatro", { minutos: 6 });
    assert.deepEqual(await sonaron(), [queda.id], "y despues de leer suena como cualquiera");
  });
}

test("tampoco suena si las junta un aviso que no es un mensaje", async () => {
  const juntan: Array<[que: string, otra: Persona, pasa: () => Promise<unknown>]> = [
    ["el estado de una respuesta", { bsuid: ID }, () => estado("respuesta", "delivered")],
    ["un cambio de numero", { numero: DARIO.numero, bsuid: "MX.2222222222" },
      () => sistema(CON_NUMERO, "cambio", { type: "user_changed_number", wa_id: DARIO.numero, user_id: "MX.2222222222" })],
  ];
  for (const [que, otra, pasa] of juntan) {
    await b.empezar();
    await escribe(CON_NUMERO, `uno ${que}`, { minutos: 9 });
    await leerTodo();
    await escribe(otra, `dos ${que}`, { minutos: 8 });
    const [queda] = (await conversaciones()) as [Fila];
    await salieron();
    await pasa();
    assert.deepEqual((await conversaciones()).map((c) => [c.id, c.no_leidos]), [[queda.id, 1]], que);
    assert.deepEqual(await sonaron(), [], que);
  }
});

test("a una cuenta suspendida u oculta le suena, como los demas avisos: puede seguir leyendo", async () => {
  await b.db.exec(`UPDATE public.profiles SET is_hidden = true WHERE id = '${ANA}'`);
  await escribe(CLARA, "hola");
  assert.deepEqual(await sonaron(), (await conversaciones()).map((c) => c.id));
});

test("si el aviso no puede salir, el mensaje entra igual", async () => {
  const roturas: Array<[que: string, romper: string, arreglar: string]> = [
    ["sin la llave en Vault", "UPDATE vault.decrypted_secrets SET name = 'otra' WHERE name = 'service_role_key'",
      "UPDATE vault.decrypted_secrets SET name = 'service_role_key' WHERE name = 'otra'"],
    ["sin pg_net", "ALTER SCHEMA net RENAME TO net_roto", "ALTER SCHEMA net_roto RENAME TO net"],
    ["con pg_net fallando", "ALTER TABLE net.llamadas RENAME TO rota", "ALTER TABLE net.rota RENAME TO llamadas"],
  ];
  for (const [que, romper, arreglar] of roturas) {
    await b.empezar();
    await b.db.exec(romper);
    const { nuevos, fallidos } = await escribe(CLARA, que);
    await b.db.exec(arreglar);
    assert.deepEqual([nuevos, fallidos], [1, 0], que);
    assert.deepEqual((await conversaciones()).map((c) => c.no_leidos), [1], que);
    assert.equal((await b.filas("SELECT 1 FROM public.mensajes_whatsapp WHERE wamid = $1", [wamid(que)])).length, 1, que);
    assert.deepEqual(await sonaron(), [], que);
  }
});

// --- Instagram y Messenger ---

type Plataforma = "instagram" | "messenger";
const CUENTA = { instagram: "17841400000000001", messenger: "100200300400500" };
const CLIENTE = "8000000000000001";
const mid = (nombre: string) => `m_${nombre.replaceAll(" ", "-").padEnd(12, "0")}`;

/** Lo que manda Meta de una de las cuentas de Ana, firmado. `sale` es lo que escribe ella desde la app de Meta. */
async function avisarMeta(plataforma: Plataforma, evento: object, sale = false): Promise<Record<string, number>> {
  const lados = [{ id: CLIENTE }, { id: CUENTA[plataforma] }];
  const [sender, recipient] = sale ? lados.reverse() : lados;
  const cuerpo = JSON.stringify({
    object: plataforma === "instagram" ? "instagram" : "page",
    entry: [{ id: CUENTA[plataforma], time: Date.now(), messaging: [{ sender, recipient, timestamp: Date.now(), ...evento }] }],
    envio: randomInt(10 ** 12),
  });
  const [{ decrypted_secret: secreto }] = (await b.filas("SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'whatsapp_app_secret'")) as [Fila];
  const firma = `sha256=${createHmac("sha256", String(secreto)).update(cuerpo, "utf8").digest("hex")}`;
  const r = await b.como(null, "SELECT public.ingerir_webhook_meta($1, $2) AS r", [firma, cuerpo]);
  if (typeof r === "string") throw new Error(`el webhook fallo con ${r}`);
  return r[0]!.r as Record<string, number>;
}

for (const plataforma of ["instagram", "messenger"] as const) {
  test(`${plataforma}: lo mismo, con las mismas reglas`, async () => {
    const mensaje = (id: string, extra: object = {}, sale = false) => avisarMeta(plataforma, { message: { mid: mid(id), text: id, ...extra } }, sale);
    const deAna = async () => (await b.como(ANA, "SELECT id FROM public.conversaciones_meta")) as Fila[];

    assert.equal((await mensaje("hola")).nuevos, 1);
    const [{ id }] = (await deAna()) as [Fila];
    const [aviso, ...otros] = await salieron();
    assert.equal(otros.length, 0);
    assert.deepEqual(aviso!.body, {
      type: "UPDATE", table: "conversaciones_meta", schema: "public", record: { id, negocio_id: ANA, plataforma }, old_record: null,
    });
    await mensaje("sigues ahi");
    assert.deepEqual(await sonaron(), []);
    await b.como(ANA, "SELECT public.marcar_leida_conversacion_meta($1)", [id]);

    const callados: Array<[que: string, cuenta: string, pasa: () => Promise<Record<string, number>>]> = [
      ["lo repetido", "ignorados", () => mensaje("hola")],
      ["lo que contesta el negocio desde la app de Meta", "ecos", () => mensaje("claro", { is_echo: true }, true)],
      ["un leido", "estados", () => avisarMeta(plataforma, { read: plataforma === "instagram" ? { mid: mid("claro") } : { watermark: Date.now() } })],
      ["lo editado", "editados", () => avisarMeta(plataforma, { message_edit: { mid: mid("hola"), text: "hola!", num_edit: 1 } })],
      ["lo eliminado", "eliminados", () => mensaje("sigues ahi", { is_deleted: true })],
    ];
    for (const [que, cuenta, pasa] of callados) {
      assert.equal((await pasa())[cuenta], 1, `${que}: el aviso no hizo nada`);
      assert.deepEqual(await sonaron(), [], que);
    }
    await mensaje("otra cosa");
    assert.deepEqual(await sonaron(), [id]);
  });
}

test("send-push sabe por donde escribieron con lo que manda la base", async () => {
  await escribe(CLARA, "hola");
  for (const plataforma of ["instagram", "messenger"] as const) await avisarMeta(plataforma, { message: { mid: mid("hola"), text: "hola" } });
  const sinLeerNada = { from: (tabla: string) => assert.fail(`no hace falta leer ${tabla}`) };
  const titulos = await Promise.all((await salieron()).map(async ({ body }) => (await textoDelAviso(sinLeerNada, body.table, body.record)).titulo));
  assert.deepEqual(titulos, ["Te escribieron por WhatsApp", "Te escribieron por Instagram", "Te escribieron por Messenger"]);
});

// --- Permisos, repeticion y regreso ---

test("la funcion corre como su dueno, con la ruta cerrada, y no se puede llamar desde la API", async () => {
  const filas = await b.filas(`
    SELECT p.prosecdef, p.proconfig, r.rol, has_function_privilege(r.rol, p.oid, 'EXECUTE') AS puede
      FROM pg_proc p, (VALUES ('anon'), ('authenticated')) r(rol)
     WHERE p.oid = to_regprocedure('public.call_send_push_on_unread_conversation()') ORDER BY r.rol`);
  assert.deepEqual(filas, ["anon", "authenticated"].map((rol) => ({ prosecdef: true, proconfig: ['search_path=""'], rol, puede: false })));
});

test("send-push puede contar lo que falta por leer aunque el proyecto no se lo de por defecto", async () => {
  const tablas = "public.conversaciones_whatsapp, public.conversaciones_meta";
  await escribe(CLARA, "hola");
  await avisarMeta("messenger", { message: { mid: mid("hola"), text: "hola" } });
  const cuenta = async (tabla: string) => b.como(null, `SELECT no_leidos FROM public.${tabla} WHERE negocio_id = $1 AND no_leidos > 0`, [ANA], "service_role");
  await b.db.exec(`REVOKE ALL ON ${tablas} FROM service_role`);
  assert.equal(await cuenta("conversaciones_whatsapp"), "42501");
  await aplicar();
  for (const tabla of ["conversaciones_whatsapp", "conversaciones_meta"]) assert.deepEqual(await cuenta(tabla), [{ no_leidos: 1 }], tabla);
  await b.db.exec(`GRANT ALL ON ${tablas} TO service_role`);
});

test("aplicarla otra vez no hace sonar lo que ya estaba sin leer ni duplica los avisos", async () => {
  await escribe(CLARA, "hola");
  assert.equal((await sonaron()).length, 1);
  await aplicar();
  assert.deepEqual(await sonaron(), []);
  await leerTodo();
  await escribe(CLARA, "sigo aqui");
  assert.equal((await sonaron()).length, 1);
});

test("la reversion calla el telefono sin perder mensajes, y volver a aplicar lo enciende", async () => {
  const volver = await reversion(VERSION);
  await b.db.exec(volver);
  await b.db.exec(volver);
  await escribe(CLARA, "hola");
  await avisarMeta("instagram", { message: { mid: mid("hola"), text: "hola" } });
  assert.deepEqual(await sonaron(), []);
  assert.deepEqual((await conversaciones()).map((c) => c.no_leidos), [1]);

  await aplicar();
  await escribe(CLARA, "sigues ahi?");
  assert.deepEqual(await sonaron(), [], "lo que ya estaba sin leer sigue callado");
  await leerTodo();
  await escribe(CLARA, "otra cosa");
  await escribe(DARIO, "buenas");
  assert.equal((await sonaron()).length, 2);
});
