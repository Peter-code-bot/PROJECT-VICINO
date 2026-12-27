import { CORREO_DE_SOPORTE } from "@/lib/ayuda/preguntas";
import { urlPublica } from "@/lib/seo/paginas-para-buscadores";

/**
 * A donde avisar de una falla de seguridad (RFC 9116). Lo busca en esta direccion quien
 * encuentra una, sin cuenta: por eso no pasa por el proxy (el matcher de proxy.ts).
 *
 * La norma pide fecha de caducidad y recomienda menos de un año. Se escribe al compilar: cada
 * publicacion la recorre, y solo vence si el sitio pasa diez meses sin publicarse.
 */
export const dynamic = "force-static";

const DIAS_DE_VIGENCIA = 300;

export function GET(): Response {
  const caduca = new Date(Date.now() + DIAS_DE_VIGENCIA * 24 * 60 * 60 * 1000);
  return new Response(
    [
      `Contact: mailto:${CORREO_DE_SOPORTE}`,
      `Expires: ${caduca.toISOString()}`,
      "Preferred-Languages: es, en",
      `Canonical: ${urlPublica("/.well-known/security.txt")}`,
      "",
    ].join("\n"),
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
}
