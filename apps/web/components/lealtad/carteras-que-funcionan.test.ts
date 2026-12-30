/**
 * La tarjeta de lealtad solo nombra las carteras donde de verdad se puede guardar. Decía «Apple Wallet» a todo el mundo,
 * también en Android, y debajo que eso apenas venía.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";
import { TarjetaLealtad } from "./tarjeta-lealtad";

type Carteras = { apple: boolean; google: boolean };
const NINGUNA: Carteras = { apple: false, google: false };
const LAS_DOS: Carteras = { apple: true, google: true };

test("la tarjeta de quien compra no nombra ninguna cartera", () => {
  const props = { negocio: "Café Ñandú", nombre: "Club", premio: "Un café", metaSellos: 5, sellos: 2, color: "#1F5C4E", plantilla: "clasica" };
  assert.doesNotMatch(renderToStaticMarkup(createElement(TarjetaLealtad, props)), /Wallet/);
  assert.match(renderToStaticMarkup(createElement(TarjetaLealtad, { ...props, estilo: "google" })), /Google Wallet/);
});

/** Lo que lee quien todavía no tiene programa. */
async function sinPrograma(carteras: Carteras): Promise<string> {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "10000000-0000-4000-8000-000000000001" },
    rpc: { loyalty_resumen_negocio: () => ({ status: 200, body: { program: null } }) },
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<{ type: (props: object) => unknown }> }>("app/seller/lealtad/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/wallet/config": { disponibilidadWallet: () => carteras },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/lealtad/datos"] },
  });
  return textoDe((await Pagina()).type({})).replace(/\s+/g, " ");
}

test("al ofrecer el programa se dice dónde queda la tarjeta hoy", async () => {
  assert.match(await sinPrograma(NINGUNA), /La tarjeta queda en su cuenta de VICINO\./);
  assert.doesNotMatch(await sinPrograma(NINGUNA), /Wallet/);
  assert.match(await sinPrograma({ apple: false, google: true }), /La tarjeta se guarda en Google Wallet\./);
  assert.match(await sinPrograma(LAS_DOS), /La tarjeta se guarda en Apple Wallet o Google Wallet\./);
});

/** La vista previa de quien vende: las pestañas que hay y la cartera que imita la tarjeta. */
async function vistaPrevia(carteras: Carteras) {
  const pintor = pintorDeCliente();
  const Tarjeta = () => null;
  const { ProgramaForm } = await cargarReal<{ ProgramaForm: (props: object) => unknown }>("app/seller/lealtad/editar/programa-form.tsx", {
    stubs: { react: pintor.react, "@/components/lealtad/tarjeta-lealtad": { TarjetaLealtad: Tarjeta } },
    aislarEntrada: { reales: ["@vicino/shared"] },
  });
  const pantalla = pintor.montar(ProgramaForm, { negocio: "Tienda", inicial: null, carteras });
  return {
    pestanas: () => buscarPorProp(pantalla.arbol(), "role", "tab").map(({ children }) => textoDe(children)),
    imita: () => buscarElementos(pantalla.arbol(), Tarjeta)[0]?.props?.estilo,
    tocar: pantalla.tocar,
  };
}

test("la vista previa ofrece elegir cartera solo si hay dos", async () => {
  const sin = await vistaPrevia(NINGUNA);
  assert.deepEqual([sin.pestanas(), sin.imita()], [[], undefined]);
  const una = await vistaPrevia({ apple: false, google: true });
  assert.deepEqual([una.pestanas(), una.imita()], [[], "google"]);
  const dos = await vistaPrevia(LAS_DOS);
  assert.deepEqual([dos.pestanas(), dos.imita()], [["Apple Wallet", "Google Wallet"], "apple"]);
  await dos.tocar("Google Wallet");
  assert.equal(dos.imita(), "google");
});
