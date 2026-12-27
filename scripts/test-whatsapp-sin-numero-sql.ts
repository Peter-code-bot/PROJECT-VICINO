// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261227000700_whatsapp_sin_numero: quien escribe por WhatsApp con nombre de usuario y sin numero entra en la bandeja,
// se le contesta, y sigue en una sola conversacion aunque su numero aparezca, cambie o llegue en desorden.
//
//   pnpm exec tsx scripts/test-whatsapp-sin-numero-sql.ts
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import {
  ANA, BASE, BETO, HASTA_HOY, NUMERO_DE, crearBandeja, entrante, haceMinutos, migracion, reversion, sinCargar, texto, wamid, type Fila, type Persona,
} from "./lib/pglite-whatsapp";

const VERSION = "20261227000700_whatsapp_sin_numero";
/** Con las que vuelven a escribir las mismas funciones: lo de aqui tiene que seguir valiendo con las de hoy. */
const TODAS = [...BASE, VERSION, "20261227000800_whatsapp_telefono_y_ediciones", ...HASTA_HOY];

const NUMERO = "5215512345678";
const ID = "MX.13491208655302741918";
/** Clara, segun lo que ensena: solo su numero (como hasta hoy), solo su identificador, o los dos. */
const CON_NUMERO: Persona = { numero: NUMERO, nombre: "Clara" };
const SIN_NUMERO: Persona = { bsuid: ID, usuario: "clara.mx", nombre: "Clara" };
const CON_LOS_DOS: Persona = { ...SIN_NUMERO, numero: NUMERO };

let b: Awaited<ReturnType<typeof crearBandeja>>;

before(async () => { b = await crearBandeja(TODAS); });
after(() => b.db.close());
beforeEach(() => b.empezar());

/** Un mensaje de texto de esa persona. */
const escribe = (de: Persona, id: string, { minutos = 1, body = id, negocio = ANA } = {}) =>
  b.avisar(entrante(de, { id: wamid(id), timestamp: haceMinutos(minutos), ...texto(body) }), negocio);
/** Un aviso de WhatsApp sobre la persona, no un mensaje suyo. */
const sistema = (de: Persona, id: string, system: object, minutos = 0) =>
  b.avisar({ messages: [{ from: de.numero, from_user_id: de.bsuid, id: wamid(id), timestamp: haceMinutos(minutos), type: "system", system }] });
const estado = (id: string, status: string, a: Persona, extra: object = {}) =>
  b.avisar({ statuses: [{ id, status, timestamp: haceMinutos(0), recipient_id: a.numero, recipient_user_id: a.bsuid, ...extra }] });

const VISTA = "SELECT id, wa_id, bsuid, usuario_perfil, nombre_perfil, ultimo_mensaje_texto, no_leidos FROM public.conversaciones_whatsapp WHERE unida_a IS NULL ORDER BY created_at";
/** Las conversaciones que ve Ana, sin las que se quedaron vacias al juntarse. */
const conversaciones = async () => (await b.como(ANA, VISTA)) as Fila[];
const textosDe = async (conversacion: unknown) =>
  (await b.filas("SELECT texto FROM public.mensajes_whatsapp WHERE conversacion_id = $1 ORDER BY marca_tiempo", [conversacion])).map((m) => m.texto);
const preparar = async (persona: string, conversacion: unknown, body = "Claro") => {
  const r = await b.como(persona, "SELECT public.preparar_envio_whatsapp($1, $2) AS r", [conversacion, body]);
  return typeof r === "string" ? r : (r[0]!.r as Record<string, string | null>);
};

test("las funciones que se prueban son las de hoy", () => {
  assert.deepEqual(sinCargar(TODAS), [], "van en HASTA_HOY, de scripts/lib/pglite-whatsapp.ts");
});

