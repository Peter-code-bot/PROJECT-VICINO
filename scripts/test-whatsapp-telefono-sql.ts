// PostgreSQL en WASM, sin red, cuentas ni llaves reales.
//
// 20261227000800_whatsapp_telefono_y_ediciones: lo que el negocio contesta desde su telefono sale en la conversacion una
// sola vez y como propio; lo editado cambia y lo dice, y lo eliminado no deja su texto en ningun lado.
//
//   pnpm exec tsx scripts/test-whatsapp-telefono-sql.ts
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import {
  ANA, BASE, BETO, HASTA_HOY, NUMERO_DE, crearBandeja, entrante, haceMinutos, migracion, reversion, sinCargar, texto, wamid, type Fila, type Persona,
} from "./lib/pglite-whatsapp";

const ANTERIOR = "20261227000700_whatsapp_sin_numero";
const VERSION = "20261227000800_whatsapp_telefono_y_ediciones";
/** Con las que siguieron: lo de aqui tiene que seguir valiendo con las funciones de hoy. */
const TODAS = [...BASE, ANTERIOR, VERSION, ...HASTA_HOY];

const CLARA: Persona = { numero: "5215512345678", bsuid: "MX.13491208655302741918", nombre: "Clara" };
const TELEFONO_DE_ANA = "5212220000000";
const DIA = 24 * 60;

let b: Awaited<ReturnType<typeof crearBandeja>>;

before(async () => { b = await crearBandeja(TODAS); });
after(() => b.db.close());
beforeEach(() => b.empezar());

/** Los mensajes llegan de los dos lados: lo que escribe Clara, y lo que Ana le escribe desde su telefono. */
type Lado = "cliente" | "telefono";
const LADOS: Lado[] = ["cliente", "telefono"];
interface Mensaje { id: string; timestamp?: string; type?: string; [clave: string]: unknown }

const eco = (mensaje: Mensaje, a: Persona = CLARA) =>
  ({ from: TELEFONO_DE_ANA, to: a.numero, to_user_id: a.bsuid, timestamp: haceMinutos(0), type: "text", ...mensaje });
const cambio = (lado: Lado, mensaje: Mensaje, persona = CLARA) => lado === "cliente"
  ? { field: "messages", value: entrante(persona, mensaje) }
  : { field: "smb_message_echoes", value: { message_echoes: [eco(mensaje, persona)] } };
const manda = (lado: Lado, mensaje: Mensaje, { persona = CLARA, negocio = ANA } = {}) => b.avisarCambios([cambio(lado, mensaje, persona)], negocio);

const dice = (id: string, minutos = 5, body = id): Mensaje => ({ id: wamid(id), timestamp: haceMinutos(minutos), ...texto(body) });
/** Una edicion trae su propio id; el que importa es el del mensaje que cambia. */
const edita = (id: string, body: string, minutos = 2, message: object | null = { type: "text", ...texto(body) }): Mensaje =>
  ({ id: wamid(`edicion ${id} ${minutos}`), timestamp: haceMinutos(minutos), type: "edit", edit: { original_message_id: wamid(id), message } });
const retira = (id: string, minutos = 1): Mensaje =>
  ({ id: wamid(`retiro ${id} ${minutos}`), timestamp: haceMinutos(minutos), type: "revoke", revoke: { original_message_id: wamid(id) } });
const estado = (id: string, status: string, extra: object = {}) =>
  b.avisar({ statuses: [{ id, status, timestamp: haceMinutos(0), recipient_id: CLARA.numero, ...extra }] });

const MENSAJES = `SELECT direccion, tipo, texto, estado, enviado_por, editado_at IS NOT NULL AS editado, eliminado_at IS NOT NULL AS eliminado, marca_tiempo
  FROM public.mensajes_whatsapp ORDER BY marca_tiempo, created_at`;
const CONVERSACIONES = `SELECT id, ultimo_mensaje_texto, ultimo_mensaje_at, ultimo_entrante_at, no_leidos
  FROM public.conversaciones_whatsapp WHERE unida_a IS NULL`;
