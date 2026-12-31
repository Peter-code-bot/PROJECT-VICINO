import type { AvisoLegal } from "@/components/legal/banner-cambio-legal";

/**
 * Los cambios legales anunciados son los mismos para todas las visitas y casi siempre ninguno, y el
 * marco los pide en cada página. Lo leído vale tres minutos, que es lo más que tarda en verse uno
 * nuevo. Un fallo no se guarda. Con cuenta no pasa por aquí: se pregunta siempre.
 */
const VALE_MS = 3 * 60_000;

let guardados: { avisos: AvisoLegal[]; hasta: number } | null = null;

export async function avisosParaVisitas(leer: () => Promise<AvisoLegal[] | null>): Promise<AvisoLegal[] | null> {
  if (guardados && Date.now() < guardados.hasta) return guardados.avisos;
  const avisos = await leer();
  if (avisos) guardados = { avisos, hasta: Date.now() + VALE_MS };
  return avisos;
}
