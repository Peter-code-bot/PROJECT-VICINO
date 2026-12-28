/**
 * La foto avisa a su pantalla que está ocupada, y la pantalla apaga sus botones.
 *
 * Si la foto desaparecía estando ocupada (Atrás con el recortador abierto o a
 * media subida) nadie retiraba el aviso y el registro se quedaba trabado.
 *
 * Regresar no detiene la subida: si al volver se elige otra, hay dos en marcha
 * y vale la última que se eligió, termine cuando termine.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const esperar = () => new Promise((seguir) => setTimeout(seguir, 5));
const NO_SE_SUBIO = "No se pudo subir la foto. Revisa tu conexión e inténtalo de nuevo.";

/** La pantalla que tiene la foto: lo que la foto le avisa y le entrega. */
function pantallaConFoto() {
  const avisos: boolean[] = [];
  const fotos: string[] = [];
  const descartes: Array<() => void> = [];
  let error = "";
  return {
    avisos, fotos, descartes,
    /** El aviso que se lee ahora mismo. */
    error: () => error,
    onError: (aviso: string) => { error = aviso; },
    ocupada: () => avisos.at(-1),
    onBusyChange: (busy: boolean) => { avisos.push(busy); },
  };
}

/**
 * Carga la foto real una sola vez: quien regresa y vuelve a entrar monta otra,
 * pero del mismo archivo. Cada subida se queda en marcha hasta que la prueba la termina.
 */
async function cargarFoto(auth: { data: { user: { id: string } | null }; error: object | null } = { data: { user: { id: "u1" } }, error: null }) {
  type Efecto = { deps: unknown[]; limpiar?: () => void };
  let enPantalla: { react: Record<string, unknown>; useEffect: (efecto: () => void, deps: unknown[]) => void };
  const delaQuePinta = (hook: string) => (...args: unknown[]) => (enPantalla.react[hook] as (...a: unknown[]) => unknown)(...args);
  const subidas: Array<{ url: string; ruta: string; terminar: (error?: Error) => Promise<void> }> = [];
  const borradas: string[] = [];
  const alBorrar: { error: Error | null } = { error: null };
  const direccion = (ruta: string) => `https://x.invalid/${ruta}`;
  const reportarError = espia<[unknown, object]>();
  const { AvatarInlineUpload } = await cargarReal<{ AvatarInlineUpload: (props: object) => unknown }>(
    "components/profile/avatar-inline-upload.tsx",
    {
      stubs: {
        react: {
          useState: delaQuePinta("useState"),
          useRef: delaQuePinta("useRef"),
          useCallback: (funcion: unknown) => funcion,
          useEffect: (efecto: () => void, deps: unknown[]) => enPantalla.useEffect(efecto, deps),
        },
        "next/dynamic": { default: () => "recortador" },
        "@/components/home/pestana-diferida": { bajarPestana: () => Object.assign(async () => null, { yaLlego: () => true }) },
        "@/lib/crop-image": { fileToDataURL: async () => "data:image/jpeg;base64,AA==" },
        "@/lib/observability/reportar": { reportarError },
        "@/lib/supabase/client": {
          createClient: () => ({
            auth: { getUser: async () => auth },
            storage: {
              from: (almacen: string) => ({
                upload: (ruta: string) => new Promise((listo) => {
                  subidas.push({ ruta: `${almacen}/${ruta}`, url: direccion(ruta), terminar: async (error) => { listo({ error: error ?? null }); await esperar(); } });
                }),
                getPublicUrl: (ruta: string) => ({ data: { publicUrl: direccion(ruta) } }),
                remove: async (rutas: string[]) => { borradas.push(...rutas.map((ruta) => `${almacen}/${ruta}`)); return { data: [], error: alBorrar.error }; },
              }),
            },
          }),
        },
      },
      aislarEntrada: { reales: ["@/lib/storage/cache", "@/lib/auth/falta-de-sesion", "@/lib/perfil/sin-sesion", "@/lib/perfil/avatar-limits"] },
      globales: {
        // El reintento espera segundo y medio; aquí, nada.
        setTimeout: (seguir: () => void) => setImmediate(seguir),
        console: { ...console, warn: () => undefined },
        window: { createImageBitmap: async () => ({ width: 10, height: 10, close() {} }) },
        document: {
          createElement: () => ({
            getContext: () => ({ drawImage() {} }),
            toBlob: (listo: (blob: Blob) => void) => listo(new Blob(["x"])),
          }),
        },
      },
    },
  );

  /** Como en React, primero corren las limpiezas y luego los efectos que cambiaron. */
  function montar(pantalla: ReturnType<typeof pantallaConFoto>, { conRecorte = false } = {}) {
    const pintor = pintorDeCliente();
    const efectos: Efecto[] = [];
    let turno = 0;
    let cambiaron: Array<{ numero: number; deps: unknown[]; efecto: () => void | (() => void) }> = [];
    const esta: typeof enPantalla = {
      react: pintor.react,
      useEffect: (efecto, deps) => {
        const numero = turno++;
        const antes = efectos[numero]?.deps;
        if (!antes || deps.some((dep, i) => !Object.is(dep, antes[i]))) cambiaron.push({ numero, deps, efecto });
      },
    };
    const vista = pintor.montar(AvatarInlineUpload, {
      initial: "A", avatarUrl: "", conRecorte,
      onError: pantalla.onError,
      onUploadSuccess: (foto: string, descartar: () => void) => { pantalla.fotos.push(foto); pantalla.descartes.push(descartar); },
      onBusyChange: pantalla.onBusyChange,
    });
    const pintar = () => {
      enPantalla = esta;
      turno = 0;
      cambiaron = [];
      const arbol = vista.arbol();
      for (const { numero } of cambiaron) efectos[numero]?.limpiar?.();
      for (const { numero, deps, efecto } of cambiaron) efectos[numero] = { deps, limpiar: efecto() ?? undefined };
      return arbol;
    };
    pintar();
    const recortador = () => buscarElementos(pintar(), "recortador")[0]!.props as { onCropComplete: (recorte: object) => void; onCancel: () => void };
    return {
      /** Elige una foto y deja que avance hasta el recortador o hasta la subida. */
      elegir: async () => {
        const alElegir = buscarElementos(pintar(), "input")[0]!.props!.onChange as (evento: object) => void;
        alElegir({ target: { value: "", files: [new File(["x"], "foto.jpg", { type: "image/jpeg" })] } });
        pintar();
        await esperar();
        pintar();
      },
      /** Acepta el encuadre, y ahí empieza a subirse. */
      recortar: async () => {
        recortador().onCropComplete({ type: "image", blob: new Blob(["x"]) });
        await esperar();
        pintar();
      },
      cancelarRecorte: () => { recortador().onCancel(); pintar(); },
      pintar,
      desaparecer: () => { for (const { limpiar } of efectos) limpiar?.(); },
    };
  }

  return { montar, subidas, borradas, alBorrar, reportarError };
}

