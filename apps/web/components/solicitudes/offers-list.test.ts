/**
 * Ofertar en una solicitud. La base solo guarda mensajes de hasta 1,000 caracteres
 * y precios desde 0. Lo demás lo rechazaba y el aviso decía «Intenta de nuevo»,
 * que nunca servía.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../lib/pruebas/supabase-falso";

const OFERTA = { id: "o1", seller_id: "v2", message_offer: "Va", linked_product_id: null, created_at: null, profiles: { nombre: "Ana" } };
type Oferta = typeof OFERTA & { price_offer?: number | null };
const DE_LUIS = { ...OFERTA, id: "o3", seller_id: "v3", message_offer: "Yo tengo uno" };
/** La propia, como la devuelve la base al guardarla. */
const MIA = { ...OFERTA, id: "o2", seller_id: "v1", message_offer: "Te lo llevo hoy", price_offer: null };

type Fallos = Record<string, RespuestaFalsa>;
const rechazo = (code: string): Fallos => ({ request_responses: { status: 400, body: { code, message: "rechazada" } } });
/** La oferta sale y se corta la red. supabase-js no lanza: contesta un error sin código. */
const CORTE: Fallos = { get request_responses(): never { throw new TypeError("Failed to fetch"); } };

/** El formulario abierto, en la cuenta de quien vende. `codigo` es el error con que contesta la base. */
async function abrir(codigo?: string, responses: Oferta[] = [], getUser?: () => Promise<unknown>) {
  const avisos: string[] = [];
  let enServidor = responses;
  let fallos: Fallos = codigo ? rechazo(codigo) : {};
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "v1" },
    tablas: { request_responses: [MIA] },
    get errores() { return fallos; },
  });
  const pintor = pintorDeCliente();
  const { OffersList } = await cargarReal<{ OffersList: (props: object) => unknown }>("components/solicitudes/offers-list.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { success: (texto: string) => avisos.push(texto), info: (texto: string) => avisos.push(texto) } },
      "next/navigation": { useRouter: () => ({ refresh: () => avisos.push("se actualiza la página") }) },
      "@/lib/supabase/client": { createClient: () => (getUser ? { ...cliente, auth: { getUser } } : cliente) },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils"] },
  });
  // Al actualizar la página cambian las props y el componente conserva su estado.
  const pintado = pintor.montar(() => OffersList({
    requestId: "s1", responses: enServidor, isOwner: false, isOpen: true, userId: "v1",
    userHasOffer: enServidor.some(({ seller_id }) => seller_id === "v1"),
  }), null);
  await pintado.tocar("Agregar mi Oferta");
  const campo = (tipo: "input" | "textarea") => {
    const [elemento] = buscarElementos(pintado.arbol(), tipo);
    assert.ok(elemento?.props, `el formulario tiene ${tipo}`);
    return elemento.props;
  };
  const escribir = (tipo: "input" | "textarea", value: string) => (campo(tipo).onChange as (evento: object) => void)({ target: { value } });
  return {
    campo,
    escribir,
    leer: () => textoDe(pintado.arbol()),
    cancelar: () => {
      const boton = buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b).trim() === "Cancelar");
      assert.ok(boton?.props, "el formulario tiene Cancelar");
      return boton.props;
    },
    /** El mensaje de cada oferta de la lista, en orden. */
    lista: () => buscarElementos(pintado.arbol(), "p").map(textoDe),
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
  assert.deepEqual(botones, [], "solo se puede hacer una oferta por solicitud");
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
