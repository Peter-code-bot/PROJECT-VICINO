import { escaparAtributoHtml } from "./auth/callback-html";
import { destinoSeguro } from "./auth/destino-seguro";

const enlace = (adonde: string, dice: string): string => `<a href="${escaparAtributoHtml(adonde)}">${dice}</a>`;

/**
 * La pagina de lo que el proxy responde por su cuenta, sin la app alrededor: el
 * 503 de lib/supabase/middleware.ts, y el 429 y el 404 de proxy.ts. Mismo diseno que
 * public/offline.html, pero sin JavaScript: «Reintentar» es un enlace. Los
 * estilos van en linea, que la CSP del sitio permite.
 *
 * Claro u oscuro lo decide el SISTEMA: el tema de VICINO vive en localStorage y
 * sin JavaScript no se puede leer.
 *
 * `titulo`, `texto` y `volver` los escribe el codigo, nunca la peticion. `reintentar`
 * es la direccion que se pidio, y `volver`, el inicio de VICINO. Sin ellas no hay boton.
 */
export function paginaDeAviso({ titulo, texto, reintentar, volver }: { titulo: string; texto: string; reintentar?: string; volver?: string }): string {
  const boton = [
    reintentar === undefined ? "" : enlace(destinoSeguro(reintentar.replaceAll("\\", "%5C")), "Reintentar"),
    volver === undefined ? "" : enlace(volver, "Volver a VICINO"),
  ].join("");
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${titulo} — VICINO</title>
<style>
:root { color-scheme: light dark; --bg: #FFF8F0; --fg: #1A1A2E; --fg-muted: #5C6360; }
@media (prefers-color-scheme: dark) { :root { --bg: #050907; --fg: #F4F1EB; --fg-muted: #A8B0AD; } }
* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100dvh;
  background: var(--bg); color: var(--fg);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  display: flex; align-items: center; justify-content: center;
  padding: calc(24px + env(safe-area-inset-top)) 24px calc(24px + env(safe-area-inset-bottom));
  text-align: center;
}
main { max-width: 360px; }
.marca { color: var(--fg); font-weight: 800; font-size: 28px; letter-spacing: .02em; margin: 0 0 32px; }
h1 { font-size: 20px; margin: 0 0 8px; }
p { color: var(--fg-muted); font-size: 15px; line-height: 1.5; margin: 0 0 28px; }
a {
  display: inline-flex; align-items: center; justify-content: center;
  min-height: 48px; min-width: 160px; padding: 0 24px; border-radius: 999px;
  background: #1F5A4E; color: #FFFFFF; font-weight: 600; font-size: 16px; text-decoration: none;
}
a:focus-visible { outline: 3px solid var(--fg); outline-offset: 3px; }
</style>
</head>
<body>
<main>
<p class="marca" aria-hidden="true">VICINO</p>
<h1>${titulo}</h1>
<p>${texto}</p>
${boton}
</main>
</body>
</html>
`;
}
