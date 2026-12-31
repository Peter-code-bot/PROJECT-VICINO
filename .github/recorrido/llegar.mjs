/**
 * «llegar»: gente nueva. Abre VICINO sin cuenta y sin zona, busca, mira fichas y tiendas, choca con lo
 * que pide cuenta, la crea con correo y codigo, hace la bienvenida, olvida su contrasena y regresa.
 *
 * Los topes de intentos viven en Upstash, que la base desechable no trae, y sin ellos la app no deja
 * registrarse: aqui se enciende uno de mentiras (encenderConTopes) y la app se vuelve a encender con el.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { BASE, SUPA, PUEBLA, codigoPara, correoPara, crearCuenta, exigir, filas, hacerVendedora, lit, png, psql, publicacionDe, sembrarPersonas, una } from "./apoyo.mjs";
import { LENTO, MOTOR, Telefono, abrirNavegador, escribirResumen, paso, registro, rutaCorta } from "./telefono.mjs";

const SUF = MOTOR === "webkit" ? "W" : "C";
const clave = (x) => `llegar-${x}-${SUF}`.toLowerCase();
const correoNuevo = (x) => `${clave(x)}@example.invalid`;
const claveNueva = () => crypto.randomBytes(12).toString("base64url");
const fichaDe = (p) => `/${p.categoria}/${p.slug}`;
const siguiente = (t) => new URL(t.page.url()).searchParams.get("next") ?? "";
const altura = (t) => t.page.evaluate(() => Math.round(window.scrollY));
const esperar = (ms) => new Promise((s) => setTimeout(s, ms));
const corto = (x, n = 220) => String(x).replace(/\s+/g, " ").trim().slice(0, n);

/* ---------- el contador de intentos ---------- */

const doble = { estricto: false, conocidas: new Set(), usos: new Map(), candados: new Map(), pedidos: 0 };
const CON_TOPE = /^rl:(auth|otp-verify|otp-resend|recuperar):/;

function contestar([cual, ...resto]) {
  doble.pedidos++;
  const orden = String(cual).toLowerCase();
  if (orden === "eval" || orden === "evalsha") {
    const cuantas = Number(resto[1]);
    const llaves = resto.slice(2, 2 + cuantas);
    const datos = resto.slice(2 + cuantas);
    if (cuantas === 1) {
      const suya = doble.candados.get(llaves[0])?.duenio === datos[0];
      if (suya) doble.candados.delete(llaves[0]);
      return suya ? 1 : 0;
    }
    const tope = Number(datos[0]);
    const gasto = Number(datos[3] ?? 1);
    // Varios telefonos van a la vez: con el tope puesto solo se cuenta a quien no habia entrado antes. Si no, a la
    // clienta le tocaba el quinto intento de otro paso, y la app la dejaba fuera hasta el cuarto de hora.
    const cuenta = String(llaves[0]).replace(/:\d+$/, "");
    if (!doble.estricto) doble.conocidas.add(cuenta);
    if (!doble.estricto || !CON_TOPE.test(llaves[0]) || doble.conocidas.has(cuenta)) return [tope - 1, tope];
    const usados = doble.usos.get(llaves[0]) ?? 0;
    // Como el contador de verdad: al cambiar de ventana (cada 15 minutos en punto) todavia pesa lo de la anterior.
    const [ahora, ventana] = [Number(datos[1]), Number(datos[2])];
    const previos = cuantas === 3 ? Math.floor((1 - (ahora % ventana) / ventana) * (doble.usos.get(llaves[1]) ?? 0)) : 0;
    if (usados + previos + gasto > tope) return [-1, tope];
    doble.usos.set(llaves[0], usados + gasto);
    return [tope - usados - gasto, tope];
  }
  if (orden === "set") {
    const [llave, duenio, ...opciones] = resto;
    const vivo = doble.candados.get(llave);
    if (opciones.some((o) => String(o).toLowerCase() === "nx") && vivo && vivo.hasta > Date.now()) return null;
    doble.candados.set(llave, { duenio, hasta: Date.now() + 300_000 });
    return "OK";
  }
  return null;
}

const contador = http.createServer((pedido, respuesta) => {
  let cuerpo = "";
  pedido.on("data", (x) => (cuerpo += x));
  pedido.on("end", () => {
    const datos = JSON.parse(cuerpo || "[]");
    const salida = /pipeline|multi-exec/.test(pedido.url) ? datos.map((o) => ({ result: contestar(o) })) : { result: contestar(datos) };
    respuesta.writeHead(200, { "Content-Type": "application/json" });
    respuesta.end(JSON.stringify(salida));
  });
});

const responde = (ruta) => fetch(`${BASE}${ruta}`, { redirect: "manual" }).then((r) => r.status, () => 0);
let app = null;

async function encenderConTopes() {
  await new Promise((listo) => contador.listen(8079, "127.0.0.1", listo));
  spawnSync("fuser", ["-k", "3000/tcp"]);
  spawnSync("pkill", ["-f", "next-server"]);
  for (let i = 0; i < 40 && (await responde("/terminos")); i++) await esperar(250);
  const bitacora = fs.openSync(path.join(process.env.RUNNER_TEMP ?? ".", "app.log"), "a");
  app = spawn("pnpm", ["exec", "next", "start", "-p", "3000"], {
    cwd: path.resolve("apps/web"),
    env: { ...process.env, UPSTASH_REDIS_REST_URL: "http://127.0.0.1:8079", UPSTASH_REDIS_REST_TOKEN: "contador-de-mentiras" },
    detached: true,
    stdio: ["ignore", bitacora, bitacora],
  });
  app.unref();
  for (let i = 0; i < 120; i++) {
    if ((await responde("/terminos")) === 200) return;
    await esperar(500);
  }
  throw new Error("la app no volvio a encender");
}

/* ---------- apoyos de este guion ---------- */

const navegador = await abrirNavegador();

/** Un grupo de pasos con sus telefonos: si algo se rompe fuera de un paso, los demas grupos siguen. */
async function bloque(nombre, hacer) {
  const suyos = [];
  const abrir = async (quien, opciones = {}) => {
    const t = await Telefono.de(navegador, quien, opciones);
    // next/image no baja fotos de una direccion local: aqui se le da la original.
    await t.ctx.route(
      (u) => u.pathname === "/_next/image",
      async (ruta) => {
        const original = new URL(ruta.request().url()).searchParams.get("url") ?? "";
        if (!original.startsWith(SUPA)) return ruta.continue();
        const r = await ruta.fetch({ url: original }).catch(() => null);
        return r ? ruta.fulfill({ response: r }) : ruta.abort();
      },
    );
    // Sin MapKit la vista previa del mapa siempre contesta 503, y en Chrome ese pedido no termina de cerrarse: cada
    // visita al inicio esperaba quince segundos. Ana si la pide, para ver el inicio tal cual.
    if (!quien.startsWith("Ana")) await t.ctx.route("**/api/map-preview", (ruta) => ruta.abort());
    suyos.push(t);
    return t;
  };
  console.log(`\n=== ${nombre}`);
  try {
    await hacer(abrir);
  } catch (e) {
    const nota = corto(e?.message ?? e, 600);
    registro.pasos.push({ nombre: `(${nombre})`, ok: false, nota });
    console.log(`FALLA (${nombre}) se corto: ${nota}`);
  } finally {
    for (const t of suyos) await t.cerrar().catch(() => {});
  }
}

async function arbol(t, titulo, selector = "body", largo = 4_500) {
  const texto = await t.leer(selector, largo);
  console.log(`--- ${titulo}\n${texto.split("\n").map((l) => `      | ${l}`).join("\n")}`);
}

/**
 * Letras y botones que quedan fuera de la pantalla. La app recorta lo que sobra (overflow-x: clip en html y body), asi
 * que el ancho del documento nunca crece y la cuenta de `sobra` de revisar() da cero aunque algo no se alcance a ver.
 */
const fueraDeLaPantalla = (t) =>
  t.page.evaluate(() => {
    const ancho = document.documentElement.clientWidth;
    const recogido = (e) => {
      for (let p = e; p && p !== document.body; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.visibility === "hidden" || Number(s.opacity) === 0 || p.getAttribute("aria-hidden") === "true") return true;
        // Un carrusel se desliza, y lo que se corta dentro de su propia caja no se sale de la pantalla.
        if (s.overflowX !== "visible" && p.getBoundingClientRect().right <= ancho + 1) return true;
      }
      return false;
    };
    const mal = new Map();
    const letras = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (letras.nextNode()) {
      const e = letras.currentNode.parentElement;
      const dice = letras.currentNode.nodeValue.replace(/\s+/g, " ").trim();
      if (!dice || !e || e.closest("script,style,noscript")) continue;
      const r = document.createRange();
      r.selectNodeContents(letras.currentNode);
      const hasta = Math.max(0, ...[...r.getClientRects()].map((c) => c.right));
      if (hasta > ancho + 2 && !recogido(e)) mal.set(`letras «${dice.slice(0, 34)}»`, Math.round(hasta - ancho));
    }
    for (const e of document.querySelectorAll("button, a[href], input, select, textarea")) {
      const r = e.getBoundingClientRect();
      if (r.width > 1 && r.right > ancho + 2 && !recogido(e)) mal.set(`${e.tagName.toLowerCase()} «${(e.getAttribute("aria-label") || e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 34)}»`, Math.round(r.right - ancho));
    }
    return [...mal].slice(0, 12).map(([que, px]) => `${que} ${px}px`);
  });

const revisarComun = Telefono.prototype.revisar;
Telefono.prototype.revisar = async function (nombre, opciones) {
  const informe = await revisarComun.call(this, nombre, opciones);
  const fuera = await fueraDeLaPantalla(this);
  if (fuera.length) console.log(`   PANTALLA ${nombre}: fuera de la pantalla: ${fuera.join(" | ")}`);
  return { ...informe, fuera };
};

// El arbol que se imprime al fallar trae lo escrito en cada campo: el de la contrasena no se copia.
const leerComun = Telefono.prototype.leer;
Telefono.prototype.leer = async function (...datos) {
  return (await leerComun.apply(this, datos)).replace(/(textbox "[^"]*(?:contraseña|caracteres)[^"]*"[^:\n]*): .*/gi, "$1: (oculta)");
};

/** La barra de vidrio pone una capa encima de sus botones, y ella les pasa el toque: se toca en su lugar, como un dedo. */
async function tocarEnSuLugar(t, boton) {
  const r = await boton.boundingBox();
  await t.page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
}

/** Toca «Volver» hasta salir de la pantalla `desde` y devuelve por donde paso. */
async function tocarVolver(t, desde, tope) {
  const pasa = [];
  while (pasa.length < tope && t.ruta === desde) {
    const volver = t.page.getByRole("button", { name: "Volver", exact: true }).locator("visible=true").first();
    await volver.waitFor({ timeout: 10_000 });
    await volver.click();
    await t.page.waitForTimeout(2_200);
    pasa.push(t.page.url().startsWith(BASE) ? t.ruta : "fuera de VICINO");
  }
  return pasa;
}

/** Lo que la pagina pidio hace mas de tres segundos y sigue sin contestarse. */
function vigilarPedidos(t) {
  const vivos = new Map();
  t.page.on("request", (r) => vivos.set(r, Date.now()));
  for (const fin of ["requestfinished", "requestfailed"]) t.page.on(fin, (r) => vivos.delete(r));
  return () =>
    [...vivos]
      .filter(([, desde]) => Date.now() - desde > 3_000)
      .map(([r, desde]) => `${r.method()} ${rutaCorta(r.url())} (${r.resourceType()}) hace ${Math.round((Date.now() - desde) / 1000)} s`);
}

/** Lo que se puede tocar en la pantalla, con a donde lleva. */
const salidasDe = (t, selector = "body") =>
  t.page.locator(selector).first().locator("a:visible, button:visible").evaluateAll((es) =>
    [...new Set(es.map((e) => `${(e.innerText || e.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()}${e.getAttribute("href") ? ` > ${e.getAttribute("href").replace(/[0-9a-f-]{36}/gi, "<id>").slice(0, 90)}` : ""}`))].filter(Boolean),
  );

/** Las letras oscuras las enciende la persona en su menu; sin cuenta no hay menu y se le deja puesto. */
async function ponerDeNoche(t) {
  await t.ctx.addInitScript(() => localStorage.setItem("vicino-theme", "dark"));
}

async function sesion(t, cuenta, ruta = "/") {
  await t.ir(`/login?next=${encodeURIComponent(ruta)}`);
  await t.entrar(cuenta);
}

/** Corre en la pagina: cuenta las veces que VICINO pide el lugar del telefono. */
function contarGps() {
  window.__pidioLugar = 0;
  const g = navigator.geolocation;
  if (!g) return;
  for (const cual of ["getCurrentPosition", "watchPosition"]) {
    const original = g[cual].bind(g);
    Object.defineProperty(g, cual, { configurable: true, value: (...a) => ((window.__pidioLugar += 1), original(...a)) });
  }
}

/** Baja hasta que la pagina deje de crecer. */
async function bajarTodo(t) {
  let antes = -1;
  let quietas = 0;
  for (let i = 0; i < 70 && quietas < 5; i++) {
    await t.page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await t.page.waitForTimeout(500);
    const ahora = await t.page.evaluate(() => document.documentElement.scrollHeight);
    quietas = ahora === antes ? quietas + 1 : 0;
    antes = ahora;
  }
  return antes;
}

/** Toca el titulo de una tarjeta que se ve entera ahora mismo y dice a donde iba. */
async function tocarTarjeta(t) {
  const donde = await t.page.evaluate(() => {
    const vista = [...document.querySelectorAll('a[id^="product-"]')].find((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.top > 110 && r.bottom < innerHeight - 110 && r.left >= 0 && r.right <= innerWidth;
    });
    if (!vista) return null;
    const r = vista.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.bottom - 26, href: vista.getAttribute("href") };
  });
  exigir(donde, "no hay ninguna tarjeta entera a la vista");
  await t.page.mouse.click(donde.x, donde.y);
  return donde.href;
}

/* Una persona con prisa: un solo toque, y cuanto tarda en verse lo que abre. */

const TOPE_DE_PANTALLA = LENTO ? 15_000 : 8_000;
const aLaVista = (cosa) => cosa.filter({ visible: true }).first();
const encabezado = (t, dice) => aLaVista(t.page.getByRole("heading", { name: dice, exact: true }));
const atras = (t) => () => t.page.goBack({ waitUntil: "commit" });
const adelante = (t) => () => t.page.goForward({ waitUntil: "commit" });

/**
 * Hace una sola cosa (tocar un boton o moverse por el historial) y dice en cuantos milisegundos sale `cosa`, que no debe
 * estar en la pantalla de antes. El toque de ensayo no toca: espera a que nada tape el boton, para que eso no cuente.
 */
async function tardaEnSalir(t, que, hacer, cosa) {
  const esBoton = typeof hacer !== "function";
  if (esBoton) await hacer.click({ trial: true });
  const t0 = Date.now();
  await (esBoton ? hacer.click() : hacer());
  const salio = await cosa.waitFor({ timeout: Math.max(1, TOPE_DE_PANTALLA - (Date.now() - t0)) }).then(() => true, () => false);
  exigir(salio, `${que}: no salio en ${TOPE_DE_PANTALLA / 1000} s; en ${rutaCorta(t.page.url())} se ve «${corto(await t.leer("body", 1_200), 400)}»`);
  return `${que} ${Date.now() - t0} ms`;
}

/** Chat e «Inicio», por la barra de abajo o por la de la izquierda en computadora. */
async function chatEInicio(t, cosa) {
  const barra = (id, ruta) => t.page.locator(t.ancho === 1280 ? `aside.shell-barra-lateral nav a[href="${ruta}"]` : `#${id}`);
  return [await tardaEnSalir(t, "Chat", barra("nav-chat", "/chat"), encabezado(t, "Mensajes")), await tardaEnSalir(t, "Inicio", barra("nav-inicio", "/"), cosa)];
}

/**
 * El dedo baja 240 px desde el titulo «Categorías» y se levanta. Playwright no sabe arrastrar un dedo en Safari: los
 * eventos se mandan a mano, iguales en los dos navegadores. Contesta si la app actualizo y cuanto tardo.
 */
const jalarParaActualizar = (t) =>
  encabezado(t, "Categorías").evaluate(async (donde, tope) => {
    let pidio = 0;
    const contar = (e) => (pidio += e.detail == null ? 1 : 0);
    addEventListener("vicino:data-invalidated", contar);
    const caja = donde.getBoundingClientRect();
    const x = caja.left + caja.width / 2;
    const y = caja.top + caja.height / 2;
    const dedo = (tipo, baja) => {
      const toque = { identifier: 1, target: donde, clientX: x, clientY: y + baja, pageX: x, pageY: y + baja + scrollY };
      const puestos = tipo === "touchend" ? [] : [toque];
      const evento = new Event(tipo, { bubbles: true, cancelable: true });
      for (const [cual, lista] of [["touches", puestos], ["targetTouches", puestos], ["changedTouches", [toque]]]) Object.defineProperty(evento, cual, { value: lista });
      donde.dispatchEvent(evento);
    };
    const cuadro = () => new Promise((listo) => requestAnimationFrame(listo));
    dedo("touchstart", 0);
    for (let baja = 20; baja <= 240; baja += 20) {
      await cuadro();
      dedo("touchmove", baja);
    }
    const t0 = performance.now();
    dedo("touchend", 240);
    removeEventListener("vicino:data-invalidated", contar);
    const girando = () => [...document.querySelectorAll('[role="status"]')].some((e) => e.textContent.trim() === "Actualizando");
    let giro = false;
    while (performance.now() - t0 < tope) {
      await cuadro();
      const ahora = girando();
      if (giro && !ahora) break;
      giro ||= ahora;
      if (!giro && performance.now() - t0 > 1_500) break;
    }
    return { pidio, giro, sigue: girando(), ms: Math.round(performance.now() - t0) };
  }, TOPE_DE_PANTALLA);