/** Lo que ve Ana, con su sesion. */
const mensajes = async () => (await b.como(ANA, MENSAJES)) as Fila[];
const textos = async () => (await mensajes()).map((m) => m.texto);
const conversacion = async () => {
  const [una, ...otras] = (await b.como(ANA, CONVERSACIONES)) as Fila[];
  assert.equal(otras.length, 0, "una sola conversacion");
  return una!;
};
/** Todo lo que guarda la bandeja, en texto, para buscar lo que ya no debe estar. */
const guardado = async () => JSON.stringify(await Promise.all(
  ["mensajes", "conversaciones", "eventos_webhook", "estados_huerfanos"].map((tabla) => b.filas(`SELECT * FROM public.${tabla}_whatsapp`)),
));

const preparar = async (body: string, persona = ANA) => {
  const { id } = await conversacion();
  const r = await b.como(persona, "SELECT public.preparar_envio_whatsapp($1, $2) AS r", [id, body]);
  return typeof r === "string" ? r : (r[0]!.r as { mensaje_id: string }).mensaje_id;
};
const cerrar = async (mensaje: string, id: string) => {
  const r = await b.como(ANA, "SELECT public.cerrar_envio_whatsapp($1, $2) AS r", [mensaje, wamid(id)]);
  return typeof r === "string" ? r : r[0]!.r;
};
/** Ana contesta desde VICINO. */
const contesta = async (id: string, body = id) => { await cerrar(await preparar(body), id); };

test("las funciones que se prueban son las de hoy", () => {
  assert.deepEqual(sinCargar(TODAS), [], "van en HASTA_HOY, de scripts/lib/pglite-whatsapp.ts");
});

// ---------------------------------------------------------------------------
// Lo que se contesta desde el telefono.
// ---------------------------------------------------------------------------

test("lo que se contesta desde el telefono sale como propio, sin abrir las 24 horas ni dejar nada sin leer", async () => {
  await manda("cliente", dice("tienen pan?", 30));
  const antes = await conversacion();
  assert.equal((await manda("telefono", dice("si, de nata", 1))).ecos, 1);

  const [, respuesta] = await mensajes();
  assert.deepEqual({ ...respuesta, marca_tiempo: null },
    { direccion: "saliente", tipo: "text", texto: "si, de nata", estado: "enviado", enviado_por: null, editado: false, eliminado: false, marca_tiempo: null });
  const despues = await conversacion();
  assert.equal(despues.ultimo_mensaje_texto, "si, de nata");
  assert.deepEqual([despues.id, despues.ultimo_entrante_at, despues.no_leidos], [antes.id, antes.ultimo_entrante_at, 0]);
});

test("contestar desde el telefono no vuelve a abrir una ventana cerrada", async () => {
  await manda("cliente", dice("hola", DIA + 60));
  await manda("telefono", dice("buenas"));
  assert.equal(await preparar("y desde aqui?"), "55000");
});

test("el mismo aviso repetido no la pone dos veces", async () => {
  await manda("cliente", dice("hola", 30));
  const respuesta = dice("buenas");
  assert.equal((await manda("telefono", respuesta)).ecos, 1);
  const otra = await b.avisarCambios([cambio("telefono", respuesta), cambio("telefono", respuesta)]);
  assert.deepEqual([otra.ecos, otra.nuevos, otra.fallidos], [0, 0, 0]);
  assert.deepEqual(await textos(), ["hola", "buenas"]);
});

test("lo que mando VICINO no se repite aunque Meta tambien lo avise por el telefono", async () => {
  await manda("cliente", dice("hola", 30));
  await contesta("claro");
  assert.equal((await manda("telefono", dice("claro", 0))).ecos, 0);
  const [, respuesta, ...sobran] = await mensajes();
  assert.equal(sobran.length, 0);
  assert.deepEqual([respuesta!.texto, respuesta!.estado, respuesta!.enviado_por], ["claro", "enviado", ANA]);
});

test("si ese aviso gana la carrera a nuestro cierre, queda uno solo, con quien lo mando y su estado", async () => {
  await manda("cliente", dice("hola", 30));
  const pendiente = await preparar("claro");
  await manda("telefono", dice("claro", 0));
  await estado(wamid("claro"), "read");
  assert.equal(await cerrar(pendiente, "claro"), true);
  const [, respuesta, ...sobran] = await mensajes();
  assert.equal(sobran.length, 0);
  assert.deepEqual([respuesta!.texto, respuesta!.estado, respuesta!.enviado_por], ["claro", "leido", ANA]);
  assert.equal((await conversacion()).ultimo_mensaje_texto, "claro");
});

