/**
 * Recorrido «comprar»: dos personas que se ponen de acuerdo, cada una con su telefono y a la vez.
 * Dos vendedoras (Vero, con negocio, y Lupe) y dos compradoras (Ana y Beti, en modo oscuro).
 */
import crypto from "node:crypto";
import zlib from "node:zlib";
import { BASE, comoPersona, crearCuenta, exigir, fechaPuebla, filas, hacerVendedora, lit, png, psql, publicacionDe, sembrarPersonas, una } from "./apoyo.mjs";
import { MOTOR, Telefono, abrirNavegador, escribirResumen, paso, rutaCorta } from "./telefono.mjs";

const SUF = MOTOR === "webkit" ? "W" : "C";
const navegador = await abrirNavegador();
const cuenta = (clave, nombre) => crearCuenta(`${clave}-${SUF}`.toLowerCase(), nombre);

/* ---------- apoyo de este recorrido ---------- */

const RUTA_DE_CHAT = /\/chat\/([0-9a-f]{8}-[0-9a-f-]{27})/;
const ficha = (p) => `/${p.categoria}/${p.slug}`;
const aLaVista = (t, selector) => t.page.locator(selector).filter({ visible: true }).first();
const control = (t, cual) => aLaVista(t, `[data-interaccion-control="${cual}"]`);
const boton = (t, nombre) => t.page.getByRole("button", { name: nombre, ...(typeof nombre === "string" ? { exact: true } : {}) }).filter({ visible: true }).first();
const hoja = (t, nombre) => t.page.getByRole("dialog", { name: nombre });
const caja = (t) => t.page.getByPlaceholder("Escribe un mensaje...");
const enviar = (t) => t.page.getByRole("button", { name: "Enviar mensaje" });
const burbuja = (t, texto) => t.page.locator("[data-message-id]").filter({ hasText: texto });
/** Cortado o sin respuesta: pudo salir. «No se envió» queda para cuando el servidor dice por que no. */
const SIN_CONFIRMAR = "No pudimos confirmar si se envió";
const globo = (t) => t.page.locator('#nav-chat span[aria-label$="sin leer"]').first();
const fila = (t, texto) => t.page.locator('a[href^="/chat/"]').filter({ hasText: texto }).filter({ visible: true });
const operacion = (t, titulo) => t.page.locator('[data-message-id] section[aria-label^="Operación:"]').filter({ hasText: titulo });
const alerta = (t) => t.page.locator('[role="alert"]:not(#__next-route-announcer__)').filter({ visible: true });
const numero = (consulta) => Number(psql(consulta));
const pausa = (ms) => new Promise((listo) => setTimeout(listo, ms));
const chatDe = (t) => RUTA_DE_CHAT.exec(t.page.url())?.[1] ?? null;
const falta = (...cosas) => exigir(cosas.every(Boolean), "no se puede: fallo un paso anterior del que depende");

/** Espera a que algo sea cierto, en la pantalla o en la base. */
async function hasta(condicion, mensaje, ms = 15_000) {
  const fin = Date.now() + ms;
  for (;;) {
    const valor = await condicion();
    if (valor) return valor;
    if (Date.now() > fin) throw new Error(typeof mensaje === "function" ? await mensaje() : mensaje);
    await pausa(250);
  }
}

/** Un toque que, si no entra, dice que hay encima. */
async function tocar(l, ms = 8_000) {
  try {
    await l.click({ timeout: ms });
  } catch (e) {
    const encima = await l.evaluate((b) => {
      const r = b.getBoundingClientRect();
      const quien = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return quien && !b.contains(quien) ? `${quien.tagName.toLowerCase()} «${(quien.innerText || quien.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 160)}»` : null;
    }, undefined, { timeout: 2_000 }).catch(() => null);
    throw new Error(encima ? `no se puede tocar: encima esta ${encima}` : String(e.message).split("\n").slice(0, 3).join(" / "));
  }
}

/** Lo que una pantalla pide sola, sin que nadie la toque. */
async function reposo(t, ms) {
  const pedidas = new Map();
  const anotar = (r) => {
    const que = `${r.method()} ${rutaCorta(r.url())}`;
    pedidas.set(que, (pedidas.get(que) ?? 0) + 1);
  };
  t.page.on("request", anotar);
  await pausa(ms);
  t.page.off("request", anotar);
  return [...pedidas].map(([que, n]) => `${n}x ${que}`).join(", ") || "nada";
}

/** La platica, medida: donde va, cuanto falta para el final y el primer mensaje que se lee. */
const platica = (t) => t.page.evaluate(() => {
  const lista = document.querySelector("[data-message-id]").closest(".overflow-y-auto");
  const marco = lista.getBoundingClientRect();
  const primero = [...lista.querySelectorAll("[data-message-id]")].find((m) => m.getBoundingClientRect().bottom > marco.top + 4);
  return {
    arriba: Math.round(lista.scrollTop), falta: Math.round(lista.scrollHeight - lista.clientHeight - lista.scrollTop),
    lee: (primero?.innerText ?? "").replace(/\s+/g, " ").slice(0, 40), id: primero?.dataset.messageId, alto: Math.round((primero?.getBoundingClientRect().top ?? 0) - marco.top),
  };
});
/** Sube como con el dedo: a tramos, hasta topar. */
const subir = (t) => t.page.evaluate(async () => {
  const lista = document.querySelector("[data-message-id]").closest(".overflow-y-auto");
  for (let i = 0; i < 200 && lista.scrollTop > 0; i++) {
    lista.scrollTop = Math.max(0, lista.scrollTop - 500);
    await new Promise((listo) => requestAnimationFrame(listo));
  }
});

/** 181, 182, 183, 151 -> «181-183 151». */
const tramos = (numeros) => {
  const partes = [];
  for (const n of numeros) {
    const ultima = partes.at(-1);
    if (ultima && n === ultima[1] + 1) ultima[1] = n;
    else partes.push([n, n]);
  }
  return partes.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(" ") || "nada";
};
const numerosDe = (texto) => [...texto.matchAll(/Plática larga (\d{3})/g)].map((m) => Number(m[1]));
const enLaPlatica = async (t) => numerosDe((await t.page.locator("[data-message-id]").allInnerTexts()).join("\n"));
/** Cada vez que el chat pide mensajes de antes: desde cual, y cuales le dan. */
function espiarPaginas(t, chat) {
  const pedidas = [];
  const oir = (r) => {
    if (r.method() !== "POST" || !r.headers()["next-action"]) return;
    const desde = /"(\d{4}-\d{2}-\d{2}T[^"]+)"/.exec(r.postData() ?? "")?.[1];
    if (!desde) return;
    const una_ = { desde, da: "sin respuesta" };
    pedidas.push(una_);
    r.response().then((x) => x?.text()).then((texto) => { una_.da = tramos(numerosDe(texto ?? "")); }, () => {});
  };
  t.page.on("request", oir);
  return async () => {
    await pausa(600);
    t.page.off("request", oir);
    return pedidas.map(({ desde, da }) => `antes del ${una(`select right(texto, 3) as n from public.messages where chat_id = ${lit(chat)} and created_at = ${lit(desde)}`)?.n ?? "?"}: ${da}`).join(" | ") || "ninguna";
  };
}

/**
 * Letras que casi no se leen: contraste menor a 3 contra el fondo liso que tienen detras. Corre en la pagina; lo que
 * va sobre fotos o degradados no se mide.
 */
function letrasPalidas() {
  const lienzo = document.createElement("canvas");
  lienzo.width = lienzo.height = 1;
  const pincel = lienzo.getContext("2d", { willReadFrequently: true });
  const leer = (color) => {
    pincel.clearRect(0, 0, 1, 1);
    pincel.fillStyle = color;
    pincel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pincel.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const sobre = ([r, g, b, a], [x, y, z]) => [r * a + x * (1 - a), g * a + y * (1 - a), b * a + z * (1 - a), 1];
  const luz = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const fondoDe = (e) => {
    const capas = [];
    for (let n = e; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.backgroundImage !== "none" || (s.backdropFilter && s.backdropFilter !== "none")) return null;
      const c = leer(s.backgroundColor);
      if (c[3] > 0) capas.push(c);
      if (c[3] === 1) break;
      if (n.tagName !== "BODY" && s.position === "fixed" && c[3] < 1) return null;
    }
    return capas.reverse().reduce((debajo, capa) => sobre(capa, debajo), [255, 255, 255, 1]);
  };
  const dialogos = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter((d) => d.getBoundingClientRect().width > 1);
  const raiz = dialogos.at(-1) ?? document.body;
  const vistas = new Map();
  for (const e of raiz.querySelectorAll("*")) {
    const texto = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join("").replace(/\s+/g, " ").trim();
    if (!texto || e.closest("[aria-hidden='true'], [disabled], script, style, .sr-only")) continue;
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue;
    const s = getComputedStyle(e);
    if (s.visibility === "hidden") continue;
    const centro = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1), r.top + r.height / 2);
    if (!centro || !(e.contains(centro) || centro.contains(e))) continue;
    const fondo = fondoDe(e);
    if (!fondo) continue;
    let opacidad = 1;
    for (let n = e; n; n = n.parentElement) opacidad *= Number(getComputedStyle(n).opacity);
    const [cr, cg, cb, ca] = leer(s.color);
    const tinta = sobre([cr, cg, cb, ca * opacidad], fondo);
    const [clara, oscura] = [luz(tinta), luz(fondo)].sort((a, b) => b - a);
    const contraste = (clara + 0.05) / (oscura + 0.05);
    if (contraste < 3) vistas.set(`«${texto.slice(0, 40)}» ${contraste.toFixed(1)} a ${s.fontSize}`, contraste);
  }
  return [...vistas].sort((a, b) => a[1] - b[1]).slice(0, 5).map(([que]) => que);
}

/** La fila de un chat, tocando «Ver más» las veces que haga falta. */
async function filaDe(t, id) {
  const suya = t.page.locator(`a[href="/chat/${id}"]`);
  await t.page.locator('a[href^="/chat/"]').first().waitFor();
  const mas = t.page.getByRole("button", { name: /Ver más/ });
  for (let i = 0; i < 4 && (await suya.count()) === 0 && (await mas.count()); i++) {
    await mas.first().click();
    await pausa(1_500);
  }
  return suya;
}

/** El chat siempre esta pidiendo algo: con cuatro segundos de red en calma basta. */
async function abrirTelefono(nombre, opciones) {
  const t = await Telefono.de(navegador, nombre, opciones);
  t.quieta = async () => {
    await t.page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
    await t.page.waitForTimeout(350);
  };
  // El optimizador de fotos rechaza la direccion de esta maquina: aqui se le sirve el archivo tal cual (igual que en vender.mjs).
  await t.ctx.route((u) => u.pathname === "/_next/image", async (route) => {
    const original = new URL(new URL(route.request().url()).searchParams.get("url") ?? "/", BASE);
    if (original.hostname !== "127.0.0.1") return route.fallback();
    const r = await fetch(original).catch(() => null);
    if (!r) return route.abort().catch(() => {});
    return route
      .fulfill({ status: r.status, contentType: r.headers.get("content-type") ?? "image/jpeg", body: Buffer.from(await r.arrayBuffer()) })
      .catch(() => {});
  });
  const revisar = t.revisar.bind(t);
  t.revisar = async (que, como) => {
    const informe = await revisar(que, como);
    const palidas = await t.page.evaluate(letrasPalidas).catch((e) => [`no se pudo medir: ${String(e).slice(0, 80)}`]);
    if (palidas.length) console.log(`   CONTRASTE ${que}: ${palidas.join(" | ")}`);
    return informe;
  };
  t.abiertas = new Map();
  t.page.on("request", (r) => t.abiertas.set(r, Date.now()));
  for (const fin of ["requestfinished", "requestfailed"]) t.page.on(fin, (r) => t.abiertas.delete(r));
  return t;
}

/** Lo que se ve en una pantalla, en el registro. Una vez basta: solo en Chrome. */
async function ver(t, que, selector = "main", largo = 2_600) {
  if (MOTOR === "webkit") return;
  console.log(`   -- ${que} (${t.quien}, ${rutaCorta(t.page.url())})`);
  console.log((await t.leer(selector, largo)).split("\n").map((linea) => `   > ${linea}`).join("\n"));
}

/** Si algo falla mientras se mira a otra persona, tambien se dice que veia ella. */
async function mirando(t, hacer) {
  try {
    return await hacer();
  } catch (e) {
    console.log(`      mientras tanto ${t.quien}, en ${rutaCorta(t.page.url())}, ve:`);
    console.log((await t.leer("body", 2_600).catch(() => "")).split("\n").map((linea) => `      | ${linea}`).join("\n"));
    throw e;
  }
}

const mensajesDe = (chat, texto = null) =>
  numero(`select count(*) from public.messages where chat_id = ${lit(chat)}${texto === null ? "" : ` and texto = ${lit(texto)}`};`);

async function decir(t, texto) {
  await caja(t).fill(texto);
  await enviar(t).click();
}

async function abrirChat(t, id) {
  await t.ir(`/chat/${id}`);
  await caja(t).waitFor({ timeout: 30_000 });
}

/** Desde la ficha: «Contactar» (mensaje) o «Quiero comprarlo» (comprar). */
async function contactar(t, pub, cual = "mensaje", { doble = false } = {}) {
  await t.ir(ficha(pub));
  const b = control(t, cual);
  await b.waitFor();
  if (doble) await b.dblclick();
  else await b.click();
  await t.page.waitForURL(RUTA_DE_CHAT, { timeout: 30_000 });
  await caja(t).waitFor({ timeout: 30_000 });
  await t.quieta();
  return chatDe(t);
}

/** PNG con grano: pesa como una foto de verdad, no como un dibujo de dos colores. */
function fotoConGrano(ancho, alto) {
  const trozo = (tipo, datos) => {
    const cuerpo = Buffer.concat([Buffer.from(tipo, "latin1"), datos]);
    const largo = Buffer.alloc(4);
    largo.writeUInt32BE(datos.length);
    const suma = Buffer.alloc(4);
    suma.writeUInt32BE(zlib.crc32(cuerpo));
    return Buffer.concat([largo, cuerpo, suma]);
  };
  const grano = crypto.randomBytes(1 << 16);
  const crudo = Buffer.alloc((ancho * 3 + 1) * alto);
  for (let y = 0; y < alto; y++) {
    const inicio = y * (ancho * 3 + 1) + 1;
    for (let x = 0; x < ancho * 3; x++) crudo[inicio + x] = 90 + ((x * 40) / (ancho * 3) | 0) + (grano[(y * 7919 + x) & 0xffff] & 31);
  }
  const cabecera = Buffer.alloc(13);
  cabecera.writeUInt32BE(ancho, 0);
  cabecera.writeUInt32BE(alto, 4);
  cabecera.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozo("IHDR", cabecera), trozo("IDAT", zlib.deflateSync(crudo, { level: 1 })), trozo("IEND", Buffer.alloc(0)),
  ]);
}
const foto = (nombre, color) => ({ name: nombre, mimeType: "image/png", buffer: png(900, 600, color) });

/** Una conversacion ya hecha, vieja y leida: no cuenta para el ritmo de envio de hoy. */
function sembrarChat(comprador, vendedora, publicacion, cuantos, texto) {
  const id = crypto.randomUUID();
  psql(`
    insert into public.chats (id, comprador_id, vendedor_id, ultimo_producto_id, created_at)
      values (${lit(id)}, ${lit(comprador.id)}, ${lit(vendedora.id)}, ${lit(publicacion.id)}, now() - interval '5 days');
    insert into public.messages (chat_id, autor_id, texto, created_at, leido_por_comprador, leido_por_vendedor)
      select ${lit(id)}, case when n % 2 = 1 then ${lit(comprador.id)}::uuid else ${lit(vendedora.id)}::uuid end,
        ${lit(texto)} || ' ' || lpad(n::text, 3, '0'), now() - interval '4 days' + n * interval '10 minutes', true, true
      from generate_series(1, ${cuantos}) n;
    update public.chats set no_leidos_comprador = 0, no_leidos_vendedor = 0 where id = ${lit(id)};`);
  return id;
}

/* ---------- personas, telefonos y publicaciones ---------- */

const vero = hacerVendedora(await cuenta("vero", "Verónica Luna"), { negocio: "Cocina de Vero" });
const lupe = hacerVendedora(await cuenta("lupe", "Guadalupe Ríos"));
const ana = await cuenta("ana", "Ana Compradora");
const beti = await cuenta("beti", "Beatriz Paz");

const pastel = publicacionDe(vero, { titulo: `Pastel de chocolate ${SUF}`, precio: 180, extra: { modo_precio: lit("precio"), precio_negociable: "false" } });
const vajilla = publicacionDe(vero, { titulo: `Vajilla de talavera ${SUF}`, precio: 650, extra: { modo_precio: lit("precio"), precio_negociable: "true" } });
const corte = publicacionDe(vero, {
  titulo: `Corte de cabello ${SUF}`, precio: 250, tipo: "servicio",
  extra: { allow_appointments: "true", appointment_start_time: lit("09:00"), appointment_end_time: lit("18:00"), appointment_duration_minutes: "60", appointment_days: "'{1,2,3,4,5,6}'::smallint[]" },
});
const bici = publicacionDe(lupe, { titulo: `Bicicleta azul ${SUF}`, precio: 900, extra: { modo_precio: lit("precio"), precio_negociable: "true" } });
const mesa = publicacionDe(lupe, { titulo: `Mesa plegable ${SUF}`, precio: 300, extra: { modo_precio: lit("precio"), precio_negociable: "false" } });

const V = await abrirTelefono("Vero (vende)");
const L = await abrirTelefono("Lupe (vende)");
const A = await abrirTelefono("Ana (compra)");
const B = await abrirTelefono("Beti (compra, oscuro)", { tema: "dark" });

let chatPastel = null;
let chatLargo = null;

