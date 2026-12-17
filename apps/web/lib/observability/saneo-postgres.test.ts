import assert from "node:assert/strict";
import test from "node:test";
import { REDACTADO } from "./saneo-coordenadas";
import { redactarDatosDeFila, redactarValoresDeFila } from "./saneo-postgres";

// Datos sinteticos: un token de dispositivo, una persona y el id de una fila.
const TOKEN = "TOKEN-SINTETICO";
const PERSONA = "PERSONA SINTETICA";
const ID_FILA = "00000000-0000-4000-8000-000000000000";
const OTRO_ID = "11111111-1111-4111-8111-111111111111";
const CORREO = "persona@sintetico.invalid";
const R = REDACTADO;

function congelar<T>(valor: T): T {
  if (typeof valor === "object" && valor !== null) {
    Object.values(valor).forEach(congelar);
    Object.freeze(valor);
  }
  return valor;
}

function comprobar(casos: ReadonlyArray<readonly [string, string]>): void {
  for (const [entrada, esperado] of casos) {
    assert.equal(redactarValoresDeFila(entrada), esperado, `entrada: ${entrada}`);
  }
}

test("redactarValoresDeFila tacha el valor de una llave y conserva columnas, tabla y la frase de Postgres", () => {
  comprobar([
    // 23505: unique.
    [`Key (fcm_token)=(${TOKEN}) already exists.`, `Key (fcm_token)=(${R}) already exists.`],
    // Llave compuesta.
    [`Key (user_id, product_id)=(${ID_FILA}, ${OTRO_ID}) already exists.`, `Key (user_id, product_id)=(${R}) already exists.`],
    // Indice de expresion: la columna tambien lleva parentesis.
    [`Key (lower(email::text))=(${CORREO}) already exists.`, `Key (lower(email::text))=(${R}) already exists.`],
    // 23503: llave foranea al escribir y al borrar.
    [`Key (seller_id)=(${ID_FILA}) is not present in table "profiles".`, `Key (seller_id)=(${R}) is not present in table "profiles".`],
    [`Key (id)=(${ID_FILA}) is still referenced from table "chats".`, `Key (id)=(${R}) is still referenced from table "chats".`],
    // CREATE UNIQUE INDEX sobre filas repetidas.
    [`Key (email)=(${CORREO}) is duplicated.`, `Key (email)=(${R}) is duplicated.`],
    // 23P01: exclusion. Salen los dos valores.
    [
      `Key (sala, horario)=(1, [${TOKEN},)) conflicts with existing key (sala, horario)=(2, [${PERSONA},)).`,
      `Key (sala, horario)=(${R}).`,
    ],
  ]);
});

test("redactarValoresDeFila tacha la fila entera de Failing row contains", () => {
  comprobar([
    // 23502 (not-null) y 23514 (check).
    [`Failing row contains (${ID_FILA}, ${PERSONA}, null, 19.0414, -98.2063).`, `Failing row contains (${R}).`],
    // Con grants por columna (products_services) Postgres antepone las columnas que se pueden leer.
    [`Failing row contains (id, titulo) = (${ID_FILA}, ${PERSONA}).`, `Failing row contains (${R}).`],
    // Una fila que no cabe en ninguna particion.
    [`Partition key of the failing row contains (creado) = (${TOKEN}).`, `Partition key of the failing row contains (${R}).`],
  ]);
});

