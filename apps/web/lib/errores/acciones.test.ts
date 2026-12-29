import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia, WEB } from "../pruebas/cargar-real";
import { pintorDeCliente } from "../pruebas/pintar-cliente";

// Cada accion, cargada de verdad, contra una base que falla: la persona lee
// nuestro texto y el detalle llega a Sentry una sola vez y sin sus datos.

const UID = "00000000-0000-4000-8000-000000000001";
const OTRO = "00000000-0000-4000-8000-000000000002";
const CORREO = "ana@example.invalid";
const SITIO = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";

/** Lo que contesta Postgres al rechazar una fila, con los datos de la persona dentro. */
const DEL_MOTOR = {
  code: "23502",
  message: 'null value in column "columna_x" of relation "tabla_x" violates not-null constraint',
  details: "Failing row contains (Ana Prueba, 2221234567, hola vecino).",
  hint: null,
};

type Respuesta = { data: unknown; error: unknown };
type Accion = (...args: unknown[]) => Promise<Record<string, unknown> | undefined>;

/** Cualquier cadena de filtros de supabase-js: al esperarla contesta `respuesta`. */
function cadena(respuesta: Respuesta): unknown {
  return new Proxy({}, {
    get: (_objeto, campo) =>
      campo === "then"
        ? (resolver: (r: Respuesta) => unknown) => Promise.resolve(respuesta).then(resolver)
        : () => cadena(respuesta),
  });
}

/** Un Supabase con sesion donde todo falla con `error`, salvo leer las tablas de `lecturas`. */
function supabaseQueFalla(error: unknown, lecturas: Record<string, unknown> = {}) {
  const falla = () => cadena({ data: null, error });
  return {
    auth: {
      getUser: async () => ({ data: { user: { id: UID } }, error: null }),
      resetPasswordForEmail: async () => ({ data: null, error }),
      updateUser: async () => ({ data: null, error }),
    },
    rpc: falla,
    storage: { from: () => ({ upload: async () => ({ data: null, error }), remove: async () => ({ data: null, error: null }) }) },
    from: (tabla: string) => ({
      select: () => (tabla in lecturas ? cadena({ data: lecturas[tabla], error: null }) : falla()),
      insert: falla,
      update: falla,
      delete: falla,
    }),
  };
}

function preparar(error: unknown, lecturas?: Record<string, unknown>) {
  const supabase = supabaseQueFalla(error, lecturas);
  const sentry = { ...sentryEspia(), getClient: () => ({}) };
  const libre = async () => ({ ok: true });
  const stubs = {
    "@sentry/nextjs": sentry,
    "@/lib/supabase/server": { createClient: async () => supabase },
    "@/lib/supabase/client": { createClient: () => supabase },
    "@/lib/supabase/admin": { createAdminClient: () => supabase },
    "@/lib/rate-limit": { enforce: libre, enforceStrict: libre, getClientIp: () => "192.0.2.1" },
    "@/lib/revalidate-session": { revalidatePath: async () => undefined },
    "@/lib/session-auth": { usuarioOInvitado: async () => ({ id: UID }), usuarioEnRecuperacion: async () => ({ id: UID }) },
    "@/lib/auth/require-admin": { requireAdmin: async () => ({ supabase, user: { id: UID } }) },
    "@/lib/admin/clave-de-seguridad": { comprobarClaveDeSeguridad: libre },
    "@/lib/admin/exigir-segundo-factor": { exigirSegundoFactor: libre },
    "@/lib/wallet/sincronizar": { drenarColaWallet: async () => undefined },
    "next/headers": {
      cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
      headers: async () => new Headers(),
    },
    "next/navigation": { redirect: (destino: string) => assert.fail(`redirigio a ${destino}`), RedirectType: {} },
    "next/server": { after: () => undefined },
  };
  return { supabase, sentry, stubs };
}

const formulario = (campos: Record<string, string>) => {
  const datos = new FormData();
  for (const [campo, valor] of Object.entries(campos)) datos.set(campo, valor);
  return datos;
};

interface Caso {
  /** La etiqueta con la que se busca en Sentry. */
  action: string;
  archivo: string;
  llamar: (modulo: Record<string, Accion>, supabase: unknown) => ReturnType<Accion>;
  lecturas?: Record<string, unknown>;
  generico: string;
}

