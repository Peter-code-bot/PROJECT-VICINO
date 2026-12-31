/**
 * Un telefono de 375x812 (o una computadora de 1280x800) por persona, y lo que se revisa en cada
 * pantalla. Todo lo que no sea esta maquina se corta y se apunta.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { instalarMapkitFalso } from "../../scripts/staging/mapkit-falso.mjs";
import { BASE, PUEBLA } from "./apoyo.mjs";

const require = createRequire(path.resolve("apps/web/package.json"));
const playwright = require("@playwright/test");

export const MOTOR = process.env.MOTOR ?? "chrome";
/** LENTO=1: cada peticion a la app o a la base tarda de 150 a 400 ms mas y, en Chrome, el procesador va tres veces mas lento. */
export const LENTO = process.env.LENTO === "1";
/** LENTO_DESDE=<como empieza un paso>: hasta ahi todo va a velocidad normal. Asi la vuelta lenta alcanza el final de un recorrido largo. */
const DESDE = process.env.LENTO_DESDE ?? "";
let frenando = LENTO && !DESDE;
/** Pone lento el procesador de cada pantalla abierta. */
const frenos = new Set();
async function empezarAFrenar() {
  frenando = true;
  await Promise.all([...frenos].map((freno) => freno().catch(() => {}))); // una pantalla ya cerrada no cuenta
  console.log("(de aqui en adelante, red y procesador lentos)");
}
const dormir = (ms) => new Promise((listo) => setTimeout(listo, ms));
export const SALIDA = path.resolve(process.env.SALIDA ?? "salida", MOTOR);
fs.mkdirSync(SALIDA, { recursive: true });

export const registro = { pasos: [], pantallas: [], paginaRota: [], consola: new Map(), respuestas: new Map(), ajenas: new Set(), blancos: new Map(), colas: new Map(), barras: new Map() };
/** Lo que tapan el reloj y la raya de gestos en un Android de orilla a orilla. Solo Chrome sabe simularlo. BARRAS=0 lo apaga. */
const BARRAS = process.env.BARRAS !== "0" && MOTOR !== "webkit" ? { arriba: 48, abajo: 24 } : null;
const sumar = (mapa, clave) => mapa.set(clave, (mapa.get(clave) ?? 0) + 1);

export async function abrirNavegador() {
  return MOTOR === "webkit" ? playwright.webkit.launch() : playwright.chromium.launch({ channel: "chrome" });
}

const LUGARES = [{ consulta: "parque", displayLines: ["Parque de prueba", "Puebla, México"], lat: 19.0433, lng: -98.198, countryCode: "MX" }];
const INVERSAS = [
  { lat: 19.0433, lng: -98.198, radioKm: 0.5, place: { subLocality: "Centro", locality: "Puebla", postCode: "72000", formattedAddress: "Parque de prueba, Centro, 72000 Puebla, Pue., México", countryCode: "MX" } },
  { lat: PUEBLA.lat, lng: PUEBLA.lng, radioKm: 6, place: { subLocality: "Centro", locality: "Puebla", postCode: "72000", formattedAddress: "Centro, 72000 Puebla, Pue., México", countryCode: "MX" } },
];

/** Corre en la pagina: cada aviso flotante sale por la consola, tambien si se va en un segundo. */
function escucharAvisos() {
  const dichos = new WeakMap();
  const mirar = () => {
    for (const t of document.querySelectorAll("[data-sonner-toast]")) {
      const texto = (t.innerText || "").replace(/\s+/g, " ").trim();
      if (!texto || dichos.get(t) === texto) continue;
      dichos.set(t, texto);
      console.info(`AVISO ${t.getAttribute("data-type") ?? ""} · ${texto}`);
    }
  };
  document.addEventListener("DOMContentLoaded", () =>
    new MutationObserver(mirar).observe(document.documentElement, { childList: true, subtree: true, characterData: true }),
  );
}

