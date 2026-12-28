/**
 * Las fotos de una reseña: cuáles se pueden elegir y qué es lo que se sube.
 *
 * El almacén solo guarda JPG, PNG y WEBP de hasta 5 MB. El formulario ofrecía
 * también HEIC, y la reseña fallaba al enviarla, ya escrita. Al elegirla, cada
 * foto pasa por el preparador de las fotos de una publicación, y se sube lo que
 * él devuelve: nunca el archivo del teléfono.
 *
 * Y lo que se ve al publicarla: si el negocio puso su enlace de reseñas de Google, se ofrece
 * escribirla también ahí, igual con cualquier calificación, y la pantalla espera.
 */
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { test } from "node:test";
import { readProductImageMetadata } from "../../../../lib/media/prepare-product-image";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";

/** Los del almacén: supabase/migrations/20260320000017_storage_buckets.sql. */
const ADMITIDOS = ["image/jpeg", "image/png", "image/webp"];
const TOPE_DEL_ALMACEN = 5 * 1024 * 1024;

const USUARIO = "30000000-0000-4000-8000-000000000001";
const VENTA = "30000000-0000-4000-8000-000000000002";
const PUBLICAS = "https://supabase-falso.invalid/storage/v1/object/public";
const PREPARADOR = "@/lib/solicitudes/preparar-foto";

/** Un JPG completo de ese tamaño, con los datos extra y el peso que se pidan. */
function jpg(ancho: number, alto: number, { datos = "", peso = 0 } = {}): Blob {
  const texto = new TextEncoder().encode(datos);
  const largo = texto.length + 2;
  const exif = datos ? [0xff, 0xe1, largo >> 8, largo & 0xff, ...texto] : [];
  const cabecera = [
    0xff, 0xd8, ...exif,
    0xff, 0xc0, 0x00, 0x11, 0x08, alto >> 8, alto & 0xff, ancho >> 8, ancho & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00,
  ];
  return new Blob([new Uint8Array(cabecera), new Uint8Array(peso), new Uint8Array([0xff, 0xd9])], { type: "image/jpeg" });
}

/**
 * Lo que el preparador le pide al navegador, para una foto de ese tamaño. Como el
 * de un iPhone, el canvas escribe datos suyos en el JPG que entrega.
 */
function navegadorCon(ancho: number, alto: number): Record<string, unknown> {
  return {
    createImageBitmap: async (_archivo: Blob, { resizeWidth }: { resizeWidth: number }) => ({
      width: resizeWidth, height: Math.round((resizeWidth * alto) / ancho), close: () => undefined,
    }),
    document: {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ fillStyle: "", fillRect: () => undefined, drawImage: () => undefined }),
        toBlob(this: { width: number; height: number }, listo: (foto: Blob) => void, _tipo: string, calidad: number) {
          listo(jpg(this.width, this.height, { datos: "Exif del canvas", peso: Math.round(this.width * this.height * calidad * 1.5) }));
        },
      }),
    },
    Image: class {
      onload: (() => void) | null = null;
      set src(url: string) {
        if (url) queueMicrotask(() => this.onload?.());
      }
    },
  };
}

interface Opciones {
  /** Sustituye al preparador. */
  preparar?: (archivo: File) => Promise<Blob>;
  /** Con un navegador, el preparador es el de verdad. */
  navegador?: Record<string, unknown>;
  /** Corre mientras cada foto se sube. */
  alSubir?: () => void;
  /** Lo que contesta la base al guardar la reseña. */
  alPublicar?: { code: string; message: string };
  /** La foto que el almacén rechaza, contando desde cero. */
  fallaLaSubida?: number;
  /** Se corta la red al retirar las fotos. */
  sinRedAlRetirar?: boolean;
  /** El enlace de reseñas de Google del negocio. */
  resenaGoogle?: string | null;
}

const Miniatura = () => null;
const EnlaceExterno = () => null;
const clasesDe = (props?: Record<string, unknown>) => String(props?.className).split(/\s+/);

