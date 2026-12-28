/**
 * Publicar con fotos. Las fotos se suben desde el navegador ANTES de llamar a la acción, así
 * que todo lo que la acción rechace después cuesta la subida: se quitan del almacén y el
 * siguiente intento las sube otra vez.
 *
 * Aquí el formulario real se envía con fotos pendientes y un almacén de mentira que anota
 * qué se sube y qué se quita. Lo que la acción hace con cada campo lo prueban
 * scripts/test-listing-actions.cjs y scripts/test-product-optional-actions.cjs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { MAX_PRODUCT_MEDIA, VIDEO_MAX_SECONDS } from "../../../lib/media/product-media-policy";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const CAMPOS = {
  titulo: "Pan de prueba", descripcion: "", tipo: "producto", color: "", ubicacion: "Zona de prueba",
  categories: JSON.stringify([{ slug: "comida", is_primary: true }]),
};
const VALORES = {
  id: "p1", titulo: "Pan de prueba", descripcion: "", precio: 25, tipo: "producto", tipo_entrega: "punto_encuentro",
  categories: [{ slug: "comida", is_primary: true }], ubicacion: "Zona de prueba", ubicacion_lat: 19.04, ubicacion_lng: -98.21,
  galeria_imagenes: [], version: "la-que-abrio",
};

/** Las props de los elementos que traen esa prop: el recortador y el mapa no se exportan. */
function conProp(nodo: unknown, prop: string): Array<Record<string, unknown>> {
  if (Array.isArray(nodo)) return nodo.flatMap((hijo) => conProp(hijo, prop));
  if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return [];
  const props = (nodo as { props?: Record<string, unknown> }).props ?? {};
  return [...(prop in props ? [props] : []), ...conProp(props.children, prop)];
}

interface Opciones {
  mode?: "create" | "edit";
  /** Lo que la persona escribió, encima de CAMPOS. */
  campos?: Record<string, string>;
  /** Qué subida falla, contando desde 1. */
  fallaLaSubida?: number;
  /** La primera subida no termina hasta soltarSubida(): red lenta. */
  subidaLenta?: boolean;
  /** Lo que nunca contesta: la subida número n (desde 1), el primer guardado o la limpieza. */
  seCuelga?: { subida?: number; guardar?: boolean; limpieza?: boolean };
  /** El guardado sale y no trae respuesta: se cortó, o el servidor contestó otra cosa. */
  sinRespuesta?: boolean;
  /** La limpieza contesta con un error. */
  fallaLaLimpieza?: boolean;
  /** Qué subida contesta que ese archivo ya está, contando desde 1. */
  yaEstaba?: number;
  /** La primera vez, ese archivo no se puede leer para compararlo. */
  noSePuedeComparar?: boolean;
  /** Lo que se averigua después de un fallo: si fue porque la sesión se cerró. */
  sesionCerrada?: () => Promise<boolean>;
}

const NUNCA = new Promise<never>(() => {});

