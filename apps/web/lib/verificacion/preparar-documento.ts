import { conTope } from "@/lib/auth/con-tope";
import { prepareProductImage } from "@/lib/media/prepare-product-image";

const MB = 1024 * 1024;

/** Lo que el almacén admite por foto. Cuenta lo que se sube, no lo que pesaba el original. */
const TOPE_AL_SUBIR = 10 * MB;

/** Abrir un archivo más grande puede dejar sin memoria al teléfono. */
const TOPE_DEL_ORIGINAL = 50 * MB;

const DEMASIADO_GRANDE = "Esa foto es demasiado grande. Vuelve a tomarla con menos resolución o recórtala.";
const NO_SE_PUDO =
  "No pudimos preparar esa foto, así que no la subimos. Vuelve a tomarla o elige otra en JPG o PNG.";

/**
 * La foto del documento o del rostro, vuelta a generar en el teléfono: un JPG de hasta
 * 2400 px por su lado mayor, ya girado y sin los datos que traía el archivo.
 *
 * Si no se puede, falla con un mensaje para la persona. Los del preparador hablan de
 * publicar o no dicen qué hacer, así que aquí se cambian.
 *
 * Solo en el navegador: usa canvas.
 */
export async function prepararDocumento(archivo: File, signal: AbortSignal): Promise<Blob> {
  if (archivo.size > TOPE_DEL_ORIGINAL) throw new Error(DEMASIADO_GRANDE);
  try {
    return await conTope(prepareProductImage(archivo, { signal, maxBytes: TOPE_AL_SUBIR }));
  } catch (fallo) {
    const pasaDePixeles = fallo instanceof Error && /100 megap/.test(fallo.message);
    throw new Error(pasaDePixeles ? DEMASIADO_GRANDE : NO_SE_PUDO);
  }
}
