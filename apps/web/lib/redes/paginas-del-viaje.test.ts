/**
 * Las páginas de conectar.vicinomarket.com. Las ve quien va a dar permiso sobre su
 * cuenta, que puede no ser quien empezó: tienen que decir con todas sus letras a qué
 * tienda se la da, y dejarle echarse atrás.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { REDES_CONECTABLES, NOMBRE_DE_RED, type RedConectable } from "./estados-de-conexion";
import { MOTIVOS_DEL_VIAJE, finalSinConectar } from "./finales-del-viaje";
import { fechaLarga, paginaDeFinal, paginaParaAbrir, paginaSinFinal } from "./paginas-del-viaje";
import type { FinalDelViaje } from "./pases-del-viaje";

const VICINO = "https://vicinomarket.com";
const CLAVE = "0a1b2c3d";
const COMPROBANTE = "c".repeat(43);

const ANA = { red: "instagram", superficie: "web", tienda: "Panadería Ana", usuario: "panaderia-ana", desde: "2026-03-01T12:00:00+00:00" } as const;
type Como = FinalDelViaje["como"];
const final = (como: Como, cambios: Partial<FinalDelViaje> = {}): string => paginaDeFinal({ final: { ...ANA, ...cambios, como }, clave: CLAVE, vicino: VICINO });
const porConfirmar = (cuentas: string[], cuantas = cuentas.length): Como => ({ que: "por_confirmar", comprobante: COMPROBANTE, cuentas, cuantas });

/** Lo que se lee en la página, en un renglón. */
const textoDe = (html: string) =>
  html.replace(/<(style|title|noscript)>[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").replaceAll("&gt;", ">").trim();

const TODAS: Array<[caso: string, html: string]> = [
  ...REDES_CONECTABLES.map((red): [string, string] => [`abrir ${red}`, paginaParaAbrir({ red, vicino: VICINO })]),
  ["por confirmar", final(porConfirmar(["@panaderia.ana"]))],
  ...MOTIVOS_DEL_VIAJE.map((motivo): [string, string] => [motivo, final({ que: "sin_conectar", motivo })]),
  ["ya confirmada", final({ que: "ya_confirmada" })],
  ["sin final", paginaSinFinal({ vicino: VICINO })],
];

test("cada página se sostiene sola: nada de fuera, ningún guion en línea y un solo título", () => {
  for (const [caso, html] of TODAS) {
    assert.match(html, /^<!doctype html>\n<html lang="es">/, caso);
    assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">/, caso);
    assert.match(html, /<title>[^<]+ — VICINO<\/title>/, caso);
    // La política de estas páginas solo deja correr los guiones propios.
    assert.doesNotMatch(html, /\son[a-z]+=|javascript:|<iframe|<img|<script(?! src="\/conectar\/(?:viaje|whatsapp)\.js" defer><\/script>)/i, caso);
    // A dónde se puede ir desde aquí: a VICINO, y a ningún otro lado.
    for (const [, destino] of html.matchAll(/\s(?:href|src|action)="([^"]*)"/g)) {
      assert.match(destino!, /^(?:data:,|\/conectar\/(?:viaje|whatsapp)\.js|\/api\/redes\/cancelar|https:\/\/vicinomarket\.com\/vender\/redes(?:#conexion=c{43})?)$/, `${caso}: ${destino}`);
    }
    assert.equal(html.includes("undefined") || html.includes("[object"), false, caso);
  }
});

test("solo la página que abre el boleto carga guiones, y el de WhatsApp solo en la suya y primero", () => {
  const guiones = (html: string) => [...html.matchAll(/<script src="([^"]+)"/g)].map(([, src]) => src);
  for (const [caso, html] of TODAS) {
    const suyos = caso === "abrir whatsapp" ? ["/conectar/whatsapp.js", "/conectar/viaje.js"] : caso.startsWith("abrir") ? ["/conectar/viaje.js"] : [];
    assert.deepEqual(guiones(html), suyos, caso);
  }
});

test("al abrir: dice de qué red se trata, qué va a pedir Meta y qué hacer si no fuiste tú", () => {
  const LO_QUE_PIDE: Record<RedConectable, RegExp[]> = {
    instagram: [/Entra con Instagram o con Facebook/, /en el navegador y no en la app/, /tu usuario y tu contraseña/, /portafolio/, /acceso a los mensajes/],
    messenger: [/Entra con Facebook/, /portafolio/, /página/, /permisos/],
    whatsapp: [/Entra con Facebook/, /número/, /portafolio/, /WhatsApp Business/, /Finish/],
  };
  for (const red of REDES_CONECTABLES) {
    const texto = textoDe(paginaParaAbrir({ red, vicino: VICINO }));
    assert.match(texto, new RegExp(`Vas a conectar tu ${NOMBRE_DE_RED[red]} a `), red);
    assert.match(texto, /Si tú no empezaste esto, cierra esta página/, red);
    for (const pide of LO_QUE_PIDE[red]) assert.match(texto, pide, red);
    assert.match(texto, /Continuar con Meta/, red);
    // Sin JavaScript no se puede abrir el boleto, y hay que decirlo.
    assert.match(paginaParaAbrir({ red, vicino: VICINO }), /<noscript>[\s\S]*JavaScript[\s\S]*<\/noscript>/, red);
  }
});

// --- WhatsApp: lo que cambia en el teléfono, y una ventana que abre un guion ---

const DE_WHATSAPP = paginaParaAbrir({ red: "whatsapp", vicino: VICINO });
/** Lo que puede decir mientras va la ventana, por su `data-paso` o sus números de error. */
const PASOS = new Map([...DE_WHATSAPP.matchAll(/<p class="aviso" data-(?:paso|errores)="([^"]+)" hidden>([\s\S]*?)<\/p>/g)].map(([, cual = "", dice = ""]) => [cual, textoDe(dice)]));

test("antes de abrir la ventana de WhatsApp dice lo que va a cambiar en el teléfono; las otras dos no", () => {
  const texto = textoDe(DE_WHATSAPP);
  for (const cambia of [
    /dispositivos vinculados se desvinculan/, /hasta cuatro/, /WhatsApp para Windows/, /Wear OS/, /mensajes temporales/, /ver una vez/, /ubicación en vivo/,
    /listas de difusión/, /grupos[^.]*no pasan a VICINO/, /al menos cada dos semanas/,
  ]) {
    assert.match(texto, cambia);
    assert.ok(texto.search(cambia) < texto.indexOf("Continuar con Meta"), "antes del botón");
  }
  for (const red of ["instagram", "messenger"] as const) assert.doesNotMatch(paginaParaAbrir({ red, vicino: VICINO }), /en tu teléfono|data-paso|data-errores|terminando|WhatsApp/, red);
});

test("antes de abrir la ventana de WhatsApp dice cuánto no cuesta y quién cobra lo demás; las otras dos no cobran", () => {
  const texto = textoDe(DE_WHATSAPP);
  for (const cobra of [
    /Cada mes, tus primeras 1,000 respuestas desde VICINO no cuestan/, /Las demás te las cobra Meta, en la tarjeta que registres ahí/, /Sin tarjeta no se entregan/,
    /desde tu teléfono sigue sin costo/, /pueden cambiar/,
  ]) {
    assert.match(texto, cobra);
    assert.ok(texto.search(cobra) < texto.indexOf("Continuar con Meta"), "antes del botón");
  }
  for (const red of ["instagram", "messenger"] as const) assert.doesNotMatch(paginaParaAbrir({ red, vicino: VICINO }), /cobra|tarjeta|cuesta/, red);
});

test("el botón de WhatsApp no lleva a ninguna dirección, y lo que se va diciendo lo oye quien no ve la pantalla", () => {
  assert.match(DE_WHATSAPP, /<button type="button" class="boton" id="seguir" hidden>Continuar con Meta<\/button>/);
  assert.match(paginaParaAbrir({ red: "instagram", vicino: VICINO }), /<a class="boton" id="seguir" hidden>Continuar con Meta<\/a>/);
  const region = /<div role="status">([\s\S]*?)<\/div>/.exec(DE_WHATSAPP)?.[1] ?? "";
  assert.equal(region.match(/<p /g)?.length, PASOS.size, "todos ahí, y al principio ninguno se ve");
  assert.equal(DE_WHATSAPP.match(/data-(?:paso|errores)=/g)?.length, PASOS.size);
  assert.match(PASOS.get("cancelada")!, /^No se conectó nada/);
  assert.match(PASOS.get("sin-finish")!, /^No se conectó nada: faltó tocar Finish/);
  assert.match(PASOS.get("sin-aviso")!, /^No se conectó nada.*ventanas emergentes/);
  assert.match(PASOS.get("lista")!, /^Ya puedes continuar con Meta\.$/);
  // Quien puede seguir, sabe cómo.
  for (const paso of ["abierta", "cancelada", "sin-finish", "sin-aviso"]) assert.match(PASOS.get(paso)!, /tocar «Continuar con Meta»/, paso);
});

test("cada error que Meta publica tiene un solo texto, que dice qué hacer", () => {
  // developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/errors
  const DICE: Array<[numeros: number[], dice: RegExp]> = [
    [[3441069, 2655095, 2655048], /no está en la app WhatsApp Business.*pásalo/],
    [[4563015], /Actualízala/],
    [[2494064, 3441132, 3441049, 2655094, 2655093], /otro servicio o en VICINO\. Desconéctalo en WhatsApp Business: Ajustes > Cuenta > Plataforma de negocio > Desconectar\. En 15 minutos, empieza de nuevo en «Mis redes»/],
    [[3441093], /todavía se está desconectando.*más de un día\. Después, empieza de nuevo en «Mis redes»/],
    [[3441067, 3441062, 3441041], /otro portafolio/],
    [[3441042], /esa región/],
    [[3441077, 3441045], /no deja conectar ese número/],
    [[2655111, 3441107, 3441126, 3441070, 3441072], /^No es por tu número ni por tu teléfono: a VICINO le falta algo/],
  ];
  const publicados = [...PASOS.keys()].filter((cual) => /\d/.test(cual)).flatMap((cual) => cual.split(" ").map(Number));
  assert.deepEqual([...publicados].sort(), DICE.flatMap(([numeros]) => numeros).sort(), "ninguno falta, sobra ni se repite");
  for (const [numeros, dice] of DICE) for (const numero of numeros) {
    const [, texto = ""] = [...PASOS].find(([cual]) => cual.split(" ").includes(String(numero))) ?? [];
    assert.match(texto, dice, String(numero));
    assert.match(texto, /vuelve a intentarlo|Vuelve a intentarlo|empieza de nuevo|Sigue usándolo|Escríbenos/, String(numero));
    // Para cuando pasen, el viaje de esta página ya se venció: de esperar aquí no se conecta nada.
    if (/minutos|más de un día|más tarde/.test(texto)) assert.match(texto, /empieza de nuevo en «Mis redes»\.$/, String(numero));
    assert.ok(texto.length <= 190, `${numero}: ${texto.length} letras`);
  }
  // Los nuestros y los que no conocemos llevan el número a la vista, y a quién decírselo.
  for (const cual of ["2655111 3441107 3441126 3441070 3441072", "otro"]) {
    assert.match(DE_WHATSAPP, new RegExp(`"${cual}" hidden>[^\\n]*admin@vicinomarket\\.com[^\\n]*error <span data-dato="numero"></span>`), cual);
  }
  assert.doesNotMatch(PASOS.get("error")!, /número|error/, "sin número no se promete uno");
});

test("«Listo» dice a qué tienda le diste permiso, con su usuario y desde cuándo está en VICINO", () => {
  const texto = textoDe(final(porConfirmar(["@panaderia.ana"])));
  assert.match(texto, /Diste permiso para que la tienda Panadería Ana \(@panaderia-ana, en VICINO desde el 1 de marzo de 2026\) reciba y conteste los mensajes de @panaderia\.ana en Instagram\./);
  assert.match(texto, /Si no es tu tienda, toca Cancelar/);
  assert.match(texto, /No compartas esta página ni su enlace con nadie/);
});

test("si compartió varias cuentas, dice cuáles y que será una", () => {
  assert.match(textoDe(final(porConfirmar(["@a", "@b"]))), /los mensajes de una de las cuentas que compartiste en Instagram: @a y @b\./);
  assert.match(textoDe(final(porConfirmar(["@a", "@b", "@c"], 7))), /una de las cuentas que compartiste en Instagram: @a, @b, @c y 4 más\./);
  // Meta puede no dar el nombre.
  assert.match(textoDe(final(porConfirmar([], 1))), /los mensajes de tu cuenta en Instagram\./);
  assert.match(textoDe(final(porConfirmar([], 3))), /una de las 3 cuentas que compartiste en Instagram\./);
});

test("desde «Listo» se vuelve a donde se empezó, con el comprobante solo en el fragmento", () => {
  const web = final(porConfirmar(["@panaderia.ana"]));
  const app = final(porConfirmar(["@panaderia.ana"]), { superficie: "app" });
  assert.match(web, new RegExp(`<a class="boton" href="https://vicinomarket\\.com/vender/redes#conexion=${COMPROBANTE}">Volver a VICINO</a>`));
  assert.match(app, new RegExp(`<a class="boton" href="vicino://app/vender/redes#conexion=${COMPROBANTE}">Volver a VICINO</a>`));
  for (const html of [web, app]) {
    assert.equal(html.split(COMPROBANTE).length, 2, "el comprobante sale una sola vez, en ese enlace");
    assert.match(html, new RegExp(`<form method="post" action="/api/redes/cancelar">\\s*<input type="hidden" name="v" value="${CLAVE}">\\s*<button type="submit" class="boton otro">Cancelar</button>`));
  }
});

test("si no se conectó nada, dice por qué y no hay comprobante ni nada que cancelar", () => {
  for (const motivo of MOTIVOS_DEL_VIAJE) {
    for (const red of ["instagram", "whatsapp"] as const) for (const [superficie, vuelta] of [["web", `${VICINO}/vender/redes`], ["app", "vicino://app/vender/redes"]] as const) {
      const html = final({ que: "sin_conectar", motivo }, { red, superficie });
      const { titulo, texto } = finalSinConectar(motivo, red);
      assert.ok(html.includes(`<h1>${titulo}</h1>`) && textoDe(html).includes(texto), `${motivo}, ${red}`);
      assert.ok(html.includes(`<a class="boton" href="${vuelta}">Volver a VICINO</a>`), `${motivo}, ${superficie}`);
      assert.doesNotMatch(html, /conexion=|<form| > /, motivo);
    }
  }
});

test("si no se pudo cancelar, lo dice y deja cancelar otra vez", () => {
  const como = porConfirmar(["@panaderia.ana"]);
  const html = final({ ...como, noSeCancelo: true } as Como);
  assert.match(html, /<p role="alert"[^>]*>No pudimos cancelar\. Inténtalo de nuevo\.<\/p>/);
  assert.match(html, /action="\/api\/redes\/cancelar"/);
  assert.doesNotMatch(final(como), /role="alert"/);
});

test("si la tienda ya la confirmó, dice cómo quitar el permiso", () => {
  const texto = textoDe(final({ que: "ya_confirmada" }));
  assert.match(texto, /Panadería Ana \(@panaderia-ana\) ya confirmó/);
  assert.match(texto, /Connected apps/);
  assert.doesNotMatch(final({ que: "ya_confirmada" }), /conexion=|<form/);
});

test("sin final que enseñar no se afirma nada de ninguna conexión", () => {
  const html = paginaSinFinal({ vicino: VICINO });
  assert.doesNotMatch(textoDe(html), /No se conectó nada|se conectó|Diste permiso/);
  assert.match(textoDe(html), /Empieza de nuevo/);
  assert.doesNotMatch(html, /conexion=|<form/);
});

test("lo que escribió otra persona se lee como texto, nunca como parte de la página", () => {
  const MALO = `"><img src=x onerror=alert(1)><script>alert(1)</script>&amp;'`;
  for (const como of [porConfirmar([MALO, MALO], 5), { que: "ya_confirmada" }] as Como[]) {
    const html = final(como, { tienda: MALO, usuario: MALO });
    assert.doesNotMatch(html, /<img|<script/);
    assert.ok(html.includes("&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;amp;&#39;"));
  }
  // Un nombre escrito de derecha a izquierda no revuelve el resto de la frase.
  assert.match(final(porConfirmar(["@panaderia.ana"])), /<bdi>Panadería Ana<\/bdi>/);
});

test("la fecha es la de Puebla", () => {
  assert.equal(fechaLarga("2026-03-01T12:00:00+00:00"), "1 de marzo de 2026");
  assert.equal(fechaLarga("2026-03-01T04:00:00+00:00"), "28 de febrero de 2026");
});
