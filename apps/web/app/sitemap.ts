import type { MetadataRoute } from "next";
import { eventosDelMapa } from "@/lib/seo/eventos-del-mapa";
import { PAGINAS_DEL_MAPA, urlPublica } from "@/lib/seo/paginas-para-buscadores";

// Sin esto se arma una sola vez, al compilar, y los eventos cambian cada dia.
export const dynamic = "force-dynamic";

/** /sitemap.xml: solo lo que abre sin sesion, las paginas fijas y los eventos publicos. No pasa por el proxy. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return [...PAGINAS_DEL_MAPA.map(urlPublica), ...(await eventosDelMapa())].map((url) => ({ url }));
}
