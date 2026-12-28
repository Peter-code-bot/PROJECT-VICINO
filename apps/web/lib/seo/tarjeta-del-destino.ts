import { cache } from "react";
import type { Metadata } from "next";
import { publicProfileName } from "@vicino/shared";
import * as Sentry from "@sentry/nextjs";
import { loginPara } from "@/lib/auth/acceso-invitado";
import { conTope } from "@/lib/auth/con-tope";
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

/** `/vendedor/<id>` -> `<id>`. */
function idDeTienda(destino: string): string | null {
  return /^\/vendedor\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i
    .exec(new URL(destino, "https://vicino.invalid").pathname)?.[1] ?? null;
}

/** Una lectura por visita: la piden la tarjeta y la linea de la pagina de entrar. */
const leerPublicacion = cache(async (slug: string) => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("products_services")
    .select("titulo, descripcion, imagen_principal, galeria_imagenes")
    .eq("slug", slug)
    .maybeSingle();
  if (error) Sentry.captureException(error, { tags: { surface: "tarjeta_del_enlace" } });
  return data;
});

/** Solo quien vende y no esta oculto. */
async function leerTienda(id: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .select("nombre, nombre_negocio, seller_type, es_vendedor, foto, descripcion_negocio")
    .eq("id", id)
    .eq("es_vendedor", true)
    .eq("is_hidden", false)
    .maybeSingle();
  if (error) Sentry.captureException(error, { tags: { surface: "tarjeta_del_enlace" } });
  return data;
}

/** Entrar no espera mas que esto a saber como se llama la publicacion. */
const ESPERA_TITULO_MS = 1_500;

/** El titulo de la publicacion a la que se iba, para decir para que hace falta la cuenta. */
export async function tituloDelDestino(next: unknown): Promise<string | null> {
  const slug = slugDeFicha(destinoAutenticadoSeguro(next));
  const publicacion = slug && await conTope(leerPublicacion(slug), ESPERA_TITULO_MS).catch(() => null);
  const titulo = publicacion && publicacion.titulo.trim();
  return titulo ? cortarTexto(titulo, 80) : null;
}

/**
 * La tarjeta que sale al pegar en un chat el enlace de una publicacion o de una
 * tienda: titulo, una foto y una descripcion corta.
 *
 * Quien arma la tarjeta (WhatsApp, Messenger...) no tiene sesion y la pagina lo
 * manda a /login?next=<pagina>: la tarjeta va ahi. Para verla se
 * sigue pidiendo entrar. La lectura es la de quien no tiene cuenta, asi que lo
 * que esta en pausa, agotado o en revision no la tiene.
 *
 * Vacia si el destino es otra cosa o no se pudo leer: queda la general.
 */
export async function tarjetaDelDestino(next: unknown): Promise<Tarjeta> {
  const destino = destinoAutenticadoSeguro(next);
  const slug = slugDeFicha(destino);
  if (slug) {
    const publicacion = await leerPublicacion(slug);
    if (!publicacion) return {};
    return armarTarjeta(destino, {
      title: publicacion.titulo,
      description: cortarTexto(publicacion.descripcion ?? "", 160) || "Entra a VICINO para verla y escribirle a quien la publicó.",
      imagen: ogImageUrl(publicacion.imagen_principal, publicacion.galeria_imagenes, ""),
      card: "summary_large_image",
    });
  }

  const id = idDeTienda(destino);
  const tienda = id && await leerTienda(id);
  if (!tienda) return {};
  return armarTarjeta(destino, {
    title: publicProfileName(tienda, "Tienda"),
    description: cortarTexto(tienda.descripcion_negocio?.trim() ?? "", 160) || "Entra a VICINO para ver lo que vende y escribirle.",
    imagen: ogImageUrl(tienda.foto, null, ""),
    // Su foto es cuadrada: en la tarjeta grande saldria cortada.
    card: "summary",
  });
}

function armarTarjeta(destino: string, { title, description, imagen, card }: {
  title: string; description: string; imagen: string; card: "summary" | "summary_large_image";
}): Tarjeta {
  const images = [imagen];
  return {
    // Reemplaza entero al del layout: por eso repite el sitio y el idioma. La
    // direccion es la de esta pagina: con la del destino, que regresa aqui,
    // Facebook daria vueltas.
    openGraph: { title, description, images, url: urlPublica(loginPara(destino)), siteName: "VICINO", locale: "es_MX", type: "website" },
    twitter: { card, title, description, images },
  };
}
