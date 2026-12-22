// Prueba en emulador de la app de Android: la version de tienda (codigo reducido con R8)
// contra la de depuracion, y un control sin las reglas de R8 ni SplashSinRed, que tiene
// que fallar. TEMPORAL: se borra de la rama antes de dejar listo el PR 189.
//
// No inicia sesion ni escribe en produccion. Por iptables la app solo puede salir a
// vicinomarket.com (Sentry, Firebase y Supabase quedan fuera), y dentro de la pagina toda
// peticion que no sea de lectura se corta y se anota (CDP Fetch mas un candado en JS).
//
// uso: node android.mjs <carpeta con debug.apk, tienda.apk y control.apk> <video.mp4>
//      node android.mjs <carpeta> --solo-sin-red   (un Android viejo: solo el primer arranque sin conexion)
import { spawnSync } from "node:child_process";
import { resolve4 } from "node:dns/promises";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as dormir } from "node:timers/promises";

const [CARPETA, VIDEO] = process.argv.slice(2);
const APP = "com.vicino.mx";
const ORIGEN = "https://vicinomarket.com";
const PUERTO = 9222;
const CERRADA = "la app se cerro";
const FALTAN =
  /(ClassNotFoundException|NoClassDefFoundError|NoSuch(Method|Field)(Error|Exception)|AbstractMethodError|IllegalAccessError|IncompatibleClassChangeError|VerifyError|InstantiationException|ExceptionInInitializerError|UnsatisfiedLinkError|PluginLoadException|PluginInvocationException|InvalidPlugin\w*Exception)/;

// ---------------------------------------------------------------- telefono

function adb(args, { ms = 60_000, binario = false, exigir = true } = {}) {
  const r = spawnSync("adb", args, { timeout: ms, maxBuffer: 1 << 28, encoding: binario ? "buffer" : "utf8" });
  if (exigir && (r.error || r.status !== 0)) {
    const detalle = binario ? "" : (r.stderr || r.stdout || "").slice(0, 400);
    throw new Error(`adb ${args.join(" ").slice(0, 160)} -> ${r.error?.message ?? `salida ${r.status}`} ${detalle}`);
  }
  return binario ? r.stdout : (r.stdout ?? "").replaceAll("\r", "");
}
const sh = (cmd, op) => adb(["shell", cmd], op);
const intento = (cmd, ms) => sh(cmd, { exigir: false, ms });
const pid = () => intento(`pidof ${APP}`).trim().split(/\s+/)[0] || null;
const avion = (si) => sh(`cmd connectivity airplane-mode ${si ? "enable" : "disable"}`);
const alFrente = () => /(?:topResumedActivity|mResumedActivity|ResumedActivity)[=:].*?\s([\w.]+)\/[\w.$]+/.exec(intento("dumpsys activity activities"))?.[1] ?? "?";

let cercado = null;
/** La app (por su UID) solo puede hablar con vicinomarket.com. Sentry, Firebase y Supabase quedan fuera. */
async function cercar() {
  const uid = /uid:(\d+)/.exec(sh(`pm list packages -U ${APP}`))?.[1];
  if (!uid) throw new Error("no se encontro el UID de la app");
  const redes = new Set();
  for (let i = 0; i < 5; i++, await dormir(300)) for (const ip of await resolve4("vicinomarket.com")) redes.add(ip.replace(/\d+$/, "0/24"));
  const enElTelefono = /\(([\d.]+)\)/.exec(intento("ping -c 1 -W 3 vicinomarket.com"))?.[1];
  if (enElTelefono) redes.add(enElTelefono.replace(/\d+$/, "0/24"));
  if (cercado) {
    intento(`iptables -w -D OUTPUT -m owner --uid-owner ${cercado} -j PRUEBA; ip6tables -w -D OUTPUT -m owner --uid-owner ${cercado} -j REJECT`);
  }
  intento("iptables -w -N PRUEBA");
  const reglas = [
    "iptables -w -F PRUEBA",
    "iptables -w -A PRUEBA -o lo -j ACCEPT",
    "iptables -w -A PRUEBA -p udp --dport 53 -j ACCEPT",
    "iptables -w -A PRUEBA -p tcp --dport 53 -j ACCEPT",
    ...[...redes].map((r) => `iptables -w -A PRUEBA -p tcp -d ${r} --dport 443 -j ACCEPT`),
    "iptables -w -A PRUEBA -j REJECT",
    `iptables -w -I OUTPUT 1 -m owner --uid-owner ${uid} -j PRUEBA`,
    `ip6tables -w -I OUTPUT 1 -m owner --uid-owner ${uid} -j REJECT`,
  ];
  for (const regla of reglas) sh(regla);
  cercado = uid;
  return uid;
}
/** Google Play services registra telefonos por cuenta de Firebase: tampoco sale. */
function cercarGoogle() {
  const uid = /uid:(\d+)/.exec(intento("pm list packages -U com.google.android.gms"))?.[1];
  if (!uid) return;
  sh(`iptables -w -I OUTPUT 1 -m owner --uid-owner ${uid} -j REJECT`);
  sh(`ip6tables -w -I OUTPUT 1 -m owner --uid-owner ${uid} -j REJECT`);
}
/** Sale del modo avion y espera a que el telefono resuelva nombres. */
async function conRed() {
  avion(false);
  for (let i = 0; i < 40; i++, await dormir(500)) if (/\([\d.]+\)/.test(intento("ping -c 1 -W 1 vicinomarket.com"))) return dormir(1500);
  throw new Error("el telefono no recupero la red");
}
async function sinRed() {
  avion(true);
  await dormir(2500);
}
/** Paquetes que la app intento mandar fuera de lo permitido (y que no salieron). */
const rechazados = () => Number(/^\s*(\d+)\s+\d+\s+REJECT/m.exec(intento("iptables -w -L PRUEBA -v -x -n"))?.[1] ?? NaN);