async function montar({ mode = "create", campos = {}, fallaLaSubida, subidaLenta = false, seCuelga = {}, sinRespuesta = false, fallaLaLimpieza = false, yaEstaba, noSePuedeComparar = false, sesionCerrada = async () => false }: Opciones = {}) {
  const pintor = pintorDeCliente();
  const escrito: Record<string, string> = { ...CAMPOS, ...campos };
  const recibidos: FormData[] = [];
  const respuestas: Array<{ error: string; guardada?: true; cambio?: true } | undefined> = [];
  const subidas: string[] = [];
  const quitadas: string[] = [];
  const envios: unknown[] = [];
  const progresos: string[] = [];
  const plazosDeLectura: unknown[] = [];
  let selecciones = 0;
  let entradas = 0;
  let recargas = 0;
  let falla = fallaLaSubida;
  let soltarSubida = () => {};
  let cortarGuardado = () => {};
  const subidaSuelta = subidaLenta ? new Promise<void>((soltar) => { soltarSubida = soltar; }) : Promise.resolve();

  const accion = async (formData: FormData) => {
    recibidos.push(formData);
    progresos.push(progreso());
    if (seCuelga.guardar && recibidos.length === 1) await new Promise((_, cortar) => { cortarGuardado = () => cortar(new TypeError("Failed to fetch")); });
    if (sinRespuesta) throw new Error("An unexpected response was received from the server.");
    return respuestas.shift();
  };
  const almacen = {
    upload: async (ruta: string) => {
      subidas.push(ruta);
      progresos.push(progreso());
      if (subidas.length === seCuelga.subida) await NUNCA;
      if (subidas.length === 1) await subidaSuelta;
      if (subidas.length === falla) return { error: { message: "Failed to fetch" } };
      if (subidas.length === yaEstaba) return { error: { statusCode: "409", message: "The resource already exists" } };
      return { error: null };
    },
    getPublicUrl: (ruta: string) => ({ data: { publicUrl: `https://proyecto.invalid/storage/v1/object/public/product-media/${ruta}` } }),
    remove: async (rutas: string[]) => {
      quitadas.push(...rutas);
      if (seCuelga.limpieza) await NUNCA;
      return { error: fallaLaLimpieza ? { message: "Failed to fetch" } : null };
    },
  };
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: {
        ...pintor.react,
        startTransition: (envio: () => unknown) => { envios.push(envio()); },
        useId: () => "id",
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/dynamic": { default: () => () => null },
      "@/lib/supabase/client": { createClient: () => ({ storage: { from: () => almacen } }) },
      "@/lib/media/read-stored-media": {
        readStoredMedia: async (_url: string, _tope: number, _pedir: unknown, plazo: unknown) => {
          plazosDeLectura.push(plazo);
          if (noSePuedeComparar && plazosDeLectura.length === 1) throw new TypeError("Failed to fetch");
          return new Blob(["uno"], { type: "image/jpeg" });
        },
      },
      "@/lib/auth/sesion-cerrada": { seCerroLaSesion: sesionCerrada, irAEntrar: () => { entradas += 1; } },
      "./actions": { createProduct: accion, updateProductFull: (_id: string, formData: FormData) => accion(formData) },
    },
    aislarEntrada: {
      reales: [
        "./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/accion-de-otra-version", "@/lib/auth/con-tope", "@/lib/geo/ubicacion-publica",
        "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils", "@/lib/errores/traducir", "@/lib/next-navigation-error", "@/lib/storage/cache",
      ],
    },
    globales: {
      // Lo que new FormData(formulario) leería de los campos.
      FormData: class {
        constructor() {
          const datos = new FormData();
          for (const [nombre, valor] of Object.entries(escrito)) datos.set(nombre, valor);
          return datos;
        }
      },
      window: { location: { reload: () => { recargas += 1; } } },
      requestAnimationFrame: (hacer: () => void) => hacer(),
    },
  });
  const pintado = pintor.montar(ProductForm, { userId: "v1", mode, decimalesAproximada: 2, initialValues: VALORES });
  /** El renglón que se anuncia bajo el botón. */
  function progreso(): string {
    return textoDe(conProp(pintado.arbol(), "role").find((props) => props.role === "status")?.children);
  }
  const enviar = () => {
    const [formulario] = buscarElementos(pintado.arbol(), "form");
    (formulario?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => {}, currentTarget: null });
  };
  return {
    escrito, recibidos, respuestas, subidas, quitadas, progresos, progreso, plazosDeLectura,
    leer: () => textoDe(pintado.arbol()),
    /** Pasa una foto por el recortador, como al elegirla. */
    agregarFoto: (nombre: string) => {
      const [recortador] = conProp(pintado.arbol(), "onCropComplete");
      (recortador?.onCropComplete as (resultado: object) => void)({ type: "image", blob: new Blob([nombre], { type: "image/jpeg" }) });
    },
    agregarVideo: (nombre: string) => {
      const [recortador] = conProp(pintado.arbol(), "onCropComplete");
      (recortador?.onCropComplete as (resultado: object) => void)({
        type: "video", file: new File([nombre], `${nombre}.mp4`, { type: "video/mp4" }), portada: new Blob([nombre], { type: "image/jpeg" }),
      });
    },
    /** La pregunta de publicar sin foto está a la vista. */
    pregunta: () => conProp(pintado.arbol(), "onOpenChange").some((props) => props.open === true),
    cerrarPregunta: () => (conProp(pintado.arbol(), "onOpenChange")[0]?.onOpenChange as (abierta: boolean) => void)(false),
    responder: async (texto: string) => {
      const archivos = buscarElementos(pintado.arbol(), "input").find((campo) => campo.props?.type === "file");
      (archivos?.props?.ref as { current: unknown }).current = { click: () => { selecciones += 1; } };
      const [formulario] = buscarElementos(pintado.arbol(), "form");
      (formulario?.props?.ref as { current: unknown }).current = {};
      const boton = conProp(pintado.arbol(), "onClick").find((props) => textoDe(props.children) === texto);
      (boton?.onClick as () => void)();
      await Promise.all(envios.splice(0));
    },
    /** Cuántas veces se abrió el selector de archivos. */
    selecciones: () => selecciones,
    /** Cuántas veces se fue a entrar. */
    entradas: () => entradas,
    recargas: () => recargas,
    botones: () => pintado.botones(),
    tocar: pintado.tocar,
    yaNoFalla: () => { falla = undefined; },
    soltarSubida: () => soltarSubida(),
    /** El guardado que no contestaba se cae al fin. */
    cortarGuardado: () => cortarGuardado(),
    enviarSinEsperar: enviar,
    /** Toca Publicar y vuelve sin esperar a que termine. */
    empezarAEnviar: async () => {
      enviar();
      await seguir();
    },
    terminarDeEnviar: () => Promise.all(envios.splice(0)),
    /** Las fotos que se ven en el formulario; quitar(n) toca la X de la foto n. */
    fotos: () => conProp(pintado.arbol(), "onRemove").length,
    quitar: (n: number) => (conProp(pintado.arbol(), "onRemove")[n]?.onRemove as () => void)(),
    /**
     * Toca el botón de la cabecera con un formulario como el que da ese navegador. Sin
     * navegador nadie llena la ref: se toma del árbol y se le pone uno de mentira.
     */
    tocarBoton: async (formularioDelNavegador: object) => {
      const [formulario] = buscarElementos(pintado.arbol(), "form");
      (formulario?.props?.ref as { current: unknown }).current = formularioDelNavegador;
      await pintado.tocar(mode === "edit" ? "Guardar" : "Publicar");
      await Promise.all(envios.splice(0));
    },
    /** El formulario no deja tocar sus campos. */
    cerrado: () => buscarElementos(pintado.arbol(), "form")[0]?.props?.inert === true,
    aviso: () => textoDe(conProp(pintado.arbol(), "role").find((props) => props.role === "alert")?.children).replace("⚠️", "").trim(),
    /** El botón de la cabecera se puede volver a tocar. */
    listo: () => pintado.botones().includes(mode === "edit" ? "Guardar" : "Publicar"),
    enviar: async () => {
      enviar();
      await Promise.all(envios.splice(0));
    },
    /** Dos toques seguidos, sin esperar al primero. */
    enviarDosVeces: async () => {
      enviar();
      enviar();
      await Promise.all(envios.splice(0));
    },
    galeria: (envio: number) => JSON.parse(String(recibidos[envio]?.get("galeria_imagenes"))) as string[],
  };
}

