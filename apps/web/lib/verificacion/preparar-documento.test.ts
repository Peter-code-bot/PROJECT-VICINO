/**
 * La foto del documento y la del rostro se vuelven a generar en el teléfono antes de
 * subirlas: más ligeras, giradas y sin los datos del original, pero legibles.
 *
 * Corre el preparador de verdad sobre un navegador de mentira, cuyo canvas escribe en
 * el JPG el tamaño y la calidad que le pidieron.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { prepareProductImage } from "../media/prepare-product-image";
import { cargarReal } from "../pruebas/cargar-real";
import type { prepararDocumento } from "./preparar-documento";

const MB = 1024 * 1024;

type Medidas = readonly [ancho: number, alto: number];

/** Un JPG de esas medidas, tal como las guarda el archivo: sin contar el giro. */
function jpg([ancho, alto]: Medidas, peso = 0): File {
  const cabecera = Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, alto >> 8, alto & 255, ancho >> 8, ancho & 255);
  return new File([cabecera, new Uint8Array(peso)], "IMG_0001.jpg", { type: "image/jpeg" });
}

const falla = async () => { throw new DOMException("sintético", "InvalidStateError"); };

/** Un navegador que abre la foto con esas medidas, ya girada; `porPunto` es lo que pesa cada punto del JPG. */
function navegador([ancho, alto]: Medidas, porPunto = 0) {
  const intentos: string[] = [];
  const temporales = new Set<string>();
  const globales = {
    createImageBitmap: async (_foto: Blob, { resizeWidth = ancho }: ImageBitmapOptions = {}): Promise<object> =>
      ({ width: resizeWidth, height: Math.round((resizeWidth * alto) / ancho), close: () => {} }),
    Image: class {
      src = "";
      naturalWidth = ancho;
      naturalHeight = alto;
      decode = async () => {};
    },
    document: {
      createElement: () => ({
        getContext: () => ({ fillRect: () => {}, drawImage: () => {} }),
        toBlob(this: { width: number; height: number }, listo: (foto: Blob) => void, type: string, calidad: number) {
          const intento = `${this.width}x${this.height} a ${calidad}`;
          intentos.push(intento);
          // Como el de un iPhone, añade datos suyos al JPG.
          const conExif = [Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0, 6), "Exif", Uint8Array.of(0xff, 0xda)];
          listo(new Blob([...conExif, new Uint8Array(this.width * this.height * calidad * porPunto), intento], { type }));
        },
      }),
    },
    URL: {
      createObjectURL: () => { temporales.add("blob:x"); return "blob:x"; },
      revokeObjectURL: (url: string) => { temporales.delete(url); },
    },
  };
  return { intentos, temporales, globales };
}

async function preparar(archivo: File, { globales }: ReturnType<typeof navegador>, stubs = {}) {
  const real = await cargarReal<{ prepararDocumento: typeof prepararDocumento }>("lib/verificacion/preparar-documento.ts", { globales, stubs });
  const turno = new AbortController();
  // Como la pantalla: al terminar suelta lo que siguiera en marcha.
  return real.prepararDocumento(archivo, turno.signal).finally(() => turno.abort());
}

/** Lo que el canvas de mentira escribió al final del JPG. */
const medidas = async (foto: Blob) => /\d+x\d+ a [\d.]+$/.exec(await foto.text())?.[0];

for (const [caso, enElArchivo, girada, esperado] of [
  ["horizontal", [4000, 3000], [4000, 3000], "2400x1800 a 0.9"],
  ["vertical, guardada acostada", [4032, 3024], [3024, 4032], "1800x2400 a 0.9"],
  ["horizontal de pocos puntos", [2592, 1944], [2592, 1944], "2400x1800 a 0.9"],
  ["vertical de pocos puntos, guardada acostada", [2592, 1944], [1944, 2592], "1800x2400 a 0.9"],
  ["horizontal que ya es chica", [1000, 630], [1000, 630], "1000x630 a 0.9"],
  ["vertical que ya es chica, guardada acostada", [1000, 630], [630, 1000], "630x1000 a 0.9"],
] as const) {
  test(`una foto ${caso} sale en JPG a ${esperado}, sin datos incrustados`, async () => {
    const foto = await preparar(jpg(enElArchivo), navegador(girada));
    assert.equal(foto.type, "image/jpeg");
    assert.equal(await medidas(foto), esperado);
    assert.doesNotMatch(await foto.text(), /Exif/);
  });
}

