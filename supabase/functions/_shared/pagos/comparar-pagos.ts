// La comparacion de cada dia (design sec. 8): si se perdio el aviso de una devolucion o de una disputa, aqui se nota.
// Relee en el proveedor el pago y las disputas de las ordenes a las que les toca, los aplica como cualquier evento y
// anota que se compararon. La base elige cuales y juzga si cuadran. La corre pagos-trabajador. Modulo puro.
import { ErrorPagos } from "./errores.ts";
import { type DepsSincronizar, type PagoDeOrden, sincronizarContracargos, sincronizarPago } from "./sincronizar-pago.ts";
import { CuentaSinAcceso } from "./tipos.ts";

/** Por pasada. Con una pasada por minuto caben 28,800 ordenes al dia (la cuenta, en design sec. 8). */
export const LIMITE_COMPARAR = 20;
/** Al mismo tiempo: pocas, para no acercarse al tope de Stripe (25 lecturas por segundo y punto de conexion). */
export const A_LA_VEZ = 4;

async function tomar(deps: DepsSincronizar): Promise<PagoDeOrden[]> {
  try {
    return (await deps.rpc.llamar<PagoDeOrden[] | null>("pagos_tomar_comparaciones", { p_limite: A_LA_VEZ })) ?? [];
  } catch {
    // La base todavia no la tiene, o no contesta: esta pasada no compara. Si sigue asi, la base avisa a los dos dias.
    return [];
  }
}

async function comparar(deps: DepsSincronizar, orden: PagoDeOrden): Promise<void> {
  const { pago } = await sincronizarPago(deps, orden);
  // Sin cobro no hay que disputar: una lectura menos.
  const contracargos = pago.capturado > 0 ? await sincronizarContracargos(deps, orden) : [];
  const alerta = await deps.rpc.llamar<string | null>("pagos_anotar_comparacion", {
    p_orden_id: orden.orden_id,
    p_pago: pago,
    p_contracargos: contracargos,
  });
  if (alerta) deps.avisar(alerta, { orden_id: orden.orden_id });
}

/**
 * Las que no se pudieron leer porque su cuenta ya no da acceso. Una llave mala contesta lo mismo por todas: solo si otra
 * cuenta si contesto en esta pasada se sabe que la llave sirve. La base decide con eso y con lo que ya tenia.
 */
async function anotarSinAcceso(deps: DepsSincronizar, sinAcceso: PagoDeOrden[], contestaron: Set<string>): Promise<void> {
  // Si la base todavia no tiene la funcion, siguen contando como las que faltan por comparar.
  await Promise.allSettled(sinAcceso.map((orden) =>
    deps.rpc.llamar("pagos_anotar_sin_acceso", {
      p_orden_id: orden.orden_id,
      p_llave_sirve: [...contestaron].some((cuenta) => cuenta !== orden.cuenta_externa_id),
    })
  ));
}

/**
 * Cuantas se compararon completas. Nunca lanza, y `queda` es su propio tope de tiempo. La que falla no detiene a las
 * demas ni queda anotada: la base la vuelve a dar a las 6 horas. Deja una linea en el registro de la funcion con su id:
 * la del proveedor no dice de que orden fue, y lo que falla en la base no deja otra.
 */
export async function compararPagos(
  deps: DepsSincronizar,
  queda: () => boolean,
  registrar: (linea: string) => void = (linea) => console.error(linea),
): Promise<number> {
  let tomadas = 0;
  let comparadas = 0;
  const sinAcceso: PagoDeOrden[] = [];
  const contestaron = new Set<string>();
  while (tomadas < LIMITE_COMPARAR && queda()) {
    const tanda = await tomar(deps);
    if (tanda.length === 0) break;
    const resultados = await Promise.allSettled(tanda.map((orden) => comparar(deps, orden)));
    tomadas += tanda.length;
    comparadas += resultados.filter((r) => r.status === "fulfilled").length;
    for (const [i, r] of resultados.entries()) {
      const orden = tanda[i]!;
      if (r.status !== "rejected") {
        contestaron.add(orden.cuenta_externa_id);
        continue;
      }
      if (r.reason instanceof CuentaSinAcceso) sinAcceso.push(orden);
      const codigo = r.reason instanceof ErrorPagos ? r.reason.codigo : "error_interno";
      registrar(JSON.stringify({ evento: "pagos.comparacion", orden_id: orden.orden_id, codigo }));
    }
  }
  await anotarSinAcceso(deps, sinAcceso, contestaron);
  return comparadas;
}