/** Textos que no llegan a 3:1 contra el fondo liso que tienen detras. */
const pocoContraste = (t) =>
  t.page.evaluate(() => {
    const lienzo = document.createElement("canvas");
    lienzo.width = lienzo.height = 1;
    const pincel = lienzo.getContext("2d", { willReadFrequently: true });
    const leer = (color) => {
      pincel.clearRect(0, 0, 1, 1);
      pincel.fillStyle = "#000";
      pincel.fillStyle = color;
      pincel.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = pincel.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a: a / 255 };
    };
    const sobre = (arriba, abajo) => ({ r: arriba.r * arriba.a + abajo.r * (1 - arriba.a), g: arriba.g * arriba.a + abajo.g * (1 - arriba.a), b: arriba.b * arriba.a + abajo.b * (1 - arriba.a), a: 1 });
    const luz = ({ r, g, b }) => {
      const [x, y, z] = [r, g, b].map((v) => ((v /= 255), v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * x + 0.7152 * y + 0.0722 * z;
    };
    const malos = [];
    const paseo = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (paseo.nextNode()) {
      const texto = paseo.currentNode.textContent.trim();
      const e = paseo.currentNode.parentElement;
      if (texto.length < 2 || !e || e.closest("script,style,noscript,nav,[aria-hidden='true'],[disabled],[aria-disabled='true']")) continue;
      const caja = e.getBoundingClientRect();
      const estilo = getComputedStyle(e);
      if (caja.width < 2 || caja.height < 2 || estilo.visibility === "hidden" || !e.checkVisibility?.({ opacityProperty: true })) continue;
      const capas = [];
      let raro = false;
      let opacidad = 1;
      for (let p = e; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        opacidad *= Number(s.opacity);
        if (s.backgroundImage !== "none" || s.backdropFilter !== "none") { raro = true; break; }
        const c = leer(s.backgroundColor);
        if (c.a > 0.02) capas.push(c);
        if (c.a > 0.98) break;
      }
      if (raro || !capas.length || capas.at(-1).a <= 0.98) continue;
      const fondo = capas.reduceRight((abajo, capa) => sobre(capa, abajo), capas.at(-1));
      const letra = leer(estilo.color);
      const [claro, oscuro] = [luz(sobre({ ...letra, a: letra.a * opacidad }, fondo)), luz(fondo)].sort((a, b) => b - a);
      const razon = (claro + 0.05) / (oscuro + 0.05);
      if (razon < 3) malos.push(`«${texto.replace(/\s+/g, " ").slice(0, 40)}» ${razon.toFixed(2)} (${estilo.fontSize}, ${estilo.color}${opacidad < 1 ? `, opacidad ${opacidad.toFixed(2)}` : ""})`);
    }
    return [...new Set(malos)].slice(0, 14);
  });

const entidades = (x) => x.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** Lo que leeria WhatsApp al pegar un enlace. */
async function tarjetaDe(ruta, cookies = "") {
  const r = await fetch(`${BASE}${ruta}`, { headers: { "User-Agent": "WhatsApp/2.23.20.0", Accept: "text/html", ...(cookies ? { Cookie: cookies } : {}) } });
  const html = await r.text();
  const meta = (cual) => entidades(/content="([^"]*)"/i.exec(new RegExp(`<meta[^>]+(?:property|name)="${cual}"[^>]*>`, "i").exec(html)?.[0] ?? "")?.[1] ?? "");
  return {
    estado: r.status,
    llego: rutaCorta(r.url),
    titulo: entidades(/<title>([^<]*)/i.exec(html)?.[1] ?? ""),
    descripcion: meta("description"),
    ogTitulo: meta("og:title"),
    ogDescripcion: meta("og:description"),
    ogImagen: meta("og:image"),
    canonica: entidades(/<link[^>]+rel="canonical"[^>]+href="([^"]*)"/i.exec(html)?.[1] ?? ""),
  };
}
const decirTarjeta = (o) => `${o.estado} en ${o.llego} · «${o.titulo}» · og «${o.ogTitulo}» / «${corto(o.ogDescripcion, 90)}» / ${o.ogImagen.replace(/[0-9a-f-]{36}/gi, "<id>")} · descripcion «${corto(o.descripcion, 90)}»`;
const galletas = async (t) => (await t.ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");

/* ---------- siembra ---------- */

async function subirFoto(cuenta, nombre, color, ancho = 900, alto = 900) {
  const ruta = `product-media/${cuenta.id}/${nombre}.png`;
  const servicio = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(`${SUPA}/storage/v1/object/${ruta}`, {
    method: "POST",
    headers: { apikey: servicio, Authorization: `Bearer ${servicio}`, "Content-Type": "image/png" },
    body: png(ancho, alto, color),
  });
  if (!r.ok) throw new Error(`foto ${nombre}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return `${SUPA}/storage/v1/object/public/${ruta}`;
}

await encenderConTopes();

const NEGOCIO_LARGO = `Comercializadora y Distribuidora de Muebles Rústicos San Francisco Totimehuacán del Sur ${SUF}`;
const TITULO_LARGO = "Sala esquinera modular de tres piezas con cojines desmontables, patas de madera y entrega incluida en toda la ciudad";
const DESCRIPCION_LARGA = [
  "Sala esquinera hecha a mano en madera de pino con tapiz lavable. ".repeat(22),
  "Medidas: 2.80 x 2.10 m\nColor: gris oxford\nGarantía: 12 meses 🛋️✨",
  "Más fotos en https://ejemplo.invalid/share/AF1QipRecorridoLigaDeFotosDeLaSalaEsquinera0123456789abcdefghijkl?key=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "_".repeat(60),
].join("\n\n");
const lejos = (km) => `st_setsrid(st_makepoint(${PUEBLA.lng}, ${PUEBLA.lat + km / 111.2}), 4326)::geography`;

const [rosa, casero, vero, bulto, mari, lupe, topes, clienta, olvidona, larga] = await Promise.all([
  crearCuenta(clave("rosa"), `Rosa Hernández ${SUF}`),
  crearCuenta(clave("casero"), `Julián Casas ${SUF}`),
  crearCuenta(clave("vero"), `Verónica Luna ${SUF}`),
  crearCuenta(clave("bulto"), `Tomás Ropa ${SUF}`),
  crearCuenta(clave("mari"), `María Luisa ${SUF}`),
  crearCuenta(clave("lupe"), `Guadalupe Sin Zona ${SUF}`),
  crearCuenta(clave("topes"), `Ernesto Topes ${SUF}`),
  crearCuenta(clave("clienta"), `Clara Clienta ${SUF}`),
  crearCuenta(clave("olvidona"), `Teresa Olvido ${SUF}`),
  crearCuenta(clave("larga"), `María de los Ángeles Hernández-Villavicencio y Rodríguez de la Fuente ${SUF}`),
]);
hacerVendedora(rosa, { negocio: `Barro y Maíz ${SUF}`, categoria: "hogar" });
hacerVendedora(casero, { negocio: `Cuartos San Manuel ${SUF}`, categoria: "inmuebles" });
hacerVendedora(vero, { categoria: "educacion" });
hacerVendedora(bulto, { negocio: `Ropa del Centro ${SUF}`, categoria: "ropa" });
hacerVendedora(larga, { negocio: NEGOCIO_LARGO, categoria: "muebles" });
psql(`
  update public.profiles set ubicacion_lat = null, ubicacion_lng = null, ubicacion = null where id = ${lit(lupe.id)};
  update public.profiles set descripcion_negocio = 'Catálogo completo: https://ejemplo.invalid/share/AF1QipRecorridoLigaDeFotosDeLaSalaEsquinera0123456789abcdefghijkl' where id = ${lit(larga.id)};
  update public.profiles set username = ${lit(`rosabarro${SUF}`.toLowerCase())}, descripcion_negocio = 'Loza de barro y antojitos. Hacemos entregas en el centro.' where id = ${lit(rosa.id)};`);

const [fotoTaza, fotoTazaDos, fotoCuarto] = await Promise.all([
  subirFoto(rosa, "taza", [150, 75, 30]),
  subirFoto(rosa, "taza-dos", [90, 120, 60]),
  subirFoto(casero, "cuarto", [60, 90, 150], 1200, 800),
]);
psql(`
  insert into public.products_services (creador_id, titulo, descripcion, categoria, tipo, precio, estatus, ubicacion_geo, created_at)
  select ${lit(bulto.id)}, 'Artículo de bulto ' || lpad(n::text, 3, '0'), 'Ropa de segunda en buen estado.', (array['ropa','tecnologia','belleza'])[1 + n % 3],
    'producto', 50 + n, 'disponible', st_setsrid(st_makepoint(${PUEBLA.lng}, ${PUEBLA.lat}), 4326)::geography, now() - interval '3 days' - n * interval '7 minutes'
  from generate_series(1, 185) n;`);
const P = {
  taza: publicacionDe(rosa, { titulo: "Taza de barro hecha a mano", precio: 180, categoria: "hogar", extra: { imagen_principal: lit(fotoTaza), galeria_imagenes: `array[${lit(fotoTaza)}, ${lit(fotoTazaDos)}]::text[]`, estado: lit("nuevo"), color: lit("Café"), tipo_entrega: lit("punto_encuentro"), ubicacion: lit("Centro, Puebla"), descripcion: lit("Taza de barro de 300 ml, hecha en San Pedro Cholula. No lleva plomo.") } }),
  tacos: publicacionDe(rosa, { titulo: "Tacos al pastor", precio: 25, categoria: "comida", extra: { unidad_precio: lit("pieza") } }),
  cafe: publicacionDe(rosa, { titulo: "Café de olla con canela", precio: 35, categoria: "comida" }),
  pastel: publicacionDe(rosa, { titulo: "Pastel personalizado", precio: "null", categoria: "postres", extra: { modo_precio: lit("cotizacion") } }),
  velas: publicacionDe(rosa, { titulo: "Velas de soya 🕯️ para regalar", precio: 90, categoria: "hogar" }),
  cuarto: publicacionDe(casero, { titulo: "Cuarto amueblado cerca de la BUAP", precio: 3500, categoria: "inmuebles", extra: { unidad_precio: lit("mes"), imagen_principal: lit(fotoCuarto), galeria_imagenes: `array[${lit(fotoCuarto)}]::text[]` } }),
  clases: publicacionDe(vero, { titulo: "Clases de guitarra a domicilio", precio: 250, tipo: "servicio", categoria: "educacion", extra: { unidad_precio: lit("hora"), allow_appointments: "true", appointment_start_time: lit("09:00"), appointment_end_time: lit("18:00"), appointment_duration_minutes: 60, appointment_days: "array[1,2,3,4,5]" } }),
  larga: publicacionDe(larga, { titulo: TITULO_LARGO, precio: 9999999.5, categoria: "muebles", extra: { descripcion: lit(DESCRIPCION_LARGA), ubicacion: lit("Fraccionamiento Residencial Lomas de San Alfonso, San Francisco Totimehuacán, Puebla") } }),
  agotada: publicacionDe(rosa, { titulo: "Suéter tejido a mano", precio: 450, categoria: "ropa", extra: { estatus: lit("agotado") } }),
  pausada: publicacionDe(rosa, { titulo: "Lámpara de mimbre", precio: 320, categoria: "hogar", extra: { estatus: lit("pausado") } }),
  eliminada: publicacionDe(rosa, { titulo: "Florero de talavera", precio: 210, categoria: "hogar", extra: { estatus: lit("eliminado") } }),
};
// Cuatro iguales a distinta distancia del centro: 400 m, 3 km, 8 km y 30 km.
const ESCRITORIOS = [["Escritorio de pino", 0.4, 900], ["Escritorio blanco", 3, 700], ["Escritorio infantil", 8, 500], ["Escritorio de oficina", 30, 300]].map(([titulo, km, precio]) => {
  publicacionDe(casero, { titulo, precio, categoria: "muebles", extra: { ubicacion_geo: lejos(km) } });
  return titulo;
});
psql(`
  insert into public.product_categories (product_id, categoria_id, is_primary)
  select ps.id, c.id, true from public.products_services ps join public.categories c on c.slug = ps.categoria on conflict do nothing;`);
const seguidores = sembrarPersonas(clave("seg"), 12);
try {
  psql(`insert into public.store_follows (follower_id, store_id) select id, ${lit(rosa.id)} from unnest(array[${seguidores.map(lit).join(",")}]::uuid[]) id on conflict do nothing;`);
  psql(`
    insert into public.reviews (reviewer_id, reviewed_id, review_type, rating, comentario, origen, visible) values
      (${lit(mari.id)}, ${lit(rosa.id)}, 'buyer_to_seller', 5, 'Muy bonitas tazas y llegó puntual. ¡Gracias! 😊', 'local', true),
      (${lit(lupe.id)}, ${lit(rosa.id)}, 'buyer_to_seller', 4, 'Todo bien, solo que tardó un poco en contestar porque era domingo.', 'local', true),
      (${lit(mari.id)}, ${lit(larga.id)}, 'buyer_to_seller', 5, 'Excelente ' || repeat('ja', 45), 'local', true);`);
} catch (e) {
  console.log(`siembra: ${corto(e.message, 400)}`);
}
const DISPONIBLES = una("select count(*)::int n from public.products_services where estatus = 'disponible'").n;
/** Las que quedan a menos de diez kilometros, que es lo que se busca si nadie cambia la distancia. */
const CERCA = una(`select count(*)::int n from public.products_services where estatus = 'disponible' and st_dwithin(ubicacion_geo, ${lejos(0)}, 10000)`).n;
console.log(`sembrado: ${DISPONIBLES} publicaciones disponibles, ${CERCA} a menos de 10 km; contador de intentos con ${doble.pedidos} pedidos`);

/* ---------- 1. Sin cuenta y sin zona ---------- */

const sinCuenta = () =>
  bloque("Sin cuenta y sin zona", async (abrir) => {
    const ana = await abrir("Ana, sin cuenta", { ubicacion: false });
    await ana.ctx.addInitScript(contarGps);
    const colgados = vigilarPedidos(ana);

    await paso("Inicio sin cuenta ni zona", ana, async () => {
      const inicio = Date.now();
      await ana.ir("/");
      console.log(`      la red se calma en ${((Date.now() - inicio) / 1000).toFixed(1)} s; sin contestar: ${colgados().join(" ; ") || "nada"}`);
      await arbol(ana, "inicio sin cuenta", "body", 6_000);
      exigir(ana.ruta === "/", `mando a ${ana.ruta}`);
      exigir(await ana.page.locator("#home-create-account").first().isVisible(), "no ofrece crear cuenta");
      await ana.revisar("inicio-sin-cuenta");
      const titulos = await ana.page.locator("h1:visible, h2:visible").allInnerTexts();
      return `pide el lugar al abrir ${await ana.page.evaluate(() => window.__pidioLugar)} veces; secciones: ${titulos.map((x) => corto(x, 30)).join(" / ")}`;
    });

    await paso("Elegir zona sin cuenta", ana, async () => {
      const zona = ana.page.getByRole("button", { name: /^(Activar|Cambiar) ubicación/ }).first();
      const dice = await zona.getAttribute("aria-label");
      await zona.click();
      await ana.page.waitForURL(/\/login/, { timeout: 15_000 });
      await ana.quieta();
      await ana.revisar("acceso-desde-la-zona");
      return `«${dice}» lleva a ${ana.ruta}`;
    });

    await paso("El acceso dice para que hace falta la cuenta", ana, async () => {
      const texto = await ana.textoVisible("main");
      exigir(/para (elegir|guardar|ver|escribir|seguir|comprar|continuar|agendar)|necesitas (una )?cuenta|necesitas entrar|inicia sesión para/i.test(texto), `solo dice: «${corto(texto, 260)}»`);
    });

    await paso("Atras desde el acceso", ana, async () => {
      await ana.page.goBack();
      await ana.quieta();
      exigir(ana.ruta === "/", `quedo en ${ana.ruta}`);
      exigir(await ana.page.locator("#home-create-account").first().isVisible(), "el inicio quedo en blanco");
    });

    await paso("Categorias del inicio sin cuenta", ana, async () => {
      const cuales = await ana.page.locator('[id^="cat-"]').evaluateAll((es) => es.map((e) => e.id));
      await ana.page.locator("#cat-comida").first().click();
      await ana.page.waitForURL(/\/login/, { timeout: 15_000 });
      exigir(siguiente(ana) === "/?cats=comida", `despues de entrar iria a ${siguiente(ana)}`);
      return `${cuales.length} categorias; tocar una lleva al acceso`;
    });

    for (const [pestana, debe] of [["Siguiendo", /^\/login/], ["Solicitudes", /feed=solicitudes/], ["Comunidades", /feed=comunidades/]]) {
      await paso(`Pestana ${pestana} sin cuenta`, ana, async () => {
        await ana.ir("/");
        await ana.page.getByRole("link", { name: pestana, exact: true }).first().click();
        await ana.page.waitForURL((u) => debe.test(u.pathname + u.search), { timeout: 15_000 });
        await ana.quieta();
        if (pestana !== "Siguiendo") {
          await ana.revisar(`pestana-${pestana.toLowerCase()}`);
          await arbol(ana, `pestana ${pestana}`, "main", 1_800);
        }
        return ana.ruta;
      });
    }

    await paso("Bajar hasta el final del inicio", ana, async () => {
      await ana.ir("/");
      const alto = await bajarTodo(ana);
      const vistas = await ana.page.evaluate(() => new Set([...document.querySelectorAll('a[id^="product-"]')].map((a) => a.id)).size);
      exigir(await ana.page.getByText("No hay más productos por ahora").first().isVisible(), `no dice que se acabo; se ven ${vistas} de ${DISPONIBLES}`);
      return `${vistas} publicaciones distintas de ${DISPONIBLES}, ${alto}px de alto`;
    });

    await paso("Atras desde el acceso: mismo lugar del inicio (arriba)", ana, async () => {
      await ana.ir("/");
      await ana.page.evaluate(() => window.scrollTo({ top: 1500, behavior: "instant" }));
      await ana.page.waitForTimeout(600);
      const antes = await altura(ana);
      await tocarTarjeta(ana);
      await ana.page.waitForURL(/\/login/, { timeout: 15_000 });
      await ana.quieta();
      const enAcceso = await altura(ana);
      await ana.page.goBack();
      await ana.quieta();
      await ana.page.waitForTimeout(900);
      const despues = await altura(ana);
      exigir(Math.abs(despues - antes) < 260, `estaba en ${antes}px y volvio a ${despues}px`);
      return `${antes}px y ${despues}px (el acceso abre en ${enAcceso}px)`;
    });

    await paso("Atras desde el acceso: mismo lugar despues de bajar mucho", ana, async () => {
      await ana.ir("/");
      await bajarTodo(ana);
      await ana.page.evaluate(() => window.scrollBy({ top: -1400, behavior: "instant" }));
      await ana.page.waitForTimeout(600);
      const antes = await altura(ana);
      await tocarTarjeta(ana);
      await ana.page.waitForURL(/\/login/, { timeout: 15_000 });
      await ana.quieta();
      await ana.page.goBack();
      await ana.quieta();
      await ana.page.waitForTimeout(1_500);
      const despues = await altura(ana);
      exigir(Math.abs(despues - antes) < 400, `estaba en ${antes}px y volvio a ${despues}px`);
      return `${antes}px y ${despues}px`;
    });

    await paso("Tocar una publicacion, entrar y caer en ella", ana, async () => {
      await ana.ir("/");
      const tarjeta = ana.page.locator(`a[id="product-${P.taza.slug}"]`).first();
      await tarjeta.scrollIntoViewIfNeeded();
      await tarjeta.locator("h3").click();
      await ana.page.waitForURL(/\/login/, { timeout: 15_000 });
      await ana.entrar(clienta);
      exigir(ana.ruta === fichaDe(P.taza), `cayo en ${ana.ruta}`);
      await ana.page.getByRole("heading", { name: P.taza.titulo }).first().waitFor();
    });

    /** Entra desde una publicacion del inicio y regresa como diga `hacer`; apunta por donde pasa. */
    const regresarTrasEntrar = async (t, hacer) => {
      await t.ir("/");
      const tarjeta = t.page.locator(`a[id="product-${P.taza.slug}"]`).first();
      await tarjeta.scrollIntoViewIfNeeded();
      await tarjeta.locator("h3").click();
      await t.page.waitForURL(/\/login/, { timeout: 15_000 });
      await t.entrar(clienta);
      exigir(t.ruta === fichaDe(P.taza), `cayo en ${t.ruta}`);
      const pasa = [];
      for (let i = 0; i < 4 && t.ruta !== "/"; i++) {
        const como = await hacer();
        await t.page.waitForTimeout(2_500);
        await t.quieta();
        pasa.push(`${como}: ${t.ruta === fichaDe(P.taza) ? "la misma ficha" : t.ruta}`);
      }
      exigir(pasa.length === 1 && t.ruta === "/", `para volver al inicio pasa por ${pasa.join(" > ")}`);
      return pasa.join(" > ");
    };
    const abel = await abrir("Abel, toca Volver", { ubicacion: false });
    await paso("Despues de entrar desde una publicacion, «Volver» regresa al inicio", abel, () =>
      regresarTrasEntrar(abel, async () => {
        const volver = abel.page.getByRole("button", { name: "Volver", exact: true }).locator("visible=true").first();
        if (await volver.isVisible().catch(() => false)) {
          await volver.click();
          return "«Volver»";
        }
        await abel.page.goBack();
        return "no hay «Volver», atras del telefono";
      }),
    );
    const alma = await abrir("Alma, usa el atras del telefono", { ubicacion: false });
    await paso("Despues de entrar desde una publicacion, el «atras» del telefono regresa al inicio", alma, () =>
      regresarTrasEntrar(alma, async () => {
        await alma.page.goBack();
        return "atras";
      }),
    );

    const beto = await abrir("Beto, llega por una categoria", { ubicacion: false });
    await paso("Categoria, entrar y regresar con ella puesta", beto, async () => {
      await beto.ir("/");
      await beto.page.locator("#cat-comida").first().click();
      await beto.page.waitForURL(/\/login/, { timeout: 15_000 });
      await beto.entrar(clienta);
      exigir(/cats=comida/.test(beto.ruta), `cayo en ${beto.ruta}`);
      const puesta = await beto.page.locator("#cat-comida").first().evaluate((e) => e.getAttribute("aria-pressed") ?? e.getAttribute("aria-checked") ?? e.getAttribute("aria-current"));
      const texto = await beto.textoVisible("main");
      exigir(/Tacos al pastor/.test(texto), `no ensena lo de comida: ${corto(texto, 300)}`);
      return `categoria marcada: ${puesta}`;
    });
  });

/* ---------- 2. La zona, con cuenta ---------- */

const laZona = () =>
  bloque("Elegir zona", async (abrir) => {
    const hojaDe = (t) => t.page.locator('[role="dialog"][aria-label="Cambiar ubicación"]');
    const botonDe = (t) => t.page.getByRole("button", { name: /^(Activar|Cambiar) ubicación/ }).first();
    const galleta = async (t, nombre) => decodeURIComponent((await t.ctx.cookies()).find((c) => c.name === nombre)?.value ?? "");

    const l = await abrir("Lupe, con cuenta y sin zona", { ubicacion: false });
    await l.ctx.addInitScript(contarGps);
    await paso("Inicio con cuenta y sin zona", l, async () => {
      await sesion(l, lupe);
      const pidio = await l.page.evaluate(() => window.__pidioLugar);
      await l.revisar("inicio-sin-zona");
      return `boton «${await botonDe(l).getAttribute("aria-label")}»; pide el lugar solo: ${pidio}`;
    });

    await paso("Negar el permiso de ubicacion", l, async () => {
      await l.tocarHasta(botonDe(l), hojaDe(l));
      await l.quieta();
      await arbol(l, "hoja de zona", '[role="dialog"]', 2_200);
      await l.revisar("hoja-de-zona");
      await hojaDe(l).getByRole("button", { name: /Usar mi ubicación actual/ }).click();
      await l.page.waitForTimeout(1_500);
      const texto = await l.textoVisible('[role="dialog"]');
      exigir(/denegad|permiso/i.test(texto), `no dice que paso: «${corto(texto, 300)}»`);
      return corto(/[^.]*(?:denegad|permiso)[^.]*/i.exec(texto)?.[0] ?? "", 160);
    });

    await paso("Buscar una zona que no existe", l, async () => {
      const campo = hojaDe(l).getByLabel("Buscar zona, colonia o dirección");
      await campo.fill("zzzz qqqq");
      await hojaDe(l).getByText("No encontramos lugares. Prueba con otra zona o dirección.").waitFor({ timeout: 12_000 });
    });

    await paso("Elegir la zona a mano y cambiar la distancia", l, async () => {
      const campo = hojaDe(l).getByLabel("Buscar zona, colonia o dirección");
      await campo.fill("parque");
      await hojaDe(l).getByRole("button", { name: /Parque de prueba/ }).first().click();
      await l.quieta();
      const puesta = await galleta(l, "vicino_location");
      exigir(/^19\.04/.test(puesta), `la zona guardada es «${puesta}»`);
      const radio = hojaDe(l).locator("select").first();
      const opciones = await radio.locator("option").allInnerTexts();
      await radio.selectOption("2000");
      await l.quieta();
      const distancia = await galleta(l, "vicino_radius");
      await l.revisar("hoja-de-zona-elegida");
      await hojaDe(l).getByRole("button", { name: "Listo" }).click();
      await hojaDe(l).waitFor({ state: "hidden" });
      await l.quieta();
      const dice = await botonDe(l).getAttribute("aria-label");
      exigir(/Parque de prueba|Centro/.test(dice ?? ""), `el inicio dice «${dice}»`);
      exigir(distancia === "2000", `la distancia guardada es «${distancia}»`);
      return `«${dice}»; distancias: ${opciones.join(", ")}`;
    });

    await paso("La zona sigue al recargar y sale en recientes", l, async () => {
      await l.page.reload();
      await l.quieta();
      const dice = await botonDe(l).getAttribute("aria-label");
      exigir(/Parque de prueba|Centro/.test(dice ?? ""), `al recargar dice «${dice}»`);
      const texto = await l.textoVisible("main");
      exigir(/Cerca de ti/i.test(texto), `no sale «Cerca de ti»: ${corto(texto, 260)}`);
      await l.tocarHasta(botonDe(l), hojaDe(l));
      await l.page.waitForTimeout(700);
      const hoja = await l.textoVisible('[role="dialog"]');
      await l.page.keyboard.press("Escape");
      exigir(/Parque de prueba/.test(hoja), `en recientes no sale: ${corto(hoja, 260)}`);
      return `«${dice}»`;
    });

    await paso("Quitar mi ubicacion: se borra con las recientes y no regresa al recargar", l, async () => {
      await l.ir("/");
      await l.tocarHasta(botonDe(l), hojaDe(l));
      await l.quieta();
      await hojaDe(l).getByRole("button", { name: /Quitar mi ubicación/ }).click();
      await hojaDe(l).waitFor({ state: "hidden" });
      await l.quieta();
      const quedo = async (cuando) => {
        exigir(!(await galleta(l, "vicino_location")) && !(await galleta(l, "vicino_radius")), `${cuando} sigue guardada la zona o la distancia`);
        const dice = await botonDe(l).getAttribute("aria-label");
        exigir(dice === "Activar ubicación", `${cuando} el boton dice «${dice}»`);
      };
      await quedo("al quitarla");
      await l.page.reload();
      await l.quieta();
      await quedo("al recargar");
      await l.tocarHasta(botonDe(l), hojaDe(l));
      await hojaDe(l).getByText("Aún no tienes ubicaciones guardadas.").waitFor();
      exigir(!(await hojaDe(l).getByRole("button", { name: /Quitar mi ubicación/ }).count()), "ya sin ubicacion sigue ofreciendo quitarla");
      await l.revisar("hoja-sin-ubicacion");
      await l.page.keyboard.press("Escape");
    });

    const m = await abrir("Memo, en otra ciudad", { ubicacion: false, gps: { latitude: 20.9674, longitude: -89.5926 } });
    await paso("Aceptar el permiso en una ciudad sin publicaciones", m, async () => {
      await sesion(m, lupe);
      await m.tocarHasta(botonDe(m), hojaDe(m));
      await hojaDe(m).getByRole("button", { name: /Usar mi ubicación actual/ }).click();
      await m.page.waitForTimeout(3_000);
      const puesta = await galleta(m, "vicino_location");
      if (await hojaDe(m).isVisible()) await hojaDe(m).getByRole("button", { name: "Listo" }).click();
      await m.quieta();
      exigir(/^20\.96/.test(puesta), `la zona guardada es «${puesta}»`);
      await m.revisar("inicio-sin-publicaciones-en-la-zona");
      await arbol(m, "inicio sin publicaciones cerca", "main", 2_600);
      return `«${await botonDe(m).getAttribute("aria-label")}»`;
    });

    await paso("Zona sin publicaciones: hay salida", m, async () => {
      const texto = await m.textoVisible("main");
      exigir(/No hay vendedores cerca de ti|Sin publicaciones en un radio/.test(texto), `no lo dice: «${corto(texto, 400)}»`);
      const salidas = await m.page.locator("main a:visible, main button:visible").evaluateAll((es) => es.map((e) => (e.innerText || e.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()).filter(Boolean));
      await m.ir("/buscar?q=taza");
      const buscar = await m.textoVisible("main");
      await m.revisar("buscar-sin-resultados-en-la-zona");
      return `salidas del inicio: ${[...new Set(salidas)].slice(-6).join(" / ")}; buscar «taza» desde ahi: «${corto(buscar, 260)}»`;
    });
  });

/* ---------- 3. Buscar ---------- */

async function buscar(t, q, mas = "") {
  await t.ir(`/buscar?q=${encodeURIComponent(q)}${mas}`);
  const texto = await t.textoVisible("main");
  const n = /([\d,.]+)\s+resultados?\b/i.exec(texto);
  return { n: n ? Number(n[1].replace(/\D/g, "")) : 0, titulos: await t.page.locator('a[id^="product-"] h3').allInnerTexts(), texto };
}

const laBusqueda = () =>
  bloque("Buscar", async (abrir) => {
    const t = await abrir("Mari, busca");
    await sesion(t, mari, "/buscar");
    const campo = () => t.page.locator('input[aria-label="Buscar en VICINO"]:visible').first();
    const abrirFiltros = async () => {
      await t.tocarHasta(t.page.locator('[data-testid="discovery-filters-trigger"]:visible').first(), t.page.getByRole("button", { name: "Cerrar filtros" }));
      return t.page.getByRole("dialog").last();
    };

    await paso("Buscar sin escribir nada", t, async () => {
      await arbol(t, "buscar", "body", 3_000);
      await t.revisar("buscar");
      const texto = await t.textoVisible("main");
      const n = Number(/([\d,.]+)\s+resultados/.exec(texto)?.[1]?.replace(/\D/g, "") ?? 0);
      exigir(n === CERCA, `dice ${n} y a menos de 10 km hay ${CERCA}`);
      return `${n} resultados`;
    });

    await paso("Buscar con mayusculas, acentos, espacios y emoji", t, async () => {
      const mal = [];
      for (const [q, espera] of [["taza", "Taza de barro"], ["TAZA", "Taza de barro"], ["  taza  ", "Taza de barro"], ["cafe", "Café de olla"], ["CAFÉ DE OLLA", "Café de olla"], ["soya 🕯️", "Velas de soya"], ["🕯️", "Velas de soya"]]) {
        const r = await buscar(t, q);
        if (!r.titulos.some((x) => x.startsWith(espera))) mal.push(`«${q}» da ${r.n}: ${r.titulos.slice(0, 3).join(", ") || corto(r.texto, 90)}`);
      }
      exigir(!mal.length, mal.join(" ;; "));
    });

    await paso("Buscar como escribe la gente", t, async () => {
      const mal = [];
      for (const [q, espera] of [["tazas", "Taza de barro"], ["taza barro", "Taza de barro"], ["tacos pastor", "Tacos al pastor"], ["cuarto buap", "Cuarto amueblado"], ["clases guitarra", "Clases de guitarra"], ["taza  de  barro", "Taza de barro"], ["cafe olla", "Café de olla"], ["tasa de barro", "Taza de barro"], ["gitarra", "Clases de guitarra"]]) {
        const r = await buscar(t, q);
        if (!r.titulos.some((x) => x.startsWith(espera))) mal.push(`«${q}» da ${r.n}`);
      }
      exigir(!mal.length, `no encuentra lo que si hay: ${mal.join(", ")}`);
    });

    await paso("Buscar signos raros", t, async () => {
      const dice = [];
      for (const q of ["%", "_", "'", "\\", "(", "<b>hola</b>", "a&b=c", "*"]) {
        const r = await buscar(t, q);
        exigir(!/Algo salió mal|No pudimos/i.test(r.texto), `«${q}» rompe la busqueda: ${corto(r.texto, 200)}`);
        exigir(r.n < CERCA, `«${q}» devuelve todo (${r.n})`);
        dice.push(`${q}=${r.n}`);
      }
      return dice.join(" ");
    });

    await paso("Buscar un texto larguisimo", t, async () => {
      const largo = "zapatosdepielparafiestadegraduacion".repeat(12);
      const r = await buscar(t, largo);
      const informe = await t.revisar("buscar-texto-largo");
      exigir(informe.sobra <= 0, `la pantalla se sale ${informe.sobra}px: ${informe.culpables.join(" | ")}`);
      return corto(r.texto, 200);
    });

    await paso("Buscar algo que no hay", t, async () => {
      const r = await buscar(t, "monociclo eléctrico");
      await t.revisar("buscar-sin-resultados");
      await arbol(t, "sin resultados", "main", 2_200);
      exigir(/No encontramos publicaciones de/.test(r.texto), `dice «${corto(r.texto, 260)}»`);
      return corto(r.texto, 320);
    });

    await paso("Sin resultados: «Pedirlo» lleva lo que escribio", t, async () => {
      await t.page.getByRole("link", { name: "Pedirlo", exact: true }).click();
      await t.page.waitForURL(/feed=solicitudes/, { timeout: 15_000 });
      await t.quieta();
      await t.revisar("pedir-lo-que-no-hay");
      const escrito = await t.page.locator("input:visible, textarea:visible").evaluateAll((es) => es.map((e) => e.value).filter(Boolean));
      await arbol(t, "pedirlo", "body", 2_400);
      exigir(escrito.some((x) => /monociclo eléctrico/.test(x)), `hay que volver a escribirlo; los campos traen ${JSON.stringify(escrito)}`);
      await t.page.goBack();
      await t.quieta();
      return `el campo trae «${escrito[0]}»; «atras» regresa a ${t.ruta}`;
    });

    await paso("Despues de buscar, el campo suelta el teclado y vuelve a sugerir", t, async () => {
      await t.ir("/buscar");
      const lista = async () => corto(await t.page.locator('form[role="search"]').first().innerText(), 90);
      await campo().click();
      await campo().pressSequentially("taza", { delay: 60 });
      await campo().press("Enter");
      await t.page.waitForURL(/q=taza/, { timeout: 15_000 });
      await t.quieta();
      const conFoco = await campo().evaluate((e) => document.activeElement === e);
      await campo().click();
      await t.page.waitForTimeout(900);
      const alTocar = await lista();
      await campo().press("ControlOrMeta+a");
      await campo().pressSequentially("cafe", { delay: 60 });
      await t.page.waitForTimeout(1_500);
      const alEscribir = await lista();
      await campo().evaluate((e) => e.blur());
      await t.page.waitForTimeout(500);
      await campo().click();
      await t.page.waitForTimeout(1_500);
      const alVolver = await lista();
      await t.page.keyboard.press("Escape");
      const dice = `tras buscar el campo ${conFoco ? "sigue activo" : "queda suelto"}; al tocarlo otra vez «${alTocar}»; al escribir «cafe» «${alEscribir}»; si sale del campo y vuelve «${alVolver}»`;
      exigir(!conFoco && alEscribir, dice);
      return dice;
    });

    await paso("Buscar una tienda por su nombre", t, async () => {
      const r = await buscar(t, "barro y maiz");
      exigir(/Usuarios encontrados/i.test(r.texto), `no sale la tienda: «${corto(r.texto, 260)}»`);
      await t.revisar("buscar-tienda");
      await t.page.locator(`main a[href="/vendedor/${rosa.id}"]`).first().click();
      await t.page.waitForURL(/\/vendedor\//);
      await t.quieta();
      await t.page.goBack();
      await t.quieta();
      const otra = await t.textoVisible("main");
      exigir(/Usuarios encontrados/i.test(otra), "al regresar se perdio la busqueda");
      return `${r.n} publicaciones y la tienda`;
    });

    await paso("Buscar a alguien por su ID de usuario", t, async () => {
      const id = `rosabarro${SUF}`.toLowerCase();
      const da = [];
      for (const ruta of [`/buscar?q=${id}`, `/buscar?q=%40${id}`, `/buscar/usuarios?q=${id}`, `/buscar/usuarios?q=%40${id}`]) {
        await t.ir(ruta);
        da.push([decodeURIComponent(ruta), await t.page.locator(`main a[href="/vendedor/${rosa.id}"]`).count(), corto(await t.textoVisible("main"), 110)]);
      }
      exigir(da.some(([, n]) => n), `al elegir el ID se lee «Así podrán encontrarte tus vecinos en VICINO», y ${da.map(([ruta, , dice]) => `${ruta} dice «${dice}»`).join(" ;; ")}`);
      return da.map(([ruta, n]) => `${ruta}: ${n}`).join("; ");
    });

    await paso("Buscar escribiendo, sugerencias y recientes", t, async () => {
      await t.ir("/");
      await t.page.locator("#nav-buscar:visible").first().click();
      await t.page.waitForURL(/\/buscar/);
      await t.quieta();
      await campo().click();
      await campo().pressSequentially("taz", { delay: 90 });
      await t.page.waitForTimeout(1_200);
      const sugerencias = corto(await t.page.locator('form[role="search"]').first().innerText(), 200);
      await campo().pressSequentially("a", { delay: 90 });
      await campo().press("Enter");
      await t.page.waitForURL(/q=taza/, { timeout: 15_000 });
      await t.quieta();
      exigir(/Taza de barro/.test(await t.textoVisible("main")), "no salio la taza");
      await campo().fill("");
      await campo().press("Enter");
      await t.quieta();
      const vacia = t.ruta;
      await campo().click();
      await t.page.waitForTimeout(700);
      const recientes = corto(await t.page.locator('form[role="search"]').first().innerText(), 200);
      await t.page.keyboard.press("Escape");
      return `sugerencias: «${sugerencias}»; vaciar y buscar lleva a ${vacia}; recientes: «${recientes}»`;
    });

    await paso("Borrar el historial de busqueda: una y todas", t, async () => {
      const guardadas = () => t.page.evaluate(() => JSON.parse(localStorage.getItem("vicino:search-history") ?? "[]").map((e) => e.query));
      const lista = t.page.locator('form[role="search"]:visible').first();
      const titulo = lista.getByText("Búsquedas recientes");
      await t.ir("/buscar");
      for (const q of ["velas", "guitarra"]) {
        await campo().fill(q);
        await campo().press("Enter");
        await t.page.waitForURL((u) => u.searchParams.get("q") === q, { timeout: 15_000 });
        await t.quieta();
      }
      await t.ir("/buscar");
      await t.tocarHasta(campo(), titulo);
      const antes = await guardadas();
      exigir(antes[0] === "guitarra" && antes[1] === "velas", `guardo ${JSON.stringify(antes)}`);
      await t.revisar("busquedas-recientes", { completa: false });
      await t.tocarHasta(campo(), titulo);
      await lista.getByRole("button", { name: 'Eliminar "velas" del historial' }).click();
      await lista.getByRole("button", { name: 'Eliminar "velas" del historial' }).waitFor({ state: "hidden" });
      const una = await guardadas();
      exigir(JSON.stringify(una) === JSON.stringify(antes.filter((q) => q !== "velas")), `al quitar una quedo ${JSON.stringify(una)}`);
      exigir(await titulo.isVisible(), "al quitar una se cerro la lista con las demas");
      await lista.getByRole("button", { name: "Borrar todo" }).click();
      await titulo.waitFor({ state: "hidden" });
      await t.page.reload();
      await t.quieta();
      await campo().click();
      await t.page.waitForTimeout(700);
      exigir(!(await guardadas()).length && !(await titulo.isVisible()), "al recargar regresaron las busquedas borradas");
      return `habia ${antes.length}`;
    });

    await paso("Filtros: categoria, precio y orden", t, async () => {
      await t.ir("/buscar");
      const hoja = await abrirFiltros();
      await t.quieta();
      await arbol(t, "filtros", '[role="dialog"]', 3_200);
      await t.revisar("filtros");
      await hoja.locator('[data-categoria-slug="hogar"]').first().click();
      await hoja.getByLabel("Precio mínimo").fill("100");
      await hoja.getByLabel("Precio máximo").fill("200");
      await hoja.locator("select").last().selectOption("price_desc");
      await hoja.getByRole("button", { name: "Aplicar" }).click();
      await t.page.waitForURL(/category=hogar/, { timeout: 15_000 });
      await t.quieta();
      const titulos = await t.page.locator('a[id^="product-"] h3').allInnerTexts();
      const debe = filas("select titulo from public.products_services where estatus = 'disponible' and categoria = 'hogar' and precio between 100 and 200 order by precio desc").map((f) => f.titulo);
      exigir(JSON.stringify(titulos) === JSON.stringify(debe), `salieron ${JSON.stringify(titulos)} y debian salir ${JSON.stringify(debe)}`);
      const boton = corto(await t.page.locator('[data-testid="discovery-filters-trigger"]:visible').first().innerText(), 40);
      return `${rutaCorta(t.page.url())}${new URL(t.page.url()).search}; boton «${boton}»`;
    });

    await paso("Filtros: los pone la direccion, se ven al abrir y se quitan", t, async () => {
      const hoja = await abrirFiltros();
      const minimo = await hoja.getByLabel("Precio mínimo").inputValue();
      const marcada = await hoja.locator('[data-categoria-slug="hogar"]').first().evaluate((e) => e.getAttribute("aria-pressed") ?? e.getAttribute("aria-checked"));
      exigir(minimo === "100", `al abrir otra vez el minimo dice «${minimo}»`);
      await hoja.getByRole("button", { name: "Limpiar" }).click();
      await hoja.getByRole("button", { name: "Aplicar" }).click();
      await t.page.waitForURL((u) => !u.searchParams.has("category"), { timeout: 15_000 });
      await t.quieta();
      const texto = await t.textoVisible("main");
      const n = Number(/([\d,.]+)\s+resultados/.exec(texto)?.[1]?.replace(/\D/g, "") ?? 0);
      exigir(n === CERCA, `sin filtros quedan ${n} de ${CERCA}`);
      return `hogar marcada: ${marcada}`;
    });

    await paso("Filtros: minimo mayor que maximo", t, async () => {
      const hoja = await abrirFiltros();
      await hoja.getByLabel("Precio mínimo").fill("500");
      await hoja.getByLabel("Precio máximo").fill("100");
      await hoja.getByText(/Revisa los precios/).waitFor();
      exigir(await hoja.getByRole("button", { name: "Aplicar" }).isDisabled(), "deja aplicar un rango al reves");
      await hoja.getByRole("button", { name: "Cancelar" }).click();
      await t.page.getByRole("button", { name: "Cerrar filtros" }).waitFor({ state: "hidden" });
    });

    await paso("Filtrar por distancia", t, async () => {
      const zona = () => t.page.locator('[role="dialog"][aria-label="Cambiar ubicación"]');
      const titulos = async () => (await t.page.locator('a[id^="product-"] h3').allInnerTexts()).join(", ");
      const conDistancia = async (metros) => {
        const hoja = await abrirFiltros();
        await hoja.getByRole("button", { name: "Cambiar ubicación" }).click();
        await zona().waitFor();
        await zona().locator("select").first().selectOption(metros);
        await t.page.waitForTimeout(700);
        await zona().getByRole("button", { name: "Listo" }).click();
        await zona().waitFor({ state: "hidden" });
        const dice = corto(await t.page.getByRole("region", { name: "Ubicación de búsqueda" }).innerText().catch(() => "sin hoja de filtros"), 90);
        const aplicar = t.page.getByRole("button", { name: "Aplicar", exact: true });
        if (await aplicar.isVisible().catch(() => false)) await aplicar.click();
        await t.quieta();
        await t.page.waitForTimeout(1_200);
        return dice;
      };
      const r = await buscar(t, "escritorio");
      const diez = r.titulos.join(", ");
      const mal = [];
      if (diez !== ESCRITORIOS.slice(0, 3).join(", ")) mal.push(`a 10 km salen: ${diez}`);
      const dijo = await conDistancia("2000");
      const dos = await titulos();
      if (dos !== ESCRITORIOS[0]) mal.push(`a 2 km salen: ${dos}`);
      await conDistancia("50000");
      const cincuenta = await titulos();
      if (cincuenta !== ESCRITORIOS.join(", ")) mal.push(`a 50 km salen: ${cincuenta}`);
      const quedo = new URL(t.page.url()).searchParams.get("q");
      await conDistancia("10000");
      exigir(!mal.length, `${mal.join(" ;; ")} (sembrados de cerca a lejos: ${ESCRITORIOS.join(", ")})`);
      exigir(quedo === "escritorio", "al cambiar la distancia se perdio lo buscado");
      return `los filtros dicen «${dijo}»; 2 km: ${dos}; 10 km: ${diez}; 50 km: ${cincuenta}`;
    });

    await paso("Filtros sin resultados: quitarlos", t, async () => {
      const r = await buscar(t, "taza", "&price_min=5000");
      exigir(r.n === 0, `salieron ${r.n}`);
      await t.page.getByRole("link", { name: "Quitar filtros" }).click();
      await t.page.waitForURL((u) => !u.searchParams.has("price_min"), { timeout: 15_000 });
      await t.quieta();
      const texto = await t.textoVisible("main");
      exigir(/Taza de barro/.test(texto), `al quitarlos no sale la taza: ${corto(texto, 200)}`);
      exigir(new URL(t.page.url()).searchParams.get("q") === "taza", "se perdio lo escrito");
    });

    await paso("Pasar a la pagina 2: empieza por el principio", t, async () => {
      await buscar(t, "bulto");
      const sigue = t.page.getByRole("link", { name: "Siguiente" });
      await sigue.scrollIntoViewIfNeeded();
      const alTocar = await altura(t);
      await sigue.click();
      await t.page.waitForURL(/page=2/, { timeout: 15_000 });
      const lugares = [];
      for (const ms of [300, 1_200, 2_500]) {
        await t.page.waitForTimeout(ms);
        lugares.push(await altura(t));
      }
      const mide = await t.page.evaluate(() => {
        const tarjetas = [...document.querySelectorAll('main a[id^="product-"]')];
        const primera = tarjetas.findIndex((e) => e.getBoundingClientRect().bottom > 80);
        return { arriba: Math.round(tarjetas[0]?.getBoundingClientRect().top ?? -9999), primera: primera + 1, cuantas: tarjetas.length, alto: document.documentElement.scrollHeight };
      });
      const dice = `toco «Siguiente» en ${alTocar}px; la pagina 2 queda en ${lugares.join(", ")}px de ${mide.alto}px; lo primero que se ve es el resultado ${mide.primera} de ${mide.cuantas}`;
      exigir(mide.primera === 1, dice);
      return dice;
    });

    await paso("Pagina 2, abrir una ficha y regresar con atras", t, async () => {
      await buscar(t, "bulto");
      await t.page.getByRole("link", { name: "Siguiente" }).click();
      await t.page.waitForURL(/page=2/, { timeout: 15_000 });
      await t.quieta();
      const arriba = await altura(t);
      await t.page.evaluate(() => window.scrollTo({ top: 900, behavior: "instant" }));
      await t.page.waitForTimeout(500);
      const antes = await altura(t);
      const cual = await tocarTarjeta(t);
      await t.page.waitForURL((u) => u.pathname === cual, { timeout: 20_000 });
      await t.quieta();
      await t.page.goBack();
      await t.page.waitForURL(/page=2/, { timeout: 15_000 });
      await t.quieta();
      await t.page.waitForTimeout(700);
      const despues = await altura(t);
      exigir(Math.abs(despues - antes) < 200, `estaba en ${antes}px y volvio a ${despues}px`);
      return `la pagina 2 abre en ${arriba}px; ${antes}px y ${despues}px`;
    });

    await paso("Pagina 2, abrir una ficha y regresar con su boton", t, async () => {
      const antes = await altura(t);
      const cual = await tocarTarjeta(t);
      await t.page.waitForURL((u) => u.pathname === cual, { timeout: 20_000 });
      await t.quieta();
      await t.page.getByRole("button", { name: "Volver" }).or(t.page.getByRole("link", { name: "Volver" })).first().click();
      await t.page.waitForURL(/\/buscar/, { timeout: 15_000 });
      await t.quieta();
      await t.page.waitForTimeout(700);
      const despues = await altura(t);
      exigir(/page=2/.test(t.ruta) && /q=bulto/.test(t.ruta), `regreso a ${t.ruta}`);
      exigir(Math.abs(despues - antes) < 200, `estaba en ${antes}px y volvio a ${despues}px`);
    });

    await paso("Una pagina que ya no existe", t, async () => {
      const r = await buscar(t, "bulto", "&page=99");
      exigir(/Ya no hay más resultados/.test(r.texto), `dice «${corto(r.texto, 260)}»`);
      return corto(r.texto, 200);
    });
  });

/* ---------- 4. Fichas, tienda y enlaces ---------- */

/** Mapa y rankings con cuenta. El mapa es el falso: los toques en un punto y el fin del acercamiento se avisan a mano. */
const mapaYRankings = () =>
  bloque("Mapa y rankings", async (abrir) => {
    const t = await abrir("Mari, en el mapa");
    await sesion(t, mari, "/mapa");
    const estado = t.page.locator('[role="status"]').filter({ hasText: /\d+ publicaciones · \d+ vendedores/ }).first();
    const cuantas = async () => {
      await estado.waitFor();
      return Number(/(\d+) publicaciones/.exec(await estado.innerText())[1]);
    };
    /** Espera a que la cuenta de arriba cumpla y ya no diga «Actualizando». */
    const hastaQue = async (cumple, que) => {
      let dice = "";
      for (let i = 0; i < 80; i++) {
        dice = await estado.innerText({ timeout: 1_000 }).catch(() => dice);
        const n = Number(/(\d+) publicaciones/.exec(dice)?.[1] ?? NaN);
        if (!/Actualizando/.test(dice) && cumple(n)) return n;
        await t.page.waitForTimeout(250);
      }
      throw new Error(`${que}: la cuenta dice «${corto(dice)}»`);
    };
    const hoja = t.page.getByRole("dialog", { name: /^Publicaci(ón|ones) en est[ae]/ });
    const cerrarHoja = async () => {
      await hoja.getByRole("button", { name: "Cerrar publicaciones" }).click();
      await hoja.waitFor({ state: "hidden" });
    };
    const region = () => t.page.evaluate(() => {
      const { center, span } = window.__mk.mapa().region;
      return { lat: center.latitude, lng: center.longitude, alto: span.latitudeDelta, ancho: span.longitudeDelta };
    });

    await paso("Mapa: buscar, limpiar y pasar a la busqueda", t, async () => {
      const todas = await hastaQue((n) => n > 1, "al abrir no hay publicaciones");
      await t.revisar("mapa", { completa: false });
      const campo = t.page.getByPlaceholder("Busca comida, clases, regalos…");
      await campo.fill("taza de barro");
      const pocas = await hastaQue((n) => n > 0 && n < todas, "al buscar no cambio");
      exigir(new URL(t.page.url()).searchParams.get("q") === "taza de barro", `la direccion quedo en ${t.ruta}`);
      const enlace = await t.page.getByRole("link", { name: "Ver búsqueda" }).getAttribute("href");
      exigir(new URL(enlace, BASE).searchParams.get("q") === "taza de barro", `«Ver búsqueda» lleva a ${enlace}`);
      await campo.fill("zzzzqqqq");
      await t.page.getByText("Aún no hay publicaciones aquí. Mueve el mapa o prueba otros filtros.").waitFor();
      await t.page.getByRole("button", { name: "Limpiar búsqueda" }).click();
      await hastaQue((n) => n === todas, `al limpiar no regresaron las ${todas}`);
      exigir(!new URL(t.page.url()).searchParams.has("q"), `al limpiar la direccion quedo en ${t.ruta}`);
      return `${todas} en la zona, ${pocas} con «taza de barro»`;
    });

    await paso("Mapa: tocar un punto abre su lista, y «Ver más» trae otras", t, async () => {
      const titulo = await t.page.evaluate(() => {
        const cuantasDice = (a) => Number(/· (\d+) publicaci/.exec(a.title ?? "")?.[1] ?? 0);
        const punto = [...window.__mk.mapa().annotations].sort((a, b) => cuantasDice(b) - cuantasDice(a))[0];
        if (!punto) return "";
        punto._emitir("select");
        return punto.title;
      });
      exigir(titulo, "el mapa no tiene puntos");
      await hoja.waitFor();
      const ligas = () => hoja.locator("article > a:first-child").evaluateAll((es) => es.map((e) => e.getAttribute("href")));
      await hoja.locator("article").first().waitFor();
      const antes = await ligas();
      await t.revisar("mapa-lista-de-un-punto", { completa: false });
      const mas = hoja.getByRole("button", { name: "Ver más publicaciones" });
      exigir(await mas.count(), `con «${titulo}» y ${antes.length} a la vista no hay «Ver más»`);
      await mas.click();
      let despues = antes;
      for (let i = 0; i < 60 && despues.length <= antes.length; i++) {
        await t.page.waitForTimeout(250);
        despues = await ligas();
      }
      exigir(despues.length > antes.length, `«Ver más» no trajo nada: siguen ${antes.length}`);
      exigir(new Set(despues).size === despues.length, "«Ver más» repitio publicaciones");
      exigir(antes.every((h, i) => despues[i] === h), "«Ver más» movio las que ya estaban");
      await cerrarHoja();
      return `«${titulo}»: ${antes.length} y luego ${despues.length}`;
    });

    await paso("Mapa: «Ver zonas», elegir una y «Ver área»", t, async () => {
      const todas = await cuantas();
      const zonas = t.page.getByRole("region", { name: "Zonas del mapa" });
      await t.page.getByRole("button", { name: /^Ver zonas/ }).click();
      await t.page.getByRole("button", { name: /^Ocultar zonas/ }).waitFor();
      const primera = zonas.getByRole("button", { name: /^Zona 1 · / });
      const dice = await primera.innerText();
      const zonasAntes = await zonas.getByRole("button", { name: /^Zona \d+ · / }).count();
      await t.revisar("mapa-zonas", { completa: false });
      await primera.click();
      await hoja.locator("article").first().waitFor();
      await cerrarHoja();
      const antes = await region();
      await zonas.getByRole("button", { name: "Ver área de la zona 1", exact: true }).click();
      let ahora = antes;
      for (let i = 0; i < 20 && ahora.alto >= antes.alto; i++) {
        await t.page.waitForTimeout(150);
        ahora = await region();
      }
      exigir(ahora.alto < antes.alto && ahora.ancho < antes.ancho, `no se acerco: ${JSON.stringify([antes, ahora])}`);
      // El mapa de verdad avisa al terminar de moverse; el falso no.
      await t.page.evaluate(() => { for (const f of window.__mk.mapa()._ev["region-change-end"] ?? []) f({}); });
      // La cuenta de arriba es de toda la zona cubierta y no cambia al acercarse; lo que cambia son las zonas a la vista.
      const cuantasZonas = async () => Number(/\((\d+)\)/.exec(await t.page.getByRole("button", { name: /^Ocultar zonas/ }).innerText())?.[1] ?? 0);
      let dentro = zonasAntes;
      for (let i = 0; i < 40 && !(dentro > 0 && dentro !== zonasAntes); i++) {
        await t.page.waitForTimeout(250);
        dentro = await cuantasZonas();
      }
      exigir(dentro > 0 && dentro !== zonasAntes, `al acercarse siguen ${dentro} zonas`);
      exigir((await cuantas()) === todas, `al acercarse la cuenta de la zona paso de ${todas} a ${await cuantas()}`);
      await t.page.getByRole("button", { name: /^Ocultar zonas/ }).click();
      await t.page.getByRole("button", { name: /^Ver zonas/ }).waitFor();
      return `«${corto(dice)}»; de ${zonasAntes} zonas a ${dentro} al acercarse`;
    });

    const mesDe = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit" }).format(d).slice(0, 7);
    const este = mesDe(new Date());
    const [anio, mes] = este.split("-").map(Number);
    const pasado = mes === 1 ? `${anio - 1}-12` : `${anio}-${String(mes - 1).padStart(2, "0")}`;
    const nombreDe = (p) => {
      const x = new Intl.DateTimeFormat("es-MX", { month: "long", year: "numeric" }).format(new Date(`${p}-01T12:00:00`));
      return x.charAt(0).toUpperCase() + x.slice(1);
    };
    const main = t.page.locator("main").last();
    const elegida = (nombre) => t.page.getByRole("heading", { level: 2, name: nombre, exact: true });
    const nombres = {};

    await paso("Rankings: cambiar de categoria", t, async () => {
      psql(`
        insert into public.seller_rankings (seller_id, category_id, period, composite_score, ventas_count)
        select x.quien::uuid, c.id, x.mes, x.puntos, 3 from (values
          (${lit(rosa.id)}, 'hogar', ${lit(este)}, 91), (${lit(bulto.id)}, 'ropa', ${lit(este)}, 72),
          (${lit(rosa.id)}, 'hogar', ${lit(pasado)}, 43), (${lit(bulto.id)}, 'ropa', ${lit(pasado)}, 54)
        ) as x(quien, cat, mes, puntos) join public.categories c on c.slug = x.cat;`);
      for (const c of filas("select id, slug, nombre from public.categories where slug in ('hogar', 'ropa')")) nombres[c.slug] = c;
      await t.ir("/rankings");
      const categorias = t.page.getByRole("navigation", { name: "Categorías" });
      const vistos = [];
      for (const [slug, sale, noSale, puntos] of [["ropa", bulto, rosa, 72], ["hogar", rosa, bulto, 91]]) {
        await categorias.getByRole("button", { name: nombres[slug].nombre, exact: true }).click();
        await t.page.waitForURL((u) => u.searchParams.get("category") === nombres[slug].id, { timeout: 15_000 });
        await elegida(nombres[slug].nombre).waitFor();
        await t.quieta();
        exigir((await main.locator(`a[href="/vendedor/${sale.id}"]`).innerText()).includes(String(puntos)), `en ${slug} no salen sus ${puntos} puntos`);
        exigir(!(await main.locator(`a[href="/vendedor/${noSale.id}"]`).count()), `en ${slug} sale quien no vende ahi`);
        vistos.push(nombres[slug].nombre);
      }
      await t.revisar("rankings-categoria");
      return vistos.join(" y ");
    });

    await paso("Rankings: cambiar de mes sin perder la categoria", t, async () => {
      await t.page.getByRole("button", { name: nombreDe(este), exact: true }).click();
      await t.page.getByRole("button", { name: nombreDe(pasado), exact: true }).click();
      await t.page.waitForURL((u) => u.searchParams.get("period") === pasado, { timeout: 15_000 });
      await t.page.getByRole("button", { name: nombreDe(pasado), exact: true }).first().waitFor();
      await elegida(nombres.hogar.nombre).waitFor();
      await t.quieta();
      const suya = main.locator(`a[href="/vendedor/${rosa.id}"]`);
      exigir((await suya.innerText()).includes("43"), `en ${pasado} dice «${corto(await suya.innerText())}»`);
      exigir(new URL(t.page.url()).searchParams.get("category") === nombres.hogar.id, "al cambiar de mes se perdio la categoria");
      await t.revisar("rankings-mes-pasado");
      await t.page.goBack();
      await t.page.waitForURL((u) => u.searchParams.get("period") !== pasado, { timeout: 15_000 });
      await t.page.getByRole("button", { name: nombreDe(este), exact: true }).first().waitFor();
      return `${nombreDe(este)} y ${nombreDe(pasado)}`;
    });
  });

const fichasYTienda = () =>
  bloque("Fichas y tienda", async (abrir) => {
    const t = await abrir("Mari, mira fichas");
    await sesion(t, mari);

    for (const [cual, precio] of [["taza", /\$180/], ["tacos", /\$25\s*por pieza/], ["clases", /\$250\s*por hora/], ["cuarto", /\$3,500\s*por mes/], ["pastel", /Cotización|Consultar|a consultar/i], ["velas", /\$90/]]) {
      await paso(`Ficha: ${P[cual].titulo.replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ")}`, t, async () => {
        await t.ir(fichaDe(P[cual]));
        const texto = await t.textoVisible("main");
        await t.revisar(`ficha-${cual}`);
        if (["taza", "clases", "pastel"].includes(cual)) await arbol(t, `ficha ${cual}`, "main", 3_600);
        exigir(texto.includes(P[cual].titulo), `no ensena el titulo: ${corto(texto, 200)}`);
        exigir(precio.test(texto), `el precio no sale como ${precio}: ${corto(texto, 400)}`);
        return corto(await t.page.title(), 90);
      });
    }

    await paso("Ficha: dice que la ubicacion es aproximada", t, async () => {
      await t.ir(fichaDe(P.taza));
      const texto = await t.textoVisible("main");
      exigir(/aproximad/i.test(texto), corto(texto, 300));
      exigir(!texto.includes(String(PUEBLA.lat)), "ensena las coordenadas");
    });

    await paso("Ficha: pasar las fotos", t, async () => {
      const cuantas = await t.page.locator('img[alt*="Taza de barro"]:visible').count();
      const puntos = await t.page.getByRole("button", { name: /foto|imagen/i }).evaluateAll((es) => es.map((e) => e.getAttribute("aria-label") || e.innerText));
      const rotas = await t.page.evaluate(() => [...document.images].filter((i) => i.complete && !i.naturalWidth && i.getBoundingClientRect().width > 1).map((i) => i.alt));
      exigir(!rotas.length, `fotos rotas: ${rotas.join(", ")}`);
      return `${cuantas} fotos a la vista; controles: ${puntos.slice(0, 6).join(", ")}`;
    });

    await paso("Ficha: compartir", t, async () => {
      await t.page.getByRole("button", { name: /M[aá]s opciones/ }).locator("visible=true").first().click();
      const compartir = t.page.getByRole("button", { name: /Compartir/ }).locator("visible=true").first();
      await compartir.waitFor();
      await t.revisar("ficha-opciones", { completa: false });
      await compartir.click();
      const dijo = await t.aviso(/Enlace copiado|No se pudo copiar/, 10_000);
      const copiado = MOTOR === "chrome" ? await t.page.evaluate(() => navigator.clipboard.readText()) : "";
      if (copiado) exigir(copiado.endsWith(fichaDe(P.taza)), `copio ${rutaCorta(copiado)}`);
      return `${dijo} ${copiado ? rutaCorta(copiado) : ""}`;
    });
    await t.page.keyboard.press("Escape").catch(() => {});

    for (const [nombre, ruta, sigueAhi] of [["en pausa", fichaDe(P.pausada), true], ["agotada", fichaDe(P.agotada), true], ["eliminada", fichaDe(P.eliminada), false], ["que no existe", "/hogar/esto-nunca-existio-000000", false]]) {
      await paso(`Ficha ${nombre}`, t, async () => {
        await t.ir(ruta);
        const texto = await t.textoVisible("body");
        await t.revisar(`ficha-${nombre.replace(/ /g, "-")}`);
        const salidas = await salidasDe(t);
        exigir(salidas.length > 0, "no hay ningun boton para salir de ahi");
        if (sigueAhi) exigir(!/no existe o fue movida/i.test(texto), `la publicacion sigue ahi y dice «${corto(texto, 160)}»; salidas: ${salidas.slice(0, 6).join(" / ")}`);
        return `«${corto(texto, 260)}» · salidas: ${salidas.slice(0, 6).join(" / ")}`;
      });
    }

    await paso("Textos largos: ficha, tienda y busqueda", t, async () => {
      const mal = [];
      for (const [ruta, nombre] of [[fichaDe(P.larga), "ficha-larga"], [`/vendedor/${larga.id}`, "tienda-larga"], ["/buscar?q=sala%20esquinera", "buscar-larga"]]) {
        await t.ir(ruta);
        const informe = await t.revisar(nombre);
        if (informe.sobra > 0) mal.push(`${nombre} se sale ${informe.sobra}px: ${informe.culpables.join(" | ")}`);
        if (informe.fuera.length) mal.push(`${nombre} deja fuera de la pantalla ${informe.fuera.slice(0, 6).join(" | ")}`);
        if (informe.tapados.length) mal.push(`${nombre} tapa ${informe.tapados.slice(0, 3).join(" | ")}`);
      }
      exigir(!mal.length, mal.join(" ;; "));
    });

    await paso("Tienda publica", t, async () => {
      await t.ir(`/vendedor/${rosa.id}`);
      await arbol(t, "tienda", "main", 4_000);
      await t.revisar("tienda");
      const texto = await t.textoVisible("main");
      exigir(texto.includes(`Barro y Maíz ${SUF}`), corto(texto, 200));
      const seguidoresDice = /(\d+)\s*Seguidores|Seguidores\s*(\d+)/i.exec(texto);
      exigir((seguidoresDice?.[1] ?? seguidoresDice?.[2]) === "12", `seguidores: ${seguidoresDice?.[0] ?? corto(texto, 300)}`);
      const casillas = await t.page.locator('a[data-interaccion="tienda_abrir_ficha"]').count();
      const suyas = una(`select count(*)::int n from public.products_services where creador_id = ${lit(rosa.id)} and estatus = 'disponible'`).n;
      exigir(casillas === suyas, `ensena ${casillas} publicaciones y tiene ${suyas} disponibles`);
      return corto(texto, 260);
    });

    await paso("Tienda: se sabe que vende y a cuanto", t, async () => {
      const casillas = await t.page.locator('a[data-interaccion="tienda_abrir_ficha"]').evaluateAll((es) =>
        es.map((e) => {
          const visto = [...e.querySelectorAll("*")].filter((x) => x.childElementCount === 0 && x.innerText?.trim() && x.checkVisibility({ opacityProperty: true })).map((x) => x.innerText.trim());
          return { visto: visto.join(" "), dice: e.getAttribute("aria-label") || [...e.querySelectorAll("img")].map((i) => i.alt).join(" ") };
        }),
      );
      const mudas = casillas.filter((c) => !/[\p{L}\d]/u.test(c.visto));
      exigir(!mudas.length, `${mudas.length} de ${casillas.length} publicaciones no dicen ni nombre ni precio; se ve: ${JSON.stringify(casillas)}`);
    });

    await paso("Tienda: resenas", t, async () => {
      const pestana = t.page.getByRole("button", { name: /Reseñas/ }).first();
      const dice = await pestana.innerText();
      await pestana.click();
      await t.quieta();
      const texto = await t.textoVisible("main");
      await t.revisar("tienda-resenas");
      exigir(/Muy bonitas tazas/.test(texto) && /tardó un poco/.test(texto), `no salen las dos: ${corto(texto, 400)}`);
      return dice.trim();
    });

    await paso("Tienda: seguir y dejar de seguir", t, async () => {
      const seguir = t.page.locator('[data-interaccion="tienda_seguir"]:visible').first();
      await seguir.dblclick();
      await t.quieta();
      await t.page.waitForTimeout(800);
      const boton = (await seguir.innerText()).trim();
      const sigue = !!una(`select 1 si from public.store_follows where follower_id = ${lit(mari.id)} and store_id = ${lit(rosa.id)}`);
      exigir(/^Siguiendo/.test(boton) === sigue, `el boton dice «${boton}» y en la base ${sigue ? "si" : "no"} la sigue`);
      return `doble toque: «${boton}», en la base ${sigue ? "la sigue" : "no la sigue"}`;
    });

    await paso("Tienda que no existe", t, async () => {
      await t.ir("/vendedor/00000000-0000-4000-8000-000000000000");
      await t.revisar("tienda-que-no-existe");
      return corto(await t.textoVisible("body"), 200);
    });

    await paso("Tarjeta al compartir el inicio", null, async () => {
      const o = await tarjetaDe("/");
      exigir(o.estado === 200 && o.ogTitulo && o.ogDescripcion && o.ogImagen, decirTarjeta(o));
      const imagen = await fetch(o.ogImagen);
      exigir(imagen.ok && /^image\//.test(imagen.headers.get("content-type") ?? ""), `la imagen contesta ${imagen.status}`);
      return decirTarjeta(o);
    });

    await paso("Tarjeta al compartir una publicacion", null, async () => {
      const con = await tarjetaDe(fichaDe(P.taza), await galletas(t));
      console.log(`      con sesion: ${decirTarjeta(con)} · canonica ${con.canonica}`);
      const o = await tarjetaDe(fichaDe(P.taza));
      exigir(o.ogTitulo.includes("Taza") || o.titulo.includes("Taza"), `quien recibe el enlace ve ${decirTarjeta(o)}`);
      return decirTarjeta(o);
    });

    await paso("Tarjeta al compartir una tienda", null, async () => {
      const con = await tarjetaDe(`/vendedor/${rosa.id}`, await galletas(t));
      console.log(`      con sesion: ${decirTarjeta(con)}`);
      const o = await tarjetaDe(`/vendedor/${rosa.id}`);
      exigir(/Barro/.test(o.ogTitulo + o.titulo), `quien recibe el enlace ve ${decirTarjeta(o)}`);
      return decirTarjeta(o);
    });
  });