// ---------------------------------------------------------------- pantalla

const REDUCCION = 4;
function foto() {
  let b = adb(["exec-out", "screencap"], { binario: true });
  if (b.length < 1000) b = adb(["exec-out", "screencap"], { binario: true });
  const ancho = b.readUInt32LE(0);
  const alto = b.readUInt32LE(4);
  const inicio = b.length - ancho * alto * 4;
  const w = Math.floor(ancho / REDUCCION);
  const h = Math.floor(alto / REDUCCION);
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0, d = 0; y < h; y++) {
    for (let x = 0; x < w; x++, d += 3) b.copy(rgb, d, inicio + (y * REDUCCION * ancho + x * REDUCCION) * 4, inicio + (y * REDUCCION * ancho + x * REDUCCION) * 4 + 3);
  }
  return { w, h, rgb };
}
/** Parte de la pantalla que es igual en las dos fotos, sin contar las barras del sistema. */
function parecido(a, b) {
  if (a.w !== b.w || a.h !== b.h) return 0;
  const desde = Math.floor(a.h * 0.07) * a.w * 3;
  const hasta = Math.floor(a.h * 0.96) * a.w * 3;
  let iguales = 0;
  for (let i = desde; i < hasta; i += 3) {
    if (Math.abs(a.rgb[i] - b.rgb[i]) <= 12 && Math.abs(a.rgb[i + 1] - b.rgb[i + 1]) <= 12 && Math.abs(a.rgb[i + 2] - b.rgb[i + 2]) <= 12) iguales++;
  }
  return iguales / ((hasta - desde) / 3);
}
const imagenes = [];
function guardar(nombre, f) {
  const ppm = join(CARPETA, `${nombre}.ppm`);
  writeFileSync(ppm, Buffer.concat([Buffer.from(`P6\n${f.w} ${f.h}\n255\n`), f.rgb]));
  const jpg = ppm.replace(/ppm$/, "jpg");
  spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", ppm, "-vf", "scale=200:-1", "-q:v", "9", jpg]);
  if (existsSync(jpg)) imagenes.push([nombre, readFileSync(jpg).toString("base64")]);
}
const ui = () => intento("rm -f /sdcard/u.xml; uiautomator dump /sdcard/u.xml >/dev/null 2>&1; cat /sdcard/u.xml", 30_000);
async function seLee(patron, tope = 25_000) {
  for (const fin = Date.now() + tope; Date.now() < fin; await dormir(700)) if (patron.test(ui())) return true;
  return false;
}
async function tocar(patron, tope = 15_000) {
  for (const fin = Date.now() + tope; Date.now() < fin; await dormir(500)) {
    for (const [n] of ui().matchAll(/<node [^>]*>/g)) {
      const b = patron.test(n) && /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n);
      if (!b) continue;
      sh(`input tap ${(+b[1] + +b[3]) >> 1} ${(+b[2] + +b[4]) >> 1}`);
      return true;
    }
  }
  return false;
}
const concederPermiso = () => tocar(/:id\/permission_allow_(foreground_only_)?button"/);
/** Cierra lo que la app haya abierto encima (camara, galeria, pestana) hasta volver a ella. */
async function volver() {
  for (let i = 0; i < 12 && alFrente() === APP; i++) await dormir(500);
  const encima = alFrente();
  for (let i = 0; i < 8 && alFrente() !== APP; i++) {
    intento("input keyevent BACK");
    await dormir(1200);
  }
  if (alFrente() !== APP) intento(`am start -n ${APP}/.MainActivity`);
  return encima;
}

// ---------------------------------------------------------------- arranque

const aMs = (t) => {
  const m = /^\+(?:(\d+)m(?!s))?(?:(\d+)s)?(?:(\d+)ms)?$/.exec(t);
  return m ? +(m[1] ?? 0) * 60_000 + +(m[2] ?? 0) * 1000 + +(m[3] ?? 0) : NaN;
};
/** Android anota cuanto tardo el primer cuadro de la app. Mientras dura la pantalla de inicio no lo hay. */
const primerosCuadros = () =>
  [...intento("logcat -d -v brief -s ActivityTaskManager:I").matchAll(/Displayed com\.vicino\.mx\/\S*MainActivity[^+\n]*(\+\w+)/g)].map((m) => aMs(m[1]));

/** Arranque en frio sin red. La pantalla final es estatica y se mide tambien a ojo. */
async function arrancarSinRed(nombre, tope = 30_000) {
  intento(`am force-stop ${APP}`);
  await dormir(800);
  const antes = primerosCuadros().length;
  const t0 = Date.now();
  sh(`am start -n ${APP}/.MainActivity`);
  const fotos = [];
  let cuadro = null;
  while (Date.now() - t0 < tope) {
    fotos.push([Date.now() - t0, foto()]);
    await dormir(50);
    cuadro ??= primerosCuadros().slice(antes).at(-1) ?? null;
    // Tres segundos y medio mas despues del primer cuadro: la pagina termina de pintarse.
    if (cuadro !== null && Date.now() - t0 > cuadro + 3500) break;
  }
  const [, final] = fotos.at(-1);
  let i = fotos.length - 1;
  while (i > 0 && parecido(fotos[i - 1][1], final) >= 0.985) i--;
  const alas = (ms) => (fotos.find(([t]) => t >= ms) ?? fotos.at(-1))[1];
  guardar(`${nombre}-a-los-3s`, alas(3000));
  guardar(`${nombre}-final`, final);
  const leido = await seLee(/Sin conexi/);
  return { medida: { cuadro, aLaVista: fotos[i][0], leido, viva: pid() !== null }, alos8: alas(8000) };
}
/** Retiene la salida de la app (los paquetes se pierden, como en una red lenta) hasta abrirla. */
const retener = (si) => sh(`iptables -w ${si ? "-I PRUEBA 1" : "-D PRUEBA"} -p tcp --dport 443 -j DROP`);
/** Arranque en frio con red. La salida se abre cuando el candado ya esta puesto: la pagina no puede escribir nada. */
async function arrancarConRed() {
  intento(`am force-stop ${APP}`);
  await dormir(800);
  const antes = primerosCuadros().length;
  retener(true);
  const t0 = Date.now();
  let cdp;
  try {
    sh(`am start -n ${APP}/.MainActivity`);
    cdp = await conectar(40_000, 60);
    await vigilar(cdp);
  } finally {
    retener(false);
  }
  const retenida = Date.now() - t0;
  const donde = await esperarPortada(cdp);
  let cuadro = null;
  for (const fin = t0 + 40_000; cuadro === null && Date.now() < fin; await dormir(300)) cuadro = primerosCuadros().slice(antes).at(-1) ?? null;
  await dormir(1500);
  // Lo que el navegador pidio solo (precargas del HTML) antes de que corriera el primer codigo de la pagina.
  const antesDelCandado = await cdp.evaluar(
    `window.__candado === undefined ? "sin candado" : performance.getEntriesByType("resource").filter((r) => r.startTime < window.__candado).map((r) => r.initiatorType).join(",") || "nada"`,
  );
  return { cdp, medida: { cuadro, retenida, donde: donde.href, antesDelCandado }, pantalla: foto() };
}

// ---------------------------------------------------------------- pagina

class Cdp {
  #ws;
  #id = 0;
  #espera = new Map();
  #oyentes = new Map();
  cerrado = false;

  static async abrir(url) {
    const c = new Cdp();
    const ws = new WebSocket(url);
    await new Promise((bien, mal) => {
      const t = setTimeout(() => mal(new Error("websocket sin respuesta")), 8000);
      ws.addEventListener("open", () => (clearTimeout(t), bien()), { once: true });
      ws.addEventListener("error", () => (clearTimeout(t), mal(new Error("websocket rechazado"))), { once: true });
    });
    c.#ws = ws;
    ws.addEventListener("message", (e) => c.#recibir(JSON.parse(e.data)));
    ws.addEventListener("close", () => {
      c.cerrado = true;
      for (const { mal } of c.#espera.values()) mal(new Error(CERRADA));
      c.#espera.clear();
    });
    return c;
  }
  #recibir({ id, result, error, method, params }) {
    if (id) {
      const e = this.#espera.get(id);
      this.#espera.delete(id);
      if (error) e?.mal(new Error(error.message));
      else e?.bien(result);
    } else for (const f of this.#oyentes.get(method) ?? []) f(params);
  }
  al(evento, f) {
    this.#oyentes.set(evento, [...(this.#oyentes.get(evento) ?? []), f]);
  }
  enviar(method, params = {}, ms = 20_000) {
    if (this.cerrado) return Promise.reject(new Error(CERRADA));
    const id = ++this.#id;
    return new Promise((bien, mal) => {
      const t = setTimeout(() => (this.#espera.delete(id), mal(new Error(`${method}: sin respuesta`))), ms);
      this.#espera.set(id, { bien: (v) => (clearTimeout(t), bien(v)), mal: (e) => (clearTimeout(t), mal(e)) });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluar(expression, ms = 20_000) {
    const r = await this.enviar("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, ms);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  cerrar() {
    this.#ws.close();
  }
}

async function conectar(tope = 40_000, paso = 400) {
  let fallo = "";
  for (const fin = Date.now() + tope; Date.now() < fin; await dormir(paso)) {
    const p = pid();
    if (!p || !intento("cat /proc/net/unix").includes(`webview_devtools_remote_${p}`)) continue;
    try {
      adb(["forward", `tcp:${PUERTO}`, `localabstract:webview_devtools_remote_${p}`]);
      const lista = await (await fetch(`http://127.0.0.1:${PUERTO}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
      const pagina = lista.find((x) => x.type === "page");
      if (pagina) return await Cdp.abrir(pagina.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]*/, `ws://127.0.0.1:${PUERTO}`));
      fallo = "sin paginas";
    } catch (e) {
      fallo = e.message;
    }
  }
  throw new Error(`no se pudo leer la pagina del WebView (${fallo || (pid() ? "sin socket" : CERRADA)})`);
}

const LECTURA = ["GET", "HEAD", "OPTIONS"];
const escrituras = new Set();
/** Segundo cerrojo, dentro de la pagina: CDP podria no ver un fetch con keepalive o un beacon. */
const CANDADO = `(() => {
  if (window.__escrituras) return;
  window.__candado = performance.now();
  const lista = (window.__escrituras = []);
  const lee = (m) => ${JSON.stringify(LECTURA)}.includes(String(m || "GET").toUpperCase());
  const anota = (m, u) => { const d = new URL(u, location.href); lista.push(String(m).toUpperCase() + " " + d.host + d.pathname); };
  const original = window.fetch;
  window.fetch = function (r, o) {
    const m = (o && o.method) || (r && r.method) || "GET";
    if (lee(m)) return original.apply(this, arguments);
    anota(m, (r && r.url) || String(r));
    return Promise.reject(new TypeError("Failed to fetch"));
  };
  const abrir = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...resto) {
    if (lee(m)) return abrir.call(this, m, u, ...resto);
    anota(m, u);
    return abrir.call(this, "GET", "https://cortado.invalid/", ...resto);
  };
  navigator.sendBeacon = (u) => { anota("POST", u); return false; };
})()`;
const sinProyecto = (t) => t.replace(/[a-z0-9]{20}(?=\.supabase\.)/, "*");

async function vigilar(cdp) {
  cdp.al("Fetch.requestPaused", ({ requestId, request }) => {
    if (LECTURA.includes(request.method)) return cdp.enviar("Fetch.continueRequest", { requestId }).catch(() => {});
    const url = new URL(request.url);
    escrituras.add(sinProyecto(`${request.method} ${url.host}${url.pathname}`));
    return cdp.enviar("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => {});
  });
  await cdp.enviar("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await cdp.enviar("Page.enable");
  await cdp.enviar("Page.addScriptToEvaluateOnNewDocument", { source: CANDADO });
  await cdp.evaluar(CANDADO);
}
async function soltar(cdp) {
  const lista = await cdp.evaluar("window.__escrituras ?? []", 5000).catch(() => []);
  for (const e of lista) escrituras.add(sinProyecto(e));
  // Cerrarla antes de soltarla: sin vigilancia no se queda ninguna pagina con red.
  intento(`am force-stop ${APP}`);
  cdp.cerrar();
}

const DONDE = `({ href: location.href, lista: document.readyState === "complete", nativa: document.body?.classList.contains("is-capacitor") ?? false,
  plugins: window.Capacitor?.PluginHeaders?.length ?? 0, titulo: document.querySelector("h1")?.textContent?.trim().slice(0, 40) ?? "" })`;

/** Espera a que la portada real cargue y su codigo arranque. Si la red tarda, toca Reintentar. */
async function esperarPortada(cdp, tope = 70_000) {
  let d = null;
  const t0 = Date.now();
  for (let i = 1; Date.now() - t0 < tope; i++) {
    try {
      d = await cdp.evaluar(DONDE, 8000);
      if (d.href.startsWith(ORIGEN) && d.lista && d.nativa) return d;
      if (i % 12 === 0 && d.href.includes("offline.html")) await cdp.evaluar(`document.getElementById("reintentar")?.click()`);
    } catch (e) {
      if (e.message === CERRADA) throw e;
    }
    await dormir(1000);
  }
  throw new Error(`la portada no cargo: ${JSON.stringify(d)}`);
}

// ---------------------------------------------------------------- plugins

/** Que campos trae y de que tipo, sin los valores: es lo comparable entre dos versiones. */
const forma = (v, hondo = 2) =>
  v === null || v === undefined ? "null"
  : typeof v !== "object" ? typeof v
  : hondo === 0 ? (Array.isArray(v) ? "lista" : "objeto")
  : Array.isArray(v) ? (v.length ? [forma(v[0], hondo - 1)] : "[]")
  : Object.fromEntries(Object.keys(v).sort().map((k) => [k, forma(v[k], hondo - 1)]));

function llamada(plugin, metodo, opciones, ms) {
  return `(async () => {
    const limite = new Promise((r) => setTimeout(() => r({ fin: "sin respuesta" }), ${ms}));
    const real = window.Capacitor.nativePromise(${JSON.stringify(plugin)}, ${JSON.stringify(metodo)}, ${JSON.stringify(opciones)})
      .then((valor) => ({ fin: "bien", valor: valor ?? null }), (e) => ({ fin: "error", mensaje: String(e?.message ?? e), codigo: e?.code ?? null }));
    return Promise.race([real, limite]);
  })()`;
}

const DE_CONTROL = [
  ["Camera", "checkPermissions"],
  ["Geolocation", "requestPermissions", { permissions: ["location"] }, concederPermiso],
];
const PERMISOS = [
  ["Camera", "checkPermissions"],
  ["Geolocation", "checkPermissions"],
  ["PushNotifications", "checkPermissions"],
  ["Camera", "requestPermissions", { permissions: ["camera"] }, concederPermiso],
  ["Geolocation", "requestPermissions", { permissions: ["location"] }, concederPermiso],
  ["PushNotifications", "requestPermissions", {}, concederPermiso],
];
const LLAMADAS = [
  ["App", "getInfo"], ["App", "getState"], ["App", "getLaunchUrl"], ["App", "getAppLanguage"],
  ["Network", "getStatus"],
  ["StatusBar", "getInfo"], ["StatusBar", "setStyle", { style: "LIGHT" }], ["StatusBar", "setBackgroundColor", { color: "#FFF8F0" }],
  ["SystemBars", "setStyle", { style: "LIGHT" }],
  ["SplashScreen", "show", { autoHide: true, showDuration: 300 }], ["SplashScreen", "hide"],
  ["Haptics", "impact", { style: "LIGHT" }], ["Haptics", "vibrate", { duration: 40 }], ["Haptics", "notification", { type: "SUCCESS" }],
  ["Keyboard", "show"], ["Keyboard", "hide"],
  ["CapacitorCookies", "getCookies", { url: ORIGEN }],
  ["CapacitorHttp", "get", { url: `${ORIGEN}/offline.html` }],
  ["WebView", "getServerBasePath"],
  ["SentryCapacitor", "fetchNativeSdkInfo"], ["SentryCapacitor", "fetchNativeRelease"], ["SentryCapacitor", "fetchNativeDeviceContexts"],
  ["SentryCapacitor", "addBreadcrumb", { message: "prueba", level: "info" }], ["SentryCapacitor", "setTag", { key: "prueba", value: "1" }],
  ["PushNotifications", "createChannel", { id: "prueba", name: "Prueba", importance: 3 }], ["PushNotifications", "listChannels"],
  ["PushNotifications", "deleteChannel", { id: "prueba" }], ["PushNotifications", "getDeliveredNotifications"],
  ["FCM", "isAutoInitEnabled"],
  ...PERMISOS,
  ["Geolocation", "getCurrentPosition", { enableHighAccuracy: true, timeout: 15_000 }, async () => {
    for (let i = 0; i < 6; i++, await dormir(700)) adb(["emu", "geo", "fix", "-98.2063", "19.0414"], { exigir: false });
    return true;
  }],
  // Sin salida a Firebase tiene que contestar con un error, no cerrarse.
  ["PushNotifications", "register"], ["FCM", "getToken"],
  ["Camera", "pickImages", { limit: 1 }, volver],
  ["Camera", "getPhoto", { source: "CAMERA", resultType: "uri", quality: 50 }, volver],
  ["Browser", "open", { url: "https://example.com" }, volver],
];

/** Camino completo del video: el plugin propio, con Media3 debajo. */
async function transcodificar(cdp) {
  const datos = readFileSync(VIDEO);
  const TROZO = 192 * 1024;
  const abrir = await cdp.evaluar(llamada("VicinoVideo", "begin", { size: datos.length }, 10_000));
  if (abrir.fin !== "bien") return abrir;
  const id = abrir.valor.id;
  for (let offset = 0; offset < datos.length; offset += TROZO) {
    const r = await cdp.evaluar(llamada("VicinoVideo", "writeChunk", { id, offset, data: datos.subarray(offset, offset + TROZO).toString("base64") }, 15_000));
    if (r.fin !== "bien") return r;
  }
  const fin = await cdp.evaluar(llamada("VicinoVideo", "finish", { id }, 100_000), 110_000);
  await cdp.evaluar(llamada("VicinoVideo", "cancel", { id }, 10_000));
  if (fin.fin === "bien") console.log(`   video: ${datos.length} bytes -> ${fin.valor.size} bytes, ${fin.valor.duration} s`);
  return fin;
}

async function probarPlugins(sesion, lista, res) {
  const nombre = (p, m) => `${p}.${m}`;
  const correr = async (clave, f) => {
    const antes = pid();
    try {
      const r = await f();
      // Las cabeceras de una respuesta HTTP cambian de una vez a otra: de esa solo el primer nivel.
      res[clave] = r.fin === "bien" ? { fin: "bien", forma: forma(r.valor, clave.startsWith("CapacitorHttp") ? 1 : 2) } : r;
      console.log(`   ${r.fin === "bien" ? "bien " : r.fin.padEnd(5)} ${clave} ${r.fin === "bien" ? JSON.stringify(res[clave].forma).slice(0, 200) : `${r.mensaje ?? ""} ${r.codigo ?? ""}`}`);
    } catch (e) {
      const murio = pid() !== antes;
      res[clave] = { fin: murio ? CERRADA : "fallo la prueba", mensaje: murio ? "" : e.message };
      console.log(`   ${murio ? "CIERRE" : "FALLO "} ${clave} ${murio ? "" : e.message}`);
      if (murio || sesion.cdp.cerrado) sesion.cdp = await reabrir();
    }
  };
  for (const [p, m, o = {}, mientras = null] of lista) {
    await correr(nombre(p, m), async () => {
      const espera = mientras ? 45_000 : 20_000;
      const pendiente = sesion.cdp.evaluar(llamada(p, m, o, espera), espera + 5000);
      if (mientras) {
        // Que un cierre de la app no quede como rechazo sin dueno mientras se toca la pantalla.
        pendiente.catch(() => {});
        const hecho = await mientras();
        if (typeof hecho === "string") console.log(`   (se abrio ${hecho})`);
        else if (!hecho) console.log("   (no aparecio el dialogo de permiso)");
      }
      return pendiente;
    });
  }
  return correr;
}

const reabrir = async () => (await arrancarConRed()).cdp;

// ---------------------------------------------------------------- una version de la app

async function probar(variante) {
  const r = { llamadas: {} };
  console.log(`\n::group::${variante}`);
  try {
    adb(["uninstall", APP], { exigir: false });
    await conRed();
    adb(["logcat", "-b", "all", "-c"], { exigir: false });
    adb(["install", join(CARPETA, `${variante}.apk`)], { ms: 180_000 });
    const uid = await cercar();
    const desde = `-T '${sh('date "+%m-%d %H:%M:%S.000"').trim()}'`;

    await sinRed();
    const primero = await arrancarSinRed(`${variante}-sin-red`);
    r.sinRed = primero.medida;
    r.alos8 = primero.alos8;
    console.log("1. primer arranque, sin conexion:", JSON.stringify(r.sinRed));

    const sesion = { cdp: await conectar() };
    await vigilar(sesion.cdp);
    r.sinRed.donde = (await sesion.cdp.evaluar(DONDE)).href;
    await conRed();
    try {
      r.portada = await esperarPortada(sesion.cdp);
      console.log("2. al volver la red carga la portada:", JSON.stringify({ ...r.portada, titulo: undefined }));
      r.plugins = Object.fromEntries(
        (await sesion.cdp.evaluar("window.Capacitor.PluginHeaders.map((h) => [h.name, h.methods.map((m) => m.name).sort()])")).sort(),
      );
      console.log(`3. plugins cargados: ${Object.keys(r.plugins).length} -> ${Object.entries(r.plugins).map(([n, m]) => `${n}(${m.length})`).join(" ")}`);
      const correr = await probarPlugins(sesion, variante === "control" ? DE_CONTROL : LLAMADAS, r.llamadas);
      if (variante !== "control") {
        await correr("VicinoVideo.begin+writeChunk+finish+cancel", () => transcodificar(sesion.cdp));
        await correr("SplashScreen.show, pintada", async () => {
          const abierta = await sesion.cdp.evaluar(llamada("SplashScreen", "show", { autoHide: false, fadeInDuration: 0 }, 8000));
          await dormir(1200);
          r.splash = foto();
          guardar(`${variante}-splash-del-plugin`, r.splash);
          await sesion.cdp.evaluar(llamada("SplashScreen", "hide", { fadeOutDuration: 0 }, 8000));
          return abierta;
        });
        r.sw = await sesion.cdp.evaluar(
          `Promise.race([navigator.serviceWorker.ready.then((x) => x.active?.state ?? "sin activar"), new Promise((s) => setTimeout(() => s("no llego"), 40000))])`, 45_000,
        );
        console.log("   service worker:", r.sw);
      }
    } catch (e) {
      r.alCargar = pid() ? e.message : CERRADA;
      console.log("   se corto aqui:", r.alCargar);
    }
    await soltar(sesion.cdp);

    if (variante !== "control") {
      const usada = await arrancarConRed();
      r.conRed = usada.medida;
      r.pantallas = [usada.pantalla];
      await soltar(usada.cdp);
      console.log("4. con conexion, ya usada antes:", JSON.stringify(r.conRed));

      await sinRed();
      r.sinRedDespues = (await arrancarSinRed(`${variante}-sin-red-usada`)).medida;
      const c = await conectar();
      r.sinRedDespues.donde = (await c.evaluar(DONDE)).href;
      c.cerrar();
      console.log("5. sin conexion, ya usada antes:", JSON.stringify(r.sinRedDespues));

      sh(`pm clear ${APP}`);
      await conRed();
      const limpia = await arrancarConRed();
      r.conRedNueva = limpia.medida;
      r.pantallas.push(limpia.pantalla);
      await soltar(limpia.cdp);
      console.log("6. con conexion, recien instalada:", JSON.stringify(r.conRedNueva));
    }

    const lineas = intento(`logcat -d -v brief --uid=${uid} ${desde}`).split("\n");
    r.faltan = [...new Set(lineas.filter((l) => FALTAN.test(l)).map((l) => l.replace(/^(\w\/[^(]+)\(\s*\d+\)/, "$1").slice(0, 260)))];
    r.caidas = (intento(`logcat -d -b crash -v brief ${desde}`).match(/Process: com\.vicino\.mx\b|>>> com\.vicino\.mx/g) ?? []).length;
    r.rechazados = rechazados();
    console.log(`7. cierres: ${r.caidas} | lineas con clases o metodos que faltan: ${r.faltan.length} | paquetes cortados: ${r.rechazados}`);
    for (const l of r.faltan.slice(0, 25)) console.log("   ", l);
    if (r.caidas) {
      const traza = intento(`logcat -d -b crash -v raw ${desde}`).split("\n").slice(0, 60).join("\n");
      const mapa = join(CARPETA, `${variante}-mapping.txt`);
      if (existsSync(mapa)) {
        writeFileSync(join(CARPETA, "traza.txt"), traza);
        const t = spawnSync(join(process.env.ANDROID_HOME ?? "", "cmdline-tools/latest/bin/retrace"), [mapa, join(CARPETA, "traza.txt")], { encoding: "utf8", timeout: 60_000 });
        console.log(t.status === 0 ? t.stdout : traza);
      } else console.log(traza);
    }
  } catch (e) {
    r.error = e.message;
    console.log("ERROR DE LA PRUEBA:", e.stack);
    console.log(intento("logcat -d -b crash -v raw").split("\n").slice(0, 40).join("\n"));
  }
  console.log("::endgroup::");
  return r;
}

// ---------------------------------------------------------------- resultado

adb(["logcat", "-G", "16M"], { exigir: false });
intento("settings put global hide_error_dialogs 1");
intento("cmd location set-location-enabled true");
cercarGoogle();
console.log("telefono:", intento("getprop ro.build.version.release").trim(), "API", intento("getprop ro.build.version.sdk").trim(), "|",
  /versionName=(\S+)/.exec(intento("dumpsys package com.google.android.webview"))?.[1] ?? "WebView ?");

if (VIDEO === "--solo-sin-red") {
  const medir = async (variante) => {
    adb(["uninstall", APP], { exigir: false });
    await conRed();
    adb(["install", join(CARPETA, `${variante}.apk`)], { ms: 180_000 });
    await cercar();
    await sinRed();
    const { medida } = await arrancarSinRed(`android-viejo-${variante}`);
    console.log(`${variante}: ${JSON.stringify(medida)}`);
    return medida;
  };
  const [t, c] = [await medir("tienda"), await medir("control")];
  for (const [n, b] of imagenes) console.log(`IMG ${n} ${b}`);
  const bien = t.cuadro !== null && t.cuadro < 13_000 && t.leido && t.viva && c.cuadro >= 14_000;
  console.log(bien ? "TODO BIEN" : "FALLA");
  process.exit(bien ? 0 : 1);
}

const debug = await probar("debug");
const tienda = await probar("tienda");
const control = await probar("control");

const fallos = [];
const ok = (cond, texto) => {
  console.log(`${cond ? "ok   " : "FALLA"} ${texto}`);
  if (!cond) fallos.push(texto);
};
const s = (ms) => (ms === null || ms === undefined ? "?" : `${(ms / 1000).toFixed(1)} s`);
console.log("\n==================== RESULTADO");
ok(!debug.error && !tienda.error, `las dos versiones terminaron la prueba ${debug.error ?? ""} ${tienda.error ?? ""}`);
ok(tienda.caidas === 0, `tienda: ningun cierre (${tienda.caidas})`);
const nuevas = (tienda.faltan ?? []).filter((l) => !(debug.faltan ?? []).includes(l));
ok(!!tienda.faltan && nuevas.length === 0, `tienda: ninguna clase ni metodo faltante que no salga tambien en depuracion (${nuevas.length})`);
ok(Object.keys(tienda.plugins ?? {}).length > 0 && JSON.stringify(tienda.plugins) === JSON.stringify(debug.plugins), `tienda: mismos plugins y metodos que depuracion (${Object.keys(tienda.plugins ?? {}).length})`);
const claves = Object.keys(debug.llamadas);
const comparable = ({ fin, forma: f, codigo } = {}) => JSON.stringify([fin, f, codigo]);
const distintas = claves.filter((k) => comparable(debug.llamadas[k]) !== comparable(tienda.llamadas[k]));
ok(claves.length > 0 && distintas.length === 0, `tienda: ${claves.length - distintas.length} de ${claves.length} llamadas a plugins contestan igual que en depuracion`);
for (const k of distintas) console.log(`      ${k}\n        depuracion: ${JSON.stringify(debug.llamadas[k])}\n        tienda:     ${JSON.stringify(tienda.llamadas[k])}`);
for (const k of claves) {
  const [a, b] = [debug.llamadas[k]?.mensaje, tienda.llamadas[k]?.mensaje];
  if (!distintas.includes(k) && a !== b) console.log(`      (solo cambia el mensaje) ${k}: «${a}» / «${b}»`);
}
const igualSplash = debug.splash && tienda.splash ? parecido(debug.splash, tienda.splash) : 0;
ok(igualSplash >= 0.97, `tienda: la pantalla de inicio que pinta el plugin es la misma que en depuracion (${(igualSplash * 100).toFixed(1)} %)`);
// Por debajo del techo de 15 s del splash: lo quito el codigo, no el tiempo.
const antesDelTecho = (m) => typeof m?.cuadro === "number" && m.cuadro < 13_000;
const tapada = control.alos8;
const destapada = (i) => !!tapada && !!tienda.pantallas?.[i] && parecido(tienda.pantallas[i], tapada) < 0.9;
ok(antesDelTecho(tienda.sinRed) && tienda.sinRed.leido, `sin conexion, recien instalada: «Sin conexion» a la vista en ${s(tienda.sinRed?.aLaVista)}; la pantalla de inicio dura ${s(tienda.sinRed?.cuadro)}`);
ok(antesDelTecho(tienda.sinRedDespues), `sin conexion, ya usada: ${s(tienda.sinRedDespues?.cuadro)}, pagina ${tienda.sinRedDespues?.donde}`);
ok(antesDelTecho(tienda.conRedNueva) && destapada(1), `con conexion, recien instalada: la pantalla de inicio dura ${s(tienda.conRedNueva?.cuadro)}`);
ok(antesDelTecho(tienda.conRed) && destapada(0), `con conexion, ya usada: ${s(tienda.conRed?.cuadro)}`);
console.log("--    control (sin las reglas de R8 ni SplashSinRed): tiene que fallar");
ok(control.sinRed?.cuadro >= 14_000, `control: la pantalla de inicio tapa «Sin conexion» ${s(control.sinRed?.cuadro)}`);
ok(control.alCargar === CERRADA || Object.values(control.llamadas).some((x) => x.fin === CERRADA), `control: la app se cierra al consultar un permiso (${control.caidas} cierres)`);
console.log("--    datos");
console.log(`      depuracion: sin red ${s(debug.sinRed?.cuadro)}, sin red ya usada ${s(debug.sinRedDespues?.cuadro)}, con red nueva ${s(debug.conRedNueva?.cuadro)}, con red ya usada ${s(debug.conRed?.cuadro)}`);
console.log("      peticiones de escritura que la pagina intento y se cortaron:", escrituras.size ? [...escrituras].join(", ") : "ninguna");
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Prueba en emulador: ${fallos.length ? `${fallos.length} fallos\n\n- ${fallos.join("\n- ")}` : "todo bien"}\n`);
}
console.log("\n::group::imagenes (jpg en base64)");
for (const [n, b] of imagenes) console.log(`IMG ${n} ${b}`);
console.log("::endgroup::");
console.log(fallos.length ? `FALLOS: ${fallos.length}` : "TODO BIEN");
process.exit(fallos.length ? 1 : 0);
