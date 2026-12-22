/**
 * Ofertar en una solicitud. La base solo guarda mensajes de hasta 1,000 caracteres
 * y precios desde 0. Lo demás lo rechazaba y el aviso decía «Intenta de nuevo»,
 * que nunca servía.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";

const OFERTA = { id: "o1", seller_id: "v2", message_offer: "Va", linked_product_id: null, created_at: null, profiles: { nombre: "Ana" } };

/** El formulario abierto, en la cuenta de quien vende. `codigo` es el error con que contesta la base. */
async function abrir(codigo?: string, responses: object[] = []) {
  const avisos: string[] = [];
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "v1" },
    tablas: { request_responses: [{ ...OFERTA, id: "o2", seller_id: "v1", price_offer: null }] },
    errores: codigo ? { request_responses: { status: 400, body: { code: codigo, message: "rechazada" } } } : {},
  });
  const pintor = pintorDeCliente();
  const { OffersList } = await cargarReal<{ OffersList: (props: object) => unknown }>("components/solicitudes/offers-list.tsx", {
    stubs: {
      react: pintor.react,
      sonner: { toast: { success: (texto: string) => avisos.push(texto) } },
      "next/navigation": { useRouter: () => ({ refresh: () => avisos.push("se actualiza la página") }) },
      "@/lib/supabase/client": { createClient: () => cliente },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils"] },
  });
  const pintado = pintor.montar(OffersList, {
    requestId: "s1", responses, isOwner: false, isOpen: true, userHasOffer: false, userId: "v1",
  });
  await pintado.tocar("Agregar mi Oferta");
  const campo = (tipo: "input" | "textarea") => {
    const [elemento] = buscarElementos(pintado.arbol(), tipo);
    assert.ok(elemento?.props, `el formulario tiene ${tipo}`);
    return elemento.props;
  };
  const escribir = (tipo: "input" | "textarea", value: string) => (campo(tipo).onChange as (evento: object) => void)({ target: { value } });
  return {
    campo,
    leer: () => textoDe(pintado.arbol()),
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

test("si no se guardó, no dice que se envió", async () => {
  assert.deepEqual((await (await abrir("08006")).ofertar("50")).avisos, []);
});

for (const [codigo, aviso] of [
  ["23514", /Revisa tu oferta: el mensaje admite hasta 1,000 caracteres y el precio no puede ser negativo\./],
  // Una cuenta suspendida recibe lo mismo en una solicitud abierta: el aviso no dice que se cerró.
  ["42501", /No puedes ofertar en esta solicitud\./],
  ["23505", /Ya enviaste una oferta para esta solicitud/],
  ["08006", /Error al enviar la oferta\. Intenta de nuevo\./],
] as const) {
  test(`si la base contesta ${codigo}, el aviso lo explica`, async () => {
    assert.match((await (await abrir(codigo)).ofertar("50")).texto, aviso);
  });
}