/* ---------- 5. Lo que pide cuenta ---------- */

const loQuePideCuenta = () =>
  bloque("Lo que pide cuenta", async (abrir) => {
    const guardada = (p) => !!una(`select 1 si from public.favorites where usuario_id = ${lit(clienta.id)} and producto_id = ${lit(p.id)}`);

    const c = await abrir("Clara, guarda sin cuenta");
    await paso("Guardar sin cuenta, entrar y que quede guardada", c, async () => {
      await c.ir("/");
      const tarjeta = c.page.locator(`a[id="product-${P.velas.slug}"]`).first();
      await tarjeta.scrollIntoViewIfNeeded();
      await tarjeta.getByRole("button", { name: "Agregar a favoritos" }).click();
      await c.page.waitForURL(/\/login/, { timeout: 15_000 });
      const destino = siguiente(c);
      await c.entrar(clienta);
      const cayo = c.ruta;
      await c.page.waitForTimeout(1_200);
      exigir(cayo === fichaDe(P.velas) || cayo === "/", `cayo en ${cayo}`);
      exigir(guardada(P.velas), `entro, cayo en ${cayo === "/" ? "el inicio" : "la ficha"} y la publicacion no quedo guardada (el acceso traia ${destino === fichaDe(P.velas) ? "la ficha" : destino})`);
      return `cayo en ${cayo}`;
    });

    await paso("Guardar con cuenta: toque, doble toque y recargar", c, async () => {
      await c.ir(fichaDe(P.cuarto));
      const corazon = c.page.locator('[data-interaccion-control="guardar"]:visible').first();
      await corazon.click();
      await c.page.waitForTimeout(1_500);
      exigir(guardada(P.cuarto), "el corazon se pinto y no quedo en la base");
      await c.page.reload();
      await c.quieta();
      const dice = await corazon.getAttribute("aria-label");
      exigir(dice === "Quitar de favoritos", `al recargar dice «${dice}»`);
    });

    // Una sesion que se cerro (otra pestana, otro dia) mientras la ficha seguia abierta.
    const boton = (t, nombre) => t.page.getByRole("button", { name: nombre }).or(t.page.getByRole("link", { name: nombre })).locator("visible=true").first();
    for (const [nombre, publicacion, cual] of [
      ["Comprar", P.taza, /Quiero comprarlo/],
      ["Escribir a quien vende", P.taza, /Contactar al vendedor|Contactar Vendedor/],
    ]) {
      const s = await abrir(`Clara, sin sesion: ${nombre}`);
      await paso(`${nombre} con la sesion cerrada: entrar y regresar`, s, async () => {
        await sesion(s, clienta, fichaDe(publicacion));
        exigir(s.ruta === fichaDe(publicacion), `abrio ${s.ruta}`);
        await s.ctx.clearCookies({ name: /^sb-/ });
        await boton(s, cual).click();
        const fue = await s.page.waitForURL(/\/login/, { timeout: 12_000 }).then(() => true, () => false);
        if (!fue) {
          await s.page.waitForTimeout(800);
          throw new Error(`se queda en ${s.ruta}; avisos: ${JSON.stringify(s.avisos)}; se lee «${corto(await s.textoVisible("body"), 260)}»`);
        }
        await s.quieta();
        const dice = corto(await s.textoVisible("main"), 120);
        await s.entrar(clienta);
        const cayo = s.ruta;
        exigir(cayo.startsWith(fichaDe(publicacion)) || cayo.startsWith("/chat"), `dice «${dice}» y al entrar cae en ${cayo.replace(/[0-9a-f-]{36}/gi, "<id>")}, no en la publicacion`);
        return `el acceso dice «${dice}»; cae en ${cayo.replace(/[0-9a-f-]{36}/gi, "<id>")}`;
      });
    }

    const g = await abrir("Clara, sin sesion: Guardar y Seguir");
    await paso("Guardar con la sesion cerrada: lo explica y ofrece entrar", g, async () => {
      await sesion(g, clienta, fichaDe(P.tacos));
      await g.ctx.clearCookies({ name: /^sb-/ });
      await boton(g, /Agregar a favoritos/).click();
      const dijo = await g.aviso(/sesión/i, 12_000);
      const marcado = await g.page.locator('[data-interaccion-control="guardar"]:visible').first().getAttribute("aria-pressed");
      const puertas = (await salidasDe(g)).filter((x) => /login|register|Inicia|Entrar/i.test(x));
      exigir(marcado === "false", "el corazon se queda pintado");
      exigir(puertas.length || g.ruta.startsWith("/login"), `el aviso «${dijo}» no trae como entrar, y en la pantalla tampoco hay`);
      return `«${dijo}»; para entrar: ${puertas.join(" / ")}`;
    });
    await paso("Seguir con la sesion cerrada: lo explica y ofrece entrar", g, async () => {
      await g.ctx.clearCookies({ name: /^sb-/ });
      await sesion(g, clienta, `/vendedor/${vero.id}`);
      await g.ctx.clearCookies({ name: /^sb-/ });
      const antes = g.avisos.length;
      await g.page.locator('[data-interaccion="tienda_seguir"]:visible').first().click();
      await g.page.waitForTimeout(4_000);
      const dice = (await g.page.locator('[data-interaccion="tienda_seguir"]:visible').first().innerText().catch(() => "")).trim();
      const nota = `queda en ${g.ruta.replace(/[0-9a-f-]{36}/gi, "<id>")}, boton «${dice}», avisos ${JSON.stringify(g.avisos.slice(antes))}`;
      exigir(g.ruta.startsWith("/login") || /sesión/i.test(g.avisos.slice(antes).join(" ")), nota);
      return nota;
    });
    const h = await abrir("Clara, sin sesion: Agendar");
    await paso("Agendar con la sesion cerrada: dice que hay que entrar", h, async () => {
      await sesion(h, clienta, fichaDe(P.clases));
      await h.ctx.clearCookies({ name: /^sb-/ });
      await boton(h, /Agendar cita/).click();
      await h.page.waitForTimeout(2_500);
      const hoja = h.page.getByRole("dialog", { name: "Agendar cita" });
      const primera = corto(await hoja.locator('[role="alert"]').first().innerText().catch(() => ""), 140);
      const otra = hoja.getByRole("button", { name: "Reintentar" });
      if (await otra.isVisible().catch(() => false)) await otra.click();
      await h.page.waitForTimeout(2_500);
      const segunda = corto(await hoja.locator('[role="alert"]').first().innerText().catch(() => ""), 140);
      const texto = await h.textoVisible("body");
      exigir(h.ruta.startsWith("/login") || /inicia sesión|vuelve a entrar|tu sesión/i.test(texto), `dice «${primera}» y al tocar «Reintentar» otra vez «${segunda}»: no menciona la sesion ni deja entrar`);
      return `«${primera}»`;
    });

    await paso("Con cuenta: «Quiero comprarlo» abre la conversacion de esa publicacion", c, async () => {
      await c.ir(fichaDe(P.taza));
      await boton(c, /Quiero comprarlo/).click();
      await c.page.waitForURL(/\/chat/, { timeout: 20_000 });
      await c.page.getByText("Taza de barro").first().waitFor({ timeout: 20_000 }).catch(() => {});
      const texto = await c.textoVisible("body");
      exigir(/Taza de barro/.test(texto), `en ${c.ruta.replace(/[0-9a-f-]{36}/gi, "<id>")} se lee «${corto(texto, 260)}»`);
      return `${c.ruta.replace(/[0-9a-f-]{36}/gi, "<id>")}: «${corto(texto, 200)}»`;
    });

    const w = await abrir("Wendy, le mandaron un enlace", { ubicacion: false });
    await paso("Enlace en una pestana nueva: entrar, ver la publicacion y salir con «Volver»", w, async () => {
      await w.ir("/terminos");
      const [pestana] = await Promise.all([
        w.ctx.waitForEvent("page"),
        w.page.evaluate((u) => void window.open(u, "_blank", "noopener"), `${BASE}${fichaDe(P.taza)}`),
      ]);
      const ella = Object.create(w, { page: { value: pestana } });
      await pestana.waitForURL(/\/login/, { timeout: 20_000 });
      await pestana.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      const alLlegar = await pestana.evaluate(() => history.length);
      await ella.entrar(clienta);
      exigir(ella.ruta === fichaDe(P.taza), `cayo en ${ella.ruta}`);
      const alEntrar = await pestana.evaluate(() => history.length);
      const pasa = await tocarVolver(ella, fichaDe(P.taza), 5);
      const salio = pasa.at(-1) !== fichaDe(P.taza);
      const nota = `paginas en el historial: ${alLlegar} al abrir el enlace y ${alEntrar} al entrar; ${salio ? `«Volver» la saca al toque ${pasa.length}: ${pasa.at(-1)}` : `tras ${pasa.length} toques de «Volver» sigue en la misma ficha`}`;
      await pestana.close();
      exigir(salio && pasa.length === 1, nota);
      return nota;
    });

    const d = await abrir("Clara, desde un enlace");
    for (const [nombre, ruta] of [["una ficha", fichaDe(P.clases)], ["una tienda", `/vendedor/${rosa.id}`], ["una busqueda", "/buscar?q=taza&category=hogar"], ["el mapa", "/mapa"]]) {
      await paso(`Enlace a ${nombre}, entrar y caer ahi`, d, async () => {
        await d.ctx.clearCookies({ name: /^sb-/ });
        await d.ir(ruta);
        exigir(d.ruta.startsWith("/login"), `abrio sin cuenta: ${d.ruta}`);
        await d.entrar(clienta);
        exigir(d.ruta === ruta, `cayo en ${d.ruta}`);
      });
    }
  });

