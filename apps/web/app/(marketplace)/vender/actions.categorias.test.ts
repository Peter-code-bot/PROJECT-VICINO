/**
 * La publicación y sus categorías se guardan en dos pasos. El segundo cambia la lista completa de una vez
 * (cambiar_categorias_de_publicacion). Si no queda, la publicación ya está guardada: la acción dice qué faltó y el
 * formulario termina con otro toque, con el mismo id.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { versionDePublicacion } from "./version-de-publicacion";

const UID = "00000000-0000-4000-8000-000000000001";
const PID = "00000000-0000-4000-8000-0000000000aa";
const SESION = "00000000-0000-4000-8000-0000000000bb";
const QUITADA = `https://proyecto.invalid/storage/v1/object/public/product-media/${UID}/quitada.jpg`;
// La principal no llega primero: el formulario la marca, no la ordena.
const ELEGIDAS = [{ slug: "postres", is_primary: false }, { slug: "comida", is_primary: true }];

const AHORA = "2026-12-28T10:00:00.123456+00:00";
const DESPUES = "2026-12-28T10:07:00.654321+00:00";
const FILA = {
  id: PID, slug: "pan-a1b2", categoria: "comida", tipo: "producto", estatus: "disponible", galeria_imagenes: [QUITADA], updated_at: AHORA,
  titulo: "Pan de muerto", descripcion: "", precio: 45.5, modo_precio: "precio", ubicacion: "Centro", tipo_entrega: "punto_encuentro", estado: null,
  color: null, precio_negociable: false, allow_appointments: false, appointment_start_time: null, appointment_end_time: null,
  appointment_duration_minutes: null, product_categories: [{ is_primary: true, categories: { slug: "comida", nombre: "Comida" } }],
};
/** La que tenía al abrir el formulario. */
const ABIERTA = versionDePublicacion(FILA);

type Fallo = { code: string; message: string; hint?: string };
const SIN_FUNCION: Fallo = { code: "PGRST202", message: "Could not find the function public.cambiar_categorias_de_publicacion in the schema cache" };
const CORTADA: Fallo = { code: "", message: "TypeError: fetch failed" };
const NO_DISPONIBLE: Fallo = { code: "22023", message: "Una de esas categorías ya no está disponible. Elige otra.", hint: "categoria_no_disponible" };

interface Caso {
  accion: "publicar" | "guardar";
  /** Lo que contesta la función. Sin nada, quedaron. */
  rpc?: Fallo;
  /** Qué paso falla al escribir las tablas a mano. */
  falla?: "leer" | "quitar" | "escribir";
  /** Las que tiene la base. */
  activas?: string[];
  /** Ese id ya se había guardado: es el segundo toque. */
  yaSalio?: boolean;
  /** Un formulario que no sabe quedarse abierto con la publicación ya guardada. */
  anterior?: boolean;
  /** La persona ya salió del formulario. */
  sinAbrir?: boolean;
  /** La sesión se cerró. */
  sinSesion?: boolean;
  /** Cómo estaba la publicación al abrir el formulario. */
  version?: string;
  /** Lo que ya es distinto al guardar. */
  yaCambio?: object;
  /** Lo que cambia entre que se lee y se escribe. */
  cambiaEnMedio?: object;
}