async function montar({ preparar = async () => jpg(1200, 900), navegador, alSubir, alPublicar, fallaLaSubida, sinRedAlRetirar, resenaGoogle = null }: Opciones = {}) {
  const pintor = pintorDeCliente();
  const efectos = conEfectos(pintor.react);
  const irA = espia<[string]>();
  const router = { replace: irA, push: irA, refresh: () => undefined };
  /** Lo que la pantalla dejó para después: qué y a los cuántos milisegundos. */
  const esperas: Array<[() => void, number]> = [];
  const subidas = espia<[string, Blob]>();
  const retiradas = espia<[string[]]>();
  const publicadas = espia<[Record<string, unknown>]>();
  const { ReviewForm } = await cargarReal<{ ReviewForm: (props: object) => unknown }>("app/(account)/historial/review/review-form.tsx", {
    stubs: {
      react: efectos.react,
      "next/image": { default: Miniatura },
      "next/navigation": { useRouter: () => router },
      "@/components/comunidades/enlace-externo": { EnlaceExterno },
      ...(navegador ? {} : { [PREPARADOR]: { prepararFotoDeSolicitud: preparar } }),
      "@/lib/supabase/client": {
        createClient: () => ({
          auth: { getUser: async () => ({ data: { user: { id: USUARIO } } }) },
          storage: {
            from: (cubeta: string) => ({
              upload: async (ruta: string, cuerpo: Blob) => {
                alSubir?.();
                if (subidas.llamadas.length === fallaLaSubida) return { error: { message: "rechazada" } };
                subidas(`${cubeta}/${ruta}`, cuerpo);
                return { error: null };
              },
              remove: async (rutas: string[]) => {
                if (sinRedAlRetirar) throw new TypeError("Failed to fetch");
                retiradas(rutas.map((ruta) => `${cubeta}/${ruta}`));
                return { error: null };
              },
              getPublicUrl: (ruta: string) => ({ data: { publicUrl: `${PUBLICAS}/${cubeta}/${ruta}` } }),
            }),
          },
          from: () => ({ insert: async (fila: Record<string, unknown>) => { publicadas(fila); return { error: alPublicar ?? null }; } }),
        }),
      },
    },
    aislarEntrada: { reales: ["@/lib/utils", "@/lib/storage/cache", "@/lib/errores/traducir", PREPARADOR] },
    globales: {
      window: { setTimeout: (que: () => void, ms: number) => esperas.push([que, ms]), clearTimeout: () => undefined },
      ...navegador,
    },
  });
  const pintado = pintor.montar(ReviewForm, {
    saleConfirmationId: VENTA, productId: "p1", reviewedId: "v1", reviewType: "buyer_to_seller", returnHref: "/historial", resenaGoogle,
  });
  const selector = () => {
    const elemento = buscarElementos(pintado.arbol(), "input").find(({ props }) => props?.type === "file");
    assert.ok(elemento?.props, "el formulario tiene selector de fotos");
    return elemento.props;
  };
  return {
    selector, subidas, publicadas, retiradas, irA, esperas,
    /** Vuelve a pintar y corre los efectos que toquen, como React después de un cambio. */
    asentar: () => {
      pintado.arbol();
      efectos.correr();
    },
    enlacesFuera: () => buscarElementos(pintado.arbol(), EnlaceExterno),
    titulo: () => buscarElementos(pintado.arbol(), "h2")[0],
    alertas: () => buscarElementos(pintado.arbol(), "div").filter(({ props }) => props?.role === "alert").map(textoDe),
    volver: () => pintado.tocar("← Volver al historial"),
    rutas: () => subidas.llamadas.map(([ruta]) => ruta),
    texto: () => textoDe(pintado.arbol()),
    miniaturas: () => buscarElementos(pintado.arbol(), Miniatura).map(({ props }) => String(props?.src)),
    desactivado: (nombre: string) => {
      const boton = buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b).trim() === nombre);
      assert.ok(boton?.props, `no hay un botón «${nombre}»: ${pintado.botones().join(" · ")}`);
      return boton.props.disabled === true;
    },
    /** Las clases de cada botón de quitar y las del recuadro que lleva solo ese botón. */
    botonesDeQuitar: () => buscarElementos(pintado.arbol(), "div").flatMap((div) => {
      const botones = buscarPorProp(div, "aria-label", "Quitar foto");
      return botones.length === 1 ? [{ clases: clasesDe(botones[0]), deLaMiniatura: clasesDe(div.props) }] : [];
    }),
    quitarDesactivado: () => buscarPorProp(pintado.arbol(), "aria-label", "Quitar foto").map(({ disabled }) => disabled === true),
    quitar: async (i: number) => {
      const boton = buscarPorProp(pintado.arbol(), "aria-label", "Quitar foto")[i];
      await (boton?.onClick as () => unknown)();
    },
    calificar: () => pintado.tocar("5 estrellas"),
    /** Elige esas fotos y devuelve el campo tal como queda. */
    elegir: async (...files: File[]) => {
      const campo = { files, value: "elegidas" };
      await (selector().onChange as (evento: object) => unknown)({ target: campo });
      return campo;
    },
    enviar: async (estrellas = 5) => {
      await pintado.tocar(estrellas === 1 ? "1 estrella" : `${estrellas} estrellas`);
      const [formulario] = buscarElementos(pintado.arbol(), "form");
      await (formulario?.props?.onSubmit as (evento: object) => Promise<void>)({ preventDefault: () => undefined });
    },
  };
}