test("y si el cierre nunca llega, los junta el primer estado, que trae nuestro id", async () => {
  await manda("cliente", dice("hola", 30));
  const pendiente = await preparar("claro");
  await manda("telefono", dice("claro", 0));
  assert.equal((await estado(wamid("claro"), "delivered", { biz_opaque_callback_data: pendiente })).estados, 1);
  const [, respuesta, ...sobran] = await mensajes();
  assert.equal(sobran.length, 0);
  assert.deepEqual([respuesta!.estado, respuesta!.enviado_por], ["entregado", ANA]);
  assert.equal(await cerrar(pendiente, "claro"), false, "ya no hay nada que cerrar");
});

test("la misma frase desde VICINO y desde el telefono son dos mensajes", async () => {
  await manda("cliente", dice("hola", 30));
  const pendiente = await preparar("va");
  await manda("telefono", dice("desde el telefono", 0, "va"));
  assert.equal(await cerrar(pendiente, "desde vicino"), true);
  assert.deepEqual(new Set((await mensajes()).filter((m) => m.texto === "va").map((m) => m.enviado_por)), new Set([ANA, null]));
});

test("a quien no ensena su numero se le reconoce por su identificador", async () => {
  await manda("cliente", dice("hola", 30), { persona: { bsuid: CLARA.bsuid } });
  await manda("telefono", dice("buenas", 20), { persona: { bsuid: CLARA.bsuid } });
  await manda("telefono", dice("sigues ahi?", 10));
  assert.deepEqual(await textos(), ["hola", "buenas", "sigues ahi?"]);
  await conversacion();
});

test("un celular de Mexico es la misma persona con el 1 o sin el, venga primero como venga", async () => {
  const [conUno, sinUno] = [{ numero: "5215512345678" }, { numero: "525512345678" }];
  for (const [cliente, telefono] of [[conUno, sinUno], [sinUno, conUno]] as const) {
    for (const primero of LADOS) {
      await b.empezar();
      const avisos = { cliente: () => manda("cliente", dice("hola", 9), { persona: cliente }), telefono: () => manda("telefono", dice("buenas", 8), { persona: telefono }) };
      await avisos[primero]();
      await avisos[primero === "cliente" ? "telefono" : "cliente"]();
      assert.deepEqual([(await conversacion()).no_leidos, await textos()], [primero === "cliente" ? 0 : 1, ["hola", "buenas"]], `${cliente.numero}, primero ${primero}`);
    }
  }
  // De otro pais, aunque termine igual, es otra persona.
  await manda("cliente", dice("hi"), { persona: { numero: "15512345678" } });
  assert.equal(((await b.como(ANA, CONVERSACIONES)) as Fila[]).length, 2);

  // Si ya habia una conversacion con cada forma, cada aviso va a la suya.
  await b.empezar();
  await b.filas(`INSERT INTO public.conversaciones_whatsapp (canal_id, negocio_id, wa_id)
    SELECT id, negocio_id, numero FROM public.canales_whatsapp, unnest(ARRAY['5215512345678', '525512345678']) AS numero WHERE negocio_id = $1`, [ANA]);
  for (const persona of [conUno, sinUno]) await manda("telefono", dice(`a ${persona.numero}`, 5, persona.numero), { persona });
  const suyas = await b.filas("SELECT c.wa_id = m.texto AS suya FROM public.mensajes_whatsapp m JOIN public.conversaciones_whatsapp c ON c.id = m.conversacion_id");
  assert.deepEqual(suyas, [{ suya: true }, { suya: true }]);

  // Como la tenga guardada otro negocio no cuenta.
  await b.empezar();
  await b.filas(`INSERT INTO public.conversaciones_whatsapp (canal_id, negocio_id, wa_id)
    SELECT id, negocio_id, CASE WHEN negocio_id = $1 THEN '525512345678' ELSE '5215512345678' END FROM public.canales_whatsapp`, [ANA]);
  await manda("cliente", dice("hola", 9), { persona: conUno });
  assert.equal((await conversacion()).no_leidos, 1);
});