async function guardar({ accion, rpc, falla, activas = ["comida", "postres"], yaSalio = false, anterior = false, sinAbrir = false, sinSesion = false, version, yaCambio, cambiaEnMedio }: Caso) {
  const tabla: Array<[string, unknown?]> = [];
  /** La fecha que se exige al escribir la publicación. */
  const exigidas: unknown[] = [];
  let escrituras = 0;
  const llamadas: Array<[string, unknown]> = [];
  const revalidadas: string[] = [];
  const borradas: string[] = [];
  const despues: Array<() => Promise<void>> = [];
  const sentry = sentryEspia();
  let fila = { ...FILA, ...yaCambio };
  let enMedio = cambiaEnMedio;

  const desde = (nombre: string) => {
    let operacion = "leer";
    let exigida: unknown;
    const contestar = () => {
      if (nombre === "categories") {
        return falla === "leer" ? { data: null, error: CORTADA } : { data: activas.map((slug) => ({ id: `id-${slug}`, slug })), error: null };
      }
      if (nombre === "product_categories") return { data: null, error: falla === operacion ? CORTADA : null };
      if (nombre !== "products_services") return { data: null, error: null };
      if (operacion === "escribir" && yaSalio) {
        return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "products_services_pkey"' } };
      }
      if (operacion !== "cambiar") return { data: fila, error: null };
      if (enMedio) {
        fila = { ...fila, ...enMedio, updated_at: DESPUES };
        enMedio = undefined;
      }
      if (exigida !== undefined && exigida !== fila.updated_at) return { data: null, error: null };
      escrituras += 1;
      return { data: fila, error: null };
    };
    const anotar = (cual: string, valores?: unknown) => {
      operacion = cual;
      if (nombre === "product_categories") tabla.push(valores === undefined ? [cual] : [cual, valores]);
      return cadena;
    };
    const cadena = {
      eq: (columna: string, valor: unknown) => { if (columna === "updated_at") exigidas.push(exigida = valor); return cadena; },
      select: () => cadena, neq: () => cadena, in: () => cadena,
      insert: (valores: unknown) => anotar("escribir", valores),
      update: () => anotar("cambiar"),
      delete: () => anotar("quitar"),
      single: async () => contestar(), maybeSingle: async () => contestar(),
      then: (listo: (valor: unknown) => unknown) => Promise.resolve(contestar()).then(listo),
    };
    return cadena;
  };
  const cliente = {
    auth: { getUser: async () => ({ data: { user: sinSesion ? null : { id: UID } } }) },
    from: desde,
    rpc: (nombre: string, argumentos?: unknown) => {
      llamadas.push([nombre, argumentos]);
      const respuesta = Promise.resolve({
        data: nombre === "puede_capturar_interacciones_panel" ? true : null,
        error: nombre === "cambiar_categorias_de_publicacion" ? rpc ?? null : null,
      });
      return Object.assign(respuesta, { abortSignal: () => respuesta });
    },
  };
  const acciones = await cargarReal<typeof import("./actions")>("app/(marketplace)/vender/actions.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async (ruta: string) => { revalidadas.push(ruta); } },
      "@/lib/media/cleanup": { cleanupRemovedMedia: async (_cliente: unknown, urls: string[]) => { borradas.push(...urls); } },
      "next/server": { after: (hacer: () => Promise<void>) => { despues.push(hacer); } },
      "next/navigation": { redirect: (url: string) => { throw new Error(`redirect:${url}`); }, RedirectType: { replace: "replace" } },
      "@sentry/nextjs": sentry,
    },
  });
  const formData = new FormData();
  for (const [nombre, valor] of Object.entries({
    titulo: "Pan de muerto", precio: "45.50", modo_precio: "precio", tipo: "producto", tipo_entrega: "punto_encuentro",
    categories: JSON.stringify(ELEGIDAS), ubicacion_lat: "19.04", ubicacion_lng: "-98.21", estado: "", color: "", galeria_imagenes: "[]",
    ...(accion === "publicar" ? { publicacion_id: PID, sesion_interacciones: SESION } : {}),
    ...(anterior ? {} : { termina_lo_que_falte: "1" }),
    ...(sinAbrir ? { sin_abrir: "1" } : {}),
    ...(version === undefined ? {} : { version }),
  })) formData.set(nombre, valor);
  let fin: unknown;
  try {
    fin = accion === "publicar" ? await acciones.createProduct(formData) : await acciones.updateProductFull(PID, formData);
  } catch (error) { fin = (error as Error).message; }
  for (const hacer of despues) await hacer();
  return {
    fin, tabla, revalidadas, borradas, llamadas, exigidas, escrituras,
    funcion: llamadas.filter(([nombre]) => nombre === "cambiar_categorias_de_publicacion").map(([, argumentos]) => argumentos),
    avisos: [...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas],
  };
}

const RUTAS = ["/perfil", "/", "/seller/listings"];
const A_LA_FICHA = { publicar: "redirect:/comida/pan-a1b2?from=publication&nueva=1", guardar: "redirect:/comida/pan-a1b2?from=publication" };
const FALTAN = {
  publicar: "Tu publicación ya salió, pero faltó guardar sus categorías. Vuelve a tocar «Publicar» para terminar: no saldrá repetida.",
  guardar: "Se guardó todo menos las categorías. Vuelve a tocar «Guardar» para terminar.",
};

