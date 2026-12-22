/**
 * Lo que VICINO le dice a los buscadores: que pueden leer (robots.txt) y que
 * paginas se les anuncian (sitemap.xml).
 *
 * robots.txt va al reves de lo habitual: cierra todo y abre solo lo que hoy se
 * ve sin sesion. Asi no hay que nombrar ninguna ruta privada para dejarla
 * fuera, y una pagina nueva nace cerrada hasta que alguien la apunte aqui.
 * Los que solo arman la tarjeta de un enlace tienen su propio grupo, abierto.
 *
 * Modulo puro: lo importan app/robots.ts, app/sitemap.ts y su prueba, que
 * compara cada ruta de aqui con requiereSesion() (lib/auth/acceso-invitado.ts).
 * Si una de estas paginas pasa a pedir sesion, esa prueba falla.
 */

const ORIGEN_PUBLICO = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";

/** Las paginas del mapa del sitio: abren sin sesion y tienen algo que leer. */
export const PAGINAS_DEL_MAPA = [
  "/",
  "/login",
  "/register",
  "/privacidad",
  "/terminos",
  "/eliminar-cuenta",
  "/centro-de-ayuda",
] as const;

/**
 * La pagina publica de un evento y su archivo de calendario: se comparten por
 * enlace y ya traen su tarjeta (canonical y openGraph). Lo que se indexa lo
 * decide cada pagina con su `robots`; aqui solo se deja leerlas.
 */
export const PATRON_DE_EVENTOS = "/comunidades/*/eventos/";

/**
 * Lo que una pagina necesita para pintarse (sin esto el buscador la ve rota) y
 * /.well-known/: ahi estan los dos archivos con que Android y iPhone comprueban
 * que los enlaces de VICINO abren la app. Sus verificadores leen robots.txt.
 */
export const RECURSOS = [
  "/.well-known/",
  "/_next/static/",
  "/_next/image",
  "/icons/",
  "/*.png$",
  "/*.jpg$",
  "/*.svg$",
  "/*.ico$",
  "/manifest.json$",
] as const;

/** La direccion publica de una ruta, bajo el dominio canonico. */
export function urlPublica(ruta: string): string {
  return new URL(ruta, ORIGEN_PUBLICO).href;
}

/**
 * Los que solo arman la tarjeta de un enlace pegado en un chat o en una red.
 * No indexan: piden la pagina una vez, sin sesion, y reciben lo mismo que
 * cualquiera sin sesion. Con la regla general cerrada no sacarian tarjeta.
 */
export const ROBOTS_DE_TARJETA = [
  "facebookexternalhit",
  "Facebot",
  "meta-externalfetcher",
  "Twitterbot",
  "LinkedInBot",
  "WhatsApp",
  "TelegramBot",
  "Slackbot-LinkExpanding",
  "Discordbot",
] as const;

export interface GrupoDeReglas {
  userAgent: string | string[];
  allow: string | string[];
  disallow?: string;
}

/**
 * Los grupos de robots.txt. En el general, cada pagina va con `$`: se abre esa
 * direccion exacta, no lo que cuelgue de ella ni sus variantes con parametros.
 */
export function reglasParaBuscadores(): GrupoDeReglas[] {
  const paginas = PAGINAS_DEL_MAPA.map((ruta) => `${ruta}$`);
  return [
    { userAgent: "*", allow: [...paginas, PATRON_DE_EVENTOS, ...RECURSOS], disallow: "/" },
    { userAgent: [...ROBOTS_DE_TARJETA], allow: "/" },
  ];
}