/* ---------- 6. Crear cuenta y bienvenida ---------- */

const boton = (t, nombre) => t.page.getByRole("button", { name: nombre, exact: true });
const casillas = (t) => t.page.getByLabel(/Código de verificación/).first();

async function llenarRegistro(t, { nombre, correo, password }) {
  await t.page.locator("#nombre").fill(nombre);
  await t.page.locator("#email").fill(correo);
  await t.page.locator("#password").fill(password);
}

/** Registro, codigo y documentos, sin tropiezos: deja a la persona en la bienvenida. */
async function registrar(t, correo, nombre, ruta = "/register") {
  await t.ir(ruta);
  const desde = Date.now() - 2_000;
  await llenarRegistro(t, { nombre, correo, password: claveNueva() });
  await boton(t, "Crear cuenta").click();
  await t.page.getByRole("heading", { name: "Revisa tu correo" }).waitFor({ timeout: 45_000 });
  await casillas(t).fill(await codigoPara(correo, { desde }));
  await t.page.waitForURL(/\/confirmar-cuenta/, { timeout: 45_000 });
  for (const casilla of await t.page.getByRole("checkbox").all()) await casilla.check();
  await boton(t, "Aceptar y continuar").click();
  await t.page.waitForURL((u) => !u.pathname.startsWith("/confirmar-cuenta"), { timeout: 45_000 });
  await t.quieta();
}
/** «Omitir» y esperar la pregunta siguiente. Un toque que cae mientras guarda no cuenta: se repite y se apunta. */
async function omitirPaso(t) {
  const ahora = t.ruta;
  for (let i = 0; i < 3; i++) {
    await t.page.waitForTimeout(400);
    await boton(t, "Omitir").click();
    if (await t.page.waitForURL((u) => u.pathname + u.search !== ahora, { timeout: 8_000, waitUntil: "commit" }).then(() => true, () => false)) {
      if (i) console.log(`      hubo que tocar «Omitir» ${i + 1} veces en ${ahora}`);
      return /completar-perfil\/(\w+)/.exec(t.ruta)?.[1] ?? t.ruta;
    }
  }
  throw new Error(`«Omitir» no avanza en ${ahora}`);
}
const enPaso = (t, cual) => t.page.waitForURL(new RegExp(`/completar-perfil/${cual}`), { timeout: 20_000 });
const seguirPaso = async (t, siguientePaso) => {
  await boton(t, "Continuar").click();
  await enPaso(t, siguientePaso);
};
const perfilDe = (correo) => una(`select p.username, p.nombre, p.nombre_negocio, p.foto, p.bio, p.descripcion_negocio, p.es_vendedor, p.categoria_negocio, p.has_seen_onboarding, p.onboarding_paso, p.ubicacion_lat, p.ubicacion
  from public.profiles p join auth.users u on u.id = p.id where u.email = ${lit(correo)}`);

