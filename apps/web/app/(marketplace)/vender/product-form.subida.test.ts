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
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const CAMPOS = {
  titulo: "Pan de prueba", descripcion: "", tipo: "producto", color: "", ubicacion: "Zona de prueba",
  categories: JSON.stringify([{ slug: "comida", is_primary: true }]),
};
const VALORES = {
  id: "p1", titulo: "Pan de prueba", descripcion: "", precio: 25, tipo: "producto", tipo_entrega: "punto_encuentro",
  categories: [{ slug: "comida", is_primary: true }], ubicacion: "Zona de prueba", ubicacion_lat: 19.04, ubicacion_lng: -98.21,
  galeria_imagenes: [],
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
}

async function montar({ mode = "create", campos = {}, fallaLaSubida, subidaLenta = false }: Opciones = {}) {
  const pintor = pintorDeCliente();
  const escrito: Record<string, string> = { ...CAMPOS, ...campos };
  const recibidos: FormData[] = [];
  const respuestas: Array<{ error: string } | undefined> = [];
  const subidas: string[] = [];
  const quitadas: string[] = [];
  const envios: unknown[] = [];
  let falla = fallaLaSubida;
  let soltarSubida = () => {};
  const subidaSuelta = subidaLenta ? new Promise<void>((soltar) => { soltarSubida = soltar; }) : Promise.resolve();

  const accion = async (formData: FormData) => {
    recibidos.push(formData);
    return respuestas.shift();
  };
  const almacen = {
    upload: async (ruta: string) => {
      subidas.push(ruta);
      if (subidas.length === 1) await subidaSuelta;
      if (subidas.length === falla) return { error: { message: "Failed to fetch" } };
      return { error: null };
    },
    getPublicUrl: (ruta: string) => ({ data: { publicUrl: `https://proyecto.invalid/storage/v1/object/public/product-media/${ruta}` } }),
    remove: async (rutas: string[]) => {
      quitadas.push(...rutas);
      return { error: null };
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
      "./actions": { createProduct: accion, updateProductFull: (_id: string, formData: FormData) => accion(formData) },
    },
    aislarEntrada: {
      reales: [
        "./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/accion-de-otra-version", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion",
        "@/lib/media/product-media-policy", "@/lib/utils", "@/lib/errores/traducir", "@/lib/next-navigation-error", "@/lib/storage/cache",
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
      window: { location: { reload: () => {} } },
      requestAnimationFrame: (hacer: () => void) => hacer(),
    },
  });
  const pintado = pintor.montar(ProductForm, { userId: "v1", mode, decimalesAproximada: 2, initialValues: VALORES });
  const enviar = () => {
    const [formulario] = buscarElementos(pintado.arbol(), "form");
    (formulario?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => {}, currentTarget: null });
  };
  return {
    escrito, recibidos, respuestas, subidas, quitadas,
    /** Pasa una foto por el recortador, como al elegirla. */
    agregarFoto: (nombre: string) => {
      const [recortador] = conProp(pintado.arbol(), "onCropComplete");
      (recortador?.onCropComplete as (resultado: object) => void)({ type: "image", blob: new Blob([nombre], { type: "image/jpeg" }) });
    },
    yaNoFalla: () => { falla = undefined; },
    soltarSubida: () => soltarSubida(),
    /** Toca Publicar y vuelve sin esperar a que termine. */
    empezarAEnviar: async () => {
      enviar();
      await new Promise((seguir) => setImmediate(seguir));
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

test("lo que la acción rechazaría por un campo se avisa antes de subir las fotos", async () => {
  const casos: Array<[Record<string, string>, RegExp]> = [
    // Pasa el minLength del campo, y la acción lo cuenta sin los espacios.
    [{ titulo: "  a  " }, /^Mínimo 3 caracteres$/],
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
  assert.deepEqual([conTituloCorto.aviso(), conTituloCorto.subidas.length, conTituloCorto.recibidos.length], ["Mínimo 3 caracteres", 0, 0]);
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
  // El Safari de iOS 15, que la app admite (IPHONEOS_DEPLOYMENT_TARGET = 15.0), no lo trae:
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