const foto = (nombre: string, tipo = "image/jpeg") => new File(["foto"], nombre, { type: tipo });

test("el selector ofrece los formatos que el almacén guarda", async () => {
  assert.deepEqual(String((await montar()).selector().accept).split(","), ADMITIDOS);
});

for (const tipo of ["image/heic", "image/heif", "application/pdf"]) {
  test(`${tipo} se rechaza al elegirlo, antes de escribir la reseña`, async () => {
    const pantalla = await montar();
    await pantalla.elegir(foto("foto", tipo));
    assert.match(pantalla.texto(), /Ese formato no se admite\. Sube una foto en JPG, PNG o WEBP\./);
    assert.equal(pantalla.miniaturas().length, 0);
  });
}

test("los formatos admitidos pasan sin aviso", async () => {
  for (const tipo of ADMITIDOS) {
    const pantalla = await montar();
    const limpio = pantalla.texto();
    await pantalla.elegir(foto("foto", tipo));
    assert.equal(pantalla.texto(), limpio);
    assert.equal(pantalla.miniaturas().length, 1);
  }
});

test("se sube la foto preparada, en JPG, y no el archivo elegido", async () => {
  const elegida = foto("IMG_0042.PNG", "image/png");
  const preparada = jpg(1200, 900);
  const recibidas = espia<[File]>();
  const pantalla = await montar({ preparar: async (archivo) => { recibidas(archivo); return preparada; } });
  await pantalla.elegir(elegida);
  assert.deepEqual(recibidas.llamadas, [[elegida]], "la foto elegida no pasó por el preparador");
  assert.equal(resolveObjectURL(pantalla.miniaturas()[0]!)?.size, preparada.size, "la miniatura no puede cargar la foto original entera");
  await pantalla.enviar();

  assert.equal(pantalla.subidas.llamadas.length, 1, pantalla.texto());
  const [ruta, cuerpo] = pantalla.subidas.llamadas[0]!;
  assert.equal(cuerpo, preparada, "se subió el archivo tal como se eligió");
  assert.match(ruta, new RegExp(`^review-media/${USUARIO}/${VENTA}/\\d+-0\\.jpg$`), "la foto preparada es un JPG y su ruta tiene que decirlo");
  assert.deepEqual(pantalla.publicadas.llamadas[0]?.[0].fotos, [`${PUBLICAS}/${ruta}`]);
});

test("una foto de 12 MB del teléfono entra, y se sube ligera y solo con la imagen", async () => {
  const pantalla = await montar({ navegador: navegadorCon(3024, 4032) });
  const original = jpg(3024, 4032, { datos: "Exif del telefono", peso: 12 * 1024 * 1024 });
  await pantalla.elegir(new File([original], "IMG_0042.jpg", { type: "image/jpeg" }));
  await pantalla.enviar();

  assert.equal(pantalla.subidas.llamadas.length, 1, pantalla.texto());
  const cuerpo = pantalla.subidas.llamadas[0]![1];
  assert.ok(cuerpo.size <= TOPE_DEL_ALMACEN, `pesa ${cuerpo.size} y el almacén guarda hasta ${TOPE_DEL_ALMACEN}`);
  assert.deepEqual(await readProductImageMetadata(cuerpo), { type: "image/jpeg", width: 900, height: 1200 });
  assert.ok(!Buffer.from(await cuerpo.arrayBuffer()).includes("Exif"), "se subió algo más que la imagen");
});

test("la foto que no se puede preparar no se sube y se dice como en Publicar; las demás siguen", async () => {
  const preparada = jpg(1200, 900);
  const pantalla = await montar({
    preparar: async ({ name }) => {
      if (name === "rota.jpg") throw new Error("No pudimos decodificar esta foto. Prueba con otro JPG, PNG o WebP.");
      return preparada;
    },
  });
  const campo = await pantalla.elegir(foto("rota.jpg"), foto("buena.jpg"));
  assert.match(pantalla.texto(), /rota\.jpg: No pudimos decodificar esta foto\. Prueba con otro JPG, PNG o WebP\./);
  assert.equal(campo.value, "", "si el campo guarda la foto, elegirla otra vez no hace nada");
  assert.equal(pantalla.miniaturas().length, 1);
  await pantalla.enviar();
  assert.deepEqual(pantalla.subidas.llamadas.map(([, cuerpo]) => cuerpo), [preparada]);
});