const CASOS: Caso[] = [
  {
    action: "updateProfile",
    archivo: "app/(marketplace)/perfil/actions.ts",
    llamar: (m) => m.updateProfile!(formulario({ nombre: "Ana" })),
    generico: "No se pudo guardar tu perfil. Intenta de nuevo.",
  },
  {
    action: "setUsername",
    archivo: "app/(marketplace)/perfil/actions.ts",
    llamar: (m) => m.setUsername!(formulario({ username: "ana_prueba" })),
    generico: "No se pudo cambiar tu nombre de usuario. Intenta de nuevo.",
  },
  {
    action: "toggleProductStatus",
    archivo: "app/(marketplace)/vender/actions.ts",
    llamar: (m) => m.toggleProductStatus!(OTRO, "disponible"),
    generico: "No se pudo cambiar la visibilidad. Intenta de nuevo.",
  },
  {
    action: "enviarMensaje",
    archivo: "lib/chat/nucleos/enviar.ts",
    llamar: (m, supabase) => m.enviarMensaje!({ supabase, userId: UID }, { chatId: OTRO, texto: "hola vecino", adjuntos: [] }),
    generico: "No se pudo enviar el mensaje. Intenta de nuevo.",
  },
  {
    action: "mensajesAnteriores",
    archivo: "lib/chat/nucleos/anteriores.ts",
    llamar: (m, supabase) => m.mensajesAnteriores!({ supabase, userId: UID }, { chatId: OTRO, cursor: "2026-12-01T10:00:00Z" }),
    lecturas: { chats: { comprador_id: UID, vendedor_id: OTRO, deleted_at_comprador: null, deleted_at_vendedor: null } },
    generico: "No se pudieron cargar los mensajes anteriores. Intenta de nuevo.",
  },
  {
    action: "cancelSale",
    archivo: "app/(marketplace)/chat/actions.ts",
    llamar: (m) => m.cancelSale!(OTRO),
    generico: "No se pudo cancelar la venta. Intenta de nuevo.",
  },
  {
    action: "getMoreFeedProducts",
    archivo: "app/(marketplace)/actions.ts",
    llamar: (m) => m.getMoreFeedProducts!(`2026-12-01T10:00:00Z|${OTRO}`),
    generico: "No se pudieron cargar más publicaciones. Intenta de nuevo.",
  },
  {
    action: "toggleFollowStore",
    archivo: "app/actions.ts",
    llamar: (m) => m.toggleFollowStore!(OTRO, false),
    generico: "No se pudo seguir a la tienda. Intenta de nuevo.",
  },
  {
    action: "toggleFollowStore",
    archivo: "app/actions.ts",
    llamar: (m) => m.toggleFollowStore!(OTRO, true),
    generico: "No se pudo dejar de seguir a la tienda. Intenta de nuevo.",
  },
  {
    action: "createCoupon",
    archivo: "app/seller/cupones/actions.ts",
    llamar: (m) => m.createCoupon!(formulario({ codigo: "PRUEBA10", tipo_descuento: "porcentaje", valor: "10" })),
    generico: "No se pudo crear el cupón. Intenta de nuevo.",
  },
  {
    action: "assignRole",
    archivo: "app/admin/users/actions.ts",
    llamar: (m) => m.assignRole!(OTRO, "moderator", "clave"),
    generico: "No se pudo asignar el rol. Intenta de nuevo.",
  },
  {
    action: "removeRole",
    archivo: "app/admin/users/actions.ts",
    llamar: (m) => m.removeRole!(OTRO, "moderator", "clave"),
    generico: "No se pudo quitar el rol. Intenta de nuevo.",
  },
  {
    action: "cancelAppointment",
    archivo: "app/(marketplace)/citas/[id]/actions.ts",
    llamar: (m) => m.cancelAppointment!(OTRO),
    lecturas: {
      appointments: { id: OTRO, buyer_id: UID, seller_id: OTRO, status: "confirmed", appointment_date: "2099-01-01", appointment_start: "10:00:00" },
    },
    generico: "No se pudo cancelar la cita. Intenta de nuevo.",
  },
  {
    action: "completeOnboarding",
    archivo: "app/(marketplace)/perfil/actions.ts",
    llamar: (m) => m.completeOnboarding!(),
    generico: "No se pudo completar tu perfil. Intenta de nuevo.",
  },
  {
    action: "getOrCreateChat",
    archivo: "app/(marketplace)/chat/actions.ts",
    llamar: (m) => m.getOrCreateChat!(OTRO),
    generico: "No se pudo abrir la conversación. Inténtalo de nuevo en un momento.",
  },
  {
    action: "requestPasswordReset",
    archivo: "app/(auth)/actions.ts",
    llamar: (m) => m.requestPasswordReset!(CORREO, `${SITIO}/auth/callback-server`),
    generico: "No pudimos enviar el enlace. Espera un momento e intenta de nuevo.",
  },
];

