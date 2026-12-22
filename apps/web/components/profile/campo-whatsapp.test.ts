/**
 * La lista de países de WhatsApp no repinta «Editar perfil».
 *
 * Los nombres y su orden los da Intl, y el servidor y el teléfono pueden traer
 * versiones distintas. Al hidratar, React daba el error 418 y tiraba el HTML del
 * servidor para pintarlo todo otra vez.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

type Props = { inicial: string; activo: boolean };

test("cada país puede llamarse distinto en el servidor y en el teléfono", async () => {
  const pintor = pintorDeCliente();
  const { CampoWhatsApp } = await cargarReal<{ CampoWhatsApp: (props: Props) => unknown }>("components/profile/campo-whatsapp.tsx", {
    stubs: { react: pintor.react },
  });
  const pantalla = pintor.montar(CampoWhatsApp, { inicial: "522221234567", activo: true });
  const paises = buscarElementos(pantalla.arbol(), "option");
  assert.ok(paises.length > 200, `solo salieron ${paises.length} países`);
  assert.equal(paises.filter(({ props }) => props?.suppressHydrationWarning !== true).length, 0);
});