const seguir = () => new Promise((listo) => setImmediate(listo));

test("lo que la acción rechazaría por un campo se avisa antes de subir las fotos", async () => {
  const casos: Array<[Record<string, string>, RegExp]> = [
    // Pasa el minLength del campo, y la acción lo cuenta sin los espacios.
    [{ titulo: "  a  " }, /^Escribe el título: mínimo 3 letras\.$/],
    [{ categories: JSON.stringify([{ slug: "comida", is_primary: true }, { slug: "educacion", is_primary: false }]) }, /es una categoría de servicio/],
  ];
  for (const [campos, aviso] of casos) {
    const formulario = await montar({ campos });
    formulario.agregarFoto("uno");
    formulario.agregarFoto("dos");
    await formulario.enviar();
    assert.match(formulario.aviso(), aviso);
    assert.deepEqual([formulario.subidas.length, formulario.recibidos.length], [0, 0], `${JSON.stringify(campos)}: no se sube ni se envía nada`);
    assert.ok(formulario.listo(), "se puede corregir y volver a tocar Publicar");

    // Corregido, sale con sus dos fotos, subidas una sola vez.
    Object.assign(formulario.escrito, CAMPOS);
    await formulario.enviar();
    assert.equal(formulario.aviso(), "");
    assert.deepEqual([formulario.subidas.length, formulario.recibidos.length, formulario.galeria(0).length], [2, 1, 2]);
  }
});

test("al editar no se frena lo que la acción no revisa", async () => {
  // La acción de editar no cruza el tipo con las categorías ni toca un título vacío.
  const formulario = await montar({
    mode: "edit",
    campos: { titulo: "", categories: JSON.stringify([{ slug: "educacion", is_primary: true }]) },
  });
  formulario.agregarFoto("uno");
  await formulario.enviar();
  assert.deepEqual([formulario.aviso(), formulario.subidas.length, formulario.recibidos.length], ["", 1, 1]);

  // Lo que sí revisa, se avisa igual que al publicar.
  const conTituloCorto = await montar({ mode: "edit", campos: { titulo: " a " } });
  conTituloCorto.agregarFoto("uno");
  await conTituloCorto.enviar();
  assert.deepEqual([conTituloCorto.aviso(), conTituloCorto.subidas.length, conTituloCorto.recibidos.length], ["Escribe el título: mínimo 3 letras.", 0, 0]);
});