for (const [caso, conRecorte] of [["con el recortador abierto", true], ["a media subida", false]] as const) {
  test(`si la foto desaparece ${caso}, la pantalla deja de estar ocupada`, async () => {
    const pantalla = pantallaConFoto();
    const { montar } = await cargarFoto();
    const foto = montar(pantalla, { conRecorte });
    await foto.elegir();
    assert.equal(pantalla.ocupada(), true);
    foto.desaparecer();
    assert.equal(pantalla.ocupada(), false, "la siguiente pantalla no se queda con los botones apagados");
  });
}

test("mientras sigue a la vista, no deja de estar ocupada entre un paso y otro", async () => {
  const pantalla = pantallaConFoto();
  const { montar, subidas } = await cargarFoto();
  const foto = montar(pantalla);
  await foto.elegir();
  assert.deepEqual(pantalla.avisos, [false, true]);
  await subidas[0]!.terminar();
  foto.pintar();
  assert.deepEqual(pantalla.avisos, [false, true, false]);
});

test("si se regresa a media subida y no se elige otra, la foto llega igual", async () => {
  const pantalla = pantallaConFoto();
  const { montar, subidas } = await cargarFoto();
  const anterior = montar(pantalla);
  await anterior.elegir();
  anterior.desaparecer();
  montar(pantalla);
  await subidas[0]!.terminar();
  assert.deepEqual(pantalla.fotos, [subidas[0]!.url]);
});

/** Se elige una foto, se regresa a media subida, se vuelve a entrar y se elige otra. */
async function dosFotosSubiendo() {
  const pantalla = pantallaConFoto();
  const { montar, ...almacen } = await cargarFoto();
  const anterior = montar(pantalla);
  await anterior.elegir();
  anterior.desaparecer();
  const nueva = montar(pantalla);
  assert.equal(pantalla.ocupada(), false, "se entra con los botones encendidos");
  await nueva.elegir();
  assert.equal(almacen.subidas.length, 2);
  return { pantalla, nueva, ...almacen };
}

test("con dos fotos subiendo, vale la última elegida aunque la primera termine después", async () => {
  const { pantalla, subidas } = await dosFotosSubiendo();
  await subidas[1]!.terminar();
  await subidas[0]!.terminar();
  assert.deepEqual(pantalla.fotos, [subidas[1]!.url]);
});

test("con dos fotos subiendo, que termine la primera no enseña esa ni apaga la que sigue", async () => {
  const { pantalla, nueva, subidas } = await dosFotosSubiendo();
  await subidas[0]!.terminar();
  assert.deepEqual(pantalla.fotos, []);
  assert.equal(pantalla.ocupada(), true, "la nueva sigue subiendo");
  await subidas[1]!.terminar();
  nueva.pintar();
  assert.deepEqual(pantalla.fotos, [subidas[1]!.url]);
  assert.equal(pantalla.ocupada(), false);
});

