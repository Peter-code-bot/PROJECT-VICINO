import type { Metadata } from "next";
import * as Sentry from "@sentry/nextjs";
import { loginPara } from "@/lib/auth/acceso-invitado";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { cortarTexto } from "@/lib/cortar-texto";
import { esCategoriaDeFicha } from "@/lib/navigation/ruta-de-ficha";
import { ogImageUrl } from "@/lib/og-image";
import { createClient } from "@/lib/supabase/server";
import { urlPublica } from "./paginas-para-buscadores";

type Tarjeta = Pick<Metadata, "openGraph" | "twitter">;

/** `/hogar/silla-de-madera` -> `silla-de-madera`. Lo que no es una publicacion, nada. */
function slugDeFicha(destino: string): string | null {
  const [, categoria, slug, ...resto] = new URL(destino, "https://vicino.invalid").pathname.split("/");
  return categoria && slug && resto.length === 0 && esCategoriaDeFicha(categoria) ? decodeURIComponent(slug) : null;
}

/**
 * La tarjeta que sale al pegar en un chat el enlace de una publicacion: titulo,
 * una foto y una descripcion corta.
 *
 * Quien arma la tarjeta (WhatsApp, Messenger...) no tiene sesion y la ficha lo
 * manda a /login?next=<ficha>: la tarjeta va ahi. Para ver la publicacion se
 * sigue pidiendo entrar. La lectura es la de quien no tiene cuenta, asi que lo
 * que esta en pausa, agotado o en revision no la tiene.
 *
 * Vacia si el destino no es una publicacion o no se pudo leer: queda la general.
 */
export async function tarjetaDelDestino(next: unknown): Promise<Tarjeta> {
  const destino = destinoAutenticadoSeguro(next);
  const slug = slugDeFicha(destino);
  if (!slug) return {};

  const supabase = await createClient();
  const { data: publicacion, error } = await supabase
    .from("products_services")
    .select("titulo, descripcion, imagen_principal, galeria_imagenes")
    .eq("slug", slug)
    .maybeSingle();
  if (error) Sentry.captureException(error, { tags: { surface: "tarjeta_del_enlace" } });
  if (!publicacion) return {};

  const title = publicacion.titulo;
  const description = cortarTexto(publicacion.descripcion ?? "", 160) || "Entra a VICINO para verla y escribirle a quien la publicó.";
  const images = [ogImageUrl(publicacion.imagen_principal, publicacion.galeria_imagenes, "")];
  return {
    // Reemplaza entero al del layout: por eso repite el sitio y el idioma. La
    // direccion es la de esta pagina: con la de la ficha, que regresa aqui,
    // Facebook daria vueltas.
    openGraph: { title, description, images, url: urlPublica(loginPara(destino)), siteName: "VICINO", locale: "es_MX", type: "website" },
    twitter: { card: "summary_large_image", title, description, images },
  };
}