for (const [mode, dice] of [
  ["create", /^Tu sesión se cerró\. Entra otra vez para publicar\. Lo que escribiste se queda guardado/],
  ["edit", /^Tu sesión se cerró\. Entra otra vez para guardar/],
] as const) {
  test(`si las fotos no suben porque la sesión se cerró, lo dice y deja entrar (${mode})`, async () => {
    const formulario = await montar({ mode, fallaLaSubida: 1, sesionCerrada: async () => true });
    formulario.agregarFoto("uno");
    await formulario.enviar();
    assert.match(formulario.aviso(), dice);
    assert.ok(formulario.listo());
    await formulario.tocar("Entrar");
    assert.equal(formulario.entradas(), 1);
  });
}

for (const mode of ["create", "edit"] as const) {
  test(`con las fotos ya subidas y la sesión cerrada, no pide repetir: deja entrar (${mode})`, async () => {
    const formulario = await montar({ mode, sinRespuesta: true, sesionCerrada: async () => true });
    formulario.agregarFoto("uno");
    await formulario.enviar();
    assert.equal(formulario.recibidos.length, 1, "la foto subió y lo que falló fue guardar");
    assert.match(formulario.aviso(), /^Tu sesión se cerró\. Entra otra vez/);
    assert.deepEqual(formulario.quitadas, [], "pudo quedar guardada: la foto no se quita");
    await formulario.tocar("Entrar");
    assert.equal(formulario.entradas(), 1);

    const conSesion = await montar({ mode, sinRespuesta: true });
    conSesion.agregarFoto("uno");
    await conSesion.enviar();
    assert.match(conSesion.aviso(), /^No pudimos confirmar si se/);
  });
}

test("averiguar si la sesión se cerró no retrasa el aviso ni pisa el del intento siguiente", async () => {
  let contestar: (cerrada: boolean) => void = () => {};
  const formulario = await montar({ fallaLaSubida: 1, sesionCerrada: () => new Promise((bien) => { contestar = bien; }) });
  formulario.agregarFoto("uno");
  await formulario.empezarAEnviar();
  assert.equal(formulario.aviso(), "No pudimos subir uno de los archivos. Inténtalo de nuevo.");
  assert.ok(formulario.listo(), "se puede volver a tocar sin esperar");
  formulario.escrito.titulo = "a";
  formulario.enviarSinEsperar();
  await seguir();
  assert.equal(formulario.aviso(), "Escribe el título: mínimo 3 letras.");
  contestar(true);
  await formulario.terminarDeEnviar();
  assert.equal(formulario.aviso(), "Escribe el título: mínimo 3 letras.");
});

test("si la subida de una foto falla a la mitad, no se publica a medias y el reintento sale completo", async () => {
  const formulario = await montar({ fallaLaSubida: 2 });
  for (const foto of ["uno", "dos", "tres"]) formulario.agregarFoto(foto);
  await formulario.enviar();
  assert.equal(formulario.aviso(), "No pudimos subir uno de los archivos. Inténtalo de nuevo.");
  assert.equal(formulario.recibidos.length, 0, "con una foto sin subir no se llama a la acción");
  // La que sí subió se quita del almacén: nadie la va a usar si la persona se va.
  assert.deepEqual(formulario.quitadas, [formulario.subidas[0]]);
  assert.ok(formulario.listo(), "el botón vuelve a estar listo, con lo escrito y las tres fotos en su sitio");

  formulario.yaNoFalla();
  await formulario.enviar();
  assert.equal(formulario.aviso(), "");
  assert.equal(formulario.recibidos.length, 1);
  // Cada foto conserva su ruta entre intentos, y la galería sale en el orden en que se eligieron.
  const [primera, segunda, , , tercera] = formulario.subidas;
  assert.deepEqual(formulario.subidas.slice(2, 4), [primera, segunda]);
  assert.deepEqual(formulario.galeria(0).map((url) => url.split("/product-media/")[1]), [primera, segunda, tercera]);
  assert.equal(new Set(formulario.galeria(0)).size, 3);
});

test("dos toques seguidos en Publicar mandan un solo envío", async () => {
  const formulario = await montar();
  formulario.agregarFoto("uno");
  await formulario.enviarDosVeces();
  assert.deepEqual([formulario.subidas.length, formulario.recibidos.length], [1, 1]);

  const alEditar = await montar({ mode: "edit" });
  await alEditar.enviarDosVeces();
  assert.equal(alEditar.recibidos.length, 1);
});

