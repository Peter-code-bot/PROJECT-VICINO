import { IMAGE_INPUT_MAX_BYTES } from "@/lib/media/product-media-policy";
import { prepareProductImage } from "@/lib/media/prepare-product-image";

/** Hasta este peso la foto se abre tal cual. */
const PESO_SIN_ENCOGER = 5 * 1024 * 1024;

/** El mismo tope que las fotos de una publicación en venta. */
export const MAX_BYTES_POR_IMAGEN = IMAGE_INPUT_MAX_BYTES;

/**
 * Una foto de cámara pesa más de 5 MB y abrirla entera puede cerrar la app en un
 * teléfono con poca memoria: se encoge al abrirla, como las de vender. Una más
 * ligera se devuelve igual.
 */
export async function encogerSiPesa(file: File, signal?: AbortSignal): Promise<File> {
  if (file.size <= PESO_SIN_ENCOGER) return file;
  try {
    const foto = await prepareProductImage(file, { signal, maxBytes: PESO_SIN_ENCOGER });
    return new File([foto], "foto.jpg", { type: "image/jpeg" });
  } catch (error) {
    if (signal?.aborted) throw error;
    // El nombre con el que mensajeDeSubida reconoce una foto que no se pudo abrir.
    throw new DOMException("La foto no se pudo abrir.", "InvalidStateError");
  }
}
