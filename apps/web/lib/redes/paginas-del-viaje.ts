import { escaparAtributoHtml as escapar } from "../auth/callback-html";
import { REGRESO_A_LA_APP } from "./comprobante";
import { NOMBRE_DE_RED, type RedConectable } from "./estados-de-conexion";
import { finalSinConectar } from "./finales-del-viaje";
import { AL_MANDAR_EL_CODIGO, CON_UNA_VENTANA, LO_QUE_CAMBIA_EN_EL_TELEFONO, LO_QUE_COBRA_META } from "./pagina-de-whatsapp";
import type { FinalDelViaje } from "./pases-del-viaje";

/**
 * Las páginas de conectar.vicinomarket.com («Mis redes»). Son HTML suelto y no
 * páginas de la app porque el layout de VICINO busca la sesión, y en ese dominio no
 * hay: ni cabecera, ni menú, ni más guiones que los de public/conectar.
 *
 * Mismo diseño que lib/pagina-de-aviso.ts. La política de contenido de estas
 * direcciones está en next.config.ts.
 *
 * El nombre de la tienda lo escribe quien vende y el de la cuenta lo da Meta: todo
 * lo que no escribió VICINO pasa por `nombre`.
 */
const ESTILOS = `
:root { color-scheme: light dark; --bg: #FFF8F0; --fg: #1A1A2E; --fg-muted: #5C6360; }
@media (prefers-color-scheme: dark) { :root { --bg: #050907; --fg: #F4F1EB; --fg-muted: #A8B0AD; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body {
  margin: 0; min-height: 100vh; min-height: 100dvh;
  background: var(--bg); color: var(--fg);
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  padding: calc(24px + env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom));
  overflow-wrap: anywhere;
}
main { max-width: 416px; margin: 0 auto; }
.marca { font-weight: 800; font-size: 24px; letter-spacing: .02em; margin: 0 0 32px; }
h1 { font-size: 22px; line-height: 1.3; margin: 0 0 12px; }
h1:focus { outline: none; }
h2 { font-size: 16px; margin: 24px 0 8px; }
p { margin: 0 0 12px; }
.grande { font-size: 18px; }
.menor { color: var(--fg-muted); }
ol, ul { margin: 0; padding-left: 24px; }
li { margin: 0 0 8px; }
.boton {
  display: flex; align-items: center; justify-content: center;
  width: 100%; min-height: 48px; margin: 24px 0 0; padding: 12px 24px;
  border: 2px solid #1F5A4E; border-radius: 24px; background: #1F5A4E; color: #FFFFFF;
  font: inherit; font-weight: 600; text-align: center; text-decoration: none; cursor: pointer;
}
.otro { margin-top: 12px; border-color: var(--fg-muted); background: transparent; color: var(--fg); }
.boton:focus-visible { outline: 3px solid var(--fg); outline-offset: 3px; }
.aviso { border: 2px solid var(--fg-muted); border-radius: 12px; padding: 12px; }
`;

