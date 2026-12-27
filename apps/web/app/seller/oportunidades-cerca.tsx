import { Suspense } from "react";
import * as Sentry from "@sentry/nextjs";
import { ClipboardList } from "lucide-react";
import { cookies } from "next/headers";
import { conTope } from "@/lib/auth/con-tope";
import { parseCoordinates } from "@/lib/geo/location-storage";
import { parseRadiusCookie } from "@/lib/geo/radius";
import { categoriasQueVende, oportunidadesDeVenta, OPORTUNIDADES_MAX } from "@/lib/solicitudes/oportunidades";
import type { createClient } from "@/lib/supabase/server";
import { FilaDePendiente, TeEsperan, type Pendiente } from "./te-esperan";

/** La página ya se ve mientras tanto; pasado esto, se queda sin la fila. */
const TOPE_MS = 5_000;

async function cuantasCerca(supabase: Awaited<ReturnType<typeof createClient>>, vendedorId: string): Promise<number> {
  const galletas = await cookies();
  const punto = parseCoordinates(galletas.get("vicino_location")?.value ?? "");
  if (!punto) return 0;
  const categorias = await categoriasQueVende(supabase, vendedorId);
  if (categorias.length === 0) return 0;
  const zona = { ...punto, radius: parseRadiusCookie(galletas.get("vicino_radius")?.value) };
  return (await oportunidadesDeVenta(supabase, vendedorId, zona, categorias)).length;
}

/**
 * La fila de «Te esperan» con las solicitudes abiertas de su zona que piden algo de lo que vende: las mismas de
 * «Oportunidades de venta», en Solicitudes, que es a donde lleva. Nulo si no hay, si no se sabe su zona o si no
 * se pudo leer. Nunca lanza: es un añadido y la página no la espera.
 */
export async function cargarOportunidades(supabase: Awaited<ReturnType<typeof createClient>>, vendedorId: string): Promise<Pendiente | null> {
  try {
    const cuantas = await conTope(cuantasCerca(supabase, vendedorId), TOPE_MS);
    if (cuantas === 0) return null;
    return {
      href: "/?feed=solicitudes",
      texto: cuantas === 1
        ? "Una solicitud cerca de ti pide algo de lo que vendes"
        : `${cuantas === OPORTUNIDADES_MAX ? `${cuantas} o más` : cuantas} solicitudes cerca de ti piden algo de lo que vendes`,
      Icono: ClipboardList,
    };
  } catch (error) {
    Sentry.captureException(error, { level: "warning", tags: { surface: "seller-te-esperan", query: "oportunidades" } });
    return null;
  }
}

/** `sola`: nadie más espera a la tienda, así que llega con todo y su bloque. */
async function CuandoLlegue({ oportunidades, sola }: { oportunidades: Promise<Pendiente | null>; sola: boolean }) {
  const fila = await oportunidades;
  if (!fila) return null;
  return sola ? <TeEsperan pendientes={[fila]} /> : <FilaDePendiente {...fila} />;
}

/**
 * Lo que ya se sabía y, cuando llega, la fila de las solicitudes al final. Solo se espera a esa fila: lo demás no se
 * vuelve a pintar, y quien va con teclado o con lector de pantalla no pierde su lugar.
 */
export function TeEsperanYOportunidades({ pendientes, oportunidades }: { pendientes: Pendiente[]; oportunidades: Promise<Pendiente | null> | null }) {
  const sola = pendientes.length === 0;
  const fila = oportunidades && <Suspense fallback={null}><CuandoLlegue oportunidades={oportunidades} sola={sola} /></Suspense>;
  return sola ? fila : <TeEsperan pendientes={pendientes}>{fila}</TeEsperan>;
}
