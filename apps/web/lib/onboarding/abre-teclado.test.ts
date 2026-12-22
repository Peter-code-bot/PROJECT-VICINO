import assert from "node:assert/strict";
import test from "node:test";
import { abreTeclado, type ElementoEnfocado } from "./abre-teclado";

interface Opciones {
  type?: string;
  readOnly?: boolean;
  inputMode?: string;
  isContentEditable?: boolean;
  /** Simula `:disabled`, propio o heredado de un `<fieldset disabled>`. */
  disabled?: boolean;
}

function elemento(localName: string, { disabled = false, ...propiedades }: Opciones = {}): ElementoEnfocado {
  return { localName, ...propiedades, matches: (selector) => selector === ":disabled" && disabled };
}

const TIPOS_CON_TECLADO = ["text", "email", "number", "search", "tel", "url", "password"];
const TIPOS_SIN_TECLADO = [
  "radio", "checkbox", "button", "submit", "reset", "image", "range", "color", "file", "hidden",
  "date", "time", "datetime-local", "month", "week",
];

test("las dos listas reparten los 22 tipos de input de HTML, sin repetir ninguno", () => {
  // Un tipo nuevo en la prueba tiene que caer en una de las dos listas.
  const todos = [...TIPOS_CON_TECLADO, ...TIPOS_SIN_TECLADO];
  assert.equal(new Set(todos).size, todos.length, "ninguno repetido");
  assert.deepEqual([...todos].sort(), [
    "button", "checkbox", "color", "date", "datetime-local", "email", "file", "hidden", "image", "month", "number",
    "password", "radio", "range", "reset", "search", "submit", "tel", "text", "time", "url", "week",
  ]);
});

test("un input sin atributo type es de texto y abre teclado", () => {
  assert.equal(abreTeclado(elemento("input")), true, "type ausente");
  assert.equal(abreTeclado(elemento("input", { type: "" })), true, "type vacío");
  assert.equal(abreTeclado(elemento("input", { type: "text" })), true, "type text");
});

test("el type se compara sin distinguir mayúsculas", () => {
  assert.equal(abreTeclado(elemento("input", { type: "TEXT" })), true);
  assert.equal(abreTeclado(elemento("input", { type: "Email" })), true);
});

test("cada tipo de input con teclado lo abre", () => {
  for (const type of TIPOS_CON_TECLADO) assert.equal(abreTeclado(elemento("input", { type })), true, type);
});

test("radios, casillas, botones, selectores de fecha y demás inputs no abren teclado", () => {
  for (const type of TIPOS_SIN_TECLADO) assert.equal(abreTeclado(elemento("input", { type })), false, type);
});

test("un textarea abre teclado salvo si es de solo lectura o está deshabilitado", () => {
  assert.equal(abreTeclado(elemento("textarea")), true, "normal");
  assert.equal(abreTeclado(elemento("textarea", { readOnly: true })), false, "readOnly");
  assert.equal(abreTeclado(elemento("textarea", { disabled: true })), false, "disabled");
});

test("un input de texto de solo lectura o deshabilitado no abre teclado", () => {
  assert.equal(abreTeclado(elemento("input", { type: "text", readOnly: true })), false, "readOnly");
  assert.equal(abreTeclado(elemento("input", { type: "text", disabled: true })), false, "disabled");
});

test("un <fieldset disabled> deshabilita sus campos aunque ellos no tengan el atributo", () => {
  // El onboarding deshabilita el fieldset mientras guarda (completar-perfil.tsx, onboarding-options.tsx).
  assert.equal(abreTeclado(elemento("input", { type: "email", disabled: true })), false, "input");
  assert.equal(abreTeclado(elemento("textarea", { disabled: true })), false, "textarea");
});

