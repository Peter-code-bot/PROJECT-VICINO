import type { MetadataRoute } from "next";
import { reglasParaBuscadores, urlPublica } from "@/lib/seo/paginas-para-buscadores";

/**
 * /robots.txt. No pasa por el proxy (ver el matcher de proxy.ts): antes un
 * buscador recibia la redireccion a /login en lugar de las reglas.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", ...reglasParaBuscadores() },
    sitemap: urlPublica("/sitemap.xml"),
  };
}