test("quien escribe con nombre de usuario y sin numero entra en la bandeja", async () => {
  assert.equal((await escribe(SIN_NUMERO, "hola")).nuevos, 1);
  const [clara, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual({ ...clara, id: null }, {
    id: null, wa_id: null, bsuid: ID, usuario_perfil: "clara.mx", nombre_perfil: "Clara", ultimo_mensaje_texto: "hola", no_leidos: 1,
  });
});

test("vale cualquier forma del identificador; uno raro no entra solo, y con numero no estorba", async () => {
  for (const [i, bsuid] of ["US.ENT.11815799212886844830", `BR.${"a1".repeat(64)}`].entries()) {
    assert.equal((await escribe({ bsuid }, `forma${i}`)).nuevos, 1, bsuid);
  }
  for (const [i, bsuid] of [undefined, "", "13491208655302741918", "mx.1349", "MX.con espacio", `MX.${"a".repeat(129)}`].entries()) {
    const r = await escribe({ bsuid }, `rara${i}`);
    assert.deepEqual([r.nuevos, r.ignorados], [0, 1], String(bsuid));
    assert.equal((await escribe({ numero: `52155000000${i}0`, bsuid, usuario: "no" }, `conNumero${i}`)).nuevos, 1);
  }
  const conNumero = (await conversaciones()).filter((c) => c.wa_id !== null);
  assert.deepEqual(new Set(conNumero.map((c) => `${c.bsuid}${c.usuario_perfil}`)), new Set(["nullnull"]), "lo que no es valido no se guarda");
  assert.equal(conNumero.length, 6);
});

test("la misma persona sigue en su conversacion y un mensaje repetido no la duplica", async () => {
  await escribe(SIN_NUMERO, "hola", { minutos: 3 });
  await escribe({ bsuid: ID }, "sigo aqui", { minutos: 2 });
  assert.equal((await escribe(SIN_NUMERO, "hola", { minutos: 3 })).nuevos, 0);
  const [clara, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([clara!.no_leidos, clara!.usuario_perfil, clara!.nombre_perfil], [2, "clara.mx", "Clara"], "si un aviso no trae el nombre, se conserva");
  assert.deepEqual(await textosDe(clara!.id), ["hola", "sigo aqui"]);
});

test("un mensaje repetido no abre otra conversacion aunque la persona ya haya cambiado de identificador", async () => {
  await escribe({ bsuid: ID }, "hola");
  await sistema({ bsuid: ID }, "cambio", { type: "user_changed_user_id", user_id: "MX.2222222222", previous_user_id: ID });
  assert.equal((await escribe({ bsuid: ID }, "hola")).nuevos, 0);
  assert.equal((await b.filas("SELECT 1 FROM public.conversaciones_whatsapp")).length, 1);
});

test("si despues llega con su numero, sigue en la misma y se le contesta al numero", async () => {
  await escribe(SIN_NUMERO, "hola", { minutos: 3 });
  const [antes] = await conversaciones();
  await escribe(CON_LOS_DOS, "ya con numero", { minutos: 2 });
  const [despues, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([despues!.id, despues!.wa_id, despues!.bsuid], [antes!.id, NUMERO, ID]);
});

test("a la que ya tenia numero se le anade el identificador, y despues se le reconoce sin numero", async () => {
  await escribe(CON_NUMERO, "hola", { minutos: 9 });
  const [antes] = await conversaciones();
  await escribe(CON_LOS_DOS, "con los dos", { minutos: 8 });
  await escribe(SIN_NUMERO, "ya sin numero", { minutos: 7 });
  const [despues, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([despues!.id, despues!.wa_id, despues!.bsuid, despues!.no_leidos], [antes!.id, NUMERO, ID, 3], "el numero que ya se sabia se conserva");
});

test("el numero o el identificador que solo vienen en el contacto tambien cuentan", async () => {
  const aviso = entrante(CON_LOS_DOS, { id: wamid("hola"), ...texto("hola") });
  delete aviso.messages[0]!.from;
  await b.avisar(aviso);
  const [clara] = await conversaciones();
  assert.deepEqual([clara!.wa_id, clara!.bsuid], [NUMERO, ID]);
});

for (const [caso, minutos] of [["en orden", 1], ["con el que las une atrasado", 30]] as const) {
  test(`dos conversaciones de la misma persona se juntan sin perder nada, ${caso}`, async () => {
    await escribe(CON_NUMERO, "uno", { minutos: 60 });
    await escribe(SIN_NUMERO, "dos", { minutos: 20 });
    const [conNumero, sinNumero] = await conversaciones();
    assert.ok(conNumero && sinNumero, "por ahora no se sabe que son la misma persona");
    const respuesta = (await preparar(ANA, sinNumero.id, "te contesto")) as Record<string, string>;

    await escribe(CON_LOS_DOS, "tres", { minutos });
    const [clara, ...otras] = await conversaciones();
    assert.equal(otras.length, 0);
    assert.deepEqual([clara!.id, clara!.wa_id, clara!.bsuid, clara!.no_leidos], [conNumero.id, NUMERO, ID, 3], "se queda la del numero, con lo que falta por leer de las dos");
    assert.equal(clara!.ultimo_mensaje_texto, minutos === 1 ? "tres" : "dos");
    assert.equal((await textosDe(clara!.id)).length, 4);

    // La otra no se borra: queda vacia, sin datos de la persona, y dice en cual sigue.
    const vacia = await b.como(ANA, "SELECT unida_a, wa_id, bsuid, nombre_perfil, usuario_perfil, ultimo_mensaje_texto, ultimo_mensaje_at, no_leidos FROM public.conversaciones_whatsapp WHERE id = $1", [sinNumero.id]);
    assert.deepEqual(vacia, [{ unida_a: clara!.id, wa_id: null, bsuid: null, nombre_perfil: null, usuario_perfil: null, ultimo_mensaje_texto: null, ultimo_mensaje_at: null, no_leidos: 0 }]);
    assert.deepEqual(await textosDe(sinNumero.id), []);

    // Quien la tenia abierta contesta en la buena, y lo que ya iba en camino se cierra ahi.
    assert.equal(((await preparar(ANA, sinNumero.id)) as Record<string, string>).wa_id, NUMERO);
    assert.deepEqual(await b.como(ANA, "SELECT public.cerrar_envio_whatsapp($1, $2) AS r", [respuesta.mensaje_id, wamid("respuesta")]), [{ r: true }]);
  });
}

test("si las que se juntan ya venian de otras, todas dicen cual quedo", async () => {
  await escribe({ numero: "5215511111111" }, "a", { minutos: 9 });
  await escribe({ bsuid: "MX.1" }, "b", { minutos: 8 });
  await escribe({ numero: "5215511111111", bsuid: "MX.1" }, "c", { minutos: 7 });
  await escribe({ numero: "5215522222222" }, "d", { minutos: 6 });
  await escribe({ numero: "5215522222222", bsuid: "MX.1" }, "e", { minutos: 5 });
  const [queda, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.equal((await textosDe(queda!.id)).join(""), "abcde");
  assert.deepEqual(await b.filas("SELECT DISTINCT unida_a FROM public.conversaciones_whatsapp WHERE unida_a IS NOT NULL"), [{ unida_a: queda!.id }]);
});

test("un aviso atrasado no devuelve a la persona a un identificador o un numero que ya cambio", async () => {
  await escribe({ numero: NUMERO, bsuid: "MX.2222222222" }, "hoy", { minutos: 1 });
  await escribe(CON_LOS_DOS, "de ayer", { minutos: 1500 });
  const [clara, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.equal(clara!.bsuid, "MX.2222222222");

  // Ese numero ahora es de otra persona: el aviso viejo no mezcla las dos conversaciones.
  await escribe({ numero: "5215599999999", bsuid: ID }, "cambie de numero", { minutos: 2 });
  await escribe(CON_LOS_DOS, "de antier", { minutos: 3000 });
  const separadas = await conversaciones();
  assert.deepEqual(separadas.map((c) => [c.wa_id, c.bsuid]), [[NUMERO, "MX.2222222222"], ["5215599999999", ID]]);
  assert.deepEqual(await textosDe(separadas[1]!.id), ["de antier", "cambie de numero"], "va con quien tiene ese identificador");
});

test("un numero conocido que llega con otro identificador sigue en su conversacion", async () => {
  await escribe(CON_LOS_DOS, "hola", { minutos: 9 });
  await escribe({ numero: NUMERO, bsuid: "MX.2222222222" }, "sigo aqui", { minutos: 8 });
  const [clara, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([clara!.wa_id, clara!.bsuid], [NUMERO, "MX.2222222222"]);
});

test("dos personas con identificadores distintos no se juntan por el numero: pasa a quien lo usa ahora", async () => {
  await escribe(CON_LOS_DOS, "soy Clara", { minutos: 9 });
  await escribe({ bsuid: "MX.7", nombre: "Dario" }, "soy Dario", { minutos: 8 });
  const [clara, dario] = await conversaciones();
  await escribe({ numero: NUMERO, bsuid: "MX.7" }, "este es mi numero", { minutos: 7 });
  assert.deepEqual((await conversaciones()).map((c) => [c.id, c.wa_id, c.bsuid]), [[clara!.id, null, ID], [dario!.id, NUMERO, "MX.7"]]);
  assert.deepEqual([await textosDe(clara!.id), await textosDe(dario!.id)], [["soy Clara"], ["soy Dario", "este es mi numero"]]);
});

test("quien cambia de numero sigue en su conversacion, sin abrir la ventana ni contar como mensaje", async () => {
  await escribe(CON_LOS_DOS, "hola", { minutos: 1500 });
  const [antes] = await conversaciones();
  const ventana = () => b.filas("SELECT ultimo_entrante_at, ultimo_mensaje_at FROM public.conversaciones_whatsapp WHERE id = $1", [antes!.id]);
  const abierta = await ventana();
  const cambio = { type: "user_changed_number", body: "User Clara changed from 1 to 2", wa_id: "5215587654321", user_id: "MX.2222222222", previous_user_id: ID };
  assert.equal((await sistema({ numero: NUMERO }, "cambio", cambio)).nuevos, 1);
  assert.equal((await sistema({ numero: NUMERO }, "cambio", cambio)).nuevos, 0, "repetido");

  const [despues, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([despues!.id, despues!.wa_id, despues!.bsuid], [antes!.id, "5215587654321", "MX.2222222222"]);
  assert.deepEqual([despues!.no_leidos, despues!.ultimo_mensaje_texto], [1, "hola"]);
  assert.deepEqual(await ventana(), abierta);
  assert.deepEqual(await b.filas("SELECT tipo, texto FROM public.mensajes_whatsapp WHERE wamid = $1", [wamid("cambio")]), [{ tipo: "system", texto: "Cambió de número." }]);
});

test("si no se dice el numero nuevo, el de antes ya no se usa", async () => {
  await escribe(CON_LOS_DOS, "hola");
  // Aunque el aviso no traiga de quien es, dice cual era su identificador.
  assert.equal((await sistema({}, "cambio", { type: "user_changed_number", user_id: "MX.2222222222", previous_user_id: ID })).nuevos, 1);
  const [clara, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([clara!.wa_id, clara!.bsuid], [null, "MX.2222222222"]);
});

test("un aviso de cambio que llega tarde no quita los datos de ahora", async () => {
  await escribe(CON_LOS_DOS, "hola", { minutos: 9 });
  await sistema({ numero: NUMERO }, "segundo", { type: "user_changed_user_id", user_id: "MX.3333333333", previous_user_id: "MX.2222222222" }, 2);
  assert.equal((await sistema({ numero: NUMERO }, "primero", { type: "user_changed_user_id", user_id: "MX.2222222222", previous_user_id: ID }, 5)).nuevos, 1);
  const [clara, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([clara!.wa_id, clara!.bsuid], [NUMERO, "MX.3333333333"]);
});

for (const [caso, nuevo] of [["", "MX.2222222222"], [", ni cuando el aviso no dice su identificador nuevo", undefined]] as const) {
  test(`si el numero nuevo era de otra persona, sus conversaciones no se juntan${caso}`, async () => {
    await escribe(CON_LOS_DOS, "soy Clara", { minutos: 9 });
    await escribe({ numero: "5215587654321", bsuid: "MX.7", nombre: "Dario" }, "soy Dario", { minutos: 8 });
    const [clara, dario] = await conversaciones();
    await sistema({ numero: NUMERO }, "cambio", { type: "user_changed_number", wa_id: "5215587654321", user_id: nuevo, previous_user_id: ID });
    assert.deepEqual((await conversaciones()).map((c) => [c.id, c.wa_id, c.bsuid]),
      [[clara!.id, "5215587654321", nuevo ?? ID], [dario!.id, null, "MX.7"]]);
    assert.deepEqual(await textosDe(dario!.id), ["soy Dario"]);
  });
}

test("si ya habia escrito con su identidad nueva, el aviso de cambio junta las dos", async () => {
  await escribe(CON_LOS_DOS, "con el viejo", { minutos: 9 });
  const [siempre] = await conversaciones();
  await escribe({ numero: "5215587654321", bsuid: "MX.2222222222" }, "con el nuevo", { minutos: 8 });
  assert.equal((await conversaciones()).length, 2);
  await sistema({ numero: NUMERO }, "cambio", { type: "user_changed_number", wa_id: "5215587654321", user_id: "MX.2222222222" });
  const [clara, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([clara!.id, clara!.wa_id, clara!.bsuid, clara!.no_leidos, clara!.ultimo_mensaje_texto], [siempre!.id, "5215587654321", "MX.2222222222", 2, "con el nuevo"]);
});

test("cambiar solo de identificador conserva el numero; de alguien desconocido no se guarda nada", async () => {
  await escribe(CON_LOS_DOS, "hola");
  assert.equal((await sistema({ bsuid: ID }, "cambio", { type: "user_changed_user_id", user_id: "MX.2222222222", previous_user_id: ID })).nuevos, 1);
  const [clara, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([clara!.wa_id, clara!.bsuid], [NUMERO, "MX.2222222222"]);

  const r = await sistema({ bsuid: "MX.7" }, "ajeno", { type: "user_changed_user_id", user_id: "MX.8", previous_user_id: "MX.7" });
  assert.deepEqual([r.nuevos, r.ignorados], [0, 1]);
  const sinDatos = await sistema({ bsuid: "MX.2222222222" }, "vacio", { type: "user_changed_user_id", user_id: "no es" });
  assert.deepEqual([sinDatos.nuevos, sinDatos.ignorados], [0, 1]);
  assert.equal((await conversaciones()).length, 1);
});

test("al contestar va el numero si lo hay y, si no, el identificador", async () => {
  await escribe(CON_LOS_DOS, "hola");
  await escribe({ bsuid: "MX.7", nombre: "Dario" }, "buenas", { minutos: 0 });
  const [clara, dario] = await conversaciones();
  const alNumero = (await preparar(ANA, clara!.id)) as Record<string, string | null>;
  assert.deepEqual([alNumero.wa_id, alNumero.bsuid, alNumero.phone_number_id], [NUMERO, null, NUMERO_DE[ANA]]);
  const alIdentificador = (await preparar(ANA, dario!.id)) as Record<string, string | null>;
  assert.deepEqual([alIdentificador.wa_id, alIdentificador.bsuid, alIdentificador.texto], [null, "MX.7", "Claro"]);
});

test("sin numero, la ventana de 24 horas se cuenta igual", async () => {
  await escribe(SIN_NUMERO, "hola", { minutos: 24 * 60 + 1 });
  const [clara] = await conversaciones();
  assert.equal(await preparar(ANA, clara!.id), "55000");
  await escribe(SIN_NUMERO, "sigo", { minutos: 24 * 60 - 1 });
  assert.equal(typeof (await preparar(ANA, clara!.id)), "object");
});

test("los estados de un envio a quien no ensena su numero se aplican: antes de cerrarlo, despues y sin cerrarlo", async () => {
  await escribe(SIN_NUMERO, "hola");
  const [clara] = await conversaciones();
  const enviar = async () => ((await preparar(ANA, clara!.id)) as Record<string, string>).mensaje_id!;
  const cerrar = (id: string, w: string) => b.como(ANA, "SELECT public.cerrar_envio_whatsapp($1, $2) AS r", [id, w]);
  const quedo = async (id: string) => (await b.filas("SELECT estado, wamid, error_codigo FROM public.mensajes_whatsapp WHERE id = $1", [id]))[0];

  const normal = await enviar();
  await cerrar(normal, wamid("normal"));
  for (const [status, esperado] of [["sent", "enviado"], ["delivered", "entregado"], ["read", "leido"]] as const) {
    await estado(wamid("normal"), status, SIN_NUMERO);
    assert.equal((await quedo(normal))!.estado, esperado);
  }
  const adelantado = await enviar();
  assert.equal((await estado(wamid("adelantado"), "delivered", SIN_NUMERO)).estados_sin_mensaje, 1);
  await cerrar(adelantado, wamid("adelantado"));
  assert.equal((await quedo(adelantado))!.estado, "entregado");

  const enDuda = await enviar();
  assert.equal((await estado(wamid("duda"), "sent", SIN_NUMERO, { biz_opaque_callback_data: enDuda })).estados, 1);
  assert.deepEqual(await quedo(enDuda), { estado: "enviado", wamid: wamid("duda"), error_codigo: null });

  const rechazado = await enviar();
  await cerrar(rechazado, wamid("rechazado"));
  await estado(wamid("rechazado"), "failed", {}, { errors: [{ code: 131062, title: "Recipient not supported" }] });
  assert.deepEqual(await quedo(rechazado), { estado: "fallido", wamid: wamid("rechazado"), error_codigo: 131062 });
  assert.equal((await conversaciones()).length, 1, "ningun estado abre una conversacion");
});

test("el estado de una respuesta ensena el identificador de ese numero, y con el se le reconoce despues", async () => {
  await escribe(CON_NUMERO, "hola", { minutos: 9 });
  await estado(wamid("respuesta"), "delivered", { numero: "5215500000000", bsuid: ID });
  assert.equal((await conversaciones()).length, 1, "de un numero sin conversacion no se guarda nada");
  await estado(wamid("respuesta"), "delivered", CON_LOS_DOS);
  await escribe(SIN_NUMERO, "ya sin numero");
  const [clara, ...otras] = await conversaciones();
  assert.equal(otras.length, 0);
  assert.deepEqual([clara!.wa_id, clara!.bsuid], [NUMERO, ID]);
});

test("cada negocio ve y contesta solo lo suyo, aunque le escriba la misma persona", async () => {
  await escribe(SIN_NUMERO, "a Ana");
  await escribe(SIN_NUMERO, "a Beto", { negocio: BETO });
  const deAna = await conversaciones();
  const deBeto = (await b.como(BETO, VISTA)) as Fila[];
  assert.deepEqual([deAna.length, deBeto.length], [1, 1]);
  assert.notEqual(deAna[0]!.id, deBeto[0]!.id);
  assert.equal(await preparar(BETO, deAna[0]!.id), "P0002");
  assert.equal(await b.como(null, "SELECT id FROM public.conversaciones_whatsapp"), "42501");
  for (const cambio of ["UPDATE public.conversaciones_whatsapp SET bsuid = 'MX.9'", "INSERT INTO public.conversaciones_whatsapp (canal_id, negocio_id, bsuid) SELECT canal_id, negocio_id, 'MX.9' FROM public.conversaciones_whatsapp"]) {
    assert.equal(await b.como(ANA, cambio), "42501", cambio);
  }
});

test("los ayudantes solo los llama el webhook", async () => {
  const { rows } = await b.db.query<{ firma: string }>(
    `SELECT p.oid::regprocedure::text AS firma FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('whatsapp_momento', 'whatsapp_conversacion_de', 'whatsapp_unir_conversaciones', 'whatsapp_cambiar_identidad')`);
  assert.equal(rows.length, 4);
  for (const { firma } of rows) {
    for (const rol of ["anon", "authenticated"]) {
      const permiso = await b.filas("SELECT has_function_privilege($1, $2, 'EXECUTE') AS puede, (SELECT prosecdef FROM pg_proc WHERE oid = $2::regprocedure) AS definer", [rol, firma]);
      assert.deepEqual(permiso, [{ puede: false, definer: false }], `${rol} ${firma}`);
    }
  }
  assert.equal(await b.como(ANA, "SELECT public.whatsapp_unir_conversaciones(gen_random_uuid(), gen_random_uuid())"), "42501");
});

test("una conversacion tiene siempre numero o identificador", async () => {
  await escribe(SIN_NUMERO, "hola");
  const cambiar = (valores: string) => b.filas(`UPDATE public.conversaciones_whatsapp SET ${valores}`).then(() => null, (e: { code: string }) => e.code);
  for (const valores of ["bsuid = NULL", "bsuid = 'clara.mx'", "usuario_perfil = '@clara'", "usuario_perfil = 'ab'", "unida_a = id, bsuid = NULL", "unida_a = id"]) {
    assert.equal(await cambiar(valores), "23514", valores);
  }
  assert.equal(await cambiar("unida_a = gen_random_uuid(), bsuid = NULL"), "23503", "solo se une a una que exista");
});

test("las limpiezas de 7 y 180 dias valen igual para estas conversaciones", async () => {
  const base = await migracion(BASE[0]!);
  const limpiezas = [...base.matchAll(/\$\$(DELETE FROM public\.\w+_whatsapp\b[^$]*)\$\$/g)].map((m) => m[1]!);
  assert.equal(limpiezas.length, 4);
  const limpiar = async () => { for (const sql of limpiezas) await b.db.exec(sql); };

  const envejecer = (cuales: string) => b.db.exec(`UPDATE public.conversaciones_whatsapp
    SET created_at = created_at - interval '181 days', ultimo_mensaje_at = ultimo_mensaje_at - interval '181 days' WHERE ${cuales}`);
  const seJuntan = async (numero: string, bsuid: string) => {
    await escribe({ numero }, `uno ${bsuid}`, { minutos: 60 });
    await escribe({ bsuid }, `dos ${bsuid}`, { minutos: 20 });
    await escribe({ numero, bsuid }, `tres ${bsuid}`);
  };
  const cuantas = async () => (await b.filas("SELECT 1 FROM public.conversaciones_whatsapp")).length;

  await escribe({ bsuid: "MX.7" }, "reciente");
  await seJuntan(NUMERO, ID);
  await limpiar();
  assert.equal(await cuantas(), 3, "dos vivas y la que se junto");
  await envejecer("unida_a IS NOT NULL");
  await limpiar();
  assert.equal(await cuantas(), 2, "la vacia se va aunque la otra siga activa");

  // Y al reves: si se va la que quedo, la vacia no la detiene.
  await seJuntan("5215511111111", "MX.1");
  await envejecer("unida_a IS NULL");
  await b.db.exec(`
    UPDATE public.eventos_webhook_whatsapp SET recibido_at = now() - interval '8 days';
    UPDATE public.mensajes_whatsapp SET marca_tiempo = marca_tiempo - interval '181 days';`);
  await limpiar();
  for (const tabla of ["eventos_webhook", "mensajes", "conversaciones"]) {
    assert.equal((await b.filas(`SELECT 1 FROM public.${tabla}_whatsapp`)).length, 0, tabla);
  }
});

test("pasar el numero a otro negocio o borrar la cuenta se lleva tambien las que se juntaron", async () => {
  await escribe(CON_NUMERO, "uno", { minutos: 60 });
  await escribe(SIN_NUMERO, "dos", { minutos: 20 });
  await escribe(CON_LOS_DOS, "tres");
  await b.db.query("DELETE FROM public.canales_whatsapp WHERE negocio_id = $1", [BETO]);
  for (const [de, a] of [[ANA, BETO], [BETO, ANA]]) {
    await b.db.query("UPDATE public.canales_whatsapp SET negocio_id = $2 WHERE negocio_id = $1", [de, a]);
    assert.deepEqual(await b.filas("SELECT negocio_id, count(*)::int AS n FROM public.conversaciones_whatsapp GROUP BY 1"), [{ negocio_id: a, n: 2 }]);
  }
  await b.db.query("DELETE FROM public.profiles WHERE id = $1", [ANA]);
  assert.equal((await b.filas("SELECT 1 FROM public.conversaciones_whatsapp")).length, 0);
});

/** Repetirla y regresarla solo se puede mientras es la ultima. */
const siendoLaUltima = async () => {
  await b.db.close();
  b = await crearBandeja([...BASE, VERSION]);
  await b.empezar();
};
const HUELLA = "SELECT md5(replace(prosrc, chr(13), '')) AS h FROM pg_proc WHERE oid = to_regprocedure($1)";
const huellas = async () => Promise.all(["public.ingerir_webhook_whatsapp(text,text)", "public.preparar_envio_whatsapp(uuid,text)"]
  .map(async (firma) => (await b.filas(HUELLA, [firma]))[0]!.h));

test("se puede aplicar dos veces, y sobre una funcion que no es la conocida se detiene sin tocar nada", async () => {
  await siendoLaUltima();
  await escribe(SIN_NUMERO, "hola");
  const sql = await migracion(VERSION);
  const antes = await huellas();
  await b.db.exec(`BEGIN; ${sql} COMMIT;`);
  assert.deepEqual(await huellas(), antes);
  assert.equal((await conversaciones()).length, 1);

  await b.db.exec("BEGIN; CREATE OR REPLACE FUNCTION public.preparar_envio_whatsapp(p_conversacion_id UUID, p_texto TEXT) RETURNS JSONB LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;");
  await assert.rejects(b.db.exec(sql), /preparar_envio_whatsapp\(uuid,text\) no es la conocida/);
  await b.db.exec("ROLLBACK");
});

test("la reversion devuelve las funciones de antes, no pierde conversaciones y deja volver a aplicar", async () => {
  await siendoLaUltima();
  await escribe(CON_NUMERO, "hola", { minutos: 5 });
  await escribe(SIN_NUMERO, "buenas", { minutos: 4 });
  await b.db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261227000700')");
  const volver = await reversion(VERSION);
  for (const vez of ["primera", "segunda"]) {
    await b.db.exec(volver);
    assert.deepEqual(await huellas(), ["35c67599dab147ed6c7577077e4de450", "09442fab36ea32ac8bbe3f0eab468620"], vez);
  }
  assert.equal((await b.filas("SELECT 1 FROM supabase_migrations.schema_migrations")).length, 0);
  assert.equal((await b.filas("SELECT 1 FROM public.mensajes_whatsapp")).length, 2);

  // Sin la migracion, quien ensena su numero se atiende como siempre.
  assert.equal((await escribe(CON_NUMERO, "sigo", { minutos: 1 })).nuevos, 1);
  assert.equal((await escribe(SIN_NUMERO, "y yo", { minutos: 1 })).ignorados, 1);
  await b.db.exec(`BEGIN; ${await migracion(VERSION)} COMMIT;`);
  assert.equal((await escribe(SIN_NUMERO, "ahora si", { minutos: 0 })).nuevos, 1);
});