test("inputmode=none no abre teclado en input, textarea ni contenteditable", () => {
  assert.equal(abreTeclado(elemento("input", { type: "text", inputMode: "none" })), false, "input");
  assert.equal(abreTeclado(elemento("input", { type: "text", inputMode: "NONE" })), false, "input en mayúsculas");
  assert.equal(abreTeclado(elemento("textarea", { inputMode: "none" })), false, "textarea");
  assert.equal(abreTeclado(elemento("div", { isContentEditable: true, inputMode: "none" })), false, "contenteditable");
});

test("otro inputmode conserva el teclado", () => {
  assert.equal(abreTeclado(elemento("input", { type: "text", inputMode: "numeric" })), true, "numeric");
  assert.equal(abreTeclado(elemento("textarea", { inputMode: "" })), true, "vacío");
});

test("contenteditable abre teclado si es editable, incluido plaintext-only o heredado", () => {
  // isContentEditable es verdadero con contenteditable="", "true", "plaintext-only" o heredado.
  assert.equal(abreTeclado(elemento("div", { isContentEditable: true })), true, "div editable");
  assert.equal(abreTeclado(elemento("span", { isContentEditable: true })), true, "hijo de un editable");
  assert.equal(abreTeclado(elemento("div", { isContentEditable: false })), false, "contenteditable=false");
  assert.equal(abreTeclado(elemento("div")), false, "div normal");
});

test("select, botón, enlace, el h1 y el aviso que el onboarding enfoca por script no abren teclado", () => {
  assert.equal(abreTeclado(elemento("select")), false, "select");
  assert.equal(abreTeclado(elemento("button", { type: "submit" })), false, "botón");
  assert.equal(abreTeclado(elemento("a")), false, "enlace");
  // completar-perfil.tsx enfoca el h1 (tabIndex -1) al cambiar de paso.
  assert.equal(abreTeclado(elemento("h1", { isContentEditable: false })), false, "h1");
  // onboarding-save-status.tsx enfoca su [role=alert].
  assert.equal(abreTeclado(elemento("p", { isContentEditable: false })), false, "alert");
  assert.equal(abreTeclado(elemento("body", { isContentEditable: false })), false, "nada enfocado");
});

test("el type solo cuenta en un input: el DOM también le pone type a otras etiquetas", () => {
  assert.equal(abreTeclado(elemento("textarea", { type: "textarea" })), true, "textarea");
  assert.equal(abreTeclado(elemento("select", { type: "select-one" })), false, "select");
  assert.equal(abreTeclado(elemento("select", { type: "select-multiple" })), false, "select múltiple");
  assert.equal(abreTeclado(elemento("button", { type: "button" })), false, "botón");
  assert.equal(abreTeclado(elemento("a", { type: "text" })), false, "enlace con type");
});

test("con las propiedades que el DOM trae por defecto, el campo abre teclado y el radio no", () => {
  const porDefecto = { readOnly: false, inputMode: "", isContentEditable: false };
  assert.equal(abreTeclado(elemento("input", { type: "text", ...porDefecto })), true, "campo de texto");
  assert.equal(abreTeclado(elemento("textarea", { type: "textarea", ...porDefecto })), true, "textarea");
  assert.equal(abreTeclado(elemento("input", { type: "radio", ...porDefecto })), false, "radio");
  assert.equal(abreTeclado(elemento("input", { type: "checkbox", ...porDefecto })), false, "casilla");
});

test("un radio o una casilla dentro de una zona editable siguen sin abrir teclado", () => {
  // isContentEditable se hereda: manda el tipo del input.
  assert.equal(abreTeclado(elemento("input", { type: "radio", isContentEditable: true })), false, "radio");
  assert.equal(abreTeclado(elemento("input", { type: "checkbox", isContentEditable: true })), false, "casilla");
  assert.equal(abreTeclado(elemento("input", { type: "text", isContentEditable: true })), true, "campo de texto");
});

test("sin elemento enfocado no hay teclado", () => {
  assert.equal(abreTeclado(null), false);
});
