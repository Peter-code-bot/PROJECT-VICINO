/**
 * Ofertar en una solicitud. La base solo guarda mensajes de hasta 1,000 caracteres
 * y precios desde 0. Lo demás lo rechazaba y el aviso decía «Intenta de nuevo»,
 * que nunca servía.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Peticion, type RespuestaFalsa } from "../../lib/pruebas/supabase-falso";

const OFERTA = { id: "o1", seller_id: "v2", message_offer: "Va", linked_product_id: null, created_at: null, profiles: { nombre: "Ana" } };
type Oferta = typeof OFERTA & { price_offer?: number | null };
const QUIEN_LAS_VE = "Cada oferta solo la ven quien la hizo y quien publicó la solicitud.";
const DE_LUIS = { ...OFERTA, id: "o3", seller_id: "v3", message_offer: "Yo tengo uno" };
/** La propia, como la devuelve la base al guardarla. */
const MIA = { ...OFERTA, id: "o2", seller_id: "v1", message_offer: "Te lo llevo hoy", price_offer: null };

type Fallos = Record<string, RespuestaFalsa>;
const rechazo = (code: string): Fallos => ({ request_responses: { status: 400, body: { code, message: "rechazada" } } });
/** La oferta sale y se corta la red. supabase-js no lanza: contesta un error sin código. */
const CORTE: Fallos = { get request_responses(): never { throw new TypeError("Failed to fetch"); } };

/** El formulario abierto, en la cuenta de quien vende. `codigo` es el error con que contesta la base. */
async function abrir(codigo?: string, responses: Oferta[] = [], getUser?: () => Promise<unknown>, abierta = true) {
  const avisos: string[] = [];
  let enServidor = responses;
  let fallos: Fallos = codigo ? rechazo(codigo) : {};
  let guardadas: Oferta[] = [MIA];
  let alPedir: (peticion: Peticion) => undefined | Promise<undefined> = () => undefined;
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "v1" },
    tablas: { request_responses: () => guardadas },
    get errores() { return fallos; },
    alPedir: (peticion) => alPedir(peticion),
  });
  const pintor = pintorDeCliente();
  const ConfirmarDialog = () => null;
  const { OffersList } = await cargarReal<{ OffersList: (props: object) => unknown }>("components/solicitudes/offers-list.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { success: (texto: string) => avisos.push(texto), info: (texto: string) => avisos.push(texto), error: (texto: string) => avisos.push(texto) } },
      "next/navigation": { useRouter: () => ({ refresh: () => avisos.push("se actualiza la página"), replace: (ruta: string) => avisos.push(`se va a ${ruta}`) }) },
      "@/components/comunidades/confirmar-dialog": { ConfirmarDialog },
      "@/lib/supabase/client": { createClient: () => (getUser ? { ...cliente, auth: { getUser } } : cliente) },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/auth/con-tope", "@/lib/utils"] },
  });
  // Al actualizar la página cambian las props y el componente conserva su estado.
  const pintado = pintor.montar(() => OffersList({
    requestId: "s1", requestTitle: "Busco una bici", responses: enServidor, total: enServidor.length, isOwner: false, isOpen: abierta, userId: "v1", volverA: "/?feed=solicitudes",
    userHasOffer: enServidor.some(({ seller_id }) => seller_id === "v1"),
  }), null);
  // Con una oferta propia en la lista no se puede agregar otra.
  if (pintado.botones().includes("Agregar mi Oferta")) await pintado.tocar("Agregar mi Oferta");
  const campo = (tipo: "input" | "textarea") => {
    const [elemento] = buscarElementos(pintado.arbol(), tipo);
    assert.ok(elemento?.props, `el formulario tiene ${tipo}`);
    return elemento.props;
  };
  const escribir = (tipo: "input" | "textarea", value: string) => (campo(tipo).onChange as (evento: object) => void)({ target: { value } });
  return {
    campo,
    escribir,
    avisos,
    peticiones,
    tocar: pintado.tocar,
    botones: pintado.botones,
    /** Lo que se lee en el aviso de error, el que un lector de pantalla anuncia. */
    alerta: () => buscarPorProp(pintado.arbol(), "role", "alert").map(({ children }) => textoDe(children)).join(),
    /** La pregunta de «Quitar», si está en pantalla. */
    pregunta: () => buscarElementos(pintado.arbol(), ConfirmarDialog)
      .map(({ props }) => props as unknown as { open: boolean; titulo: string; cuerpo: string; confirmar: string; pendiente: boolean; onOpenChange: (abierto: boolean) => void; onConfirmar: () => Promise<void> })
      .find(({ open }) => open),
    /** Las filas con que contesta la base a lo que se escribe. */
    contesta: (filas: Oferta[]) => { guardadas = filas; },
    /** Lo que se mande desde aquí no contesta nunca. */
    colgar: () => { alPedir = () => new Promise(() => {}); },
    leer: () => textoDe(pintado.arbol()),
    cancelar: () => {
      const boton = buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b).trim() === "Cancelar");
      assert.ok(boton?.props, "el formulario tiene Cancelar");
      return boton.props;
    },
    /** El mensaje de cada oferta de la lista, en orden. */
    lista: () => buscarElementos(pintado.arbol(), "p").map(textoDe).filter((texto) => texto !== QUIEN_LAS_VE),
    /** Lo que trae el servidor al actualizar la página. */
    llegan: (ofertas: Oferta[]) => { enServidor = ofertas; },
    /** Lo que le pasa al siguiente envío. */
    fallar: (siguientes: Fallos) => { fallos = siguientes; },
    /** `ilegible`: lo escrito no es un número y el navegador entrega un valor vacío, como con «50-». */
    ofertar: async (precio: string, ilegible = false) => {
      escribir("textarea", "Te lo llevo hoy");
      escribir("input", precio);
      const { ref } = campo("input") as { ref?: { current: object } };
      if (ref) ref.current = { validity: { badInput: ilegible } };
      await pintado.tocar("Enviar");
      return {
        avisos,
        botones: pintado.botones(),
        texto: textoDe(pintado.arbol()),
        enviadas: peticiones.filter(({ metodo }) => metodo === "POST").map(({ cuerpo }) => (cuerpo as { price_offer: unknown }).price_offer),
      };
    },
  };
}

