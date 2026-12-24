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
  html.replace(/<(style|title|noscript)>[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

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
    // La política de estas páginas solo deja correr el guion propio.
    assert.doesNotMatch(html, /\son[a-z]+=|javascript:|<iframe|<img|<script(?! src="\/conectar\/viaje\.js" defer><\/script>)/i, caso);
    // A dónde se puede ir desde aquí: a VICINO, y a ningún otro lado.
    for (const [, destino] of html.matchAll(/\s(?:href|src|action)="([^"]*)"/g)) {
      assert.match(destino!, /^(?:data:,|\/conectar\/viaje\.js|\/api\/redes\/cancelar|https:\/\/vicinomarket\.com\/vender\/redes(?:#conexion=c{43})?)$/, `${caso}: ${destino}`);
    }
    assert.equal(html.includes("undefined") || html.includes("[object"), false, caso);
  }
});

test("solo la página que abre el boleto carga el guion", () => {
  for (const [caso, html] of TODAS) assert.equal(html.includes("<script"), caso.startsWith("abrir"), caso);
});

test("al abrir: dice de qué red se trata, qué va a pedir Meta y qué hacer si no fuiste tú", () => {
  const LO_QUE_PIDE: Record<RedConectable, RegExp[]> = {
    instagram: [/Entra con Instagram o con Facebook/, /portafolio/, /acceso a los mensajes/],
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
    for (const [superficie, vuelta] of [["web", `${VICINO}/vender/redes`], ["app", "vicino://app/vender/redes"]] as const) {
      const html = final({ que: "sin_conectar", motivo }, { superficie });
      const { titulo, texto } = finalSinConectar(motivo, "instagram");
      assert.ok(html.includes(`<h1>${titulo}</h1>`) && textoDe(html).includes(texto), motivo);
      assert.ok(html.includes(`<a class="boton" href="${vuelta}">Volver a VICINO</a>`), `${motivo}, ${superficie}`);
      assert.doesNotMatch(html, /conexion=|<form/, motivo);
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