test("un estado que llega al numero de otro negocio no toca un envio de Ana, aunque diga su id", async () => {
  await manda("cliente", dice("hola"));
  const pendiente = await preparar("claro");
  const ajeno = { id: wamid("ajeno"), status: "read", timestamp: haceMinutos(0), recipient_id: CLARA.numero, biz_opaque_callback_data: pendiente };
  assert.equal((await b.avisar({ statuses: [ajeno] }, BETO)).estados_sin_mensaje, 1);
  assert.equal((await mensajes())[1]!.estado, "pendiente");
  assert.equal(await cerrar(pendiente, "claro"), true);
});

test("si el negocio escribe primero se guarda, pero no se puede contestar desde VICINO hasta que el cliente escriba", async () => {
  await manda("telefono", dice("ya llego tu pedido", 5));
  const { ultimo_entrante_at, no_leidos } = await conversacion();
  assert.deepEqual([ultimo_entrante_at, no_leidos], [null, 0]);
  assert.equal(await preparar("hola"), "55000");
  await manda("cliente", dice("gracias", 1));
  assert.match(String(await preparar("de nada")), /^[0-9a-f-]{36}$/);
});

test("lo que el negocio se escribe a si mismo, o sin decir a quien, no entra", async () => {
  for (const persona of [{ numero: TELEFONO_DE_ANA }, {}, { numero: "grupo" }]) {
    const r = await manda("telefono", dice("lista del super"), { persona });
    assert.deepEqual([r.ecos, r.ignorados], [0, 1], JSON.stringify(persona));
  }
  assert.ok(!(await guardado()).includes("lista del super"));
});

test("un aviso atrasado del telefono no cambia el ultimo mensaje de la lista", async () => {
  await manda("cliente", dice("hola", 30));
  await manda("cliente", dice("sigo esperando", 2));
  await manda("telefono", dice("ahora te digo", 20));
  assert.equal((await conversacion()).ultimo_mensaje_texto, "sigo esperando");
  assert.deepEqual(await textos(), ["hola", "ahora te digo", "sigo esperando"]);
});

test("una foto con su pie sale igual; un estado que llego antes se le aplica", async () => {
  await manda("cliente", dice("hola", 30));
  assert.equal((await estado(wamid("foto"), "delivered")).estados_sin_mensaje, 1);
  await manda("telefono", { id: wamid("foto"), timestamp: haceMinutos(0), type: "image", image: { caption: "este?" } });
  const [, foto] = await mensajes();
  assert.deepEqual([foto!.tipo, foto!.texto, foto!.estado], ["image", "este?", "entregado"]);
});

test("el freno de respuestas por minuto cuenta las de VICINO, no las del telefono", async () => {
  await manda("cliente", dice("hola", 30));
  const muchas = Array.from({ length: 40 }, (_, i) => eco(dice(`auto ${100 + i}`, 0)));
  assert.equal((await b.avisarCambios([{ field: "smb_message_echoes", value: { message_echoes: muchas } }])).ecos, 40);
  for (let i = 0; i < 30; i++) assert.notEqual(await preparar(`respuesta ${i}`), "55000", String(i));
  assert.equal(await preparar("una mas"), "55000");
});

// ---------------------------------------------------------------------------
// Lo editado y lo eliminado, de los dos lados.
// ---------------------------------------------------------------------------

