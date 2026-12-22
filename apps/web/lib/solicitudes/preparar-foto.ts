import { getCroppedProductBlob } from "@/lib/crop-image";
import { prepareProductImage, readProductImageMetadata } from "@/lib/media/prepare-product-image";

// Lo que el paso de recortar dice pensando en la persona. Sus otros avisos
// («No canvas context», «toBlob failed») son para quien programa: el formulario
// enseña el mensaje tal cual, así que aquí se cambian por uno que se entienda.
const AVISOS_DEL_RECORTE = new Set(["La imagen tardó demasiado en abrirse.", "No pudimos abrir la imagen."]);

/**
 * La foto de referencia de una solicitud, y las de una reseña, se suben con la
 * misma forma que las fotos de una publicación: JPG, lado mayor de hasta 1200 px
 * y hasta 2 MB. Son los dos pasos del formulario de vender (preparar y recortar),
 * con la foto entera como recorte.
 *
 * Solo en el navegador: usa canvas.
 */
export async function prepararFotoDeSolicitud(archivo: File): Promise<Blob> {
  const previa = await prepareProductImage(archivo);
  const { width, height } = await readProductImageMetadata(previa);
  const url = URL.createObjectURL(previa);
  try {
    return await getCroppedProductBlob(url, { x: 0, y: 0, width, height });
  } catch (fallo) {
    if (fallo instanceof Error && AVISOS_DEL_RECORTE.has(fallo.message)) throw fallo;
    throw new Error("No pudimos preparar la foto. Prueba con otra imagen.");
  } finally {
    URL.revokeObjectURL(url);
  }
}
