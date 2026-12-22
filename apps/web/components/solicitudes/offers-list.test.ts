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

/** El formulario abierto, en la cuenta de quien vende. `codigo` es el error con que contesta la base. */
async function abrir(codigo?: string) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "v1" },
    tablas: { request_responses: [] },
    errores: codigo ? { request_responses: { status: 400, body: { code: codigo, message: "rechazada" } } } : {},
  });
  const pintor = pintorDeCliente();
  const { OffersList } = await cargarReal<{ OffersList: (props: object) => unknown }>("components/solicitudes/offers-list.tsx", {
    stubs: { react: pintor.react, "@/lib/supabase/client": { createClient: () => cliente } },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils"] },
  });
  const pintado = pintor.montar(OffersList, {
    requestId: "s1", responses: [], isOwner: false, isOpen: true, userHasOffer: false, userId: "v1",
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
    ofertar: async (precio: string) => {
      escribir("textarea", "Te lo llevo hoy");
      escribir("input", precio);
      await pintado.tocar("Enviar");
      return {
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

for (const [precio, guardado] of [["", null], ["0", 0], ["120.50", 120.5]] as const) {
  test(`una oferta con precio «${precio}» se envía como siempre`, async () => {
    assert.deepEqual((await (await abrir()).ofertar(precio)).enviadas, [guardado]);
  });
}

for (const [codigo, aviso] of [
  ["23514", /Revisa tu oferta: el mensaje admite hasta 1,000 caracteres y el precio no puede ser negativo\./],
  ["42501", /Ya no se puede ofertar en esta solicitud\./],
  ["23505", /Ya enviaste una oferta para esta solicitud/],
  ["08006", /Error al enviar la oferta\. Intenta de nuevo\./],
] as const) {
  test(`si la base contesta ${codigo}, el aviso lo explica`, async () => {
    assert.match((await (await abrir(codigo)).ofertar("50")).texto, aviso);
  });
}
