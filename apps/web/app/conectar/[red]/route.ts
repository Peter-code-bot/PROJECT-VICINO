import type { NextRequest } from "next/server";
import { z } from "zod";
import { REDES_CONECTABLES } from "@/lib/redes/estados-de-conexion";
import { paginaParaAbrir } from "@/lib/redes/paginas-del-viaje";
import { responderPagina, noExiste, vicinoDelViaje } from "@/lib/redes/ruta-del-viaje";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const redSchema = z.enum(REDES_CONECTABLES);

/**
 * GET conectar.vicinomarket.com/conectar/instagram#boleto=…: la primera página del
 * viaje. El servidor no ve el boleto: lo cambia el guion de la página.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ red: string }> }): Promise<Response> {
  const vicino = vicinoDelViaje(request);
  const { data: red } = redSchema.safeParse((await params).red);
  return vicino && red ? responderPagina(paginaParaAbrir({ red, vicino })) : noExiste();
}
