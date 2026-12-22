import type { MetadataRoute } from "next";
import { PAGINAS_DEL_MAPA, urlPublica } from "@/lib/seo/paginas-para-buscadores";

/** /sitemap.xml: solo las paginas que abren sin sesion. No pasa por el proxy. */
export default function sitemap(): MetadataRoute.Sitemap {
  return PAGINAS_DEL_MAPA.map((ruta) => ({ url: urlPublica(ruta) }));
}