test("redactarValoresDeFila no se deja enganar por un valor que imita el final del mensaje", () => {
  // Postgres no escapa el valor: puede traer parentesis, comillas o la frase de cierre.
  comprobar([
    [`Key (nombre)=(a) already exists. Key (b)=(${TOKEN}) already exists.`, `Key (nombre)=(${R}) already exists.`],
    [`Key (nombre)=(x) is not present in table "t". (${TOKEN}) already exists.`, `Key (nombre)=(${R}) already exists.`],
    [`Key (nombre)=(${TOKEN}) y algo que Postgres no escribe`, `Key (nombre)=(${R})`],
    [`Failing row contains (${TOKEN}). Key (a)=(b) already exists.`, `Failing row contains (${R}).`],
  ]);
  // Textos pegados o con la frase dentro del valor: el resultado puede quedar raro, pero sin ningun valor.
  for (const texto of [
    `Key (nombre)=(failing row contains ${TOKEN}) already exists.`,
    `Key (a)=(${PERSONA}). Failing row contains (${TOKEN}).`,
    // Valores que imitan la cola de una llave foranea y traen la frase de la fila: lo
    // de antes de la frase ya no acaba en la cola real. Con tres columnas, lo que
    // quedaria entre comillas es el valor de la de en medio, que no escribio quien
    // fabrico los otros dos.
    `Key (a, token_interno, c)=(zz) is not present in table ", ${TOKEN}, ". failing row contains ) already exists.`,
    `Key (nombre)=(zz) is not present in table "${TOKEN}". failing row contains ) already exists.`,
    // Un valor que imita la cola de una llave foranea a mitad del texto. La cola
    // real es la que llega al final (el ancla \s*$ de COLAS); sin el ancla se
    // tomaria la primera, la imitada, y saldria la columna de en medio.
    `Key (a, token_interno, c)=(zz) is not present in table ", ${TOKEN}, ". x) is not present in table "profiles".`,
  ]) {
    const limpio = redactarValoresDeFila(texto);
    assert.ok(!limpio.includes(TOKEN) && !limpio.includes(PERSONA), `quedo un valor en ${limpio}`);
    assert.ok(limpio.startsWith("Key (a") || limpio.startsWith("Key (nombre"), limpio);
  }
});

test("redactarValoresDeFila deja igual lo que no lleva valores de fila", () => {
  for (const texto of [
    // Con RLS activo Postgres omite la llave entera.
    'Key is not present in table "profiles".',
    // PostgREST (PGRST116) y los hint que la app usa como codigo.
    "The result contains 0 rows",
    "Results contain 2 rows, application/vnd.pgrst.object+json requires 1 row",
    "intent_already_accepted",
    'duplicate key value violates unique constraint "profiles_fcm_token_key"',
    "",
  ]) {
    assert.equal(redactarValoresDeFila(texto), texto);
  }
});

test("redactarDatosDeFila recorre objetos y listas a cualquier profundidad sin mutar la entrada", () => {
  const entrada = congelar({
    code: "23505",
    details: `Key (fcm_token)=(${TOKEN}) already exists.`,
    hint: null,
    __serialized__: { details: `Failing row contains (${PERSONA}).`, intentos: [`Key (a)=(${TOKEN}) already exists.`, 3, true] },
  });
  const copia = structuredClone(entrada);

  const limpio = redactarDatosDeFila(entrada);

  assert.deepEqual(limpio, {
    code: "23505",
    details: `Key (fcm_token)=(${R}) already exists.`,
    hint: null,
    __serialized__: { details: `Failing row contains (${R}).`, intentos: [`Key (a)=(${R}) already exists.`, 3, true] },
  });
  assert.deepEqual(entrada, copia);
  assert.ok(!JSON.stringify(limpio).includes(TOKEN));
  assert.ok(!JSON.stringify(limpio).includes(PERSONA));
});

test("redactarDatosDeFila devuelve lo mismo si no hay nada que quitar", () => {
  const sinFila = congelar({ code: "PT409", hint: "intent_already_accepted", details: "The result contains 0 rows" });
  assert.equal(redactarDatosDeFila(sinFila), sinFila);
  const lista = congelar(["a", 1, null]);
  assert.equal(redactarDatosDeFila(lista), lista);
  for (const valor of [undefined, null, 7, false, "texto"]) assert.equal(redactarDatosDeFila(valor), valor);
});

test("redactarDatosDeFila conserva una clave __proto__ propia y termina con un ciclo", () => {
  const conProto = JSON.parse(`{"__proto__": {"details": "Key (a)=(${TOKEN}) already exists."}}`) as Record<string, unknown>;
  const limpio = redactarDatosDeFila(conProto) as Record<string, unknown>;
  assert.ok(Object.prototype.hasOwnProperty.call(limpio, "__proto__"));
  assert.equal(Object.getPrototypeOf(limpio), Object.prototype);
  assert.ok(!JSON.stringify(limpio).includes(TOKEN));

  const ciclo: Record<string, unknown> = { details: `Key (a)=(${TOKEN}) already exists.` };
  ciclo.yo = ciclo;
  const sinCiclo = redactarDatosDeFila(ciclo) as Record<string, unknown>;
  assert.equal(sinCiclo.details, `Key (a)=(${R}) already exists.`);
});
