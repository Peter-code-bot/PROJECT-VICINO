import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { traducirError } from "./traducir";

const GENERICO = "No se pudo guardar. Intenta de nuevo.";

// Lo que nuestras funciones y disparadores lanzan a proposito (supabase/migrations)
// y lo que lanzan los formularios. La persona lo tiene que seguir viendo tal cual.
const NUESTROS: Array<[code: string | undefined, message: string]> = [
  ["PT429", "Demasiados mensajes seguidos. Espera un momento e intenta de nuevo."],
  ["PT404", "Esta conversación ya no está disponible."],
  ["PT404", "Producto no disponible"],
  ["PT409", "La confirmacion ya no esta pendiente"],
  ["42501", "Confirma los Términos y el Aviso de Privacidad para continuar."],
  ["42501", "Confirma la visibilidad de tu perfil antes de comenzar a vender."],
  ["42501", "Necesitas iniciar sesion."],
  ["22023", "Escribe el nombre de la tienda"],
  ["22023", "Ese nombre de usuario esta reservado."],
  ["22023", "El nombre de usuario debe tener entre 3 y 30 caracteres y usar solo letras, numeros y guion bajo."],
  ["22023", "Esa ubicacion esta fuera de la zona donde VICINO opera."],
  ["22023", "no puedes quitarte a ti mismo el rol de admin"],
  ["22023", "no se puede retirar al último administrador"],
  ["22023", "usuario no encontrado"],
  ["22023", "datos de cambio de rol inválidos"],
  ["23505", "Ese nombre de usuario ya esta en uso."],
  ["23514", "Llegaste al limite de 10 solicitudes en 24 horas."],
  ["P0001", "Ya calificaste esta venta."],
  ["P0002", "No se encontro tu perfil."],
  [undefined, "No pudimos subir uno de los archivos. Inténtalo de nuevo."],
  [undefined, "Uno de los archivos está vacío."],
];

// Lo que escriben Postgres, PostgREST, Auth, Storage y el navegador, y las notas
// de nuestras funciones que son para quien lee los registros.
const AJENOS: Array<[code: string | undefined, message: string]> = [
  ["42501", 'new row violates row-level security policy for table "messages"'],
  ["42501", "permission denied for column modo_precio"],
  ["42501", "must be owner of table coupons"],
  ["42501", "unauthenticated"],
  ["42501", "forbidden: solo un admin puede repartir roles"],
  ["42501", "chats: solo puedes cambiar tu estado personal"],
  ["PT409", "pagos: la venta se cancela desde la orden"],
  ["22023", "cannot call jsonb_array_elements on a non-array"],
  ["22023", "cursor_time and cursor_id must be provided together"],
  ["23502", 'null value in column "texto" of relation "messages" violates not-null constraint'],
  ["23505", 'duplicate key value violates unique constraint "coupons_vendedor_id_codigo_key"'],
  ["23514", 'new row for relation "messages" violates check constraint "messages_texto_check"'],
  ["22P02", 'invalid input syntax for type uuid: "x"'],
  ["P0002", "query returned no rows"],
  ["57014", "canceling statement due to statement timeout"],
  ["PGRST202", "Could not find the function public.set_username in the schema cache"],
  ["PGRST301", "JWT expired"],
  ["over_email_send_rate_limit", "For security purposes, you can only request this after 43 seconds."],
  ["", "TypeError: fetch failed"],
  [undefined, "An unexpected response was received from the server."],
  [undefined, "Internal Server Error"],
  [undefined, "The object exceeded the maximum allowed size"],
  // Un codigo que no usamos no se respeta aunque el texto parezca nuestro.
  ["XX000", "La operacion no se pudo completar"],
  [undefined, ""],
];

for (const [code, message] of NUESTROS) {
  test(`se respeta el texto nuestro: ${code ?? "sin codigo"} «${message}»`, () => {
    const reportados: unknown[] = [];
    assert.equal(traducirError({ code, message, details: null, hint: null }, GENERICO, (e) => reportados.push(e)), message);
    assert.deepEqual(reportados, [], "una respuesta para la persona no es un fallo");
  });
}

for (const [code, message] of AJENOS) {
  test(`no se ensena: ${code || "sin codigo"} «${message}»`, () => {
    const reportados: unknown[] = [];
    assert.equal(traducirError({ code, message }, GENERICO, (e) => reportados.push(e)), GENERICO);
    assert.deepEqual(reportados, [{ code, message }], "el detalle tecnico se reporta una vez");
  });
}