const crearCuentaNueva = () =>
  bloque("Crear cuenta para comprar", async (abrir) => {
    const n = await abrir("Nina, nueva", { ubicacion: false });
    const correo = correoNuevo("nina");
    const password = claveNueva();
    const destino = fichaDe(P.clases);
    const enviar = () => boton(n, "Crear cuenta");
    let codigo = "";
    let desde = 0;

    await paso("Del enlace de una publicacion al registro", n, async () => {
      await n.ir(destino);
      await n.page.getByRole("link", { name: /Regístrate/ }).click();
      await n.page.waitForURL(/\/register/);
      await n.quieta();
      await arbol(n, "registro", "main", 2_600);
      await n.revisar("registro");
      exigir(siguiente(n) === destino, `el registro perdio a donde iba: «${siguiente(n)}»`);
    });

    await paso("Registro con datos incompletos o mal escritos", n, async () => {
      const probar = async (nombre, correoMal, clavePrueba) => {
        await llenarRegistro(n, { nombre, correo: correoMal, password: clavePrueba });
        await enviar().click();
        await n.page.waitForTimeout(1_800);
        const dijo = await n.page.locator('[role="alert"]:not(#__next-route-announcer__):visible').allInnerTexts();
        const nativo = await n.page.locator("#nombre, #email, #password").evaluateAll((es) => es.filter((e) => !e.validity.valid).map((e) => e.id));
        exigir(!(await n.page.getByRole("heading", { name: "Revisa tu correo" }).isVisible()), `dejo pasar «${nombre}», «${correoMal}» y una clave de ${clavePrueba.length}`);
        exigir(dijo.length || nativo.length, `no dice que falta con «${nombre}», «${correoMal}» y una clave de ${clavePrueba.length}`);
        return `[${nombre || "sin nombre"} | ${correoMal || "sin correo"} | clave de ${clavePrueba.length}] ${dijo.map((x) => `«${corto(x, 110)}»`).join(" ") || `el navegador marca ${nativo.join(", ")}`}`;
      };
      const dichos = [];
      dichos.push(await probar("", "", ""));
      dichos.push(await probar("Nina", "nina", "clave-de-prueba"));
      dichos.push(await probar("Nina", "nina@correo", "clave-de-prueba"));
      dichos.push(await probar("   ", correoNuevo("sin-nombre"), "clave-de-prueba"));
      dichos.push(await probar("Nina", correoNuevo("corta"), "abc"));
      return dichos.join(" ;; ");
    });

    await paso("Registro con un correo que ya tiene cuenta", n, async () => {
      await llenarRegistro(n, { nombre: "Otra Persona", correo: mari.email.toUpperCase(), password });
      await enviar().click();
      await n.page.getByText("Ya existe una cuenta con este correo.").waitFor({ timeout: 30_000 });
      await n.revisar("registro-correo-usado");
      await n.page.getByRole("link", { name: "Iniciar sesión" }).first().click();
      await n.page.waitForURL(/\/login/);
      await n.quieta();
      const puesto = await n.page.locator("#email").inputValue();
      exigir(siguiente(n) === destino, `el acceso perdio a donde iba: «${siguiente(n)}»`);
      exigir(puesto === mari.email, `el correo ya no esta escrito: «${puesto}»`);
      await n.page.getByRole("link", { name: /Regístrate/ }).click();
      await n.page.waitForURL(/\/register/);
      await n.quieta();
    });

    await paso("Se va la senal a medio registro y regresa: no se pierde lo escrito", n, async () => {
      await llenarRegistro(n, { nombre: "Nina Peña Ñandú", correo, password });
      await n.ctx.setOffline(true);
      let pantalla = "";
      try {
        await n.page.waitForTimeout(1_500);
        pantalla = corto(await n.page.locator('[role="status"], h1, h2').filter({ hasText: /(Sin|Sigues sin) conexión/ }).first().innerText({ timeout: 5_000 }).catch(() => "ningun aviso"), 220);
      } finally {
        await n.ctx.setOffline(false);
        await n.page.waitForTimeout(1_500);
      }
      const queda = [await n.page.locator("#nombre").inputValue(), await n.page.locator("#email").inputValue(), (await n.page.locator("#password").inputValue()) === password];
      exigir(queda[0] === "Nina Peña Ñandú" && queda[1] === correo && queda[2], `al volver la senal quedo ${JSON.stringify(queda)}`);
      return `sin senal se ve «${pantalla}»; al volver sigue todo`;
    });

    await paso("Registro bueno con doble toque", n, async () => {
      desde = Date.now() - 2_000;
      await enviar().dblclick();
      await n.page.getByRole("heading", { name: "Revisa tu correo" }).waitFor({ timeout: 45_000 });
      codigo = await codigoPara(correo, { desde });
      await arbol(n, "codigo", "main", 1_800);
      await n.revisar("codigo");
      const cuantas = una(`select count(*)::int n from auth.users where email = ${lit(correo)}`).n;
      exigir(cuantas === 1, `quedaron ${cuantas} cuentas`);
    });

    await paso("Codigo equivocado", n, async () => {
      await casillas(n).fill(codigo === "111111" ? "222222" : "111111");
      await n.page.getByText(/Código incorrecto o vencido/).waitFor({ timeout: 20_000 });
      const quedo = await casillas(n).inputValue();
      exigir(quedo === "", `las casillas se quedan con ${quedo.length} cifras`);
      return corto(await n.page.locator('[role="alert"]:not(#__next-route-announcer__):visible').first().innerText(), 140);
    });

    await paso("Cerrar a medias y volver", n, async () => {
      await n.page.reload();
      await n.quieta();
      exigir(await n.page.getByRole("heading", { name: "Revisa tu correo" }).isVisible(), "al recargar se pierde la pantalla del codigo");
      await n.ir("/");
      const inicio = corto(await n.page.locator("#home-guest-auth").first().innerText().catch(() => ""), 200);
      await n.page.locator("#home-create-account").first().click();
      await n.page.waitForURL(/\/register/);
      await n.quieta();
      exigir(await n.page.getByRole("heading", { name: "Revisa tu correo" }).isVisible(), "al volver desde el inicio no recuerda el registro a medias");
      return `el inicio dice «${inicio}»`;
    });

    await paso("Pedir otro codigo", n, async () => {
      await n.ir(`/register?next=${encodeURIComponent(destino)}`);
      const otro = boton(n, "Enviar otro código");
      const cuenta = corto(/Puedes pedir otro en [\d:]+/.exec(await n.textoVisible("main"))?.[0] ?? "sin cuenta atras", 60);
      await otro.waitFor({ timeout: 75_000 });
      const viejo = codigo;
      desde = Date.now() - 1_000;
      await otro.dblclick();
      await n.page.getByText(/Solicitud recibida/).waitFor({ timeout: 30_000 });
      await n.revisar("codigo-otra-vez");
      codigo = await codigoPara(correo, { desde });
      exigir(codigo !== viejo, "mando el mismo codigo");
      await casillas(n).fill(viejo);
      await n.page.getByText(/Código incorrecto o vencido/).waitFor({ timeout: 20_000 });
      return `«${cuenta}»; el codigo viejo ya no sirve`;
    });

    await paso("Codigo pegado con un espacio", n, async () => {
      await casillas(n).fill(`${codigo.slice(0, 3)} ${codigo.slice(3)}`);
      await n.page.waitForURL(/\/confirmar-cuenta/, { timeout: 45_000 });
      await n.quieta();
      await n.revisar("documentos");
      await arbol(n, "documentos", "main", 1_800);
    });

    await paso("Documentos: hay que aceptar los dos", n, async () => {
      const seguir = boton(n, "Aceptar y continuar");
      exigir(await seguir.isDisabled(), "deja seguir sin marcar nada");
      const marcas = n.page.getByRole("checkbox");
      await marcas.first().check();
      exigir(await seguir.isDisabled(), "deja seguir con una sola");
      const [nueva] = await Promise.all([n.ctx.waitForEvent("page"), n.page.getByRole("link", { name: "Términos y Condiciones" }).first().click()]);
      await nueva.waitForLoadState();
      const abrio = rutaCorta(nueva.url());
      await nueva.close();
      exigir(await marcas.first().isChecked(), "al leer los terminos se desmarca");
      return `los terminos abren en ${abrio}`;
    });

    await paso("Aceptar los documentos y llegar a la bienvenida", n, async () => {
      for (const casilla of await n.page.getByRole("checkbox").all()) await casilla.check();
      await boton(n, "Aceptar y continuar").dblclick();
      await n.page.waitForURL(/\/bienvenida/, { timeout: 45_000 });
      await n.quieta();
      await arbol(n, "bienvenida", "body", 1_800);
      await n.revisar("bienvenida");
      exigir(await boton(n, "Continuar").isDisabled(), "deja seguir sin elegir");
    });

    await paso("Bienvenida: ID de usuario repetido, invalido y sugerido", n, async () => {
      await n.page.getByText("Quiero comprar", { exact: true }).click();
      await boton(n, "Continuar").click();
      await enPaso(n, "usuario");
      await n.quieta();
      await arbol(n, "ID de usuario", "body", 2_400);
      await n.revisar("bienvenida-usuario");
      const campo = n.page.locator("#onboarding-username");
      const estado = n.page.locator("#username-status");
      const probar = async (valor) => {
        await campo.fill(valor);
        await n.page.waitForTimeout(1_800);
        return `«${valor}» queda «${await campo.inputValue()}»: ${corto(await estado.innerText().catch(() => ""), 110)}`;
      };
      const dichos = [await probar("Nina Peña"), await probar("ab"), await probar(`rosabarro${SUF}`.toLowerCase())];
      exigir(/ya está en uso/.test(dichos[2]), dichos[2]);
      exigir(await boton(n, "Continuar").isDisabled(), "deja seguir con un ID ocupado");
      await n.page.getByRole("button", { name: /^@/ }).first().click();
      await n.page.getByText("Este ID está disponible.").waitFor({ timeout: 15_000 });
      await seguirPaso(n, "nombre");
      return dichos.join(" ;; ");
    });

    await paso("Bienvenida: nombre, regresar y recargar a la mitad", n, async () => {
      await n.quieta();
      const campo = n.page.locator("#onboarding-name");
      const traia = await campo.inputValue();
      await campo.fill("Nina Peña 🌻");
      await n.page.getByRole("button", { name: "Regresar" }).click();
      await enPaso(n, "usuario");
      const usuario = await n.page.locator("#onboarding-username").inputValue();
      await n.page.getByText("Este ID está disponible.").waitFor({ timeout: 15_000 }).catch(() => {});
      await seguirPaso(n, "nombre");
      const tras = await campo.inputValue();
      await n.page.reload();
      await n.quieta();
      const recargado = await campo.inputValue();
      exigir(tras === "Nina Peña 🌻", `al regresar un paso se perdio lo escrito: «${tras}»`);
      exigir(recargado === "Nina Peña 🌻", `al recargar se perdio lo escrito: «${recargado}»`);
      await seguirPaso(n, "foto");
      return `traia «${traia}», ID ${usuario ? "conservado" : "vacio"}`;
    });

    await paso("Bienvenida: foto de perfil", n, async () => {
      await n.quieta();
      await n.revisar("bienvenida-foto");
      await n.page.locator('input[type="file"]').first().setInputFiles({ name: "yo.png", mimeType: "image/png", buffer: png(1200, 900, [40, 120, 90]) });
      const usar = n.page.getByRole("button", { name: "Recortar y usar" });
      await usar.waitFor({ timeout: 30_000 });
      await n.page.waitForTimeout(900);
      await n.revisar("bienvenida-recorte", { completa: false });
      await usar.click();
      await n.page.getByRole("button", { name: "Cambiar foto" }).waitFor({ timeout: 45_000 });
      await n.quieta();
      const rotas = await n.page.evaluate(() => [...document.images].filter((i) => i.complete && !i.naturalWidth && i.getBoundingClientRect().width > 1).length);
      exigir(!rotas, "la foto recien subida no se ve");
      await seguirPaso(n, "descripcion");
      exigir(perfilDe(correo).foto, "la foto no quedo en el perfil");
    });

    await paso("Bienvenida: descripcion, intereses y zona", n, async () => {
      await n.page.locator("#onboarding-bio").fill("Me gusta la música 🎸 y el café de olla.");
      await seguirPaso(n, "intereses");
      await n.quieta();
      const intereses = n.page.locator("button[aria-pressed]");
      for (let i = 0; i < 5; i++) await intereses.nth(i).click();
      const dijo = corto(await n.page.getByText(/de 5 seleccionados/).innerText(), 40);
      exigir(/^5 de 5/.test(dijo), dijo);
      exigir(await intereses.nth(6).isDisabled(), "deja elegir una sexta");
      await n.revisar("bienvenida-intereses");
      await seguirPaso(n, "ubicacion");
      await n.quieta();
      await n.revisar("bienvenida-ubicacion");
      await arbol(n, "bienvenida: zona", "body", 2_200);
      await n.page.getByPlaceholder(/Busca tu colonia/).fill("parque");
      await n.page.getByText("Parque de prueba").first().click();
      await n.page.waitForTimeout(1_500);
      await boton(n, "Continuar").click();
      await enPaso(n, "(notificaciones|listo)");
      if (/notificaciones/.test(n.ruta)) await n.page.getByRole("button", { name: /Omitir|Ahora no|Continuar/ }).first().click();
      await enPaso(n, "listo");
      await n.quieta();
      await n.revisar("bienvenida-listo");
      return corto(await n.textoVisible("body"), 240);
    });

    await paso("Terminar la bienvenida y caer en la publicacion del principio", n, async () => {
      await boton(n, "Entrar a VICINO").dblclick();
      await n.page.waitForURL((u) => !u.pathname.startsWith("/completar-perfil"), { timeout: 45_000 });
      await n.quieta();
      const p = perfilDe(correo);
      exigir(p.has_seen_onboarding, "en la base la bienvenida sigue sin terminar");
      exigir(n.ruta === destino, `cayo en ${n.ruta} y no en la publicacion que venia a ver`);
      return `nombre «${p.nombre}», zona «${p.ubicacion}»`;
    });

    await paso("Recien llegada a la publicacion: «Volver» la saca de ahi", n, async () => {
      const largo = await n.page.evaluate(() => history.length);
      const pasa = await tocarVolver(n, destino, 18);
      const nota = `con ${largo} paginas en el historial, «Volver» la saca al toque ${pasa.length}: ${pasa.at(-1) === destino ? "ni asi" : pasa.at(-1)}`;
      exigir(pasa.length === 1 && pasa[0] !== destino, nota);
      return nota;
    });

    await paso("Salir y volver a entrar con la cuenta nueva", n, async () => {
      await n.ir("/configuracion");
      await n.page.getByRole("button", { name: /Cerrar sesión/ }).first().click();
      await n.page.getByRole("button", { name: /Sí, cerrar sesión/ }).click();
      await n.page.waitForURL((u) => !u.pathname.startsWith("/configuracion"), { timeout: 30_000 });
      await n.quieta();
      const tras = n.ruta;
      await n.ir("/login");
      await n.entrar({ email: correo, password });
      exigir(n.ruta === "/", `cayo en ${n.ruta}`);
      const zona = await n.page.getByRole("button", { name: /^(Activar|Cambiar) ubicación/ }).first().getAttribute("aria-label");
      exigir(/Parque de prueba/.test(zona), `la zona que eligio en la bienvenida no esta: «${zona}»`);
      return `al salir queda en ${tras}; al volver la zona dice «${zona}»`;
    });
  });