function pagina({ titulo, cuerpo, guiones = [] }: { titulo: string; cuerpo: string; guiones?: readonly string[] }): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${titulo} — VICINO</title>
<link rel="icon" href="data:,">
<style>${ESTILOS}</style>${guiones.map((guion) => `\n<script src="/conectar/${guion}" defer></script>`).join("")}
</head>
<body>
<main>
<p class="marca" aria-hidden="true">VICINO</p>
${cuerpo}
</main>
</body>
</html>
`;
}

/** Un nombre que escribió otra persona. `bdi`: uno de derecha a izquierda no revuelve la frase. */
const nombre = (texto: string): string => `<bdi>${escapar(texto)}</bdi>`;
const enNegritas = (texto: string): string => `<strong>${nombre(texto)}</strong>`;

const MIS_REDES = "/vender/redes";

const fecha = new Intl.DateTimeFormat("es-MX", { dateStyle: "long", timeZone: "America/Mexico_City" });
export const fechaLarga = (cuando: string): string => fecha.format(new Date(cuando));

/** Lo que se va a encontrar en la ventana de Meta, dicho antes de abrirla. */
const LO_QUE_PIDE_META: Record<RedConectable, readonly string[]> = {
  instagram: [
    // Meta la abre ahí aunque el teléfono tenga la app con la sesión iniciada.
    "Entra con Instagram o con Facebook. Con Instagram se entra en el navegador y no en la app: ten a la mano tu usuario y tu contraseña. VICINO no los ve.",
    "Elige el portafolio de tu negocio. Así llama Meta al lugar donde está tu cuenta.",
    "Elige tu cuenta, acepta los permisos y deja prendido el acceso a los mensajes.",
  ],
  messenger: [
    "Entra con Facebook.",
    "Elige el portafolio de tu negocio y la página que quieres conectar.",
    "Acepta los permisos y déjalos todos prendidos.",
  ],
  whatsapp: [
    "Entra con Facebook.",
    "Escribe el número que usas en WhatsApp Business.",
    "Elige el portafolio de tu negocio, o crea uno.",
    "Escanea el código desde la app WhatsApp Business.",
    "En la última pantalla, toca Finish.",
  ],
};

/**
 * /conectar/[red]: lleva todas sus partes y public/conectar/viaje.js enseña la que
 * toca. `data-red`, los `id` y los `data-dato` son lo que ese guion busca. En WhatsApp
 * sigue whatsapp.js, que tiene que estar cargado cuando viaje.js le pase la ventana.
 */
export function paginaParaAbrir({ red, vicino }: { red: RedConectable; vicino: string }): string {
  const laRed = NOMBRE_DE_RED[red];
  const conVentana = red === "whatsapp";
  return pagina({
    titulo: `Conectar ${laRed}`,
    guiones: conVentana ? ["whatsapp.js", "viaje.js"] : ["viaje.js"],
    cuerpo: `<noscript>
<style>#abriendo { display: none; }</style>
<h1>Falta JavaScript</h1>
<p>Sin él no se puede conectar tu cuenta. Préndelo en tu navegador y empieza de nuevo en VICINO.</p>
</noscript>
<section id="abriendo" data-red="${red}">
<h1 tabindex="-1">Un momento…</h1>
<p>Estamos abriendo tu conexión con ${laRed}.</p>
</section>
<section id="tienda" hidden>
<h1 tabindex="-1">Vas a conectar tu ${laRed} a <bdi data-dato="tienda"></bdi></h1>
<p>Es la tienda <bdi data-dato="usuario"></bdi>, en VICINO desde el <span data-dato="desde"></span>.</p>
<p><strong>Si tú no empezaste esto, cierra esta página.</strong></p>
${conVentana ? LO_QUE_CAMBIA_EN_EL_TELEFONO + LO_QUE_COBRA_META : ""}<h2>Lo que Meta te va a pedir</h2>
<ol>
${LO_QUE_PIDE_META[red].map((paso) => `<li>${paso}</li>`).join("\n")}
</ol>
${conVentana ? CON_UNA_VENTANA : `<a class="boton" id="seguir" hidden>Continuar con Meta</a>`}
<p class="aviso" id="sin-meta" hidden>Ahora no podemos abrir la ventana de Meta. No se conectó nada. Inténtalo más tarde.</p>
</section>${conVentana ? AL_MANDAR_EL_CODIGO : ""}
<section id="vencida" hidden>
<h1 tabindex="-1" data-dato="fin">Esto se venció</h1>
<p>Empieza de nuevo en «Mis redes». Si venías de la app de VICINO, cierra esta página.</p>
<a class="boton" href="${escapar(vicino)}${MIS_REDES}">Volver a VICINO</a>
</section>
<section id="sin-respuesta" hidden>
<h1 tabindex="-1">No pudimos abrir tu conexión</h1>
<p data-dato="motivo">Revisa tu internet e inténtalo de nuevo.</p>
<button type="button" class="boton" id="reintentar">Reintentar</button>
</section>`,
  });
}

/** «A», «A y B» o «A, B, C y 4 más». */
function enumerar(cuentas: readonly string[], cuantas: number): string {
  const nombres = cuentas.map(enNegritas);
  const faltan = cuantas - nombres.length;
  const partes = faltan > 0 ? [...nombres, `${faltan} más`] : nombres;
  return partes.length > 1 ? `${partes.slice(0, -1).join(", ")} y ${partes.at(-1)}` : partes.join("");
}

function deQueCuenta(cuentas: readonly string[], cuantas: number, laRed: string): string {
  if (cuantas <= 1) return `${cuentas[0] === undefined ? "tu cuenta" : enNegritas(cuentas[0])} en ${laRed}`;
  return cuentas.length === 0
    ? `una de las ${cuantas} cuentas que compartiste en ${laRed}`
    : `una de las cuentas que compartiste en ${laRed}: ${enumerar(cuentas, cuantas)}`;
}

const VOLVER = (destino: string): string => `<a class="boton" href="${escapar(destino)}">Volver a VICINO</a>`;

/** Los nombres del menú son los de la ayuda de Meta, que está en inglés. */
const QUITAR_EN_META =
  "En la configuración de tu negocio en Meta, quítale el permiso a VICINO en Business Settings &gt; Integrations &gt; Connected apps.";

/**
 * «Listo»: a dónde regresa Meta. La ve quien dio el permiso, y es su última palabra:
 * dice a qué tienda se lo dio y le deja cancelar.
 */
export function paginaDeFinal({ final, clave, vicino }: { final: FinalDelViaje; clave: string; vicino: string }): string {
  const { como, superficie, tienda, usuario, desde } = final;
  const laRed = NOMBRE_DE_RED[final.red];
  const regreso = superficie === "app" ? REGRESO_A_LA_APP : `${vicino}${MIS_REDES}`;

  if (como.que === "sin_conectar") {
    const { titulo, texto } = finalSinConectar(como.motivo, final.red);
    return pagina({ titulo, cuerpo: `<h1>${titulo}</h1>\n<p>${escapar(texto)}</p>\n${VOLVER(regreso)}` });
  }
  if (como.que === "ya_confirmada") {
    return pagina({
      titulo: "Ya estaba confirmada",
      cuerpo: `<h1>Ya estaba confirmada</h1>
