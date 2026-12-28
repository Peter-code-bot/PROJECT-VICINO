import { traducirError } from "@/lib/errores/traducir";
import { hayConexion } from "@/lib/hay-conexion";
import { reportarError, type ContextoDeReporte } from "@/lib/observability/reportar";

/** Que se le dice a la persona en cada caso. El muro habla de varias imagenes y el evento de una foto. */
export interface TextosDeSubida {
  noAbre: string;
  sinRed: string;
  pesa: string;
  otro: string;
}

/**
 * El fallo de una subida dicho como lo que hay que HACER: elegir otra foto,
 * revisar la conexion o volver a intentarlo.
 *
 * Se mira que trae el error, no lo que dice. El almacen pone su estado HTTP si
 * contesto y lanza StorageUnknownError si la peticion no se completo. Eso pasa sin
 * red y tambien si el servidor no contesta o contesta algo que no se entiende: si
 * VICINO contesta, no fue la red. El texto engaña en los dos sentidos: un 504 dice "timeout" sin que la conexion tenga la
 * culpa, y iOS escribe los cortes de red en el idioma del telefono.
 *
 * Lo que no se reconoce va a Sentry, y a la pantalla solo si el texto es nuestro.
 */
export async function mensajeDeSubida(
  fallo: unknown,
  textos: TextosDeSubida,
  tags: ContextoDeReporte["tags"],
): Promise<string> {
  if (fallo instanceof Error) {
    const { status, statusCode } = fallo as Error & { status?: number; statusCode?: string };
    // El almacen contesta 400 con el 413 dentro; lo que va delante de el, 413 a secas.
    if (status === 413 || statusCode === "413") return textos.pesa;
    if (fallo.name === "StorageUnknownError") {
      if (!(await hayConexion())) return textos.sinRed;
      reportarError(fallo, { tags });
      return textos.otro;
    }
    // De createImageBitmap: el archivo esta dañado o no es una imagen.
    if (fallo.name === "InvalidStateError") return textos.noAbre;
  }
  return traducirError(fallo, textos.otro, (e) => reportarError(e, { tags }));
}