for (const accion of ["publicar", "guardar"] as const) {
  test(`al ${accion}, manda la lista completa con la principal primero y no toca la tabla`, async () => {
    const { fin, funcion, tabla, avisos } = await guardar({ accion });
    assert.equal(fin, A_LA_FICHA[accion]);
    assert.deepEqual(funcion, [{ p_publicacion: PID, p_categorias: ["comida", "postres"] }]);
    assert.deepEqual([tabla, avisos], [[], []]);
  });

  test(`al ${accion}, quien ya salió del formulario no abre la ficha, y todo queda hecho`, async () => {
    const { fin, funcion, revalidadas } = await guardar({ accion, sinAbrir: true });
    assert.deepEqual([fin, funcion.length, revalidadas], [{ guardada: true }, 1, RUTAS]);
    // Si falta algo, se dice igual.
    assert.deepEqual((await guardar({ accion, sinAbrir: true, rpc: CORTADA })).fin, { error: FALTAN[accion], guardada: true });
  });

  test(`al ${accion} con la sesión cerrada se va a entrar, y quien ya salió del formulario se queda donde está`, async () => {
    const aEntrar = await guardar({ accion, sinSesion: true });
    assert.match(String(aEntrar.fin), /^redirect:\/login\?/);
    const seQueda = await guardar({ accion, sinSesion: true, sinAbrir: true });
    assert.deepEqual([seQueda.fin, seQueda.escrituras, seQueda.llamadas], [{ error: "Tu sesión se cerró. Entra otra vez." }, 0, []]);
  });

  test(`al ${accion}, si la base todavía no tiene la función, escribe las categorías como antes`, async () => {
    const { fin, tabla, avisos } = await guardar({ accion, rpc: SIN_FUNCION });
    assert.equal(fin, A_LA_FICHA[accion]);
    assert.deepEqual(tabla, [
      ...(accion === "guardar" ? [["quitar"]] : []),
      ["escribir", [
        { product_id: PID, categoria_id: "id-comida", is_primary: true },
        { product_id: PID, categoria_id: "id-postres", is_primary: false },
      ]],
    ]);
    assert.deepEqual(avisos, []);
  });

  test(`al ${accion}, si las categorías no quedan, lo dice ahí mismo y lo demás queda hecho`, async () => {
    const { fin, revalidadas, borradas, avisos, llamadas } = await guardar({ accion, rpc: CORTADA });
    assert.deepEqual(fin, { error: FALTAN[accion], guardada: true });
    // La publicación sí cambió: lo que se ve de ella se actualiza igual que si hubiera terminado.
    assert.deepEqual(revalidadas, RUTAS);
    assert.deepEqual(borradas, accion === "guardar" ? [QUITADA] : []);
    const nombres = llamadas.map(([nombre]) => nombre);
    for (const paso of ["avanzar_alta_vendedor", "registrar_interaccion_panel"]) assert.equal(nombres.includes(paso), accion === "publicar", paso);
    // A Sentry va cuál publicación y qué código; nada de lo que escribió la persona.
    assert.deepEqual(avisos.map(([, contexto]) => contexto), [{
      tags: { action: "syncProductCategories", step: "rpc", mode: accion === "publicar" ? "create" : "update" },
      contexts: { product: { id: PID }, supabase: { code: "" } },
    }]);
  });

  test(`al ${accion}, sin la función y con un fallo a la mitad, también lo dice`, async () => {
    for (const falla of ["leer", "escribir", ...(accion === "guardar" ? ["quitar" as const] : [])] as const) {
      const { fin, avisos } = await guardar({ accion, rpc: SIN_FUNCION, falla });
      assert.deepEqual([fin, avisos.length], [{ error: FALTAN[accion], guardada: true }, 1], falla);
    }
  });
}

test("si una categoría ya no está disponible, pide elegir otra: repetir no serviría", async () => {
  const aviso = {
    publicar: "Tu publicación ya salió, pero una de sus categorías ya no está disponible. Elige otra y vuelve a tocar «Publicar»: no saldrá repetida.",
    guardar: "Se guardó todo menos las categorías: una ya no está disponible. Elige otra y vuelve a tocar «Guardar».",
  };
  for (const accion of ["publicar", "guardar"] as const) {
    assert.deepEqual((await guardar({ accion, rpc: NO_DISPONIBLE })).fin, { error: aviso[accion], guardada: true });
    for (const activas of [["comida"], []]) {
      assert.deepEqual((await guardar({ accion, rpc: SIN_FUNCION, activas })).fin, { error: aviso[accion], guardada: true }, activas.join());
    }
  }
});

