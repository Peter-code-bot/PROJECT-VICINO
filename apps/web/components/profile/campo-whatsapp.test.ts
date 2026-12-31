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
import { pintorConHijos, pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const CAMPO = "components/profile/campo-whatsapp.tsx";
type Props = { inicial: string; guardado: string; activo: boolean };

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
      return renderToString(createElement(CampoWhatsApp, { inicial, guardado: inicial, activo: true }));
    };
    assert.equal(await pintar(Intl), await pintar(otroIntl));
  });
}

test("hasta que carga la página no se puede escribir un número que no se guardaría", async () => {
  // Lo que se guarda va en un campo oculto que solo cambia React.
  const { CampoWhatsApp } = await cargarReal<{ CampoWhatsApp: ComponentType<Props> }>(CAMPO);
  const html = renderToString(createElement(CampoWhatsApp, { inicial: "522221234567", guardado: "522221234567", activo: true }));
  for (const campo of ["select", "input"]) assert.match(html, new RegExp(`<${campo}[^>]* disabled=""`), campo);

  const pintor = pintorDeCliente();
  const { CampoWhatsApp: Montado } = await cargarReal<{ CampoWhatsApp: (props: Props) => unknown }>(CAMPO, {
    stubs: { react: { ...pintor.react, useSyncExternalStore: (_: unknown, enElNavegador: () => unknown) => enElNavegador() } },
  });
  const arbol = pintor.montar(Montado, { inicial: "522221234567", guardado: "522221234567", activo: true }).arbol();
  assert.deepEqual(["select", "input"].map((campo) => buscarElementos(arbol, campo)[0]?.props?.disabled), [false, false]);
});

test("al montar sale la lista completa y sigue elegido el mismo país", async () => {
  const pintor = pintorDeCliente();
  const { CampoWhatsApp } = await cargarReal<{ CampoWhatsApp: (props: Props) => unknown }>(CAMPO, {
    stubs: { react: { ...pintor.react, useSyncExternalStore: (_: unknown, enElNavegador: () => unknown) => enElNavegador() } },
  });
  const lista = buscarElementos(pintor.montar(CampoWhatsApp, { inicial: "522221234567", guardado: "522221234567", activo: true }).arbol(), "select")[0]!;
  assert.equal(lista.props?.value, "MX");
  const paises = buscarElementos(lista, "option").length;
  assert.ok(paises > 200, `solo salieron ${paises} países`);
});

/** Monta el campo y devuelve cómo escribir en él: contesta lo que se guardaría y su error. */
async function escribirEn(inicial: string) {
  const pintor = pintorDeCliente();
  const { CampoWhatsApp } = await cargarReal<{ CampoWhatsApp: (props: object) => unknown }>(CAMPO, {
    stubs: { react: { ...pintor.react, useSyncExternalStore: (_: unknown, enElNavegador: () => unknown) => enElNavegador() } },
  });
  const avisos: Array<[string, string]> = [];
  const campo = pintor.montar(CampoWhatsApp, { inicial, guardado: inicial, activo: true, onDraftChange: (valor: string, error: string) => { avisos.push([valor, error]); } });
  return (texto: string) => {
    let delNavegador = "";
    const input = { value: texto, selectionStart: null, setCustomValidity: (mensaje: string) => { delNavegador = mensaje; } };
    const { onChange } = buscarElementos(campo.arbol(), "input").find((elemento) => elemento.props?.type === "tel")!.props as { onChange: (e: object) => void };
    onChange({ currentTarget: input });
    const ultimo = avisos.at(-1)!;
    assert.equal(delNavegador, ultimo[1], "el navegador y la pantalla dicen lo mismo");
    return ultimo;
  };
}

const NO_EXISTE = "Ese número de México no existe. Revísalo.";

test("un número de México que no existe avisa, y uno de verdad no", async () => {
  const escribir = await escribirEn("");
  for (const numero of ["0000000000", "1111111111"]) assert.deepEqual(escribir(numero), [`52${numero}`, NO_EXISTE]);
  // Puebla, las dos ladas de la Ciudad de México, Guadalajara, Monterrey, Tehuacán y Querétaro (la nueva).
  for (const numero of ["2221234567", "5512345678", "5612345678", "3312345678", "8112345678", "2381234567", "4461234567"]) {
    assert.deepEqual(escribir(numero), [`52${numero}`, ""]);
  }
  assert.equal(escribir("222123")[1], "Escribe los 10 dígitos del número de México.");
});

test("un número de México pegado como lo enseña WhatsApp, con un 1 después del 52, se toma sin ese 1", async () => {
  for (const pegado of ["+52 1 222 123 4567", "5212221234567", "wa.me/5212221234567", "https://wa.me/5212221234567"]) {
    assert.deepEqual((await escribirEn(""))(pegado), ["522221234567", ""], pegado);
  }
  const conEl1 = await escribirEn("5212221234567");
  assert.deepEqual(conEl1("2221234567"), ["5212221234567", ""], "el que ya estaba guardado así no se cambia");
});