const crearCuentaParaVender = () =>
  bloque("Crear cuenta para vender y registros cruzados", async (abrir) => {
    const o = await abrir("Olga, quiere vender", { ubicacion: false });
    const correo = correoNuevo("olga");
    await paso("Registro para vender", o, async () => {
      await o.ir("/register?next=%2Fvender");
      const titulo = corto(await o.page.getByRole("heading").first().innerText(), 60);
      await o.revisar("registro-para-vender");
      await registrar(o, correo, "Olga Ramírez", "/register?next=%2Fvender");
      return `titulo «${titulo}»; despues de los documentos cae en ${o.ruta}`;
    });

    await paso("Bienvenida para vender, con lo minimo", o, async () => {
      if (o.ruta.startsWith("/bienvenida")) {
        await o.page.getByText("Quiero vender", { exact: true }).click();
        await boton(o, "Continuar").click();
      }
      await enPaso(o, "categoria");
      await o.quieta();
      await o.revisar("bienvenida-categoria");
      await o.page.locator('input[name="seller-category"][value="comida"]').check({ force: true });
      await seguirPaso(o, "tipo");
      await o.quieta();
      await o.revisar("bienvenida-tipo");
      await arbol(o, "bienvenida: como vendes", "body", 1_600);
      const opciones = await o.page.locator('input[name="seller-type"]').evaluateAll((es) => es.map((e) => e.value));
      await o.page.locator('input[name="seller-type"][value="business"]').check({ force: true });
      await seguirPaso(o, "usuario");
      const recorrido = ["usuario"];
      for (let i = 0; i < 9 && !/\/listo/.test(o.ruta); i++) {
        await o.quieta();
        const ahora = o.ruta;
        if (/\/nombre/.test(ahora)) {
          await o.page.locator("#onboarding-name").fill("Antojitos Olga");
          await boton(o, "Continuar").click();
        } else if (/\/pagos/.test(ahora)) {
          await o.page.getByRole("button", { name: /Selecciona métodos de pago/ }).click();
          await o.page.waitForTimeout(600);
          await o.revisar("bienvenida-pagos");
          await o.page.getByText("Efectivo", { exact: true }).last().click();
          await o.page.getByText("Transferencia bancaria", { exact: true }).last().click();
          await boton(o, "Continuar").click();
        } else {
          recorrido.push(await omitirPaso(o));
          continue;
        }
        await o.page.waitForURL((u) => u.pathname + u.search !== ahora, { timeout: 20_000, waitUntil: "commit" });
        recorrido.push(/completar-perfil\/(\w+)/.exec(o.ruta)?.[1] ?? o.ruta);
      }
      await o.quieta();
      await o.revisar("bienvenida-activar");
      await arbol(o, "bienvenida: activar", "body", 2_200);
      return `tipos: ${opciones.join(", ")}; pasos: ${recorrido.join(" > ")}`;
    });

    await paso("Activar y llegar a publicar", o, async () => {
      await boton(o, "Activar y entrar").click();
      await o.page.waitForURL((u) => !u.pathname.startsWith("/completar-perfil"), { timeout: 45_000 });
      await o.quieta();
      const p = perfilDe(correo);
      exigir(p.es_vendedor && p.nombre_negocio === "Antojitos Olga", `en la base: ${JSON.stringify({ vende: p.es_vendedor, negocio: p.nombre_negocio })}`);
      exigir(o.ruta.startsWith("/vender"), `cayo en ${o.ruta}`);
      return `${o.ruta}: «${corto(await o.textoVisible("body"), 160)}»`;
    });

    const q = await abrir("Quique, quiere vender y se salta todo", { ubicacion: false });
    await paso("Quiero vender, omitir todo y terminar", q, async () => {
      await registrar(q, correoNuevo("quique"), "Quique Salto");
      await q.page.waitForURL(/\/bienvenida/, { timeout: 20_000 });
      await q.page.getByText("Quiero vender", { exact: true }).click();
      await boton(q, "Continuar").click();
      const recorrido = [];
      await enPaso(q, "categoria");
      for (let i = 0; i < 12 && !/\/listo/.test(q.ruta); i++) recorrido.push(await omitirPaso(q));
      await q.quieta();
      await q.revisar("bienvenida-listo-sin-nada");
      const dice = corto(await q.textoVisible("body"), 900);
      await boton(q, "Omitir").click();
      await q.page.waitForURL((u) => !u.pathname.startsWith("/completar-perfil"), { timeout: 45_000 });
      await q.quieta();
      const p = perfilDe(correoNuevo("quique"));
      exigir(p.has_seen_onboarding, "la bienvenida quedo sin terminar");
      const cayo = q.ruta;
      const pasa = [];
      for (let i = 0; i < 3; i++) {
        await q.page.goBack().catch(() => {});
        await q.page.waitForTimeout(1_500);
        pasa.push(q.page.url().startsWith(BASE) ? q.ruta : "fuera de VICINO");
        if (pasa.at(-1) === "fuera de VICINO") break;
      }
      exigir(!pasa.some((x) => /completar-perfil|bienvenida|confirmar-cuenta/.test(x)), `terminada la bienvenida, «atras» pasa por ${pasa.join(" > ")}`);
      return `${recorrido.join(" > ")}; al final «${dice}»; cae en ${cayo}; vende: ${p.es_vendedor}; «atras»: ${pasa.join(" > ")}`;
    });

    const [dora, doraDos] = [await abrir("Dora, la deja a medias", { ubicacion: false }), await abrir("Dora, en otro telefono", { ubicacion: false })];
    const claveDora = claveNueva();
    await ponerDeNoche(dora);
    const palidas = [];
    const deNoche = async (pantalla) => {
      const malos = await pocoContraste(dora);
      if (malos.length) palidas.push(`${pantalla}: ${malos.join(" ; ")}`);
    };
    let primerId = null;
    await paso("Dejar los documentos y la bienvenida a medias y volver", dora, async () => {
      const suyo = correoNuevo("dora");
      await dora.ir("/register");
      const desde = Date.now() - 2_000;
      await llenarRegistro(dora, { nombre: "Dora Media", correo: suyo, password: claveDora });
      await deNoche("registro");
      await boton(dora, "Crear cuenta").click();
      await dora.page.getByRole("heading", { name: "Revisa tu correo" }).waitFor({ timeout: 45_000 });
      await deNoche("codigo");
      await casillas(dora).fill(await codigoPara(suyo, { desde }));
      await dora.page.waitForURL(/\/confirmar-cuenta/, { timeout: 45_000 });
      await dora.quieta();
      await deNoche("documentos");
      await dora.ir("/");
      const sinAceptar = dora.ruta;
      exigir(sinAceptar.startsWith("/confirmar-cuenta"), `sin aceptar los documentos deja pasar a ${sinAceptar}`);
      for (const casilla of await dora.page.getByRole("checkbox").all()) await casilla.check();
      await boton(dora, "Aceptar y continuar").click();
      await dora.page.waitForURL(/\/bienvenida/, { timeout: 45_000 });
      await dora.quieta();
      await dora.ir("/");
      const sinElegir = dora.ruta;
      if (!dora.ruta.startsWith("/bienvenida")) await dora.ir("/bienvenida");
      await deNoche("bienvenida");
      await dora.page.getByText("Quiero comprar", { exact: true }).click();
      await boton(dora, "Continuar").click();
      await enPaso(dora, "usuario");
      await dora.page.waitForTimeout(2_500);
      await deNoche("usuario");
      primerId = {
        trae: await dora.page.locator("#onboarding-username").inputValue(),
        dice: corto(await dora.page.locator("#username-status").innerText(), 120),
        apagado: await boton(dora, "Continuar").isDisabled(),
      };
      // Al cambiar de pregunta la app lleva el foco al titulo. Si lo escrito en ese instante no entra al campo, es la prisa
      // del robot; si entra y luego desaparece, la app lo esta borrando.
      const campoNombre = dora.page.locator("#onboarding-name");
      const alEscribir = [];
      for (const texto of ["Dora Uno", "Dora Dos", "Dora Tres", "Dora de Vuelta"]) {
        if (alEscribir.length) {
          await boton(dora, "Regresar").click();
          await enPaso(dora, "usuario");
        }
        await omitirPaso(dora);
        await campoNombre.fill(texto);
        const alMomento = await campoNombre.inputValue();
        await dora.page.waitForTimeout(700);
        const despues = await campoNombre.inputValue();
        alEscribir.push(alMomento !== texto ? `no entro (${alMomento})` : despues !== texto ? `SE BORRO (${despues})` : "se queda");
      }
      console.log(`      al escribir justo al cambiar de pregunta: ${alEscribir.join(", ")}`);
      if ((await campoNombre.inputValue()) !== "Dora de Vuelta") await campoNombre.fill("Dora de Vuelta");
      const colaDeDora = () => dora.page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("vicino_onboarding_journal"))
        .map((k) => JSON.parse(sessionStorage.getItem(k)).entries.map((e) => `${e.fromStep} ${JSON.stringify(e.fields)}${e.uncertain ? " (mandado)" : ""}`).join(" + ") || "vacia").join(" | ") || "sin cola");
      await deNoche("nombre");
      await seguirPaso(dora, "foto");
      await dora.quieta();
      await deNoche("foto");
      await dora.ir("/");
      const aMedias = dora.ruta;
      await doraDos.ir("/login");
      await doraDos.entrar({ email: suyo, password: claveDora });
      const enElOtro = doraDos.ruta;
      let nombre = perfilDe(suyo).nombre;
      if (nombre !== "Dora de Vuelta") {
        const alLeer = `al leer la base decia «${nombre}», en la cola: ${await colaDeDora()}`;
        await dora.page.waitForTimeout(8_000);
        nombre = perfilDe(suyo).nombre;
        console.log(`      ${alLeer}; 8 s despues dice «${nombre}», en la cola: ${await colaDeDora()}`);
      }
      exigir(nombre === "Dora de Vuelta", `en la base el nombre quedo «${nombre}»; al escribir: ${alEscribir.join(", ")}`);
      exigir(!alEscribir.some((x) => x.startsWith("SE BORRO")), `la app borro lo escrito al cambiar de pregunta: ${alEscribir.join(", ")}`);
      return `sin aceptar: ${sinAceptar}; sin elegir camino: ${sinElegir}; a media bienvenida el inicio lleva a ${aMedias}; en otro telefono entra a ${enElOtro}`;
    });

    await paso("Bienvenida: el primer ID que ve no sale como error", dora, async () => {
      exigir(primerId, "no se llego a esa pantalla");
      const nota = `trae «${primerId.trae.replace(/\d/g, "9")}», dice «${primerId.dice}» y «Continuar» esta ${primerId.apagado ? "apagado" : "encendido"}`;
      exigir(!primerId.apagado, nota);
      return nota;
    });
    await paso("De noche: crear cuenta y bienvenida", dora, async () => {
      const fondo = await dora.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      exigir(!palidas.length, `no se lee (menos de 3:1) con fondo ${fondo}: ${palidas.join(" ;; ")}`);
      return `fondo ${fondo}`;
    });

    const tono = await abrir("Toño, se equivoca de correo", { ubicacion: false });
    await paso("Escribir mal el correo y corregirlo desde el codigo", tono, async () => {
      const [malo, bueno, password] = [correoNuevo("tono-mal"), correoNuevo("tono"), claveNueva()];
      await tono.ir("/register");
      await llenarRegistro(tono, { nombre: "Toño Corrige", correo: malo, password });
      await boton(tono, "Crear cuenta").click();
      await tono.page.getByRole("heading", { name: "Revisa tu correo" }).waitFor({ timeout: 45_000 });
      await tono.page.getByRole("button", { name: "Cambiar correo" }).click();
      const queda = [await tono.page.locator("#nombre").inputValue(), await tono.page.locator("#email").inputValue(), (await tono.page.locator("#password").inputValue()) === password];
      // Como lo deja el teclado del telefono: mayuscula al principio y un espacio al final.
      await tono.page.locator("#email").fill(`${bueno[0].toUpperCase()}${bueno.slice(1)} `);
      const desde = Date.now() - 2_000;
      await boton(tono, "Crear cuenta").click();
      await casillas(tono).waitFor({ timeout: 45_000 });
      const dice = corto(await tono.textoVisible("main"), 150);
      await casillas(tono).fill(await codigoPara(bueno, { desde }));
      await tono.page.waitForURL(/\/confirmar-cuenta/, { timeout: 45_000 });
      exigir(queda[0] === "Toño Corrige" && queda[2], `al regresar hay que volver a escribir: nombre «${queda[0]}», clave ${queda[2] ? "puesta" : "vacia"}`);
      return `al regresar el correo dice «${queda[1]}»; despues «${dice}»`;
    });
    const caro = await abrir("Caro, clave de seis cifras", { ubicacion: false });
    await paso("Registro con una clave de seis cifras seguidas", caro, async () => {
      await caro.ir("/register");
      await llenarRegistro(caro, { nombre: "Caro Seis", correo: correoNuevo("caro"), password: "123456" });
      await boton(caro, "Crear cuenta").click();
      await caro.page.waitForTimeout(5_000);
      return `se lee «${corto(await caro.textoVisible("main"), 170)}»`;
    });
    const memo = await abrir("Memo, se le corta la respuesta", { ubicacion: false });
    await paso("Se pierde la respuesta de «Crear cuenta» y lo intenta otra vez", memo, async () => {
      const suyo = correoNuevo("memo");
      await memo.ir("/register");
      await llenarRegistro(memo, { nombre: "Memo Sin Respuesta", correo: suyo, password: claveNueva() });
      let cortadas = 0;
      await memo.page.route((u) => u.pathname === "/register", async (ruta) => {
        if (ruta.request().method() !== "POST" || cortadas) return ruta.fallback();
        cortadas++;
        await ruta.fetch().catch(() => {});
        return ruta.abort("connectionreset");
      });
      const desde = Date.now() - 2_000;
      await boton(memo, "Crear cuenta").click();
      await memo.page.waitForTimeout(5_000);
      const primera = corto(await memo.page.locator('[role="alert"]:not(#__next-route-announcer__):visible').first().innerText().catch(() => "sin aviso"), 140);
      const creada = !!una(`select 1 si from auth.users where email = ${lit(suyo)}`);
      await boton(memo, "Crear cuenta").click();
      await memo.page.waitForTimeout(6_000);
      const segunda = corto(await memo.textoVisible("main"), 230);
      const nota = `cortadas ${cortadas}, cuenta creada: ${creada}; primero «${primera}»; al repetir «${segunda}»`;
      exigir(/Revisa tu correo/.test(segunda), nota);
      await casillas(memo).fill(await codigoPara(suyo, { desde }));
      await memo.page.waitForURL(/\/confirmar-cuenta/, { timeout: 45_000 });
      return nota;
    });

    const [a, b] = [await abrir("Ramona, su telefono", { ubicacion: false }), await abrir("Ramona, su tableta", { ubicacion: false })];
    await paso("El mismo correo se registra en dos telefonos a la vez", a, async () => {
      const mismo = correoNuevo("ramona");
      const desde = Date.now() - 2_000;
      for (const t of [a, b]) {
        await t.ir("/register");
        await llenarRegistro(t, { nombre: "Ramona Doble", correo: mismo, password: claveNueva() });
      }
      await Promise.all([boton(a, "Crear cuenta").click(), boton(b, "Crear cuenta").click()]);
      await a.page.waitForTimeout(6_000);
      const dicen = [];
      for (const t of [a, b]) dicen.push(corto(await t.textoVisible("main"), 170));
      const cuantas = una(`select count(*)::int n from auth.users where email = ${lit(mismo)}`).n;
      exigir(cuantas === 1, `quedaron ${cuantas} cuentas`);
      await codigoPara(mismo, { desde });
      return `uno: «${dicen[0]}» ;; otro: «${dicen[1]}»`;
    });

    const s = await abrir("Sara, no confirmo", { ubicacion: false });
    await paso("Entrar sin haber confirmado el correo", s, async () => {
      const suyo = correoNuevo("sara");
      const password = claveNueva();
      await s.ir("/register");
      await llenarRegistro(s, { nombre: "Sara Pendiente", correo: suyo, password });
      await boton(s, "Crear cuenta").click();
      await s.page.getByRole("heading", { name: "Revisa tu correo" }).waitFor({ timeout: 45_000 });
      await s.page.getByRole("link", { name: "Iniciar sesión" }).first().click();
      await s.page.waitForURL(/\/login/);
      await s.quieta();
      const puesto = await s.page.locator("#email").inputValue();
      await s.page.locator("#email").fill(suyo);
      await s.page.locator("#password").fill(password);
      await s.page.locator('button[type="submit"]').first().click();
      await s.page.getByText(/Te falta confirmar tu correo/).waitFor({ timeout: 20_000 });
      await s.revisar("acceso-sin-confirmar");
      const desde = Date.now() - 1_000;
      await s.page.getByRole("button", { name: "Enviar código de confirmación" }).click();
      await casillas(s).waitFor({ timeout: 30_000 });
      const codigo = await codigoPara(suyo, { desde });
      // Dejo pasar dos horas: el codigo es el bueno, pero ya vencio.
      psql(`update auth.users set confirmation_sent_at = now() - interval '2 hours' where email = ${lit(suyo)};`);
      await casillas(s).fill(codigo);
      await s.page.waitForTimeout(3_500);
      const vencido = corto(await s.page.locator('[role="alert"]:not(#__next-route-announcer__):visible').first().innerText().catch(() => `sin aviso, en ${s.ruta}`), 150);
      psql(`update auth.users set confirmation_sent_at = now() where email = ${lit(suyo)};`);
      if (!s.ruta.startsWith("/confirmar-cuenta")) await casillas(s).fill(codigo);
      await s.page.waitForURL(/\/confirmar-cuenta/, { timeout: 45_000 });
      exigir(puesto === suyo, `el acceso no recuerda el correo: «${puesto}»`);
      return `con el codigo vencido: «${vencido}»`;
    });
  });

