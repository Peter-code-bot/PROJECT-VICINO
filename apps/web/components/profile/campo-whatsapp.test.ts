/**
 * La lista de países de WhatsApp no repinta «Editar perfil».
 *
 * Los nombres y su orden los da Intl, y el servidor y el teléfono pueden traer
 * versiones distintas. Si el primer pintado no sale igual en los dos, React da el
 * error 418 y tira el HTML del servidor para pintarlo todo otra vez.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToString } from "react-dom/server";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const CAMPO = "components/profile/campo-whatsapp.tsx";
type Props = { inicial: string; activo: boolean };

/** El Intl de siempre, pero a Alemania la llama de otro modo: esa fila se va al final y corre a las demás. */
class OtrosNombres extends Intl.DisplayNames {
  override of(pais: string) {
    return pais === "DE" ? "Zona alemana" : super.of(pais);
  }
}
const otroIntl = Object.create(Intl, { DisplayNames: { value: OtrosNombres } }) as typeof Intl;

for (const [caso, inicial] of [["de México", "522221234567"], ["de otro país", "34612345678"], ["sin país", "999123456789"]] as const) {
  test(`el primer pintado es igual aunque servidor y teléfono ordenen distinto los países: número ${caso}`, async () => {
    const pintar = async (suIntl: typeof Intl) => {
      const { CampoWhatsApp } = await cargarReal<{ CampoWhatsApp: ComponentType<Props> }>(CAMPO, { globales: { Intl: suIntl } });
      // renderToString pinta lo mismo que React espera encontrar al hidratar.
      return renderToString(createElement(CampoWhatsApp, { inicial, activo: true }));
    };
    assert.equal(await pintar(Intl), await pintar(otroIntl));
  });
}

test("hasta que carga la página no se puede escribir un número que no se guardaría", async () => {
  // Lo que se guarda va en un campo oculto que solo cambia React.
  const { CampoWhatsApp } = await cargarReal<{ CampoWhatsApp: ComponentType<Props> }>(CAMPO);
  const html = renderToString(createElement(CampoWhatsApp, { inicial: "522221234567", activo: true }));
  for (const campo of ["select", "input"]) assert.match(html, new RegExp(`<${campo}[^>]* disabled=""`), campo);

  const pintor = pintorDeCliente();
  const { CampoWhatsApp: Montado } = await cargarReal<{ CampoWhatsApp: (props: Props) => unknown }>(CAMPO, {
    stubs: { react: { ...pintor.react, useSyncExternalStore: (_: unknown, enElNavegador: () => unknown) => enElNavegador() } },
  });
  const arbol = pintor.montar(Montado, { inicial: "522221234567", activo: true }).arbol();
  assert.deepEqual(["select", "input"].map((campo) => buscarElementos(arbol, campo)[0]?.props?.disabled), [false, false]);
});

test("al montar sale la lista completa y sigue elegido el mismo país", async () => {
  const pintor = pintorDeCliente();
  const { CampoWhatsApp } = await cargarReal<{ CampoWhatsApp: (props: Props) => unknown }>(CAMPO, {
    stubs: { react: { ...pintor.react, useSyncExternalStore: (_: unknown, enElNavegador: () => unknown) => enElNavegador() } },
  });
  const lista = buscarElementos(pintor.montar(CampoWhatsApp, { inicial: "522221234567", activo: true }).arbol(), "select")[0]!;
  assert.equal(lista.props?.value, "MX");
  const paises = buscarElementos(lista, "option").length;
  assert.ok(paises > 200, `solo salieron ${paises} países`);
});