// Lo que dice cada navegador al quedarse sin red. supabase-js lo devuelve como objeto y con el nombre delante.
for (const mensaje of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."]) {
  test(`sin red sale el generico y no se reporta: «${mensaje}»`, () => {
    const reportados: unknown[] = [];
    // Sentry le agrega el servidor al texto del navegador.
    const conServidor = `${mensaje} (proyecto.supabase.co)`;
    for (const error of [mensaje, conServidor].flatMap((m) => [new TypeError(m), { code: "", message: `TypeError: ${m}` }])) {
      assert.equal(traducirError(error, GENERICO, (e) => reportados.push(e)), GENERICO);
    }
    assert.deepEqual(reportados, [], "que el telefono pierda la red no es un fallo nuestro");
  });
}

test("el cerrojo de la sesion que robo otra pestaña si se reporta: tambien se llama AbortError, y no es la red", () => {
  const robado = new DOMException("Lock broken by another request with the 'steal' option.", "AbortError");
  const cancelado = new DOMException("The operation was aborted.", "AbortError");
  const reportados: unknown[] = [];
  for (const error of [cancelado, robado]) assert.equal(traducirError(error, GENERICO, (e) => reportados.push(e)), GENERICO);
  assert.deepEqual(reportados.map((e) => (e instanceof Error ? e.message : e)), [robado.message]);
});

// Avisos nuestros sin ninguna de las palabras mas comunes: se perdian al traducirlos.
for (const mensaje of ["Faltan datos.", "Solo quien administra puede editar.", "Elige entre 1 y 5 intereses.", "Máximo 60 caracteres.", "Revisa cómo quieres entrar a VICINO.", "Consulta demasiado grande.", "Datos inválidos"]) {
  test(`se respeta «${mensaje}»`, () => {
    assert.equal(traducirError(new Error(mensaje), GENERICO), mensaje);
  });
}

test("un archivo que ya no existe tras publicar si se reporta, aunque empiece igual que un corte de red", () => {
  const reportados: unknown[] = [];
  traducirError(new TypeError("Failed to fetch dynamically imported module: https://vicino.test/a.js"), GENERICO, (e) => reportados.push(e));
  assert.equal(reportados.length, 1);
});

test("un Error lanzado se traduce igual que un error de la base, y conserva su pila al reportarse", () => {
  const reportados: unknown[] = [];
  const reportar = (e: unknown) => reportados.push(e);
  assert.equal(traducirError(new Error("Uno de los archivos supera el tamaño permitido."), GENERICO, reportar), "Uno de los archivos supera el tamaño permitido.");
  const fallo = new TypeError("x is not a function");
  assert.equal(traducirError(fallo, GENERICO, reportar), GENERICO);
  assert.equal(reportados.length, 1);
  const [reportado] = reportados;
  assert.ok(reportado instanceof Error);
  assert.deepEqual([reportado.name, reportado.message, reportado.stack], ["TypeError", "x is not a function", fallo.stack]);
});

test("se carga en el Safari de iOS 15, que no entiende mirar atras en una expresion regular", () => {
  const codigo = readFileSync(path.join(__dirname, "traducir.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(codigo, /\(\?<[!=]/);
});

test("sin error, o con algo que no lo es, sale el generico", () => {
  for (const raro of [null, undefined, 0, {}, { message: 7 }, []]) assert.equal(traducirError(raro, GENERICO), GENERICO);
});

test("lo que se reporta va sin la fila que fallo, sin el valor de la llave y sin correos", () => {
  const reportados: unknown[] = [];
  const reportar = (e: unknown) => reportados.push(e);
  const fila = {
    code: "23502",
    message: 'null value in column "texto" of relation "messages" violates not-null constraint',
    details: "Failing row contains (Ana Prueba, 2221234567, hola vecino).",
    hint: null,
  };
  const llave = {
    code: "23505",
    message: 'duplicate key value violates unique constraint "profiles_telefono_key"',
    details: "Key (telefono)=(2221234567) already exists.",
    hint: null,
  };
  const correo = Object.assign(new Error('Email address "ana@example.invalid" is invalid'), {
    name: "AuthApiError",
    code: "email_address_invalid",
    status: 400,
  });
  for (const error of [fila, llave, correo]) assert.equal(traducirError(error, GENERICO, reportar), GENERICO);

  assert.deepEqual(reportados.slice(0, 2), [
    { ...fila, details: "Failing row contains ([redactado])." },
    { ...llave, details: "Key (telefono)=([redactado]) already exists." },
  ]);
  const deAuth = reportados[2];
  assert.ok(deAuth instanceof Error);
  assert.equal(deAuth.message, 'Email address "[correo]" is invalid');
  assert.equal(deAuth.name, "AuthApiError");
  assert.equal((deAuth as Error & { code?: string }).code, "email_address_invalid");
  assert.doesNotMatch(deAuth.stack ?? "", /ana@example/);
  // Y el original no se toca.
  assert.equal(fila.details, "Failing row contains (Ana Prueba, 2221234567, hola vecino).");
  assert.match(correo.message, /ana@example/);
});