test("mientras se publica, el formulario no admite cambios que ya no saldrían", async () => {
  const formulario = await montar({ subidaLenta: true });
  formulario.agregarFoto("uno");
  formulario.agregarFoto("dos");
  assert.equal(formulario.cerrado(), false);

  await formulario.empezarAEnviar();
  // Lo que se manda se leyó al tocar Publicar. Con la primera foto subiendo, quitar la segunda
  // la borraba de la pantalla y la publicación salía con las dos.
  formulario.quitar(1);
  assert.equal(formulario.fotos(), 2, "la foto que va a salir sigue a la vista");
  assert.equal(formulario.cerrado(), true);
  formulario.respuestas.push({ error: "Aviso sintético de la acción" });
  formulario.soltarSubida();
  await formulario.terminarDeEnviar();
  assert.equal(formulario.galeria(0).length, formulario.fotos(), "sale lo que se ve");

  // Con el aviso de la acción en pantalla se puede volver a cambiar todo.
  assert.equal(formulario.aviso(), "Aviso sintético de la acción");
  assert.equal(formulario.cerrado(), false);
  formulario.quitar(1);
  assert.equal(formulario.fotos(), 1);
  await formulario.enviar();
  assert.equal(formulario.galeria(1).length, 1);
});

test("el botón de la cabecera envía también donde el navegador no tiene requestSubmit", async () => {
  // El Safari de iOS 15, que la app admite (desde el 15.4), no lo trae:
  // llegó en el 16. Ahí tocar Publicar lanzaba un TypeError y el botón se quedaba en «Publicando…».
  const camposValidos = { reportValidity: () => true };
  for (const mode of ["create", "edit"] as const) {
    const formulario = await montar({ mode });
    formulario.agregarFoto("uno");
    await formulario.tocarBoton(camposValidos);
    assert.deepEqual([formulario.subidas.length, formulario.recibidos.length], [1, 1], mode);
  }

  // Con un campo inválido el navegador lo señala y no se envía nada.
  const conCampoInvalido = await montar();
  await conCampoInvalido.tocarBoton({ reportValidity: () => false, querySelector: () => null });
  assert.equal(conCampoInvalido.recibidos.length, 0);
  assert.ok(conCampoInvalido.listo());
});

test("mientras sube, dice qué va subiendo y después que está guardando", async () => {
  const formulario = await montar();
  formulario.agregarFoto("uno");
  formulario.agregarVideo("clip");
  formulario.agregarFoto("dos");
  formulario.respuestas.push({ error: "Aviso sintético de la acción" });
  formulario.enviarSinEsperar();
  // React guarda hasta el final lo que cambia en la parte síncrona de una transición: puesto ahí, no se vería.
  assert.equal(formulario.progreso(), "");
  await formulario.terminarDeEnviar();
  // La portada del video también es una subida.
  assert.deepEqual(formulario.progresos, ["Subiendo foto 1 de 2", "Subiendo video", "Subiendo video", "Subiendo foto 2 de 2", "Guardando…"]);
  assert.equal(formulario.progreso(), "", "al terminar no se queda el último renglón");
});

test("si una foto se cuelga, el formulario vuelve con todo en su sitio y se puede reintentar", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const formulario = await montar({ seCuelga: { subida: 2 } });
  for (const foto of ["uno", "dos", "tres"]) formulario.agregarFoto(foto);
  await formulario.empezarAEnviar();
  t.mock.timers.tick(89_999);
  await seguir();
  assert.equal(formulario.cerrado(), true, "una foto en una red lenta todavía puede terminar");
  t.mock.timers.tick(1);
  await formulario.terminarDeEnviar();
  assert.equal(formulario.aviso(), "Una foto tardó demasiado en subir. Revisa tu conexión y vuelve a tocar «Publicar»: lo que escribiste y tus fotos siguen aquí.");
  assert.deepEqual([formulario.listo(), formulario.cerrado(), formulario.fotos(), formulario.recibidos.length], [true, false, 3, 0]);

  // Lo que ya subió se queda: con mala señal, borrarlo haría que nunca se juntaran todas.
  assert.deepEqual(formulario.quitadas, []);
  await formulario.enviar();
  assert.deepEqual([formulario.aviso(), formulario.recibidos.length, new Set(formulario.galeria(0)).size], ["", 1, 3]);
  const [, segunda] = formulario.subidas;
  assert.deepEqual([formulario.subidas.length, formulario.subidas[2]], [4, segunda], "la primera no se sube otra vez");
});