<p class="grande">${enNegritas(tienda)} (${nombre(`@${usuario}`)}) ya confirmó esta conexión, y desde aquí no se puede cancelar.</p>
<p>Si es tu tienda, desconéctala en «Mis redes». Si no lo es: ${QUITAR_EN_META}</p>
${VOLVER(regreso)}`,
    });
  }
  return pagina({
    titulo: "Falta confirmarlo en VICINO",
    cuerpo: `<h1>Falta confirmarlo en VICINO</h1>
${como.noSeCancelo ? `<p role="alert" class="aviso">No pudimos cancelar. Inténtalo de nuevo.</p>\n` : ""}<p class="grande">Diste permiso para que la tienda ${enNegritas(tienda)} (${nombre(`@${usuario}`)}, en VICINO desde el ${fechaLarga(desde)}) reciba y conteste los mensajes de ${deQueCuenta(como.cuentas, como.cuantas, laRed)}.</p>
<p><strong>Si no es tu tienda, toca Cancelar.</strong></p>
<p>No compartas esta página ni su enlace con nadie.</p>
${VOLVER(`${regreso}#conexion=${como.comprobante}`)}
<form method="post" action="/api/redes/cancelar">
<input type="hidden" name="v" value="${escapar(clave)}">
<button type="submit" class="boton otro">Cancelar</button>
</form>`,
  });
}

/** «Listo» sin nada que enseñar: ya se usó, se venció o se abrió en otro navegador. */
export function paginaSinFinal({ vicino }: { vicino: string }): string {
  return pagina({
    titulo: "Esta página ya no sirve",
    cuerpo: `<h1>Esta página ya no sirve</h1>
<p>Empieza de nuevo en «Mis redes». Si venías de la app de VICINO, cierra esta página.</p>
<p class="menor">¿Diste un permiso y ya no lo quieres? ${QUITAR_EN_META}</p>
${VOLVER(`${vicino}${MIS_REDES}`)}`,
  });
}