for (const lado of LADOS) {
  test(`${lado}: lo editado cambia el texto y lo dice, sin contar como mensaje nuevo`, async () => {
    await manda("cliente", dice("antes", 40));
    await manda(lado, dice("nos vemos", 10, "nos vemos a las 5"));
    const antes = await conversacion();
    assert.equal((await manda(lado, edita("nos vemos", "nos vemos a las 6"))).editados, 1);
    const [, mensaje, ...sobran] = await mensajes();
    assert.equal(sobran.length, 0);
    assert.deepEqual([mensaje!.texto, mensaje!.editado, mensaje!.eliminado], ["nos vemos a las 6", true, false]);
    assert.deepEqual(await conversacion(), { ...antes, ultimo_mensaje_texto: "nos vemos a las 6" });
  });

  test(`${lado}: lo eliminado deja su hueco y ningun rastro de lo que decia`, async () => {
    const original = dice("clave", 10, "mi clave es girasol");
    await manda(lado, original);
    // Meta puede repetir un mensaje junto con otros que si son nuevos.
    assert.equal((await b.avisarCambios([cambio(lado, original), cambio("cliente", dice("antes", 40))])).nuevos, 1);
    await manda(lado, edita("clave", "mi clave es Girasol 7"));
    const antes = await conversacion();
    assert.equal((await manda(lado, retira("clave"))).eliminados, 1);
    const [, mensaje, ...sobran] = await mensajes();
    assert.equal(sobran.length, 0);
    assert.deepEqual([mensaje!.tipo, mensaje!.texto, mensaje!.eliminado], ["unknown", null, true]);
    assert.deepEqual(await conversacion(), { ...antes, ultimo_mensaje_texto: "Se elimin\u00f3 este mensaje" });
    assert.doesNotMatch(await guardado(), /girasol/i);
    assert.equal((await manda(lado, retira("clave", 0))).ignorados, 1, "una vez basta");
  });

  test(`${lado}: da igual en que orden lleguen el mensaje, sus ediciones y su retiro, y que se repitan`, async () => {
    const ordenes = <T,>(lista: T[]): T[][] => (lista.length < 2 ? [lista]
      : lista.flatMap((uno, i) => ordenes(lista.filter((_, j) => j !== i)).map((resto) => [uno, ...resto])));
    const original = dice("cita", 10, "el martes");
    const historias = [
      { avisos: [original, edita("cita", "el jueves", 8), edita("cita", "el viernes", 6)], queda: ["text", "el viernes", true, false], ya: /martes|jueves/ },
      { avisos: [original, edita("cita", "el jueves", 8), retira("cita", 6)], queda: ["unknown", null, null, true], ya: /martes|jueves/ },
    ];
    for (const { avisos, queda, ya } of historias) {
      for (const orden of ordenes(avisos)) {
        await b.empezar();
        for (const aviso of [...orden, ...orden]) await manda(lado, aviso);
        const cual = orden.map((a) => a.type ?? "original").join(", ");
        const [mensaje, ...sobran] = await mensajes();
        assert.equal(sobran.length, 0, cual);
        // Si se elimino, que ademas se hubiera editado da igual: no se ensena.
        assert.deepEqual([mensaje!.tipo, mensaje!.texto, mensaje!.eliminado ? null : mensaje!.editado, mensaje!.eliminado], queda, cual);
        assert.equal((mensaje!.marca_tiempo as Date).getTime(), Number(original.timestamp) * 1000, `${cual}: en su lugar`);
        const { ultimo_mensaje_texto, ultimo_mensaje_at, no_leidos } = await conversacion();
        assert.deepEqual([ultimo_mensaje_texto, ultimo_mensaje_at, no_leidos],
          [mensaje!.texto ?? "Se elimin\u00f3 este mensaje", mensaje!.marca_tiempo, lado === "cliente" ? 1 : 0], cual);
        assert.doesNotMatch(await guardado(), ya, cual);
      }
    }
  });

  test(`${lado}: el pie de una foto tambien se edita; lo que no se entiende no quita lo que habia`, async () => {
    await manda(lado, { id: wamid("foto"), timestamp: haceMinutos(9), type: "image", image: { caption: "a 50 pesos" } });
    await manda(lado, edita("foto", "", 5, { type: "image", image: { caption: "a 60 pesos" } }));
    for (const nuevo of [null, {}, { type: "text" }, { type: "text", text: { body: "" } }, { type: "unsupported" }, { type: "holograma" }]) {
      const r = await manda(lado, edita("foto", "", 1, nuevo));
      assert.deepEqual([r.editados, r.ignorados], [0, 1], JSON.stringify(nuevo));
    }
    const [foto] = await mensajes();
    assert.deepEqual([foto!.tipo, foto!.texto], ["image", "a 60 pesos"]);
    assert.equal((await manda(lado, edita("foto", "", 0, { type: "image", image: {} }))).editados, 1, "se le puede quitar el pie");
    assert.equal((await conversacion()).ultimo_mensaje_texto, "[image]");
  });

  test(`${lado}: solo se cambia lo propio`, async () => {
    const otro = lado === "cliente" ? "telefono" : "cliente";
    await manda("cliente", dice("antes", 40));
    await manda(otro, dice("ajeno", 10));
    for (const aviso of [edita("ajeno", "otra cosa"), retira("ajeno")]) {
      assert.equal((await manda(lado, aviso)).ignorados, 1, `del ${otro}`);
      assert.equal((await manda(otro, aviso, { negocio: BETO })).ignorados, 1, "de otro negocio");
    }
    assert.deepEqual(await textos(), ["antes", "ajeno"]);
  });
}