test("una foto guardada con otra extensión se prepara igual: lo que se sube siempre es un JPG nuevo", async () => {
  const otroNombre = new File([await jpg([1000, 630]).arrayBuffer()], "IMG_0001.png", { type: "image/png" });
  assert.equal(await medidas(await preparar(otroNombre, navegador([1000, 630]))), "1000x630 a 0.9");
});

test("el tope es de lo que se sube: si no cabe en 10 MB, primero baja la calidad", async () => {
  const telefono = navegador([4000, 3000], 2.8);
  const foto = await preparar(jpg([4000, 3000], 12 * MB), telefono);
  assert.deepEqual(telefono.intentos, ["2400x1800 a 0.9", "2400x1800 a 0.8"]);
  assert.ok(foto.size <= 10 * MB, `pesa ${foto.size}`);
});

const DEMASIADO_GRANDE = /^Esa foto es demasiado grande\. Vuelve a tomarla con menos resolución o recórtala\.$/;
const NO_SE_PUDO = /^No pudimos preparar esa foto, así que no la subimos\. Vuelve a tomarla o elige otra en JPG o PNG\.$/;

test("un original que puede dejar sin memoria al teléfono se rechaza sin abrirlo, y dice qué hacer", async () => {
  const telefono = navegador([4000, 3000]);
  telefono.globales.createImageBitmap = () => assert.fail("no se tiene que abrir");
  const pesada = Object.defineProperty(jpg([4000, 3000]), "size", { value: 51 * MB });
  for (const original of [pesada, jpg([12_000, 9_000])]) {
    await assert.rejects(preparar(original, telefono), { message: DEMASIADO_GRANDE });
  }
});

test("lo que el teléfono no puede abrir se rechaza con un mensaje claro, sin nombrar el archivo", async () => {
  const sinAbrir = navegador([4000, 3000]);
  sinAbrir.globales.createImageBitmap = falla;
  sinAbrir.globales.Image = class extends sinAbrir.globales.Image { decode = falla; };
  await assert.rejects(preparar(jpg([4000, 3000]), sinAbrir), { message: NO_SE_PUDO });
  assert.equal(sinAbrir.temporales.size, 0, "suelta la dirección temporal");

  // Una HEIC con el tipo cambiado, que pasa la lista del formulario.
  const disfrazada = new File(["\0\0\0\x18ftypheic"], "IMG_0001.jpg", { type: "image/jpeg" });
  await assert.rejects(preparar(disfrazada, navegador([4000, 3000])), { message: NO_SE_PUDO });
});

test("si abrirla no termina nunca, deja de esperar y lo dice", { timeout: 5_000 }, async () => {
  const telefono = navegador([4000, 3000]);
  telefono.globales.createImageBitmap = () => new Promise(() => {});
  // El tope real espera 20 segundos.
  const conTope = (promesa: Promise<unknown>) =>
    Promise.race([promesa, new Promise((_, no) => { setTimeout(() => no(new Error("tope")), 20); })]);
  await assert.rejects(preparar(jpg([4000, 3000]), telefono, { "@/lib/auth/con-tope": { conTope } }), { message: NO_SE_PUDO });
});

test("si el navegador no la abre de la primera forma, prueba con la otra y suelta la dirección temporal", async () => {
  const telefono = navegador([3024, 4032]);
  telefono.globales.createImageBitmap = falla;
  assert.equal(await medidas(await preparar(jpg([4032, 3024]), telefono)), "1800x2400 a 0.9");
  assert.equal(telefono.temporales.size, 0);
});

test("la foto de una publicación, que se recorta después, se prepara como siempre", async () => {
  const { globales } = navegador([4000, 3000]);
  const real = await cargarReal<{ prepareProductImage: typeof prepareProductImage }>("lib/media/prepare-product-image.ts", { globales });
  assert.equal(await medidas(await real.prepareProductImage(jpg([4000, 3000]))), "1800x1350 a 0.94");
});