test("un fallo que no es del preparador se dice en español, sin el texto interno", async () => {
  const pantalla = await montar({ preparar: async () => { throw new TypeError("undefined is not an object"); } });
  await pantalla.elegir(foto("foto.jpg"));
  assert.match(pantalla.texto(), /foto\.jpg: No pudimos preparar el archivo\./);
  assert.doesNotMatch(pantalla.texto(), /undefined/);
});

test("mientras se prepara una foto, la reseña no se puede enviar sin ella", async () => {
  let entregar: (foto: Blob) => void = () => undefined;
  const pantalla = await montar({ preparar: () => new Promise((listo) => { entregar = listo; }) });
  await pantalla.calificar();
  assert.equal(pantalla.desactivado("Enviar reseña"), false);

  const eligiendo = pantalla.elegir(foto("IMG_0042.jpg"));
  assert.equal(pantalla.desactivado("Enviar reseña"), true, "se puede enviar la reseña y la foto se queda fuera");
  assert.equal(pantalla.desactivado("Preparando…"), true);

  entregar(jpg(1200, 900));
  await eligiendo;
  assert.equal(pantalla.miniaturas().length, 1);
  assert.equal(pantalla.desactivado("Enviar reseña"), false);
  assert.equal(pantalla.desactivado("Agregar"), false);
});

test("mientras se envía la reseña no se agregan ni se quitan fotos: ya van las que había", async () => {
  const alSubirla: boolean[][] = [];
  const pantalla = await montar({ alSubir: () => { alSubirla.push([pantalla.desactivado("Agregar"), ...pantalla.quitarDesactivado()]); } });
  await pantalla.elegir(foto("IMG_0042.jpg"));
  assert.deepEqual(pantalla.quitarDesactivado(), [false]);
  await pantalla.enviar();
  assert.deepEqual(alSubirla, [[true, true]]);
});

test("si la base rechaza la reseña, sus fotos no se quedan guardadas", async () => {
  const pantalla = await montar({
    alPublicar: { code: "23505", message: 'duplicate key value violates unique constraint "unique_review_per_sale"' },
  });
  await pantalla.elegir(foto("una.jpg"), foto("dos.jpg"));
  await pantalla.enviar();
  assert.match(pantalla.texto(), /Ya publicaste tu reseña de esta venta\./);
  assert.equal(pantalla.rutas().length, 2);
  assert.deepEqual(pantalla.retiradas.llamadas, [[pantalla.rutas()]]);
});

test("si solo se perdió la respuesta, las fotos se dejan: la reseña pudo quedar publicada con ellas", async () => {
  const pantalla = await montar({ alPublicar: { code: "", message: "TypeError: Failed to fetch" } });
  await pantalla.elegir(foto("una.jpg"));
  await pantalla.enviar();
  assert.equal(pantalla.rutas().length, 1);
  assert.deepEqual(pantalla.retiradas.llamadas, []);
});

test("si falla una foto a la mitad, se retiran las que ya subieron", async () => {
  const pantalla = await montar({ fallaLaSubida: 1 });
  await pantalla.elegir(foto("una.jpg"), foto("dos.jpg"));
  await pantalla.enviar();
  assert.match(pantalla.texto(), /No se pudo subir una de las fotos\. Intenta de nuevo\./);
  assert.deepEqual(pantalla.retiradas.llamadas, [[pantalla.rutas()]]);
  assert.deepEqual(pantalla.publicadas.llamadas, []);
});

test("que no se puedan retirar las fotos no tapa el motivo", async () => {
  const pantalla = await montar({
    sinRedAlRetirar: true,
    alPublicar: { code: "23505", message: 'duplicate key value violates unique constraint "unique_review_per_sale"' },
  });
  await pantalla.elegir(foto("una.jpg"));
  await pantalla.enviar();
  assert.match(pantalla.texto(), /Ya publicaste tu reseña de esta venta\./);
});

test("con la reseña publicada, las fotos se quedan", async () => {
  const pantalla = await montar();
  await pantalla.elegir(foto("una.jpg"));
  await pantalla.enviar();
  assert.equal(pantalla.publicadas.llamadas.length, 1);
  assert.deepEqual(pantalla.retiradas.llamadas, []);
});