type Solicitud = Awaited<ReturnType<typeof abrir>>;

test("el mensaje no admite más de lo que la base guarda", async () => {
  assert.equal((await abrir()).campo("textarea").maxLength, 1000);
});

for (const precio of ["-50", "1e999"]) {
  test(`un precio de ${precio} no se envía y el aviso dice qué corregir`, async () => {
    const { texto, enviadas } = await (await abrir()).ofertar(precio);
    assert.match(texto, /Escribe un precio válido, desde \$0, o déjalo vacío\./);
    assert.deepEqual(enviadas, []);
  });
}

test("un precio que el campo no entiende no sale como una oferta sin precio", async () => {
  const { texto, enviadas } = await (await abrir()).ofertar("", true);
  assert.match(texto, /Escribe un precio válido, desde \$0, o déjalo vacío\./);
  assert.deepEqual(enviadas, []);
});

test("una oferta en $0 se lee como precio", async () => {
  // El precio va entre el nombre y el mensaje.
  const precioDe = async (price_offer: number | null) => /Ana(.*)Va/.exec((await abrir(undefined, [{ ...OFERTA, price_offer }])).leer())?.[1];
  assert.equal(await precioDe(0), "$0 MXN");
  assert.equal(await precioDe(1250.5), "$1,250.50 MXN", "los miles y los dos centavos, como en toda la app");
  assert.equal(await precioDe(null), "");
});

for (const [precio, guardado] of [["", null], ["0", 0], ["120.50", 120.5]] as const) {
  test(`una oferta con precio «${precio}» se envía como siempre`, async () => {
    assert.deepEqual((await (await abrir()).ofertar(precio)).enviadas, [guardado]);
  });
}

test("al enviar lo dice, actualiza el número de ofertas y ya no ofrece otra", async () => {
  const { avisos, botones, texto } = await (await abrir()).ofertar("50");
  assert.deepEqual(avisos, ["Oferta enviada", "se actualiza la página"]);
  assert.deepEqual(botones, ["Editar", "Quitar"], "solo se puede hacer una oferta por solicitud");
  assert.match(texto, /Ana/, "la oferta queda en la lista");
});