/**
 * Lo que una persona ve y un robot no: la pantalla vacia. El robot se desplaza solo hasta lo que
 * toca, asi que nunca se entera. Avisa cuando, medio segundo o mas, no hay nada fuera del
 * encabezado y de la barra de abajo; el esqueleto de carga cuenta como algo.
 */
function vigilarBlancos() {
  let desde = 0, toque = "", dondeEmpezo = "", baja = 0;
  const COSAS = "h1,h2,h3,h4,p,span,li,label,td,dt,dd,time,strong,img,video,canvas,input,textarea,select,button,a,[role=status],[class*=pulse],[class*=skeleton],[class*=animate-spin]";
  const seVe = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 2 && r.height > 2 && r.bottom > 1 && r.top < innerHeight - 1 && r.right > 1 && r.left < innerWidth - 1 && (!e.checkVisibility || e.checkVisibility({ visibilityProperty: true }));
  };
  const algo = () => {
    for (const e of document.querySelectorAll(COSAS)) {
      if (e.closest("nav, [data-sonner-toaster], [data-sonner-toast]")) continue;
      const marco = e.closest("header, aside"); // el encabezado y la barra lateral de la app siguen ahi aunque la pantalla este vacia
      if (marco && !marco.closest("main, [role=dialog]")) continue;
      const vale = /^(IMG|VIDEO|CANVAS|INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || /pulse|skeleton|animate-spin/.test(String(e.getAttribute("class") ?? "")) || e.textContent.trim() !== "";
      if (vale && seVe(e)) return true;
    }
    // Lo que escribe el CSS («Abriendo…» al entrar a un chat) se lee en la pantalla aunque no este en el documento.
    for (const e of document.querySelectorAll("main, main *, [role=dialog], [role=dialog] *")) {
      const texto = getComputedStyle(e, "::before").content; // con comillas o sin ellas, segun el navegador
      if (/\p{L}{3}/u.test(texto) && !/^(none|normal|url|counters?|attr|(no-)?(open|close)-quote)\b/.test(texto) && seVe(e)) return true;
    }
    return false;
  };
  addEventListener("click", (ev) => { const b = ev.target?.closest?.("button,a,label,[role=button]"); toque = String(b?.innerText || b?.getAttribute?.("aria-label") || ev.target?.tagName || "").trim().replace(/\s+/g, " ").slice(0, 60); }, true);
  const termina = () => {
    const duro = Date.now() - desde; desde = 0;
    if (duro >= 500) console.log(`BLANCO ${dondeEmpezo} · ${duro >= 2000 ? "MAS DE 2 s" : "un momento"} · bajada ${baja} · ultimo toque «${toque}»`);
  };
  setInterval(() => {
    try {
      if (document.visibilityState !== "visible" || document.readyState !== "complete" || !document.body) { desde = 0; return; }
      if (algo()) { if (desde) termina(); return; }
      if (!desde) { desde = Date.now(); dondeEmpezo = location.pathname; baja = Math.round(scrollY); }
      else if (Date.now() - desde > 4000) termina();
    } catch { /* la pagina se estaba yendo */ }
  }, 150);
}

/**
 * Un Android de verdad pinta la app de orilla a orilla: el reloj queda encima de los primeros pixeles y la raya de
 * gestos encima de los ultimos. Avisa de cada boton que se queda ahi un segundo y que no se puede sacar bajando o subiendo.
 */