const PERSONALES = /Ana Prueba|2221234567|hola vecino|ana@example|00000000-0000-4000/;

/** Una llamada a Sentry, con esa etiqueta, y nada de la persona ni en el error ni en lo que lo acompaña. */
function comprobarReporte(sentry: ReturnType<typeof sentryEspia>, action: string) {
  const [llamada, ...sobran] = sentry.captureException.llamadas;
  assert.ok(llamada, "el error llega a Sentry");
  assert.equal(sobran.length, 0, "y llega una sola vez");
  const [error, contexto] = llamada;
  assert.equal((contexto?.tags as Record<string, unknown> | undefined)?.action, action);
  const enviado = JSON.stringify([error, (error as Error).message, contexto]);
  assert.doesNotMatch(enviado, PERSONALES);
  return error as { code?: string; message: string };
}

for (const { action, archivo, llamar, lecturas, generico } of CASOS) {
  test(`${action}: con un error del motor, texto nuestro en pantalla y el detalle en Sentry`, async () => {
    const perfil = { profiles: { es_vendedor: true } };
    const { supabase, sentry, stubs } = preparar(DEL_MOTOR, { ...perfil, ...lecturas });
    const modulo = await cargarReal<Record<string, Accion>>(archivo, { stubs });
    const resultado = await llamar(modulo, supabase);
    assert.equal(resultado?.error ?? resultado?.message, generico);
    // setUsername ya mandaba el error entero, y ese lo limpia beforeSend (sanearEvento).
    if (action === "setUsername") return assert.equal(sentry.captureException.llamadas.length, 1);
    const reportado = comprobarReporte(sentry, action);
    assert.equal(reportado.code, DEL_MOTOR.code);
    assert.equal(reportado.message, DEL_MOTOR.message, "el detalle tecnico no se pierde");
  });
}

const RESPUESTAS_NUESTRAS: Array<[action: string, error: Record<string, unknown>]> = [
  ["enviarMensaje", { code: "PT429", message: "Demasiados mensajes seguidos. Espera un momento e intenta de nuevo." }],
  ["enviarMensaje", { code: "PT404", message: "Esta conversación ya no está disponible." }],
  ["setUsername", { code: "23505", message: "Ese nombre de usuario ya esta en uso." }],
  ["updateProfile", { code: "42501", message: "Confirma la visibilidad de tu perfil antes de comenzar a vender." }],
  ["removeRole", { code: "22023", message: "no se puede retirar al último administrador" }],
  ["getOrCreateChat", { code: "42501", message: "Tu cuenta esta suspendida." }],
];

for (const [action, error] of RESPUESTAS_NUESTRAS) {
  test(`${action}: «${String(error.message)}» se sigue viendo y no cuenta como fallo`, async () => {
    const caso = CASOS.find((c) => c.action === action)!;
    const { supabase, sentry, stubs } = preparar(error, caso.lecturas);
    const modulo = await cargarReal<Record<string, Accion>>(caso.archivo, { stubs });
    assert.equal((await caso.llamar(modulo, supabase))?.error, error.message);
    assert.equal(sentry.captureException.llamadas.length, 0);
  });
}