test("una edicion que llega antes que su mensaje se ve en seguida, y abre las 24 horas", async () => {
  assert.equal((await manda("cliente", edita("hola", "hola, soy Clara", 1))).nuevos, 1);
  const { no_leidos, ultimo_mensaje_texto } = await conversacion();
  assert.deepEqual([no_leidos, ultimo_mensaje_texto], [1, "hola, soy Clara"]);
  assert.match(String(await preparar("hola")), /^[0-9a-f-]{36}$/);
});

test("un retiro que llega antes que su mensaje no abre nada; el mensaje, aunque llegue tarde, si", async () => {
  await manda("cliente", retira("hola", 1));
  const { ultimo_entrante_at: todavia, ultimo_mensaje_texto } = await conversacion();
  assert.deepEqual([todavia, ultimo_mensaje_texto], [null, "Se elimin\u00f3 este mensaje"]);
  assert.equal(await preparar("que paso?"), "55000");
  await manda("cliente", dice("hola", DIA - 5));
  const { ultimo_entrante_at } = await conversacion();
  assert.ok(Date.now() - (ultimo_entrante_at as Date).getTime() > (DIA - 6) * 60_000, "con la hora del mensaje, no la del retiro");
  assert.match(String(await preparar("que paso?")), /^[0-9a-f-]{36}$/);
});

test("lo que Ana mando desde VICINO tambien se edita y se elimina desde su telefono", async () => {
  await manda("cliente", dice("cuanto cuesta?", 30));
  await contesta("precio", "150 pesos");
  await b.avisarCambios([cambio("telefono", dice("precio", 0, "150 pesos")), cambio("cliente", dice("en efectivo?", 20))]);
  await manda("telefono", edita("precio", "160 pesos", 0));
  assert.deepEqual(await textos(), ["cuanto cuesta?", "en efectivo?", "160 pesos"]);
  assert.doesNotMatch(await guardado(), /150 pesos/);
  await manda("telefono", retira("precio", 0));
  assert.deepEqual(await textos(), ["cuanto cuesta?", "en efectivo?", null]);
  assert.equal((await mensajes())[2]!.enviado_por, ANA);
});

test("si se edita algo que no es lo ultimo, la lista sigue ensenando lo ultimo", async () => {
  await manda("cliente", dice("uno", 30));
  await manda("cliente", dice("dos", 20));
  await manda("cliente", edita("uno", "uno, corregido", 1));
  assert.equal((await conversacion()).ultimo_mensaje_texto, "dos");
  // Un envio que no salio, o que nadie confirma, y un aviso de WhatsApp no son lo ultimo que se dijo.
  await preparar("sin confirmar");
  await b.avisar({ messages: [{ from: CLARA.numero, from_user_id: CLARA.bsuid, id: wamid("cambio"), timestamp: haceMinutos(0), type: "system",
    system: { type: "user_changed_number", wa_id: "5215599999999" } }] });
  await manda("cliente", retira("dos", 0));
  assert.equal((await conversacion()).ultimo_mensaje_texto, "Se elimin\u00f3 este mensaje");
});

test("la base no deja un mensaje eliminado con texto", async () => {
  await manda("cliente", dice("hola"));
  const r = await b.filas("UPDATE public.mensajes_whatsapp SET eliminado_at = now()").then(() => null, (e: { code: string }) => e.code);
  assert.equal(r, "23514");
});

// ---------------------------------------------------------------------------
// Un evento no tira a los demas.
// ---------------------------------------------------------------------------