function vigilarBarras({ arriba, abajo }) {
  const CONTROL = "button, a[href], input, textarea, select, [role=button], [role=switch], label";
  const rato = new Map();
  const dichos = new Set();
  /** Si lo de adentro se puede mover, deja de estar debajo de la barra. */
  const seMueve = (e, orilla) => {
    let fijo = false;
    for (let p = e; p && p !== document.documentElement; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (p !== e && /auto|scroll/.test(s.overflowY) && p.scrollHeight > p.clientHeight + 2) {
        return !fijo && (orilla === "arriba" ? p.scrollTop > 1 : p.scrollTop + p.clientHeight < p.scrollHeight - 1);
      }
      if (s.position === "fixed") return false;
      if (s.position === "sticky") fijo = true;
    }
    if (fijo) return false;
    return orilla === "arriba" ? scrollY > 1 : scrollY + innerHeight < document.documentElement.scrollHeight - 1;
  };
  setInterval(() => {
    try {
      if (document.visibilityState !== "visible" || document.readyState !== "complete" || !document.body) return;
      const ahora = new Set();
      for (const [orilla, ys] of [["arriba", [arriba - 2, arriba / 2]], ["abajo", [innerHeight - abajo + 2, innerHeight - abajo / 2]]]) {
        for (const y of ys) {
          for (let x = 12; x < innerWidth; x += 24) {
            const control = document.elementFromPoint(x, y)?.closest(CONTROL);
            if (!control || control.disabled || seMueve(control, orilla)) continue;
            const r = control.getBoundingClientRect();
            // El fondo oscuro que cierra una ventana, o una tarjeta que llena la pantalla, tambien se tocan fuera de la barra.
            if (r.height > innerHeight * 0.5) continue;
            const nombre = (control.getAttribute("aria-label") || control.innerText || control.getAttribute("placeholder") || control.tagName).replace(/\s+/g, " ").trim().slice(0, 40);
            ahora.add(`${location.pathname} · ${orilla} · ${control.tagName.toLowerCase()} «${nombre}» de ${Math.round(r.top)} a ${Math.round(r.bottom)}`);
          }
        }
      }
      for (const cual of rato.keys()) if (!ahora.has(cual)) rato.delete(cual);
      for (const cual of ahora) {
        rato.set(cual, (rato.get(cual) ?? 0) + 1);
        if (rato.get(cual) === 3 && !dichos.has(cual)) { dichos.add(cual); console.log(`BARRA ${cual}`); }
      }
    } catch { /* la pagina se estaba yendo */ }
  }, 400);
}

/** Alto que le sobra a la pagina debajo de lo ultimo que se ve: es a donde se puede bajar y no hay nada. */
function colaEnBlanco() {
  const alto = document.documentElement.scrollHeight;
  if (alto <= innerHeight + 4) return 0;
  const listas = [...document.querySelectorAll("body *")].filter((e) => e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY));
  let fondo = 0;
  for (const e of document.querySelectorAll("h1,h2,h3,h4,p,span,li,label,time,strong,img,video,canvas,input,textarea,select,button,a,[class*=blur-],[class*=pulse],[class*=skeleton],[class*=animate-spin]")) { // el muro de una comunidad privada son figuras difuminadas; un esqueleto es algo que carga, no un hueco
    const r = e.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2 || listas.some((l) => l.contains(e))) continue;
    fondo = Math.max(fondo, r.bottom + scrollY);
  }
  return Math.max(0, Math.round(alto - fondo));
}