try {
  await paso("0.1 la base desechable publica mensajes, chats y ventas en vivo, y tiene donde guardar las fotos", null, async () => {
    const vivas = filas("select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' order by 1").map((f) => f.tablename);
    const cubos = filas("select id, public, file_size_limit as tope, allowed_mime_types as tipos from storage.buckets where id in ('chat-media', 'review-media') order by id");
    exigir(["messages", "chats", "sale_confirmations"].every((tabla) => vivas.includes(tabla)), `en vivo solo estan: ${vivas.join(", ")}`);
    return `en vivo: ${vivas.join(", ")} · ${cubos.map((c) => `${c.id} ${c.public ? "publico" : "privado"} ${c.tope} ${c.tipos}`).join(" · ")}`;
  });
  await paso("0.2 las cuatro personas entran con su cuenta", A, async () => {
    for (const [t, persona] of [[V, vero], [L, lupe], [A, ana], [B, beti]]) {
      await t.ir("/login");
      await t.entrar(persona);
    }
  });

  /* ---------- 1. escribirle a quien vende ---------- */

  await paso("1.1 Ana toca «Contactar» en la ficha: abrir el chat no manda nada, y su primer mensaje llega al otro telefono sin recargar", A, async () => {
    await V.ir("/");
    exigir((await globo(V).count()) === 0, "Vero empieza con mensajes sin leer");
    await A.ir(ficha(pastel));
    await A.revisar("ficha-de-producto");
    await ver(A, "ficha de un producto");
    chatPastel = await contactar(A, pastel);
    exigir(mensajesDe(chatPastel) === 0, "abrir el chat ya mando algo");
    const inicio = Date.now();
    await decir(A, "Hola Verónica, ¿todavía hay pastel? 🎂");
    await burbuja(A, "¿todavía hay pastel?").waitFor();
    await mirando(V, () => globo(V).waitFor({ timeout: 20_000 }));
    const tardo = Date.now() - inicio;
    await A.revisar("chat-recien-abierto", { completa: false });
    await ver(A, "chat recien abierto", "body", 3_400);
    return `el globo de Vero dijo «${await globo(V).getAttribute("aria-label")}» a los ${tardo} ms`;
  });

  await paso("1.2 Vero abre su lista: ve a Ana, su mensaje y el numero; al leerlo el numero se va de la fila, de la barra y de la base", V, async () => {
    falta(chatPastel);
    await V.page.locator("#nav-chat").click();
    await V.page.waitForURL(/\/chat$/);
    const suya = fila(V, "Ana Compradora").first();
    const dice = async () => (await suya.innerText()).replace(/\s+/g, " ");
    await suya.waitFor();
    const antes = await dice();
    exigir(antes.includes("¿todavía hay pastel?") && antes.includes(pastel.titulo) && /^A 1 /.test(antes), `la fila dice «${antes}»`);
    await V.revisar("lista-de-chats");
    await suya.click();
    await burbuja(V, "¿todavía hay pastel?").waitFor();
    await hasta(() => numero(`select no_leidos_vendedor from public.chats where id = ${lit(chatPastel)};`) === 0, "la base sigue contando el mensaje como no leido");
    await V.page.getByRole("link", { name: "Volver a mensajes" }).click();
    await suya.waitFor();
    const inicio = Date.now();
    await hasta(async () => (await globo(V).count()) === 0, "el globo de la barra sigue ahi despues de leer");
    await hasta(async () => !/^A 1 /.test(await dice()), async () => `la fila sigue marcando uno sin leer: «${await dice()}»`);
    return `la fila se puso al dia a los ${Date.now() - inicio} ms`;
  });

  await paso("1.3 Vero contesta: a Ana le aparece sin recargar, y cada una ve la doble palomita de lo que ya se leyo", V, async () => {
    falta(chatPastel);
    await fila(V, "Ana Compradora").first().click();
    await caja(V).waitFor();
    await V.quieta();
    const inicio = Date.now();
    await decir(V, "¡Hola Ana! Sí, me quedan dos");
    await mirando(A, () => burbuja(A, "Sí, me quedan dos").waitFor({ timeout: 20_000 }));
    const tardo = Date.now() - inicio;
    await mirando(A, () => burbuja(A, "¿todavía hay pastel?").locator("svg.lucide-check-check").waitFor({ timeout: 15_000 }));
    await burbuja(V, "Sí, me quedan dos").locator("svg.lucide-check-check").waitFor({ timeout: 15_000 });
    return `llego a los ${tardo} ms`;
  });

  await paso("1.4 con la caja vacia o solo espacios no se puede enviar", A, async () => {
    falta(chatPastel);
    const antes = mensajesDe(chatPastel);
    exigir(await enviar(A).isDisabled(), "con la caja vacia el boton esta encendido");
    await caja(A).fill("   \n   ");
    exigir(await enviar(A).isDisabled(), "con puros espacios el boton esta encendido");
    await caja(A).press("Enter");
    await pausa(800);
    exigir(mensajesDe(chatPastel) === antes, "se guardo un mensaje de puros espacios");
    await caja(A).fill("");
  });

  await paso("1.5 doble toque en enviar: sale un solo mensaje", A, async () => {
    falta(chatPastel);
    await caja(A).fill("Quiero uno para el sábado");
    await enviar(A).dblclick();
    await burbuja(A, "Quiero uno para el sábado").first().waitFor();
    await A.quieta();
    exigir(mensajesDe(chatPastel, "Quiero uno para el sábado") === 1, `se guardaron ${mensajesDe(chatPastel, "Quiero uno para el sábado")}`);
    exigir((await burbuja(A, "Quiero uno para el sábado").count()) === 1, "se ve repetido en su pantalla");
    await hasta(async () => (await burbuja(V, "Quiero uno para el sábado").count()) === 1, "Vero no lo ve una sola vez");
  });

  await paso("1.6 acentos, emojis compuestos, signos y renglones llegan tal cual", A, async () => {
    falta(chatPastel);
    const texto = "Ñandú, pingüino y güera 👩‍👩‍👧‍👦 🏳️‍🌈\nSegundo renglón: «¿cuánto?» & 100% <3 cuesta <500 o >200";
    await decir(A, texto);
    await mirando(V, () => burbuja(V, "Ñandú, pingüino").waitFor());
    exigir(mensajesDe(chatPastel, texto) === 1, "en la base no quedo igual");
    const visto = await burbuja(V, "Ñandú, pingüino").locator("p").first().innerText();
    exigir(visto === texto, `Vero ve «${visto}»`);
  });

  await paso("1.7 un mensaje larguisimo: pegar 2,600 letras, lo que cabe, lo que se dice y que no se salga de la pantalla", A, async () => {
    falta(chatPastel);
    await caja(A).click();
    await A.page.keyboard.insertText(`${"palabra ".repeat(200)}${"x".repeat(1_000)}`);
    const quedo = (await caja(A).inputValue()).length;
    const dice = (await A.textoVisible("body")).match(/(?:caracteres|máximo|limite|límite|demasiado largo)[^.]{0,60}/i)?.[0] ?? "nada";
    const alto = (await caja(A).boundingBox())?.height;
    await enviar(A).click();
    await hasta(() => numero(`select coalesce(max(length(texto)), 0) from public.messages where chat_id = ${lit(chatPastel)};`) > 1_000, "no se guardo el mensaje largo");
    const guardado = numero(`select max(length(texto)) from public.messages where chat_id = ${lit(chatPastel)};`);
    const ancho = await mirando(V, async () => {
      const larga = burbuja(V, "palabra palabra").first();
      await larga.waitFor();
      return larga.evaluate((e) => ({ derecha: Math.round(e.firstElementChild.getBoundingClientRect().right), pantalla: innerWidth, dentro: e.firstElementChild.scrollWidth - e.firstElementChild.clientWidth }));
    });
    exigir(ancho.derecha <= ancho.pantalla && ancho.dentro <= 1, `la burbuja se sale: ${JSON.stringify(ancho)}`);
    return `de 2600 quedaron ${quedo}, se guardaron ${guardado}; avisa: ${dice}; la caja midio ${alto}px`;
  });

  await paso("1.8 una foto con texto y tres solas: se ven antes de mandarlas, llegan al otro telefono y se abren en grande", A, async () => {
    falta(chatPastel);
    const elegir = A.page.locator('form input[type="file"]');
    const porEnviar = A.page.getByAltText(/^Foto \d por enviar$/);
    await elegir.setInputFiles([foto("una.png", [200, 90, 40])]);
    await A.page.getByAltText("Foto 1 por enviar").waitFor();
    await A.revisar("chat-con-foto-por-enviar", { completa: false });
    await decir(A, "Así lo quiero");
    await mirando(V, () => burbuja(V, "Así lo quiero").getByRole("button", { name: "Ver la foto completa" }).waitFor({ timeout: 25_000 }));
    const antes = await V.page.getByRole("button", { name: "Ver la foto completa" }).count();
    await elegir.setInputFiles([foto("a.png", [20, 120, 80]), foto("b.png", [20, 60, 160]), foto("c.png", [150, 20, 120])]);
    await A.page.getByAltText("Foto 3 por enviar").waitFor();
    const toques = [];
    while (toques.length < 4 && (await porEnviar.count()) > 2) {
      await A.page.getByRole("button", { name: "Quitar la foto 2" }).click();
      toques.push(await hasta(async () => (await porEnviar.count()) === 2, "", 1_200).then(() => "se quito", () => "nada"));
    }
    exigir((await porEnviar.count()) === 2, `cada toque en quitar: ${toques.join(", ")}; quedan ${await porEnviar.count()}`);
    await enviar(A).click();
    await mirando(V, () => hasta(async () => (await V.page.getByRole("button", { name: "Ver la foto completa" }).count()) === antes + 2, "no llegaron las dos fotos solas", 25_000));
    await hasta(() => V.page.evaluate(() => [...document.querySelectorAll('img[alt="Foto enviada en el chat"]')].every((i) => i.complete && i.naturalWidth > 0)), async () => {
      // Las fotos se piden al asomarse: con esto se sabe si no llego la foto o si la platica no bajo hasta ella.
      const como = await V.page.evaluate(() => {
        const lista = document.querySelector("[data-message-id]").closest(".overflow-y-auto");
        return {
          faltaParaElFinal: Math.round(lista.scrollHeight - lista.clientHeight - lista.scrollTop), alto: lista.clientHeight, visible: document.visibilityState,
          fotos: [...document.querySelectorAll('img[alt="Foto enviada en el chat"]')].map((i) => ({ lista: i.complete, ancho: i.naturalWidth, arriba: Math.round(i.getBoundingClientRect().top), pedida: performance.getEntriesByName(i.src).length })),
        };
      }).catch((e) => String(e).slice(0, 120));
      return `alguna foto del chat no cargo: ${JSON.stringify(como)}`;
    });
    await V.page.getByRole("button", { name: "Ver la foto completa" }).last().click();
    const grande = hoja(V, "Foto ampliada");
    await grande.waitFor();
    await V.revisar("foto-ampliada", { completa: false });
    await grande.getByRole("button", { name: "Cerrar" }).first().click();
    await grande.waitFor({ state: "hidden" });
    return `toques para quitar una: ${toques.join(", ")}`;
  });

  await paso("1.9 siete fotos de golpe y un archivo que no es foto: se dice cuantas caben y no se pierde el texto", A, async () => {
    falta(chatPastel);
    const elegir = A.page.locator('form input[type="file"]');
    await caja(A).fill("Mira estas");
    await elegir.setInputFiles(Array.from({ length: 7 }, (_, i) => foto(`f${i}.png`, [30 * i, 90, 200 - 20 * i])));
    await A.page.getByAltText("Foto 5 por enviar").waitFor();
    exigir((await A.page.getByAltText(/^Foto \d por enviar$/).count()) === 5, "no quedaron cinco");
    const aviso = (await A.textoVisible("body")).match(/No se añadieron[^.]*\.[^.]*\.?/)?.[0] ?? null;
    exigir(aviso, "no dice que dejo fotos fuera");
    for (let i = 5; i > 0; i--) await A.page.getByRole("button", { name: `Quitar la foto ${i}` }).click();
    const antes = mensajesDe(chatPastel);
    await elegir.setInputFiles([{ name: "rota.png", mimeType: "image/png", buffer: Buffer.from("esto no es una foto") }]);
    await A.page.waitForTimeout(600);
    await enviar(A).click();
    const fallo = A.page.getByText(/No se pudieron enviar las fotos/).first();
    await fallo.waitFor();
    exigir((await caja(A).inputValue()) === "Mira estas", `el texto quedo «${await caja(A).inputValue()}»`);
    exigir(mensajesDe(chatPastel) === antes, "se guardo un mensaje con la foto rota");
    const dicho = await fallo.innerText();
    const quitar = A.page.getByRole("button", { name: "Quitar la foto 1" });
    if (await quitar.count()) await quitar.click();
    await caja(A).fill("");
    return `«${aviso}» · «${dicho}»`;
  });

  await paso("1.9b se corta la subida de la foto: lo dice, no pierde ni el texto ni la foto, y al volver a tocar sale una sola vez", A, async () => {
    falta(chatPastel);
    await abrirChat(V, chatPastel);
    await abrirChat(A, chatPastel);
    const alAlmacen = (url) => /\/storage\/v1\/object\/chat-media\//.test(url.pathname);
    const cortar = (ruta) => (ruta.request().method() === "POST" ? ruta.abort("connectionreset") : ruta.fallback());
    await A.page.locator('form input[type="file"]').setInputFiles([foto("pastel.png", [90, 160, 60])]);
    await A.page.getByAltText("Foto 1 por enviar").waitFor();
    await A.page.route(alAlmacen, cortar);
    await decir(A, "Va con foto");
    const fallo = A.page.getByText(/No se pudieron enviar las fotos/).first();
    await fallo.waitFor({ timeout: 40_000 });
    const dicho = await fallo.innerText();
    const quedo = [await caja(A).inputValue(), await A.page.getByAltText("Foto 1 por enviar").count()];
    await A.page.unroute(alAlmacen, cortar);
    exigir(quedo[0] === "Va con foto" && quedo[1] === 1 && mensajesDe(chatPastel, "Va con foto") === 0, `quedo ${JSON.stringify(quedo)}`);
    await enviar(A).click();
    await mirando(V, () => burbuja(V, "Va con foto").getByRole("button", { name: "Ver la foto completa" }).waitFor({ timeout: 25_000 }));
    exigir(mensajesDe(chatPastel, "Va con foto") === 1, `se guardaron ${mensajesDe(chatPastel, "Va con foto")}`);
    return `«${dicho}»`;
  });

  const ahora = () => una("select now()::text as hora").hora;
  const loSubido = (desde, cuantas = 1) => hasta(() => {
    const fotos = filas(`select (metadata->>'size')::int as bytes, metadata->>'mimetype' as tipo from storage.objects where bucket_id = 'chat-media' and name like ${lit(`${chatPastel}/%`)} and created_at > ${lit(desde)} order by created_at`);
    return fotos.length >= cuantas && fotos;
  }, "la foto no se subio", 40_000);
  const ultimaFoto = (t) => t.page.evaluate(async () => {
    const ultima = [...document.querySelectorAll('img[alt="Foto enviada en el chat"]')].at(-1);
    const b = new Uint8Array(await (await fetch(ultima.src)).arrayBuffer());
    return { bytes: b.length, firma: String.fromCharCode(...b.slice(0, 12)).replace(/[^\x20-\x7e]/g, "."), ancho: ultima.naturalWidth };
  });
  await paso("1.10 una foto que pesa como las de un telefono: cuanto pesa y que tipo tiene lo que se sube", A, async () => {
    falta(chatPastel);
    await abrirChat(A, chatPastel);
    const original = fotoConGrano(2400, 1800);
    const desde = ahora();
    await A.page.locator('form input[type="file"]').setInputFiles([{ name: "IMG_0001.png", mimeType: "image/png", buffer: original }]);
    await A.page.getByAltText("Foto 1 por enviar").waitFor();
    const inicio = Date.now();
    await enviar(A).click();
    const [subida] = await loSubido(desde);
    const tardo = Date.now() - inicio;
    await A.quieta();
    return `original ${original.length} bytes; se subieron ${subida.bytes} como ${subida.tipo} en ${tardo} ms; por dentro ${JSON.stringify(await ultimaFoto(A))}`;
  });

  await paso("1.10b la misma foto en un navegador que no sabe hacer WebP (la norma dice que entonces entrega PNG)", A, async () => {
    falta(chatPastel);
    await A.page.evaluate(() => {
      const deVerdad = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (listo, tipo, calidad) {
        return deVerdad.call(this, listo, tipo === "image/webp" ? "image/png" : tipo, calidad);
      };
    });
    const desde = ahora();
    await A.page.locator('form input[type="file"]').setInputFiles([{ name: "IMG_0002.png", mimeType: "image/png", buffer: fotoConGrano(2400, 1800) }]);
    await A.page.getByAltText("Foto 1 por enviar").waitFor();
    await enviar(A).click();
    const [subida] = await loSubido(desde);
    await A.quieta();
    const dentro = await ultimaFoto(A);
    exigir(dentro.firma.includes("WEBP") || subida.tipo === "image/png", `se guardo como ${subida.tipo} pero por dentro es ${dentro.firma} y pesa ${subida.bytes} bytes`);
    return `${subida.bytes} bytes, ${subida.tipo}, por dentro ${dentro.firma}`;
  });

  await paso("1.11 se va la senal con el chat abierto y algo a medio escribir: que tapa el aviso, y que queda al volver", A, async () => {
    falta(chatPastel);
    await abrirChat(A, chatPastel);
    await caja(A).fill("Estaba escribiendo esto");
    await A.ctx.setOffline(true);
    let visto;
    try {
      await A.page.getByText("Sin conexión").first().waitFor({ timeout: 8_000 }).catch(() => {});
      visto = await A.page.evaluate(() => {
        const tapado = (e) => {
          const r = e.getBoundingClientRect();
          const encima = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !e.contains(encima) && encima?.closest(".fixed")?.className.includes("inset-0") === true;
        };
        const mensajes = [...document.querySelectorAll("[data-message-id]")].slice(-4).map((m) => m.firstElementChild);
        return { caja: tapado(document.querySelector('textarea[placeholder="Escribe un mensaje..."]')), mensajes: mensajes.filter(tapado).length, de: mensajes.length };
      });
      await A.foto("chat-sin-senal", false);
      visto.dice = (await A.page.locator(".fixed.inset-0").filter({ visible: true }).last().innerText().catch(() => "nada")).replace(/\s+/g, " ");
    } finally {
      await A.ctx.setOffline(false);
    }
    await A.page.getByText("Sin conexión").first().waitFor({ state: "hidden", timeout: 10_000 });
    exigir((await caja(A).inputValue()) === "Estaba escribiendo esto", "al volver la senal ya no esta lo que escribia");
    await caja(A).fill("");
    exigir(!visto.caja && !visto.mensajes, `sin senal el aviso tapa la caja (${visto.caja}) y ${visto.mensajes} de los ultimos ${visto.de} mensajes: «${visto.dice}»`);
    return JSON.stringify(visto);
  });

  await paso("1.11b el servidor no contesta: el mensaje dice «No pudimos confirmar si se envió», y «Reintentar» manda uno solo", A, async () => {
    falta(chatPastel);
    await abrirChat(A, chatPastel);
    const esElEnvio = (url) => /^\/chat\/[0-9a-f-]{36}$/.test(url.pathname);
    await A.page.route(esElEnvio, (ruta) => (ruta.request().method() === "POST" ? ruta.abort("internetdisconnected") : ruta.fallback()));
    const inicio = Date.now();
    await decir(A, "Mensaje sin conexión");
    const mala = burbuja(A, "Mensaje sin conexión");
    await mala.getByText(SIN_CONFIRMAR).waitFor({ timeout: 30_000 });
    const tardo = Date.now() - inicio;
    const dicho = (await mala.innerText()).replace(/\s+/g, " ");
    await A.revisar("chat-no-se-envio", { completa: false });
    await A.page.unroute(esElEnvio);
    await tocar(mala.getByRole("button", { name: "Reintentar" }));
    await hasta(async () => (await mala.getByText(/No pudimos confirmar si se envió|No se envió|Enviando/).count()) === 0, "sigue sin enviarse con la red de vuelta", 30_000);
    await mirando(V, () => burbuja(V, "Mensaje sin conexión").first().waitFor({ timeout: 20_000 }));
    exigir(mensajesDe(chatPastel, "Mensaje sin conexión") === 1, `se guardaron ${mensajesDe(chatPastel, "Mensaje sin conexión")}`);
    return `tardo ${tardo} ms en decirlo: «${dicho}»`;
  });

  await paso("1.12 la conexion se cae justo despues de mandar (el servidor si lo guardo): no se duplica al reintentar", A, async () => {
    falta(chatPastel);
    const esElEnvio = (url) => /^\/chat\/[0-9a-f-]{36}$/.test(url.pathname);
    let cortados = 0;
    await A.page.route(esElEnvio, async (ruta) => {
      if (ruta.request().method() !== "POST" || cortados > 0) return ruta.fallback();
      cortados++;
      await ruta.fetch().catch(() => {});
      return ruta.abort("connectionreset");
    });
    await decir(A, "Se me corto la llamada");
    await hasta(() => cortados === 1, "no paso ningun envio por aqui");
    await pausa(4_000);
    const reintentar = burbuja(A, "Se me corto la llamada").getByRole("button", { name: "Reintentar" });
    const ofrece = await reintentar.count();
    if (ofrece) await reintentar.first().click();
    await A.quieta();
    await pausa(1_500);
    await A.page.unroute(esElEnvio);
    const guardados = mensajesDe(chatPastel, "Se me corto la llamada");
    const enPantalla = await burbuja(A, "Se me corto la llamada").count();
    exigir(guardados === 1 && enPantalla === 1, `en la base ${guardados}, en su pantalla ${enPantalla}`);
    return ofrece ? "ofrecio reintentar y no lo repitio" : "se dio cuenta solo de que ya estaba guardado";
  });

  await paso("1.13 salir del chat con un mensaje que no salio: se lo dicen", A, async () => {
    falta(chatPastel);
    const esElEnvio = (url) => /^\/chat\/[0-9a-f-]{36}$/.test(url.pathname);
    await A.page.route(esElEnvio, (ruta) => (ruta.request().method() === "POST" ? ruta.abort("internetdisconnected") : ruta.fallback()));
    await decir(A, "Este se queda en el camino");
    await burbuja(A, "Este se queda en el camino").getByText(SIN_CONFIRMAR).waitFor({ timeout: 30_000 });
    await A.page.getByRole("link", { name: "Volver a mensajes" }).click();
    const dicho = await A.aviso(/^error · No sabemos si le llegó tu mensaje a .+\. Míralo en el chat\./);
    await A.page.unroute(esElEnvio);
    exigir(mensajesDe(chatPastel, "Este se queda en el camino") === 0, "si se habia guardado");
    return dicho;
  });

  await paso("1.14 lo que se quedo escrito sin mandar sigue ahi al salir y volver", A, async () => {
    falta(chatPastel);
    await A.ir("/chat");
    await fila(A, pastel.titulo).first().click();
    await caja(A).waitFor();
    await A.quieta();
    await caja(A).fill("A medias, ahorita sigo");
    await A.page.getByRole("link", { name: "Volver a mensajes" }).click();
    await fila(A, pastel.titulo).first().waitFor();
    await fila(A, pastel.titulo).first().click();
    await caja(A).waitFor();
    await hasta(async () => (await caja(A).inputValue()) === "A medias, ahorita sigo", async () => `al volver la caja dice «${await caja(A).inputValue()}»`, 6_000);
    await caja(A).fill("");
  });

  await paso("1.15 tres mensajes con Vero en otra pantalla: el numero de la barra y el de la fila coinciden, y todo queda en cero al leer", V, async () => {
    falta(chatPastel);
    await V.ir("/buscar");
    await abrirChat(A, chatPastel);
    for (const n of [1, 2, 3]) {
      await decir(A, `Recado ${n} de Ana`);
      await burbuja(A, `Recado ${n} de Ana`).waitFor();
    }
    await hasta(() => numero(`select no_leidos_vendedor from public.chats where id = ${lit(chatPastel)};`) === 3, "la base no cuenta tres");
    const enVivo = await hasta(async () => /^3 /.test((await globo(V).getAttribute("aria-label", { timeout: 1_000 }).catch(() => "")) ?? "") && globo(V).getAttribute("aria-label"), async () => `la barra dice «${await globo(V).getAttribute("aria-label", { timeout: 1_000 }).catch(() => "nada")}»`, 20_000);
    await V.page.locator("#nav-chat").click();
    const suya = fila(V, "Ana Compradora").first();
    await suya.waitFor();
    const dice = async () => (await suya.innerText()).replace(/\s+/g, " ");
    const primero = await dice();
    const inicio = Date.now();
    await hasta(async () => /^A 3 /.test(await dice()) && (await dice()).includes("Recado 3 de Ana"), async () => `la fila dice «${await dice()}» y la barra «${enVivo}»`);
    const tardo = Date.now() - inicio;
    await suya.click();
    await burbuja(V, "Recado 3 de Ana").waitFor();
    await hasta(() => numero(`select no_leidos_vendedor from public.chats where id = ${lit(chatPastel)};`) === 0, "no queda en cero en la base");
    await V.ir("/");
    exigir((await globo(V).count()) === 0, "al volver al inicio la barra sigue marcando");
    await hasta(async () => (await burbuja(A, "Recado 3 de Ana").locator("svg.lucide-check-check").count()) === 1, "a Ana no le salio la doble palomita");
    return `la barra: «${enVivo}»; la fila al entrar «${primero.slice(0, 120)}», al dia a los ${tardo} ms`;
  });

  await paso("1.16 una platica de 260 mensajes en el telefono: abre en el ultimo y, al subir, trae los de antes en orden, sin repetir y sin brincar", A, async () => {
    chatLargo = sembrarChat(ana, lupe, bici, 260, "Plática larga");
    const dejarDeEspiar = espiarPaginas(A, chatLargo);
    await abrirChat(A, chatLargo);
    await burbuja(A, "Plática larga 260").first().waitFor();
    const abajo = await burbuja(A, "Plática larga 260").first().evaluate((e) => ({ arriba: Math.round(e.getBoundingClientRect().top), alto: innerHeight }));
    const alAbrir = tramos(await enLaPlatica(A));
    await pausa(3_000);
    console.log(`      al abrir: ${alAbrir}; tres segundos despues, sin tocar nada: ${tramos(await enLaPlatica(A))}`);
    exigir(abajo.arriba > 0 && abajo.arriba < abajo.alto, `al abrir, el ultimo queda en ${JSON.stringify(abajo)}`);
    const brincos = [];
    for (let vuelta = 0; vuelta < 9 && !(await enLaPlatica(A)).includes(1); vuelta++) {
      const antes = (await enLaPlatica(A)).length;
      const leia = await platica(A);
      await subir(A);
      const topo = await platica(A);
      await hasta(async () => (await enLaPlatica(A)).length > antes, `se quedo en ${antes} mensajes al subir hasta el tope`);
      await pausa(900);
      const lugar = await A.page.locator(`[data-message-id="${topo.id}"]`).last().evaluate((e) => Math.round(e.getBoundingClientRect().top - e.closest(".overflow-y-auto").getBoundingClientRect().top));
      brincos.push(`${lugar - topo.alto}px`);
      console.log(`      subida ${vuelta + 1}: de «${leia.lee}» hasta «${topo.lee}»; ahora tiene ${tramos(await enLaPlatica(A))}`);
    }
    const pedidas = await dejarDeEspiar();
    console.log(`      lo que pidio: ${pedidas}`);
    const quedo = await enLaPlatica(A);
    exigir(quedo.length === 260 && quedo.every((n, i) => n === i + 1), `se ven ${quedo.length} globos para 260 mensajes: ${tramos(quedo)}`);
    return `al cargar se movio lo que leia: ${brincos.join(", ")}`;
  });

  await paso("1.17 leyendo arriba en la platica larga, llega un mensaje nuevo: no te saca de donde lees", A, async () => {
    falta(chatLargo);
    await subir(A);
    await pausa(800);
    const antes = await platica(A);
    exigir(antes.falta > 1_000, `no se pudo subir: ${JSON.stringify(antes)}`);
    await abrirChat(L, chatLargo);
    await decir(L, "¿Sigues por aquí?");
    await mirando(A, () => burbuja(A, "¿Sigues por aquí?").waitFor({ timeout: 20_000 }));
    await pausa(2_500);
    const despues = await platica(A);
    const avisa = /mensajes? nuevos?|ir al último|bajar al final/i.test(await A.textoVisible("body"));
    exigir(despues.falta > 300, `leia «${antes.lee}» (faltaban ${antes.falta}px para el final) y al llegar el mensaje la pantalla se fue sola a «${despues.lee}» (faltan ${despues.falta}px)`);
    return `siguio leyendo «${despues.lee}»; le dice que hay algo nuevo abajo: ${avisa ? "si" : "no"}`;
  });

  await paso("1.17a la misma platica en el telefono, subiendo con el dedo, a tirones: en orden y sin repetir", A, async () => {
    falta(chatLargo);
    if (MOTOR === "webkit") return "el gesto con el dedo solo lo sabe hacer Chrome: aqui no se probo";
    const dejarDeEspiar = espiarPaginas(A, chatLargo);
    await abrirChat(A, chatLargo);
    await burbuja(A, "Plática larga 260").first().waitFor();
    const dedo = A.cdp;
    // El gesto ya hecho de Chrome (synthesizeScrollGesture) no mueve nada en GitHub: se pone, se arrastra y se levanta el dedo.
    const toca = (type, y) => dedo.send("Input.dispatchTouchEvent", { type, touchPoints: y === null ? [] : [{ x: 187, y }] });
    let tirones = 0;
    for (; tirones < 120 && !(await enLaPlatica(A)).includes(1); tirones++) {
      await toca("touchStart", 300);
      for (let y = 335; y <= 650; y += 35) {
        await toca("touchMove", y);
        await pausa(12);
      }
      await toca("touchEnd", null);
      await pausa(120);
    }
    await pausa(1_500);
    const quedo = await enLaPlatica(A);
    console.log(`      con ${tirones} tirones; lo que pidio: ${await dejarDeEspiar()}`);
    exigir(quedo.length > 50, `el dedo no movio la lista: ${JSON.stringify(await platica(A))}`);
    exigir(quedo.length === 260 && quedo.every((n, i) => n === i + 1), `se ven ${quedo.length} globos para 260 mensajes: ${tramos(quedo)}`);
    return `${tirones} tirones`;
  });

  await paso("1.17b la misma platica en la computadora, subiendo con la rueda del raton: en orden y sin repetir", null, async () => {
    falta(chatLargo);
    const P = await abrirTelefono("Ana (computadora, platica larga)", { escritorio: true });
    try {
      await P.ir("/login");
      await P.entrar(ana);
      const dejarDeEspiar = espiarPaginas(P, chatLargo);
      await abrirChat(P, chatLargo);
      await burbuja(P, "Plática larga 260").first().waitFor();
      const caja_ = await P.page.locator("[data-message-id]").last().evaluate((m) => {
        const r = m.closest(".overflow-y-auto").getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await P.page.mouse.move(caja_.x, caja_.y);
      let vueltas = 0;
      for (; vueltas < 400 && !(vueltas % 20 === 0 && (await enLaPlatica(P)).includes(1)); vueltas++) {
        await P.page.mouse.wheel(0, -240);
        await pausa(40);
      }
      await pausa(1_500);
      const quedo = await enLaPlatica(P);
      console.log(`      con ${vueltas} giros de rueda; lo que pidio: ${await dejarDeEspiar()}`);
      exigir(quedo.length === 260 && quedo.every((n, i) => n === i + 1), `se ven ${quedo.length} globos para 260 mensajes: ${tramos(quedo)}`);
      return `${vueltas} giros de rueda`;
    } finally {
      await P.cerrar();
    }
  });

  await paso("1.18 muchas conversaciones: 36 leidas y 2 viejas sin leer; las que faltan salen con «Ver más», sin repetirse", L, async () => {
    const gente = sembrarPersonas(`fila${SUF}`.toLowerCase(), 38);
    psql(`
      with nuevos as (
        insert into public.chats (comprador_id, vendedor_id, ultimo_producto_id, created_at)
        select u, ${lit(lupe.id)}, ${lit(bici.id)}, now() - interval '30 days' from unnest(array[${gente.map((g) => lit(g)).join(",")}]::uuid[]) u
        returning id, comprador_id)
      insert into public.messages (chat_id, autor_id, texto, created_at, leido_por_comprador, leido_por_vendedor)
      select id, comprador_id, 'Hola, ¿sigue disponible?', now() - interval '20 days', true, true from nuevos;
      update public.chats set no_leidos_vendedor = 0 where vendedor_id = ${lit(lupe.id)} and comprador_id <> ${lit(ana.id)};
      update public.chats set no_leidos_vendedor = 1 where vendedor_id = ${lit(lupe.id)} and comprador_id in (${lit(gente[0])}, ${lit(gente[1])});`);
    await L.ir("/chat");
    const filas_ = L.page.locator('a[href^="/chat/"]').filter({ visible: true });
    await filas_.first().waitFor();
    const primera = await filas_.count();
    const mas = L.page.getByRole("button", { name: /Ver más/ });
    let toques = 0;
    while ((await mas.count()) && toques < 5) {
      const antes = await filas_.count();
      await mas.first().click();
      toques++;
      await hasta(async () => (await filas_.count()) > antes || (await mas.count()) === 0, "«Ver más» no trajo nada");
    }
    const rutas = await filas_.evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    exigir(new Set(rutas).size === rutas.length, "hay conversaciones repetidas");
    exigir(rutas.length === 39, `salen ${rutas.length} de 39`);
    await L.revisar("lista-de-muchos-chats");
    return `primero ${primera}, luego ${rutas.length} con ${toques} toque(s); la barra dice «${await globo(L).getAttribute("aria-label").catch(() => "nada")}»`;
  });

  await paso("1.19 eliminar una conversacion pide confirmar; si la otra persona vuelve a escribir, regresa solo con lo nuevo", L, async () => {
    falta(chatLargo);
    await L.ir("/chat");
    await filaDe(L, chatLargo);
    const suya = L.page.locator(`div.relative:has(> a[href="/chat/${chatLargo}"])`).first();
    await suya.getByRole("button", { name: "Opciones del chat" }).click();
    await L.page.getByRole("menuitem", { name: "Eliminar chat" }).click();
    await L.page.getByRole("menuitem", { name: "¿Estás seguro?" }).click();
    await hasta(async () => (await L.page.locator(`a[href="/chat/${chatLargo}"]`).count()) === 0, "la fila sigue ahi");
    await L.ir("/chat");
    exigir((await (await filaDe(L, chatLargo)).count()) === 0, "al recargar volvio");
    await abrirChat(A, chatLargo);
    await decir(A, "Hola otra vez, ¿la bici?");
    await mirando(L, () => L.page.locator(`a[href="/chat/${chatLargo}"]`).waitFor({ timeout: 20_000 }));
    await L.page.locator(`a[href="/chat/${chatLargo}"]`).click();
    await burbuja(L, "Hola otra vez, ¿la bici?").waitFor();
    exigir((await burbuja(L, "Plática larga").count()) === 0, "volvieron los mensajes que habia eliminado");
    exigir((await burbuja(A, "Plática larga 260").count()) === 1, "a Ana tambien se le borraron");
  });

  await paso("1.20 «Atrás» del telefono: del chat a la ficha y de vuelta, sin quedarse atorada", A, async () => {
    const id = await contactar(A, pastel);
    exigir(id === chatPastel, "abrio otra conversacion con la misma persona");
    await A.page.goBack();
    await hasta(() => A.ruta.startsWith(ficha(pastel)), () => `«Atrás» lleva a ${rutaCorta(A.page.url())}`);
    await control(A, "mensaje").waitFor();
    await A.page.goForward();
    await caja(A).waitFor();
    await burbuja(A, "Recado 3 de Ana").waitFor();
  });

  await paso("1.21 quien vende no se puede escribir a si misma ni comprarse, ni por el enlace", V, async () => {
    await V.ir(ficha(pastel));
    exigir((await control(V, "mensaje").count()) === 0 && (await control(V, "comprar").count()) === 0, "su propia ficha le ofrece escribirse o comprar");
    await V.ir(`${ficha(pastel)}?preview=visitor`);
    const comprar = control(V, "comprar");
    if (await comprar.count()) {
      await comprar.click();
      await V.page.waitForURL(/\/chat/);
      await V.quieta();
    }
    const dice = await V.textoVisible("main");
    exigir(numero(`select count(*) from public.chats where comprador_id = vendedor_id;`) === 0, "se creo un chat consigo misma");
    return `como visitante y tocando comprar: «${dice.slice(0, 160)}»`;
  });

  await paso("1.22 el chat abierto veinte segundos sin tocarlo: que pide solo", A, async () => {
    falta(chatPastel);
    await abrirChat(A, chatPastel);
    const pide = await reposo(A, 20_000);
    const colgadas = [...A.abiertas].filter(([, desde]) => Date.now() - desde > 6_000).map(([r, desde]) => `${r.method()} ${rutaCorta(r.url())} (${Math.round((Date.now() - desde) / 1000)} s)`);
    return `en 20 s: ${pide}; sin terminar: ${colgadas.join(", ") || "ninguna"}`;
  });

  await paso("1.23 las dos escriben al mismo tiempo: nada se pierde y las dos ven el mismo orden", A, async () => {
    falta(chatPastel);
    await abrirChat(A, chatPastel);
    await abrirChat(V, chatPastel);
    await Promise.all([A, V].map(async (t) => {
      for (const n of [1, 2, 3, 4]) {
        await decir(t, `${t === A ? "Ana" : "Vero"} a la vez ${n}`);
        await pausa(120);
      }
    }));
    const orden = async (t) => (await t.page.locator("[data-message-id]").allInnerTexts()).map((x) => /(Ana|Vero) a la vez \d/.exec(x)?.[0]).filter(Boolean);
    await mirando(V, () => hasta(async () => (await orden(A)).length === 8 && (await orden(V)).length === 8, async () => `Ana ve ${(await orden(A)).length} y Vero ${(await orden(V)).length} de 8`, 20_000));
    await pausa(1_500);
    const [deAna, deVero] = [await orden(A), await orden(V)];
    exigir(deAna.join() === deVero.join(), `Ana: ${deAna.join(", ")} // Vero: ${deVero.join(", ")}`);
  });

  await paso("1.24 desde la tienda, «Mensaje» abre la conversacion que ya tienen y no manda nada solo", A, async () => {
    falta(chatPastel);
    const antes = mensajesDe(chatPastel);
    await A.ir(`/vendedor/${vero.id}`);
    await A.page.getByRole("link", { name: "Mensaje" }).click();
    await A.page.waitForURL(RUTA_DE_CHAT, { timeout: 30_000 });
    await caja(A).waitFor();
    exigir(chatDe(A) === chatPastel, "abrio otra conversacion");
    exigir(mensajesDe(chatPastel) === antes, "mando algo solo");
  });

  await paso("1.25 un nombre y un titulo larguisimos: la lista, el chat, la solicitud y el formulario caben en 375 px", L, async () => {
    const titulo = `Juego de comedor Esternocleidomastoideo-Otorrinolaringologico tallado a mano para doce personas, color nogal claro ${SUF}`.slice(0, 120);
    const comedor = publicacionDe(lupe, { titulo, precio: 12345678.5, extra: { modo_precio: lit("precio"), precio_negociable: "false" } });
    const antes = una(`select nombre from public.profiles where id = ${lit(beti.id)}`).nombre;
    psql(`update public.profiles set nombre = 'María Guadalupe de los Ángeles Hernández-Etcheverría Montes de Oca y Villaseñor' where id = ${lit(beti.id)};`);
    try {
      const chat = await contactar(B, comedor, "comprar");
      await operacion(B, "Esternocleido").first().waitFor();
      await B.revisar("chat-titulo-largo-oscuro", { completa: false });
      await L.ir("/chat");
      await fila(L, "Montes de Oca").first().waitFor();
      await L.revisar("lista-nombre-largo", { completa: false });
      await abrirChat(L, chat);
      await operacion(L, "Esternocleido").first().waitFor();
      const informe = await L.revisar("chat-nombre-largo", { completa: false });
      const cabecera = await L.page.locator('a[aria-label^="Ver perfil de"]').first().evaluate((e) => ({ ancho: Math.round(e.getBoundingClientRect().width), texto: e.innerText.replace(/\s+/g, " ").slice(0, 120) }));
      await operacion(L, "Esternocleido").getByRole("button", { name: "Rechazar venta" }).click();
      await hoja(L, /¿Rechazar/).getByRole("button", { name: /^Sí, rechazar/ }).click();
      await operacion(L, "Esternocleido").getByText("Venta rechazada").waitFor();
      exigir(informe.sobra <= 0 && !informe.tapados.length, JSON.stringify(informe).slice(0, 300));
      return `la cabecera mide ${cabecera.ancho}px y dice «${cabecera.texto}»`;
    } finally {
      psql(`update public.profiles set nombre = ${lit(antes)} where id = ${lit(beti.id)}; update public.products_services set estatus = 'pausado' where id = ${lit(comedor.id)};`);
    }
  });

  /* ---------- 2. respuestas rapidas ---------- */

  const hojaDeRespuestas = () => V.page.getByRole("dialog").filter({ visible: true }).last();
  await paso("2.1 Vero crea dos respuestas rapidas; vacia o repetida se le explica", V, async () => {
    falta(chatPastel);
    await abrirChat(V, chatPastel);
    await V.tocarHasta(boton(V, "Respuestas rápidas"), hoja(V, "Respuestas rápidas"));
    const h = hojaDeRespuestas();
    await V.revisar("respuestas-vacias", { completa: false });
    await h.getByRole("button", { name: "Nueva respuesta" }).click();
    await h.getByRole("button", { name: "Guardar" }).click();
    const vacia = await h.getByText(/Ponle nombre y texto/).innerText();
    for (const [nombre, texto] of [["Horario", "Entrego de 9 a 6, de lunes a sábado 🕘"], ["Ubicación", "Estoy en el Centro, a una cuadra del zócalo"]]) {
      if (!(await h.getByLabel("Nombre").count())) await h.getByRole("button", { name: "Nueva respuesta" }).click();
      await h.getByLabel("Nombre").fill(nombre);
      await h.getByLabel("Texto").fill(texto);
      await h.getByRole("button", { name: "Guardar" }).click();
      await h.getByRole("button", { name: `Cambiar «${nombre}»` }).waitFor();
    }
    await h.getByRole("button", { name: "Nueva respuesta" }).click();
    await h.getByLabel("Nombre").fill("horario");
    await h.getByLabel("Texto").fill("otra");
    await h.getByRole("button", { name: "Guardar" }).click();
    const repetida = await h.getByText(/Ya tienes una respuesta con ese nombre/).innerText();
    await V.revisar("respuesta-repetida", { completa: false });
    await h.getByRole("button", { name: "Cancelar" }).click();
    await V.page.keyboard.press("Escape");
    // Mientras la hoja se va tapa toda la pantalla: un dedo no alcanza la caja, y al irse le devuelve el foco a su boton.
    await hoja(V, "Respuestas rápidas").waitFor({ state: "hidden" });
    exigir(numero(`select count(*) from public.respuestas_rapidas where user_id = ${lit(vero.id)};`) === 2, "no quedaron dos");
    return `«${vacia}» · «${repetida}»`;
  });

  await paso("2.2 con «/» sale la lista, elegir pone el texto sin mandarlo, y luego se manda", V, async () => {
    falta(chatPastel);
    const antes = mensajesDe(chatPastel);
    await caja(V).fill("");
    await caja(V).pressSequentially("/hor", { delay: 60 });
    const opciones = V.page.getByRole("listbox", { name: "Respuestas rápidas" }).getByRole("option");
    await opciones.first().waitFor();
    await hasta(async () => (await opciones.count()) === 1, async () => `con «/hor» salen ${await opciones.count()}`, 5_000);
    await opciones.first().click();
    exigir((await caja(V).inputValue()).includes("Entrego de 9 a 6"), `la caja dice «${await caja(V).inputValue()}»`);
    exigir(mensajesDe(chatPastel) === antes, "se mando sola");
    await enviar(V).click();
    await mirando(A, () => burbuja(A, "Entrego de 9 a 6, de lunes a sábado 🕘").waitFor());
  });

  await paso("2.3 cambiar y borrar una respuesta rapida", V, async () => {
    falta(chatPastel);
    await caja(V).fill("");
    await V.tocarHasta(boton(V, "Respuestas rápidas"), hoja(V, "Respuestas rápidas"));
    const h = hojaDeRespuestas();
    await h.getByRole("button", { name: "Cambiar «Ubicación»" }).click();
    await h.getByLabel("Texto").fill("Estoy en Cholula");
    await h.getByRole("button", { name: "Guardar" }).click();
    await hasta(() => numero(`select count(*) from public.respuestas_rapidas where user_id = ${lit(vero.id)} and texto = 'Estoy en Cholula';`) === 1, "no se guardo el cambio");
    await h.getByRole("button", { name: "Cambiar «Ubicación»" }).click();
    await h.getByRole("button", { name: "Borrar" }).click();
    await h.getByRole("button", { name: "Sí, borrar" }).click();
    await hasta(() => numero(`select count(*) from public.respuestas_rapidas where user_id = ${lit(vero.id)};`) === 1, "no se borro");
    await V.page.keyboard.press("Escape");
  });

  /* ---------- 3. citas ---------- */

  const agenda = (t) => hoja(t, "Agendar cita");
  async function abrirAgenda(t, pub) {
    await t.ir(ficha(pub));
    await t.tocarHasta(boton(t, "Agendar cita"), agenda(t));
    await agenda(t).getByText(/Revisando los horarios|Buscando el siguiente/).waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});
    return agenda(t);
  }
  async function elegirDia(h, fecha) {
    const [anio, mes, dia] = fecha.split("-").map(Number);
    const nombre = new Intl.DateTimeFormat("es-MX", { month: "long", year: "numeric" }).format(new Date(anio, mes - 1, 15));
    for (let i = 0; i < 7 && (await h.getByText(nombre).count()) === 0; i++) await h.getByRole("button", { name: "Mes siguiente" }).click();
    await h.getByRole("button", { name: String(dia), exact: true }).click();
    await h.getByText(/Revisando los horarios/).waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});
  }
  const diaDeLaSemana = (fecha) => new Date(`${fecha}T12:00:00Z`).getUTCDay();
  const habiles = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(fechaPuebla).filter((f) => diaDeLaSemana(f) !== 0);
  const [manana, otroDia, tercerDia] = habiles;
  const domingo = [1, 2, 3, 4, 5, 6, 7].map(fechaPuebla).find((f) => diaDeLaSemana(f) === 0);
  const citasDe = (fecha, hora = null) => filas(`select id, buyer_id, status, notes, left(appointment_start::text, 5) as hora from public.appointments
    where product_id = ${lit(corte.id)} and appointment_date = ${lit(fecha)}${hora ? ` and appointment_start = ${lit(hora)}` : ""} order by created_at`);

  await paso("3.1 Ana pide una cita dentro del horario, con nota: se guarda, se lo dicen y queda el recado en el chat", A, async () => {
    const h = await abrirAgenda(A, corte);
    await A.revisar("agendar-cita", { completa: false });
    await ver(A, "agendar cita", '[role="dialog"]', 2_600);
    await elegirDia(h, manana);
    await h.getByRole("button", { name: /^10:00/ }).click();
    await h.getByPlaceholder("Notas para el prestador del servicio...").fill("Traigo el cabello largo, ¿alcanza la hora?");
    await h.getByRole("button", { name: "Confirmar y Agendar" }).dblclick();
    await h.getByText("¡Cita agendada!").waitFor();
    const dicho = (await h.innerText()).replace(/\s+/g, " ");
    const [cita, ...mas] = citasDe(manana);
    exigir(cita && mas.length === 0 && cita.hora === "10:00" && cita.buyer_id === ana.id, `quedo ${JSON.stringify(citasDe(manana).map((c) => c.hora))}`);
    await h.waitFor({ state: "hidden", timeout: 8_000 });
    const recado = await hasta(() => una(`select texto from public.messages where autor_id = ${lit(ana.id)} and texto ilike 'agend%' order by created_at desc limit 1`)?.texto, "no quedo el recado en el chat");
    return `«${dicho}» · recado «${recado}»`;
  });

  await paso("3.2 Beti ve ocupada esa hora; si las dos confirman la misma a la vez, solo una la gana y a la otra se le explica", B, async () => {
    const hb = await abrirAgenda(B, corte);
    await B.revisar("agendar-cita-oscuro", { completa: false });
    await elegirDia(hb, manana);
    exigir((await hb.getByRole("button", { name: "Ocupado" }).count()) === 1, `salen ${await hb.getByRole("button", { name: "Ocupado" }).count()} ocupados`);
    exigir((await hb.getByRole("button", { name: /^10:00/ }).count()) === 0, "la hora de Ana sigue ofreciendose");
    await elegirDia(hb, otroDia);
    await hb.getByRole("button", { name: /^12:00/ }).click();
    const ha = await abrirAgenda(A, corte);
    await elegirDia(ha, otroDia);
    await ha.getByRole("button", { name: /^12:00/ }).click();
    await Promise.all([hb, ha].map((h) => h.getByRole("button", { name: "Confirmar y Agendar" }).click()));
    const resultado = async (h) => hasta(async () =>
      (await h.getByText("¡Cita agendada!").count()) ? "gano" : (await h.getByRole("alert").count()) && (await h.getByRole("alert").first().innerText()), "no dijo nada", 20_000);
    const [conBeti, conAna] = await Promise.all([resultado(hb), resultado(ha)]);
    exigir(citasDe(otroDia, "12:00").length === 1, `quedaron ${citasDe(otroDia, "12:00").length} a las 12`);
    exigir([conBeti, conAna].filter((r) => r === "gano").length === 1, `a las dos se les dijo lo mismo: ${conBeti} / ${conAna}`);
    const perdio = conBeti === "gano" ? ha : hb;
    exigir((await perdio.getByRole("button", { name: "Ocupado" }).count()) >= 1, "la hora perdida no sale ocupada");
    for (const t of [A, B]) await t.page.keyboard.press("Escape");
    return `Beti: ${conBeti} · Ana: ${conAna}`;
  });

  await paso("3.3 fuera del horario, en domingo, en el pasado o en lo propio: ni la hoja lo ofrece ni la base lo acepta", A, async () => {
    const h = await abrirAgenda(A, corte);
    await elegirDia(h, tercerDia);
    const horas = (await h.getByRole("button").allInnerTexts()).filter((x) => /[AP]M - /.test(x));
    exigir(horas.length === 9 && horas[0].startsWith("9:00 AM") && horas.at(-1).endsWith("6:00 PM"), `ofrece ${horas.join(" | ")}`);
    const mesDelDomingo = domingo.slice(0, 7) === fechaPuebla(0).slice(0, 7);
    if (mesDelDomingo) exigir(await h.getByRole("button", { name: `${Number(domingo.slice(8))}, no atiende` }).isDisabled(), "el domingo se puede tocar");
    await A.page.keyboard.press("Escape");
    const intento = (persona, fecha, hora) => {
      try {
        comoPersona(persona.id, `insert into public.appointments (product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end)
          values (${lit(corte.id)}, ${lit(persona.id)}, ${lit(vero.id)}, ${lit(fecha)}, ${lit(hora)}, ${lit(hora)});`);
        return "entro";
      } catch (e) {
        return /row-level security|horario|dias/i.test(e.message) ? "no" : e.message.slice(0, 120);
      }
    };
    const casos = { "a las 3 am": intento(ana, tercerDia, "03:00"), "a las 17:30 (acaba tarde)": intento(ana, tercerDia, "17:30"), domingo: intento(ana, domingo, "10:00"), ayer: intento(ana, fechaPuebla(-1), "10:00"), "consigo misma": intento(vero, tercerDia, "10:00") };
    await V.ir(ficha(corte));
    exigir((await boton(V, "Agendar cita").count()) === 0, "a la duena le ofrece agendar consigo misma");
    exigir(Object.values(casos).every((c) => c === "no"), JSON.stringify(casos));
  });

  await paso("3.4 la cita sale en «Mis citas» de las dos, con su nota; la campana de cada una lleva a la cita", V, async () => {
    await V.ir("/citas");
    const mia = V.page.locator('a[href^="/citas/"]').filter({ hasText: "Ana Compradora" }).first();
    await mia.waitFor();
    const enLaLista = (await mia.innerText()).replace(/\s+/g, " ");
    exigir(enLaLista.includes("10:00 AM") && enLaLista.includes("Traigo el cabello largo"), `dice «${enLaLista}»`);
    await V.revisar("mis-citas");
    await A.ir("/citas");
    await A.page.locator('a[href^="/citas/"]').filter({ hasText: "Cocina de Vero" }).first().waitFor();
    await A.ir("/notificaciones");
    await A.page.getByRole("button", { name: /Cita agendada/ }).first().click();
    await A.page.waitForURL(/\/citas\/[0-9a-f-]{36}/);
    await A.page.getByRole("heading", { name: "Detalle de cita" }).waitFor();
    await A.revisar("detalle-de-cita");
    await ver(A, "detalle de cita");
    return enLaLista;
  });

  await paso("3.5 desde la cita, «Escribir» abre la conversacion que ya tienen (de los dos lados), no otra", V, async () => {
    falta(chatPastel);
    const antes = numero("select count(*) from public.chats;");
    await V.ir("/citas");
    await V.page.locator('a[href^="/citas/"]').filter({ hasText: "Ana Compradora" }).first().click();
    await V.page.waitForURL(/\/citas\/[0-9a-f-]{36}/);
    await V.page.getByRole("link", { name: "Escribir" }).click();
    await V.page.waitForURL(RUTA_DE_CHAT, { timeout: 30_000 });
    exigir(chatDe(V) === chatPastel, "a Vero le abrio otra conversacion");
    await A.ir("/citas");
    await A.page.locator('a[href^="/citas/"]').filter({ hasText: "Cocina de Vero" }).first().click();
    await A.page.waitForURL(/\/citas\/[0-9a-f-]{36}/);
    await A.page.getByRole("link", { name: "Escribir" }).click();
    await A.page.waitForURL(RUTA_DE_CHAT, { timeout: 30_000 });
    exigir(chatDe(A) === chatPastel, "a Ana le abrio otra conversacion");
    exigir(numero("select count(*) from public.chats;") === antes, "se creo una conversacion de mas");
  });

  await paso("3.6 Ana cancela la suya: confirma, se lo dicen, la pantalla queda en «Cancelada» y a Vero le llega el aviso", A, async () => {
    const [cita] = citasDe(manana);
    falta(cita);
    await A.ir(`/citas/${cita.id}`);
    await A.tocarHasta(boton(A, "Cancelar cita"), A.page.getByText("¿Seguro que quieres cancelar?"));
    await boton(A, "Sí, cancelar").click();
    await A.aviso(/Cita cancelada/);
    await hasta(async () => (await A.page.getByText("actualizando...").count()) === 0, "se queda en «Cita cancelada · actualizando...»", 12_000);
    exigir((await A.textoVisible("main")).includes("Cancelada"), "no dice Cancelada");
    exigir(citasDe(manana)[0].status === "cancelled", "en la base sigue viva");
    await V.ir("/notificaciones");
    const aviso = V.page.getByRole("button", { name: /cancel/i }).first();
    await aviso.waitFor();
    const dice = (await aviso.innerText()).replace(/\s+/g, " ");
    await aviso.click();
    await V.page.waitForURL(/\/citas\/[0-9a-f-]{36}/);
    await V.page.getByText("Cancelada", { exact: true }).filter({ visible: true }).first().waitFor();
    return `Vero lee «${dice}»`;
  });

  await paso("3.7 la hora cancelada vuelve a quedar libre, y si cancela quien vende tambien se entera la clienta", B, async () => {
    const h = await abrirAgenda(B, corte);
    await elegirDia(h, manana);
    await h.getByRole("button", { name: /^10:00/ }).click();
    await h.getByRole("button", { name: "Confirmar y Agendar" }).click();
    await h.getByText("¡Cita agendada!").waitFor();
    const nueva = citasDe(manana, "10:00").find((c) => c.status !== "cancelled");
    exigir(nueva?.buyer_id === beti.id, "no quedo a nombre de Beti");
    await V.ir(`/citas/${nueva.id}`);
    await V.tocarHasta(boton(V, "Cancelar cita"), V.page.getByText("¿Seguro que quieres cancelar?"));
    await boton(V, "Sí, cancelar").click();
    await V.aviso(/Cita cancelada/);
    await B.ir("/notificaciones");
    const aviso = B.page.getByRole("button", { name: /cancel/i }).first();
    await aviso.waitFor();
    await B.revisar("notificaciones-oscuro");
    await B.ir("/citas");
    await boton(B, /^Canceladas/).click();
    await B.page.locator('a[href^="/citas/"]').filter({ hasText: "Cancelada" }).first().waitFor();
    return (await B.textoVisible("main")).slice(0, 200);
  });

  await paso("3.8 una nota larguisima en la cita: o cabe, o se dice; no se pierde", B, async () => {
    const h = await abrirAgenda(B, corte);
    await elegirDia(h, tercerDia);
    await h.getByRole("button", { name: /^4:00/ }).click();
    const nota = "Detalle de lo que quiero. ".repeat(150).trim();
    const cajaDeNota = h.getByPlaceholder("Notas para el prestador del servicio...");
    await cajaDeNota.fill(nota);
    // Caben 1,000. Lo que se guarda es lo que se ve en la caja, y si no cupo todo, la hoja lo dice (desde el PR de noche34).
    const cupo = (await cajaDeNota.inputValue()).trim();
    const loDice = (await h.getByText(/Llegaste a las 1,000 letras/).count()) > 0;
    await h.getByRole("button", { name: "Confirmar y Agendar" }).click();
    await hasta(async () => (await h.getByText("¡Cita agendada!").count()) || (await h.getByRole("alert").count()), "no dijo nada");
    const guardada = citasDe(tercerDia, "16:00")[0];
    exigir(guardada?.notes === cupo && (cupo === nota || loDice), `se guardaron ${guardada?.notes?.length ?? "ninguna"} de ${nota.length} letras, en la caja habia ${cupo.length} y ${loDice ? "lo dice" : "no lo dice"}`);
    await V.ir(`/citas/${guardada.id}`);
    await V.revisar("cita-con-nota-larga");
    return `cupieron ${cupo.length} de ${nota.length} letras`;
  });

  await paso("3.9 una cita que ya paso: sale en «Pasadas» de las dos, y ya no ofrece cancelarla", A, async () => {
    const id = crypto.randomUUID();
    psql(`begin;
      alter table public.appointments disable trigger user;
      insert into public.appointments (id, product_id, buyer_id, seller_id, appointment_date, appointment_start, appointment_end, status)
        values (${lit(id)}, ${lit(corte.id)}, ${lit(ana.id)}, ${lit(vero.id)}, ${lit(fechaPuebla(-1))}, '11:00', '12:00', 'confirmed');
      alter table public.appointments enable trigger user;
      commit;`);
    const dichos = [];
    for (const [t, otra] of [[A, "Cocina de Vero"], [V, "Ana Compradora"]]) {
      await t.ir("/citas");
      exigir((await t.page.locator(`a[href="/citas/${id}"]`).count()) === 0, "una cita de ayer sale en «Próximas»");
      await boton(t, /^Pasadas/).click();
      await t.page.locator(`a[href="/citas/${id}"]`).waitFor();
      exigir((await t.textoVisible("main")).includes(otra), "no dice con quien era");
      await t.ir(`/citas/${id}`);
      await t.page.getByRole("heading", { name: "Detalle de cita" }).waitFor();
      dichos.push(await t.textoVisible("main"));
      exigir((await boton(t, "Cancelar cita").count()) === 0, "ofrece cancelar una cita que ya paso");
    }
    await A.revisar("cita-pasada");
    return dichos.map((d) => `«${d.slice(0, 200)}»`).join(" · ");
  });

  await paso("3.10 Vero tiene abierta la cita y mientras tanto Ana la cancela: al tocar «Cancelar cita», la pantalla acaba diciendo la verdad", V, async () => {
    const h = await abrirAgenda(A, corte);
    await elegirDia(h, tercerDia);
    await h.getByRole("button", { name: /^11:00/ }).click();
    await h.getByRole("button", { name: "Confirmar y Agendar" }).click();
    await h.getByText("¡Cita agendada!").waitFor();
    const cita = citasDe(tercerDia, "11:00").find((c) => c.status !== "cancelled");
    await V.ir(`/citas/${cita.id}`);
    await boton(V, "Cancelar cita").waitFor();
    await A.ir(`/citas/${cita.id}`);
    await A.tocarHasta(boton(A, "Cancelar cita"), A.page.getByText("¿Seguro que quieres cancelar?"));
    await boton(A, "Sí, cancelar").click();
    await A.aviso(/Cita cancelada/);
    await pausa(1_500);
    const sinTocar = /Próxima/.test(await V.textoVisible("main")) ? "Próxima" : "Cancelada";
    const antes = V.avisos.length;
    await V.tocarHasta(boton(V, "Cancelar cita"), V.page.getByText("¿Seguro que quieres cancelar?"));
    await boton(V, "Sí, cancelar").click();
    await pausa(4_000);
    const dicho = V.avisos.slice(antes).join(" / ");
    const main = await V.textoVisible("main");
    const ofrece = await boton(V, "Cancelar cita").count() + await boton(V, "Sí, cancelar").count();
    const nota = `sin tocar nada decia ${sinTocar}; al tocar: «${dicho}»; despues la pantalla dice ${/Próxima/.test(main) ? "Próxima" : "Cancelada"} y ${ofrece ? "sigue ofreciendo cancelar" : "ya no ofrece cancelar"}`;
    exigir(!/Próxima/.test(main) && !ofrece, nota);
    return nota;
  });

  /* ---------- 4. venta ---------- */

  const ventas = (publicacion, comprador) => filas(`select id, status, initiated_by, precio_acordado, cantidad, notas from public.sale_confirmations
    where product_id = ${lit(publicacion.id)} and buyer_id = ${lit(comprador.id)} order by created_at desc`);
  const contadores = (vendedora, pub) => una(`select (select total_sales from public.profiles where id = ${lit(vendedora.id)}) as ventas, (select ventas_count from public.products_services where id = ${lit(pub.id)}) as pieza`);

  await paso("4.1 Ana toca dos veces «Quiero comprarlo»: a Vero le llega una sola solicitud, con el precio de la ficha", A, async () => {
    const id = await contactar(A, pastel, "comprar", { doble: true });
    falta(chatPastel);
    exigir(id === chatPastel, "abrio otra conversacion");
    await operacion(A, pastel.titulo).first().waitFor();
    await abrirChat(V, chatPastel);
    await operacion(V, pastel.titulo).first().waitFor();
    exigir(numero(`select count(*) from public.messages where chat_id = ${lit(chatPastel)} and message_type = 'purchase_intent';`) === 1, "quedo mas de una solicitud");
    const deAna = (await operacion(A, pastel.titulo).first().innerText()).replace(/\s+/g, " ");
    const deVero = (await operacion(V, pastel.titulo).first().innerText()).replace(/\s+/g, " ");
    exigir(deVero.includes("180"), "no dice el precio");
    await V.revisar("chat-con-solicitud", { completa: false });
    return `Ana: «${deAna}» · Vero: «${deVero}»`;
  });

  await paso("4.2 Vero la confirma (doble toque): a Ana le aparece «Confirmar recepción» sin recargar, una sola tarjeta", V, async () => {
    falta(chatPastel);
    await operacion(V, pastel.titulo).getByRole("button", { name: "Confirmar venta" }).dblclick();
    await mirando(A, () => operacion(A, pastel.titulo).getByRole("button", { name: "Confirmar recepción" }).waitFor({ timeout: 20_000 }));
    exigir(ventas(pastel, ana).length === 1, `quedaron ${ventas(pastel, ana).length} ventas`);
    const tarjetas = [await operacion(A, pastel.titulo).count(), await operacion(V, pastel.titulo).count()];
    exigir(tarjetas.every((n) => n === 1), `se ven ${tarjetas.join(" y ")} tarjetas de la misma compra`);
    await A.revisar("chat-por-confirmar", { completa: false });
    return (await operacion(A, pastel.titulo).first().innerText()).replace(/\s+/g, " ");
  });

  await paso("4.3 mientras tanto la venta sale pendiente en los historiales y en «Mis ventas»", V, async () => {
    falta(ventas(pastel, ana)[0]);
    await V.ir("/seller/ventas");
    const enPanel = await V.textoVisible("main");
    exigir(/Pendiente/.test(enPanel) && enPanel.includes("Falta que confirme tu comprador"), `«${enPanel.slice(0, 240)}»`);
    await V.revisar("seller-ventas");
    const T2 = await A.ctx.newPage();
    await T2.goto("http://localhost:3000/historial?tab=compras");
    await T2.getByText("Pendiente").first().waitFor();
    const deAna = (await T2.locator("body").innerText()).replace(/\s+/g, " ");
    await T2.close();
    return `Ana: «${deAna.slice(0, 220)}»`;
  });

  await paso("4.4 Ana confirma que lo recibio (doble toque): completada en los dos telefonos, y los contadores suben uno", A, async () => {
    falta(chatPastel, ventas(pastel, ana)[0]);
    const antes = contadores(vero, pastel);
    await abrirChat(A, chatPastel);
    await abrirChat(V, chatPastel);
    await operacion(A, pastel.titulo).getByRole("button", { name: "Confirmar recepción" }).dblclick();
    const pregunta = hoja(A, "¿Ya recibiste el producto?");
    const pregunto = await pregunta.waitFor({ timeout: 2_500 }).then(() => true, () => false);
    if (pregunto) await pregunta.getByRole("button", { name: "Sí, ya lo recibí" }).click();
    await operacion(A, pastel.titulo).getByText("Venta completada").waitFor();
    await mirando(V, () => operacion(V, pastel.titulo).getByText("Venta completada").waitFor({ timeout: 20_000 }));
    exigir(ventas(pastel, ana)[0].status === "completed", `en la base quedo ${ventas(pastel, ana)[0].status}`);
    const despues = contadores(vero, pastel);
    exigir(despues.ventas === antes.ventas + 1 && despues.pieza === antes.pieza + 1, `${JSON.stringify(antes)} -> ${JSON.stringify(despues)}`);
    await A.ir(ficha(pastel));
    const enFicha = (await A.textoVisible("body")).match(/\d+ ventas?/)?.[0];
    return `pregunto antes: ${pregunto ? "si" : "no"}; contadores ${JSON.stringify(antes)} -> ${JSON.stringify(despues)}; la ficha dice «${enFicha}»`;
  });

  await paso("4.5 Vero ajusta las condiciones de lo que quiere Beti (cantidad, total y nota) y Beti dice que no: las dos lo ven y a Vero le avisan", B, async () => {
    const chat = await contactar(B, vajilla, "comprar");
    await abrirChat(V, chat);
    const suya = operacion(V, vajilla.titulo);
    await V.tocarHasta(suya.getByRole("button", { name: "Ajustar condiciones" }), suya.getByLabel("Precio acordado total (MXN)"));
    await suya.getByLabel("Precio acordado total (MXN)").fill("1200");
    await suya.getByLabel("Cantidad").fill("2");
    await suya.getByLabel("Notas (opcional)").fill("Dos juegos, entrego en el zócalo");
    await V.revisar("ajustar-condiciones", { completa: false });
    await suya.getByRole("button", { name: "Enviar propuesta" }).click();
    const deBeti = operacion(B, vajilla.titulo);
    await mirando(B, () => deBeti.getByRole("button", { name: "Rechazar venta" }).waitFor({ timeout: 20_000 }));
    const propuesta = (await deBeti.first().innerText()).replace(/\s+/g, " ");
    exigir(propuesta.includes("1,200") && propuesta.includes("2 unidades"), `Beti ve «${propuesta}»`);
    await B.revisar("chat-propuesta-oscuro", { completa: false });
    await deBeti.getByRole("button", { name: "Rechazar venta" }).click();
    const pregunta = hoja(B, "¿Rechazar la venta?");
    await pregunta.waitFor();
    const advierte = (await pregunta.innerText()).replace(/\s+/g, " ");
    await pregunta.getByRole("button", { name: "Sí, rechazar" }).click();
    await deBeti.getByText("Venta rechazada").waitFor();
    await mirando(V, () => suya.getByText("Venta rechazada").waitFor({ timeout: 20_000 }));
    await V.ir("/notificaciones");
    const aviso = V.page.getByRole("button", { name: /rechazó la venta/ }).first();
    await aviso.waitFor();
    await aviso.click();
    await V.page.waitForURL(RUTA_DE_CHAT);
    exigir(chatDe(V) === chat, "el aviso abre otro chat");
    return `«${advierte}»`;
  });

  let chatMesa = null;
  await paso("4.6 Lupe registra la venta de la mesa desde el chat (2 piezas) y luego la cancela: Beti ve las dos cosas", L, async () => {
    chatMesa = await contactar(B, mesa);
    await decir(B, "Me llevo dos mesas");
    await abrirChat(L, chatMesa);
    await burbuja(L, "Me llevo dos mesas").waitFor();
    const forma = L.page.getByRole("form", { name: "Datos de la venta" });
    await L.tocarHasta(boton(L, "Confirmar venta"), forma);
    await L.revisar("formulario-de-venta", { completa: false });
    await L.page.locator("#sale-quantity").fill("2");
    const total = (await L.page.getByLabel("Total de la venta").innerText().catch(() => "sin total")).replace(/\s+/g, " ");
    exigir(total.includes("600"), `el total de dos mesas de $300 dice «${total}»`);
    await L.page.locator("#sale-notes").fill("Entrego hoy");
    await control(L, "enviar_propuesta_venta").dblclick();
    await mirando(B, () => operacion(B, mesa.titulo).getByRole("button", { name: "Confirmar recepción" }).waitFor({ timeout: 20_000 }));
    exigir(ventas(mesa, beti).length === 1, `quedaron ${ventas(mesa, beti).length} ventas`);
    await operacion(L, mesa.titulo).getByRole("button", { name: "Cancelar confirmación" }).click();
    const pregunta = hoja(L, "¿Cancelar la venta?");
    await pregunta.waitFor();
    const advierte = (await pregunta.innerText()).replace(/\s+/g, " ");
    await pregunta.getByRole("button", { name: "Sí, cancelar" }).click();
    await operacion(L, mesa.titulo).getByText("Venta cancelada").waitFor();
    await mirando(B, () => operacion(B, mesa.titulo).getByText("Venta cancelada").waitFor({ timeout: 20_000 }));
    exigir(ventas(mesa, beti)[0].status === "cancelled", "en la base no quedo cancelada");
    return `«${advierte}»`;
  });

  await paso("4.7 una venta que nadie confirma: a las 48 h avisa, a las 72 h vence, y se puede volver a pedir", L, async () => {
    falta(chatMesa);
    await abrirChat(L, chatMesa);
    const forma = L.page.getByRole("form", { name: "Datos de la venta" });
    await L.tocarHasta(boton(L, "Confirmar venta"), forma);
    await control(L, "enviar_propuesta_venta").click();
    const venta = await hasta(() => ventas(mesa, beti).find((v) => v.status === "pending_confirmation"), "no quedo pendiente");
    await abrirChat(B, chatMesa);
    psql(`update public.sale_confirmations set created_at = now() - interval '50 hours' where id = ${lit(venta.id)}; select public.avisar_ventas_por_confirmar();`);
    const porVencer = await mirando(B, () => hasta(() => una(`select texto from public.messages where chat_id = ${lit(chatMesa)} and message_type = 'venta_por_vencer' order by created_at desc limit 1`)?.texto, "no salio el aviso de las 48 h"));
    await mirando(B, () => B.page.getByText(porVencer).first().waitFor({ timeout: 20_000 }));
    // Las de antes tambien envejecen, para que esta siga siendo la mas nueva.
    psql(`update public.sale_confirmations set created_at = created_at - interval '200 hours' where product_id = ${lit(mesa.id)} and id <> ${lit(venta.id)};
      update public.sale_confirmations set created_at = now() - interval '80 hours' where id = ${lit(venta.id)}; select public.expire_stale_confirmations(); select public.avisar_ventas_por_confirmar();`);
    const otraVez = L.page.getByRole("button", { name: "Volver a pedir confirmación" }).first();
    await mirando(L, () => otraVez.waitFor({ timeout: 20_000 }));
    await L.revisar("venta-vencida", { completa: false });
    await L.tocarHasta(otraVez, forma);
    await control(L, "enviar_propuesta_venta").click();
    await mirando(B, () => operacion(B, mesa.titulo).getByRole("button", { name: "Confirmar recepción" }).waitFor({ timeout: 20_000 }));
    await operacion(B, mesa.titulo).getByRole("button", { name: "Confirmar recepción" }).last().click();
    const pregunta = hoja(B, "¿Ya recibiste el producto?");
    if (await pregunta.waitFor({ timeout: 2_500 }).then(() => true, () => false)) await pregunta.getByRole("button", { name: "Sí, ya lo recibí" }).click();
    await hasta(() => ventas(mesa, beti)[0].status === "completed", "no se completo la segunda");
    return `«${porVencer}»`;
  });

  await paso("4.8 los historiales de las dos personas dicen lo mismo", B, async () => {
    await B.ir("/historial?tab=compras");
    const deBeti = await B.textoVisible("main");
    await B.revisar("historial-compras-oscuro");
    await L.ir("/historial?tab=ventas");
    const deLupe = await L.textoVisible("main");
    await L.revisar("historial-ventas");
    for (const texto of [deBeti, deLupe]) exigir(["Completada", "Cancelada", "Expirada"].every((e) => texto.includes(e)), `falta algun estado: «${texto.slice(0, 500)}»`);
    return `Lupe: «${deLupe.slice(0, 200)}»`;
  });

  await paso("4.9 si la publicacion se pausa con la ficha abierta, comprar lo explica en vez de quedarse muda", B, async () => {
    const lampara = publicacionDe(lupe, { titulo: `Lampara de barro ${SUF}`, precio: 220 });
    await B.ir(ficha(lampara));
    await control(B, "comprar").waitFor();
    psql(`update public.products_services set estatus = 'pausado' where id = ${lit(lampara.id)};`);
    await control(B, "comprar").click();
    await B.page.waitForURL(/\/chat/, { timeout: 30_000 });
    await B.quieta();
    const dice = await B.textoVisible("main");
    exigir(/ya no está|no está disponible|pausad/i.test(dice), `lee «${dice.slice(0, 300)}»`);
    return `«${dice.slice(0, 200)}»`;
  });

  await paso("4.10 la cantidad de una venta en cero, negativa, con decimales, enorme o vacia: no se manda, y dice por que", L, async () => {
    falta(chatMesa);
    await abrirChat(L, chatMesa);
    const forma = L.page.getByRole("form", { name: "Datos de la venta" });
    await L.tocarHasta(boton(L, "Confirmar venta"), forma);
    const antes = ventas(mesa, beti).length;
    const dichos = {};
    for (const n of ["0", "-1", "1.5", "99999", ""]) {
      const campo = L.page.locator("#sale-quantity");
      await campo.fill(n);
      const total = (await L.page.getByLabel("Total de la venta").innerText().catch(() => "sin total")).replace(/\s+/g, " ");
      const boton_ = control(L, "enviar_propuesta_venta");
      const apagado = await boton_.isDisabled();
      if (!apagado) await boton_.click();
      await pausa(600);
      dichos[n || "vacia"] = { total, apagado, navegador: await campo.evaluate((e) => e.validationMessage).catch(() => "se cerro el formulario"), app: (await alerta(L).allInnerTexts()).join(" ") };
    }
    exigir(ventas(mesa, beti).length === antes, `se registro una venta con una cantidad imposible: ${JSON.stringify(ventas(mesa, beti)[0])}`);
    await L.page.getByRole("button", { name: "Cerrar confirmación" }).click();
    exigir(Object.values(dichos).every((d) => d.navegador || d.app), `no dice por que: ${JSON.stringify(dichos)}`);
    return JSON.stringify(dichos);
  });

  const taza = publicacionDe(vero, { titulo: `Taza de barro ${SUF}`, precio: 90, extra: { modo_precio: lit("precio"), precio_negociable: "false" } });
  const plato = publicacionDe(vero, { titulo: `Plato de barro ${SUF}`, precio: 120, extra: { modo_precio: lit("precio"), precio_negociable: "false" } });
  let chatDeDos = null;
  await paso("4.11 Beti quiere dos cosas distintas de Vero: Vero acepta la primera y tambien puede aceptar la segunda", V, async () => {
    chatDeDos = await contactar(B, taza, "comprar");
    await contactar(B, plato, "comprar");
    await abrirChat(V, chatDeDos);
    await operacion(V, taza.titulo).getByRole("button", { name: "Confirmar venta" }).click();
    await hasta(() => ventas(taza, beti).length === 1, "no se registro la primera");
    await operacion(V, taza.titulo).getByText("Compra aceptada").waitFor();
    const segunda = operacion(V, plato.titulo);
    await tocar(segunda.getByRole("button", { name: "Confirmar venta" }));
    await hasta(async () => ventas(plato, beti).length === 1 || (await segunda.getByRole("alert").count()) > 0, "no dijo nada", 15_000);
    await V.revisar("dos-compras-a-la-vez", { completa: false });
    const dice = (await segunda.innerText()).replace(/\s+/g, " ");
    // Y con el boton de arriba, que es por donde se registra una venta sin solicitud.
    await boton(V, "Confirmar venta").click();
    const historial = hoja(V, "Historial de operaciones");
    const abrio = await historial.waitFor({ timeout: 3_000 }).then(() => true, () => false);
    const conElDeArriba = abrio ? (await historial.innerText()).replace(/\s+/g, " ").slice(0, 220) : "no abre el historial";
    if (abrio) await historial.getByRole("button", { name: "Cerrar historial" }).click();
    console.log(`      el «Confirmar venta» de arriba abre: «${conElDeArriba}»`);
    exigir(ventas(plato, beti).length === 1, `con la primera sin confirmar, la segunda no se puede aceptar: «${dice}»`);
  });

  await paso("4.12 Beti confirma la primera y se le cae la conexion justo entonces (la base si lo guardo): no queda en duda ni cuenta doble", B, async () => {
    falta(chatDeDos, ventas(taza, beti)[0]);
    const antes = contadores(vero, taza);
    await abrirChat(B, chatDeDos);
    const suya = operacion(B, taza.titulo);
    await suya.getByRole("button", { name: "Confirmar recepción" }).waitFor();
    const esElEnvio = (url) => /^\/chat\/[0-9a-f-]{36}$/.test(url.pathname);
    let cortados = 0;
    await B.page.route(esElEnvio, async (ruta) => {
      if (ruta.request().method() !== "POST" || ventas(taza, beti)[0].status === "completed") return ruta.fallback();
      await ruta.fetch().catch(() => {});
      if (ventas(taza, beti)[0].status !== "completed") return ruta.fallback();
      cortados++;
      return ruta.abort("connectionreset");
    });
    await suya.getByRole("button", { name: "Confirmar recepción" }).click();
    const pregunta = hoja(B, "¿Ya recibiste el producto?");
    if (await pregunta.waitFor({ timeout: 2_500 }).then(() => true, () => false)) await pregunta.getByRole("button", { name: "Sí, ya lo recibí" }).click();
    await hasta(() => ventas(taza, beti)[0].status === "completed", "la base no la completo");
    await pausa(3_000);
    const justoDespues = (await suya.first().innerText()).replace(/\s+/g, " ").slice(0, 260);
    await B.page.unroute(esElEnvio);
    await hasta(async () => (await suya.first().innerText()).includes("Venta completada"), () => `un rato despues su tarjeta dice «${justoDespues}»`, 20_000);
    const despues = contadores(vero, taza);
    exigir(despues.ventas === antes.ventas + 1 && despues.pieza === antes.pieza + 1, `${JSON.stringify(antes)} -> ${JSON.stringify(despues)}`);
    // Con la primera cerrada, la segunda ya se puede.
    await abrirChat(V, chatDeDos);
    if (!ventas(plato, beti).length) await operacion(V, plato.titulo).getByRole("button", { name: "Confirmar venta" }).click();
    await mirando(B, () => operacion(B, plato.titulo).getByRole("button", { name: "Confirmar recepción" }).waitFor({ timeout: 20_000 }));
    await operacion(B, plato.titulo).getByRole("button", { name: "Confirmar recepción" }).click();
    if (await pregunta.waitFor({ timeout: 2_500 }).then(() => true, () => false)) await pregunta.getByRole("button", { name: "Sí, ya lo recibí" }).click();
    await hasta(() => ventas(plato, beti)[0].status === "completed", "la segunda no se completo");
    return `cortes ${cortados}; justo despues su tarjeta decia «${justoDespues}»`;
  });

  /** Si un paso se quedo a medias, que lo suyo no estorbe a los que siguen. */
  const sinPendientes = (comprador, vendedora) => {
    try {
      psql(`
        update public.sale_confirmations set created_at = now() - interval '80 hours' where buyer_id = ${lit(comprador.id)} and seller_id = ${lit(vendedora.id)} and status = 'pending_confirmation';
        select public.expire_stale_confirmations();`);
    } catch (e) {
      console.log(`      no se pudieron cerrar las pendientes: ${String(e.message).slice(0, 200)}`);
    }
  };
  sinPendientes(beti, vero);

  /* ---------- 5. resenas ---------- */

  const promedio = (persona) => una(`select average_rating::float as promedio, coalesce(reviews_count_as_seller, 0) as vendiendo, coalesce(reviews_count_as_buyer, 0) as comprando from public.profiles where id = ${lit(persona.id)}`);
  const estrellas = (raiz, n) => raiz.getByRole("button", { name: `${n} ${n === 1 ? "estrella" : "estrellas"}`, exact: true });

  await paso("5.1 Ana resena su compra desde el historial: cuatro estrellas, texto y dos fotos, con doble toque en enviar", A, async () => {
    falta(ventas(pastel, ana)[0]?.status === "completed");
    await A.ir("/historial?tab=compras");
    await A.page.getByRole("link", { name: /Dejar reseña/ }).first().click();
    await A.page.getByRole("heading", { name: "Dejar reseña" }).waitFor();
    exigir(await boton(A, "Enviar reseña").isDisabled(), "sin estrellas ya deja enviar");
    await estrellas(A.page, 4).click();
    await A.page.locator("#comentario").fill("Riquísimo 🍫, llegó a tiempo.\n¡Volvería a pedir!");
    const elegir = A.page.locator('input[type="file"]').first();
    await elegir.setInputFiles([foto("pastel1.png", [120, 60, 30]), foto("pastel2.png", [200, 160, 120])]);
    await hasta(async () => (await A.page.getByRole("button", { name: "Quitar foto" }).count()) === 2, "no se ven las dos fotos");
    await elegir.setInputFiles([{ name: "video.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(200) }]);
    const sinVideo = await A.page.getByText(/solo admiten fotos/).innerText();
    await A.revisar("dejar-resena");
    await boton(A, "Enviar reseña").dblclick();
    await A.page.getByText("¡Reseña enviada con éxito!").waitFor();
    await A.page.waitForURL(/\/historial(\?|$)/, { timeout: 10_000 });
    await A.page.getByText("✓ Reseña dejada").first().waitFor();
    const hechas = filas(`select rating, comentario, coalesce(array_length(fotos, 1), 0) as fotos from public.reviews where reviewer_id = ${lit(ana.id)} and review_type = 'buyer_to_seller'`);
    exigir(hechas.length === 1 && hechas[0].rating === 4 && hechas[0].fotos === 2, JSON.stringify(hechas));
    return `«${sinVideo}»`;
  });

  await paso("5.2 la resena se ve en la tienda y en la ficha con sus estrellas y su texto, y el promedio cambia a 4.0", B, async () => {
    const p = promedio(vero);
    exigir(p.promedio === 4 && p.vendiendo === 1, JSON.stringify(p));
    await B.ir(`/vendedor/${vero.id}`);
    exigir(/4\.0(\s*de 5 en)?\s*(Rating|Reseñas)/i.test(await B.textoVisible("main")), "la cabecera de la tienda no dice 4.0");
    await boton(B, /^Reseñas/).click();
    await B.page.getByText("Riquísimo 🍫").first().waitFor();
    await B.revisar("tienda-resenas-oscuro");
    await ver(B, "resenas de la tienda", "main", 2_400);
    await B.ir(ficha(pastel));
    await aLaVista(B, 'button:has-text("Ver 1 reseña")').click();
    await B.page.getByText("Riquísimo 🍫").filter({ visible: true }).first().waitFor();
    await ver(B, "cajon de resenas de la ficha", "body", 3_000);
  });

  await paso("5.2b las fotos que Ana subio con su resena las ve alguien mas: en la tienda, en la ficha o Vero en su panel", B, async () => {
    const guardadas = una(`select coalesce(array_length(fotos, 1), 0) as n from public.reviews where reviewer_id = ${lit(ana.id)} and review_type = 'buyer_to_seller'`)?.n;
    falta(guardadas === 2);
    const cuantas = (t) => t.page.locator('img[src*="review-media"]').filter({ visible: true }).count();
    await B.ir(`/vendedor/${vero.id}`);
    await boton(B, /^Reseñas/).click();
    await B.page.getByText("Riquísimo 🍫").first().waitFor();
    const enTienda = await cuantas(B);
    await B.ir(ficha(pastel));
    await aLaVista(B, 'button:has-text("Ver 1 reseña")').click();
    await B.page.getByText("Riquísimo 🍫").filter({ visible: true }).first().waitFor();
    const enFicha = await cuantas(B);
    await V.ir("/seller/reviews");
    await V.page.getByText("Riquísimo 🍫").first().waitFor();
    const enPanel = await cuantas(V);
    await A.ir(`/historial/review?sale=${ventas(pastel, ana)[0].id}&type=buyer_to_seller&product=${pastel.id}`);
    const enLaSuya = await cuantas(A);
    exigir(enTienda + enFicha + enPanel > 0, `se guardaron ${guardadas}; en la tienda ${enTienda}, en la ficha ${enFicha}, en el panel de Vero ${enPanel}; solo Ana las ve (${enLaSuya}) al volver a abrir su resena`);
    return `tienda ${enTienda}, ficha ${enFicha}, panel ${enPanel}, la propia ${enLaSuya}`;
  });

  await paso("5.3 la resena de una compra no se escribe dos veces ni se edita, y la pantalla lo dice", A, async () => {
    const venta = ventas(pastel, ana)[0];
    await A.ir(`/historial/review?sale=${venta.id}&type=buyer_to_seller&product=${pastel.id}`);
    const dice = await A.textoVisible("main");
    exigir(/Ya escribiste esta reseña/.test(dice), `dice «${dice.slice(0, 260)}»`);
    exigir((await boton(A, "Enviar reseña").count()) === 0, "la deja escribir otra vez");
    return `«${dice.slice(0, 260)}»`;
  });

  await paso("5.4 a Vero le avisan, el aviso la lleva a donde puede contestar, y su respuesta se ve en la tienda", V, async () => {
    await V.ir("/notificaciones");
    await V.page.getByRole("button", { name: /Nueva reseña/ }).first().click();
    await V.page.waitForURL(/\/seller\/reviews/);
    await boton(V, "Responder").click();
    await V.page.getByLabel(/Tu respuesta/).or(V.page.getByPlaceholder(/respuesta/i)).first().fill("¡Gracias, Ana! Aquí te espero 🎂");
    await V.revisar("responder-resena");
    await boton(V, "Enviar").click();
    await V.aviso(/Respuesta publicada/);
    await A.ir(`/vendedor/${vero.id}`);
    await boton(A, /^Reseñas/).click();
    const enTienda = (await A.textoVisible("main")).includes("Aquí te espero");
    await A.ir(ficha(pastel));
    await aLaVista(A, 'button:has-text("Ver 1 reseña")').click();
    await A.page.getByText("Riquísimo 🍫").filter({ visible: true }).first().waitFor();
    const enFicha = (await A.textoVisible("body")).includes("Aquí te espero");
    exigir(enTienda || enFicha, "quien compra no ve la respuesta en ningun lado");
    return `se ve en la tienda: ${enTienda ? "si" : "no"}; en la ficha: ${enFicha ? "si" : "no"}`;
  });

  await paso("5.5 Vero tambien resena a Ana; el aviso de Ana la lleva a verla en su perfil", V, async () => {
    await V.ir("/seller/ventas");
    const evaluar = V.page.getByRole("link", { name: "Evaluar" });
    await V.page.locator("div").filter({ hasText: "Ana Compradora" }).filter({ has: evaluar }).last().getByRole("link", { name: "Evaluar" }).click();
    await V.page.getByRole("heading", { name: "Dejar reseña" }).waitFor();
    await estrellas(V.page, 5).click();
    await V.page.locator("#comentario").fill("Muy puntual, un gusto");
    await boton(V, "Enviar reseña").click();
    await V.page.getByText("¡Reseña enviada con éxito!").waitFor();
    await A.ir("/notificaciones");
    await A.page.getByRole("button", { name: /Nueva reseña/ }).first().click();
    await A.page.waitForURL(/\/perfil\?tab=reviews/);
    await A.page.getByText("Muy puntual, un gusto").filter({ visible: true }).first().waitFor();
    await A.revisar("perfil-de-quien-compra");
    return JSON.stringify(promedio(ana));
  });

  await paso("5.6 la resena del local (sin comprar): se publica, se edita, no se duplica, y mueve o no el promedio", B, async () => {
    const antes = promedio(lupe);
    await B.ir(ficha(bici));
    const forma = hoja(B, "Reseña del local");
    await B.tocarHasta(boton(B, "Escribir reseña del local"), forma);
    await B.revisar("resena-del-local-oscuro", { completa: false });
    await estrellas(forma, 2).click();
    await forma.locator("#local-review-comment").fill("Tarda en contestar");
    await forma.getByRole("button", { name: "Publicar reseña del local" }).dblclick();
    await forma.getByText("Reseña guardada").waitFor();
    await forma.getByRole("button", { name: "Cerrar", exact: true }).click();
    await B.tocarHasta(boton(B, "Escribir reseña del local"), forma);
    exigir((await forma.locator("#local-review-comment").inputValue()) === "Tarda en contestar", "al volver a abrirla no trae lo que escribio");
    await estrellas(forma, 3).click();
    await forma.locator("#local-review-comment").fill("Tarda, pero contesta");
    await forma.getByRole("button", { name: "Guardar cambios" }).click();
    await forma.getByText("Reseña guardada").waitFor();
    await forma.getByRole("button", { name: "Cerrar", exact: true }).click();
    const suyas = filas(`select rating, comentario from public.reviews where reviewer_id = ${lit(beti.id)} and reviewed_id = ${lit(lupe.id)} and sale_confirmation_id is null`);
    exigir(suyas.length === 1 && suyas[0].rating === 3 && suyas[0].comentario === "Tarda, pero contesta", JSON.stringify(suyas));
    const despues = promedio(lupe);
    await B.ir(`/vendedor/${lupe.id}`);
    const cabecera = (await B.textoVisible("main")).match(/[\d.]+(\s*de 5 en)?\s*(Rating|Reseñas)/i)?.[0] ?? "sin rating";
    return `promedio de Lupe ${JSON.stringify(antes)} -> ${JSON.stringify(despues)}; su tienda dice «${cabecera}»`;
  });

  await paso("5.7 nadie se resena sola, ni con una venta ajena o sin terminar", B, async () => {
    const deAna = ventas(pastel, ana)[0];
    await B.ir(`/historial/review?sale=${deAna.id}&type=buyer_to_seller&product=${pastel.id}`);
    exigir(!(await B.page.locator("#comentario").count()), "Beti puede escribir la resena de la compra de Ana");
    const terminoEn = B.ruta;
    const rechazada = ventas(vajilla, beti)[0];
    await B.ir(`/historial/review?sale=${rechazada.id}&type=buyer_to_seller&product=${vajilla.id}`);
    exigir(!(await B.page.locator("#comentario").count()), "se puede resenar una venta rechazada");
    await V.ir(ficha(pastel));
    exigir((await boton(V, "Escribir reseña del local").count()) === 0, "a Vero le ofrece resenar su propio local");
    const intento = (consulta, persona) => {
      try {
        comoPersona(persona.id, consulta);
        return "entro";
      } catch {
        return "no";
      }
    };
    const casos = [
      intento(`select public.publicar_resena_local(${lit(vero.id)}, 5, 'soy la mejor');`, vero),
      intento(`insert into public.reviews (sale_confirmation_id, product_id, reviewer_id, reviewed_id, review_type, rating) values (${lit(deAna.id)}, ${lit(pastel.id)}, ${lit(beti.id)}, ${lit(vero.id)}, 'buyer_to_seller', 1);`, beti),
      intento(`insert into public.reviews (sale_confirmation_id, product_id, reviewer_id, reviewed_id, review_type, rating) values (${lit(rechazada.id)}, ${lit(vajilla.id)}, ${lit(beti.id)}, ${lit(vero.id)}, 'buyer_to_seller', 1);`, beti),
    ];
    exigir(casos.every((c) => c === "no"), casos.join(", "));
    return `la ajena manda a ${rutaCorta(`http://localhost:3000${terminoEn}`)}`;
  });

  await paso("5.8 Ana vuelve a comprar lo mismo: sale otra solicitud, y la venta de antes no estorba", A, async () => {
    falta(chatPastel);
    const antes = ventas(pastel, ana).length;
    const id = await contactar(A, pastel, "comprar");
    exigir(id === chatPastel, "abrio otra conversacion");
    await hasta(async () => (await operacion(A, pastel.titulo).filter({ hasText: "Solicitud de compra" }).count()) === 1, "no salio la solicitud nueva");
    await abrirChat(V, chatPastel);
    await operacion(V, pastel.titulo).filter({ hasText: "Solicitud de compra" }).getByRole("button", { name: "Rechazar venta" }).click();
    const pregunta = hoja(V, /¿Rechazar/);
    await pregunta.waitFor();
    const advierte = (await pregunta.innerText()).replace(/\s+/g, " ");
    await pregunta.getByRole("button", { name: /^Sí, rechazar/ }).click();
    await mirando(A, () => operacion(A, pastel.titulo).filter({ hasText: /rechazada/i }).first().waitFor({ timeout: 20_000 }));
    return `ventas registradas ${antes} -> ${ventas(pastel, ana).length}; «${advierte}»`;
  });

  await paso("5.9 se va la senal a media resena y toca el unico boton que hay («Reintentar»): lo que escribio sigue ahi", B, async () => {
    const venta = ventas(mesa, beti)[0];
    falta(venta?.status === "completed");
    await B.ir(`/historial/review?sale=${venta.id}&type=buyer_to_seller&product=${mesa.id}`);
    await estrellas(B.page, 5).click();
    const texto = "Llevaba rato escribiendo esta reseña";
    await B.page.locator("#comentario").fill(texto);
    await B.page.evaluate(() => { window.sigueLaMisma = true; });
    await B.ctx.setOffline(true);
    try {
      const reintentar = B.page.getByRole("button", { name: "Reintentar" }).filter({ visible: true }).last();
      await reintentar.waitFor({ timeout: 8_000 });
      await reintentar.click();
      await pausa(3_000);
    } finally {
      await B.ctx.setOffline(false);
    }
    await pausa(1_500);
    const recargo = !(await B.page.evaluate(() => window.sigueLaMisma).catch(() => false));
    // La pagina sin conexion de la app hace lo mismo que recargar: aqui no hay service worker.
    if (!(await B.page.locator("#comentario").count())) await B.page.reload().catch(() => {});
    await B.page.locator("#comentario").waitFor();
    await B.quieta();
    const quedo = await B.page.locator("#comentario").inputValue();
    exigir(quedo === texto, `al volver la senal la resena esta en blanco: «${quedo}» (la pagina se recargo: ${recargo ? "si" : "no"})`);
    return `la pagina se recargo: ${recargo ? "si" : "no, este motor ignoro la recarga sin conexion"}`;
  });

  await paso("5.10 despues del corte, Vero registra esa venta en el chat que era del pastel: cambia el producto, Ana lo ve al momento y confirma el servicio", V, async () => {
    falta(chatPastel);
    const antes = contadores(vero, corte);
    await abrirChat(A, chatPastel);
    await abrirChat(V, chatPastel);
    const elegir = V.page.getByRole("region", { name: "Seleccionar producto de la conversación" });
    await V.tocarHasta(boton(V, "Cambiar producto"), elegir);
    const lista = elegir.getByLabel("Producto de la conversación");
    await lista.waitFor();
    const opciones = await lista.locator("option").allInnerTexts();
    await lista.selectOption({ label: corte.titulo });
    await V.revisar("cambiar-producto", { completa: false });
    await elegir.getByRole("button", { name: "Aplicar producto" }).click();
    await elegir.waitFor({ state: "hidden" });
    const inicio = Date.now();
    await mirando(A, () => A.page.locator(`a[href="${ficha(corte)}"]`).filter({ visible: true }).first().waitFor({ timeout: 20_000 }));
    const tardo = Date.now() - inicio;
    const forma = V.page.getByRole("form", { name: "Datos de la venta" });
    await V.tocarHasta(boton(V, "Confirmar venta"), forma);
    const precio = V.page.locator("#sale-price");
    const pidePrecio = (await precio.count()) > 0;
    if (pidePrecio && !(await precio.inputValue())) await precio.fill("250");
    await control(V, "enviar_propuesta_venta").click();
    const deAna = operacion(A, corte.titulo);
    const recibido = deAna.getByRole("button", { name: "Confirmar servicio recibido" });
    await mirando(A, () => recibido.waitFor({ timeout: 20_000 }));
    const lee = (await deAna.last().innerText()).replace(/\s+/g, " ");
    await recibido.click();
    const pregunta = A.page.getByRole("dialog").filter({ hasText: /¿Ya recibiste/ });
    const pregunto = (await pregunta.waitFor({ timeout: 2_500 }).then(() => true, () => false)) ? (await pregunta.innerText()).replace(/\s+/g, " ") : "no pregunta";
    if (pregunto !== "no pregunta") await pregunta.getByRole("button", { name: /^Sí/ }).click();
    await hasta(() => ventas(corte, ana)[0]?.status === "completed", "la base no la completo");
    const despues = contadores(vero, corte);
    exigir(despues.ventas === antes.ventas + 1 && despues.pieza === antes.pieza + 1, `${JSON.stringify(antes)} -> ${JSON.stringify(despues)}`);
    return `para elegir: ${opciones.join(" | ")}; Ana vio el cambio en ${tardo} ms y lee «${lee}»; al confirmar: ${pregunto}`;
  });

  await paso("5.11 el «Historial» del chat: estan todas las operaciones, y cada filtro ensena las suyas", V, async () => {
    falta(chatPastel);
    await abrirChat(V, chatPastel);
    const h = hoja(V, "Historial de operaciones");
    await V.tocarHasta(V.page.getByRole("button", { name: "Abrir historial de ventas del chat" }), h);
    await h.getByText("Venta completada").first().waitFor();
    await V.revisar("historial-del-chat", { completa: false });
    const cuantas = {};
    for (const filtro of ["Pendientes", "Completadas", "Rechazadas y cerradas", "Todas"]) {
      await h.getByRole("button", { name: filtro, exact: true }).click();
      await pausa(250);
      cuantas[filtro] = await h.locator('section[aria-label^="Operación:"]').count();
    }
    const estados = filas(`select distinct on (coalesce(purchase_intent_message_id, id)) status from public.sale_confirmations where chat_id = ${lit(chatPastel)}`).map((f) => f.status);
    await h.getByRole("button", { name: "Cerrar historial" }).click();
    await h.waitFor({ state: "hidden" });
    exigir(cuantas.Completadas === estados.filter((e) => e === "completed").length, `${JSON.stringify(cuantas)}; en la base: ${estados.join(", ")}`);
    exigir(cuantas.Todas === cuantas.Pendientes + cuantas.Completadas + cuantas["Rechazadas y cerradas"], JSON.stringify(cuantas));
    return `${JSON.stringify(cuantas)}; en la base: ${estados.join(", ")}`;
  });

  /* ---------- 6. guardados, seguir y avisos ---------- */

  const guardada = (persona, pub) => numero(`select count(*) from public.favorites where usuario_id = ${lit(persona.id)} and producto_id = ${lit(pub.id)};`);
  const corazon = (raiz) => raiz.locator('[data-interaccion-control="guardar"]').filter({ visible: true }).first();
  const etiqueta = (l) => l.getAttribute("aria-label");

  await paso("6.1 guardar y quitar desde la ficha; con doble toque la pantalla y la base dicen lo mismo", A, async () => {
    await A.ir(ficha(bici));
    const c = corazon(A.page);
    await c.click();
    await hasta(() => guardada(ana, bici) === 1, "no se guardo");
    exigir((await etiqueta(c)) === "Quitar de favoritos", "el corazon no cambio");
    await A.quieta();
    await c.click();
    await hasta(() => guardada(ana, bici) === 0, "no se quito");
    await A.quieta();
    await c.dblclick();
    await A.quieta();
    await pausa(1_500);
    const enBase = guardada(ana, bici);
    const enPantalla = (await etiqueta(c)) === "Quitar de favoritos" ? 1 : 0;
    exigir(enBase === enPantalla, `la base dice ${enBase} y el corazon ${enPantalla}`);
    return `tras el doble toque quedo ${enBase ? "guardada" : "sin guardar"} en los dos lados`;
  });

  await paso("6.2 guardar desde el inicio sin abrir la ficha; sale en «Favoritos», ahi se quita, y una pausada tambien se puede quitar", A, async () => {
    await A.ir("/");
    const tarjeta = A.page.locator(`a[href="${ficha(mesa)}"], article:has-text("${mesa.titulo}"), div:has(> a[href="${ficha(mesa)}"])`).filter({ has: A.page.locator('[data-interaccion-control="guardar"]') }).filter({ visible: true }).first();
    await tarjeta.scrollIntoViewIfNeeded();
    await corazon(tarjeta).dblclick();
    await A.quieta();
    await pausa(1_000);
    exigir(A.ruta === "/", `tocar el corazon abrio ${rutaCorta(A.page.url())}`);
    exigir((guardada(ana, mesa) === 1) === ((await etiqueta(corazon(tarjeta))) === "Quitar de favoritos"), "la base y el corazon no dicen lo mismo");
    if (!guardada(ana, mesa)) await corazon(tarjeta).click();
    await hasta(() => guardada(ana, mesa) === 1, "no se guardo desde el inicio");
    psql(`insert into public.favorites (usuario_id, producto_id) values (${lit(ana.id)}, ${lit(bici.id)}) on conflict do nothing; update public.products_services set estatus = 'pausado' where id = ${lit(bici.id)};`);
    try {
      await A.ir("/favoritos");
      await A.page.getByText(mesa.titulo).filter({ visible: true }).first().waitFor();
      await A.revisar("favoritos");
      const pausada = A.page.getByRole("region", { name: /disponible|Pausado/ });
      const dice = (await pausada.innerText()).replace(/\s+/g, " ");
      await pausada.getByRole("button", { name: "Quitar de favoritos" }).click();
      await A.aviso(/Favorito retirado/);
      await hasta(() => guardada(ana, bici) === 0, "la pausada no se quito");
      await corazon(A.page).click();
      await hasta(() => guardada(ana, mesa) === 0, "no se quito desde Favoritos");
      await A.ir("/favoritos");
      await A.page.getByText("Sin favoritos").waitFor();
      return `la que su duena pauso (${bici.titulo}) dice: «${dice}»`;
    } finally {
      psql(`update public.products_services set estatus = 'disponible' where id = ${lit(bici.id)};`);
    }
  });

  await paso("6.2b categoria en Inicio, publicacion, guardarla, atras, Chat y otra vez Inicio: abre", A, async () => {
    await A.ir("/");
    const chips = A.page.locator('button[id^="cat-"]').filter({ visible: true });
    await chips.first().waitFor({ timeout: 20_000 });
    const suya = A.page.locator(`#cat-${mesa.categoria}`);
    const chip = (await suya.count()) ? suya : chips.last();
    await chip.scrollIntoViewIfNeeded();
    await chip.click();
    await A.page.waitForURL((u) => u.searchParams.has("cats"), { timeout: 10_000 });
    await A.quieta();
    await A.page.locator(`a[href="${ficha(mesa)}"]`).filter({ visible: true }).first().click();
    await A.page.waitForURL((u) => u.pathname === ficha(mesa));
    await A.quieta();
    try {
      await corazon(A.page).click();
      await hasta(() => guardada(ana, mesa) === 1, "no se guardo");
      await A.quieta();
      await A.page.goBack();
      await A.page.waitForURL((u) => u.pathname === "/" && u.searchParams.has("cats"));
      await chips.first().waitFor({ timeout: 12_000 });
      await A.quieta();
      await A.page.locator("#nav-chat").click();
      await A.page.waitForURL((u) => u.pathname === "/chat");
      await A.quieta();
      const t0 = Date.now();
      await A.page.locator("#nav-inicio").click();
      const abrio = await chips.first().waitFor({ timeout: 12_000 }).then(() => true, () => false);
      exigir(abrio, `Inicio no abrio en 12 s; se ve: «${(await A.leer("main", 200)).replace(/\s+/g, " ")}»`);
      return `Inicio abre en ${Date.now() - t0} ms`;
    } finally {
      psql(`delete from public.favorites where usuario_id = ${lit(ana.id)} and producto_id = ${lit(mesa.id)};`);
    }
  });

  const cuenta_ = async (t, cual) => Number((await t.textoVisible("main")).match(new RegExp(`(\\d+)\\s*${cual}`, "i"))?.[1] ?? -1);
  await paso("6.3 seguir y dejar de seguir: el boton, la base y los numeros de las dos tiendas cuadran", A, async () => {
    await A.ir(`/vendedor/${vero.id}`);
    await A.revisar("tienda");
    await ver(A, "tienda de Vero", "main", 3_000);
    const seguir = control(A, "seguir");
    exigir((await cuenta_(A, "Seguidores")) === 0, `empieza con ${await cuenta_(A, "Seguidores")}`);
    await seguir.click();
    await hasta(() => numero(`select count(*) from public.store_follows where store_id = ${lit(vero.id)};`) === 1, "no se guardo");
    exigir((await seguir.innerText()) === "Siguiendo", `el boton dice «${await seguir.innerText()}»`);
    const sinRecargar = await hasta(async () => (await cuenta_(A, "Seguidores")) === 1, "", 8_000).then(() => "si", () => "no");
    await L.ir(`/vendedor/${vero.id}`);
    await control(L, "seguir").dblclick();
    await L.quieta();
    await pausa(1_200);
    const sigueLupe = numero(`select count(*) from public.store_follows where store_id = ${lit(vero.id)} and follower_id = ${lit(lupe.id)};`);
    exigir((await control(L, "seguir").innerText()) === (sigueLupe ? "Siguiendo" : "Seguir"), "tras el doble toque el boton y la base no coinciden");
    if (!sigueLupe) await control(L, "seguir").click();
    await hasta(() => numero(`select count(*) from public.store_follows where store_id = ${lit(vero.id)};`) === 2, "no quedaron dos");
    await A.ir(`/vendedor/${vero.id}`);
    exigir((await cuenta_(A, "Seguidores")) === 2, `con dos seguidoras la tienda dice ${await cuenta_(A, "Seguidores")}`);
    await A.ir(`/vendedor/${lupe.id}`);
    exigir((await cuenta_(A, "Siguiendo")) === 1, `la tienda de Lupe dice que sigue a ${await cuenta_(A, "Siguiendo")}`);
    await A.ir(`/vendedor/${vero.id}`);
    await control(A, "seguir").click();
    await hasta(() => numero(`select count(*) from public.store_follows where store_id = ${lit(vero.id)};`) === 1, "no dejo de seguir");
    await A.ir(`/vendedor/${vero.id}`);
    exigir((await cuenta_(A, "Seguidores")) === 1, "el numero no bajo");
    return `el numero cambia sin recargar: ${sinRecargar}`;
  });

  const ADONDE = {
    sale_confirmation: /^\/chat\/<id>$/, venta_cancelada: /^\/chat\/<id>$/, sale_completed: /^\/historial(\/review)?$/, review_reminder: /^\/(seller\/reviews|perfil)$/,
    cita_agendada: /^\/citas\/<id>$/, cita_cancelada: /^\/citas\/<id>$/, trust_upgrade: /^\/perfil$/, solicitud_oferta: /^\/solicitudes\/<id>$/,
  };
  /** Toca un aviso de cada tipo: tiene que abrir su pantalla, sana, y ahi tiene que estar lo que el aviso nombra. */
  async function recorrerAvisos(t, persona) {
    const tipos = filas(`select distinct on (tipo) tipo, titulo, mensaje from public.notifications where user_id = ${lit(persona.id)} and tipo <> 'message' order by tipo, created_at desc`);
    const vistos = [];
    const mal = [];
    for (const { tipo, titulo, mensaje } of tipos) {
      await t.ir("/notificaciones");
      await t.page.getByRole("button").filter({ hasText: mensaje }).first().click();
      const abrio = await hasta(() => t.ruta !== "/notificaciones", "", 8_000).then(() => true, () => false);
      await t.quieta();
      await hasta(async () => !/^\s*(Abriendo|Cargando)/m.test(await t.textoVisible("body")), "", 15_000).catch(() => {});
      const ruta = rutaCorta(t.page.url());
      const pantalla = await t.textoVisible("body");
      const roto = /no existe|no encontramos|no está disponible|algo salió mal/i.exec(pantalla)?.[0];
      const nombra = /["«]([^"»]+)["»]/.exec(mensaje)?.[1];
      const falta_ = nombra && !pantalla.includes(nombra);
      vistos.push(`${tipo} -> ${ruta}`);
      if (!abrio) mal.push(`«${titulo}: ${mensaje}» no abre nada`);
      else if (!ADONDE[tipo]?.test(ruta) || roto) mal.push(`«${titulo}» lleva a ${ruta}${roto ? `, que dice «${roto}»` : ""}`);
      else if (falta_) mal.push(`«${titulo}: ${mensaje}» abre ${t.ruta.replace(/[0-9a-f-]{36}/g, "<id>")}, donde no esta «${nombra}»: «${pantalla.slice(0, 160)}»`);
    }
    return { vistos: `${t.quien}: ${vistos.join(", ")}`, mal };
  }
  await paso("6.4 cada aviso de las cuatro lleva a donde dice, y ahi esta lo que nombra", V, async () => {
    await V.ir("/notificaciones");
    await V.revisar("notificaciones");
    const vueltas = [];
    for (const [t, persona] of [[V, vero], [A, ana], [B, beti], [L, lupe]]) vueltas.push(await recorrerAvisos(t, persona));
    const mal = vueltas.flatMap((v) => v.mal.map((m) => `${v.vistos.split(":")[0]}: ${m}`));
    for (const m of mal) console.log(`      ${m}`);
    exigir(mal.length === 0, `${mal.length} avisos no llevan a lo que dicen; ${mal.join(" // ")}`);
    return vueltas.map((v) => v.vistos).join(" · ");
  });

  await paso("6.5 «Marcar todo como leído» deja la campana limpia", V, async () => {
    await V.ir("/notificaciones");
    const todas = boton(V, /Marcar todo/);
    if (await todas.count()) await todas.click();
    await hasta(() => numero(`select count(*) from public.notifications where user_id = ${lit(vero.id)} and leida is not true and tipo <> 'message';`) === 0, "quedaron avisos sin leer");
    await V.ir("/");
    exigir((await V.page.locator('[aria-label$="notificaciones sin leer"]').filter({ visible: true }).count()) === 0, "la campana sigue marcando");
  });

  /* ---------- 7. solicitudes ---------- */

  const pedido = `Busco lavadora usada ${SUF}`;
  const suPedido = () => una(`select id, status, budget_estimated::float as presupuesto from public.purchase_requests where buyer_id = ${lit(beti.id)} and title = ${lit(pedido)} order by created_at desc limit 1`);
  await paso("7.1 Beti crea una solicitud: lo que falta se lo dicen, y con doble toque sale una sola", B, async () => {
    await B.ir("/?feed=solicitudes");
    const forma = hoja(B, "Nueva solicitud");
    await B.tocarHasta(control(B, "abrir_crear_solicitud"), forma);
    await B.revisar("nueva-solicitud-oscuro", { completa: false });
    await control(B, "publicar_solicitud").click();
    const sinNada = (await forma.getByRole("alert").first().innerText()).trim();
    await forma.getByPlaceholder("Ej: Busco técnico para lavadora").fill(pedido);
    await forma.getByPlaceholder("Describe con más detalle lo que necesitas...").fill("Que funcione bien, de 15 kilos.\nYo paso por ella.");
    await forma.getByRole("button", { name: "Selecciona una categoría" }).click();
    await forma.getByPlaceholder("Buscar categoría...").fill("hogar");
    await forma.locator("div.overflow-y-auto button").filter({ visible: true }).last().waitFor();
    await forma.locator("div.max-h-48 button").first().click();
    await forma.getByPlaceholder("0", { exact: true }).fill("2500");
    const lugar = forma.getByLabel(/Busca una ubicación/).or(forma.getByPlaceholder(/ubicación|dirección/i)).first();
    if (await lugar.count()) {
      await lugar.click();
      await lugar.pressSequentially("parque", { delay: 40 });
      await forma.getByRole("button", { name: /Parque de prueba/ }).or(B.page.getByRole("option", { name: /Parque de prueba/ })).first().click();
    }
    await control(B, "publicar_solicitud").dblclick();
    await forma.waitFor({ state: "hidden", timeout: 25_000 });
    exigir(numero(`select count(*) from public.purchase_requests where title = ${lit(pedido)};`) === 1, "no quedo exactamente una");
    await B.page.getByText(pedido).filter({ visible: true }).first().waitFor();
    return `sin llenar nada: «${sinNada}»; avisos al crearla: ${JSON.stringify(B.avisos.slice(B.leidos))}`;
  });

  await paso("7.1b la solicitud recien hecha, abierta por quien la hizo: le habla a ella y no a quien vende", B, async () => {
    const s = suPedido();
    falta(s);
    await B.ir(`/solicitudes/${s.id}`);
    const main = await B.textoVisible("main");
    const vacio = /Aún no hay ofertas\.?[^A-Z]{0,4}(¡[^!]*!|[A-ZÁÉÍÓÚ][^.]*\.)?/.exec(main)?.[0] ?? "nada de las ofertas";
    exigir(!/Sé el primero/i.test(vacio), `a Beti, que es quien pide, le dice «${vacio.trim()}»`);
    return `«${vacio.trim()}»`;
  });

  await paso("7.2 si cierra la hoja a medio escribir con la X, o pregunta o lo escrito sigue ahi al volver", B, async () => {
    await B.ir("/?feed=solicitudes");
    const forma = hoja(B, "Nueva solicitud");
    const titulo = forma.getByPlaceholder("Ej: Busco técnico para lavadora");
    await B.tocarHasta(control(B, "abrir_crear_solicitud"), forma);
    await titulo.fill("Busco quien arregle mi techo");
    await forma.getByPlaceholder("Describe con más detalle lo que necesitas...").fill("Son dos cuartos y se mete el agua cuando llueve");
    const equis = forma.locator("button:has(svg.lucide-x)").first();
    const seLlama = (await equis.getAttribute("aria-label")) ?? "";
    await equis.click();
    const cerro = await forma.waitFor({ state: "hidden", timeout: 2_500 }).then(() => true, () => false);
    if (!cerro) return "la X pregunta antes de cerrar";
    await B.tocarHasta(control(B, "abrir_crear_solicitud"), forma);
    await pausa(1_000);
    const quedo = await titulo.inputValue();
    exigir(quedo === "Busco quien arregle mi techo", `la X cerro la hoja sin preguntar, y al volver el titulo dice «${quedo}» (la X se llama «${seLlama}»)`);
  });

  await paso("7.3 Lupe ofrece: vacia no pasa; con precio, renglones y un enlace largo se guarda, y a Beti le avisan", L, async () => {
    const s = suPedido();
    falta(s);
    await L.ir(`/solicitudes/${s.id}`);
    await L.revisar("solicitud-ajena");
    await ver(L, "solicitud ajena");
    await L.tocarHasta(control(L, "abrir_oferta"), L.page.getByPlaceholder("Describe tu oferta..."));
    await control(L, "enviar_oferta").click();
    const vacia = await alerta(L).first().innerText();
    await L.page.getByPlaceholder("Precio (opcional)").fill("2300");
    await L.page.getByPlaceholder("Describe tu oferta...").fill(`Tengo una de 16 kilos.\nMírala: https://ejemplo.mx/${"lavadora-".repeat(12)}fotos`);
    await control(L, "enviar_oferta").dblclick();
    await L.aviso(/Oferta enviada/);
    exigir(numero(`select count(*) from public.request_responses where request_id = ${lit(s.id)};`) === 1, "no quedo una sola oferta");
    await L.revisar("solicitud-con-mi-oferta");
    await B.ir("/notificaciones");
    await B.page.getByRole("button", { name: /Nueva oferta/ }).first().click();
    await B.page.waitForURL(new RegExp(`/solicitudes/${s.id}`));
    await B.page.getByText("Tengo una de 16 kilos.").first().waitFor();
    await B.revisar("mi-solicitud-con-oferta-oscuro");
    const renglones = await B.page.getByText("Tengo una de 16 kilos.").first().evaluate((e) => getComputedStyle(e).whiteSpace);
    return `«${vacia}»; el texto de la oferta se pinta con white-space: ${renglones}`;
  });

  await paso("7.4 Lupe edita su oferta y la quita; Ana, que no vende, intenta ofrecer", L, async () => {
    const s = suPedido();
    falta(s);
    await L.ir(`/solicitudes/${s.id}`);
    await boton(L, "Editar").click();
    await L.page.getByPlaceholder("Precio (opcional)").fill("2100");
    await boton(L, "Guardar").click();
    await L.aviso(/Oferta actualizada/);
    exigir(numero(`select price_offer::int from public.request_responses where request_id = ${lit(s.id)};`) === 2100, "no se guardo el precio nuevo");
    await A.ir(`/solicitudes/${s.id}`);
    let deAna = "no le ofrece el boton";
    if (await control(A, "abrir_oferta").count()) {
      await A.tocarHasta(control(A, "abrir_oferta"), A.page.getByPlaceholder("Describe tu oferta..."));
      await A.page.getByPlaceholder("Describe tu oferta...").fill("Yo tengo una que ya no uso");
      await control(A, "enviar_oferta").click();
      deAna = await hasta(async () => A.avisos.slice(A.leidos).find((x) => /Oferta/.test(x)) ?? ((await alerta(A).count()) && (await alerta(A).first().innerText())), "a Ana no le dijo nada");
    }
    return `a Ana: «${deAna}»`;
  });

  await paso("7.5 Beti toca «Escribirle»: el chat abre con el texto puesto y nada se manda solo; luego cierra la solicitud", B, async () => {
    const s = suPedido();
    falta(s);
    await B.ir(`/solicitudes/${s.id}`);
    const oferta = B.page.locator("div.rounded-2xl").filter({ hasText: "Tengo una de 16 kilos." }).filter({ has: B.page.locator('[data-interaccion-control="aceptar_y_chatear"]') }).last();
    await oferta.locator('[data-interaccion-control="aceptar_y_chatear"]').click();
    await B.page.waitForURL(RUTA_DE_CHAT, { timeout: 30_000 });
    await caja(B).waitFor();
    const puesto = await hasta(() => caja(B).inputValue(), "la caja llego vacia");
    exigir(puesto.includes("2,100") && puesto.includes(pedido), `la caja dice «${puesto}»`);
    exigir(mensajesDe(chatDe(B), puesto) === 0, "se mando solo");
    await enviar(B).click();
    await burbuja(B, "me interesa").first().waitFor();
    await B.ir(`/solicitudes/${s.id}`);
    const deAna = B.page.locator("div.rounded-2xl").filter({ hasText: "Yo tengo una que ya no uso" }).filter({ has: B.page.locator('[data-interaccion-control="aceptar_y_chatear"]') }).last();
    let conAna = "Ana no quedo en la lista";
    if (await deAna.count()) {
      await deAna.locator('[data-interaccion-control="aceptar_y_chatear"]').click();
      await B.page.waitForURL(/\/chat/, { timeout: 30_000 });
      await B.page.waitForURL(RUTA_DE_CHAT, { timeout: 20_000 }).catch(() => {});
      await B.quieta();
      conAna = `${rutaCorta(B.page.url())}: «${(await B.textoVisible("main")).slice(0, 200)}», caja «${await caja(B).inputValue({ timeout: 2_000 }).catch(() => "no hay")}»`;
    }
    await B.ir(`/solicitudes/${s.id}`);
    await B.tocarHasta(boton(B, "Cerrar solicitud"), hoja(B, "¿Cerrar tu solicitud?"));
    await hoja(B, "¿Cerrar tu solicitud?").getByRole("button", { name: "Cerrar solicitud" }).click();
    await B.aviso(/Solicitud cerrada/);
    await B.page.getByText("Cerrada", { exact: true }).filter({ visible: true }).first().waitFor();
    await L.ir(`/solicitudes/${s.id}`);
    exigir((await control(L, "abrir_oferta").count()) === 0 && (await boton(L, "Editar").count()) === 0, "Lupe todavia puede ofrecer o editar");
    const leLupe = await L.textoVisible("body");
    await L.ir("/?feed=solicitudes");
    exigir((await L.page.getByText(pedido).filter({ visible: true }).count()) === 0, "la cerrada sigue en la lista");
    return `«${puesto}» · con Ana, que no vende: ${conAna} · Lupe, que habia ofrecido, al abrirla cerrada lee «${leLupe.slice(0, 160)}»`;
  });

  await paso("7.6 Beti vuelve a pedir la cerrada desde «Mis solicitudes», con foto: sale llena, queda una nueva abierta y Lupe ve la foto", B, async () => {
    const vieja = suPedido();
    falta(vieja?.status === "closed");
    const otraVez = B.page.getByRole("button", { name: `Volver a pedir: ${pedido}` }).filter({ visible: true }).first();
    const forma = hoja(B, "Nueva solicitud");
    await B.ir("/?feed=solicitudes&tab=mias");
    await B.tocarHasta(otraVez, forma);
    const lleno = {
      titulo: await forma.getByPlaceholder("Ej: Busco técnico para lavadora").inputValue(),
      detalle: await forma.getByPlaceholder("Describe con más detalle lo que necesitas...").inputValue(),
      presupuesto: await forma.getByPlaceholder("0", { exact: true }).inputValue(),
      categorias: await forma.getByRole("button", { name: /^Quitar (?!foto)/ }).count(),
    };
    exigir(lleno.titulo === pedido && lleno.detalle.includes("de 15 kilos") && lleno.presupuesto === "2500" && lleno.categorias === 1, `no salio con lo que decia: ${JSON.stringify(lleno)}`);
    const elegir = forma.getByLabel("Agregar foto de referencia");
    const vista = forma.getByAltText("Foto de referencia");
    await elegir.setInputFiles([foto("equivocada.png", [150, 20, 120])]);
    await vista.waitFor();
    await forma.getByRole("button", { name: "Quitar foto" }).click();
    await vista.waitFor({ state: "hidden" });
    await elegir.setInputFiles([{ name: "lavadora.png", mimeType: "image/png", buffer: png(1800, 1200, [20, 120, 80]) }]);
    await vista.waitFor();
    await B.revisar("volver-a-pedir-con-foto-oscuro", { completa: false });
    await control(B, "publicar_solicitud").dblclick();
    await forma.waitFor({ state: "hidden", timeout: 30_000 });
    await B.aviso(/Tu solicitud ya está publicada/);
    const todas = filas(`select id, status, image_url, budget_estimated::float as presupuesto,
        st_distance(ubicacion_geo, (select v.ubicacion_geo from public.purchase_requests v where v.id = ${lit(vieja.id)}))::int as metros
      from public.purchase_requests where buyer_id = ${lit(beti.id)} and title = ${lit(pedido)} order by created_at`);
    exigir(todas.length === 2 && todas[0].id === vieja.id && todas[0].status === "closed" && todas[1].status === "open", `no quedo la vieja cerrada y una sola nueva abierta: ${JSON.stringify(todas.map((x) => x.status))}`);
    const nueva = todas[1];
    exigir(nueva.presupuesto === 2500 && nueva.metros !== null && nueva.metros < 1_000, `la nueva quedo con presupuesto ${nueva.presupuesto} y a ${nueva.metros} m de la zona de antes`);
    exigir(nueva.image_url, "la nueva quedo sin foto");
    const guardada = await fetch(nueva.image_url);
    const [tipo, bytes] = [guardada.headers.get("content-type"), Buffer.from(await guardada.arrayBuffer())];
    exigir(guardada.ok && tipo === "image/jpeg" && bytes[0] === 0xff && bytes[1] === 0xd8, `la foto guardada contesta ${guardada.status} y es ${tipo}`);
    await B.page.getByText(/Abierta hasta el/).filter({ visible: true }).first().waitFor();
    exigir((await B.page.getByRole("button", { name: /^Volver a pedir: / }).filter({ visible: true }).count()) === 1, "«Volver a pedir» no sale en la cerrada y solo en esa");
    await L.ir(`/solicitudes/${nueva.id}`);
    await mirando(L, () => hasta(() => L.page.evaluate((alt) => [...document.images].some((i) => i.alt === alt && i.complete && i.naturalWidth > 0), pedido), "Lupe no ve la foto de referencia"));
    await L.revisar("solicitud-con-foto-de-referencia");
    exigir((await control(L, "abrir_oferta").count()) === 1, "Lupe no puede ofrecer en la nueva");
    return `la foto pesa ${Math.round(bytes.length / 1024)} KB; la zona quedo a ${nueva.metros} m de la de antes`;
  });

  await paso("7.7 desde la solicitud cerrada, «Volver a pedir»: cerrar la hoja guarda lo que cambio y no publica nada", B, async () => {
    const vieja = una(`select id from public.purchase_requests where buyer_id = ${lit(beti.id)} and title = ${lit(pedido)} and status = 'closed' limit 1`);
    falta(vieja);
    const cuantas = () => numero(`select count(*) from public.purchase_requests where buyer_id = ${lit(beti.id)};`);
    const antes = cuantas();
    const otraVez = B.page.getByRole("button", { name: `Volver a pedir: ${pedido}` }).filter({ visible: true }).first();
    const forma = hoja(B, "Nueva solicitud");
    const detalle = forma.getByPlaceholder("Describe con más detalle lo que necesitas...");
    await B.ir(`/solicitudes/${vieja.id}`);
    await B.tocarHasta(otraVez, forma);
    await detalle.fill("Ahora que sea de 18 kilos");
    await forma.getByRole("button", { name: "Cerrar", exact: true }).click();
    await forma.waitFor({ state: "hidden" });
    await B.tocarHasta(otraVez, forma);
    const quedo = await detalle.inputValue();
    exigir(quedo === "Ahora que sea de 18 kilos", `al volver a abrirla, la descripcion dice «${quedo}»`);
    await forma.getByRole("button", { name: "Cerrar", exact: true }).click();
    await forma.waitFor({ state: "hidden" });
    exigir(cuantas() === antes, "publico algo sin que se lo pidieran");
  });

  /* ---------- 8. reportar y bloquear ---------- */

  const ventanaDeReporte = (t) => t.page.getByRole("dialog", { name: /^Reportar/ });
  async function mandarReporte(t, motivo, detalle) {
    const v = ventanaDeReporte(t);
    await v.waitFor();
    exigir(await v.getByRole("button", { name: "Enviar reporte" }).isDisabled(), "deja enviar sin motivo");
    await v.getByText(motivo, { exact: true }).click();
    await v.locator("#report-description").fill(detalle);
    await v.getByRole("button", { name: "Enviar reporte" }).dblclick();
    return t.aviso(/Gracias\. Tu reporte|Ya reportaste/);
  }
  const reportes = (tipo) => numero(`select count(*) from public.reports where reporter_id = ${lit(ana.id)} and target_type = ${lit(tipo)};`);

  await paso("8.1 Ana reporta una publicacion y a una persona; la segunda vez le dicen que ya lo hizo", A, async () => {
    const dichos = [];
    for (let vez = 0; vez < 2; vez++) {
      await A.ir(ficha(mesa));
      await A.tocarHasta(aLaVista(A, 'button[aria-label="Mas opciones"], button[aria-label="Más opciones"]'), A.page.getByRole("button", { name: /Reportar/ }).or(A.page.getByRole("menuitem", { name: /Reportar/ })).first());
      if (vez === 0) await A.revisar("opciones-de-publicacion", { completa: false });
      await A.page.getByRole("button", { name: /Reportar/ }).or(A.page.getByRole("menuitem", { name: /Reportar/ })).filter({ visible: true }).first().click();
      dichos.push(await mandarReporte(A, "Spam", "Está repetida"));
    }
    await A.ir(`/vendedor/${lupe.id}`);
    await A.tocarHasta(boton(A, "Más opciones"), A.page.getByRole("menuitem", { name: /Reportar/ }));
    await A.page.getByRole("menuitem", { name: /Reportar/ }).click();
    await ventanaDeReporte(A).waitFor();
    await A.revisar("reportar-persona", { completa: false });
    dichos.push(await mandarReporte(A, "Perfil falso", "No es quien dice"));
    exigir(reportes("listing") === 1 && reportes("user") === 1, `publicacion ${reportes("listing")}, persona ${reportes("user")}`);
    exigir(/Ya reportaste/.test(dichos[1]), `la segunda vez dijo «${dichos[1]}»`);
    return dichos.map((d) => `«${d}»`).join(" · ");
  });

  await paso("8.2 reportar un mensaje corto de la otra persona a 375 px: el menu se lee entero y se puede tocar", A, async () => {
    falta(chatLargo);
    await abrirChat(L, chatLargo);
    await decir(L, "Va");
    await abrirChat(A, chatLargo);
    const corto = A.page.locator("[data-message-id]").filter({ has: A.page.locator("p", { hasText: /^Va$/ }) }).last();
    await corto.waitFor();
    await corto.getByRole("button", { name: "Reportar mensaje" }).click();
    const menu = A.page.getByRole("menu");
    await menu.waitFor();
    const medida = await menu.evaluate((m) => {
      const r = m.getBoundingClientRect();
      const opcion = m.querySelector('[role="menuitem"]');
      const letras = [...opcion.childNodes].filter((n) => n.nodeType === 3).map((n) => {
        const rango = document.createRange();
        rango.selectNodeContents(n);
        return rango.getBoundingClientRect();
      });
      const izquierda = Math.min(...letras.map((l) => l.left));
      const derecha = Math.max(...letras.map((l) => l.right));
      return { menu: [Math.round(r.left), Math.round(r.right)], texto: [Math.round(izquierda), Math.round(derecha)], seLee: `${Math.round((Math.max(0, derecha - Math.max(0, izquierda)) / (derecha - izquierda)) * 100)}%`, pantalla: innerWidth };
    });
    await A.foto("menu-reportar-mensaje", false);
    await menu.getByRole("menuitem", { name: /Reportar/ }).click();
    const dicho = await mandarReporte(A, "Acoso", "Prueba");
    exigir(reportes("message") === 1, "no se guardo el reporte del mensaje");
    exigir(medida.menu[0] >= 0 && medida.menu[1] <= medida.pantalla, `el menu se sale de la pantalla: ${JSON.stringify(medida)}`);
    return `${JSON.stringify(medida)} · «${dicho}»`;
  });

  await paso("8.3 Ana bloquea a Lupe desde su tienda: pregunta antes, y deja de ver su tienda y sus publicaciones", A, async () => {
    await A.ir(`/vendedor/${lupe.id}`);
    await A.tocarHasta(boton(A, "Más opciones"), A.page.getByRole("menuitem", { name: "Bloquear usuario" }));
    await A.page.getByRole("menuitem", { name: "Bloquear usuario" }).click();
    const pregunta = hoja(A, /¿Bloquear a/);
    await pregunta.waitFor();
    const advierte = (await pregunta.innerText()).replace(/\s+/g, " ");
    await pregunta.getByRole("button", { name: "Bloquear", exact: true }).click();
    await A.aviso(/Usuario bloqueado/);
    exigir(numero(`select count(*) from public.user_blocks where blocker_id = ${lit(ana.id)} and blocked_id = ${lit(lupe.id)};`) === 1, "no se guardo");
    await A.quieta();
    const sigueAhi = `${rutaCorta(A.page.url())}, «Seguir» ${await control(A, "seguir").count()}, publicaciones ${await A.page.locator(`a[href="${ficha(mesa)}"]`).filter({ visible: true }).count()}`;
    const mensaje = A.page.getByRole("link", { name: "Mensaje" });
    let alEscribirle = "ya no lo ofrece";
    if (await mensaje.count()) {
      await mensaje.click();
      await A.page.waitForURL(/\/chat/, { timeout: 20_000 }).catch(() => {});
      await pausa(3_000);
      alEscribirle = `${rutaCorta(A.page.url())}: «${(await A.textoVisible("main")).slice(0, 160)}»`;
    }
    console.log(`      justo despues de bloquear: ${sigueAhi}; al tocar «Mensaje» ahi mismo: ${alEscribirle}`);
    await A.ir(`/vendedor/${lupe.id}`);
    const tienda = await A.textoVisible("body");
    exigir((await A.page.locator(`a[href="${ficha(mesa)}"]`).count()) === 0, "la tienda de Lupe sigue mostrando sus publicaciones");
    await A.ir(ficha(mesa));
    const laFicha = await A.textoVisible("body");
    exigir((await control(A, "comprar").count()) === 0, "la ficha de Lupe todavia deja comprar");
    await A.ir("/");
    exigir(!(await A.textoVisible("body")).includes(mesa.titulo), "sigue saliendo en el inicio");
    return `«${advierte}»; la tienda dice «${tienda.slice(0, 160)}»; la ficha «${laFicha.slice(0, 160)}»`;
  });

  await paso("8.4 con el bloqueo ninguna puede escribirle a la otra, y a las dos se les explica sin quedarse mudo", L, async () => {
    falta(chatLargo);
    const antes = mensajesDe(chatLargo);
    await L.ir(`/chat/${chatLargo}`);
    const deLupe = await L.textoVisible("body");
    let intento = "no tiene caja para escribir";
    if ((await caja(L).count()) && (await caja(L).isEnabled())) {
      await decir(L, "¿Sigues ahí?");
      const mala = burbuja(L, "¿Sigues ahí?");
      await mala.getByText("No se envió").waitFor({ timeout: 25_000 });
      intento = (await mala.innerText()).replace(/\s+/g, " ");
    }
    // Lupe no sabe que la bloquearon, y el chat le sigue ofreciendo registrar la venta.
    const alVender = [];
    if (await boton(L, "Confirmar venta").count()) {
      await boton(L, "Confirmar venta").click().catch((e) => alVender.push(String(e.message).split("\n")[0]));
      const mandar = control(L, "enviar_propuesta_venta");
      if (await mandar.waitFor({ timeout: 4_000 }).then(() => true, () => false)) {
        await mandar.click();
        await pausa(3_500);
      }
      alVender.push((await alerta(L).allInnerTexts()).join(" / ").replace(/\s+/g, " "));
    }
    console.log(`      a Lupe «Confirmar venta» le dice: «${alVender.join(" · ") || "ya no se lo ofrece"}»`);
    await A.ir("/chat");
    const lista = await A.textoVisible("main");
    await A.ir(`/chat/${chatLargo}`);
    const deAna = await A.textoVisible("body");
    let intentoDeAna = "no tiene caja para escribir";
    if ((await caja(A).count()) && (await caja(A).isEnabled())) {
      await decir(A, "Hola de nuevo");
      const mala = burbuja(A, "Hola de nuevo");
      await mala.getByText("No se envió").waitFor({ timeout: 25_000 });
      intentoDeAna = (await mala.innerText()).replace(/\s+/g, " ");
    }
    await A.revisar("chat-bloqueado", { completa: false });
    exigir(mensajesDe(chatLargo) === antes, "entro un mensaje entre dos cuentas bloqueadas");
    await ver(A, "el chat con quien bloqueo", "body", 2_000);
    return `Lupe: «${intento}» · Ana: «${intentoDeAna}» · en su lista ${lista.includes("Guadalupe") ? "sigue" : "ya no sale"} Lupe · pantalla de Lupe «${deLupe.slice(0, 100)}» · de Ana «${deAna.slice(0, 100)}»`;
  });

  await paso("8.5 desbloquear en «Personas bloqueadas»: vuelven a verse y a escribirse", A, async () => {
    falta(chatLargo);
    await A.ir("/configuracion/bloqueados");
    await A.page.getByRole("heading", { name: "Personas bloqueadas" }).first().waitFor();
    await A.revisar("personas-bloqueadas");
    await A.page.getByRole("button", { name: /^Desbloquear a/ }).click();
    await A.aviso(/Persona desbloqueada/);
    exigir(numero(`select count(*) from public.user_blocks where blocker_id = ${lit(ana.id)};`) === 0, "en la base sigue bloqueada");
    await A.ir(`/vendedor/${lupe.id}`);
    await A.page.locator(`a[href="${ficha(mesa)}"]`).filter({ visible: true }).first().waitFor();
    await abrirChat(A, chatLargo);
    await abrirChat(L, chatLargo);
    await decir(A, "Ya te desbloqueé");
    await mirando(L, () => burbuja(L, "Ya te desbloqueé").waitFor({ timeout: 20_000 }));
  });

  await paso("8.6 Beti bloquea a Vero con una venta por confirmar y una cita en pie: alguna de las dos puede cerrarlas", B, async () => {
    const chat = await contactar(B, pastel, "comprar");
    await abrirChat(V, chat);
    await operacion(V, pastel.titulo).getByRole("button", { name: "Confirmar venta" }).click();
    await operacion(B, pastel.titulo).getByRole("button", { name: "Confirmar recepción" }).waitFor({ timeout: 20_000 });
    const cita = una(`select id from public.appointments where buyer_id = ${lit(beti.id)} and status = 'confirmed' and appointment_date > current_date order by created_at desc limit 1`);
    await B.ir(`/vendedor/${vero.id}`);
    await B.tocarHasta(boton(B, "Más opciones"), B.page.getByRole("menuitem", { name: "Bloquear usuario" }));
    await B.page.getByRole("menuitem", { name: "Bloquear usuario" }).click();
    await hoja(B, /¿Bloquear a/).getByRole("button", { name: "Bloquear", exact: true }).click();
    await B.aviso(/Usuario bloqueado/);
    const vio = [];
    const cierran = { venta: 0, cita: 0 };
    try {
      for (const t of [B, V]) {
        await t.ir(`/chat/${chat}`);
        const enChat = (await t.textoVisible("body")).slice(0, 260);
        const deVenta = await t.page.getByRole("button", { name: /Rechazar venta|Cancelar confirmación|Confirmar recepción/ }).filter({ visible: true }).allInnerTexts();
        cierran.venta += deVenta.length;
        await t.ir(t === B ? "/historial?tab=compras" : "/seller/ventas");
        const enLista = (await t.textoVisible("body")).slice(0, 220);
        vio.push(`${t.quien}: chat «${enChat}», botones de la venta [${deVenta.join(", ")}]; lista «${enLista}»`);
        if (!cita) continue;
        await t.ir(`/citas/${cita.id}`);
        const puede = await boton(t, "Cancelar cita").count();
        cierran.cita += puede;
        vio.push(`cita «${(await t.textoVisible("main")).slice(0, 200)}», cancelar: ${puede ? "si" : "no"}`);
      }
    } finally {
      psql(`delete from public.user_blocks where blocker_id = ${lit(beti.id)};`);
    }
    console.log(`      ${vio.join("\n      ")}`);
    exigir(cierran.venta > 0, `la venta por confirmar se queda sin que ninguna la pueda cerrar (${JSON.stringify(cierran)})`);
    exigir(!cita || cierran.cita > 0, "la cita se queda sin que ninguna la pueda cancelar");
    return JSON.stringify(cierran);
  });

  await paso("8.7 al desbloquear, la venta que estaba por confirmar vuelve a verse y Vero la puede cancelar", V, async () => {
    const pendiente = ventas(pastel, beti).find((v) => v.status === "pending_confirmation");
    falta(pendiente);
    const chat = una(`select chat_id from public.sale_confirmations where id = ${lit(pendiente.id)}`).chat_id;
    await abrirChat(V, chat);
    const suya = operacion(V, pastel.titulo).filter({ hasText: "Compra aceptada" }).last();
    await suya.getByRole("button", { name: "Cancelar confirmación" }).click();
    await hoja(V, "¿Cancelar la venta?").getByRole("button", { name: "Sí, cancelar" }).click();
    await hasta(() => ventas(pastel, beti).find((v) => v.id === pendiente.id).status === "cancelled", "no se cancelo");
  });

  sinPendientes(beti, vero);

  /* ---------- 9. lo mismo con Vero en una computadora de 1280x800 ---------- */

  const C = await abrirTelefono("Vero (computadora)", { escritorio: true });
  let chatBeti = null;
  await paso("9.1 en la computadora: Beti escribe desde el telefono y a Vero le sale el numero en la barra de lado y en su telefono; al leerlo en una, se va de los dos", C, async () => {
    await C.ir("/login");
    await C.entrar(vero);
    await C.ir("/");
    await V.ir("/buscar");
    chatBeti = await contactar(B, vajilla);
    await decir(B, "Hola desde el teléfono, ¿qué medidas tiene?");
    const ladoChat = C.page.locator('aside a[href="/chat"], nav a[href="/chat"]').filter({ visible: true }).first();
    const inicio = Date.now();
    await hasta(async () => /\d/.test(await ladoChat.innerText()), async () => `la barra dice «${await ladoChat.innerText()}»`, 20_000);
    const tardo = Date.now() - inicio;
    await mirando(V, () => globo(V).waitFor({ timeout: 20_000 }));
    await ladoChat.click();
    await C.page.waitForURL(/\/chat$/);
    await fila(C, "Beatriz Paz").first().waitFor();
    await C.revisar("lista-de-chats-en-computadora");
    await ver(C, "lista de chats en computadora", "body", 2_600);
    await fila(C, "Beatriz Paz").first().click();
    await burbuja(C, "¿qué medidas tiene?").waitFor();
    const leido = Date.now();
    await hasta(async () => !/\d/.test(await ladoChat.innerText()), async () => `leido en la computadora, su barra dice «${await ladoChat.innerText()}»`);
    await mirando(V, () => hasta(async () => (await globo(V).count()) === 0, "leido en la computadora, su telefono sigue marcando", 20_000));
    return `el numero salio a los ${tardo} ms; se fue del telefono a los ${Date.now() - leido} ms`;
  });

  await paso("9.2 en la computadora Enter manda, Mayus+Enter baja de renglon, dos Enter seguidos mandan uno y las fotos llegan", C, async () => {
    falta(chatBeti);
    await abrirChat(C, chatBeti);
    await caja(C).click();
    await C.page.keyboard.type("Mide 30 cm");
    await C.page.keyboard.press("Shift+Enter");
    await C.page.keyboard.type("y pesa 2 kilos");
    exigir(mensajesDe(chatBeti, "Mide 30 cm") === 0, "Mayus+Enter lo mando");
    await C.page.keyboard.press("Enter");
    await C.page.keyboard.press("Enter");
    await mirando(B, () => burbuja(B, "y pesa 2 kilos").waitFor({ timeout: 20_000 }));
    await C.quieta();
    exigir(mensajesDe(chatBeti, "Mide 30 cm\ny pesa 2 kilos") === 1, `se guardaron ${mensajesDe(chatBeti, "Mide 30 cm\ny pesa 2 kilos")}`);
    await C.page.locator('form input[type="file"]').setInputFiles([foto("vajilla.png", [40, 80, 180])]);
    await C.page.getByAltText("Foto 1 por enviar").waitFor();
    await enviar(C).click();
    await mirando(B, () => B.page.getByRole("button", { name: "Ver la foto completa" }).last().waitFor({ timeout: 25_000 }));
    await C.revisar("chat-en-computadora", { completa: false });
    await C.page.getByRole("button", { name: "Ver la foto completa" }).last().click();
    await hoja(C, "Foto ampliada").waitFor();
    await C.page.keyboard.press("Escape");
    await hoja(C, "Foto ampliada").waitFor({ state: "hidden" });
  });

  await paso("9.3 en la computadora Vero registra la venta con otro total (es negociable) y Beti la confirma en su telefono", C, async () => {
    falta(chatBeti);
    const antes = contadores(vero, vajilla);
    await abrirChat(C, chatBeti);
    const forma = C.page.getByRole("form", { name: "Datos de la venta" });
    await C.tocarHasta(boton(C, "Confirmar venta"), forma);
    await C.page.locator("#sale-price").fill("0");
    await control(C, "enviar_propuesta_venta").click();
    await pausa(800);
    const conCero = ventas(vajilla, beti).filter((v) => v.status === "pending_confirmation").length;
    exigir(conCero === 0, "dejo mandar una venta de $0");
    await C.page.locator("#sale-price").fill("599.50");
    await C.page.locator("#sale-notes").fill("Con descuento");
    await C.revisar("formulario-de-venta-en-computadora", { completa: false });
    await control(C, "enviar_propuesta_venta").click();
    const recibir = operacion(B, vajilla.titulo).getByRole("button", { name: "Confirmar recepción" });
    await mirando(B, () => recibir.waitFor({ timeout: 20_000 }));
    const lee = (await operacion(B, vajilla.titulo).last().innerText()).replace(/\s+/g, " ");
    exigir(lee.includes("599.50"), `Beti lee «${lee}»`);
    await recibir.click();
    const pregunta = hoja(B, "¿Ya recibiste el producto?");
    if (await pregunta.waitFor({ timeout: 2_500 }).then(() => true, () => false)) await pregunta.getByRole("button", { name: "Sí, ya lo recibí" }).click();
    await mirando(C, () => operacion(C, vajilla.titulo).last().getByText("Venta completada").waitFor({ timeout: 20_000 }));
    const despues = contadores(vero, vajilla);
    exigir(despues.ventas === antes.ventas + 1, `${JSON.stringify(antes)} -> ${JSON.stringify(despues)}`);
    await C.ir("/seller/ventas");
    await C.revisar("seller-ventas-en-computadora");
    exigir((await C.textoVisible("main")).includes("599.50"), "«Mis ventas» no dice $599.50");
    return `Beti lee «${lee}»`;
  });

  await paso("9.4 la ficha, la agenda, la tienda y los avisos en computadora", C, async () => {
    const D = await abrirTelefono("Ana (computadora)", { escritorio: true });
    try {
      await D.ir("/login");
      await D.entrar(ana);
      await D.ir(ficha(corte));
      await D.revisar("ficha-de-servicio-en-computadora");
      await D.tocarHasta(boton(D, "Agendar cita"), agenda(D));
      await D.revisar("agendar-en-computadora", { completa: false });
      await D.page.keyboard.press("Escape");
      await D.ir(`/vendedor/${vero.id}`);
      await D.revisar("tienda-en-computadora");
      await D.ir("/notificaciones");
      await D.revisar("notificaciones-en-computadora");
      await D.ir("/citas");
      await D.revisar("citas-en-computadora");
      await D.ir("/historial?tab=compras");
      await D.revisar("historial-en-computadora");
      await D.ir("/?feed=solicitudes");
      await D.revisar("solicitudes-en-computadora");
    } finally {
      await D.cerrar();
    }
  });

  await paso("10.1 se vence la sesion con la ficha abierta: «Contactar» pide entrar y luego llega a ese chat", null, async () => {
    const T = await abrirTelefono("Beti (otro telefono)");
    try {
      await T.ir("/login");
      await T.entrar(beti);
      const antes = numero("select count(*) from public.chats;");
      const dichos = [];
      for (const cual of ["mensaje", "comprar"]) {
        await T.ir(ficha(bici));
        await control(T, cual).waitFor();
        await T.ctx.clearCookies();
        await control(T, cual).click();
        await T.page.waitForURL(/\/login/, { timeout: 20_000 });
        const next = new URL(T.page.url()).searchParams.get("next");
        await T.quieta();
        await T.entrar(beti);
        await T.page.waitForURL(RUTA_DE_CHAT, { timeout: 12_000 }).catch(() => {});
        dichos.push(`${cual}: next=${(next ?? "nada").replace(/[0-9a-f-]{36}/g, "<id>")}, acaba en ${rutaCorta(T.page.url())}`);
      }
      const solicitudes = numero(`select count(*) from public.messages where autor_id = ${lit(beti.id)} and publicacion_id = ${lit(bici.id)} and message_type = 'purchase_intent';`);
      exigir(dichos.every((d) => d.endsWith("/chat/<id>")), dichos.join(" · "));
      return `${dichos.join(" · ")}; chats ${antes} -> ${numero("select count(*) from public.chats;")}, solicitudes de compra ${solicitudes}`;
    } finally {
      await T.cerrar();
    }
  });

  await paso("10.2 un telefono prestado: Ana sale con algo a medio escribir, entra Beti y no ve nada de Ana", null, async () => {
    falta(chatPastel);
    const T = await abrirTelefono("telefono prestado");
    try {
      await T.ir("/login");
      await T.entrar(ana);
      await T.ir("/chat");
      await (await filaDe(T, chatPastel)).click();
      await caja(T).waitFor();
      await T.quieta();
      await caja(T).fill("Borrador privado de Ana");
      await T.page.getByRole("link", { name: "Volver a mensajes" }).click();
      await fila(T, "Cocina de Vero").first().waitFor();
      await T.ir("/configuracion");
      await boton(T, "Cerrar sesión").click();
      await T.revisar("cerrar-sesion", { completa: false });
      await boton(T, "Sí, cerrar sesión").click();
      await T.page.waitForURL((u) => u.pathname !== "/configuracion", { timeout: 20_000 });
      await T.quieta();
      const alSalir = rutaCorta(T.page.url());
      await T.page.goBack().catch(() => {});
      await pausa(1_500);
      const atras = await T.textoVisible("body");
      exigir(!/Ana Compradora|Borrador privado|Recado 3 de Ana/.test(atras), `con la sesion cerrada, «Atrás» ensena «${atras.slice(0, 200)}»`);
      await T.ir("/login");
      await T.entrar(beti);
      await T.page.locator("#nav-chat").click();
      const instantes = [];
      for (let i = 0; i < 20; i++) {
        instantes.push(await T.page.evaluate((id) => document.body.innerText.includes("Recado 3 de Ana") || Boolean(document.querySelector(`a[href="/chat/${id}"]`)), chatPastel).catch(() => false));
        await pausa(100);
      }
      exigir(!instantes.some(Boolean), "por un momento salio la lista de Ana");
      await T.ir(`/chat/${chatPastel}`);
      const ajena = await T.textoVisible("body");
      exigir(!/Hola Verónica|Recado 3 de Ana/.test(ajena), "Beti puede leer el chat de Ana");
      if (chatBeti) {
        await abrirChat(T, chatBeti);
        exigir((await caja(T).inputValue()) === "", `en el chat de Beti la caja trae «${await caja(T).inputValue()}»`);
      }
      return `al salir queda en ${alSalir}; al abrir el chat de Ana, Beti lee «${ajena.slice(0, 120)}»`;
    } finally {
      await T.cerrar();
      // Cerrar la sesión la cierra en todos sus teléfonos: Ana vuelve a entrar en el suyo.
      await A.ir("/login").catch(() => {});
      await A.quieta().catch(() => {});
      if (A.ruta.startsWith("/login")) await A.entrar(ana).catch((error) => console.log(`      Ana no pudo volver a entrar: ${error.message}`));
    }
  });

  await paso("10.3 una visita sin cuenta toca el corazon y «Mensaje» en el inicio: le piden entrar y despues sigue donde iba", null, async () => {
    const T = await abrirTelefono("visita");
    try {
      const dichos = [];
      await T.ir("/");
      await T.revisar("inicio-de-visita");
      const corazones = T.page.locator('[data-interaccion-control="guardar"]').filter({ visible: true });
      if (await corazones.count()) {
        await corazones.first().click();
        await T.page.waitForURL(/\/login/, { timeout: 15_000 }).catch(() => {});
        dichos.push(`corazon -> ${T.ruta.replace(/[0-9a-f-]{36}/g, "<id>")}`);
      } else dichos.push("el inicio no ensena corazones a la visita");
      await T.ir(ficha(bici));
      dichos.push(`ficha -> ${T.ruta}`);
      if (T.ruta.startsWith("/login")) {
        await T.entrar(ana);
        dichos.push(`tras entrar: ${T.ruta}`);
        exigir(T.ruta.startsWith(ficha(bici)), dichos.join(" · "));
      }
      return dichos.join(" · ");
    } finally {
      await T.cerrar();
    }
  });


  /* ---------- 11. la conexion que se cae a media accion ---------- */

  const DA_AVISO = /no se (pud|guard|envi|complet|cancel|public|cerr)|no pudimos|conexi[oó]n|intenta|int[eé]ntalo|reintent|fall[oó]|algo salió mal/i;
  const renglones = async (t) => (await t.page.locator("body").innerText()).split("\n").map((r) => r.trim()).filter(Boolean);
  /** Lo que escribe no sale del telefono (las lecturas si). Devuelve lo que aparecio en la pantalla; tiene que decir que no se pudo. */
  async function conLaRedCaida(t, hacer, ms = 5_000) {
    const cortar = (ruta) => (["POST", "PATCH", "PUT", "DELETE"].includes(ruta.request().method()) ? ruta.abort("internetdisconnected") : ruta.fallback());
    const antes = new Set(await renglones(t));
    const avisos = t.avisos.length;
    await t.page.route("**/*", cortar);
    try {
      await hacer();
      await hasta(async () => t.avisos.length > avisos || (await alerta(t).count()) > 0, "", ms).catch(() => {});
      await pausa(1_500);
    } finally {
      await t.page.unroute("**/*", cortar);
    }
    const nuevos = (await renglones(t)).filter((r) => !antes.has(r) && !/^(ahora|hace )/.test(r));
    const dicho = [...new Set([...t.avisos.slice(avisos), ...nuevos])].join(" / ").replace(/\s+/g, " ").slice(0, 400);
    exigir(DA_AVISO.test(dicho), `no dice que no se pudo; lo nuevo en la pantalla: «${dicho}»`);
    exigir(!/failed to fetch|load failed|networkerror|fetch failed|unexpected|internet connection/i.test(dicho), `lo dice en ingles: «${dicho}»`);
    exigir(!/^.*algo salió mal/i.test(dicho), `se cae la pantalla entera: «${dicho}»`);
    return dicho;
  }

  await paso("11.1 sin red, guardar: el corazon regresa a como estaba y se lo dicen", A, async () => {
    await A.ir(ficha(mesa));
    const c = corazon(A.page);
    const [antes, enBase] = [await etiqueta(c), guardada(ana, mesa)];
    const dicho = await conLaRedCaida(A, () => c.click());
    exigir((await etiqueta(c)) === antes && guardada(ana, mesa) === enBase, `el corazon paso de «${antes}» a «${await etiqueta(c)}» y en la base ${enBase} -> ${guardada(ana, mesa)}`);
    return `«${dicho}»`;
  });

  await paso("11.2 sin red, seguir a una tienda: el boton regresa a como estaba y se lo dicen", A, async () => {
    await A.ir(`/vendedor/${lupe.id}`);
    const b = control(A, "seguir");
    const antes = await b.innerText();
    const dicho = await conLaRedCaida(A, () => b.click());
    exigir((await b.innerText()) === antes, `el boton paso de «${antes}» a «${await b.innerText()}»`);
    return `«${dicho}»`;
  });

  await paso("11.3 sin red, agendar una cita: lo dice, la nota y la hora siguen, y al volver la red queda una sola", A, async () => {
    const h = await abrirAgenda(A, corte);
    await elegirDia(h, tercerDia);
    await h.getByRole("button", { name: /^1:00/ }).click();
    const nota = h.getByPlaceholder("Notas para el prestador del servicio...");
    await nota.fill("Nota que no se debe perder");
    const dicho = await conLaRedCaida(A, () => h.getByRole("button", { name: "Confirmar y Agendar" }).click(), 12_000);
    exigir((await nota.inputValue().catch(() => "ya no esta la nota")) === "Nota que no se debe perder", `dijo «${dicho}» y la nota quedo «${await nota.inputValue().catch(() => "fuera")}»`);
    const confirmar = h.getByRole("button", { name: "Confirmar y Agendar" });
    if (await confirmar.isDisabled()) await h.getByRole("button", { name: /^1:00/ }).click();
    await confirmar.click();
    await h.getByText("¡Cita agendada!").waitFor();
    exigir(citasDe(tercerDia, "13:00").length === 1, `quedaron ${citasDe(tercerDia, "13:00").length}`);
    return `«${dicho}»`;
  });

  await paso("11.4 sin red, cancelar esa cita: lo dice, y la pantalla no la da por cancelada", A, async () => {
    const [cita] = citasDe(tercerDia, "13:00");
    falta(cita);
    await A.ir(`/citas/${cita.id}`);
    await A.tocarHasta(boton(A, "Cancelar cita"), A.page.getByText("¿Seguro que quieres cancelar?"));
    const dicho = await conLaRedCaida(A, () => boton(A, "Sí, cancelar").click(), 12_000);
    exigir(!/Cancelada|Cita cancelada/.test(await A.textoVisible("main")) && citasDe(tercerDia, "13:00")[0].status === "confirmed", `dijo «${dicho}» y la pantalla «${(await A.textoVisible("main")).slice(0, 200)}»`);
    return `«${dicho}»`;
  });

  const otroPedido = `Busco silla de ruedas ${SUF}`;
  const suOtroPedido = () => una(`select id, status from public.purchase_requests where title = ${lit(otroPedido)}`);
  await paso("11.5 sin red, publicar una solicitud: lo dice, lo escrito sigue, y al volver la red queda una sola", B, async () => {
    await B.ir("/?feed=solicitudes");
    const forma = hoja(B, "Nueva solicitud");
    const titulo = forma.getByPlaceholder("Ej: Busco técnico para lavadora");
    await B.tocarHasta(control(B, "abrir_crear_solicitud"), forma);
    await titulo.fill(otroPedido);
    await forma.getByPlaceholder("Describe con más detalle lo que necesitas...").fill("Para mi abuela, de medio uso.");
    await forma.getByRole("button", { name: "Selecciona una categoría" }).click();
    await forma.getByPlaceholder("Buscar categoría...").fill("hogar");
    await forma.locator("div.max-h-48 button").first().click();
    const lugar = forma.getByLabel(/Busca una ubicación/).or(forma.getByPlaceholder(/ubicación|dirección/i)).first();
    if (await lugar.count()) {
      await lugar.click();
      await lugar.pressSequentially("parque", { delay: 40 });
      await forma.getByRole("button", { name: /Parque de prueba/ }).or(B.page.getByRole("option", { name: /Parque de prueba/ })).first().click();
    }
    const dicho = await conLaRedCaida(B, () => control(B, "publicar_solicitud").click(), 12_000);
    const sigue = await titulo.inputValue({ timeout: 2_000 }).catch(() => "se cerro la hoja");
    exigir(sigue === otroPedido && !suOtroPedido(), `dijo «${dicho}» y el titulo quedo «${sigue}»`);
    await control(B, "publicar_solicitud").click();
    await forma.waitFor({ state: "hidden", timeout: 25_000 });
    exigir(numero(`select count(*) from public.purchase_requests where title = ${lit(otroPedido)};`) === 1, "no quedo exactamente una");
    return `«${dicho}»`;
  });

  await paso("11.6 sin red, ofrecer en ella: lo dice, lo escrito sigue, y al volver la red queda una sola", L, async () => {
    const s = suOtroPedido();
    falta(s);
    await L.ir(`/solicitudes/${s.id}`);
    const texto = L.page.getByPlaceholder("Describe tu oferta...");
    await L.tocarHasta(control(L, "abrir_oferta"), texto);
    await L.page.getByPlaceholder("Precio (opcional)").fill("900");
    await texto.fill("Tengo una casi nueva");
    const dicho = await conLaRedCaida(L, () => control(L, "enviar_oferta").click(), 12_000);
    const sigue = await texto.inputValue({ timeout: 2_000 }).catch(() => "se cerro el formulario");
    exigir(sigue === "Tengo una casi nueva", `dijo «${dicho}» y la oferta quedo «${sigue}»`);
    await control(L, "enviar_oferta").click();
    await L.aviso(/Oferta enviada/);
    exigir(numero(`select count(*) from public.request_responses where request_id = ${lit(s.id)};`) === 1, "no quedo exactamente una");
    return `«${dicho}»`;
  });

  await paso("11.7 sin red, cerrar la solicitud: lo dice y sigue abierta", B, async () => {
    const s = suOtroPedido();
    falta(s);
    await B.ir(`/solicitudes/${s.id}`);
    await B.tocarHasta(boton(B, "Cerrar solicitud"), hoja(B, "¿Cerrar tu solicitud?"));
    const dicho = await conLaRedCaida(B, () => hoja(B, "¿Cerrar tu solicitud?").getByRole("button", { name: "Cerrar solicitud" }).click(), 12_000);
    exigir(suOtroPedido().status !== "closed" && (await B.page.getByText("Cerrada", { exact: true }).filter({ visible: true }).count()) === 0, `dijo «${dicho}» y la pantalla la da por cerrada`);
    return `«${dicho}»`;
  });

  await paso("11.8 sin red, reportar a alguien: lo dice y lo escrito sigue", A, async () => {
    await A.ir(`/vendedor/${vero.id}`);
    await A.tocarHasta(boton(A, "Más opciones"), A.page.getByRole("menuitem", { name: /Reportar/ }));
    await A.page.getByRole("menuitem", { name: /Reportar/ }).click();
    const v = ventanaDeReporte(A);
    await v.waitFor();
    await v.getByText("Perfil falso", { exact: true }).click();
    await v.locator("#report-description").fill("Lo que escribi en el reporte");
    const antes = reportes("user");
    const dicho = await conLaRedCaida(A, () => v.getByRole("button", { name: "Enviar reporte" }).click(), 12_000);
    const sigue = await v.locator("#report-description").inputValue({ timeout: 2_000 }).catch(() => "se cerro la ventana");
    exigir(sigue === "Lo que escribi en el reporte" && reportes("user") === antes, `dijo «${dicho}» y el texto quedo «${sigue}»`);
    await v.getByRole("button", { name: "Enviar reporte" }).click();
    await A.aviso(/Gracias\. Tu reporte/);
    return `«${dicho}»`;
  });

  await paso("11.9 sin red, guardar una respuesta rapida: lo dice y lo escrito sigue", V, async () => {
    falta(chatPastel);
    await abrirChat(V, chatPastel);
    await V.tocarHasta(boton(V, "Respuestas rápidas"), hoja(V, "Respuestas rápidas"));
    const h = hojaDeRespuestas();
    await h.getByRole("button", { name: "Nueva respuesta" }).click();
    await h.getByLabel("Nombre").fill("Pago");
    await h.getByLabel("Texto").fill("Acepto efectivo y transferencia");
    const dicho = await conLaRedCaida(V, () => h.getByRole("button", { name: "Guardar" }).click(), 12_000);
    const sigue = await h.getByLabel("Texto").inputValue({ timeout: 2_000 }).catch(() => "se cerro el formulario");
    exigir(sigue === "Acepto efectivo y transferencia", `dijo «${dicho}» y el texto quedo «${sigue}»`);
    await h.getByRole("button", { name: "Guardar" }).click();
    await h.getByRole("button", { name: "Cambiar «Pago»" }).waitFor();
    await V.page.keyboard.press("Escape");
    return `«${dicho}»`;
  });

  await paso("11.10 sin red, publicar la resena del local: lo dice y lo escrito sigue", A, async () => {
    await A.ir(ficha(bici));
    const forma = hoja(A, "Reseña del local");
    await A.tocarHasta(boton(A, "Escribir reseña del local"), forma);
    await estrellas(forma, 4).click();
    await forma.locator("#local-review-comment").fill("Muy amable");
    const dicho = await conLaRedCaida(A, () => forma.getByRole("button", { name: "Publicar reseña del local" }).click(), 12_000);
    const sigue = await forma.locator("#local-review-comment").inputValue({ timeout: 2_000 }).catch(() => "se cerro la hoja");
    exigir(sigue === "Muy amable", `dijo «${dicho}» y el texto quedo «${sigue}»`);
    await A.page.keyboard.press("Escape");
    return `«${dicho}»`;
  });

  await paso("11.11 sin red, registrar la venta y luego confirmar que se recibio: cada quien lo sabe, y al volver la red queda una sola venta", L, async () => {
    falta(chatMesa);
    sinPendientes(beti, lupe);
    const antes = ventas(mesa, beti).length;
    // El chat puede ir ya por otra publicación: se vuelve a la mesa.
    await contactar(B, mesa);
    await abrirChat(L, chatMesa);
    const forma = L.page.getByRole("form", { name: "Datos de la venta" });
    await L.tocarHasta(boton(L, "Confirmar venta"), forma);
    await L.page.locator("#sale-notes").fill("Con dos sillas");
    const alVender = await conLaRedCaida(L, () => control(L, "enviar_propuesta_venta").click(), 12_000);
    const sigue = await L.page.locator("#sale-notes").inputValue({ timeout: 2_000 }).catch(() => "se cerro el formulario");
    exigir(sigue === "Con dos sillas" && ventas(mesa, beti).length === antes, `dijo «${alVender}» y la nota quedo «${sigue}»`);
    await control(L, "enviar_propuesta_venta").click();
    await hasta(() => ventas(mesa, beti).length === antes + 1, "no se registro al volver la red");
    await abrirChat(B, chatMesa);
    const recibir = operacion(B, mesa.titulo).getByRole("button", { name: "Confirmar recepción" }).last();
    await recibir.waitFor();
    const pregunta = hoja(B, "¿Ya recibiste el producto?");
    const alRecibir = await conLaRedCaida(B, async () => {
      await recibir.click();
      if (await pregunta.waitFor({ timeout: 2_000 }).then(() => true, () => false)) await pregunta.getByRole("button", { name: "Sí, ya lo recibí" }).click();
    }, 12_000);
    exigir(ventas(mesa, beti)[0].status === "pending_confirmation", "quedo confirmada sin red");
    await hasta(async () => (await recibir.count()) > 0 && recibir.isEnabled(), "ya no deja confirmar al volver la red", 20_000);
    await recibir.click();
    if (await pregunta.waitFor({ timeout: 2_500 }).then(() => true, () => false)) await pregunta.getByRole("button", { name: "Sí, ya lo recibí" }).click();
    await hasta(() => ventas(mesa, beti)[0].status === "completed", "no se completo al volver la red");
    return `Lupe: «${alVender}» · Beti: «${alRecibir}»`;
  });

  await paso("11.12 sin red, eliminar una conversacion: lo dice y la fila sigue", L, async () => {
    falta(chatMesa);
    await L.ir("/chat");
    await filaDe(L, chatMesa);
    const suya = L.page.locator(`div.relative:has(> a[href="/chat/${chatMesa}"])`).first();
    await suya.getByRole("button", { name: "Opciones del chat" }).click();
    await L.page.getByRole("menuitem", { name: "Eliminar chat" }).click();
    const dicho = await conLaRedCaida(L, () => L.page.getByRole("menuitem", { name: "¿Estás seguro?" }).click(), 12_000);
    exigir((await L.page.locator(`a[href="/chat/${chatMesa}"]`).count()) === 1, `dijo «${dicho}» y la fila se fue`);
    return `«${dicho}»`;
  });

  await paso("11.13 sin red, bloquear a alguien: lo dice, y no lo da por hecho", A, async () => {
    await A.ir(`/vendedor/${lupe.id}`);
    await A.tocarHasta(boton(A, "Más opciones"), A.page.getByRole("menuitem", { name: "Bloquear usuario" }));
    await A.page.getByRole("menuitem", { name: "Bloquear usuario" }).click();
    const dicho = await conLaRedCaida(A, () => hoja(A, /¿Bloquear a/).getByRole("button", { name: "Bloquear", exact: true }).click(), 12_000);
    exigir(!/Usuario bloqueado/.test(dicho) && numero(`select count(*) from public.user_blocks where blocker_id = ${lit(ana.id)};`) === 0, `dijo «${dicho}»`);
    await A.page.keyboard.press("Escape");
    return `«${dicho}»`;
  });

  await paso("11.14 sin red, «Marcar todo como leído»: lo dice y no los borra de la vista como leidos", A, async () => {
    await A.ir("/notificaciones");
    const todas = boton(A, /Marcar todo/);
    if (!(await todas.count())) return "Ana ya no tiene avisos sin leer: no se probo";
    const sinLeer = () => numero(`select count(*) from public.notifications where user_id = ${lit(ana.id)} and leida is not true and tipo <> 'message';`);
    const antes = sinLeer();
    const dicho = await conLaRedCaida(A, () => todas.click());
    exigir(sinLeer() === antes && (await todas.count()) === 1, `dijo «${dicho}», quedan ${sinLeer()} de ${antes} en la base y ${(await todas.count()) ? "sigue" : "ya no esta"} el boton`);
    return `«${dicho}»`;
  });

  /* ---------- 12. la tarjeta de lealtad, de la primera compra al premio ---------- */

  const galletas = publicacionDe(vero, { titulo: `Galletas de nata ${SUF}`, precio: 90, extra: { modo_precio: lit("precio"), precio_negociable: "false" } });
  let tarjeta = null;
  const enTarjeta = () => una(`select sellos_disponibles as sellos, premios_canjeados as premios from public.loyalty_memberships where id = ${lit(tarjeta)}`);
  const conSellos = (n) => A.page.getByText(`${n} de 3 sellos`, { exact: true }).filter({ visible: true }).first();

  /** Una compra completa por las pantallas: la pide Ana, la confirma Vero y Ana dice que ya la recibio. */
  async function comprarGalletas() {
    sinPendientes(ana, vero);
    const antes = ventas(galletas, ana).length;
    const chat = await contactar(A, galletas, "comprar");
    await abrirChat(V, chat);
    await operacion(V, galletas.titulo).getByRole("button", { name: "Confirmar venta" }).last().click();
    const recibir = operacion(A, galletas.titulo).getByRole("button", { name: "Confirmar recepción" }).last();
    await mirando(A, () => recibir.waitFor({ timeout: 20_000 }));
    await recibir.click();
    const pregunta = hoja(A, "¿Ya recibiste el producto?");
    if (await pregunta.waitFor({ timeout: 2_500 }).then(() => true, () => false)) await pregunta.getByRole("button", { name: "Sí, ya lo recibí" }).click();
    await hasta(() => ventas(galletas, ana).length === antes + 1 && ventas(galletas, ana)[0].status === "completed", "la venta no se completo");
    return ventas(galletas, ana)[0].id;
  }

  await paso("12.1 Ana se une a la tarjeta de Vero desde su tienda, compra, y le cae un solo sello", A, async () => {
    comoPersona(vero.id, "select public.loyalty_programa_guardar(p_nombre => 'Club de la nata', p_premio => 'Una docena gratis', p_meta_sellos => 3); select public.loyalty_programa_estado('activo');");
    await A.ir(`/vendedor/${vero.id}`);
    await boton(A, "Unirme").click();
    await A.page.waitForURL((u) => u.pathname.startsWith("/tarjetas/"), { timeout: 25_000 });
    tarjeta = new URL(A.page.url()).pathname.split("/").at(-1);
    await conSellos(0).waitFor();
    exigir(await A.page.getByRole("button", { name: "Canjear premio (0 de 3)" }).isDisabled(), "deja canjear sin sellos");
    await comprarGalletas();
    exigir(enTarjeta()?.sellos === 1, `en la base quedo ${JSON.stringify(enTarjeta())}`);
    await A.ir(`/tarjetas/${tarjeta}`);
    await conSellos(1).waitFor();
    await A.revisar("tarjeta-con-un-sello");
  });

  await paso("12.2 una venta cuyo sello falla: la venta queda hecha, Vero la ve en «Ventas sin sello» y «Registrar sello» lo pone una vez", V, async () => {
    falta(tarjeta);
    psql(`
      create function public.robot_sin_sello() returns trigger language plpgsql as $f$ begin raise exception 'falla de prueba'; end $f$;
      create trigger robot_sin_sello before insert on public.loyalty_events for each row execute function public.robot_sin_sello();`);
    let venta;
    try {
      venta = await comprarGalletas();
    } finally {
      psql("drop trigger robot_sin_sello on public.loyalty_events; drop function public.robot_sin_sello();");
    }
    exigir(enTarjeta().sellos === 1, "el sello cayo aunque la base fallaba: la prueba no probo nada");
    await V.ir("/seller/lealtad");
    await V.page.getByRole("heading", { name: "Ventas sin sello" }).waitFor();
    await V.revisar("ventas-sin-sello");
    const registrar = V.page.getByRole("listitem").filter({ hasText: venta }).getByRole("button", { name: "Registrar sello" });
    await registrar.dblclick();
    await V.aviso(/Sello registrado/);
    await V.page.getByRole("heading", { name: "Ventas sin sello" }).waitFor({ state: "hidden" });
    exigir(enTarjeta().sellos === 2, `en la base quedo ${JSON.stringify(enTarjeta())}`);
  });

  await paso("12.3 con la tarjeta llena, Ana pide su codigo, lo cancela y pide otro; recargar no lo cambia", A, async () => {
    falta(tarjeta);
    psql(`select public.loyalty_aplicar_evento(${lit(tarjeta)}, 'adjust', 1, null, 'Sello de prueba', null, null);`);
    await A.ir(`/tarjetas/${tarjeta}`);
    await conSellos(3).waitFor();
    const canjear = A.page.getByRole("button", { name: "Canjear Una docena gratis" });
    const codigo = A.page.locator("p.font-mono[aria-live]");
    await canjear.dblclick();
    await codigo.waitFor();
    await boton(A, "Cancelar canje").click();
    await codigo.waitFor({ state: "hidden" });
    await canjear.click();
    await codigo.waitFor();
    const dice = (await codigo.innerText()).trim();
    exigir(/^\d{6}$/.test(dice), `el codigo dice «${dice}»`);
    await A.revisar("canje-con-codigo");
    await A.ir(`/tarjetas/${tarjeta}`);
    await codigo.waitFor();
    exigir((await codigo.innerText()).trim() === dice, "al recargar salio otro codigo");
    const canjes = filas(`select status from public.loyalty_redemptions where membership_id = ${lit(tarjeta)} order by created_at`).map((c) => c.status);
    exigir(canjes.join() === "cancelado,pendiente" && enTarjeta().sellos === 3, `quedaron ${canjes.join(", ")} y ${enTarjeta().sellos} sellos`);
  });

  await paso("12.4 Vero teclea un codigo equivocado y luego el bueno: se descuenta una vez, y a Ana se le actualiza sin tocar nada", V, async () => {
    falta(tarjeta);
    const bueno = una(`select codigo from public.loyalty_redemptions where membership_id = ${lit(tarjeta)} and status = 'pendiente'`)?.codigo;
    falta(bueno);
    await V.ir("/seller/lealtad");
    const campo = V.page.getByLabel("Código de canje");
    const confirmar = V.page.getByRole("button", { name: "Confirmar canje" });
    await campo.fill(bueno === "111111" ? "222222" : "111111");
    await confirmar.click();
    await V.page.getByText("No hay un canje pendiente con ese código.").filter({ visible: true }).first().waitFor();
    exigir(enTarjeta().sellos === 3, "un codigo equivocado movio los sellos");
    await campo.fill(bueno);
    await confirmar.dblclick();
    await V.page.getByRole("status").filter({ hasText: "Una docena gratis" }).first().waitFor();
    await V.revisar("canje-confirmado");
    await mirando(A, () => conSellos(0).waitFor({ timeout: 25_000 }));
    await campo.fill(bueno);
    await confirmar.click();
    await V.page.getByRole("status").filter({ hasText: "Ya confirmado" }).first().waitFor();
    const canjeados = numero(`select count(*) from public.loyalty_events where membership_id = ${lit(tarjeta)} and tipo = 'redeem';`);
    exigir(canjeados === 1 && enTarjeta().sellos === 0 && enTarjeta().premios === 1, `quedo ${JSON.stringify(enTarjeta())} con ${canjeados} canjes`);
  });
} finally {
  const fallas = escribirResumen();
  await navegador.close();
  process.exitCode = fallas ? 1 : 0;
}
