/**
 * «Antes de empezar»: aceptar los documentos.
 *
 * Quien no puede aceptar no entra a VICINO. Varios motivos piden recargar, y dentro de
 * la app esta pantalla no tenía con qué.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION } from "../../../lib/sin-lanzar";

type Pantalla = (props: Record<string, unknown>) => unknown;

async function aceptar(confirmar: () => Promise<unknown>) {
  const pintor = pintorDeCliente();
  const salidas: string[] = [];
  let recargas = 0;
  const { ConfirmacionCuenta } = await cargarReal<{ ConfirmacionCuenta: Pantalla }>("app/(auth)/confirmar-cuenta/confirmacion-cuenta.tsx", {
    stubs: {
      react: pintor.react,
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ replace: (ruta: string) => salidas.push(ruta), refresh: () => undefined }) },
      "@/app/actions/legal": { confirmarDocumentosCuenta: confirmar },
    },
    globales: { window: { location: { reload: () => { recargas += 1; } } } },
  });
  const pantalla = pintor.montar(ConfirmacionCuenta, { userId: "u1", destino: "/buscar", terminosVersion: "1", avisoVersion: "1" });
  for (const casilla of [0, 1]) {
    const campo = buscarElementos(pantalla.arbol(), "input")[casilla];
    (campo?.props?.onChange as (evento: object) => void)({ target: { checked: true } });
  }
  const [formulario] = buscarElementos(pantalla.arbol(), "form");
  await (formulario?.props?.onSubmit as (evento: object) => Promise<void>)({ preventDefault: () => undefined });
  // El botón es un componente aparte: se le pide lo que pinta con lo que le pasó la pantalla.
  const extras = [pantalla.arbol()].flatMap((arbol) => (buscarElementos(arbol, "form")[0]?.props?.children as unknown[]) ?? [])
    .filter((hijo): hijo is { type: Pantalla; props: Record<string, unknown> } => typeof (hijo as { type?: unknown } | null)?.type === "function")
    .map((hijo) => hijo.type(hijo.props));
  const boton = buscarElementos(extras, "button")[0];
  return {
    salidas,
    aviso: buscarPorProp(pantalla.arbol(), "role", "alert").map((props) => textoDe(props.children)).join(" "),
    boton: boton ? textoDe(boton) : null,
    recargar: () => { (boton?.props?.onClick as () => void)(); return recargas; },
  };
}

for (const motivo of [
  "Los documentos cambiaron. Recarga y revisa las versiones actuales.",
  "La cuenta cambió. Recarga antes de continuar.",
  "No encontramos tu perfil. Recarga la página para continuar.",
]) {
  test(`«${motivo}» trae el botón para hacerlo`, async () => {
    const pantalla = await aceptar(async () => ({ error: motivo }));
    assert.equal(pantalla.aviso, motivo);
    assert.equal(pantalla.boton, "Actualizar");
    assert.equal(pantalla.recargar(), 1);
    assert.deepEqual(pantalla.salidas, []);
  });
}

test("si la página es de una versión anterior no dice que se puede reintentar: ofrece actualizar", async () => {
  const pantalla = await aceptar(() =>
    Promise.reject(Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" })));
  assert.equal(pantalla.aviso, MENSAJE_OTRA_VERSION);
  assert.equal(pantalla.boton, "Actualizar");
});

test("si se pierde la respuesta, dice que se puede reintentar y no pide recargar", async () => {
  const pantalla = await aceptar(() => Promise.reject(new TypeError("Failed to fetch")));
  assert.equal(pantalla.aviso, "No pudimos comprobar si se guardó. Puedes reintentar: tu confirmación no se duplicará.");
  assert.equal(pantalla.boton, null);
});

test("si se guardó, sigue a donde iba", async () => {
  const pantalla = await aceptar(async () => ({ success: true }));
  assert.deepEqual(pantalla.salidas, ["/buscar"]);
  assert.equal(pantalla.aviso, "");
});
