import { conTope } from "@/lib/auth/con-tope";
import { LIMITE_LECTURA_MS } from "@/lib/supabase/fetch-con-limite";

/**
 * Unirse, cancelar o guardar son acciones y Next las manda en fila; las listas ya no esperan en esa fila
 * (`enSegundoPlano`). Sin esto, una lista llegaría con lo de antes de lo que la persona acaba de hacer.
 */
const enCamino = new Set<Promise<unknown>>();
let contestados = 0;

/** Un cambio que se ve en alguna lista: se apunta hasta que contesta, y sale tal cual. */
export function cambiando<T>(cambio: Promise<T>): Promise<T> {
  enCamino.add(cambio);
  const contesto = (): void => {
    enCamino.delete(cambio);
    contestados += 1;
  };
  cambio.then(contesto, contesto);
  return cambio;
}

/** Pide una lista cuando ya no va ningún cambio en camino. Si uno contesta mientras viene, la pide otra vez. */
export async function alDia<T>(pedir: () => Promise<T>): Promise<T> {
  for (;;) {
    // Una acción no se puede cortar: si no contesta, la lista sale de todos modos.
    if (enCamino.size > 0) await conTope(Promise.allSettled(enCamino), LIMITE_LECTURA_MS).catch(() => {});
    const antes = contestados;
    const lista = await pedir();
    if (contestados === antes) return lista;
  }
}