test("una foto que termina de subir después del tope ya no se vuelve a subir", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const formulario = await montar({ subidaLenta: true });
  formulario.agregarFoto("uno");
  formulario.agregarFoto("dos");
  await formulario.empezarAEnviar();
  t.mock.timers.tick(90_000);
  await formulario.terminarDeEnviar();
  assert.match(formulario.aviso(), /tardó demasiado en subir/);

  formulario.soltarSubida();
  await seguir();
  await formulario.enviar();
  assert.deepEqual([formulario.aviso(), formulario.recibidos.length, formulario.subidas.length], ["", 1, 2]);
  assert.equal(new Set(formulario.galeria(0)).size, 2);
});

test("un video que termina de subir después del tope sale con su portada", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const formulario = await montar({ subidaLenta: true });
  formulario.agregarVideo("clip");
  await formulario.empezarAEnviar();
  t.mock.timers.tick(240_000);
  await formulario.terminarDeEnviar();
  formulario.soltarSubida();
  await seguir();
  await formulario.enviar();
  const [video, portada] = formulario.subidas;
  assert.deepEqual([formulario.aviso(), formulario.recibidos.length, formulario.subidas.length], ["", 1, 2]);
  assert.equal(portada, video?.replace(/\.[^.]+$/, "_thumb.jpg"));
});

test("si la subida lenta termina durante el reintento, se sigue con ella", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const formulario = await montar({ subidaLenta: true, seCuelga: { subida: 2 } });
  formulario.agregarFoto("uno");
  await formulario.empezarAEnviar();
  t.mock.timers.tick(90_000);
  await formulario.terminarDeEnviar();
  await formulario.empezarAEnviar();
  assert.equal(formulario.recibidos.length, 0);
  formulario.soltarSubida();
  await formulario.terminarDeEnviar();
  assert.deepEqual([formulario.aviso(), formulario.recibidos.length, formulario.galeria(0).length], ["", 1, 1]);
});

test("una foto que se quitó del almacén se vuelve a subir, aunque antes haya terminado tarde", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const formulario = await montar({ subidaLenta: true });
  formulario.agregarFoto("uno");
  await formulario.empezarAEnviar();
  t.mock.timers.tick(90_000);
  await formulario.terminarDeEnviar();
  formulario.soltarSubida();
  await seguir();
  formulario.respuestas.push({ error: "Aviso sintético de la acción" });
  await formulario.enviar();
  assert.deepEqual([formulario.quitadas.length, formulario.subidas.length], [1, 1]);

  await formulario.enviar();
  assert.deepEqual([formulario.aviso(), formulario.subidas.length], ["", 2]);
});

test("si el almacén dice que ya la tiene, se comprueba con el mismo plazo que la subida", async () => {
  const formulario = await montar({ yaEstaba: 1 });
  formulario.agregarFoto("uno");
  await formulario.enviar();
  assert.deepEqual([formulario.aviso(), formulario.recibidos.length, formulario.plazosDeLectura], ["", 1, [90_000]]);
});

test("si no se puede comparar la que ya estaba, lo que ya subió se queda para el reintento", async () => {
  const formulario = await montar({ yaEstaba: 2, noSePuedeComparar: true });
  formulario.agregarFoto("uno");
  formulario.agregarFoto("dos");
  await formulario.enviar();
  assert.deepEqual([formulario.quitadas, formulario.recibidos.length, formulario.listo()], [[], 0, true]);
  assert.notEqual(formulario.aviso(), "");
  await formulario.enviar();
  const [uno, dos] = formulario.subidas;
  assert.deepEqual([formulario.subidas, formulario.recibidos.length], [[uno, dos, dos], 1]);
});

test("mientras se quita lo que ya no sirve, no sigue diciendo que sube", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const formulario = await montar({ fallaLaSubida: 2, seCuelga: { limpieza: true } });
  formulario.agregarFoto("uno");
  formulario.agregarFoto("dos");
  await formulario.empezarAEnviar();
  await seguir();
  assert.deepEqual([formulario.cerrado(), formulario.progreso()], [true, ""]);
  t.mock.timers.tick(10_000);
  await formulario.terminarDeEnviar();
});

test("si la portada de un video se cuelga, se publica igual", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const formulario = await montar({ seCuelga: { subida: 2 } });
  formulario.agregarVideo("clip");
  await formulario.empezarAEnviar();
  t.mock.timers.tick(20_000);
  await formulario.terminarDeEnviar();
  assert.deepEqual([formulario.aviso(), formulario.galeria(0).length], ["", 1]);
});

