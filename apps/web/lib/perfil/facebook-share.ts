import "server-only";
import { normalizarFacebook } from "@vicino/shared";

const FACEBOOK_ORIGIN = "https://www.facebook.com";
const FACEBOOK_HOSTS = new Set(["facebook.com", "www.facebook.com", "m.facebook.com"]);
const SHARE_PATH = /^\/share\/([A-Za-z0-9_-]{6,32})\/?$/;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const LINK_HELP = "No pudimos confirmar que este enlace lleve a tu página. Abre tu página en Facebook desde el navegador y copia la dirección de la barra, o escribe el usuario de tu página.";

function parseFacebookUrl(input: string, base?: URL) {
  if (input.length > 2000 || /[\s\\]/u.test(input)) return null;
  try {
    const url = new URL(input, base);
    if (url.protocol !== "https:" || !FACEBOOK_HOSTS.has(url.hostname)
      || url.username || url.password || url.port) return null;
    return url;
  } catch {
    return null;
  }
}

function profileDestination(location: string, source: URL): string | null {
  let destination = parseFacebookUrl(location, source);
  if (destination && /^\/login\/?$/.test(destination.pathname)) {
    const next = destination.searchParams.get("next");
    destination = next ? parseFacebookUrl(next, destination) : null;
  }
  if (!destination) return null;

  const { pathname } = destination;
  if (!/^\/(?:profile\.php|@?[A-Za-z0-9.-]+|people\/[A-Za-z0-9._%-]+\/[0-9]{5,20})\/?$/.test(pathname)) {
    return null;
  }
  if (pathname.startsWith("/@")) destination.pathname = `/${pathname.slice(2)}`;
  const normalized = normalizarFacebook(destination.href);
  return normalized.ok ? normalized.valor : null;
}

/** A null result leaves direct URLs and usernames to the shared validator. */
export async function resolveFacebookShare(
  input: string,
  fetcher: typeof fetch = fetch,
): Promise<{ value: string } | { error: string } | null> {
  const submitted = input.trim();
  const url = parseFacebookUrl(submitted);
  if (!url || !/^\/share(?:\/|$)/.test(url.pathname)) return null;

  const path = /^https:\/\/(?:www\.|m\.)?facebook\.com(\/[^?#]*)/i.exec(submitted)?.[1];
  const token = path && SHARE_PATH.exec(path)?.[1];
  if (!token || submitted.length > 600) return { error: LINK_HELP };

  // Rebuild the request from a fixed origin and the validated token. The
  // caller's query and the response's destination never become a fetch URL.
  const source = new URL(`/share/${token}/`, FACEBOOK_ORIGIN);
  try {
    const response = await fetcher(source, {
      method: "HEAD",
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    const location = response.headers.get("location");
    const value = location && REDIRECT_STATUS.has(response.status) ? profileDestination(location, source) : null;
    return value ? { value } : { error: LINK_HELP };
  } catch {
    return { error: LINK_HELP };
  }
}