const EN_GOOGLE = "https://g.page/r/ejemplo/review";

test("publicada, ofrece escribirla también en Google, igual con cualquier calificación, y la pantalla espera", async () => {
  const textos = new Set<string>();
  for (const estrellas of [1, 2, 3, 4, 5]) {
    const pantalla = await montar({ resenaGoogle: EN_GOOGLE });
    pantalla.asentar();
    assert.equal(pantalla.enlacesFuera().length, 0, "antes de publicarla no se ofrece");
    await pantalla.enviar(estrellas);
    pantalla.asentar();

    assert.equal(pantalla.publicadas.llamadas[0]?.[0].rating, estrellas);
    const [enlace, ...otros] = pantalla.enlacesFuera();
    assert.equal(otros.length, 0);
    assert.equal(enlace?.props?.href, EN_GOOGLE);
    assert.match(textoDe(enlace), /^Escribir en Google \(se abre fuera de VICINO\)$/);
    assert.ok(clasesDe(enlace?.props).includes("min-h-11"));
    textos.add(pantalla.texto());

    assert.deepEqual(pantalla.esperas, [], "se iba al historial con el botón a la vista");
    assert.deepEqual(pantalla.irA.llamadas, []);
    await pantalla.volver();
    assert.deepEqual(pantalla.irA.llamadas, [["/historial"]]);
  }
  assert.equal(textos.size, 1, "a todas las personas se les dice lo mismo");
  const [texto = ""] = textos;
  assert.match(texto, /¡Reseña enviada con éxito!/);
  assert.doesNotMatch(texto, /Redirigiendo|descuento|regalo|premio|gratis|puntos|estrella/i);
});

test("sin enlace de Google, publicada la reseña regresa sola al historial como siempre", async () => {
  const pantalla = await montar();
  await pantalla.enviar();
  pantalla.asentar();
  assert.equal(pantalla.enlacesFuera().length, 0);
  assert.match(pantalla.texto(), /Gracias por tu feedback\. Redirigiendo al historial\.\.\./);
  assert.doesNotMatch(pantalla.texto(), /Google/);
  assert.deepEqual(pantalla.esperas.map(([, ms]) => ms), [2000]);
  pantalla.esperas[0]![0]();
  assert.deepEqual(pantalla.irA.llamadas, [["/historial"]]);
});

test("publicada, el foco pasa al título: el botón que se tocó ya no está, y así un lector de pantalla lo dice", async () => {
  for (const resenaGoogle of [EN_GOOGLE, null]) {
    const pantalla = await montar({ resenaGoogle });
    await pantalla.enviar();
    const titulo = pantalla.titulo();
    assert.equal(textoDe(titulo), "¡Reseña enviada con éxito!");
    assert.equal(titulo?.props?.tabIndex, -1);
    const enfocado = espia();
    (titulo?.props?.ref as (nodo: object | null) => void)({ focus: enfocado });
    assert.equal(enfocado.llamadas.length, 1);
  }
});

test("si la reseña no se publicó, no se ofrece Google y el motivo se anuncia", async () => {
  const pantalla = await montar({ resenaGoogle: EN_GOOGLE, alPublicar: { code: "23505", message: "unique_review_per_sale" } });
  assert.deepEqual(pantalla.alertas(), []);
  await pantalla.enviar();
  pantalla.asentar();
  assert.deepEqual(pantalla.alertas(), ["Ya publicaste tu reseña de esta venta."]);
  assert.equal(pantalla.enlacesFuera().length, 0);
});

test("cada foto se puede quitar sin ratón: el botón siempre se ve, mide 44 px y no se sale de su miniatura", async () => {
  const pantalla = await montar();
  await pantalla.elegir(foto("una.jpg"), foto("dos.jpg"));
  const quitar = pantalla.botonesDeQuitar();
  assert.equal(quitar.length, 2, "cada miniatura lleva su botón, con nombre");
  for (const { clases, deLaMiniatura } of quitar) {
    assert.ok(["h-11", "w-11", "top-0", "right-0"].every((clase) => clases.includes(clase)), clases.join(" "));
    assert.ok(!clases.some((clase) => clase.startsWith("opacity-0")), "solo aparecía al pasar el ratón");
    assert.ok(deLaMiniatura.includes("overflow-hidden"), "se saldría sobre la foto de al lado");
  }
  await pantalla.quitar(0);
  assert.equal(pantalla.miniaturas().length, 1);
});