for (const mode of ["create", "edit"] as const) {
  test(`si el guardado no contesta (${mode}), no se sabe si quedó: no se quita ninguna foto y el reintento es el mismo`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const formulario = await montar({ mode, seCuelga: { guardar: true } });
    formulario.agregarFoto("uno");
    await formulario.empezarAEnviar();
    t.mock.timers.tick(59_999);
    await seguir();
    assert.equal(formulario.cerrado(), true);
    t.mock.timers.tick(1);
    await formulario.terminarDeEnviar();
    assert.match(formulario.aviso(), mode === "edit" ? /^No pudimos confirmar si se guardó\. Vuelve a tocar «Guardar»/ : /^No pudimos confirmar si se publicó\. Vuelve a tocar «Publicar»: no saldrá repetida/);
    assert.deepEqual([formulario.listo(), formulario.cerrado(), formulario.fotos()], [true, false, 1]);

    // Aunque el reintento se rechace, la primera pudo quedar con esa foto.
    formulario.respuestas.push({ error: "Aviso sintético de la acción" });
    await formulario.empezarAEnviar();
    // Las acciones salen de una en una: el reintento espera a que se caiga la primera.
    assert.equal(formulario.recibidos.length, 1);
    formulario.cortarGuardado();
    await formulario.terminarDeEnviar();
    assert.deepEqual([formulario.quitadas, formulario.subidas.length], [[], 1]);
    assert.deepEqual(formulario.galeria(1), formulario.galeria(0));
    assert.equal(formulario.recibidos[1]?.get("publicacion_id"), formulario.recibidos[0]?.get("publicacion_id"));
  });
}

test("si la limpieza se cuelga, el aviso de la acción sale igual", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const formulario = await montar({ seCuelga: { limpieza: true } });
  formulario.agregarFoto("uno");
  formulario.respuestas.push({ error: "Aviso sintético de la acción" });
  await formulario.empezarAEnviar();
  t.mock.timers.tick(10_000);
  await formulario.terminarDeEnviar();
  assert.deepEqual([formulario.aviso(), formulario.listo()], ["Aviso sintético de la acción", true]);
});

test("un borrado sin confirmar no se lleva la foto del siguiente intento", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const limpieza of [{ seCuelga: { limpieza: true } }, { fallaLaLimpieza: true }]) {
    const formulario = await montar({ fallaLaSubida: 2, ...limpieza });
    formulario.agregarFoto("uno");
    formulario.agregarFoto("dos");
    await formulario.empezarAEnviar();
    t.mock.timers.tick(10_000);
    await formulario.terminarDeEnviar();
    assert.equal(formulario.aviso(), "No pudimos subir uno de los archivos. Inténtalo de nuevo.");

    formulario.yaNoFalla();
    await formulario.enviar();
    const publicadas = formulario.galeria(0).map((url) => url.split("/product-media/")[1] ?? "");
    assert.equal(publicadas.length, 2);
    assert.ok(publicadas.every((ruta) => !formulario.quitadas.includes(ruta)), "sale con una ruta que nadie mandó borrar");
  }
});

test("si la publicación ya quedó y falta algo, sus fotos no se quitan y otro toque la termina", async () => {
  for (const mode of ["create", "edit"] as const) {
    const formulario = await montar({ mode });
    formulario.agregarFoto("uno");
    formulario.agregarVideo("clip");
    formulario.respuestas.push({ error: "Faltó algo", guardada: true }, { error: "Aviso sintético de la acción" });
    await formulario.enviar();
    assert.deepEqual([formulario.aviso(), formulario.quitadas, formulario.listo(), formulario.cerrado()], ["Faltó algo", [], true, false], mode);
    // El tipo ya no cambia. No dice que quizá salió: salió.
    assert.match(formulario.leer(), /No se puede cambiar después de publicar\./, mode);
    assert.doesNotMatch(formulario.leer(), /Puede que ya se haya publicado/, mode);

    // Un rechazo posterior quita solo lo que se subió en ese intento: lo demás ya está publicado.
    const publicadas = [...formulario.subidas];
    formulario.agregarFoto("dos");
    await formulario.enviar();
    assert.equal(formulario.aviso(), "Aviso sintético de la acción", mode);
    assert.deepEqual(formulario.quitadas, formulario.subidas.slice(publicadas.length), mode);
    assert.equal(formulario.quitadas.length, 1, mode);

    await formulario.enviar();
    assert.equal(formulario.aviso(), "", mode);
    assert.deepEqual(formulario.galeria(2).slice(0, 2), formulario.galeria(0), `${mode}: las publicadas siguen siendo las mismas`);
    assert.deepEqual(formulario.recibidos.map((envio) => envio.get("termina_lo_que_falte")), ["1", "1", "1"], mode);
    assert.equal(new Set(formulario.recibidos.map((envio) => envio.get("publicacion_id"))).size, 1, `${mode}: es la misma publicación`);
  }
});

