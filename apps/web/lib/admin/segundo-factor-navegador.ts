/**
 * Lo que comparten en el navegador las dos pantallas del segundo factor: la del
 * panel (/admin/segundo-factor) y la de cualquier cuenta (/segundo-factor).
 */
import { conTope } from "@/lib/auth/con-tope";
import { reportarMensaje } from "@/lib/observability/reportar";
import { createClient } from "@/lib/supabase/client";
import { etiquetasDeFallo, type Etapa, type Fallo } from "./segundo-factor";
import type { ApiMfa } from "./segundo-factor-flujo";

let apiCompartida: ApiMfa | null = null;

/**
 * `supabase.auth.mfa` del cliente del navegador. Al verificar, supabase-js
 * guarda la sesión aal2 en las cookies de @supabase/ssr y el servidor la ve
 * en la siguiente petición. Se crea al primer uso (en un efecto o un clic),
 * nunca durante el render del servidor. Uno solo por página: el flujo recuerda
 * por él qué verificaciones siguen vivas.
 */
export function apiDeMfa(): ApiMfa {
  if (apiCompartida) return apiCompartida;
  const { mfa } = createClient().auth;
  apiCompartida = {
    getAuthenticatorAssuranceLevel: () => mfa.getAuthenticatorAssuranceLevel(),
    listFactors: () => mfa.listFactors(),
    unenroll: (parametros) => mfa.unenroll(parametros),
    enroll: (parametros) => mfa.enroll(parametros),
    challengeAndVerify: (parametros) => mfa.challengeAndVerify(parametros),
  };
  return apiCompartida;
}

/**
 * Al quitar el factor, Supabase baja la sesión a aal1, pero el token guardado
 * sigue diciendo aal2 hasta que se renueva. Si no se pudo, se renueva solo más tarde.
 */
export async function renovarSesion(): Promise<void> {
  await conTope(createClient().auth.refreshSession()).catch(() => undefined);
}

/** Solo lo inesperado, con etiquetas fijas: nunca el error, la clave ni el código. */
export function reportarFallo(etapa: Etapa, fallo: Fallo): void {
  if (!fallo.reportar) return;
  reportarMensaje("Segundo factor: fallo inesperado", { level: "warning", tags: etiquetasDeFallo(etapa, fallo) });
}

/**
 * Se va con navegación DURA. El caché del router del cliente guarda las páginas
 * hasta 30 s (staleTimes.dynamic en next.config.ts) y los layouts compartidos no
 * se vuelven a pedir en una navegación blanda: con un <Link> se vería lo de la
 * sesión de antes aunque ya sea aal2.
 *
 * El compás de 50 ms es el de hooks/use-logout.ts: en iOS, una carga pegada al
 * cambio de cookie puede salir sin ella.
 */
export function salirA(destino: string): void {
  setTimeout(() => window.location.replace(destino), 50);
}