test("escrito a mano con ese 1, también se toma sin él, y el de Estados Unidos conserva el suyo", async () => {
  // Dígito por dígito, con lo que el campo va enseñando entre uno y otro.
  const pintor = pintorDeCliente();
  const { CampoWhatsApp } = await cargarReal<{ CampoWhatsApp: (props: object) => unknown }>(CAMPO, {
    stubs: { react: { ...pintor.react, useSyncExternalStore: (_: unknown, enElNavegador: () => unknown) => enElNavegador() } },
  });
  let ultimo: [string, string] = ["", ""];
  const campo = pintor.montar(CampoWhatsApp, { inicial: "", guardado: "", activo: true, onDraftChange: (valor: string, error: string) => { ultimo = [valor, error]; } });
  const caja = () => buscarElementos(campo.arbol(), "input").find((elemento) => elemento.props?.type === "tel")!.props as { value: string; onChange: (e: object) => void };
  for (const digito of "5212221234567") {
    const { value, onChange } = caja();
    onChange({ currentTarget: { value: value + digito, selectionStart: null, setCustomValidity: () => {} } });
  }
  assert.deepEqual([caja().value, ...ultimo], ["222 123 4567", "522221234567", ""]);

  const lista = buscarElementos(campo.arbol(), "select")[0]!.props as { onChange: (e: object) => void };
  lista.onChange({ currentTarget: { value: "US" } });
  caja().onChange({ currentTarget: { value: "12125551234", selectionStart: null, setCustomValidity: () => {} } });
  assert.deepEqual(ultimo, ["12125551234", ""]);
});

test("un número de otro país se sigue mirando solo por su largo", async () => {
  const escribir = await escribirEn("");
  assert.deepEqual(escribir("+34 612 345 678"), ["34612345678", ""]);
});

test("una lada que no existe avisa, y la de otro país escrita sin el + se reconoce", async () => {
  const sinLada = "No reconocemos esa lada. Revísala.";
  const nuevo = await escribirEn("");
  assert.deepEqual(nuevo("+999 123 456 780"), ["999123456780", sinLada]);
  assert.deepEqual(nuevo("+34 612 345 678"), ["34612345678", ""]);

  const guardado = await escribirEn("999123456789");
  assert.deepEqual(guardado("999123456780"), ["999123456780", sinLada]);
  assert.deepEqual(guardado("14155552671"), ["14155552671", ""]);
  assert.deepEqual(guardado("999123456789"), ["999123456789", ""], "el que ya estaba guardado no se marca");
});

test("el número que ya estaba guardado ni se marca ni se cambia", async () => {
  const escribir = await escribirEn("520000000000");
  assert.equal(escribir("0000000001")[1], NO_EXISTE);
  assert.deepEqual(escribir("0000000000"), ["520000000000", ""]);
  assert.deepEqual(escribir(""), ["", ""]);
});

test("al volver al campo con un número que no sirve, el aviso sale otra vez si se escribe el mismo", async () => {
  const pintor = pintorConHijos();
  const react = { ...pintor.react, useSyncExternalStore: (_: unknown, enElNavegador: () => unknown) => enElNavegador() };
  const campo = await cargarReal<object>(CAMPO, { stubs: { react } });
  const { ProfileFieldEditor } = await cargarReal<{ ProfileFieldEditor: (props: object) => unknown }>("app/(marketplace)/perfil/editar/profile-field-editor.tsx", {
    stubs: { react, "@/components/profile/campo-whatsapp": campo },
  });
  for (const saved of ["", "522221234567"]) {
    // Lo escrito antes sigue en `value`: el campo se vuelve a montar con eso.
    const props = {
      field: "whatsapp_numero", value: "520000000000", saved, pending: false, error: NO_EXISTE as string | undefined,
      onChange: (value: string, error?: string) => { Object.assign(props, { value, error: error || undefined }); }, onSubmit: () => {},
    };
    const editor = pintor.montar(ProfileFieldEditor, props);
    const escribir = (texto: string) => {
      const { onChange } = buscarElementos(editor.arbol(), "input").find((elemento) => elemento.props?.type === "tel")!.props as { onChange: (e: object) => void };
      onChange({ currentTarget: { value: texto, selectionStart: null, setCustomValidity: () => {} } });
      return textoDe(editor.arbol()).includes(NO_EXISTE);
    };
    assert.equal(escribir("2221234560"), false);
    assert.equal(escribir("0000000000"), true, `guardado: «${saved}»`);
    pintor.salir();
  }
});