test("dice cuántos archivos caben y cuánto dura un video", async () => {
  const formulario = await montar();
  assert.ok(formulario.leer().includes(`Hasta ${MAX_PRODUCT_MEDIA} fotos y videos en total. Cada video, de máximo ${VIDEO_MAX_SECONDS} segundos.`));
});

test("al publicar sin foto se pregunta hasta que dice «Publicar así»", async () => {
  const formulario = await montar();
  await formulario.enviar();
  assert.deepEqual([formulario.pregunta(), formulario.recibidos.length, formulario.listo()], [true, 0, true]);
  await formulario.responder("Publicar así");
  assert.deepEqual([formulario.pregunta(), formulario.recibidos.length], [false, 1]);

  // «Agregar foto» abre el selector. Si lo cierra sin elegir, no quiso publicar sin foto.
  const conDuda = await montar();
  await conDuda.enviar();
  await conDuda.responder("Agregar foto");
  assert.deepEqual([conDuda.pregunta(), conDuda.selecciones(), conDuda.recibidos.length], [false, 1, 0]);
  await conDuda.enviar();
  assert.deepEqual([conDuda.pregunta(), conDuda.recibidos.length], [true, 0]);
});

test("cerrar la pregunta sin contestar, o tocar dos veces, no publica sin foto", async () => {
  const formulario = await montar();
  await formulario.enviarDosVeces();
  assert.deepEqual([formulario.pregunta(), formulario.recibidos.length], [true, 0]);
  formulario.cerrarPregunta();
  assert.equal(formulario.pregunta(), false);
  await formulario.enviar();
  assert.deepEqual([formulario.pregunta(), formulario.recibidos.length], [true, 0]);
});

test("con una foto o un video, o al editar, no se pregunta", async () => {
  const conFoto = await montar();
  conFoto.agregarFoto("uno");
  const conVideo = await montar();
  conVideo.agregarVideo("clip");
  for (const formulario of [conFoto, conVideo, await montar({ mode: "edit" })]) {
    await formulario.enviar();
    assert.deepEqual([formulario.pregunta(), formulario.recibidos.length], [false, 1]);
  }
});

test("al guardar dice cómo estaba la publicación al abrirla, hasta que la persona ya sabe que cambió o el cambio puede ser suyo", async () => {
  const versiones = (formulario: { recibidos: FormData[] }) => formulario.recibidos.map((envio) => envio.get("version"));
  const abierta = VALORES.version;

  // Le avisan y vuelve a tocar «Guardar»: se queda con lo que ve.
  const avisada = await montar({ mode: "edit" });
  avisada.respuestas.push({ error: "Revisa el título" }, { error: "Cambió", cambio: true });
  for (let toque = 0; toque < 3; toque++) await avisada.enviar();
  assert.deepEqual([versiones(avisada), avisada.aviso()], [[abierta, abierta, null], ""]);

  // O prefiere ver cómo quedó: en la app no hay otra forma de recargar.
  const recarga = await montar({ mode: "edit" });
  recarga.respuestas.push({ error: "Revisa el título" }, { error: "Cambió", cambio: true });
  await recarga.enviar();
  assert.ok(!recarga.botones().includes("Actualizar"), "con otro aviso, actualizar borraría lo escrito");
  await recarga.enviar();
  await recarga.tocar("Actualizar");
  assert.equal(recarga.recargas(), 1);

  // Su propio guardado la cambió, o pudo cambiarla.
  const aMedias = await montar({ mode: "edit" });
  aMedias.respuestas.push({ error: "Faltó algo", guardada: true });
  for (let toque = 0; toque < 2; toque++) await aMedias.enviar();
  assert.deepEqual(versiones(aMedias), [abierta, null]);
  const conDuda = await montar({ mode: "edit", sinRespuesta: true });
  for (let toque = 0; toque < 2; toque++) await conDuda.enviar();
  assert.deepEqual(versiones(conDuda), [abierta, null]);

  // Una nueva no tiene con qué compararse.
  const nueva = await montar({ mode: "create" });
  nueva.agregarFoto("uno");
  await nueva.enviar();
  assert.deepEqual(versiones(nueva), [null]);
});
