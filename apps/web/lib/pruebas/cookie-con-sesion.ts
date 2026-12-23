import { stringToBase64URL } from "@supabase/ssr";

/** La cookie que @supabase/ssr deja en el navegador con la sesion de esa cuenta, entera o en ese numero de trozos. */
export function cookieConSesion(userId: string, trozos = 1): string {
  const valor = `base64-${stringToBase64URL(JSON.stringify({ access_token: "a.b.c", refresh_token: "r", user: { id: userId, user_metadata: { nombre: "Peña" } } }))}`;
  if (trozos === 1) return `sb-proyecto-auth-token=${valor}`;
  const largo = Math.ceil(valor.length / trozos);
  return Array.from({ length: trozos }, (_, i) => `sb-proyecto-auth-token.${i}=${valor.slice(i * largo, (i + 1) * largo)}`).join("; ");
}