/* ---------- 7. Volver a entrar ---------- */

const volverAEntrar = () =>
  bloque("Entrar", async (abrir) => {
    const t = await abrir("Teresa, vuelve");
    const aviso = () => t.page.locator('[role="alert"]:not(#__next-route-announcer__):visible').first();
    const intentar = async (correo, password) => {
      await t.page.locator("#email").fill(correo);
      await t.page.locator("#password").fill(password);
      await t.page.locator('button[type="submit"]').first().click();
    };

    await paso("Contrasena equivocada", t, async () => {
      await t.ir("/login?next=%2Fbuscar%3Fq%3Dtaza");
      await arbol(t, "acceso", "main", 2_200);
      await t.revisar("acceso");
      await intentar(olvidona.email, "no-es-esta");
      await aviso().waitFor();
      const dice = corto(await aviso().innerText(), 140);
      exigir((await t.page.locator("#email").inputValue()) === olvidona.email, "se borro el correo");
      exigir(/incorrect/i.test(dice), dice);
      return `«${dice}»; la contrasena ${(await t.page.locator("#password").inputValue()) ? "se queda escrita" : "se borra"}`;
    });

    await paso("Correo sin cuenta: dice lo mismo", t, async () => {
      await intentar(correoNuevo("nadie"), "no-es-esta");
      await t.page.waitForTimeout(2_000);
      return corto(await aviso().innerText(), 140);
    });

    await paso("Olvide mi contrasena: pedir el enlace", t, async () => {
      await t.page.locator("#email").fill(olvidona.email);
      await t.page.getByRole("link", { name: "¿Olvidaste?" }).click();
      await t.page.waitForURL(/\/forgot-password/);
      await t.quieta();
      const puesto = await t.page.locator("#email").inputValue();
      await t.revisar("olvide");
      await t.page.locator('button[type="submit"]').first().click();
      await t.page.getByText(/encontrarás un enlace/).waitFor({ timeout: 30_000 });
      await t.revisar("olvide-enviado");
      await arbol(t, "olvide, enviado", "main", 1_400);
      exigir(puesto === olvidona.email, `hay que volver a escribir el correo: «${puesto}»`);
      await correoPara(olvidona.email, { segundos: 20 });
      return corto(await t.textoVisible("main"), 260);
    });

    const nueva = claveNueva();
    await paso("Olvide mi contrasena: poner la nueva", t, async () => {
      // El correo de esta base trae el codigo y no el enlace: se arma el enlace con lo que guardo Auth.
      const guardados = filas(`
        select 'users' de, recovery_token valor from auth.users where email = ${lit(olvidona.email)}
        union all select 'one_time_tokens', o.token_hash from auth.one_time_tokens o join auth.users u on u.id = o.user_id
          where u.email = ${lit(olvidona.email)} and o.token_type::text = 'recovery_token'`);
      console.log(`      lo guardado: ${guardados.map((g) => `${g.de} ${String(g.valor).startsWith("pkce_") ? "con pkce_" : "sin pkce_"} de ${String(g.valor ?? "").length}`).join(", ")}`);
      const vuelta = `/auth/callback-server?next=${encodeURIComponent(`/reset-password?next=${encodeURIComponent("/buscar?q=taza")}`)}`;
      let codigo = null;
      for (const token of [...new Set(guardados.map((g) => g.valor).filter(Boolean).flatMap((x) => [x, x.startsWith("pkce_") ? x.slice(5) : `pkce_${x}`]))]) {
        const r = await fetch(`${SUPA}/auth/v1/verify?token=${encodeURIComponent(token)}&type=recovery&redirect_to=${encodeURIComponent("http://127.0.0.1:3000")}`, { redirect: "manual" });
        const llego = new URL(r.headers.get("location") ?? "http://x.invalid");
        codigo = llego.searchParams.get("code");
        const falla = new URLSearchParams(llego.hash.slice(1));
        console.log(`      Auth contesto ${r.status}: ${codigo ? "con codigo para la app" : `${falla.get("error_code") ?? "sin codigo"} · ${falla.get("error_description") ?? corto(llego.hash.replace(/=[^&]+/g, "=…"), 120)}`}`);
        if (codigo) break;
      }
      if (codigo) {
        await t.ir(`${vuelta}&code=${codigo}`);
      } else {
        // Sin enlace: la misma sesion de recuperacion, sacada con el codigo de seis cifras del correo.
        const r = await fetch(`${SUPA}/auth/v1/verify`, {
          method: "POST",
          headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ type: "recovery", email: olvidona.email, token: await codigoPara(olvidona.email) }),
        });
        const abierta = await r.json();
        exigir(abierta.access_token, `ni con el codigo del correo: ${r.status} ${corto(abierta.msg ?? abierta.error_description ?? "", 120)}`);
        const valor = `base64-${Buffer.from(JSON.stringify(abierta)).toString("base64url")}`;
        const trozos = valor.match(/.{1,3000}/g);
        await t.ctx.addCookies(trozos.map((value, i) => ({ name: trozos.length === 1 ? "sb-127-auth-token" : `sb-127-auth-token.${i}`, value, url: BASE })));
        console.log("      el enlace no se pudo armar: la sesion de recuperacion se puso con el codigo del correo");
        await t.ir(`/reset-password?next=${encodeURIComponent("/buscar?q=taza")}`);
      }
      await t.page.waitForURL(/\/reset-password/, { timeout: 30_000 });
      await arbol(t, "cambiar contrasena", "main", 1_600);
      await t.revisar("cambiar-contrasena");
      const [una1, dos] = [t.page.getByLabel("Nueva contraseña"), t.page.getByLabel("Confirmar contraseña")];
      const guardar = t.page.getByRole("button", { name: /Guardar contraseña/ });
      await una1.fill(nueva);
      await dos.fill(`${nueva}x`);
      await guardar.click();
      await t.page.getByText("Las contraseñas no coinciden.").waitFor({ timeout: 10_000 });
      await una1.fill(olvidona.password);
      await dos.fill(olvidona.password);
      await guardar.click();
      await aviso().waitFor();
      await t.page.waitForTimeout(1_500);
      const misma = corto(await aviso().innerText(), 140);
      await una1.fill(nueva);
      await dos.fill(nueva);
      await guardar.click();
      await t.page.waitForURL((u) => !u.pathname.startsWith("/reset-password"), { timeout: 30_000 });
      await t.quieta();
      return `la misma de antes: «${misma}»; cae en ${t.ruta}`;
    });

    await paso("Entrar con la nueva y que la vieja ya no sirva", t, async () => {
      await t.ctx.clearCookies({ name: /^sb-/ });
      await t.ir("/login");
      await intentar(olvidona.email, olvidona.password);
      await aviso().waitFor();
      exigir(/incorrect/i.test(await aviso().innerText()), await aviso().innerText());
      await t.entrar({ ...olvidona, password: nueva });
      return t.ruta;
    });

    await paso("Enlace de la contrasena vencido o ya usado", t, async () => {
      await t.ctx.clearCookies({ name: /^sb-/ });
      const vuelta = `/auth/callback-server?next=${encodeURIComponent(`/reset-password?next=${encodeURIComponent("/buscar?q=taza")}`)}`;
      await t.ir(`${vuelta}&error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`);
      const uno = `${t.ruta}: «${corto(await t.textoVisible("main"), 260)}»`;
      await t.revisar("enlace-vencido");
      exigir(/venció|ya se usó/i.test(uno), uno);
      await t.ir("/reset-password");
      const dos = `sin enlace, /reset-password dice «${corto(await t.textoVisible("main"), 160)}»`;
      await t.ir("/auth/callback-server?next=%2F&error=access_denied");
      const tres = `si cancela con Google: ${t.ruta} «${corto(await aviso().innerText().catch(() => "sin aviso"), 160)}»`;
      return `${uno} ;; ${dos} ;; ${tres}`;
    });

    const otro = await abrir("Teresa, abre el correo en su computadora", { escritorio: true, ubicacion: false });
    await paso("Pedir el enlace en un aparato y abrirlo en otro: hay como seguir", otro, async () => {
      await otro.ir(`/auth/callback-server?next=${encodeURIComponent("/reset-password?next=%2F")}&code=00000000-0000-4000-8000-000000000000`);
      await otro.revisar("enlace-en-otro-aparato");
      const texto = corto(await otro.textoVisible("body"), 300);
      const salidas = await salidasDe(otro);
      exigir(salidas.some((x) => /> \/|forgot-password|register|localhost:3000\/?$/.test(x)), `dice «${texto}» y solo ofrece ${salidas.join(" / ")}`);
      return `«${texto}»; salidas: ${salidas.join(" / ")}`;
    });

    await paso("Con la sesion abierta, el acceso y el registro no estorban", t, async () => {
      await t.ir("/login");
      if (t.ruta.startsWith("/login")) await t.entrar({ ...olvidona, password: nueva });
      const cayo = [];
      for (const ruta of ["/login", "/register", "/login?next=%2Fbuscar%3Fq%3Dtaza"]) {
        await t.ir(ruta);
        cayo.push(`${ruta} > ${t.ruta}`);
        exigir(!/^\/(login|register)/.test(t.ruta), `${ruta} se queda en ${t.ruta}`);
      }
      return cayo.join("; ");
    });

    const n = await abrir("Clara, con destino");
    await paso("Direccion con destino al entrar", n, async () => {
      const cayo = [];
      for (const [destino, debe] of [["/buscar?q=taza&category=hogar", "/buscar?q=taza&category=hogar"], ["/configuracion", "/configuracion"], ["https://example.com/x", "/"], ["//example.com", "/"], ["/login?next=/perfil", "/"]]) {
        await n.ctx.clearCookies({ name: /^sb-/ });
        await n.ir(`/login?next=${encodeURIComponent(destino)}`);
        await n.entrar(clienta);
        cayo.push(`${destino} > ${n.ruta}`);
        exigir(n.page.url().startsWith(BASE) && n.ruta === debe, `con ${destino} cayo en ${n.ruta}`);
      }
      return cayo.join("; ");
    });

    await paso("Muchos intentos seguidos", n, async () => {
      await n.ctx.clearCookies({ name: /^sb-/ });
      await n.ir("/login");
      const aqui = n.page.locator('[role="alert"]:not(#__next-route-announcer__):visible').first();
      doble.estricto = true;
      let dice = "";
      let vueltas = 0;
      try {
        for (; vueltas < 7 && !/Demasiados/.test(dice); vueltas++) {
          await n.page.locator("#email").fill(topes.email);
          await n.page.locator("#password").fill(`mala-${vueltas}`);
          await n.page.locator('button[type="submit"]').first().click();
          await n.page.waitForTimeout(1_600);
          dice = corto(await aqui.innerText().catch(() => ""), 160);
        }
      } finally {
        doble.estricto = false;
      }
      exigir(/Demasiados intentos/.test(dice), `tras ${vueltas} intentos dice «${dice}»`);
      return `al intento ${vueltas}: «${dice}»`;
    });

    const i = await abrir("Iris, desde Instagram");
    await paso("Acceso dentro del navegador de Instagram", i, async () => {
      await i.ctx.addInitScript(() => Object.defineProperty(navigator, "userAgent", { get: () => "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22A Instagram 350.0.0.0 (iPhone16,2; iOS 18_0; es_MX)" }));
      await i.ir("/login");
      await i.revisar("acceso-en-instagram");
      return corto(await i.textoVisible("main"), 420);
    });
  });

/* ---------- 8. Las demas paginas ---------- */