test("un campo que no conocemos se cuenta y los demas cambios del mismo aviso entran", async () => {
  const r = await b.avisarCambios([
    { field: "history", value: { history: [{ threads: [] }] } },
    cambio("cliente", dice("hola", 3)),
    { field: "smb_app_state_sync", value: { state_sync: [] } },
    { field: "smb_message_echoes", value: { message_echoes: "no es una lista" } },
    { field: "smb_message_echoes", value: { message_echoes: [null, "x", 7, [], {}, eco(dice("buenas", 1))] } },
  ]);
  assert.deepEqual([r.nuevos, r.ecos, r.ignorados, r.fallidos], [1, 1, 7, 0]);
  assert.deepEqual(await textos(), ["hola", "buenas"]);
});

test("un evento que la base no admite se cuenta y no tira a los demas; una caida si se repite entera", async () => {
  await b.db.exec(`
    ALTER TABLE public.mensajes_whatsapp ADD CONSTRAINT prueba CHECK (texto <> 'no cabe');
    CREATE FUNCTION public.prueba() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN IF NEW.texto = 'sin tiempo' THEN RAISE EXCEPTION 'sin tiempo' USING ERRCODE = '57014'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER prueba BEFORE INSERT ON public.mensajes_whatsapp FOR EACH ROW EXECUTE FUNCTION public.prueba();`);
  try {
    const r = await b.avisarCambios([cambio("cliente", dice("hola", 9)), cambio("cliente", dice("no cabe", 8)), cambio("telefono", dice("buenas", 7))]);
    assert.deepEqual([r.nuevos, r.ecos, r.fallidos, r.codigo], [1, 1, 1, "23514"]);
    assert.deepEqual(await textos(), ["hola", "buenas"]);
    assert.equal((await conversacion()).no_leidos, 0);

    await assert.rejects(b.avisarCambios([cambio("cliente", dice("otro", 6)), cambio("cliente", dice("sin tiempo", 5))]), /57014/);
    assert.deepEqual(await textos(), ["hola", "buenas"], "no queda a medias");
  } finally {
    await b.db.exec("DROP TRIGGER prueba ON public.mensajes_whatsapp; DROP FUNCTION public.prueba(); ALTER TABLE public.mensajes_whatsapp DROP CONSTRAINT prueba;");
  }
});

test("un aviso que no dejo nada no conserva lo que traia; uno que si, lo conserva para depurar", async () => {
  await b.avisarCambios([
    { field: "history", value: { history: ["conversaciones viejas"] } },
    cambio("cliente", { id: "corto", ...texto("sin identificador") }),
    { value: { metadata: { phone_number_id: "la tienda de Ana" } } },
  ]);
  assert.deepEqual(await b.filas("SELECT cuerpo FROM public.eventos_webhook_whatsapp"),
    [{ cuerpo: { object: "whatsapp_business_account", redactado: true, phone_number_ids: [NUMERO_DE[ANA]] } }]);
  await manda("telefono", dice("buenas"));
  assert.match(await guardado(), /smb_message_echoes/);
});

// ---------------------------------------------------------------------------
// Permisos, repeticion y regreso.
// ---------------------------------------------------------------------------

test("nadie llama a los ayudantes, y otro negocio no ve nada de esto", async () => {
  const rows = await b.filas(`SELECT oid::regprocedure::text AS firma FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    AND proname IN ('whatsapp_aviso_recortado', 'whatsapp_refrescar_conversacion', 'whatsapp_juntar_envio', 'whatsapp_ingerir_mensaje', 'whatsapp_ingerir_estado',
      'whatsapp_ingerir_cuenta')`);
  assert.equal(rows.length, 6);
  for (const { firma } of rows) {
    for (const rol of ["anon", "authenticated"]) {
      const permiso = await b.filas("SELECT has_function_privilege($1, $2, 'EXECUTE') AS puede, (SELECT prosecdef FROM pg_proc WHERE oid = $2::regprocedure) AS definer", [rol, firma]);
      assert.deepEqual(permiso, [{ puede: false, definer: false }], `${rol} ${firma}`);
    }
  }
  assert.equal(await b.como(ANA, "SELECT public.whatsapp_juntar_envio(gen_random_uuid(), 'x')"), "42501");

  await manda("telefono", dice("buenas"));
  assert.equal((await mensajes()).length, 1);
  assert.deepEqual(await b.como(BETO, MENSAJES), []);
  assert.equal(await b.como(ANA, "UPDATE public.mensajes_whatsapp SET eliminado_at = now(), texto = NULL"), "42501");
  assert.equal(await preparar("hola", BETO), "P0002");

  // Beto cierra un envio suyo diciendo que es el mensaje de Ana: ni se lo queda ni lo cambia.
  await manda("cliente", dice("hola"), { negocio: BETO });
  const [suya] = await b.filas("SELECT id FROM public.conversaciones_whatsapp WHERE negocio_id = $1", [BETO]);
  const [envio] = (await b.como(BETO, "SELECT public.preparar_envio_whatsapp($1, 'hola') AS r", [suya!.id])) as Fila[];
  const [antes] = await mensajes();
  assert.equal(await b.como(BETO, "SELECT public.cerrar_envio_whatsapp($1, $2)", [(envio!.r as { mensaje_id: string }).mensaje_id, wamid("buenas")]), "23505");
  assert.deepEqual(await mensajes(), [antes]);
});