test("el segundo toque en «Publicar» termina la misma publicación y abre su ficha como recién publicada", async () => {
  const { fin, funcion, llamadas } = await guardar({ accion: "publicar", yaSalio: true });
  assert.equal(fin, A_LA_FICHA.publicar);
  assert.deepEqual((await guardar({ accion: "publicar", yaSalio: true, sinAbrir: true })).fin, { guardada: true });
  assert.deepEqual(funcion, [{ p_publicacion: PID, p_categorias: ["comida", "postres"] }]);
  assert.ok(!llamadas.some(([nombre]) => nombre === "registrar_interaccion_panel"), "publicar se cuenta una vez");
  // Si vuelve a fallar, sigue hablando de publicar.
  assert.deepEqual((await guardar({ accion: "publicar", yaSalio: true, rpc: CORTADA })).fin, { error: FALTAN.publicar, guardada: true });
});

test("un formulario que no sabe quedarse abierto sigue de largo, y a Sentry le llega", async () => {
  for (const accion of ["publicar", "guardar"] as const) {
    const { fin, avisos } = await guardar({ accion, rpc: CORTADA, anterior: true });
    assert.deepEqual([fin, avisos.length], [A_LA_FICHA[accion], 1]);
  }
});

const CAMBIO = {
  error: "Esta publicación cambió después de que abriste este formulario, quizá en otra pestaña o teléfono. Para dejar lo que ves aquí, vuelve a tocar «Guardar». Para ver cómo quedó, toca «Actualizar»: se borra lo que cambiaste aquí.",
  cambio: true,
};

test("si la publicación cambió después de abrir el formulario, avisa y no escribe nada", async () => {
  for (const caso of [{ yaCambio: { titulo: "Pan de feria" } }, { cambiaEnMedio: { titulo: "Pan de feria" } }]) {
    const { fin, escrituras, borradas, funcion, revalidadas } = await guardar({ accion: "guardar", version: ABIERTA, ...caso });
    assert.deepEqual([fin, escrituras, borradas, funcion, revalidadas], [CAMBIO, 0, [], [], []]);
  }
});

test("una vista mueve la fecha pero no lo que se edita: se guarda sin avisar", async () => {
  const antes = await guardar({ accion: "guardar", version: ABIERTA, yaCambio: { updated_at: DESPUES } });
  assert.deepEqual([antes.fin, antes.exigidas], [A_LA_FICHA.guardar, [DESPUES]]);
  const enMedio = await guardar({ accion: "guardar", version: ABIERTA, cambiaEnMedio: {} });
  assert.deepEqual([enMedio.fin, enMedio.exigidas, enMedio.escrituras], [A_LA_FICHA.guardar, [AHORA, DESPUES], 1]);
});

test("si no cambió, guarda; y un formulario que no dice cómo estaba, guarda como siempre", async () => {
  const igual = await guardar({ accion: "guardar", version: ABIERTA });
  assert.deepEqual([igual.fin, igual.exigidas], [A_LA_FICHA.guardar, [AHORA]]);
  for (const version of [undefined, ""]) {
    const { fin, exigidas } = await guardar({ accion: "guardar", version, yaCambio: { titulo: "Pan de feria" } });
    assert.deepEqual([fin, exigidas], [A_LA_FICHA.guardar, []]);
  }
});

test("la versión cambia con cada cosa que se edita, y no con las categorías en otro orden ni con lo demás", () => {
  for (const cambio of [
    { titulo: "Otro" }, { descripcion: "Con azúcar" }, { precio: 46 }, { modo_precio: "cotizacion" }, { ubicacion: "Cholula" }, { tipo_entrega: "acordar_chat" },
    { estado: "nuevo" }, { color: "Rojo" }, { precio_negociable: true }, { allow_appointments: true }, { appointment_start_time: "09:00" },
    { appointment_end_time: "18:00" }, { appointment_duration_minutes: 30 }, { galeria_imagenes: [] },
    { product_categories: [{ is_primary: true, categories: { slug: "postres" } }] },
    { product_categories: [{ is_primary: false, categories: { slug: "comida" } }] },
  ]) assert.notEqual(versionDePublicacion({ ...FILA, ...cambio }), ABIERTA, JSON.stringify(cambio));
  assert.equal(versionDePublicacion({ ...FILA, updated_at: DESPUES, estatus: "pausado" } as typeof FILA), ABIERTA);
  const [comida, postres] = [{ is_primary: true, categories: { slug: "comida" } }, { is_primary: false, categories: { slug: "postres" } }];
  assert.equal(
    versionDePublicacion({ ...FILA, product_categories: [comida, postres] }),
    versionDePublicacion({ ...FILA, product_categories: [postres, comida] }),
  );
});