test("al enviar la mía aparece también la que llegó mientras tanto, y la mía no sale dos veces", async () => {
  const solicitud = await abrir(undefined, [OFERTA]);
  await solicitud.ofertar("50");
  assert.deepEqual(solicitud.lista(), ["Va", "Te lo llevo hoy"], "el servidor todavía no trae la mía");
  solicitud.llegan([OFERTA, DE_LUIS, MIA]);
  assert.deepEqual(solicitud.lista(), ["Va", "Yo tengo uno", "Te lo llevo hoy"]);
});

test("si llega otra oferta mientras escribes la tuya, sale en la lista y lo escrito se queda", async () => {
  const solicitud = await abrir(undefined, [OFERTA]);
  solicitud.escribir("textarea", "Te lo llevo hoy");
  solicitud.escribir("input", "50");
  solicitud.llegan([OFERTA, DE_LUIS]);
  assert.deepEqual(solicitud.lista(), ["Va", "Yo tengo uno"]);
  assert.equal(solicitud.campo("textarea").value, "Te lo llevo hoy");
  assert.equal(solicitud.campo("input").value, "50");
});

test("si no se guardó, no dice que se envió", async () => {
  assert.deepEqual((await (await abrir("08006")).ofertar("50")).avisos, []);
});

for (const [codigo, aviso] of [
  ["23514", /Revisa tu oferta: el mensaje admite hasta 1,000 caracteres y el precio no puede ser negativo\./],
  // Una cuenta suspendida recibe lo mismo en una solicitud abierta: el aviso no dice que se cerró.
  ["42501", /No puedes ofertar en esta solicitud\./],
  ["08006", /Error al enviar la oferta\. Intenta de nuevo\./],
] as const) {
  test(`si la base contesta ${codigo}, el aviso lo explica`, async () => {
    assert.match((await (await abrir(codigo)).ofertar("50")).texto, aviso);
  });
}

for (const [caso, fallos] of [
  ["se corta la red", CORTE],
  ["contesta el servidor de en medio y no la base", { request_responses: { status: 502, body: { message: "Bad gateway" } } }],
] as const) {
  test(`si ${caso}, el aviso no dice que falló y lo escrito se queda`, async () => {
    const solicitud = await abrir();
    solicitud.fallar(fallos);
    const { avisos, botones, texto, enviadas } = await solicitud.ofertar("50");
    assert.match(texto, /No sabemos si tu oferta se envió\. Revisa tu conexión y vuelve a tocar «Enviar»: no saldrá repetida\./);
    assert.doesNotMatch(texto, /Error al enviar/);
    assert.deepEqual(enviadas, [50]);
    assert.deepEqual(avisos, [], "sin red, actualizar la página se lleva lo escrito");
    assert.equal(solicitud.campo("textarea").value, "Te lo llevo hoy");
    assert.ok(botones.includes("Enviar"), "se puede volver a tocar");
  });
}

test("mientras se envía no se puede cancelar, y si falla el aviso queda a la vista", async () => {
  let contestar = (_: unknown) => {};
  const solicitud = await abrir(undefined, [], () => new Promise((listo) => { contestar = listo; }));
  assert.equal(solicitud.cancelar().disabled, false);
  const envio = solicitud.ofertar("50");
  await new Promise((listo) => setImmediate(listo));
  assert.equal(solicitud.cancelar().disabled, true, "ya salió: cerrar el formulario solo escondía el resultado");
  contestar({ data: { user: null }, error: null });
  await envio;
  assert.match(solicitud.leer(), /No pudimos comprobar tu sesión/);
  assert.equal(solicitud.cancelar().disabled, false);
});

test("si la oferta se guardó y se perdió la respuesta, al repetirla se cierra el formulario y se ve la que ya estaba", async () => {
  const solicitud = await abrir();
  solicitud.fallar(CORTE);
  await solicitud.ofertar("50");
  solicitud.fallar(rechazo("23505"));
  const { avisos, botones } = await solicitud.ofertar("50");
  assert.equal(solicitud.alerta(), "");
  assert.deepEqual(avisos, [
    "La de ahora no se guardó: ya tenías una oferta en esta solicitud y se queda esa. Revísala en la lista.",
    "se actualiza la página",
  ]);
  assert.deepEqual(botones, [], "ni formulario ni otra oferta");
  solicitud.llegan([MIA]);
  assert.deepEqual(solicitud.lista(), ["Te lo llevo hoy"]);
});

