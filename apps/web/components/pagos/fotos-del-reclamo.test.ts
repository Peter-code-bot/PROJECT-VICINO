/**
 * Las fotos de un reclamo se eligen con un boton de la app, que dice cuantas van y se apaga al llegar al tope. El
 * campo del navegador sigue ahi, sin verse y fuera del teclado, solo para abrir las fotos del telefono.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

type Componente = (props: object) => unknown;
interface Elemento { type?: Componente; props?: Record<string, unknown> }

const NO_VALIDAS = "Las fotos no son válidas (máximo 3).";
const foto = (name: string, cambios: object = {}) => ({ name, type: "image/jpeg", size: 10, ...cambios });

/** El formulario de «Reportar un problema», ya abierto. */
async function abrirFormulario() {
  const pintor = pintorDeCliente();
  const { ReclamoOrden } = await cargarReal<{ ReclamoOrden: Componente }>("components/pagos/reclamo-orden.tsx", {
    stubs: {
      react: { ...pintor.react, useMemo: (crear: () => unknown) => crear() },
      "@/lib/supabase/client": { createClient: () => ({}) },
    },
    aislarEntrada: { reales: ["@/lib/pagos/errores", "@/lib/pagos/tipos", "@/lib/utils"] },
  });
  const tarjeta = ReclamoOrden({ ordenId: "o1", reclamo: null, chatId: "c1", userId: "u1", puedeAbrir: true }) as Elemento;
  const formulario = (tarjeta.props?.children as Elemento[]).find((hijo) => hijo?.type?.name === "AbrirReclamo");
  const pantalla = pintor.montar(formulario?.type as Componente, formulario?.props as object);
  await pantalla.tocar("Reportar un problema");
  const campo = () => buscarPorProp(pantalla.arbol(), "type", "file")[0] as Record<string, unknown>;
  const boton = () => buscarElementos(pantalla.arbol(), "button").find((uno) => /fotos/i.test(textoDe(uno)))?.props;
  return {
    campo, boton,
    tocar: pantalla.tocar,
    /** Lo que se lee en el boton y si se puede tocar. */
    dice: () => [textoDe({ props: boton() }), boton()?.disabled === true ? "apagado" : "listo"],
    elegir: (...fotos: object[]) => (campo().onChange as (evento: object) => void)({ target: { files: fotos } }),
    aviso: () => textoDe({ props: buscarPorProp(pantalla.arbol(), "role", "alert")[0] }),
  };
}

test("el botón de la app abre las fotos del teléfono y se toca bien con el dedo", async () => {
  const { boton, campo, tocar } = await abrirFormulario();
  const abre = espia();
  // React deja aqui el campo del navegador al ponerlo en la pantalla.
  (campo().ref as { current: object }).current = { click: abre, value: "" };
  await tocar("Elegir fotos (0 de 3)");
  assert.equal(abre.llamadas.length, 1);
  assert.equal(boton()?.type, "button", "no manda el formulario");
  const alto = Number(/(?:^| )min-h-(\d+)(?: |$)/.exec(String(boton()?.className))?.[1]) * 4;
  assert.ok(alto >= 44, `mide ${alto} px`);
});

test("el campo del navegador no se ve ni se alcanza con el teclado", async () => {
  const { campo } = await abrirFormulario();
  const { className, tabIndex, accept, multiple } = campo();
  assert.match(String(className), /(?:^| )sr-only(?: |$)/);
  assert.equal(tabIndex, -1);
  assert.equal(campo()["aria-hidden"], "true");
  assert.deepEqual({ accept, multiple }, { accept: "image/*", multiple: true });
});

test("el botón dice cuántas fotos van y se apaga con tres", async () => {
  const { dice, elegir, tocar, aviso } = await abrirFormulario();
  assert.deepEqual(dice(), ["Elegir fotos (0 de 3)", "listo"]);
  elegir(foto("asa.jpg"), foto("caja.jpg"));
  assert.deepEqual(dice(), ["Elegir fotos (2 de 3)", "listo"]);
  // Lo que no es una foto no cuenta.
  elegir(foto("nota.pdf", { type: "application/pdf" }));
  assert.deepEqual([...dice(), aviso()], ["Elegir fotos (2 de 3)", "listo", NO_VALIDAS]);
  elegir(foto("base.jpg"));
  assert.deepEqual([...dice(), aviso()], ["Elegir fotos (3 de 3)", "apagado", ""]);
  await tocar("Quitar");
  assert.deepEqual(dice(), ["Elegir fotos (2 de 3)", "listo"]);
});