test("cancelSale: si la venta tiene una orden de pago, dice desde donde se cancela", async () => {
  const caso = CASOS.find((c) => c.action === "cancelSale")!;
  const error = { code: "PT409", message: "pagos: la venta se cancela desde la orden", hint: "usa_cancelar_orden", details: null };
  const { supabase, sentry, stubs } = preparar(error);
  const modulo = await cargarReal<Record<string, Accion>>(caso.archivo, { stubs });
  assert.equal((await caso.llamar(modulo, supabase))?.error, "Cancela desde la tarjeta del pago.");
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("requestPasswordReset: el correo que Auth repite en su error no viaja a Sentry", async () => {
  const caso = CASOS.find((c) => c.action === "requestPasswordReset")!;
  const deAuth = Object.assign(new Error(`Email address "${CORREO}" is invalid`), { name: "AuthApiError", code: "email_address_invalid", status: 400 });
  const { supabase, sentry, stubs } = preparar(deAuth);
  const modulo = await cargarReal<Record<string, Accion>>(caso.archivo, { stubs });
  assert.equal((await caso.llamar(modulo, supabase))?.error, caso.generico);
  const reportado = comprobarReporte(sentry, caso.action);
  assert.equal(reportado.message, 'Email address "[correo]" is invalid');
  assert.doesNotMatch((reportado as Error).stack ?? "", PERSONALES);
});

test("requestPasswordReset: si Auth aún no deja mandar otro, no invita a repetir lo que anularía el que ya llegó", async () => {
  const caso = CASOS.find((c) => c.action === "requestPasswordReset")!;
  const deAuth = Object.assign(new Error("For security purposes, you can only request this after 43 seconds."), {
    name: "AuthApiError", code: "over_email_send_rate_limit", status: 429,
  });
  const { supabase, sentry, stubs } = preparar(deAuth);
  const modulo = await cargarReal<Record<string, Accion>>(caso.archivo, { stubs });
  assert.equal(
    (await caso.llamar(modulo, supabase))?.error,
    "Todavía no podemos mandar otro enlace. Si te llegó uno que no has abierto, usa el más reciente; si no, espera un rato e intenta de nuevo.",
  );
  comprobarReporte(sentry, caso.action);
});

for (const [code, esperado] of [
  ["same_password", "Esa ya es tu contraseña. Escribe una distinta o entra con ella."],
  ["weak_password", "Esa contraseña es muy débil. Prueba con una más larga."],
  ["unexpected_failure", "No pudimos cambiar tu contraseña. Intenta de nuevo."],
] as const) {
  test(`cambiarPasswordRecuperada: ${code}`, async () => {
    const { stubs } = preparar(Object.assign(new Error("Database error updating user"), { name: "AuthApiError", code, status: 422 }));
    const modulo = await cargarReal<Record<string, Accion>>("app/(auth)/actions.ts", { stubs });
    assert.deepEqual(await modulo.cambiarPasswordRecuperada!("una-de-prueba", "/"), { error: esperado });
  });
}

/** Publica una resena que la base rechaza con `error`, y da lo que queda en pantalla. */
async function publicarResena(error: unknown) {
  const { sentry, stubs } = preparar(error);
  const pintor = pintorDeCliente();
  const { ReviewForm } = await cargarReal<{ ReviewForm: (props: Record<string, string>) => unknown }>(
    "app/(account)/historial/review/review-form.tsx",
    {
      stubs: {
        ...stubs,
        react: pintor.react,
        "next/navigation": { useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }) },
        "next/image": { default: () => null },
        "lucide-react": { Star: () => null, ImagePlus: () => null, X: () => null },
      },
    },
  );
  const pantalla = pintor.montar(ReviewForm, {
    saleConfirmationId: OTRO, productId: OTRO, reviewedId: OTRO, reviewType: "buyer_to_seller", returnHref: "/historial",
  });
  await pantalla.tocar("5 estrellas");
  const [form] = buscarElementos(pantalla.arbol(), "form");
  await (form?.props?.onSubmit as (e: unknown) => Promise<void>)({ preventDefault: () => undefined });
  return { pintado: JSON.stringify(pantalla.arbol()), sentry };
}

test("la resena: si la base la rechaza, texto nuestro en el formulario y el detalle en Sentry", async () => {
  const { pintado, sentry } = await publicarResena(DEL_MOTOR);
  assert.match(pintado, /No se pudo publicar tu reseña\. Intenta de nuevo\./);
  assert.doesNotMatch(pintado, /violates|tabla_x/);
  comprobarReporte(sentry, "publicarResena");
});