for (const [caso, getUser] of [
  ["contesta sin usuario", async () => ({ data: { user: null }, error: { name: "AuthRetryableFetchError", status: 0 } })],
  ["se corta", async () => { throw new TypeError("Failed to fetch"); }],
] as const) {
  test(`si al comprobar la sesión ${caso}, no le pide iniciar sesión a quien ya entró`, async () => {
    const solicitud = await abrir(undefined, [], getUser);
    const { botones, texto, enviadas } = await solicitud.ofertar("50");
    assert.match(texto, /No pudimos comprobar tu sesión\. Revisa tu conexión o vuelve a entrar\./);
    assert.doesNotMatch(texto, /Inicia sesión/);
    assert.deepEqual(enviadas, []);
    assert.equal(solicitud.campo("textarea").value, "Te lo llevo hoy");
    assert.ok(botones.includes("Enviar"), "se puede volver a tocar");
  });
}

/** Deja correr lo que esté en marcha sin mover el reloj de la prueba. */
const asentar = async () => { for (let n = 0; n < 5; n++) await new Promise((listo) => setImmediate(listo)); };

for (const [caso, getUser, aviso] of [
  ["la oferta no contesta", undefined, /No sabemos si tu oferta se envió\. Revisa tu conexión y vuelve a tocar «Enviar»: no saldrá repetida\./],
  ["la sesión no contesta", () => new Promise(() => {}), /No pudimos comprobar tu sesión/],
] as const) {
  test(`si ${caso}, a los 10 segundos se avisa y los botones vuelven`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const solicitud = await abrir(undefined, [], getUser);
    solicitud.colgar();
    const envio = solicitud.ofertar("50");
    await asentar();
    t.mock.timers.tick(9_999);
    await asentar();
    assert.deepEqual(solicitud.botones(), ["Cancelar", "Enviando…"], "mientras envía, el botón lo dice");
    t.mock.timers.tick(1);
    await envio;
    assert.match(solicitud.alerta(), aviso);
    assert.deepEqual(solicitud.botones(), ["Cancelar", "Enviar"]);
    assert.equal(solicitud.campo("textarea").value, "Te lo llevo hoy");
  });
}

const escrituras = (peticiones: Peticion[]) => peticiones.map(({ metodo, url, cuerpo }) => ({ metodo, id: new URL(url).searchParams.get("id"), cuerpo }));
const MIA_CON_PRECIO = { ...MIA, price_offer: 50 };

test("solo mi oferta se edita o se quita, y con la solicitud cerrada solo se quita", async () => {
  assert.deepEqual((await abrir(undefined, [OFERTA, MIA, DE_LUIS])).botones(), ["Editar", "Quitar"]);
  assert.deepEqual((await abrir(undefined, [OFERTA, MIA], undefined, false)).botones(), ["Quitar"]);
  assert.deepEqual((await abrir(undefined, [OFERTA], undefined, false)).botones(), []);
});

test("«Editar» abre la oferta con lo que decía y guarda esa misma, sin crear otra", async () => {
  const solicitud = await abrir(undefined, [OFERTA, MIA_CON_PRECIO]);
  await solicitud.tocar("Editar");
  assert.equal(solicitud.campo("textarea").value, "Te lo llevo hoy");
  assert.equal(solicitud.campo("input").value, "50");
  assert.deepEqual(solicitud.lista(), ["Va"], "el formulario ocupa el lugar de la oferta");
  assert.equal(solicitud.campo("textarea").autoFocus, true, "se llevó el botón que tenía el foco");
  solicitud.escribir("textarea", "  Te lo llevo mañana ");
  solicitud.escribir("input", "45.5");
  solicitud.contesta([{ ...MIA, message_offer: "Te lo llevo mañana", price_offer: 45.5 }]);
  await solicitud.tocar("Guardar");
  assert.deepEqual(escrituras(solicitud.peticiones), [
    { metodo: "PATCH", id: "eq.o2", cuerpo: { message_offer: "Te lo llevo mañana", price_offer: 45.5 } },
  ]);
  assert.deepEqual(solicitud.lista(), ["Va", "Te lo llevo mañana"], "se ve sin esperar a la página");
  assert.deepEqual(solicitud.avisos, ["Oferta actualizada", "se actualiza la página"]);
  solicitud.llegan([OFERTA, { ...MIA, message_offer: "Lo último que guardé" }]);
  assert.deepEqual(solicitud.lista(), ["Va", "Lo último que guardé"], "manda lo que trae el servidor");
});