test("con dos fotos subiendo, si falla la primera su aviso no sale sobre la segunda", async () => {
  const { pantalla, subidas, reportarError } = await dosFotosSubiendo();
  await subidas[0]!.terminar(new Error("sin red"));
  await subidas[2]!.terminar(new Error("sin red"));
  assert.equal(pantalla.error(), "");
  assert.equal(reportarError.llamadas.length, 1, "el fallo se sigue reportando");
  await subidas[1]!.terminar();
  assert.deepEqual(pantalla.fotos, [subidas[1]!.url]);
});

test("si falla la única que se subía, el aviso sí sale", async () => {
  const pantalla = pantallaConFoto();
  const { montar, subidas } = await cargarFoto();
  await montar(pantalla).elegir();
  await subidas[0]!.terminar(new Error("sin red"));
  await subidas[1]!.terminar(new Error("sin red"));
  assert.equal(pantalla.error(), NO_SE_SUBIO);
});

/** Se regresa a media subida, se elige otra y la primera falla mientras se encuadra. */
async function fallaMientrasSeEncuadra() {
  const pantalla = pantallaConFoto();
  const { montar, subidas } = await cargarFoto();
  const anterior = montar(pantalla, { conRecorte: true });
  await anterior.elegir();
  await anterior.recortar();
  anterior.desaparecer();
  const nueva = montar(pantalla, { conRecorte: true });
  await nueva.elegir();
  await subidas[0]!.terminar(new Error("sin red"));
  await subidas[1]!.terminar(new Error("sin red"));
  return { pantalla, nueva, subidas };
}

test("si la primera falla mientras se encuadra la segunda, su aviso se quita al mandar la segunda", async () => {
  const { pantalla, nueva, subidas } = await fallaMientrasSeEncuadra();
  await nueva.recortar();
  assert.equal(pantalla.error(), "");
  await subidas[2]!.terminar();
  assert.deepEqual(pantalla.fotos, [subidas[2]!.url]);
  assert.equal(pantalla.error(), "");
});

test("si la primera falla y la segunda no se manda, el aviso se queda", async () => {
  const { pantalla, nueva } = await fallaMientrasSeEncuadra();
  nueva.cancelarRecorte();
  assert.equal(pantalla.error(), NO_SE_SUBIO);
});

for (const orden of [[0, 1], [1, 0]] as const) {
  test(`con dos fotos subiendo, la primera se borra del almacén y la que vale se queda (termina antes la ${orden[0] + 1})`, async () => {
    const { pantalla, subidas, borradas } = await dosFotosSubiendo();
    for (const cual of orden) await subidas[cual]!.terminar();
    assert.deepEqual(pantalla.fotos, [subidas[1]!.url]);
    assert.deepEqual(borradas, [subidas[0]!.ruta]);
  });
}

test("quien recibe la foto puede descartarla: se borra esa y ninguna más", async () => {
  const pantalla = pantallaConFoto();
  const { montar, subidas, borradas } = await cargarFoto();
  const foto = montar(pantalla);
  for (const vez of [0, 1]) {
    await foto.elegir();
    await subidas[vez]!.terminar();
    foto.pintar();
  }
  assert.deepEqual(borradas, [], "por sí sola no borra lo que entregó");
  pantalla.descartes[0]!();
  await esperar();
  assert.deepEqual(borradas, [subidas[0]!.ruta]);
});

test("si no se puede borrar una descartada, se reporta y la persona no ve un error", async () => {
  const pantalla = pantallaConFoto();
  const { montar, subidas, alBorrar, reportarError } = await cargarFoto();
  await montar(pantalla).elegir();
  await subidas[0]!.terminar();
  alBorrar.error = new Error("sin red");
  pantalla.descartes[0]!();
  await esperar();
  assert.equal(pantalla.error(), "");
  assert.deepEqual(reportarError.llamadas.map(([error]) => error), [alBorrar.error]);
});

for (const [caso, error, dice] of [
  ["con la sesión cerrada pide entrar", { name: "AuthSessionMissingError", status: 400 }, /^Tu sesión se cerró\. Entra otra vez para guardar\.$/],
  ["sin señal no dice que la sesión se cerró", { name: "AuthRetryableFetchError", status: 0 }, /Revisa tu conexión/],
] as const) {
  test(`${caso}, y no sube nada`, async () => {
    const pantalla = pantallaConFoto();
    const { montar, subidas } = await cargarFoto({ data: { user: null }, error });
    await montar(pantalla).elegir();
    assert.match(pantalla.error(), dice);
    assert.deepEqual(subidas, []);
    assert.equal(pantalla.ocupada(), false);
  });
}