/** Repetirla y regresarla solo se puede mientras es la ultima. */
const siendoLaUltima = async () => {
  await b.db.close();
  b = await crearBandeja([...BASE, ANTERIOR, VERSION]);
  await b.empezar();
};
const HUELLA = "SELECT md5(replace(prosrc, chr(13), '')) AS h FROM pg_proc WHERE oid = to_regprocedure($1)";
const huellas = async () => Promise.all(
  ["public.ingerir_webhook_whatsapp(text,text)", "public.preparar_envio_whatsapp(uuid,text)", "public.cerrar_envio_whatsapp(uuid,text,integer,text)"]
    .map(async (firma) => (await b.filas(HUELLA, [firma]))[0]!.h),
);

test("se puede aplicar dos veces, y sobre una funcion que no es la conocida se detiene sin tocar nada", async () => {
  await siendoLaUltima();
  await manda("cliente", dice("hola"));
  await manda("cliente", edita("hola", "hola!"));
  const sql = await migracion(VERSION);
  const antes = await huellas();
  await b.db.exec(`BEGIN; ${sql} COMMIT;`);
  assert.deepEqual(await huellas(), antes);
  assert.deepEqual(await textos(), ["hola!"]);

  await b.db.exec("BEGIN; CREATE OR REPLACE FUNCTION public.preparar_envio_whatsapp(p_conversacion_id UUID, p_texto TEXT) RETURNS JSONB LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;");
  await assert.rejects(b.db.exec(sql), /preparar_envio_whatsapp\(uuid,text\) no es la conocida/);
  await b.db.exec("ROLLBACK");
});

test("la reversion devuelve las funciones de antes, no pierde mensajes y deja volver a aplicar", async () => {
  await siendoLaUltima();
  await manda("cliente", dice("hola", 9));
  await manda("telefono", dice("buenas", 8));
  await manda("telefono", retira("buenas", 7));
  await b.db.exec("INSERT INTO supabase_migrations.schema_migrations VALUES ('20261227000800')");
  const volver = await reversion(VERSION);
  for (const vez of ["primera", "segunda"]) {
    await b.db.exec(volver);
    assert.deepEqual(await huellas(), ["bc1e179c64476b92c8bb2de1d20db366", "1e5c5a703720d33fec140df880ec1a44", "1d2da93a940f17fbf23407525b5125ca"], vez);
  }
  assert.equal((await b.filas("SELECT 1 FROM supabase_migrations.schema_migrations")).length, 0);
  assert.deepEqual(await textos(), ["hola", null]);

  // Sin la migracion se sigue recibiendo y contestando; lo del telefono y las ediciones se ignoran.
  assert.equal((await manda("cliente", dice("sigo", 6))).nuevos, 1);
  await contesta("claro");
  assert.equal((await manda("telefono", dice("otra", 5))).ignorados, 1);
  assert.equal((await manda("cliente", edita("sigo", "sigo aqui", 4))).ignorados, 1);

  await b.db.exec(`BEGIN; ${await migracion(VERSION)} COMMIT;`);
  assert.equal((await manda("telefono", dice("otra", 5))).ecos, 1);
});
