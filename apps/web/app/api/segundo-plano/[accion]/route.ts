import type { NextRequest } from "next/server";
import { getMoreFeedProducts } from "@/app/(marketplace)/actions";
import { getMessagesBefore, getTotalUnreadChats } from "@/app/(marketplace)/chat/actions";
import { buscarComunidades } from "@/app/(marketplace)/comunidades/acciones-buscar";
import { cargarAsistentes } from "@/app/(marketplace)/comunidades/acciones-eventos";
import { cargarNumeros, cargarVetados } from "@/app/(marketplace)/comunidades/acciones-miembros";
import { cargarEventosDePublicaciones, cargarPublicacionesGuardadas } from "@/app/(marketplace)/comunidades/acciones-muro";
import { cargarDescubrir, cargarMuro, cargarMuroUnificado, estadoCuotaFundacion } from "@/app/(marketplace)/comunidades/actions";
import { getTotalUnreadNotifications } from "@/app/(marketplace)/notificaciones/actions";
import { registrarClicEnlaceNegocio } from "@/app/actions/enlaces-negocio";
import { claimCampaign, rememberCampaign } from "@/lib/atribucion/actions";
import { atender } from "@/lib/net/atender";

/**
 * Lo que la app pide sola: los contadores, lo que sigue de una lista, una estadística. Se pide con
 * lib/net/segundo-plano.ts, que dice por qué no se llama a la acción. Cada una revisa sus datos y quién pregunta. Su archivo
 * va también en lib/net/acciones-en-todas.ts.
 */
const ACCIONES = {
  buscarComunidades,
  cargarAsistentes,
  cargarDescubrir,
  cargarEventosDePublicaciones,
  cargarMuro,
  cargarMuroUnificado,
  cargarNumeros,
  cargarPublicacionesGuardadas,
  cargarVetados,
  claimCampaign,
  estadoCuotaFundacion,
  getMessagesBefore,
  getMoreFeedProducts,
  getTotalUnreadChats,
  getTotalUnreadNotifications,
  registrarClicEnlaceNegocio,
  rememberCampaign,
} satisfies Record<string, (...datos: never[]) => Promise<object | void>>;

export type AccionesDeFondo = typeof ACCIONES;

/** El cuerpo trae los datos de la acción, en su orden. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ accion: string }> }): Promise<Response> {
  const { accion } = await params;
  if (!Object.hasOwn(ACCIONES, accion)) return new Response(null, { status: 404 });
  const hacer = ACCIONES[accion as keyof AccionesDeFondo] as (...datos: unknown[]) => Promise<object | void>;
  return atender(request, async (datos) => {
    // Un dato que no se dio viaja como null, y para la acción no es lo mismo.
    const dados = Array.isArray(datos) ? datos.map((dato: unknown) => dato ?? undefined) : [];
    return (await hacer(...dados)) ?? {};
  });
}
