import { getCroppedProductBlob } from "@/lib/crop-image";
import { prepareProductImage, readProductImageMetadata } from "@/lib/media/prepare-product-image";

/**
 * La foto de referencia de una solicitud se sube con la misma forma que las
 * fotos de una publicación: JPG, lado mayor de hasta 1200 px y hasta 2 MB. Son
 * los dos pasos del formulario de vender (preparar y recortar), con la foto
 * entera como recorte.
 *
 * Solo en el navegador: usa canvas.
 */
export async function prepararFotoDeSolicitud(archivo: File): Promise<Blob> {
  const previa = await prepareProductImage(archivo);
  const { width, height } = await readProductImageMetadata(previa);
  const url = URL.createObjectURL(previa);
  try {
    return await getCroppedProductBlob(url, { x: 0, y: 0, width, height });
  } finally {
    URL.revokeObjectURL(url);
  }
}