for (const [precio, ilegible] of [["-50", false], ["", true]] as const) {
  test(`al editar, un precio «${precio || "50-"}» se rechaza igual que al ofertar`, async () => {
    const solicitud = await abrir(undefined, [MIA_CON_PRECIO]);
    await solicitud.tocar("Editar");
    solicitud.escribir("input", precio);
    const { ref } = solicitud.campo("input") as { ref: { current: object } };
    ref.current = { validity: { badInput: ilegible } };
    await solicitud.tocar("Guardar");
    assert.match(solicitud.alerta(), /Escribe un precio válido, desde \$0, o déjalo vacío\./);
    assert.deepEqual(solicitud.peticiones, []);
  });
}

test("cancelar la edición deja la oferta como estaba", async () => {
  const solicitud = await abrir(undefined, [MIA_CON_PRECIO]);
  await solicitud.tocar("Editar");
  solicitud.escribir("textarea", "otra cosa");
  await solicitud.tocar("Cancelar");
  assert.deepEqual(solicitud.lista(), ["Te lo llevo hoy"]);
  assert.deepEqual(solicitud.botones(), ["Editar", "Quitar"]);
  assert.deepEqual(solicitud.peticiones, []);
});

for (const [caso, fallos, aviso] of [
  ["se corta la red", CORTE, "No sabemos si tu oferta se guardó. Revisa tu conexión y vuelve a tocar «Guardar»."],
  ["la base no deja", rechazo("42501"), "Ya no puedes cambiar tu oferta en esta solicitud."],
  ["la oferta ya no existe", { request_responses: { status: 406, body: { code: "PGRST116", message: "0 rows" } } }, "Tu oferta ya no está en esta solicitud."],
  ["la base falla", rechazo("08006"), "No pudimos guardar tu oferta. Intenta de nuevo."],
] as const) {
  test(`al editar, si ${caso}, el aviso lo dice y lo escrito se queda`, async () => {
    const solicitud = await abrir(undefined, [MIA_CON_PRECIO]);
    await solicitud.tocar("Editar");
    solicitud.escribir("textarea", "Te lo llevo mañana");
    solicitud.fallar(fallos);
    await solicitud.tocar("Guardar");
    assert.equal(solicitud.alerta(), aviso);
    assert.equal(solicitud.campo("textarea").value, "Te lo llevo mañana");
    assert.deepEqual(solicitud.avisos, []);
  });
}

test("si la oferta que se editaba ya no viene, lo escrito sirve para hacer otra", async () => {
  const solicitud = await abrir(undefined, [OFERTA, MIA]);
  await solicitud.tocar("Editar");
  solicitud.escribir("textarea", "Te lo llevo mañana");
  solicitud.llegan([OFERTA]);
  await solicitud.tocar("Agregar mi Oferta");
  assert.equal(solicitud.campo("textarea").value, "Te lo llevo mañana");
  await solicitud.tocar("Enviar");
  assert.deepEqual(solicitud.peticiones.map(({ metodo }) => metodo), ["POST"]);
});

test("«Quitar» pregunta antes, y al confirmar la quita y deja ofertar otra vez", async () => {
  const solicitud = await abrir(undefined, [OFERTA, MIA]);
  assert.equal(solicitud.pregunta(), undefined);
  await solicitud.tocar("Quitar");
  assert.equal(solicitud.pregunta()?.titulo, "¿Quitar tu oferta?");
  assert.deepEqual(solicitud.peticiones, [], "tocar «Quitar» no borra nada");
  await solicitud.pregunta()?.onConfirmar();
  assert.deepEqual(escrituras(solicitud.peticiones), [{ metodo: "DELETE", id: "eq.o2", cuerpo: undefined }]);
  assert.equal(solicitud.pregunta(), undefined);
  assert.deepEqual(solicitud.lista(), ["Va"]);
  assert.deepEqual(solicitud.avisos, ["Oferta quitada", "se actualiza la página"]);
  assert.deepEqual(solicitud.botones(), ["Agregar mi Oferta"]);
});