test("la resena: si ya estaba publicada (dos pestañas, o una respuesta perdida), se dice eso", async () => {
  const { pintado, sentry } = await publicarResena({
    code: "23505", message: 'duplicate key value violates unique constraint "unique_review_per_sale"', details: null, hint: null,
  });
  assert.match(pintado, /Ya publicaste tu reseña de esta venta\./);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

const abrirFoto = async () => ({ width: 10, height: 10, close: () => undefined });

/** Las fotos del chat, con un Storage que las rechaza, o con el que se diga. */
async function fotosDelChat(createImageBitmap: () => Promise<unknown> = abrirFoto, otroStorage?: unknown, cuantas = 1) {
  const { supabase, sentry, stubs } = preparar({ name: "StorageApiError", message: "The object exceeded the maximum allowed size", statusCode: "413" });
  const lienzo = { getContext: () => ({ drawImage: () => undefined }), toBlob: (listo: (b: Blob) => void) => listo(new Blob(["x"], { type: "image/webp" })) };
  const { subirAdjuntos, TOPE_POR_FOTO_MS: tope } = await cargarReal<{ subirAdjuntos: Accion; TOPE_POR_FOTO_MS: number }>("lib/chat/attachments.ts", {
    stubs,
    globales: {
      createImageBitmap,
      document: { createElement: () => ({ ...lienzo }) },
    },
  });
  const fotos = Array.from({ length: cuantas }, () => new File(["x"], "foto.png", { type: "image/png" }));
  return { sentry, tope, subir: () => subirAdjuntos(otroStorage ?? supabase, OTRO, UID, fotos) };
}

/** Un almacen que hace con cada foto lo que se le diga, y apunta las que le piden borrar. */
function almacenAMano(alSubir: (vez: number) => Promise<unknown>, alBorrar: () => Promise<unknown> = async () => ({ error: null })) {
  const subidas: string[] = [];
  const borradas: string[][] = [];
  const bucket = {
    upload: (ruta: string) => alSubir(subidas.push(ruta)),
    remove: (rutas: string[]) => { borradas.push(rutas); return alBorrar(); },
  };
  return { subidas, borradas, cliente: { storage: { from: () => bucket } } };
}
/** Deja correr las promesas pendientes sin mover el reloj de la prueba. */
const vuelta = () => new Promise<void>((listo) => setImmediate(listo));

test("las fotos del chat: si Storage falla, no se lanza su texto", async () => {
  const { sentry, subir } = await fotosDelChat();
  await assert.rejects(subir(), { message: "no se pudo subir una de ellas. Intenta de nuevo." });
  comprobarReporte(sentry, "subirAdjuntos");
});

test("las fotos del chat: si se corta la conexion, quien las sube lo puede saber por la causa", async () => {
  const sinRed = createClient("https://supabase-falso.invalid", "anon-de-prueba", {
    global: { fetch: async () => { throw new TypeError("Failed to fetch"); } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { subir } = await fotosDelChat(abrirFoto, sinRed);
  await assert.rejects(subir(), (error: Error) => {
    assert.equal(error.message, "no se pudo subir una de ellas. Intenta de nuevo.");
    assert.equal((error.cause as Error).name, "StorageUnknownError");
    return true;
  });
});

test("las fotos del chat: una que el navegador no puede abrir se dice en español", async () => {
  const { sentry, subir } = await fotosDelChat(async () => { throw new DOMException("The source image could not be decoded.", "InvalidStateError"); });
  await assert.rejects(subir(), { message: "una de ellas no se pudo abrir. Elige otra." });
  assert.equal(sentry.captureException.llamadas.length, 0, "un archivo dañado no es un fallo nuestro");
});

test("las fotos del chat: una que nunca termina de subir no deja esperando para siempre", async (t) => {
  const enCamino: Array<(respuesta: { error: null }) => void> = [];
  const { subidas, borradas, cliente } = almacenAMano(() => new Promise((listo) => { enCamino.push(listo); }));
  const { sentry, tope, subir } = await fotosDelChat(abrirFoto, cliente);
  assert.ok(tope >= 60_000, "con mala señal una foto tarda, pero avanza");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fallos: Error[] = [];
  void subir().catch((error: Error) => { fallos.push(error); });
  await vuelta();
  t.mock.timers.tick(tope - 1);
  await vuelta();
  assert.equal(fallos.length, 0, "todavía espera");

  t.mock.timers.tick(1);
  await vuelta();
  assert.deepEqual(fallos.map((fallo) => fallo.message), ["una de ellas tardó demasiado en subir. Intenta de nuevo."]);
  assert.ok(fallos[0]?.cause, "sin causa, el reclamo de un pago le echa la culpa a la foto");
  assert.equal(sentry.captureException.llamadas.length, 0, "una red lenta no es un fallo nuestro");

  // No se puede cancelar: si al final llega, ya no es de ningún mensaje.
  assert.deepEqual(borradas, []);
  enCamino[0]?.({ error: null });
  await vuelta();
  assert.deepEqual(borradas, [subidas]);
});

test("las fotos del chat: si una falla, quitar las que sí subieron no detiene el aviso", async () => {
  const { subidas, borradas, cliente } = almacenAMano(
    async (vez) => ({ error: vez === 1 ? null : { name: "StorageApiError", message: "The object exceeded the maximum allowed size", statusCode: "413" } }),
    () => new Promise(() => {}),
  );
  const { subir } = await fotosDelChat(abrirFoto, cliente, 2);
  const aviso = await Promise.race([subir().catch((error: Error) => error.message), vuelta().then(vuelta).then(vuelta).then(() => "sigue esperando")]);
  assert.equal(aviso, "no se pudo subir una de ellas. Intenta de nuevo.");
  assert.deepEqual(borradas, [[subidas[0]]]);
});

test("las fotos del muro: si Storage las rechaza, texto nuestro en el cuadro y el detalle en Sentry", async () => {
  const { sentry, stubs } = preparar(null);
  const pintor = pintorDeCliente();
  const { PostComposer } = await cargarReal<{ PostComposer: (props: Record<string, unknown>) => unknown }>("components/comunidades/post-composer.tsx", {
    aislarEntrada: { reales: ["@/lib/comunidades/fallo-de-subida", "@vicino/shared"] },
    stubs: {
      ...stubs,
      react: pintor.react,
      "@/lib/comunidades/media": {
        MAX_IMAGENES_POR_PUBLICACION: 4,
        admitirImagenes: (_antes: File[], nuevas: File[]) => ({ imagenes: nuevas, aviso: "" }),
        subirImagenesComunidad: async () => { throw new Error(DEL_MOTOR.message); },
      },
    },
  });
  const cuadro = pintor.montar(PostComposer, {
    placeholder: "Escribe", communityId: OTRO, autorId: UID, etiquetaBoton: "Publicar",
    accionInteraccion: "publicar_post_comunidad", onEnviar: async () => null,
  });
  const [selector] = buscarPorProp(cuadro.arbol(), "type", "file");
  (selector?.onChange as (e: unknown) => void)({ target: { files: [new File(["x"], "foto.png", { type: "image/png" })], value: "" } });
  await cuadro.tocar("Publicar");
  for (let i = 0; i < 5; i++) await new Promise((listo) => setImmediate(listo));
  const pintado = JSON.stringify(cuadro.arbol());
  assert.match(pintado, /No se pudieron subir las imágenes\. Vuelve a intentarlo\./);
  assert.doesNotMatch(pintado, /violates|tabla_x/);
  comprobarReporte(sentry, "subirFotosDelMuro");
});

// El formulario de vender no se puede montar aqui (arrastrar, mapa, video): se
// mira que ningun archivo de los que cambiaron vuelva a pasar el texto crudo.
test("ningun archivo de estos devuelve ni pinta el message de un error tal cual", () => {
  const archivos = [
    ...new Set(CASOS.map((c) => c.archivo)),
    "app/(account)/historial/review/review-form.tsx",
    "app/(marketplace)/vender/product-form.tsx",
    "lib/chat/attachments.ts",
    "components/comunidades/post-composer.tsx",
  ];
  const crudo = /(?:return \{[^}]*(?:error|message): |setError\(|throw new Error\()[^;\n]*\b(?:error|err|insertError)\.message\b/;
  // Como mucho las que nadie pinta: signInWithPassword y signUp.
  const sinPantalla: Record<string, number> = { "app/(auth)/actions.ts": 2 };
  for (const archivo of archivos) {
    const crudas = readFileSync(path.join(WEB, archivo), "utf8").split(/\r?\n/).filter((linea) => crudo.test(linea));
    assert.ok(crudas.length <= (sinPantalla[archivo] ?? 0), `${archivo}:\n${crudas.join("\n")}`);
  }
});
