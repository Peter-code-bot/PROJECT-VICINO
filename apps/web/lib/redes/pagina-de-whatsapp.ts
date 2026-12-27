import { escaparAtributoHtml as escapar } from "../auth/callback-html";
import { DESCONECTAR_EN_WHATSAPP_BUSINESS } from "./estados-de-conexion";

/**
 * Lo que tiene /conectar/whatsapp y no las otras dos: lo que va a cambiar en el teléfono, lo que
 * cobra Meta, y lo que se va diciendo de una ventana que abre un guion y no regresa a ninguna dirección.
 * public/conectar/whatsapp.js enseña lo que toca: lo busca por `id`, `data-paso` y `data-errores`.
 *
 * Lo que cambia en el teléfono y los números de los errores son los de Meta, en
 * developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/
 * onboarding-business-app-users y …/errors (leídos el 24-dic-2026).
 */
const CAMBIOS_EN_EL_TELEFONO: readonly string[] = [
  "Tus dispositivos vinculados se desvinculan. Después puedes volver a vincular hasta cuatro, pero no WhatsApp para Windows ni un reloj con Wear OS.",
  "En tus chats de uno a uno se apagan los mensajes temporales, los de ver una vez y la ubicación en vivo.",
  "Tus listas de difusión quedan solo para leer, y no se pueden crear nuevas.",
  "Tus grupos y tus llamadas siguen igual en el teléfono, y no pasan a VICINO.",
  "Abre WhatsApp Business al menos cada dos semanas. Si no, Meta corta la conexión.",
];

export const LO_QUE_CAMBIA_EN_EL_TELEFONO = `<h2>Lo que cambia en tu teléfono</h2>
<p>Sigues usando la app WhatsApp Business, con estos cambios:</p>
<ul>
${CAMBIOS_EN_EL_TELEFONO.map((cambio) => `<li>${cambio}</li>`).join("\n")}
</ul>
`;

/**
 * En …/business-messaging/whatsapp/pricing (leído el 26-dic-2026): 1,000 respuestas al mes por número, y sin
 * tarjeta las demás no se entregan. De la tarjeta, …/embedded-signup/overview dice además que va antes de escribir.
 */
export const LO_QUE_COBRA_META = `<h2>Lo que cobra Meta</h2>
<ul>
<li>Cada mes, tus primeras 1,000 respuestas desde VICINO no cuestan.</li>
<li>Las demás te las cobra Meta, en la tarjeta que registres ahí. Sin tarjeta no se entregan, y puede que te la pida desde el principio.</li>
<li>Contestar desde tu teléfono sigue sin costo.</li>
</ul>
<p>Los precios los pone Meta y pueden cambiar.</p>
`;

const OTRA_VEZ = "vuelve a tocar «Continuar con Meta»";
/** El viaje dura 15 minutos: lo que pide esperar no se puede retomar en esta página. */
const DE_NUEVO = "empieza de nuevo en «Mis redes»";
const NUMERO = `error <span data-dato="numero"></span>`;

/** Sin código el viaje sigue vivo: se dice qué pasó, y el botón se queda mientras dé tiempo. */
const PASOS: Record<string, string> = {
  preparando: "Estamos preparando la ventana de Meta…",
  "sin-script": "No pudimos cargar la ventana de Meta. Revisa tu internet y, si usas un bloqueador de anuncios, apágalo en esta página.",
  lista: "Ya puedes continuar con Meta.",
  abierta: `Sigue en la ventana de Meta. Si no se abrió, permite las ventanas emergentes en esta página y ${OTRA_VEZ}.`,
  cancelada: `No se conectó nada. Si fue sin querer, ${OTRA_VEZ}.`,
  "sin-finish": `No se conectó nada: faltó tocar Finish en la última pantalla de Meta. Para terminar, ${OTRA_VEZ}.`,
  "sin-aviso": `No se conectó nada. Para intentarlo de nuevo, ${OTRA_VEZ}. Si no se abre ninguna ventana, permite las ventanas emergentes en esta página.`,
  error: "Meta no dejó seguir y no se conectó nada. Vuelve a intentarlo en unos minutos.",
  otro: `Meta no dejó seguir y no se conectó nada. Vuelve a intentarlo. Si se repite, escríbenos a admin@vicinomarket.com y dinos que salió el ${NUMERO}.`,
};

/** Juntos los que se arreglan igual. Los últimos son nuestros: ahí la tienda no puede hacer nada. */
const ERRORES: ReadonlyArray<readonly [numeros: readonly number[], texto: string]> = [
  [[3441069, 2655095, 2655048], "Ese número no está en la app WhatsApp Business. Si usas WhatsApp normal, pásalo a WhatsApp Business y vuelve a intentarlo."],
  [[4563015], "Tu app WhatsApp Business no está al día. Actualízala en tu teléfono y vuelve a intentarlo."],
  [
    // Puede ser VICINO: un intento que se canceló o se venció cuando ya había terminado en Meta.
    [2494064, 3441132, 3441049, 2655094, 2655093],
    `Ese número ya está en otro servicio o en VICINO. Desconéctalo en WhatsApp Business: ${escapar(DESCONECTAR_EN_WHATSAPP_BUSINESS)}. En 15 minutos, ${DE_NUEVO}.`,
  ],
  [[3441093], `Ese número todavía se está desconectando de su servicio anterior. Puede tardar desde unos minutos hasta más de un día. Después, ${DE_NUEVO}.`],
  [[3441067, 3441062, 3441041], "Ese número es de otro portafolio de negocio. Vuelve a intentarlo y elige ese, o pídele a quien lo administra que lo conecte."],
  [[3441042], "Meta todavía no deja conectar números de esa región. Sigue usándolo en la app como siempre."],
  [[3441077, 3441045], "Por ahora Meta no deja conectar ese número. Sigue usándolo en la app como siempre."],
  [
    [2655111, 3441107, 3441126, 3441070, 3441072],
    `No es por tu número ni por tu teléfono: a VICINO le falta algo en Meta. Escríbenos a admin@vicinomarket.com y dinos que salió el ${NUMERO}.`,
  ],
];

/** El botón no es un enlace: la ventana hay que abrirla dentro del toque, y sale cuando ya se puede. */
export const CON_UNA_VENTANA = `<div role="status">
${Object.entries(PASOS).map(([paso, texto]) => `<p class="aviso" data-paso="${paso}" hidden>${texto}</p>`).join("\n")}
${ERRORES.map(([numeros, texto]) => `<p class="aviso" data-errores="${numeros.join(" ")}" hidden>${texto}</p>`).join("\n")}
</div>
<button type="button" class="boton" id="otra-vez" hidden>Reintentar</button>
<button type="button" class="boton" id="seguir" hidden>Continuar con Meta</button>`;

/** Mientras el código va al servidor, y si no se pudo mandar. */
export const AL_MANDAR_EL_CODIGO = `
<section id="terminando" hidden>
<h1 tabindex="-1">Estamos terminando</h1>
<p>No cierres esta página.</p>
</section>
<section id="sin-terminar" hidden>
<h1 tabindex="-1">No pudimos terminar</h1>
<p data-dato="motivo">Revisa tu internet e inténtalo de nuevo.</p>
<button type="button" class="boton" id="mandar-otra-vez">Reintentar</button>
</section>`;