const lasDemasPaginas = () =>
  bloque("Las demas paginas", async (abrir) => {
    const v = await abrir("Visita sin cuenta", { ubicacion: false });
    const abrirEn = async (t, ruta) => {
      const r = await t.page.goto(`${BASE}${ruta}`, { timeout: 60_000 });
      await t.quieta();
      const titulo = await t.page.locator("h1").first().innerText({ timeout: 1_500 }).catch(() => "sin h1");
      return { estado: r?.status(), ruta: t.ruta, h1: corto(titulo, 60), titulo: corto(await t.page.title(), 70), texto: await t.textoVisible("body") };
    };

    const ABIERTAS = ["/terminos", "/privacidad", "/centro-de-ayuda", "/eliminar-cuenta", "/cuenta-eliminada", "/comunidades"];
    for (const ruta of ABIERTAS) {
      await paso(`Sin cuenta: ${ruta}`, v, async () => {
        const o = await abrirEn(v, ruta);
        exigir(o.estado === 200 && o.ruta.startsWith(ruta === "/comunidades" ? "/?feed=comunidades" : ruta), `contesta ${o.estado} y queda en ${o.ruta}`);
        exigir(o.texto.length > 120, `casi vacia: «${o.texto}»`);
        const informe = await v.revisar(`sin-cuenta-${ruta.slice(1)}`);
        if (["/centro-de-ayuda", "/cuenta-eliminada", "/comunidades"].includes(ruta)) await arbol(v, ruta, "body", 3_600);
        const anclas = await v.page.locator('a[href^="#"]').evaluateAll((es) => es.map((e) => e.getAttribute("href")).filter((h) => h.length > 1 && !document.getElementById(decodeURIComponent(h.slice(1)))));
        exigir(!anclas.length, `enlaces a secciones que no existen: ${anclas.join(", ")}`);
        exigir(informe.sobra <= 0 && !informe.restos.length && !informe.rotas.length, `se sale ${informe.sobra}px, restos ${informe.restos}, rotas ${informe.rotas}`);
        return `«${o.titulo}», h1 «${o.h1}»`;
      });
    }

    await paso("Sin cuenta: lo que manda al acceso", v, async () => {
      const cayo = [];
      for (const ruta of ["/acerca-de", "/mapa", "/rankings", "/buscar", "/proximamente", "/esto-no-existe", "/comida/esto-no-existe"]) {
        const o = await abrirEn(v, ruta);
        cayo.push(`${ruta} > ${o.estado} ${o.ruta}`);
      }
      // El muro es una decision de la app (lib/auth/acceso-invitado.ts): aqui se mira que conserve a donde iba.
      exigir(cayo.every((x) => /\/login\?next=%2F/.test(x)), cayo.join("; "));
      return cayo.join("; ");
    });

    await paso("Buscadores: robots y mapa del sitio", null, async () => {
      const [robots, mapa] = await Promise.all(["/robots.txt", "/sitemap.xml"].map(async (r) => {
        const x = await fetch(`${BASE}${r}`, { redirect: "manual" });
        return { estado: x.status, texto: await x.text() };
      }));
      exigir(robots.estado === 200 && mapa.estado === 200, `robots ${robots.estado}, mapa ${mapa.estado}`);
      return `${(mapa.texto.match(/<loc>/g) ?? []).length} direcciones en el mapa`;
    });

    const t = await abrir("Mari, pasea");
    await sesion(t, mari);
    for (const ruta of ["/acerca-de", "/rankings", "/mapa", "/comunidades", "/proximamente", "/favoritos", "/buscar/usuarios?q=rosa"]) {
      await paso(`Con cuenta: ${ruta}`, t, async () => {
        const o = await abrirEn(t, ruta);
        await t.revisar(`con-cuenta-${ruta.slice(1).replace(/\W+/g, "-")}`);
        if (["/acerca-de", "/rankings", "/mapa", "/proximamente"].includes(ruta)) await arbol(t, ruta, "main", 2_600);
        exigir(o.estado === 200, `contesta ${o.estado}`);
        return `queda en ${o.ruta}, «${o.titulo}», h1 «${o.h1}»`;
      });
    }

    await paso("Con cuenta: una direccion que no existe", t, async () => {
      const o = await abrirEn(t, "/esto-no-existe");
      await t.revisar("direccion-que-no-existe");
      exigir(o.estado === 404, `contesta ${o.estado}`);
      await t.page.getByRole("link", { name: /Volver al inicio/ }).first().click();
      await t.page.waitForURL((u) => u.pathname === "/", { timeout: 15_000 });
      await t.quieta();
      return corto(o.texto, 160);
    });

    await paso("Pestanas del inicio con cuenta", t, async () => {
      const dichos = [];
      for (const [pestana, debe] of [["Siguiendo", /feed=following/], ["Solicitudes", /feed=solicitudes/], ["Comunidades", /feed=comunidades/], ["Para ti", /^\/$/]]) {
        const liga = t.page.getByRole("link", { name: pestana, exact: true }).first();
        const llega = (ms) => t.page.waitForURL((u) => debe.test(u.pathname + u.search), { timeout: ms }).then(() => true, () => false);
        await liga.click();
        if (!(await llega(15_000))) {
          // Paso una vez en Safari el 28-dic. Sigue siendo falla; esto dice si se perdio el toque o si la liga no abre.
          await liga.click();
          exigir(false, `«${pestana}» no abrio en 15 s; con otro toque ${(await llega(10_000)) ? "si" : "tampoco"}`);
        }
        await t.quieta();
        await t.revisar(`con-cuenta-pestana-${pestana.toLowerCase().replace(/ /g, "-")}`);
        dichos.push(`${pestana}: «${corto((await t.textoVisible("main")).replace(/^Para ti Siguiendo Solicitudes Comunidades/, ""), 170)}»`);
      }
      return dichos.join(" ;; ");
    });

    await paso("Con prisa: categoria en Inicio, jalar para actualizar, Chat y otra vez Inicio: abre", t, async () => {
      await t.ir("/");
      const chip = aLaVista(t.page.locator("#cat-hogar"));
      await chip.click();
      await t.page.waitForURL((u) => u.searchParams.get("cats") === "hogar");
      await t.page.waitForFunction(() => window.scrollY === 0);
      const jalon = await jalarParaActualizar(t);
      exigir(jalon.pidio, "se jalo y se solto, y la app no actualizo");
      exigir(!jalon.sigue, `sigue «Actualizando» a los ${jalon.ms} ms`);
      const sigueElegida = await aLaVista(t.page.locator('#cat-hogar[aria-pressed="true"]')).waitFor({ timeout: TOPE_DE_PANTALLA }).then(() => true, () => false);
      exigir(sigueElegida, "al actualizar se perdio la categoria");
      const dichos = await chatEInicio(t, chip);
      return `actualizar ${jalon.giro ? `${jalon.ms} ms` : "sin que se viera girar"}; ${dichos.join(", ")}`;
    });

    await paso("«Ver más» de un carrusel", t, async () => {
      await t.ir("/");
      await t.page.getByRole("link", { name: "Ver más" }).nth(1).click();
      await t.page.waitForURL(/\/buscar/, { timeout: 15_000 });
      await t.quieta();
      await t.page.locator('a[id^="product-"]').first().waitFor({ timeout: TOPE_DE_PANTALLA }).catch(() => {});
      const cuantas = await t.page.locator('a[id^="product-"]').count();
      exigir(cuantas > 0, `${t.ruta} sale vacia: ${corto(await t.textoVisible("main"), 200)}`);
      await t.page.goBack();
      await t.quieta();
      exigir(t.ruta === "/", `«atras» deja en ${t.ruta}`);
      return `${cuantas} resultados`;
    });

    await paso("Enlaces de las paginas de ayuda y legales", t, async () => {
      const enlaces = new Map();
      for (const ruta of ["/centro-de-ayuda", "/terminos", "/privacidad", "/eliminar-cuenta", "/acerca-de", "/configuracion", "/"]) {
        await t.ir(ruta);
        for (const h of await t.page.locator("a[href]").evaluateAll((es) => es.map((e) => e.getAttribute("href")))) if (h && !h.startsWith("#") && !enlaces.has(h)) enlaces.set(h, ruta);
      }
      const suyas = await galletas(t);
      const rotos = [];
      let probados = 0;
      for (const [h, desde] of enlaces) {
        if (!h.startsWith("/") || /\/product|\/vendedor\/|^\/(ropa|tecnologia|belleza)\//.test(h)) continue;
        probados++;
        const r = await fetch(`${BASE}${h}`, { headers: { Cookie: suyas } }).catch(() => ({ status: 0 }));
        if (r.status >= 400 || !r.status) rotos.push(`${h} (${r.status}) desde ${desde}`);
      }
      console.log(`      de fuera: ${[...enlaces.keys()].filter((h) => !h.startsWith("/")).slice(0, 25).join(" ")}`);
      exigir(!rotos.length, `rotos: ${rotos.join("; ")}`);
      return `${probados} enlaces probados`;
    });
  });

/* ---------- 9. En computadora ---------- */

const enComputadora = () =>
  bloque("En computadora", async (abrir) => {
    const a = await abrir("Ana, en su computadora", { escritorio: true, ubicacion: false });
    await paso("Computadora: inicio sin cuenta", a, async () => {
      await a.ir("/");
      await arbol(a, "computadora: inicio sin cuenta", "body", 3_600);
      await a.revisar("computadora-inicio-sin-cuenta");
      const boton = await a.page.locator("#home-create-account").first().isVisible();
      exigir(boton, "no ofrece crear cuenta");
      await bajarTodo(a);
      exigir(await a.page.getByText("No hay más productos por ahora").first().isVisible(), "no dice que se acabo");
    });

    const t = await abrir("Mari, en su computadora", { escritorio: true });
    await sesion(t, mari);
    await paso("Computadora: inicio y buscar con cuenta", t, async () => {
      await t.revisar("computadora-inicio");
      await t.ir("/buscar?q=taza");
      await t.revisar("computadora-buscar");
      exigir(/Taza de barro/.test(await t.textoVisible("main")), "no sale la taza");
    });

    // A 375 px es el 6.2b de comprar.mjs.
    await paso("Computadora, con prisa: categoria en Inicio, publicacion, guardarla, atras, Chat y otra vez Inicio: abre", t, async () => {
      await t.ir("/");
      const chip = aLaVista(t.page.locator("#cat-hogar"));
      await chip.click();
      await t.page.waitForURL((u) => u.searchParams.get("cats") === "hogar");
      const tarjeta = aLaVista(t.page.locator('a[id^="product-"][href^="/hogar/"]'));
      const ficha = await tarjeta.getAttribute("href");
      const { id } = una(`select id from public.products_services where slug = ${lit(ficha.split("/").pop())}`);
      const guardada = () => !!una(`select 1 si from public.favorites where usuario_id = ${lit(mari.id)} and producto_id = ${lit(id)}`);
      exigir(!guardada(), "esa publicacion ya estaba guardada");
      await tarjeta.click();
      await t.page.waitForURL((u) => u.pathname === ficha);
      try {
        await t.page.locator('[data-interaccion-control="guardar"]:visible').first().click();
        for (let i = 0; i < 40 && !guardada(); i++) await esperar(250);
        exigir(guardada(), "no se guardo");
        await t.quieta();
        const t0 = Date.now();
        const dichos = [await tardaEnSalir(t, "atras", atras(t), chip)];
        exigir(new URL(t.page.url()).searchParams.get("cats") === "hogar", `«atras» deja en ${t.ruta}`);
        dichos.push(...(await chatEInicio(t, chip)));
        return `${dichos.join(", ")}; toda la vuelta en ${Math.round((Date.now() - t0) / 1000)} s`;
      } finally {
        psql(`delete from public.favorites where usuario_id = ${lit(mari.id)} and producto_id = ${lit(id)};`);
      }
    });

    await paso("Computadora: filtros y pagina 2", t, async () => {
      await t.ir("/buscar?q=bulto");
      const sigue = t.page.getByRole("link", { name: "Siguiente" });
      await sigue.scrollIntoViewIfNeeded();
      await sigue.click();
      await t.page.waitForURL(/page=2/, { timeout: 15_000 });
      await t.page.waitForTimeout(2_500);
      const primera = await t.page.evaluate(() => [...document.querySelectorAll('main a[id^="product-"]')].findIndex((e) => e.getBoundingClientRect().bottom > 80) + 1);
      const lugar = await altura(t);
      await t.tocarHasta(t.page.locator('[data-testid="discovery-filters-trigger"]:visible').first(), t.page.getByRole("button", { name: "Cerrar filtros" }));
      const hoja = t.page.getByRole("dialog").last();
      await t.revisar("computadora-filtros");
      await hoja.getByLabel("Precio máximo").fill("60");
      await hoja.getByRole("button", { name: "Aplicar" }).click();
      await t.page.waitForURL(/price_max=60/, { timeout: 15_000 });
      await t.quieta();
      const debe = una("select count(*)::int n from public.products_services where estatus = 'disponible' and titulo like '%bulto%' and precio <= 60").n;
      const texto = await t.textoVisible("main");
      exigir(new RegExp(`\\b${debe} resultados`).test(texto), `debian ser ${debe}: ${corto(texto, 160)}`);
      exigir(!new URL(t.page.url()).searchParams.has("page"), "se queda en la pagina 2 al filtrar");
      exigir(primera === 1, `la pagina 2 queda en ${lugar}px: lo primero que se ve es el resultado ${primera}`);
      return `${debe} resultados con el filtro`;
    });

    await paso("Computadora: textos largos", t, async () => {
      const mal = [];
      for (const [ruta, nombre] of [[fichaDe(P.larga), "ficha-larga"], [`/vendedor/${larga.id}`, "tienda-larga"], ["/buscar?q=sala%20esquinera", "buscar-larga"]]) {
        await t.ir(ruta);
        const informe = await t.revisar(`computadora-${nombre}`);
        if (informe.sobra > 0) mal.push(`${nombre} se sale ${informe.sobra}px: ${informe.culpables.join(" | ")}`);
        if (informe.fuera.length) mal.push(`${nombre} deja fuera de la pantalla ${informe.fuera.slice(0, 8).join(" | ")}`);
        if (informe.tapados.length) mal.push(`${nombre} tapa ${informe.tapados.slice(0, 3).join(" | ")}`);
      }
      exigir(!mal.length, mal.join(" ;; "));
    });

    await paso("Computadora: ficha", t, async () => {
      await t.ir(fichaDe(P.taza));
      await arbol(t, "computadora: ficha", "main", 3_600);
      await t.revisar("computadora-ficha");
      const texto = await t.textoVisible("main");
      exigir(/\$180/.test(texto) && texto.includes(P.taza.titulo), corto(texto, 260));
    });

    await paso("Computadora: compartir una publicacion", t, async () => {
      const mas = t.page.getByRole("button", { name: /M[aá]s opciones/ }).locator("visible=true").first();
      if (await mas.isVisible().catch(() => false)) await mas.click();
      const compartir = t.page.getByRole("button", { name: /Compartir/ }).or(t.page.getByRole("menuitem", { name: /Compartir/ })).locator("visible=true").first();
      const hay = await compartir.waitFor({ timeout: 4_000 }).then(() => true, () => false);
      const botones = await t.page.locator("main button:visible, main a:visible").evaluateAll((es) => es.map((e) => (e.getAttribute("aria-label") || e.innerText).replace(/\s+/g, " ").trim()).filter(Boolean));
      exigir(hay, `no hay como compartir; botones: ${[...new Set(botones)].slice(0, 16).join(" / ")}`);
    });

    await paso("Computadora: tienda", t, async () => {
      await t.ir(`/vendedor/${rosa.id}`);
      await t.revisar("computadora-tienda");
      exigir((await t.textoVisible("main")).includes(`Barro y Maíz ${SUF}`), "no sale la tienda");
    });

    const e = await abrir("Elena, se registra en su computadora", { escritorio: true, ubicacion: false });
    await paso("Computadora: registro y bienvenida saltando todo", e, async () => {
      await e.ir("/register");
      await e.revisar("computadora-registro");
      await registrar(e, correoNuevo("elena"), "Elena Escritorio");
      await e.page.waitForURL(/\/bienvenida/, { timeout: 20_000 });
      await e.revisar("computadora-bienvenida");
      await e.page.getByText("Quiero comprar", { exact: true }).click();
      await boton(e, "Continuar").click();
      const recorrido = [];
      await enPaso(e, "usuario");
      for (let i = 0; i < 12 && !/\/listo/.test(e.ruta); i++) recorrido.push(await omitirPaso(e));
      await e.quieta();
      await e.revisar("computadora-bienvenida-listo");
      await boton(e, "Entrar a VICINO").click();
      await e.page.waitForURL((u) => !u.pathname.startsWith("/completar-perfil"), { timeout: 45_000 });
      await e.quieta();
      await e.revisar("computadora-recien-llegada");
      exigir(e.ruta === "/", `cayo en ${e.ruta}`);
      return recorrido.join(" > ");
    });
  });

/* ---------- 10. De noche y sin senal ---------- */

const deNocheYSinSenal = () =>
  bloque("Modo oscuro y sin conexion", async (abrir) => {
    const g = await abrir("Gabi, de noche, sin cuenta", { tema: "dark", ubicacion: false });
    await ponerDeNoche(g);
    const t = await abrir("Mari, de noche", { tema: "dark" });
    await sesion(t, mari);
    await paso("Poner el modo oscuro desde el menu y que se quede", t, async () => {
      const fondo = () => t.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      const antes = await fondo();
      const interruptor = t.page.getByLabel("Modo oscuro").locator("visible=true").first();
      const menu = t.page.getByRole("button", { name: "Menú de cuenta" }).locator("visible=true").first();
      for (let i = 0; i < 5 && !(await interruptor.isVisible().catch(() => false)); i++) {
        await tocarEnSuLugar(t, menu);
        await t.page.waitForTimeout(1_500);
      }
      await interruptor.click();
      await t.page.waitForTimeout(900);
      await t.revisar("noche-menu", { completa: false });
      const puesto = await fondo();
      await t.page.reload();
      await t.quieta();
      const recargado = await fondo();
      exigir(puesto !== antes && recargado === puesto, `fondo ${antes} > ${puesto} > al recargar ${recargado}`);
      return `fondo ${antes} > ${puesto}`;
    });
    await ponerDeNoche(t);
    for (const [quien, ruta, nombre] of [[g, "/", "inicio-sin-cuenta"], [g, "/login", "acceso"], [g, "/register", "registro"], [t, "/", "inicio"], [t, fichaDe(P.taza), "ficha"], [t, `/vendedor/${rosa.id}`, "tienda"], [t, "/buscar?q=taza", "buscar"]]) {
      await paso(`De noche: ${nombre}`, quien, async () => {
        await quien.ir(ruta);
        await quien.revisar(`noche-${nombre}`);
        const fondo = await quien.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        const malos = await pocoContraste(quien);
        exigir(!malos.length, `no se lee (menos de 3:1) con fondo ${fondo}: ${malos.join(" ; ")}`);
        return `fondo ${fondo}`;
      });
    }
    const dia = await abrir("Mari, de dia");
    await sesion(dia, mari);
    for (const [ruta, nombre] of [["/", "inicio"], [fichaDe(P.taza), "ficha"], [`/vendedor/${rosa.id}`, "tienda"]]) {
      await paso(`De dia: ${nombre}`, dia, async () => {
        await dia.ir(ruta);
        const malos = await pocoContraste(dia);
        exigir(!malos.length, `no se lee (menos de 3:1): ${malos.join(" ; ")}`);
      });
    }

    const avisoSinSenal = () => dia.page.locator('[role="status"], h1, h2').filter({ hasText: /(Sin|Sigues sin) conexión/ }).first();
    await paso("Sin senal en una ficha: lo dice y al volver sigue todo", dia, async () => {
      await dia.ir(fichaDe(P.cafe));
      await dia.page.evaluate(() => window.scrollTo({ top: 300, behavior: "instant" }));
      const antes = await altura(dia);
      await dia.ctx.setOffline(true);
      let pantalla = "";
      try {
        await avisoSinSenal().waitFor({ timeout: 8_000 });
        pantalla = corto(await avisoSinSenal().locator("xpath=..").innerText(), 200);
      } finally {
        await dia.ctx.setOffline(false);
      }
      await avisoSinSenal().waitFor({ state: "hidden", timeout: 10_000 });
      const despues = await altura(dia);
      const corazon = dia.page.locator('[data-interaccion-control="guardar"]:visible').first();
      await corazon.click();
      await dia.page.waitForTimeout(2_000);
      const guardada = !!una(`select 1 si from public.favorites where usuario_id = ${lit(mari.id)} and producto_id = ${lit(P.cafe.id)}`);
      exigir(guardada, "al volver la senal, guardar ya no funciona");
      exigir(Math.abs(antes - despues) < 5, `estaba en ${antes}px y quedo en ${despues}px`);
      return `«${pantalla}»`;
    });

    const pili = await abrir("Pili, se queda sin senal al registrarse", { ubicacion: false });
    await paso("Sin senal, tocar «Reintentar»: no se pierde lo escrito", pili, async () => {
      await pili.ir("/register");
      await llenarRegistro(pili, { nombre: "Pili Sin Señal", correo: correoNuevo("pili"), password: claveNueva() });
      await pili.ctx.setOffline(true);
      let quedo = "";
      try {
        const otraVez = pili.page.getByRole("button", { name: "Reintentar", exact: true });
        await otraVez.waitFor({ timeout: 8_000 });
        await otraVez.click();
        await pili.page.waitForTimeout(3_000);
        quedo = `${rutaCorta(pili.page.url())} «${corto(await pili.textoVisible("body").catch(() => "sin pagina"), 160)}»`;
      } finally {
        await pili.ctx.setOffline(false);
      }
      await pili.page.waitForTimeout(6_000);
      const sola = await pili.page.locator("#nombre").isVisible().catch(() => false);
      if (!sola) await pili.ir("/register");
      const queda = [await pili.page.locator("#nombre").inputValue(), await pili.page.locator("#email").inputValue()];
      exigir(queda[0] === "Pili Sin Señal", `«Reintentar» deja en ${quedo}; al volver la senal la pagina ${sola ? "regresa sola" : "no regresa sola"} y los campos traen ${JSON.stringify(queda)}`);
      return `queda ${quedo}`;
    });
  });

/* ---------- 11. Registro y bienvenida con prisa ---------- */

const PREGUNTAS = { usuario: "Elige tu ID de usuario", nombre: "¿Cómo te llamas?", foto: "Agrega tu foto", descripcion: "Cuéntanos de ti" };

const registroConPrisa = () =>
  bloque("Registro y bienvenida con el atras y el adelante del telefono", async (abrir) => {
    for (const [donde, clavePersona, nombre, opciones] of [["", "berta", "Berta Regresa", {}], ["Computadora: ", "bruno", "Bruno Regresa", { escritorio: true }]]) {
      const b = await abrir(`${nombre.split(" ")[0]}, con prisa`, { ubicacion: false, ...opciones });
      const correo = correoNuevo(clavePersona);
      const password = claveNueva();
      const pregunta = (cual) => encabezado(b, PREGUNTAS[cual]);

      await paso(`${donde}atras y adelante con el codigo pedido: sigue la pantalla del codigo`, b, async () => {
        await b.ir("/login");
        const alRegistro = b.page.getByRole("link", { name: /Regístrate/ });
        await alRegistro.click();
        await b.page.waitForURL(/\/register/);
        const desde = Date.now() - 2_000;
        await llenarRegistro(b, { nombre, correo, password });
        await boton(b, "Crear cuenta").click();
        await encabezado(b, "Revisa tu correo").waitFor({ timeout: 45_000 });
        const dichos = [await tardaEnSalir(b, "atras, al acceso", atras(b), aLaVista(alRegistro)), await tardaEnSalir(b, "adelante, al codigo", adelante(b), encabezado(b, "Revisa tu correo"))];
        await casillas(b).fill(await codigoPara(correo, { desde }));
        await b.page.waitForURL(/\/confirmar-cuenta/, { timeout: 45_000 });
        return dichos.join(", ");
      });

      await paso(`${donde}atras y adelante entre las preguntas de la bienvenida: cada una abre y no se pierde lo escrito`, b, async () => {
        exigir(b.ruta.startsWith("/confirmar-cuenta"), "no se puede: fallo el registro");
        await boton(b, "Aceptar y continuar").waitFor();
        for (const casilla of await b.page.getByRole("checkbox").all()) await casilla.check();
        await boton(b, "Aceptar y continuar").click();
        await b.page.waitForURL(/\/bienvenida/, { timeout: 45_000 });
        await b.page.getByText("Quiero comprar", { exact: true }).click();
        const dichos = [
          await tardaEnSalir(b, "usuario", boton(b, "Continuar"), pregunta("usuario")),
          await tardaEnSalir(b, "nombre", boton(b, "Omitir"), pregunta("nombre")),
        ];
        const campo = b.page.locator("#onboarding-name");
        // Al cambiar de pregunta la app lleva el foco al titulo; escribir antes de eso se pierde y es la prisa del robot.
        await b.page.waitForFunction(() => document.activeElement?.tagName === "H1", null, { timeout: 5_000 }).catch(() => {});
        await campo.fill(`${nombre} Pronto`);
        dichos.push(await tardaEnSalir(b, "foto", boton(b, "Continuar"), pregunta("foto")), await tardaEnSalir(b, "descripcion", boton(b, "Omitir"), pregunta("descripcion")));
        for (const cual of ["foto", "nombre", "usuario"]) {
          dichos.push(await tardaEnSalir(b, `atras a ${cual}`, atras(b), pregunta(cual)));
          if (cual === "nombre") exigir((await campo.inputValue()) === `${nombre} Pronto`, `al regresar el nombre dice «${await campo.inputValue()}»`);
        }
        for (const cual of ["nombre", "foto", "descripcion"]) dichos.push(await tardaEnSalir(b, `adelante a ${cual}`, adelante(b), pregunta(cual)));
        return dichos.join(", ");
      });

      await paso(`${donde}salir a media bienvenida y volver a entrar: sigue en la misma pregunta`, b, async () => {
        const vaEn = () => perfilDe(correo)?.onboarding_paso;
        for (let i = 0; i < 40 && vaEn() !== "descripcion"; i++) await esperar(250);
        exigir(vaEn() === "descripcion", `en la base va en «${vaEn()}»`);
        const dichos = [await tardaEnSalir(b, "abrir VICINO otra vez", () => b.page.goto(`${BASE}/`, { waitUntil: "commit" }), pregunta("descripcion"))];
        await b.ctx.clearCookies({ name: /^sb-/ });
        await b.ir("/login");
        await b.page.locator("#email").fill(correo);
        await b.page.locator("#password").fill(password);
        dichos.push(await tardaEnSalir(b, "entrar con su cuenta", b.page.locator('button[type="submit"]').first(), pregunta("descripcion")));
        exigir(perfilDe(correo).nombre === `${nombre} Pronto`, `en la base el nombre quedo «${perfilDe(correo).nombre}»`);
        return dichos.join(", ");
      });
    }
  });

/* ---------- todo ---------- */

try {
  const enFila = async (grupos) => {
    for (const g of grupos) await g();
  };
  await Promise.all([
    enFila([sinCuenta, laZona, laBusqueda, fichasYTienda, mapaYRankings]),
    enFila([crearCuentaNueva, loQuePideCuenta, enComputadora]),
    enFila([crearCuentaParaVender, volverAEntrar, lasDemasPaginas, deNocheYSinSenal, registroConPrisa]),
  ]);
} finally {
  const fallas = escribirResumen();
  await navegador.close();
  contador.close();
  contador.closeAllConnections?.();
  if (app?.pid) try { process.kill(-app.pid, "SIGTERM"); } catch { /* ya se habia apagado */ }
  process.exitCode = fallas ? 1 : 0;
}
