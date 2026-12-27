import type { AccionesDeFondo } from "@/app/api/segundo-plano/[accion]/route";
import { LIMITE_LECTURA_MS } from "@/lib/supabase/fetch-con-limite";
import { pedirConTope } from "./pedir-con-tope";

/**
 * Una acción de servidor que la app llama sola, pedida por una ruta nuestra. Next manda las acciones de una en una y no
 * las puede cortar: una que se queda colgada por la señal detendría lo que la persona haga después, como mandar un
 * mensaje. Por aquí va aparte y contesta lo mismo; si no llega a tiempo, lanza.
 */
export function enSegundoPlano<Accion extends keyof AccionesDeFondo>(accion: Accion): AccionesDeFondo[Accion] {
  const ruta = `/api/segundo-plano/${accion}`;
  const pedir = async (...datos: unknown[]) => {
    try {
      return await pedirConTope(ruta, datos, { tope: LIMITE_LECTURA_MS });
    } catch (error) {
      // El servidor no la conoce: es de otra versión que la página. Con el nombre que le da Next, la pantalla ofrece actualizar.
      if (error instanceof Error && error.message === `${ruta} 404`) error.name = "UnrecognizedActionError";
      throw error;
    }
  };
  return pedir as AccionesDeFondo[Accion];
}