test("en una ya cerrada, quitar la oferta es dejar de verla: lo dice antes y vuelve a la lista", async () => {
  const cerrada = await abrir(undefined, [MIA], undefined, false);
  await cerrada.tocar("Quitar");
  assert.equal(cerrada.pregunta()?.cuerpo, "Quien publicó la solicitud ya no la verá, y tú ya no podrás abrir esta solicitud.");
  await cerrada.pregunta()?.onConfirmar();
  // Actualizarla ahí diría que la solicitud no existe.
  assert.deepEqual(cerrada.avisos, ["Oferta quitada", "se va a /?feed=solicitudes"]);
  const abierta = await abrir(undefined, [MIA]);
  await abierta.tocar("Quitar");
  assert.equal(abierta.pregunta()?.cuerpo, "Quien publicó la solicitud ya no la verá.");
});

test("en una ya cerrada, si la oferta ya no estaba, también se vuelve a la lista", async () => {
  const solicitud = await abrir(undefined, [MIA], undefined, false);
  solicitud.contesta([]);
  await solicitud.tocar("Quitar");
  await solicitud.pregunta()?.onConfirmar();
  assert.deepEqual(solicitud.avisos, ["No encontramos tu oferta.", "se va a /?feed=solicitudes"]);
});

test("cerrar la pregunta de «Quitar» no quita nada", async () => {
  const solicitud = await abrir(undefined, [MIA]);
  await solicitud.tocar("Quitar");
  solicitud.pregunta()?.onOpenChange(false);
  assert.equal(solicitud.pregunta(), undefined);
  assert.deepEqual(solicitud.lista(), ["Te lo llevo hoy"]);
  assert.deepEqual(solicitud.peticiones, []);
});

test("una oferta recién enviada también se puede quitar", async () => {
  const solicitud = await abrir();
  await solicitud.ofertar("50");
  await solicitud.tocar("Quitar");
  await solicitud.pregunta()?.onConfirmar();
  assert.deepEqual(solicitud.lista(), ["Aún no hay ofertas. ¡Sé el primero!"]);
  assert.deepEqual(solicitud.botones(), ["Agregar mi Oferta"]);
});

test("si al quitar una recién enviada la base dice que ya no estaba, no se queda en la lista", async () => {
  const solicitud = await abrir();
  await solicitud.ofertar("50");
  solicitud.fallar(CORTE);
  await solicitud.tocar("Quitar");
  await solicitud.pregunta()?.onConfirmar();
  assert.deepEqual(solicitud.lista(), ["Te lo llevo hoy"], "todavía no se sabe si se quitó");
  solicitud.fallar({});
  solicitud.contesta([]);
  await solicitud.tocar("Quitar");
  await solicitud.pregunta()?.onConfirmar();
  solicitud.llegan([]);
  assert.deepEqual(solicitud.lista(), ["Aún no hay ofertas. ¡Sé el primero!"]);
  assert.deepEqual(solicitud.botones(), ["Agregar mi Oferta"]);
});

for (const [caso, preparar, avisos] of [
  ["se corta la red", (s: Solicitud) => s.fallar(CORTE), ["No sabemos si tu oferta se quitó. Revisa tu conexión y vuelve a intentarlo."]],
  ["la base falla", (s: Solicitud) => s.fallar(rechazo("08006")), ["No pudimos quitar tu oferta. Intenta de nuevo."]],
  ["la base no quitó ninguna", (s: Solicitud) => s.contesta([]), ["No encontramos tu oferta. Actualizamos la lista.", "se actualiza la página"]],
] as const) {
  test(`al quitar, si ${caso}, no dice que se quitó y la oferta sigue ahí`, async () => {
    const solicitud = await abrir(undefined, [MIA]);
    await solicitud.tocar("Quitar");
    preparar(solicitud);
    await solicitud.pregunta()?.onConfirmar();
    assert.deepEqual(solicitud.avisos, avisos);
    assert.equal(solicitud.pregunta(), undefined);
    assert.deepEqual(solicitud.lista(), ["Te lo llevo hoy"]);
  });
}

test("si quitar no contesta, a los 10 segundos se avisa y la pregunta se cierra", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const solicitud = await abrir(undefined, [MIA]);
  await solicitud.tocar("Quitar");
  solicitud.colgar();
  const quitando = solicitud.pregunta()?.onConfirmar();
  await asentar();
  assert.equal(solicitud.pregunta()?.pendiente, true);
  t.mock.timers.tick(10_000);
  await quitando;
  assert.equal(solicitud.pregunta(), undefined);
  assert.deepEqual(solicitud.avisos, ["No sabemos si tu oferta se quitó. Revisa tu conexión y vuelve a intentarlo."]);
});