export class Telefono {
  /**
   * `escritorio`: ventana de 1280x800 con raton. `ubicacion: false`: llega sin zona elegida, como
   * quien abre VICINO por primera vez. `gps`: lo que contesta el telefono si la app pide su lugar
   * ({ latitude, longitude }); sin el, el permiso queda negado.
   */
  static async de(navegador, quien, { escritorio = false, ubicacion = true, gps = null, permisos = [], tema = "light" } = {}) {
    const t = new Telefono();
    t.quien = quien;
    t.ancho = escritorio ? 1280 : 375;
    t.avisos = [];
    t.leidos = 0;
    t.ctx = await navegador.newContext({
      ...(escritorio
        ? { viewport: { width: 1280, height: 800 } }
        : { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }),
      colorScheme: tema,
      locale: "es-MX",
      timezoneId: "America/Mexico_City",
      serviceWorkers: "block",
      acceptDownloads: true,
      ...(gps ? { geolocation: gps } : {}),
      permissions: [...(MOTOR === "chrome" ? ["clipboard-read", "clipboard-write"] : []), ...(gps ? ["geolocation"] : []), ...permisos],
    });
    if (ubicacion) await t.ctx.addCookies([{ name: "vicino_location", value: encodeURIComponent(`${PUEBLA.lat},${PUEBLA.lng}`), url: BASE }]);
    await t.ctx.addInitScript(escucharAvisos);
    await t.ctx.addInitScript(vigilarBlancos);
    const conBarras = BARRAS && !escritorio;
    if (conBarras) await t.ctx.addInitScript(vigilarBarras, BARRAS);
    await t.ctx.route(
      (url) => !["localhost", "127.0.0.1"].includes(url.hostname) && /^https?:$/.test(url.protocol),
      (route) => {
        registro.ajenas.add(new URL(route.request().url()).hostname);
        return route.abort();
      },
    );
    await instalarMapkitFalso(t.ctx, { lugares: LUGARES, inversas: INVERSAS });
    if (LENTO) {
      await t.ctx.route(
        (url) => ["localhost", "127.0.0.1"].includes(url.hostname),
        async (route) => {
          if (frenando) await dormir(150 + Math.random() * 250);
          await route.fallback().catch(() => {}); // la pagina se fue mientras esperaba
        },
      );
    }
    t.page = await t.ctx.newPage();
    t.page.setDefaultTimeout(LENTO ? 40_000 : 20_000);
    // Una sola conexion por pantalla: con dos, Chrome suelta las barras simuladas al cambiar de pagina.
    if (MOTOR !== "webkit") t.cdp = await t.ctx.newCDPSession(t.page);
    if (conBarras) {
      const { arriba, abajo } = BARRAS;
      await t.cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: arriba, topMax: arriba, bottom: abajo, bottomMax: abajo } });
    }
    if (LENTO && MOTOR !== "webkit") {
      const freno = () => t.cdp.send("Emulation.setCPUThrottlingRate", { rate: 3 });
      frenos.add(freno);
      if (frenando) await freno();
    }
    t.pendientes = new Map();
    t.page.on("request", (r) => t.pendientes.set(r, Date.now()));
    for (const fin of ["requestfinished", "requestfailed"]) t.page.on(fin, (r) => t.pendientes.delete(r));
    t.page.on("pageerror", (e) => registro.paginaRota.push(`${quien} en ${rutaCorta(t.page.url())}: ${e.message.slice(0, 300)}`));
    t.page.on("console", (m) => {
      const texto = m.text();
      if (texto.startsWith("AVISO ")) t.avisos.push(texto.slice(6));
      else if (texto.startsWith("BLANCO ")) {
        const que = `${t.ancho} · ${texto.slice(7).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<id>")}`;
        if (!registro.blancos.has(que)) console.log(`BLANCO | ${quien} | ${que}`);
        sumar(registro.blancos, que);
      }
      else if (texto.startsWith("BARRA ")) {
        const que = `${t.ancho} · ${texto.slice(6).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<id>").replace(/\/unirse\/[^ ]+/, "/unirse/<token>")}`;
        if (!registro.barras.has(que)) console.log(`BARRA | ${quien} | ${que}`);
        sumar(registro.barras, que);
      }
      else if (/Service Worker registration blocked|no se pudo registrar el service worker/.test(texto)) return;
      else if (m.type() === "error" || m.type() === "warning") sumar(registro.consola, `${m.type()} · ${quien} · ${rutaCorta(t.page.url())} · ${texto.slice(0, 260)}`);
    });
    t.page.on("response", (r) => {
      if (r.status() >= 400) sumar(registro.respuestas, `${r.status()} ${r.request().method()} ${rutaCorta(r.url())} · ${quien}`);
    });
    return t;
  }

  async ir(ruta) {
    const destino = ruta.startsWith("http") ? ruta : `${BASE}${ruta}`;
    // La app todavia iba a otra pagina (o a esta misma): se deja terminar y se pide otra vez.
    await this.page.goto(destino, { timeout: 60_000 }).catch(async (e) => {
      if (!/interrupted by another navigation|ERR_ABORTED/.test(e.message)) throw e;
      await this.page.waitForLoadState("load").catch(() => {});
      await this.page.waitForTimeout(500);
      await this.page.goto(destino, { timeout: 60_000 });
    });
    await this.quieta();
  }

  async quieta() {
    await this.page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await this.page.waitForTimeout(350);
    const cola = await this.page.evaluate(colaEnBlanco).catch(() => 0);
    const alto = this.ancho === 1280 ? 800 : 812;
    if (cola > alto * 0.5) {
      const que = `${this.ancho} · ${rutaCorta(this.page.url())} · sobran ${cola} px`;
      if (!registro.colas.has(que)) console.log(`COLA | ${this.quien} | ${que}`);
      sumar(registro.colas, que);
    }
  }

  get ruta() {
    const u = new URL(this.page.url());
    return u.pathname + u.search;
  }

  async entrar(cuenta) {
    await this.page.locator("#email").fill(cuenta.email);
    await this.page.locator("#password").fill(cuenta.password);
    await this.page.locator('button[type="submit"]').first().click();
    await this.page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 45_000 });
    await this.quieta();
  }

  /** Un toque antes de que React despierte se pierde: se repite hasta que aparezca lo esperado. */
  async tocarHasta(boton, visible) {
    await boton.waitFor({ timeout: 30_000 });
    for (let i = 0; i < 6; i++) {
      await boton.click();
      if (await visible.waitFor({ timeout: LENTO ? 8_000 : 3_000 }).then(() => true, () => false)) {
        // Un boton que no contesta al primer toque es una falla para quien lo usa: que no quede escondida.
        if (i) console.log(`   OJO hicieron falta ${i + 1} toques en ${String(boton).slice(0, 160)} (${rutaCorta(this.page.url())})`);
        return;
      }
    }
    throw new Error("se toco seis veces y no aparecio lo esperado");
  }

  async aviso(patron, ms = 25_000) {
    const hasta = Date.now() + ms;
    while (Date.now() < hasta) {
      const nuevo = this.avisos.slice(this.leidos).find((a) => patron.test(a));
      if (nuevo) {
        this.leidos = this.avisos.length;
        return nuevo;
      }
      await this.page.waitForTimeout(120);
    }
    throw new Error(`no salio el aviso ${patron}; salieron: ${JSON.stringify(this.avisos.slice(this.leidos))}`);
  }

  async foto(nombre, completa = true) {
    const n = String(registro.pantallas.length + 1).padStart(2, "0");
    const archivo = path.join(SALIDA, `${n}-${nombre}.png`);
    await this.page.screenshot({ path: archivo, fullPage: completa, animations: "disabled" }).catch(() => {});
    return archivo;
  }

  /**
   * Lo que se le pide a toda pantalla a 375 px: que no se salga por los lados, que cada boton se
   * pueda tocar, que no ensene restos de codigo y que los campos no provoquen el zoom del iPhone.
   */
  async revisar(nombre, { completa = true } = {}) {
    await this.quieta();
    const informe = await this.page.evaluate(async (ANCHO) => {
      const visible = (e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0;
      };
      const decir = (e) => `${e.tagName.toLowerCase()} «${(e.getAttribute("aria-label") || e.innerText || e.getAttribute("placeholder") || "").replace(/\s+/g, " ").trim().slice(0, 50)}»`;
      const sobra = Math.max(document.documentElement.scrollWidth, window.innerWidth) - ANCHO;
      const culpables =
        sobra > 0
          ? [...document.querySelectorAll("body *")]
              .filter((e) => visible(e) && e.getBoundingClientRect().right > ANCHO + 1)
              .slice(0, 6)
              .map((e) => `${decir(e)} hasta ${Math.round(e.getBoundingClientRect().right)}px`)
          : [];
      const antes = [window.scrollX, window.scrollY];
      const dialogos = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(visible);
      const raiz = dialogos.length ? dialogos[dialogos.length - 1] : document.body;
      const controles = [...raiz.querySelectorAll('button, a[href], [role="switch"], input:not([type="file"]):not([type="hidden"]), textarea, select')]
        .filter((e) => visible(e) && !e.disabled && !e.closest('[aria-hidden="true"]') && !e.classList.contains("sr-only"))
        .slice(0, 160);
      const tapados = [];
      const chicos = [];
      // Las filas que se deslizan de lado se dejan como estaban: movidas, la captura ensena cortada la pestana que si se lee.
      const filas = [...raiz.querySelectorAll("*")].filter((e) => e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)).map((e) => [e, e.scrollLeft]);
      for (const e of controles) {
        e.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        const r = e.getBoundingClientRect();
        const x = Math.min(Math.max(r.left + r.width / 2, 1), window.innerWidth - 1);
        const y = r.top + r.height / 2;
        const arriba = document.elementFromPoint(x, y);
        const suyo = arriba && (e.contains(arriba) || arriba.contains(e) || (e.id && arriba.closest(`label[for="${CSS.escape(e.id)}"]`)));
        if (!suyo && !arriba?.closest("[data-sonner-toaster]")) tapados.push(`${decir(e)} bajo ${arriba ? decir(arriba) : "el borde"}`);
        if (Math.min(r.width, r.height) < 30) chicos.push(`${decir(e)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      const conZoom = [...raiz.querySelectorAll('input:not([type="file"]):not([type="checkbox"]):not([type="hidden"]), textarea, select')]
        .filter((e) => visible(e) && parseFloat(getComputedStyle(e).fontSize) < 16)
        .map((e) => `${decir(e)} ${getComputedStyle(e).fontSize}`);
      for (const [fila, izquierda] of filas) fila.scrollTo({ left: izquierda, behavior: "instant" });
      window.scrollTo({ left: antes[0], top: antes[1], behavior: "instant" });
      const texto = document.body.innerText;
      return {
        sobra,
        culpables,
        tapados,
        chicos: [...new Set(chicos)],
        conZoom: [...new Set(conZoom)],
        restos: [...new Set(texto.match(/\bundefined\b|\bNaN\b|\bnull\b|Invalid Date|\[object [A-Za-z]+\]/g) ?? [])],
        rotas: [...document.images].filter((i) => visible(i) && i.complete && i.naturalWidth === 0).map((i) => i.alt || i.src.slice(0, 80)),
        ingles: [...new Set(texto.match(/\b(?:Something went wrong|Failed to [a-z]+|Application error|Unexpected|Loading|An error occurred|Not Found|Internal Server Error)\b/gi) ?? [])],
        titulo: document.title,
      };
    }, this.ancho);
    await this.page.waitForTimeout(150);
    const archivo = await this.foto(nombre, completa);
    registro.pantallas.push({ nombre, quien: this.quien, ruta: rutaCorta(this.page.url()), archivo: path.basename(archivo), ...informe });
    const mal = [];
    if (informe.sobra > 0) mal.push(`se sale ${informe.sobra}px: ${informe.culpables.join(" | ")}`);
    if (informe.tapados.length) mal.push(`tapados: ${informe.tapados.slice(0, 4).join(" | ")}`);
    if (informe.restos.length) mal.push(`restos: ${informe.restos.join(", ")}`);
    if (informe.rotas.length) mal.push(`imagenes rotas: ${informe.rotas.join(", ")}`);
    if (informe.ingles.length) mal.push(`en ingles: ${informe.ingles.join(", ")}`);
    if (mal.length) console.log(`   PANTALLA ${nombre}: ${mal.join(" ;; ")}`);
    return informe;
  }

  async textoVisible(selector = "main") {
    const donde = this.page.locator(selector).first();
    const texto = (await donde.count()) ? await donde.innerText() : await this.page.locator("body").innerText();
    return texto.replace(/\s+/g, " ").trim();
  }

  /** La pantalla en texto, con sus titulos, botones y campos: para saber que se ve sin abrir la foto. */
  async leer(selector = "body", largo = 3_500) {
    const arbol = await this.page.locator(selector).first().ariaSnapshot({ timeout: 8_000 }).catch((e) => `no se pudo leer: ${String(e).slice(0, 120)}`);
    return arbol.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>").slice(0, largo);
  }

  /** Para entender una falla: la direccion con sus parametros, el historial y lo que sigue sin contestar. */
  async diagnostico() {
    const limpiar = (s) =>
      String(s)
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
        .replace(/\/unirse\/[^/?#"]+/g, "/unirse/<token>");
    const [direccion, estado, largo] = await Promise.race([
      this.page.evaluate(() => [location.pathname + location.search + location.hash, JSON.stringify(history.state), history.length]),
      dormir(3_000).then(() => [this.page.url(), "la pagina no contesta", "?"]),
    ]).catch((e) => [this.page.url(), `no se pudo leer: ${String(e).slice(0, 80)}`, "?"]);
    const esperan = [...this.pendientes].map(([r, desde]) => `${r.method()} ${rutaCorta(r.url())}${limpiar(new URL(r.url()).search).slice(0, 80)} hace ${((Date.now() - desde) / 1000).toFixed(1)} s`);
    return [
      `direccion: ${limpiar(direccion).slice(0, 300)} · historial de ${largo}`,
      `history.state: ${limpiar(estado).slice(0, 700)}`,
      `sin contestar: ${esperan.slice(0, 12).join(" | ") || "nada"}`,
    ];
  }

  async cerrar() {
    await this.ctx.close();
  }
}

/** Sin ids ni tokens: el registro de una corrida es publico y asi tambien se agrupa mejor. */
export function rutaCorta(url) {
  try {
    const u = new URL(url);
    const camino = u.pathname
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
      .replace(/\/unirse\/[^/]+/, "/unirse/<token>");
    if (u.hostname && !["localhost", "127.0.0.1"].includes(u.hostname)) return `${u.hostname}${camino}`.slice(0, 120);
    return `${u.port === "54321" ? "supabase" : ""}${camino}`;
  } catch {
    return String(url).slice(0, 80);
  }
}

export async function paso(nombre, telefono, hacer) {
  if (LENTO && !frenando && nombre.startsWith(DESDE)) await empezarAFrenar();
  const inicio = Date.now();
  try {
    const nota = await hacer();
    registro.pasos.push({ nombre, ok: true, nota: nota ?? "" });
    console.log(`OK    ${nombre}${nota ? ` · ${nota}` : ""} (${((Date.now() - inicio) / 1000).toFixed(1)} s)`);
    return true;
  } catch (e) {
    const dicho = String(e?.message ?? e).split("\n");
    // Playwright cuenta hasta abajo que algo tapaba el boton: sin eso, la falla parece otra cosa.
    const estorbo = [...new Set(dicho.slice(8).filter((l) => /intercepts pointer events|is not (?:visible|enabled|stable)|outside of the viewport/.test(l)).map((l) => l.replace(/\s+/g, " ").trim().slice(0, 260)))];
    const motivo = [dicho.slice(0, 8).join(" / ").slice(0, 900), ...estorbo.slice(0, 3)].join(" / ESTORBO: ");
    registro.pasos.push({ nombre, ok: false, nota: motivo });
    console.log(`FALLA ${nombre}: ${motivo}`);
    if (telefono) {
      for (const dato of await telefono.diagnostico().catch((falla) => [String(falla).slice(0, 120)])) console.log(`      · ${dato}`);
      console.log(`      en ${rutaCorta(telefono.page.url())} se lee: «${(await telefono.textoVisible("body").catch(() => "")).slice(0, 700)}»`);
      if (process.env.CON_ARBOL !== "no") console.log((await telefono.leer().catch(() => "")).split("\n").map((l) => `      | ${l}`).join("\n"));
      await telefono.foto(`FALLA-${nombre.replace(/[^a-z0-9]+/gi, "-").slice(0, 50)}`, false);
      // El corte de red que dejo este paso no se queda para los que siguen.
      await telefono.page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
      await telefono.ctx.setOffline(false).catch(() => {});
      for (let i = 0; i < 2; i++) {
        await telefono.page.keyboard.press("Escape").catch(() => {});
        await telefono.page.waitForTimeout(350);
      }
    }
    return false;
  }
}

export function escribirResumen() {
  if (LENTO && !frenando) console.log(`FALLA el robot: ningun paso empieza con «${DESDE}», todo corrio a velocidad normal`);
  const lista = (titulo, cosas, tope = 60) => [
    `\n## ${titulo}`,
    ...(cosas.length ? cosas.slice(0, tope).map((c) => `- ${c}`) : ["- nada"]),
    ...(cosas.length > tope ? [`- y ${cosas.length - tope} mas (en resumen.json)`] : []),
  ];
  const fallas = registro.pasos.filter((p) => !p.ok);
  const lineas = [
    `# Recorrido: ${process.env.GUION ?? "?"} (${MOTOR})`,
    `\n${registro.pasos.length - fallas.length} de ${registro.pasos.length} pasos bien, ${registro.pantallas.length} pantallas.`,
    ...lista("Fallas", fallas.map((p) => `${p.nombre}: ${p.nota}`)),
    ...lista("Se salen por los lados", registro.pantallas.filter((p) => p.sobra > 0).map((p) => `${p.nombre} (${p.ruta}): ${p.sobra}px, ${p.culpables.join(" | ")}`)),
    ...lista("Controles tapados", registro.pantallas.filter((p) => p.tapados.length).map((p) => `${p.nombre}: ${p.tapados.join(" | ")}`)),
    ...lista("Imagenes rotas", registro.pantallas.filter((p) => p.rotas.length).map((p) => `${p.nombre}: ${p.rotas.join(", ")}`)),
    ...lista("Restos de codigo o ingles", registro.pantallas.filter((p) => p.restos.length || p.ingles.length).map((p) => `${p.nombre}: ${[...p.restos, ...p.ingles].join(", ")}`)),
    ...lista("Campos con letra de menos de 16 px", [...new Set(registro.pantallas.flatMap((p) => p.conZoom.map((c) => `${p.nombre}: ${c}`)))]),
    ...lista("Controles de menos de 30 px", [...new Set(registro.pantallas.flatMap((p) => p.chicos.map((c) => c.replace(/\d{2,}(?=»)/, "N").replace(/ \d+x/, " Nx"))))], 25),
    ...lista("Pantallas en blanco", [...registro.blancos].map(([k, n]) => `${n}x ${k}`)),
    ...lista("Botones debajo del reloj o de la raya de gestos", [...registro.barras].map(([k, n]) => `${n}x ${k}`)),
    ...lista("Paginas con cola en blanco", [...registro.colas].map(([k, n]) => `${n}x ${k}`)),
    ...lista("Errores de pagina", registro.paginaRota),
    ...lista("Consola", [...registro.consola].map(([k, n]) => `${n}x ${k}`)),
    ...lista("Respuestas 400 o mas", [...registro.respuestas].map(([k, n]) => `${n}x ${k}`)),
    ...lista("Sitios ajenos que se pidieron (cortados)", [...registro.ajenas]),
  ];
  fs.writeFileSync(path.join(SALIDA, "resumen.md"), `${lineas.join("\n")}\n`);
  fs.writeFileSync(path.join(SALIDA, "resumen.json"), JSON.stringify({ pasos: registro.pasos, pantallas: registro.pantallas }, null, 1));
  console.log(lineas.join("\n"));
  return fallas.length;
}
