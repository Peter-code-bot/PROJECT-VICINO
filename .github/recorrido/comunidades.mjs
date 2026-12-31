/**
 * Temporal: recorrido completo de Comunidades con la app compilada y una base desechable.
 * Una colonia de verdad: quien organiza, quien llega invitada, quien modera, quien acaba vetada, quien
 * pide entrar a la privada, quien le pasa el mando a otra, quien usa una computadora de 1280x800, quien
 * se registra desde la invitacion y alguien sin cuenta; los demas a 375 px. Cada paso mira la pantalla
 * y despues la base. Primero la vida de una comunidad entera; luego nombres largos, un muro de 60
 * publicaciones, eventos, recordatorios, computadora y modo oscuro, cada cosa en su comunidad.
 */
import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { BASE, PUEBLA, codigoPara, comoPersona, crearCuenta, exigir, fechaPuebla, filas, hacerVendedora, leerQr, lit, png, psql, publicacionDe, sembrarPersonas, una } from "./apoyo.mjs";
import { LENTO, MOTOR, SALIDA, Telefono, abrirNavegador, escribirResumen, paso as pasoComun, rutaCorta } from "./telefono.mjs";

const SUF = MOTOR === "webkit" ? "W" : "C";
const NOMBRE = `Vecinos de Prueba ${SUF}`;
const EVENTO = `Limpieza del parque ${SUF}`;
const TEXTO = "Primera publicación con foto del recorrido";
const FOTO = (color) => ({ name: "foto.png", mimeType: "image/png", buffer: png(900, 600, color) });

/** La maquina se apaga a los 58 minutos: antes de eso se deja de empezar pasos y se escribe el resumen. */
const TOPE = Date.now() + (LENTO ? 48 : 30) * 60_000;
const paso = (nombre, telefono, hacer) =>
  pasoComun(nombre, telefono, Date.now() < TOPE ? hacer : async () => exigir(false, "no se corrio: se acabo el tiempo de la maquina"));

const navegador = await abrirNavegador();
const cuenta = (clave, nombre) => crearCuenta(`${clave}-${SUF}`.toLowerCase(), nombre);
const [organiza, invitada, modera, vetada, solicita, tarde, rosa, dana] = await Promise.all([
  cuenta("organiza", "Ana Organiza"),
  cuenta("invitada", "Iris Invitada"),
  cuenta("modera", "Mila Modera"),
  cuenta("vetada", "Vera Vetada"),
  cuenta("solicita", "Sol Solicita"),
  cuenta("tarde", "Tina Tarde"),
  cuenta("relevo", "Rosa Relevo"),
  cuenta("escritorio", "Dana Escritorio"),
]);
const G = await Telefono.de(navegador, "sin cuenta");
const O = await Telefono.de(navegador, "organiza");
const I = await Telefono.de(navegador, "invitada");
const M = await Telefono.de(navegador, "modera");
const V = await Telefono.de(navegador, "vetada");
const S = await Telefono.de(navegador, "solicita");
const T = await Telefono.de(navegador, "tarde");
const R = await Telefono.de(navegador, "relevo");
const N = await Telefono.de(navegador, "nueva");
const E = await Telefono.de(navegador, "escritorio", { escritorio: true });
const N8 = await Telefono.de(navegador, "de noche", { tema: "dark" });
// El tema de VICINO no sigue al telefono: se elige en el menu de la cuenta y se guarda asi.
await N8.ctx.addInitScript(() => localStorage.setItem("vicino-theme", "dark"));

const seccion = (t, titulo) => t.page.locator("section").filter({ has: t.page.getByRole("heading", { name: titulo, exact: true }) }).last();
const avisosDe = (persona) =>
  filas(`select tipo, titulo, mensaje from public.notifications where user_id = ${lit(persona.id)} order by created_at desc limit 6`);
const rolDe = (persona) =>
  una(`select role, left_at from public.community_members where community_id = ${lit(ID)} and user_id = ${lit(persona.id)}`);
let ID = "";
let ENLACE = "";
let EVENTO_ID = "";
const falta = (...cosas) => exigir(cosas.every(Boolean), "no se puede: fallo un paso anterior del que depende");

// ─── Apoyo de este recorrido ─────────────────────────────────────────────────────
const CORTADOS = [];
/**
 * Textos que la pantalla corta por la derecha. `html` y `body` llevan overflow-x: clip: lo que se
 * sale no ensancha la pagina, asi que `revisar()` da 0, pero se ve cortado y no se puede deslizar.
 */
const cortados = (t) =>
  t.page.evaluate(() => {
    const ancho = document.documentElement.clientWidth;
    const malos = [];
    const andador = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (andador.nextNode()) {
      const nodo = andador.currentNode;
      const dueno = nodo.parentElement;
      if (!nodo.data.trim() || !dueno || dueno.closest('script, style, [aria-hidden="true"], .sr-only, [data-sonner-toaster]')) continue;
      const s = getComputedStyle(dueno);
      if (s.visibility === "hidden" || s.display === "none") continue;
      const rango = document.createRange();
      rango.selectNodeContents(nodo);
      const caja = rango.getBoundingClientRect();
      if (caja.width < 2 || caja.height < 2 || caja.right <= ancho + 1) continue;
      let aProposito = false;
      for (let p = dueno; p && p !== document.body; p = p.parentElement) {
        const q = getComputedStyle(p);
        if (["auto", "scroll"].includes(q.overflowX) || q.textOverflow === "ellipsis" || (q.webkitLineClamp && q.webkitLineClamp !== "none") || p.matches("[data-no-page-swipe]")) {
          aProposito = true;
          break;
        }
      }
      if (!aProposito) malos.push(`${dueno.tagName.toLowerCase()} «${nodo.data.replace(/\s+/g, " ").trim().slice(0, 44)}» llega a ${Math.round(caja.right)} de ${ancho}`);
    }
    return [...new Set(malos)];
  });

const revisarBase = Telefono.prototype.revisar;
Telefono.prototype.revisar = async function revisar(nombre, opciones) {
  const informe = await revisarBase.call(this, nombre, opciones);
  const fuera = await cortados(this).catch(() => []);
  if (fuera.length) {
    CORTADOS.push(`${nombre} (${this.quien}, ${this.ancho}): ${fuera.slice(0, 4).join(" | ")}`);
    console.log(`   CORTADO ${nombre}: ${fuera.slice(0, 4).join(" | ")}`);
  }
  return informe;
};

/** Textos con poco contraste contra su fondo (sin contar los que van sobre una foto o un degradado). */
const pocoContraste = (t, minimo = 3) =>
  t.page.evaluate((minimo) => {
    const lienzo = document.createElement("canvas");
    lienzo.width = lienzo.height = 1;
    const c = lienzo.getContext("2d", { willReadFrequently: true });
    const leer = (color) => {
      c.clearRect(0, 0, 1, 1);
      c.fillStyle = "rgba(0,0,0,0)";
      c.fillStyle = color;
      c.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const encima = (arriba, abajo) => [0, 1, 2].map((i) => arriba[i] * arriba[3] + abajo[i] * (1 - arriba[3])).concat(1);
    const luz = (color) => {
      const [r, g, b] = color.slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const base = leer(getComputedStyle(document.body).backgroundColor)[3] > 0.99 ? getComputedStyle(document.body).backgroundColor : "#ffffff";
    const fondoDe = (e) => {
      const capas = [];
      for (let p = e; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.backgroundImage !== "none" || Number(s.opacity) < 0.95) return null;
        const f = leer(s.backgroundColor);
        if (f[3] > 0) capas.push(f);
        if (f[3] >= 0.999) break;
      }
      return capas.reverse().reduce((abajo, f) => encima(f, abajo), leer(base));
    };
    const malos = new Map();
    const andador = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (andador.nextNode()) {
      const e = andador.currentNode.parentElement;
      const texto = andador.currentNode.data.replace(/\s+/g, " ").trim();
      if (!texto || !e || e.closest('script, style, .sr-only, :disabled, [aria-disabled="true"], [data-sonner-toaster]')) continue;
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      if (r.width < 2 || r.height < 2 || s.visibility === "hidden" || s.display === "none") continue;
      const fondo = fondoDe(e);
      if (!fondo) continue;
      const letra = encima(leer(s.color), fondo);
      const [alta, baja] = [luz(letra), luz(fondo)].sort((a, b) => b - a);
      const razon = (alta + 0.05) / (baja + 0.05);
      if (razon < minimo) malos.set(`${s.color}|${fondo.map(Math.round)}`, `«${texto.slice(0, 36)}» ${razon.toFixed(2)} (${s.color} sobre ${fondo.slice(0, 3).map(Math.round).join(",")})`);
    }
    return [...malos.values()].slice(0, 10);
  }, minimo);

/**
 * El servidor hace lo pedido y la contestacion se pierde: un elevador, un tunel, un cambio de antena.
 * `esEse` mira lo que se manda: el muro tambien pide cosas por su cuenta y esas pasan.
 */
async function perderRespuesta(t, esEse) {
  let perdidas = 0;
  const cortar = async (ruta) => {
    const pedido = ruta.request();
    if (perdidas > 0 || pedido.method() !== "POST" || !pedido.headers()["next-action"] || !esEse(pedido.postData() ?? "")) return ruta.fallback();
    perdidas += 1;
    await ruta.fetch().catch(() => {});
    return ruta.abort("connectionreset");
  };
  await t.page.route(`${BASE}/**`, cortar);
  return async () => {
    await t.page.unroute(`${BASE}/**`, cortar);
    return perdidas;
  };
}

/**
 * Hay señal pero no hay internet: wifi sin servicio, datos agotados. El telefono no se entera y es la
 * app la que lo tiene que decir. Con `setOffline` sale la pantalla «Sin conexión», que lo tapa todo.
 */
async function sinInternet(t, hacer) {
  const cortar = (ruta) => ruta.abort("internetdisconnected");
  await t.ctx.route("**/*", cortar);
  try {
    return await hacer();
  } finally {
    await t.ctx.unroute("**/*", cortar);
  }
}

/** Lo que de verdad se pinta en un texto: el color que mas hay es el fondo; el mas distinto de el, la letra. */
async function pintado(t, texto) {
  await texto.scrollIntoViewIfNeeded();
  const foto = (await texto.screenshot({ animations: "disabled" })).toString("base64");
  return t.page.evaluate(async (datos) => {
    const bytes = Uint8Array.from(atob(datos), (x) => x.charCodeAt(0));
    const img = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext("2d");
    x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    const cuenta = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const k = `${d[i]},${d[i + 1]},${d[i + 2]}`;
      cuenta.set(k, (cuenta.get(k) ?? 0) + 1);
    }
    const luz = (k) => {
      const [r, g, b] = k.split(",").map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const razon = (a, b) => (Math.max(luz(a), luz(b)) + 0.05) / (Math.min(luz(a), luz(b)) + 0.05);
    const orden = [...cuenta].sort((a, b) => b[1] - a[1]);
    const fondo = orden[0][0];
    const letra = orden.filter(([, n]) => n >= 3).map(([k]) => k).reduce((mejor, k) => (razon(k, fondo) > razon(mejor, fondo) ? k : mejor), fondo);
    return `${razon(letra, fondo).toFixed(2)} (letra ${letra} sobre ${fondo})`;
  }, foto);
}

/**
 * Los topes de intentos viven en Upstash, que esta base no trae, y sin ellos la app no deja crear
 * cuentas. Un contador de mentiras que siempre deja pasar, y la app encendida otra vez con el.
 */
let contador = null;
async function encenderConTopes() {
  const contestar = ([orden, ...resto]) => {
    const llaves = Number(resto[1]);
    if (/^evalsha?$/i.test(orden)) return llaves === 1 ? 1 : [Number(resto[2 + llaves]) - 1, Number(resto[2 + llaves])];
    return /^set$/i.test(orden) ? "OK" : null;
  };
  contador = http.createServer((pedido, respuesta) => {
    let cuerpo = "";
    pedido.on("data", (x) => (cuerpo += x));
    pedido.on("end", () => {
      const datos = JSON.parse(cuerpo || "[]");
      respuesta.writeHead(200, { "Content-Type": "application/json" });
      respuesta.end(JSON.stringify(/pipeline|multi-exec/.test(pedido.url) ? datos.map((o) => ({ result: contestar(o) })) : { result: contestar(datos) }));
    });
  });
  await new Promise((listo) => contador.listen(8079, "127.0.0.1", listo));
  const responde = () => fetch(`${BASE}/terminos`, { redirect: "manual" }).then((r) => r.status, () => 0);
  const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));
  spawnSync("fuser", ["-k", "3000/tcp"]);
  spawnSync("pkill", ["-f", "next-server"]);
  for (let i = 0; i < 40 && (await responde()); i++) await esperar(250);
  const bitacora = fs.openSync(path.join(process.env.RUNNER_TEMP ?? ".", "app.log"), "a");
  spawn("pnpm", ["exec", "next", "start", "-p", "3000"], {
    cwd: path.resolve("apps/web"),
    env: { ...process.env, UPSTASH_REDIS_REST_URL: "http://127.0.0.1:8079", UPSTASH_REDIS_REST_TOKEN: "contador-de-mentiras" },
    detached: true,
    stdio: ["ignore", bitacora, bitacora],
  }).unref();
  for (let i = 0; i < 120; i++) {
    if ((await responde()) === 200) return;
    await esperar(500);
  }
  throw new Error("la app no volvio a encender");
}

/** Los avisos de antes ya no cuentan. */
const alDia = (...telefonos) => telefonos.forEach((t) => (t.leidos = t.avisos.length));
const ultimaLinea = (texto) => texto.split("\n").pop();
const limpio = (texto, largo = 220) => texto.replace(/\s+/g, " ").trim().slice(0, largo);
const tarjetaDe = (t, texto) => t.page.locator("article").filter({ hasText: texto });
async function menuDe(t, texto) {
  const hoja = t.page.getByRole("dialog", { name: "Opciones de publicación" });
  await t.tocarHasta(tarjetaDe(t, texto).first().getByRole("button", { name: "Más opciones" }), hoja);
  return hoja;
}
async function verEnRegistro(t, titulo, selector = "main", largo = 1_500) {
  console.log(`   VISTA ${titulo}\n${(await t.leer(selector, largo)).split("\n").map((l) => `      : ${l}`).join("\n")}`);
}

// Una persona con prisa: un solo toque, y cuanto tarda en verse lo que abre.
const TOPE_DE_PANTALLA = LENTO ? 15_000 : 8_000;
const aLaVista = (cosa) => cosa.filter({ visible: true }).first();
const atras = (t) => () => t.page.goBack({ waitUntil: "commit" });
/** Un segmento de los de vidrio, ya elegido o por elegir. */
const segmento = (t, dice, opciones = {}) => aLaVista(t.page.getByRole("radio", { name: dice, ...opciones }));
/** «Solicitudes» o «Comunidades», arriba en el inicio. */
const pestana = (t, dice) => aLaVista(t.page.getByRole("link", { name: dice, exact: true }));

/**
 * Hace una sola cosa (tocar un boton o regresar) y dice en cuantos milisegundos sale `cosa`, que no debe estar en la
 * pantalla de antes. El toque de ensayo no toca: espera a que nada tape el boton, para que un aviso no cuente.
 */
async function tardaEnSalir(t, que, hacer, cosa) {
  const esBoton = typeof hacer !== "function";
  if (esBoton) await hacer.click({ trial: true });
  const t0 = Date.now();
  await (esBoton ? hacer.click() : hacer());
  const salio = await cosa.waitFor({ timeout: Math.max(1, TOPE_DE_PANTALLA - (Date.now() - t0)) }).then(() => true, () => false);
  exigir(salio, `${que}: no salio en ${TOPE_DE_PANTALLA / 1000} s; en ${rutaCorta(t.page.url())} se ve «${limpio(await t.leer("body", 1_200), 400)}»`);
  return `${que} ${Date.now() - t0} ms`;
}

/** Despues de guardar algo: atras, Chat, Inicio y otra vez la pestaña de donde salio. */
async function regresarConPrisa(t, { alRegresar, arriba, alVolver }) {
  const barra = (id, ruta) => t.page.locator(t.ancho === 1280 ? `aside.shell-barra-lateral nav a[href="${ruta}"]` : `#${id}`);
  const encabezado = (dice) => aLaVista(t.page.getByRole("heading", { name: dice, exact: true }));
  const t0 = Date.now();
  const dichos = [
    await tardaEnSalir(t, "atras", atras(t), alRegresar),
    await tardaEnSalir(t, "Chat", barra("nav-chat", "/chat"), encabezado("Mensajes")),
    await tardaEnSalir(t, "Inicio", barra("nav-inicio", "/"), encabezado("Categorías")),
    await tardaEnSalir(t, arriba, pestana(t, arriba), alVolver),
  ];
  const segundos = Math.round((Date.now() - t0) / 1000);
  // Pasados 30 s la app vuelve a pedir la pantalla de todos modos, y la vuelta ya no prueba lo que tiene que probar.
  return `${dichos.join(", ")}; toda la vuelta en ${segundos} s${segundos < 30 ? "" : ", DEMASIADO: no cuenta como volver pronto"}`;
}

/** Una solicitud abierta en Puebla, de la categoria Hogar. */
function solicitudDe(persona, titulo) {
  const id = crypto.randomUUID();
  psql(`
    insert into public.purchase_requests (id, buyer_id, title, description, ubicacion_geo, expires_at)
      values (${lit(id)}, ${lit(persona.id)}, ${lit(titulo)}, 'Solicitud de prueba del recorrido.', st_setsrid(st_makepoint(${PUEBLA.lng}, ${PUEBLA.lat}), 4326)::geography, now() + interval '5 days');
    insert into public.purchase_request_categories (request_id, categoria_id) select ${lit(id)}, c.id from public.categories c where c.slug = 'hogar';`);
  return id;
}

/** Una comunidad ya hecha, por SQL: para cuando fundarla no es lo que se prueba. */
function comunidadDe(dueno, nombre, { descripcion = "Comunidad de prueba del recorrido.", grados = [0, 0] } = {}) {
  const id = crypto.randomUUID();
  psql(`
    insert into public.communities (id, nombre, descripcion, owner_id, centro, categoria_id)
      values (${lit(id)}, ${lit(nombre)}, ${lit(descripcion)}, ${lit(dueno.id)},
        st_setsrid(st_makepoint(${(PUEBLA.lng + grados[0]).toFixed(2)}, ${(PUEBLA.lat + grados[1]).toFixed(2)}), 4326)::geography, 'comunidad-vecinal');
    insert into public.community_members (community_id, user_id, role, joined_at) values (${lit(id)}, ${lit(dueno.id)}, 'owner', now() - interval '20 days');`);
  return id;
}
const meter = (comunidad, persona, { rol = "member", hace = "3 days" } = {}) =>
  psql(`insert into public.community_members (community_id, user_id, role, joined_at) values (${lit(comunidad)}, ${lit(persona.id)}, ${lit(rol)}, now() - interval ${lit(hace)})
    on conflict (user_id, community_id) do update set left_at = null, role = excluded.role;`);
const dentroDe = (comunidad, persona) =>
  una(`select count(*)::int n from public.community_members where community_id = ${lit(comunidad)} and user_id = ${lit(persona.id)} and left_at is null`).n === 1;
/** De la mas nueva a la mas vieja, cada tres minutos y con microsegundos, como nacen de verdad. */
function publicarPorSql(comunidad, lista) {
  psql(`
    create temp table x (autor uuid, texto text, o int);
    insert into x values ${lista.map(({ autor, texto }, i) => `(${lit(autor.id)}, ${lit(texto)}, ${i})`).join(", ")};
    insert into public.community_posts (community_id, author_id, cuerpo) select ${lit(comunidad)}, autor, texto from x order by o desc;
    update public.community_posts p set created_at = now() - interval '3 minutes' * (x.o + 1) - interval '1 microsecond' * ((x.o * 7919) % 900000)
      from x where p.community_id = ${lit(comunidad)} and p.author_id = x.autor and p.cuerpo = x.texto;`);
}
const idDePost = (comunidad, empieza) =>
  una(`select id from public.community_posts where community_id = ${lit(comunidad)} and starts_with(cuerpo, ${lit(empieza)}) order by created_at desc limit 1`)?.id;
/** `inicia` y `termina` son expresiones de SQL. Con fecha de alta vieja no gastan los 5 eventos del dia. */
function eventoDe(comunidad, creador, { titulo, inicia, termina = "null", cupo = null, lugar = "Parque de prueba", van = [] }) {
  const id = crypto.randomUUID();
  psql(`
    insert into public.community_events (id, community_id, creado_por, titulo, inicia_at, termina_at, lugar_nombre, cupo, created_at)
      values (${lit(id)}, ${lit(comunidad)}, ${lit(creador.id)}, ${lit(titulo)}, ${inicia}, ${termina}, ${lit(lugar)}, ${cupo ?? "null"}, now() - interval '3 days');
    ${van.map((p) => `insert into public.community_event_rsvps (event_id, user_id) values (${lit(id)}, ${lit(p.id)});`).join("\n")}`);
  return id;
}
function enlaceDe(comunidad, { dias = 30, tope = null } = {}) {
  const token = crypto.randomBytes(32).toString("hex");
  psql(`insert into public.community_invites (community_id, token, expira_at, max_usos) values (${lit(comunidad)}, ${lit(token)}, now() + interval '1 day' * ${dias}, ${tope ?? "null"});`);
  return `${BASE}/comunidades/unirse/${token}`;
}
const van = (evento) => una(`select asistentes_count n, (select count(*)::int from public.community_event_rsvps r where r.event_id = e.id) filas from public.community_events e where id = ${lit(evento)}`);
// La tarea de los recordatorios corre sola cada quince minutos: aqui se corre a mano.
try {
  psql("select cron.unschedule(jobid) from cron.job where jobname = 'recordatorios-de-eventos';");
} catch (e) {
  console.log(`   la tarea de los recordatorios no se pudo apagar: ${String(e.message ?? e).slice(0, 160)}`);
}
/** El aviso que salga, o lo que haya en pantalla si no sale ninguno nuevo. */
const loQueDiga = (t, ms = 8_000) =>
  t.aviso(/\S/, ms).catch(async () => limpio((await t.page.locator("[data-sonner-toast]").allInnerTexts()).join(" ")) || "no dice nada");

try {
  // ─── Sin cuenta ───────────────────────────────────────────────────────────────
  await paso("Sin cuenta, /comunidades abre Comunidades y no el inicio de sesion", G, async () => {
    await G.ir("/comunidades");
    exigir(!G.ruta.startsWith("/login"), `acabo en ${G.ruta}`);
    await G.revisar("sin-cuenta-comunidades");
    return G.ruta;
  });

  // ─── Fundar ───────────────────────────────────────────────────────────────────
  await paso("Quien organiza entra y vuelve a Comunidades", O, async () => {
    await O.ir("/login?next=%2Fcomunidades");
    await O.revisar("iniciar-sesion");
    await O.entrar(organiza);
    await O.page.getByRole("heading", { name: "Aún no perteneces a ninguna comunidad" }).waitFor();
    const alEntrar = O.ruta;
    await O.page.waitForURL((u) => u.search.includes("feed=comunidades"), { timeout: 8_000 }).catch(() => {});
    await O.revisar("comunidades-sin-ninguna");
    return `al entrar ${alEntrar}; despues ${O.ruta}; la pagina dice ${await O.page.evaluate(() => location.pathname + location.search)}`;
  });

  await paso("Fundar: dice que falta, y un doble toque funda una sola", O, async () => {
    const hoja = O.page.getByRole("dialog", { name: "Fundar comunidad" });
    await O.tocarHasta(O.page.locator('button[aria-label="Fundar comunidad"]').first(), hoja);
    const aviso = await hoja.getByText(/^Para fundarla falta/).innerText();
    await O.revisar("fundar-vacio", { completa: false });
    await hoja.locator("#fundar-nombre").fill(NOMBRE);
    await hoja.locator("#fundar-categoria").selectOption({ index: 1 });
    await hoja.locator("#fundar-descripcion").fill("Para probar cómo se organiza una colonia desde el teléfono.");
    await O.revisar("fundar-lleno", { completa: false });
    await hoja.getByRole("button", { name: "Fundar comunidad", exact: true }).dblclick();
    await O.page.waitForURL(/\/comunidades\/[0-9a-f-]{36}/, { timeout: 45_000 });
    ID = /\/comunidades\/([0-9a-f-]{36})/.exec(O.page.url())[1];
    await O.aviso(/Fundaste/);
    const n = una(`select count(*)::int n from public.communities where fundador_id = ${lit(organiza.id)}`).n;
    exigir(n === 1, `hay ${n} comunidades suyas`);
    await O.revisar("comunidad-recien-fundada");
    return `«${aviso}»`;
  });

  // ─── Invitar ──────────────────────────────────────────────────────────────────
  await paso("Administrar abre con todas sus partes", O, async () => {
    falta(ID);
    await O.page.getByRole("link", { name: "Administrar" }).click();
    await O.page.waitForURL(/\/administrar$/, { timeout: 45_000 });
    for (const t of ["Invitar", "Eventos", "Miembros", "Números", "Categoría y foto", "Descripción", "Visibilidad", "Centro de la comunidad", "Moderadores", "Eliminar comunidad"])
      await O.page.getByRole("heading", { name: t, exact: true }).first().waitFor();
    await O.revisar("administrar-vacia");
  });

  await paso("Descripcion: se guarda", O, async () => {
    falta(ID);
    const parte = seccion(O, "Descripción");
    await parte.getByRole("textbox").fill("Nos juntamos los sábados para cuidar el parque de la colonia.");
    await parte.getByRole("button").last().click();
    return O.aviso(/Descripción guardada/);
  });

  await paso("Invitacion: se crea el enlace y se copia", O, async () => {
    falta(ID);
    const parte = seccion(O, "Invitar");
    await parte.getByRole("button", { name: "Crear enlace" }).click();
    await O.aviso(/Enlace creado/);
    const fila = parte.locator("li").first();
    const texto = new URL(await fila.getByRole("link", { name: /WhatsApp/ }).getAttribute("href")).searchParams.get("text");
    ENLACE = /https?:\/\/\S+\/comunidades\/unirse\/\S+/.exec(texto)?.[0] ?? "";
    exigir(ENLACE.startsWith(`${BASE}/comunidades/unirse/`), `el mensaje de WhatsApp dice: ${texto.replace(/unirse\/\S+/, "unirse/<token>")}`);
    if (MOTOR === "chrome") {
      await fila.getByRole("button", { name: "Copiar" }).click();
      await O.aviso(/Enlace copiado/);
      exigir((await O.page.evaluate(() => navigator.clipboard.readText())) === ENLACE, "lo copiado no es el enlace");
    }
    return texto.replace(/unirse\/\S+/, "unirse/<token>");
  });

  await paso("QR: el de la pantalla, el que se descarga y el de la direccion /qr dicen el mismo enlace", O, async () => {
    falta(ENLACE);
    const fila = seccion(O, "Invitar").locator("li").first();
    await fila.getByRole("button", { name: "QR", exact: true }).click();
    const imagen = fila.getByAltText("Código QR de la invitación");
    await imagen.waitFor();
    // Al centro: con scrollIntoViewIfNeeded queda detras de la barra de abajo y la captura sale tapada.
    const medida = await imagen.evaluate((e) => {
      e.scrollIntoView({ block: "center", behavior: "instant" });
      const r = e.getBoundingClientRect();
      const tapadas = [[4, 4], [r.width - 4, 4], [4, r.height - 4], [r.width - 4, r.height - 4]].filter(([x, y]) => document.elementFromPoint(r.left + x, r.top + y) !== e).length;
      return { ancho: Math.round(r.width), alto: Math.round(r.height), arriba: Math.round(r.top), tapadas };
    });
    await O.page.waitForTimeout(400);
    const pantalla = path.join(SALIDA, "qr-pantalla.png");
    await imagen.screenshot({ path: pantalla, style: "[data-sonner-toaster] { visibility: hidden !important }" });
    const [descarga] = await Promise.all([O.page.waitForEvent("download"), fila.getByRole("link", { name: "Descargar QR" }).click()]);
    const bajado = path.join(SALIDA, "qr-descargado.png");
    await descarga.saveAs(bajado);
    const respuesta = await O.page.request.get(`${ENLACE}/qr`);
    const servido = path.join(SALIDA, "qr-servido.png");
    fs.writeFileSync(servido, await respuesta.body());
    const dice = { pantalla: leerQr(pantalla), descarga: leerQr(bajado), servido: leerQr(servido) };
    const malos = Object.entries(dice).filter(([, enlace]) => enlace !== ENLACE);
    exigir(malos.length === 0, `no dicen el enlace: ${malos.map(([cual, enlace]) => `${cual} (leyo ${enlace.length} letras de ${ENLACE.length})`).join(", ")}; en pantalla ${JSON.stringify(medida)}`);
    await O.revisar("invitacion-con-qr");
    return `tres QR leidos con otro programa; en pantalla ${medida.ancho}x${medida.alto}; ${descarga.suggestedFilename()}, ${respuesta.headers()["content-type"]}`;
  });

  // ─── Llegar por la invitacion ─────────────────────────────────────────────────
  await paso("Sin cuenta, el enlace ensena la comunidad y como entrar", G, async () => {
    falta(ENLACE);
    await G.ir(ENLACE);
    await G.page.getByRole("heading", { name: NOMBRE }).waitFor();
    await G.page.getByRole("link", { name: "Ya tengo cuenta" }).waitFor();
    await G.revisar("invitacion-sin-cuenta");
    await G.page.getByRole("link", { name: "Crear cuenta" }).click();
    await G.page.waitForURL(/\/register/);
    await G.revisar("invitacion-crear-cuenta");
    return (await G.textoVisible()).slice(0, 80);
  });

  await paso("Con cuenta: entra, vuelve a la invitacion y se une", I, async () => {
    falta(ENLACE);
    await I.ir(ENLACE);
    await I.page.getByRole("link", { name: "Ya tengo cuenta" }).click();
    await I.page.waitForURL(/\/login/);
    await I.entrar(invitada);
    exigir(/\/comunidades\/unirse\//.test(I.ruta), `tras entrar acabo en ${I.ruta}`);
    await I.revisar("invitacion-con-cuenta");
    await I.page.getByRole("button", { name: "Unirme" }).dblclick();
    await I.page.waitForURL(new RegExp(`/comunidades/${ID}$`), { timeout: 45_000 });
    exigir(rolDe(invitada)?.role === "member", `en la base: ${JSON.stringify(rolDe(invitada))}`);
    await I.revisar("comunidad-como-miembro");
    const usos = una(`select usos from public.community_invites where community_id = ${lit(ID)}`).usos;
    exigir(usos === 1, `el enlace cuenta ${usos} usos con una persona`);
  });

  for (const [t, persona] of [[M, modera], [V, vetada]]) {
    await paso(`Otra persona se une por el enlace: ${persona.nombre}`, t, async () => {
      falta(ENLACE);
      await t.ir(`/login?next=${encodeURIComponent(new URL(ENLACE).pathname)}`);
      await t.entrar(persona);
      await t.page.getByRole("button", { name: "Unirme" }).click();
      await t.page.waitForURL(new RegExp(`/comunidades/${ID}$`), { timeout: 45_000 });
      exigir(rolDe(persona)?.role === "member", "no quedo como miembro");
    });
  }

  // ─── El muro ──────────────────────────────────────────────────────────────────
  await paso("Publicar con foto: un doble toque deja una sola publicacion", O, async () => {
    falta(ID);
    await O.ir(`/comunidades/${ID}`);
    const muro = O.page.locator('section[aria-label="Muro"]');
    await muro.getByRole("textbox", { name: `Comparte algo con ${NOMBRE}` }).fill(TEXTO);
    await muro.locator('input[type="file"]').first().setInputFiles(FOTO([200, 90, 40]));
    await muro.getByAltText("Imagen 1 por publicar").waitFor();
    await O.revisar("publicar-borrador");
    await muro.getByRole("button", { name: "Publicar", exact: true }).dblclick();
    const tarjeta = O.page.locator("article").filter({ hasText: TEXTO });
    await tarjeta.first().waitFor({ timeout: 45_000 });
    await O.page.waitForTimeout(2_500);
    exigir((await tarjeta.count()) === 1, `en pantalla hay ${await tarjeta.count()}`);
    const n = una(`select count(*)::int n from public.community_posts where community_id = ${lit(ID)}`).n;
    exigir(n === 1, `en la base hay ${n}`);
    const foto = tarjeta.locator('img[alt^="Imagen 1"]');
    await foto.waitFor();
    await O.page.waitForFunction((alt) => [...document.images].some((i) => i.alt.startsWith(alt) && i.naturalWidth > 0), "Imagen 1");
    await O.revisar("muro-con-foto");
  });

  await paso("La foto se amplia y se cierra", O, async () => {
    await O.page.getByRole("button", { name: /^Ver Imagen 1/ }).click();
    const grande = O.page.getByRole("dialog", { name: "Imagen ampliada" });
    await grande.waitFor();
    await O.revisar("foto-ampliada", { completa: false });
    await grande.getByRole("button", { name: "Cerrar" }).click();
    await grande.waitFor({ state: "detached" });
  });

  await paso("Quien entro comenta, reacciona y guarda", I, async () => {
    falta(ID);
    await I.ir(`/comunidades/${ID}`);
    const tarjeta = I.page.locator("article").filter({ hasText: TEXTO }).first();
    await tarjeta.getByRole("button", { name: "Me gusta", exact: true }).click();
    await tarjeta.getByRole("button", { name: "Quitar me gusta" }).waitFor();
    await I.tocarHasta(tarjeta.getByRole("button", { name: "Más opciones" }), I.page.getByRole("dialog", { name: "Opciones de publicación" }));
    await I.revisar("opciones-de-publicacion", { completa: false });
    exigir((await I.page.getByRole("button", { name: "Fijar", exact: true }).count()) === 0, "quien no manda ve «Fijar»");
    await I.page.getByRole("button", { name: "Guardar publicación" }).click();
    await I.aviso(/Publicación guardada/);
    await tarjeta.getByRole("link", { name: /^Comentar/ }).click();
    await I.page.waitForURL(/\/publicacion\//);
    await I.page.getByRole("textbox", { name: "Escribe un comentario" }).fill("Yo llevo guantes y bolsas.");
    await I.revisar("hilo-escribiendo");
    await I.page.getByRole("button", { name: "Comentar", exact: true }).dblclick();
    await I.page.locator('section[aria-label="Comentarios"]').getByText("Yo llevo guantes y bolsas.").first().waitFor();
    await I.page.waitForTimeout(1_500);
    const n = una(`select count(*)::int n from public.community_posts where community_id = ${lit(ID)} and parent_post_id is not null`).n;
    exigir(n === 1, `hay ${n} comentarios iguales`);
    await I.revisar("hilo-con-comentario");
  });

  await paso("Fijar: quien organiza la fija y los demas la ven arriba", O, async () => {
    falta(ID);
    await O.ir(`/comunidades/${ID}`);
    const tarjeta = O.page.locator("article").filter({ hasText: TEXTO }).first();
    await O.tocarHasta(tarjeta.getByRole("button", { name: "Más opciones" }), O.page.getByRole("dialog", { name: "Opciones de publicación" }));
    await O.page.getByRole("button", { name: "Fijar", exact: true }).click();
    await O.aviso(/Publicación fijada/);
    await O.revisar("muro-con-fijada");
    await I.ir(`/comunidades/${ID}`);
    const arriba = I.page.getByRole("region", { name: "Publicaciones fijadas" });
    await arriba.getByText(TEXTO).waitFor();
    await I.revisar("muro-con-fijada-miembro");
    return `fijadas: ${una(`select count(*)::int n from public.community_post_pins where community_id = ${lit(ID)}`).n}`;
  });

  await paso("A quien organiza le llega el aviso del comentario", O, async () => {
    await O.ir("/notificaciones");
    await O.revisar("avisos-de-quien-organiza");
    const avisos = avisosDe(organiza);
    exigir(avisos.some((a) => a.tipo === "comunidad_comentario"), `avisos: ${JSON.stringify(avisos)}`);
    return avisos.map((a) => `«${a.titulo}: ${a.mensaje}»`).join(" ");
  });

  // ─── Eventos ──────────────────────────────────────────────────────────────────
  await paso("Evento: sin datos dice que falta; con datos se crea una sola vez", O, async () => {
    falta(ID);
    await O.ir(`/comunidades/${ID}/administrar`);
    const parte = seccion(O, "Eventos");
    const hoja = O.page.getByRole("dialog", { name: "Crear evento" });
    await O.tocarHasta(parte.getByRole("button", { name: "Crear evento" }), hoja);
    await O.revisar("evento-vacio", { completa: false });
    const guardar = hoja.getByRole("button", { name: "Crear evento", exact: true });
    await guardar.click();
    const motivo = await hoja.getByRole("alert").innerText();
    await hoja.getByLabel("Título").fill(EVENTO);
    await hoja.getByLabel("Descripción (opcional)").fill("Traigan guantes. Terminamos con agua de jamaica.");
    await hoja.getByLabel("Fecha de inicio").fill(fechaPuebla(2));
    await hoja.getByLabel("Hora de inicio").fill("10:30");
    await hoja.getByRole("button", { name: "Agregar hora de fin" }).click();
    await hoja.getByLabel("Hora de fin").fill("12:00");
    await hoja.getByPlaceholder("Busca el lugar del evento").click(); // apagado mientras carga el mapa: click espera, teclear no
    await hoja.getByPlaceholder("Busca el lugar del evento").pressSequentially("parque", { delay: 40 });
    await hoja.getByRole("button", { name: /Parque de prueba/ }).first().click();
    await hoja.getByLabel("Nombre del lugar").fill("Parque de prueba, junto a la fuente");
    const direccion = await hoja.getByLabel("Dirección (opcional)").inputValue();
    await hoja.locator('input[type="file"]').setInputFiles(FOTO([40, 120, 200]));
    await hoja.getByAltText("Foto del evento").waitFor();
    await hoja.getByLabel("Cupo (opcional)").fill("100");
    await O.revisar("evento-lleno", { completa: false });
    await guardar.dblclick();
    await O.aviso(/Evento creado/);
    await hoja.waitFor({ state: "detached" });
    const eventos = filas(`select id, titulo, cupo, inicia_at, termina_at, foto_path is not null as con_foto, lugar_direccion from public.community_events where community_id = ${lit(ID)}`);
    exigir(eventos.length === 1, `en la base hay ${eventos.length} eventos`);
    EVENTO_ID = eventos[0].id;
    exigir(eventos[0].con_foto && eventos[0].cupo === 100, JSON.stringify(eventos[0]));
    const local = new Date(eventos[0].inicia_at).toLocaleString("es-MX", { timeZone: "America/Mexico_City", hour12: false });
    exigir(/10:30/.test(local), `empieza ${local}`);
    await O.revisar("administrar-con-evento");
    return `vacio: «${motivo}»; direccion puesta sola: «${direccion}»; ${local}`;
  });

  await paso("A los miembros les llega el evento nuevo", I, async () => {
    const avisos = avisosDe(invitada);
    exigir(avisos.some((a) => a.tipo === "comunidad_evento"), `avisos: ${JSON.stringify(avisos)}`);
    await I.ir("/notificaciones");
    await I.revisar("avisos-de-miembro");
    return avisos.map((a) => `«${a.titulo}: ${a.mensaje}»`).join(" ");
  });

  await paso("Eventos: la lista, el detalle, «Asistiré» y el calendario", I, async () => {
    falta(EVENTO_ID);
    await I.ir(`/comunidades/${ID}/eventos`);
    await I.revisar("lista-de-eventos");
    await I.page.getByRole("link", { name: new RegExp(EVENTO) }).first().click();
    await I.page.waitForURL(new RegExp(EVENTO_ID));
    const boton = I.page.locator('[data-interaccion-control="asistir_evento"]');
    await boton.waitFor();
    await I.revisar("evento-antes-de-asistir");
    await boton.click();
    await I.page.locator('[data-interaccion-control="quitar_asistencia_evento"]').waitFor();
    await I.page.waitForTimeout(1_200);
    const van = una(`select asistentes_count n from public.community_events where id = ${lit(EVENTO_ID)}`).n;
    exigir(van === 1, `la base cuenta ${van}`);
    await I.page.getByText("1 de 100 lugares ocupados").waitFor();
    const enlaces = await I.page.locator('a[data-interaccion-control="calendario_evento"]').evaluateAll((as) => as.map((a) => a.href));
    const ics = await I.page.request.get(enlaces.find((e) => e.startsWith(BASE)));
    const cuerpo = await ics.text();
    exigir(/BEGIN:VCALENDAR/.test(cuerpo) && cuerpo.includes(`SUMMARY:${EVENTO}`) && /DTSTART/.test(cuerpo), cuerpo.slice(0, 200));
    await I.revisar("evento-con-asistencia");
    return `${ics.headers()["content-type"]}; ${/DTSTART.*/.exec(cuerpo)[0].trim()}; ${/DTEND.*/.exec(cuerpo)?.[0].trim()}; google: ${enlaces.some((e) => e.includes("calendar.google"))}`;
  });

  await paso("El evento en el muro de todas mis comunidades y en su hilo: se entiende que es un evento", I, async () => {
    falta(EVENTO_ID);
    await I.ir("/?feed=comunidades");
    const tarjeta = tarjetaDe(I, EVENTO).first();
    await tarjeta.waitFor();
    await I.revisar("muro-unificado-con-evento");
    await verEnRegistro(I, "muro de todas mis comunidades");
    const enMuro = limpio(await tarjeta.innerText());
    await tarjeta.getByRole("link", { name: /^Comentar/ }).click();
    await I.page.waitForURL(/\/publicacion\//);
    await I.revisar("hilo-de-evento");
    const enHilo = limpio(await I.textoVisible());
    const enlaces = await I.page.locator('main a[href*="/eventos/"]').count();
    await menuDe(I, EVENTO);
    await I.page.getByRole("button", { name: "Guardar publicación" }).click();
    await I.aviso(/Publicación guardada/);
    await I.ir("/?feed=comunidades&tab=mias");
    await I.page.getByRole("button", { name: /Publicaciones guardadas/ }).click();
    await tarjetaDe(I, EVENTO).first().waitFor();
    const enGuardadas = limpio(await tarjetaDe(I, EVENTO).first().innerText());
    await menuDe(I, EVENTO);
    await I.page.getByRole("button", { name: "Quitar de guardadas" }).click();
    await I.aviso(/quitada de guardadas/);
    exigir(enlaces > 0 || /10:30/.test(enMuro + enHilo), `en el muro dice «${enMuro}», en su hilo «${enHilo}» y en Publicaciones guardadas «${enGuardadas}»: ni fecha, ni lugar, ni enlace al evento`);
    return `en el muro «${enMuro}»; en su hilo «${enHilo}»; en guardadas «${enGuardadas}»; enlaces al evento: ${enlaces}`;
  });

  await paso("Sin cuenta, el evento de una comunidad publica se ve y ofrece entrar", G, async () => {
    falta(EVENTO_ID);
    await G.ir(`/comunidades/${ID}/eventos/${EVENTO_ID}`);
    await G.page.getByRole("heading", { name: EVENTO }).waitFor();
    exigir((await G.page.locator('[data-interaccion-control="asistir_evento"]').count()) === 0, "sin cuenta sale «Asistiré»");
    await G.revisar("evento-sin-cuenta");
    return `${G.page.url().includes("/login") ? "login" : "evento"}; titulo: ${await G.page.title()}`;
  });

  await paso("Editar el evento avisa a quien va", O, async () => {
    falta(EVENTO_ID);
    await O.ir(`/comunidades/${ID}/administrar`);
    const hoja = O.page.getByRole("dialog", { name: "Editar evento" });
    await O.tocarHasta(O.page.getByRole("button", { name: `Editar ${EVENTO}` }), hoja);
    await O.revisar("evento-editar", { completa: false });
    exigir((await hoja.getByLabel("Hora de inicio").inputValue()) === "10:30", "la hora no es la que se guardo");
    await hoja.getByLabel("Hora de inicio").fill("11:00");
    await hoja.getByRole("button", { name: "Guardar cambios" }).click();
    const aviso = await O.aviso(/Cambios guardados/);
    const suyos = avisosDe(invitada);
    exigir(suyos.filter((a) => a.tipo === "comunidad_evento").length === 2, `avisos: ${JSON.stringify(suyos)}`);
    return `${aviso}; a quien va: «${suyos[0].titulo}: ${suyos[0].mensaje}»`;
  });

  // ─── Mando ────────────────────────────────────────────────────────────────────
  await paso("Nombrar moderadora, y ella no ve lo que es solo de quien organiza", O, async () => {
    falta(ID);
    const fila = seccion(O, "Moderadores").locator("li").filter({ hasText: "Mila" });
    await fila.getByRole("button", { name: "Nombrar" }).click();
    const aviso = await O.aviso(/ahora modera la comunidad/);
    exigir(rolDe(modera)?.role === "moderator", JSON.stringify(rolDe(modera)));
    await M.ir(`/comunidades/${ID}/administrar`);
    await M.page.getByRole("heading", { name: "Miembros", exact: true }).waitFor();
    for (const t of ["Moderadores", "Eliminar comunidad"])
      exigir((await M.page.getByRole("heading", { name: t, exact: true }).count()) === 0, `la moderadora ve «${t}»`);
    await M.revisar("administrar-como-moderadora");
    return aviso;
  });

  await paso("Sacar y vetar", M, async () => {
    falta(ID);
    const sacar = M.page.getByRole("button", { name: /^Sacar a Vera/ });
    const pregunta = M.page.getByRole("dialog", { name: /¿Sacar a Vera/ });
    await M.tocarHasta(sacar, pregunta);
    await pregunta.getByRole("checkbox").check();
    await M.revisar("sacar-y-vetar", { completa: false });
    await pregunta.getByRole("button", { name: "Sacar", exact: true }).click();
    const aviso = await M.aviso(/sali[oó]/);
    exigir(rolDe(vetada)?.left_at, `sigue dentro: ${JSON.stringify(rolDe(vetada))}`);
    exigir(una(`select count(*)::int n from public.community_bans where community_id = ${lit(ID)}`).n === 1, "no quedo el veto");
    await seccion(M, "Miembros").getByText(/Vera/).first().waitFor();
    await M.revisar("con-una-persona-vetada");
    return aviso;
  });

  await paso("Quien fue vetada: que ve en la comunidad y en el enlace", V, async () => {
    falta(ID, ENLACE);
    await V.ir(`/comunidades/${ID}`);
    await V.revisar("vetada-en-la-comunidad");
    const enComunidad = (await V.textoVisible()).slice(0, 160);
    await V.ir(ENLACE);
    await V.page.getByRole("button", { name: "Unirme" }).click();
    // El anunciador de rutas de Next tambien es role="alert": se deja fuera.
    const motivo = await V.page.locator('[role="alert"]:not(#__next-route-announcer__)').first().innerText();
    await V.revisar("vetada-en-la-invitacion");
    exigir(rolDe(vetada)?.left_at, "volvio a entrar");
    return `comunidad: «${enComunidad}»; enlace: «${motivo}»`;
  });

  await paso("Quitar el veto y volver a entrar", O, async () => {
    falta(ID, ENLACE);
    await O.ir(`/comunidades/${ID}/administrar`);
    await O.page.getByRole("button", { name: /^Quitar veto a Vera/ }).click();
    const aviso = await O.aviso(/ya puede volver a entrar/);
    await V.ir(ENLACE);
    await V.page.getByRole("button", { name: "Unirme" }).click();
    await V.page.waitForURL(new RegExp(`/comunidades/${ID}$`), { timeout: 45_000 });
    exigir(rolDe(vetada)?.left_at === null, "no volvio a entrar");
    return aviso;
  });

  // ─── Listas de mas de una pagina ──────────────────────────────────────────────
  await paso("Listas por paginas: 60 que van, 60 mas dentro y 60 vetadas", O, async () => {
    falta(ID, EVENTO_ID);
    const van = sembrarPersonas(`va-${SUF.toLowerCase()}-`, 60);
    const fuera = sembrarPersonas(`fuera-${SUF.toLowerCase()}-`, 60);
    const lista = (ids) => ids.map(lit).join(",");
    psql(`
      insert into public.community_members (community_id, user_id, joined_at) select ${lit(ID)}, u, now() - interval '1 minute' * o from unnest(array[${lista(van)}]::uuid[]) with ordinality t(u, o);
      insert into public.community_event_rsvps (event_id, user_id, created_at) select ${lit(EVENTO_ID)}, u, now() - interval '1 minute' * o from unnest(array[${lista(van)}]::uuid[]) with ordinality t(u, o);
      insert into public.community_bans (community_id, user_id, vetado_por, created_at) select ${lit(ID)}, u, ${lit(organiza.id)}, now() - interval '1 minute' * o from unnest(array[${lista(fuera)}]::uuid[]) with ordinality t(u, o);`);
    const c = una(`select e.asistentes_count van, c.miembros_count dentro from public.community_events e join public.communities c on c.id = e.community_id where e.id = ${lit(EVENTO_ID)}`);
    return `la base cuenta ${c.van} que van y ${c.dentro} dentro`;
  });

  await paso("Asistentes: primera pagina de 50 y «Cargar más» hasta el final", O, async () => {
    await O.ir(`/comunidades/${ID}/administrar`);
    const hoja = O.page.getByRole("dialog", { name: "Asistentes" });
    await O.tocarHasta(O.page.getByRole("button", { name: `Asistentes de ${EVENTO}` }), hoja);
    await hoja.locator("li").first().waitFor();
    const primera = await hoja.locator("li").count();
    await O.revisar("asistentes-primera-pagina", { completa: false });
    await hoja.getByRole("button", { name: "Cargar más" }).click();
    await O.page.waitForFunction((n) => document.querySelectorAll('[role="dialog"] li').length > n, primera);
    const todas = await hoja.locator("li").count();
    const nombres = await hoja.locator("li").allInnerTexts();
    exigir(primera === 50 && todas === 61, `primera ${primera}, al final ${todas} (van 61)`);
    exigir(new Set(nombres).size === nombres.length, "hay personas repetidas");
    exigir((await hoja.getByRole("button", { name: "Cargar más" }).count()) === 0, "sigue el boton de cargar");
    await O.revisar("asistentes-completa", { completa: false });
    const texto = await hoja.getByText(/lugares ocupados/).innerText();
    await hoja.getByRole("button", { name: "Cerrar" }).last().click();
    return `${primera} y luego ${todas}; «${texto}»`;
  });

  await paso("Vetados y miembros: cada lista carga su segunda pagina sin repetir a nadie", O, async () => {
    const parte = seccion(O, "Miembros");
    // Al cerrar la hoja de Asistentes, Safari regresa la pagina a su lugar un instante despues, y el toque caia en otro lado.
    await O.page.waitForTimeout(1_500);
    const vetados = parte.locator("ul").last().locator("li");
    await parte.getByRole("button", { name: "Cargar más vetados" }).waitFor();
    const v1 = await vetados.count();
    await parte.getByRole("button", { name: "Cargar más vetados" }).click();
    await O.page.waitForFunction((n) => { const u = [...document.querySelectorAll("section ul")].filter((x) => /Vetado /.test(x.innerText)); return u.length && u[u.length - 1].querySelectorAll("li").length > n; }, v1);
    const v2 = await vetados.count();
    const padron = parte.locator("ul").first().locator("li");
    const m1 = await padron.count();
    await parte.getByRole("button", { name: "Cargar más", exact: true }).click();
    await O.page.waitForTimeout(2_500);
    const m2 = await padron.count();
    const nombres = await padron.locator("a.truncate").allInnerTexts();
    exigir(v1 === 50 && v2 === 60, `vetados: ${v1} y luego ${v2}, de 60`);
    exigir(m1 === 50 && m2 === 64, `miembros: ${m1} y luego ${m2}, de 64`);
    exigir(new Set(nombres).size === nombres.length, "hay miembros repetidos");
    await O.revisar("administrar-con-muchas-personas");
    return `vetados ${v1} y ${v2}; miembros ${m1} y ${m2}`;
  });

  // ─── Privada y solicitudes ────────────────────────────────────────────────────
  await paso("Hacerla privada", O, async () => {
    falta(ID);
    await seccion(O, "Visibilidad").getByRole("switch").click();
    const aviso = await O.aviso(/ahora es privada/);
    await O.page.getByRole("heading", { name: "Solicitudes para unirse" }).waitFor();
    await O.revisar("administrar-privada");
    return aviso;
  });

  await paso("Desde fuera: pide entrar, cancela y vuelve a pedir", S, async () => {
    falta(ID);
    await S.ir(`/login?next=${encodeURIComponent(`/comunidades/${ID}`)}`);
    await S.entrar(solicita);
    await S.revisar("privada-desde-fuera");
    const pedir = S.page.getByRole("button", { name: "Solicitar unirse" });
    const hoja = S.page.getByRole("dialog", { name: /Solicitar unirse a/ });
    await S.tocarHasta(pedir, hoja);
    await hoja.getByRole("textbox").fill("Hola, vivo a dos calles y quiero ayudar.");
    await S.revisar("privada-pedir-entrar", { completa: false });
    await hoja.getByRole("button", { name: "Enviar solicitud" }).click();
    const uno = await S.aviso(/Solicitud enviada/);
    await S.revisar("privada-solicitud-enviada");
    await S.page.getByRole("button", { name: "Cancelar solicitud" }).click();
    const dos = await S.aviso(/Solicitud cancelada/);
    await S.tocarHasta(pedir, hoja);
    await hoja.getByRole("button", { name: "Enviar solicitud" }).click();
    const tres = await S.aviso(/Solicitud enviada/);
    return [uno, dos, tres].join(" / ");
  });

  await paso("Por el enlace a una privada: queda en espera", T, async () => {
    falta(ENLACE);
    await T.ir(`/login?next=${encodeURIComponent(new URL(ENLACE).pathname)}`);
    await T.entrar(tarde);
    await T.revisar("invitacion-a-privada");
    // Desde el 22 de diciembre el boton ya dice lo que hace: antes decia «Unirme» y dejaba en espera.
    await T.page.getByRole("button", { name: "Pedir entrar" }).dblclick();
    const texto = await T.page.getByRole("status").filter({ hasText: /solicitud|pedido|aprob/i }).first().innerText();
    await T.revisar("invitacion-en-espera");
    exigir(!rolDe(tarde), "entro sin que nadie la aceptara");
    await T.ir(ENLACE);
    const alVolver = limpio(await T.textoVisible(), 260);
    await T.page.getByRole("button", { name: "Pedir entrar" }).click();
    const otraVez = T.page.locator('main [role="status"], main [role="alert"]').filter({ hasText: /\S/ }).first();
    await otraVez.waitFor();
    const repite = limpio(await otraVez.innerText());
    const n = una(`select count(*)::int n from public.community_join_requests where community_id = ${lit(ID)} and user_id = ${lit(tarde.id)}`).n;
    exigir(n === 1, `hay ${n} solicitudes suyas`);
    return `${limpio(texto)}; al volver al enlace: «${alVolver}»; al tocar otra vez: «${repite}»`;
  });

  await paso("La solicitud les avisa a quien organiza y a quien modera, y el aviso abre la cola", M, async () => {
    falta(ID);
    const suyo = (persona) => una(`select titulo, mensaje from public.notifications where user_id = ${lit(persona.id)} and tipo = 'comunidad_solicitud' order by created_at desc limit 1`);
    const [deAna, deMila] = [suyo(organiza), suyo(modera)];
    exigir(deAna && deMila, `a quien organiza ${JSON.stringify(deAna)}, a quien modera ${JSON.stringify(deMila)}`);
    await M.ir("/notificaciones");
    await M.page.getByRole("button").filter({ hasText: deMila.mensaje }).first().click();
    await M.page.waitForURL(/\/administrar/);
    await M.page.getByRole("button", { name: /^Aceptar a / }).first().waitFor();
    await M.revisar("cola-desde-el-aviso");
    return `«${deMila.titulo}: ${deMila.mensaje}»`;
  });

  await paso("Quien organiza acepta a una y rechaza a otra", O, async () => {
    falta(ID);
    await O.ir(`/comunidades/${ID}`);
    await O.revisar("privada-con-solicitudes");
    await O.ir(`/comunidades/${ID}/administrar`);
    await O.revisar("administrar-con-solicitudes");
    await O.page.getByRole("button", { name: /^Aceptar a Sol/ }).click();
    const uno = await O.aviso(/ya es parte de la comunidad/);
    await O.page.getByRole("button", { name: /^Rechazar a Tina/ }).click();
    const dos = await O.aviso(/Solicitud rechazada/);
    exigir(rolDe(solicita)?.role === "member" && !rolDe(tarde), `${JSON.stringify(rolDe(solicita))} ${JSON.stringify(rolDe(tarde))}`);
    return `${uno} / ${dos}; a quien entro: «${avisosDe(solicita)[0]?.titulo}»; a quien no: «${avisosDe(tarde)[0]?.titulo ?? "sin aviso"}»`;
  });

  let DIRECTO = "";
  let CON_PERMISO = "";
  await paso("Dos enlaces más: uno de un solo uso que deja entrar y otro que pide permiso", O, async () => {
    falta(ID);
    await O.ir(`/comunidades/${ID}/administrar`);
    const parte = seccion(O, "Invitar");
    const directo = parte.getByRole("switch", { name: /Entran directo/ });
    exigir((await directo.getAttribute("aria-checked")) === "true", "«Entran directo» no nace encendido");
    await parte.locator("#invitacion-tope").fill("0");
    const conCero = await parte.getByText(/El tope de usos va de/).innerText();
    exigir(await parte.getByRole("button", { name: "Crear enlace" }).isDisabled(), "deja crear con tope 0");
    await parte.locator("#invitacion-tope").fill("1");
    alDia(O);
    await parte.getByRole("button", { name: "Crear enlace" }).click();
    await O.aviso(/Enlace creado/);
    await directo.click();
    await parte.getByText("Quien abra el enlace pide entrar y tú o un moderador lo aprueban.").waitFor();
    await parte.getByRole("button", { name: "Crear enlace" }).click();
    await O.aviso(/Enlace creado/);
    await O.revisar("enlaces-de-privada");
    const hechos = filas(`select token, entra_directo, max_usos from public.community_invites where community_id = ${lit(ID)} order by created_at desc limit 2`);
    exigir(hechos[0].entra_directo === false && hechos[1].entra_directo === true && hechos[1].max_usos === 1, JSON.stringify(hechos.map(({ entra_directo, max_usos }) => ({ entra_directo, max_usos }))));
    DIRECTO = `${BASE}/comunidades/unirse/${hechos[1].token}`;
    CON_PERMISO = `${BASE}/comunidades/unirse/${hechos[0].token}`;
    const lista = await parte.locator("li").allInnerTexts();
    return `con tope 0: «${conCero}»; en la lista: ${lista.map((x) => `«${limpio(x, 90)}»`).join(" ")}`;
  });

  await paso("Con el enlace de un solo uso se entra sin esperar, y quien ya es parte no lo gasta", R, async () => {
    falta(DIRECTO);
    await R.ir(`/login?next=${encodeURIComponent(new URL(DIRECTO).pathname)}`);
    await R.entrar(rosa);
    await R.page.getByRole("button", { name: "Unirme" }).click();
    await R.page.waitForURL(new RegExp(`/comunidades/${ID}$`), { timeout: 45_000 });
    exigir(rolDe(rosa)?.role === "member", "no quedo dentro");
    await R.ir(DIRECTO);
    await R.page.getByText("Entrar a la comunidad").first().waitFor();
    await R.revisar("invitacion-para-quien-ya-es-parte");
    await R.page.getByText("Entrar a la comunidad").first().click();
    await R.page.waitForURL(new RegExp(`/comunidades/${ID}$`), { timeout: 45_000 });
    const usos = una(`select usos from public.community_invites where token = ${lit(DIRECTO.split("/").pop())}`).usos;
    exigir(usos === 1, `cuenta ${usos} usos`);
  });

  await paso("En computadora, ese enlace ya gastado lo dice y no deja entrar", E, async () => {
    falta(DIRECTO);
    await E.ir(`/login?next=${encodeURIComponent(new URL(DIRECTO).pathname)}`);
    await E.revisar("escritorio-iniciar-sesion");
    await E.entrar(dana);
    await E.revisar("escritorio-invitacion-agotada");
    const texto = limpio(await E.textoVisible(), 300);
    exigir(/ya se usó todas las veces/.test(texto), texto);
    exigir(!rolDe(dana), "entro con un enlace gastado");
    return texto;
  });

  await paso("Un enlace caducado lo dice", G, async () => {
    falta(ID);
    await G.ir(enlaceDe(ID, { dias: -1 }));
    await G.revisar("invitacion-caducada");
    const texto = limpio(await G.textoVisible(), 260);
    exigir(/caduc/i.test(texto), texto);
    return texto;
  });

  await paso("El enlace que pide permiso: espera, la aceptan desde «Integrantes» y su aviso la lleva adentro", T, async () => {
    falta(CON_PERMISO);
    await T.ir(CON_PERMISO);
    await T.page.getByRole("button", { name: "Pedir entrar" }).click();
    await T.page.getByRole("link", { name: "Ver la comunidad" }).waitFor();
    exigir(!dentroDe(ID, tarde), "entro sin que nadie la aceptara");
    await O.ir(`/comunidades/${ID}`);
    const hoja = O.page.getByRole("dialog", { name: `Integrantes de ${NOMBRE}` });
    await O.tocarHasta(O.page.getByRole("button", { name: /^Integrantes/ }), hoja);
    await O.revisar("integrantes-con-solicitud", { completa: false });
    alDia(O);
    await hoja.getByRole("button", { name: /^Aceptar a Tina/ }).click();
    const aviso = await O.aviso(/ya es parte de la comunidad/);
    const suyo = avisosDe(tarde)[0];
    await T.ir("/notificaciones");
    await T.page.getByRole("button").filter({ hasText: suyo.mensaje }).first().click();
    await T.page.waitForURL(new RegExp(`/comunidades/${ID}$`));
    await T.page.getByRole("textbox", { name: `Comparte algo con ${NOMBRE}` }).waitFor();
    return `${aviso}; a quien esperaba: «${suyo.titulo}: ${suyo.mensaje}»`;
  });

  await paso("Dos que mandan aceptan a la misma persona al mismo tiempo", M, async () => {
    falta(ID);
    const [pide] = sembrarPersonas(`pide-${SUF.toLowerCase()}-`, 1);
    psql(`insert into public.community_join_requests (community_id, user_id, mensaje) values (${lit(ID)}, ${lit(pide)}, 'Soy de la otra cuadra');`);
    await Promise.all([O, M].map((t) => t.ir(`/comunidades/${ID}/administrar`)));
    const boton = (t) => t.page.getByRole("button", { name: /^Aceptar a Persona pide/ });
    await Promise.all([O, M].map((t) => boton(t).waitFor()));
    alDia(O, M);
    await Promise.all([O, M].map((t) => boton(t).click()));
    const dicen = await Promise.all([O, M].map((t) => t.aviso(/\S/)));
    const quedo = una(`select count(*)::int n from public.community_members where community_id = ${lit(ID)} and user_id = ${lit(pide)} and left_at is null`).n;
    exigir(quedo === 1, `quedo ${quedo} veces dentro`);
    return dicen.join(" / ");
  });

  await paso("Desde fuera de la privada, cada enlace directo contesta algo claro", E, async () => {
    falta(ID, EVENTO_ID);
    const post = idDePost(ID, TEXTO);
    const rutas = ["", `/publicacion/${post}`, "/eventos", `/eventos/${EVENTO_ID}`, "/comercios", "/administrar"];
    const notas = [];
    const malos = [];
    for (const [i, resto] of rutas.entries()) {
      await E.ir(`/comunidades/${ID}${resto}`);
      const html = await E.page.content();
      if ([TEXTO, "Yo llevo guantes", "junto a la fuente"].some((x) => html.includes(x))) malos.push(i + 1);
      await E.revisar(`escritorio-privada-desde-fuera-${i + 1}`);
      notas.push(`${i + 1}) «${limpio(await E.textoVisible(), 110)}»`);
    }
    const cuenta = ultimaLinea(comoPersona(dana.id, `select (select count(*) from public.community_posts where community_id = ${lit(ID)}) || '/' || (select count(*) from public.community_members where community_id = ${lit(ID)});`));
    if (cuenta !== "0/0") malos.push(7);
    exigir(malos.length === 0, `revisar los casos ${malos.join(", ")}`);
    return notas.join(" ");
  });

  await paso("Salir de la comunidad", S, async () => {
    falta(ID);
    await S.ir(`/comunidades/${ID}`);
    const pregunta = S.page.getByRole("dialog").filter({ hasText: "Dejarás de ver el muro" });
    await S.tocarHasta(S.page.getByRole("button", { name: `Salir de ${NOMBRE}` }), pregunta);
    await S.revisar("salir", { completa: false });
    await pregunta.getByRole("button", { name: "Salir", exact: true }).click();
    const aviso = await S.aviso(/Saliste de/);
    exigir(rolDe(solicita)?.left_at, "sigue dentro");
    return aviso;
  });

  await paso("Quien salió de la privada vuelve sin pedir permiso otra vez", S, async () => {
    falta(ID);
    await S.ir(`/comunidades/${ID}`);
    alDia(S);
    await S.page.getByRole("button", { name: "Volver a entrar" }).click();
    const aviso = await S.aviso(/Ya eres parte de/);
    exigir(dentroDe(ID, solicita), "no volvio a entrar");
    return aviso;
  });

  // ─── Cerrar ───────────────────────────────────────────────────────────────────
  await paso("Cancelar el evento avisa a quien iba", O, async () => {
    falta(EVENTO_ID);
    await O.ir(`/comunidades/${ID}/administrar`);
    const pregunta = O.page.getByRole("dialog").filter({ hasText: "Avisaremos a quienes marcaron" });
    await O.tocarHasta(O.page.getByRole("button", { name: `Cancelar ${EVENTO}` }), pregunta);
    await pregunta.getByRole("button", { name: "Cancelar evento" }).click();
    const aviso = await O.aviso(/Evento cancelado/);
    await I.ir(`/comunidades/${ID}/eventos/${EVENTO_ID}`);
    await I.page.getByText(/Cancelado/).first().waitFor();
    await I.revisar("evento-cancelado");
    const suyos = avisosDe(invitada);
    exigir(/cancel/i.test(`${suyos[0].titulo} ${suyos[0].mensaje}`), JSON.stringify(suyos[0]));
    return `${aviso}; a quien iba: «${suyos[0].titulo}: ${suyos[0].mensaje}»`;
  });

  await paso("Revocar el enlace lo apaga", O, async () => {
    falta(ENLACE);
    const pregunta = O.page.getByRole("dialog").filter({ hasText: "ya no podrá usarlo" });
    const suya = seccion(O, "Invitar").locator("li").filter({ has: O.page.locator(`a[href*="${ENLACE.split("/").pop()}"]`) });
    await O.tocarHasta(suya.getByRole("button", { name: "Revocar" }), pregunta);
    await pregunta.getByRole("button", { name: "Revocar", exact: true }).click();
    const aviso = await O.aviso(/Enlace revocado/);
    await G.ir(ENLACE);
    await G.page.getByRole("heading", { name: "Este enlace ya no está activo" }).waitFor();
    await G.revisar("invitacion-revocada");
    return aviso;
  });

  await paso("Eliminar la comunidad: pide el nombre, avisa y deja de verse", O, async () => {
    falta(ID);
    psql(`
      with otro as (
        insert into public.community_events (community_id, creado_por, titulo, descripcion, inicia_at, lugar_nombre)
        values (${lit(ID)}, ${lit(organiza.id)}, 'Segundo evento', '', now() + interval '5 days', 'Parque') returning id)
      insert into public.community_event_rsvps (event_id, user_id) select id, ${lit(invitada.id)} from otro;`);
    await O.ir(`/comunidades/${ID}/administrar`);
    const hoja = O.page.getByRole("dialog", { name: `Eliminar ${NOMBRE}` });
    await O.tocarHasta(seccion(O, "Eliminar comunidad").getByRole("button"), hoja);
    const confirmar = hoja.getByRole("button", { name: /Eliminar/ }).last();
    exigir(await confirmar.isDisabled(), "deja eliminar sin escribir el nombre");
    await hoja.locator("#confirmar-nombre-comunidad").fill(NOMBRE);
    await O.revisar("eliminar-comunidad", { completa: false });
    await confirmar.click();
    const aviso = await O.aviso(/Eliminaste/);
    await O.quieta();
    const donde = O.ruta;
    await O.revisar("tras-eliminar");
    exigir(una(`select archived_at from public.communities where id = ${lit(ID)}`).archived_at, "sigue viva en la base");
    await I.ir(`/comunidades/${ID}`);
    await I.revisar("comunidad-eliminada-para-miembro");
    await I.ir("/notificaciones");
    await I.revisar("avisos-al-final");
    return `${aviso}; acabo en ${donde}; a quien iba: «${avisosDe(invitada)[0].titulo}: ${avisosDe(invitada)[0].mensaje}»`;
  });

  await paso("Cada quien sigue con su sesión", null, async () => {
    const de = [[O, organiza], [I, invitada], [M, modera], [V, vetada], [S, solicita], [T, tarde], [R, rosa], [E, dana], [N8, solicita]];
    let otraVez = 0;
    for (const [t, persona] of de) {
      if ((await t.ctx.cookies()).some((c) => /^sb-.*auth-token/.test(c.name))) continue;
      otraVez += 1;
      await t.ir("/login?next=%2Fcomunidades");
      await t.entrar(persona);
    }
    return `entraron ahora: ${otraVez}`;
  });

  // ═══ Lo nuevo desde el 22 de diciembre, en otras comunidades ═══════════════════

  // ─── Nombres largos, emojis y quien manda ─────────────────────────────────────
  const EMOJIS = `Vecinas de La Paz 🌮🎉 calle a calle ${SUF}`;
  const GRUPO = "https://www.facebook.com/groups/vecinasdelapazpuebla/permalink/3141592653589793/?ref=share";
  const CUARENTA = `AsociacionDeColonosDeLaPazYSanManuelNte${SUF}`;
  let BETA = "";
  let CE = "";
  await paso("Fundar con emojis en el nombre y un enlace largo en la descripción", R, async () => {
    await R.ir("/?feed=comunidades&tab=mias");
    const hoja = R.page.getByRole("dialog", { name: "Fundar comunidad" });
    await R.tocarHasta(R.page.locator('button[aria-label="Fundar comunidad"]').first(), hoja);
    await hoja.locator("#fundar-nombre").fill(EMOJIS);
    await hoja.locator("#fundar-categoria").selectOption({ index: 2 });
    await hoja.locator("#fundar-descripcion").fill(`Avisos y apoyo entre vecinas. Nuestro grupo de antes: ${GRUPO}`);
    const contado = await hoja.getByText(/^\d+\/40$/).innerText();
    await R.revisar("fundar-con-emojis", { completa: false });
    await hoja.getByRole("button", { name: "Fundar comunidad", exact: true }).click();
    await R.page.waitForURL(/\/comunidades\/[0-9a-f-]{36}/, { timeout: 45_000 });
    BETA = /\/comunidades\/([0-9a-f-]{36})/.exec(R.page.url())[1];
    await R.aviso(/Fundaste/);
    const { nombre } = una(`select nombre from public.communities where id = ${lit(BETA)}`);
    exigir(nombre === EMOJIS, `quedo «${nombre}»`);
    await R.page.getByRole("heading", { name: EMOJIS }).waitFor();
    await R.revisar("comunidad-con-emojis");
    return `${contado}; «${nombre}»`;
  });

  await paso("Un enlace largo en la descripción se lee completo", R, async () => {
    falta(BETA);
    await R.ir(`/comunidades/${BETA}`);
    const enCabecera = await cortados(R);
    await R.ir(`/comunidades/${BETA}/administrar`);
    const enAdministrar = await cortados(R);
    await G.ir(enlaceDe(BETA));
    const enInvitacion = await cortados(G);
    const malos = [...enCabecera.map((x) => `cabecera: ${x}`), ...enAdministrar.map((x) => `administrar: ${x}`), ...enInvitacion.map((x) => `invitacion: ${x}`)];
    exigir(malos.length === 0, malos.join(" | "));
  });

  await paso("Nombre de 40 letras seguidas: se lee en cada pantalla", I, async () => {
    CE = comunidadDe(rosa, CUARENTA, { grados: [0.02, 0] });
    meter(CE, invitada);
    meter(CE, dana);
    publicarPorSql(CE, [{ autor: rosa, texto: "Hola a toda la asociación" }]);
    const malos = [];
    const mirar = async (t, donde, ruta, listo) => {
      await t.ir(ruta);
      if (listo) await t.page.getByText(listo).first().waitFor();
      await t.revisar(`nombre-de-cuarenta-${donde}`);
      malos.push(...(await cortados(t)).map((x) => `${donde}: ${x}`));
    };
    await mirar(I, "cabecera", `/comunidades/${CE}`, "Hola a toda la asociación");
    await mirar(I, "publicacion", `/comunidades/${CE}/publicacion/${idDePost(CE, "Hola a toda")}`, "Hola a toda la asociación");
    await mirar(I, "mis-comunidades", "/?feed=comunidades&tab=mias", CUARENTA);
    await mirar(I, "muro-unificado", "/?feed=comunidades", "Hola a toda la asociación");
    const tarjeta = tarjetaDe(I, "Hola a toda la asociación").first();
    const nombre = await tarjeta.getByRole("link", { name: CUARENTA }).boundingBox();
    const menu = await tarjeta.getByRole("button", { name: "Más opciones" }).boundingBox();
    if (nombre.x + nombre.width > menu.x + 2) malos.push(`muro-unificado: el nombre llega a ${Math.round(nombre.x + nombre.width)} y el menu empieza en ${Math.round(menu.x)}`);
    await mirar(R, "administrar", `/comunidades/${CE}/administrar`, "Miembros");
    await mirar(G, "invitacion", enlaceDe(CE), CUARENTA);
    await mirar(E, "escritorio-cabecera", `/comunidades/${CE}`, "Hola a toda la asociación");
    exigir(malos.length === 0, malos.join(" | "));
  });

  await paso("Salir siendo quien organiza: con quién se queda el mando", R, async () => {
    falta(BETA);
    meter(BETA, invitada, { hace: "5 days" });
    meter(BETA, modera, { hace: "1 day", rol: "moderator" });
    await R.ir(`/comunidades/${BETA}`);
    const pregunta = R.page.getByRole("dialog", { name: `Salir de ${EMOJIS}` });
    await R.tocarHasta(R.page.getByRole("button", { name: `Salir de ${EMOJIS}` }), pregunta);
    await R.revisar("salir-siendo-quien-organiza", { completa: false });
    const dice = limpio(await pregunta.innerText(), 300);
    alDia(R);
    await pregunta.getByRole("button", { name: "Salir", exact: true }).click();
    const aviso = await R.aviso(/Saliste de/);
    await R.quieta();
    await R.revisar("tras-salir-siendo-quien-organiza");
    const quedan = filas(`select p.nombre, m.role from public.community_members m join public.profiles p on p.id = m.user_id where m.community_id = ${lit(BETA)} and m.left_at is null order by m.role desc, p.nombre`);
    exigir(quedan.filter((q) => q.role === "owner").length === 1, JSON.stringify(quedan));
    return `«${dice}»; ${aviso}; quedan: ${quedan.map((q) => `${q.nombre} (${q.role})`).join(", ")}`;
  });

  await paso("A quien le toca el mando se le avisa", I, async () => {
    falta(BETA);
    const { owner_id } = una(`select owner_id from public.communities where id = ${lit(BETA)}`);
    exigir(owner_id && owner_id !== rosa.id, "el mando no paso a nadie");
    const suyos = filas(`select tipo, titulo, mensaje from public.notifications where user_id = ${lit(owner_id)} and data->>'community_id' = ${lit(BETA)}`);
    exigir(suyos.length > 0, `la comunidad quedo en manos de ${owner_id === invitada.id ? "Iris, miembro de hace 5 dias, y no de Mila, que modera" : "otra persona"}, y no le llego ningun aviso`);
    return JSON.stringify(suyos);
  });

  /** El telefono de quien manda hoy en la comunidad que Rosa solto. */
  const mandaEnBeta = () => (una(`select owner_id from public.communities where id = ${lit(BETA)}`).owner_id === invitada.id ? I : M);
  await paso("La nueva dueña busca cómo pasarle el mando a otra persona", I, async () => {
    falta(BETA);
    const t = mandaEnBeta();
    await t.ir(`/comunidades/${BETA}`);
    await t.page.getByRole("link", { name: "Administrar" }).click();
    await t.page.waitForURL(/\/administrar$/, { timeout: 45_000 });
    await t.revisar("administrar-tras-heredar");
    const parte = seccion(t, "Moderadores");
    await parte.waitFor();
    const botones = await t.page.locator("main button, main a").evaluateAll((es) => [...new Set(es.map((e) => (e.getAttribute("aria-label") || e.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean))]);
    exigir(botones.some((b) => /mando|ced|transfer|pasar/i.test(b)), `en Administrar no hay como: «Moderadores» dice «${limpio(await parte.innerText(), 240)}»; botones: ${botones.join(", ").slice(0, 420)}`);
  });

  await paso("Quien organizaba vuelve a entrar como una más", R, async () => {
    falta(BETA);
    await R.ir(`/comunidades/${BETA}`);
    alDia(R);
    await R.page.getByRole("button", { name: "Únete" }).click();
    const aviso = await R.aviso(/Ya eres parte de/);
    const rol = una(`select role from public.community_members where community_id = ${lit(BETA)} and user_id = ${lit(rosa.id)} and left_at is null`)?.role;
    await R.ir(`/comunidades/${BETA}`);
    const administra = await R.page.getByRole("link", { name: "Administrar" }).count();
    exigir(rol === "member" && administra === 0, `rol ${rol}; enlaces a Administrar: ${administra}`);
    return aviso;
  });

  await paso("Salir siendo la única persona: dice que se archiva y se archiva", S, async () => {
    const nombre = `Cuadra Sola ${SUF}`;
    const sola = comunidadDe(solicita, nombre, { grados: [0, 0.02] });
    await S.ir(`/comunidades/${sola}`);
    const pregunta = S.page.getByRole("dialog", { name: `Salir y archivar ${nombre}` });
    await S.tocarHasta(S.page.getByRole("button", { name: `Salir de ${nombre}` }), pregunta);
    await S.revisar("salir-y-archivar", { completa: false });
    alDia(S);
    await pregunta.getByRole("button", { name: "Salir y archivar", exact: true }).click();
    const aviso = await S.aviso(/se archivó/);
    await S.quieta();
    await S.revisar("tras-archivar");
    exigir(una(`select archived_at from public.communities where id = ${lit(sola)}`).archived_at, "sigue viva");
    return `${aviso}; se queda en ${S.ruta === `/comunidades/${sola}` ? "la misma pantalla" : S.ruta}: «${limpio(await S.textoVisible(), 180)}»`;
  });

  // ─── Lo que hace quien manda y nadie probaba (B3): Sol manda, Tina modera, Rosa es una mas ───
  const PRADO = `Vecinas del Prado ${SUF}`;
  let CP = "";
  const rolEnPrado = (persona) =>
    una(`select role from public.community_members where community_id = ${lit(CP)} and user_id = ${lit(persona.id)} and left_at is null`)?.role;
  const administra = (t) => t.page.getByRole("link", { name: "Administrar" });
  await paso("Quitar a una moderadora: deja de moderar y ya no entra a Administrar", S, async () => {
    const id = comunidadDe(solicita, PRADO, { grados: [-0.05, 0.03] });
    meter(id, tarde, { rol: "moderator" });
    meter(id, rosa);
    publicarPorSql(id, [{ autor: solicita, texto: "Bienvenidas al Prado" }]);
    CP = id;
    await T.ir(`/comunidades/${CP}`);
    await administra(T).first().waitFor();
    await S.ir(`/comunidades/${CP}/administrar`);
    const fila = seccion(S, "Moderadores").locator("li").filter({ hasText: "Tina" });
    alDia(S);
    await fila.getByRole("button", { name: "Quitar", exact: true }).click();
    const aviso = await S.aviso(/ya no modera/);
    await fila.getByRole("button", { name: "Nombrar", exact: true }).waitFor();
    exigir(rolEnPrado(tarde) === "member", `Tina quedo como ${rolEnPrado(tarde)}`);
    await S.revisar("moderadora-quitada");
    await T.ir(`/comunidades/${CP}/administrar`);
    exigir(T.ruta === `/comunidades/${CP}`, `Tina se quedo en ${T.ruta}`);
    await T.page.getByText("Bienvenidas al Prado").first().waitFor();
    exigir((await administra(T).count()) === 0, "Tina todavia ve «Administrar»");
    return aviso;
  });

  await paso("Mover el centro: se guarda redondeado, se ve al recargar, y la misma zona no cuenta como cambio", S, async () => {
    falta(CP);
    const centro = () => una(`select round(st_y(centro::geometry)::numeric, 4)::float lat, round(st_x(centro::geometry)::numeric, 4)::float lng from public.communities where id = ${lit(CP)}`);
    const antes = centro();
    await S.ir(`/comunidades/${CP}/administrar`);
    const parte = seccion(S, "Centro de la comunidad");
    const hoja = S.page.getByRole("dialog", { name: "Mover el centro de la comunidad" });
    const abrir = async () => {
      await S.tocarHasta(parte.getByRole("button", { name: "Mover", exact: true }), hoja);
      await hoja.locator("[data-mapkit-falso]").waitFor();
      await S.page.waitForFunction(() => window.__mk?.pin());
    };
    const poner = async (como, lat, lng) => {
      await S.page.evaluate(([c, a, b]) => window.__mk[c](a, b), [como, lat, lng]);
      await S.page.waitForTimeout(400);
    };
    await abrir();
    await poner("tocar", 19.1212, -98.2788);
    await S.revisar("mover-el-centro", { completa: false });
    await hoja.getByRole("button", { name: "Cerrar" }).click();
    await hoja.waitFor({ state: "detached" });
    exigir(JSON.stringify(centro()) === JSON.stringify(antes), `cerrar sin guardar lo movio a ${JSON.stringify(centro())}`);
    await abrir();
    await poner("arrastrar", 19.0912, -98.2688);
    alDia(S);
    await hoja.getByRole("button", { name: "Guardar nuevo centro" }).click();
    await S.aviso(/Centro movido/);
    await hoja.waitFor({ state: "detached" });
    const despues = centro();
    exigir(despues.lat === 19.09 && despues.lng === -98.27, `quedo en ${JSON.stringify(despues)}`);
    await parte.getByText("19.09, -98.27").waitFor();
    await S.ir(`/comunidades/${CP}/administrar`);
    await parte.getByText("19.09, -98.27").waitFor();
    await abrir();
    await poner("tocar", 19.0922, -98.2698);
    alDia(S);
    await hoja.getByRole("button", { name: "Guardar nuevo centro" }).click();
    const misma = await S.aviso(/ya estaba en esa zona/);
    await hoja.waitFor({ state: "detached" });
    exigir(JSON.stringify(centro()) === JSON.stringify(despues), "la misma zona lo movio");
    return `de ${antes.lat}, ${antes.lng} a ${despues.lat}, ${despues.lng}; otra vez: «${misma}»`;
  });

  await paso("Quitar la hora de fin de un evento: se borra, lo demas queda igual y quien va ya no la ve", S, async () => {
    falta(CP);
    const titulo = `Kermes del Prado ${SUF}`;
    const inicia = "date_trunc('hour', now()) + interval '2 days'";
    const id = eventoDe(CP, solicita, { titulo, inicia, termina: `${inicia} + interval '3 hours'`, cupo: 20, van: [tarde] });
    const leer = () => una(`select titulo, inicia_at, termina_at, lugar_nombre, cupo from public.community_events where id = ${lit(id)}`);
    const antes = leer();
    const horario = async () => {
      await T.ir(`/comunidades/${CP}/eventos/${id}`);
      await T.page.getByText(titulo).first().waitFor();
      return /\d\d\/\d\d\/\d{4}, [^ ]+ .\.m\.( – [^ ]+ .\.m\.)?/.exec(await T.textoVisible())?.[0] ?? "";
    };
    const conFin = await horario();
    exigir(conFin.includes("–"), `con hora de fin se ve «${conFin}»`);
    await S.ir(`/comunidades/${CP}/administrar`);
    const hoja = S.page.getByRole("dialog", { name: "Editar evento" });
    const editar = S.page.getByRole("button", { name: `Editar ${titulo}` });
    await S.tocarHasta(editar, hoja);
    await hoja.getByRole("button", { name: "Quitar hora de fin" }).click();
    await hoja.getByRole("button", { name: "Agregar hora de fin" }).waitFor();
    exigir((await hoja.getByLabel("Hora de fin").count()) === 0, "el campo de la hora de fin sigue ahi");
    await S.revisar("evento-sin-hora-de-fin", { completa: false });
    alDia(S);
    await hoja.getByRole("button", { name: "Guardar cambios" }).click();
    const aviso = await S.aviso(/Cambios guardados/);
    const despues = leer();
    exigir(despues.termina_at === null, `en la base sigue acabando ${despues.termina_at}`);
    exigir(JSON.stringify({ ...despues, termina_at: null }) === JSON.stringify({ ...antes, termina_at: null }), `cambio algo mas: ${JSON.stringify(antes)} -> ${JSON.stringify(despues)}`);
    const sinFin = await horario();
    exigir(sinFin && !sinFin.includes("–"), `sin hora de fin se ve «${sinFin}»`);
    await S.ir(`/comunidades/${CP}/administrar`);
    await S.tocarHasta(editar, hoja);
    await hoja.getByRole("button", { name: "Agregar hora de fin" }).waitFor();
    await S.page.keyboard.press("Escape");
    return `${aviso}; antes «${conFin}», despues «${sinFin}»`;
  });

  await paso("Pasar la comunidad: se elige, se puede cambiar de persona, y solo queda una al mando", S, async () => {
    falta(CP);
    await S.ir(`/comunidades/${CP}/administrar`);
    const lista = S.page.getByRole("dialog", { name: "¿A quién se la pasas?" });
    const pregunta = (quien) => S.page.getByRole("dialog", { name: `¿Pasar la comunidad a ${quien}?` });
    await S.tocarHasta(seccion(S, "Pasar la comunidad").getByRole("button", { name: "Pasar la comunidad", exact: true }), lista);
    await S.revisar("pasar-a-quien", { completa: false });
    await lista.getByRole("button", { name: /^Rosa Relevo,/ }).click();
    await pregunta("Rosa Relevo").getByRole("button", { name: "Elegir a otra persona" }).click();
    await lista.getByRole("button", { name: /^Tina Tarde,/ }).click();
    await S.revisar("pasar-confirmar", { completa: false });
    exigir(rolEnPrado(solicita) === "owner", "cambio de manos antes de confirmar");
    alDia(S);
    await pregunta("Tina Tarde").getByRole("button", { name: "Pasar la comunidad", exact: true }).click();
    const aviso = await S.aviso(/ya administra la comunidad/);
    const mandan = filas(`select user_id from public.community_members where community_id = ${lit(CP)} and left_at is null and role = 'owner'`);
    const { owner_id } = una(`select owner_id from public.communities where id = ${lit(CP)}`);
    exigir(mandan.length === 1 && mandan[0].user_id === tarde.id && owner_id === tarde.id, JSON.stringify({ mandan, owner_id }));
    exigir(rolEnPrado(solicita) === "moderator" && rolEnPrado(rosa) === "member", `Sol quedo como ${rolEnPrado(solicita)} y Rosa como ${rolEnPrado(rosa)}`);
    await S.page.getByRole("heading", { name: "Eliminar comunidad", exact: true }).waitFor({ state: "detached" });
    await S.page.getByRole("heading", { name: "Miembros", exact: true }).waitFor();
    await S.revisar("tras-pasar-la-comunidad");
    return aviso;
  });

  await paso("A quien se la pasaron le llega el aviso, y ya puede con todo", T, async () => {
    falta(CP);
    exigir(rolEnPrado(tarde) === "owner", "no se la pasaron");
    const suyos = filas(`select titulo, mensaje from public.notifications where user_id = ${lit(tarde.id)} and tipo = 'comunidad_moderador' and data->>'community_id' = ${lit(CP)} and titulo = 'Ahora administras una comunidad'`);
    exigir(suyos.length === 1, `avisos: ${JSON.stringify(suyos)}`);
    await T.ir(`/comunidades/${CP}`);
    await administra(T).first().click();
    await T.page.waitForURL(/\/administrar$/, { timeout: 45_000 });
    for (const t of ["Centro de la comunidad", "Moderadores", "Pasar la comunidad", "Eliminar comunidad"])
      await T.page.getByRole("heading", { name: t, exact: true }).first().waitFor();
    await T.revisar("administrar-recibida");
    // Se archiva para que no salga en los pasos que siguen.
    psql(`update public.communities set archived_at = now() where id = ${lit(CP)};`);
    return `«${suyos[0].titulo}: ${suyos[0].mensaje}»`;
  });

  // ─── Un muro largo ────────────────────────────────────────────────────────────
  const MURO = `Muro Largo ${SUF}`;
  const cartel = (n) => `Aviso ${String(n).padStart(2, "0")} del muro`;
  let DE = "";
  const postDe = (n) => idDePost(DE, cartel(n));
  await paso("Sembrar un muro de 60 publicaciones con 35 comentarios en la más nueva", O, async () => {
    const id = comunidadDe(organiza, MURO, { grados: [-0.02, 0.01] });
    meter(id, modera, { rol: "moderator", hace: "9 days" });
    for (const p of [invitada, vetada, solicita]) meter(id, p, { hace: "4 days" });
    publicarPorSql(id, Array.from({ length: 60 }, (_, i) => 60 - i).map((n) => ({ autor: n % 2 ? vetada : solicita, texto: `${cartel(n)}: ${n % 3 ? "se busca plomero que venga hoy" : "mañana no hay agua de 9 a 14 h"}` })));
    const madre = idDePost(id, cartel(60));
    psql(`
      insert into public.community_posts (community_id, parent_post_id, author_id, cuerpo)
        select ${lit(id)}, ${lit(madre)}, ${lit(vetada.id)}, 'Comentario ' || lpad(n::text, 2, '0') from generate_series(1, 60) n;
      update public.community_posts set created_at = now() - interval '2 minutes' + interval '1 second' * right(cuerpo, 2)::int where parent_post_id = ${lit(madre)};`);
    DE = id;
    return `${una(`select publicaciones_count n from public.communities where id = ${lit(id)}`).n} publicaciones`;
  });

  /** Baja hasta «Estás al día» y devuelve los numeros de los avisos, en el orden de la pantalla. */
  const recorrerMuro = async (t, segundos = 45) => {
    const hasta = Date.now() + segundos * 1000;
    let vistos = [];
    for (;;) {
      const fin = (await t.page.getByText("Estás al día").count()) > 0;
      vistos = await t.page.locator("article p").evaluateAll((ps) => ps.map((p) => /^Aviso (\d\d) del muro/.exec(p.innerText)?.[1]).filter(Boolean));
      if (fin || Date.now() > hasta) return { vistos, fin };
      await t.page.evaluate(() => {
        [...document.querySelectorAll("article")].at(-1)?.scrollIntoView({ block: "end", behavior: "instant" });
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
      });
      await t.page.waitForTimeout(500);
    }
  };
  const TODOS = Array.from({ length: 60 }, (_, i) => String(60 - i).padStart(2, "0"));
  const compararMuro = ({ vistos, fin }) => {
    const repetidos = vistos.filter((v, i) => vistos.indexOf(v) !== i);
    const faltan = TODOS.filter((n) => !vistos.includes(n));
    exigir(fin && !repetidos.length && !faltan.length && vistos.join() === TODOS.join(), `vistos ${vistos.length}, llego al final: ${fin}, repetidos ${repetidos}, faltan ${faltan}`);
    return `${vistos.length} en orden, sin repetir ni saltarse`;
  };

  await paso("Muro largo: baja y carga las 60 sin repetir ni saltarse", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    const primeras = await tarjetaDe(I, " del muro").count();
    await verEnRegistro(I, "la comunidad como miembro", "main", 2_200);
    const nota = compararMuro(await recorrerMuro(I));
    return `al abrir ${primeras}; ${nota}; la cabecera dice «${await I.page.getByText(/^\d+ publicaciones$/).first().innerText()}»`;
  });

  await paso("Abrir una de abajo y regresar con «atrás»: se vuelve al mismo sitio", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    await recorrerMuro(I);
    const tarjeta = tarjetaDe(I, cartel(8)).first();
    await tarjeta.scrollIntoViewIfNeeded();
    const antes = await I.page.evaluate(() => Math.round(window.scrollY));
    await tarjeta.getByRole("link", { name: /^Comentar/ }).click();
    await I.page.waitForURL(/\/publicacion\//);
    await I.page.getByRole("textbox", { name: "Escribe un comentario" }).waitFor();
    await I.quieta();
    await I.page.goBack();
    await I.page.waitForURL(new RegExp(`/comunidades/${DE}$`));
    await I.quieta();
    await I.page.waitForTimeout(1_500);
    const cuantas = await tarjetaDe(I, " del muro").count();
    const esta = await tarjetaDe(I, cartel(8)).count();
    const aLaVista = esta > 0 && (await tarjetaDe(I, cartel(8)).first().evaluate((e) => e.getBoundingClientRect().bottom > 0 && e.getBoundingClientRect().top < window.innerHeight));
    const despues = await I.page.evaluate(() => Math.round(window.scrollY));
    const seVe = await I.page.locator("article").evaluateAll((as) => as.filter((a) => a.getBoundingClientRect().bottom > 80 && a.getBoundingClientRect().top < window.innerHeight - 80).map((a) => /Aviso \d\d/.exec(a.innerText)?.[0]).filter(Boolean));
    exigir(aLaVista, `leia «${cartel(8)}» a ${antes}px; al regresar quedo a ${despues}px, viendo ${seVe.join(" y ") || "otra cosa"}, con ${cuantas} publicaciones cargadas y ${esta ? "esa no esta a la vista" : "esa ya no esta cargada"}`);
    return `de ${antes}px a ${despues}px`;
  });

  await paso("El muro de todas mis comunidades también trae las 60", I, async () => {
    falta(DE);
    await I.ir("/?feed=comunidades");
    await tarjetaDe(I, " del muro").first().waitFor();
    return compararMuro(await recorrerMuro(I));
  });

  await paso("Otras personas publican y borran mientras alguien baja por el muro: no repite ni se salta", I, async () => {
    const id = comunidadDe(organiza, `Colonia Viva ${SUF}`, { grados: [0.02, 0.02] });
    try {
      for (const p of [invitada, vetada]) meter(id, p);
      publicarPorSql(id, Array.from({ length: 70 }, (_, i) => ({ autor: vetada, texto: `${cartel(70 - i)}: hoy hay tianguis` })));
      await I.ir(`/comunidades/${id}`);
      await tarjetaDe(I, " del muro").first().waitFor();
      const alAbrir = await tarjetaDe(I, " del muro").count();
      // La ultima que ya leyo y la primera de la tanda que sigue se borran; arriba entran dos nuevas.
      const borradas = [70 - alAbrir + 1, 70 - alAbrir].map((n) => idDePost(id, cartel(n)));
      psql(`delete from public.community_posts where id in (${borradas.map(lit).join(", ")});
        insert into public.community_posts (community_id, author_id, cuerpo) values (${lit(id)}, ${lit(vetada.id)}, ${lit(`${cartel(71)}: nueva`)}), (${lit(id)}, ${lit(vetada.id)}, ${lit(`${cartel(72)}: nueva`)});`);
      const { vistos, fin } = await recorrerMuro(I);
      const debian = Array.from({ length: 70 }, (_, i) => 70 - i).filter((n) => n !== 70 - alAbrir).map((n) => String(n).padStart(2, "0"));
      const repetidos = vistos.filter((v, i) => vistos.indexOf(v) !== i);
      exigir(fin && !repetidos.length && vistos.join() === debian.join(), `al abrir ${alAbrir}; vistos ${vistos.length} de ${debian.length}; repetidos ${repetidos}; faltan ${debian.filter((n) => !vistos.includes(n))}`);
      await I.ir(`/comunidades/${id}`);
      const arriba = await I.page.locator("article p").evaluateAll((ps) => ps.map((p) => /^Aviso (\d\d)/.exec(p.innerText)?.[1]).filter(Boolean).slice(0, 3));
      exigir(arriba[0] === "72" || arriba[0] === "71", `al recargar arriba sale ${arriba}`);
      return `al abrir ${alAbrir}; ${vistos.length} sin repetir ni saltarse; al recargar arriba salen las nuevas: ${arriba.join(", ")}`;
    } finally {
      psql(`update public.communities set archived_at = now() where id = ${lit(id)};`);
    }
  });

  await paso("Hilo de más de 30: comentar antes de cargar el resto no repite ni desordena", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}/publicacion/${postDe(60)}`);
    const lista = I.page.locator('section[aria-label="Comentarios"] li');
    await lista.first().waitFor();
    const primera = await lista.count();
    await I.page.getByRole("textbox", { name: "Escribe un comentario" }).fill("Comentario nuevo de Iris");
    await I.page.getByRole("button", { name: "Comentar", exact: true }).click();
    await lista.filter({ hasText: "Comentario nuevo de Iris" }).waitFor();
    await I.page.getByRole("button", { name: "Cargar más comentarios" }).click();
    await I.page.waitForFunction((n) => document.querySelectorAll('section[aria-label="Comentarios"] li').length > n + 1, primera);
    const textos = await lista.locator("p").allInnerTexts();
    await I.revisar("hilo-largo");
    const mio = textos.indexOf("Comentario nuevo de Iris");
    exigir(new Set(textos).size === textos.length && textos.length === 61, `hay ${textos.length} y ${new Set(textos).size} distintos (son 61)`);
    exigir(mio === 60, `el recien escrito quedo en el lugar ${mio + 1} de 61, entre «${textos[mio - 1]}» y «${textos[mio + 1]}»`);
    return `${primera} y luego ${textos.length}`;
  });

  await paso("El aviso de un comentario lleva al hilo y el comentario se ve", S, async () => {
    falta(DE);
    await S.ir("/notificaciones");
    await S.revisar("avisos-con-muchos-comentarios", { completa: false });
    const suyo = avisosDe(solicita).find((a) => /Iris/.test(a.mensaje));
    exigir(suyo, "no le llego el aviso");
    await S.page.getByRole("button").filter({ hasText: suyo.mensaje }).first().click();
    await S.page.waitForURL(/\/publicacion\//);
    await S.page.locator('section[aria-label="Comentarios"] li').first().waitFor();
    await S.quieta();
    const seVe = await S.page.getByText("Comentario nuevo de Iris").count();
    const cargadas = await S.page.locator('section[aria-label="Comentarios"] li').count();
    exigir(seVe > 0, `toco «${suyo.mensaje}» y el hilo abre con los ${cargadas} mas viejos; el nuevo no esta y nada lo dice (hay que bajar a «Cargar más comentarios»)`);
    return suyo.mensaje;
  });

  await paso("Reportar una publicación y un comentario, y otra vez los mismos", I, async () => {
    falta(DE);
    const enviar = async (nota) => {
      const hoja = I.page.getByRole("dialog", { name: /^Reportar/ });
      await hoja.getByRole("radio").nth(1).check();
      await hoja.locator("#report-description").fill(nota);
      await I.revisar("reportar", { completa: false });
      alDia(I);
      await hoja.getByRole("button", { name: "Enviar reporte" }).click();
      const dice = await I.aviso(/\S/);
      await hoja.waitFor({ state: "detached" });
      return dice;
    };
    await I.ir(`/comunidades/${DE}`);
    const notas = [];
    for (let i = 0; i < 2; i++) {
      await menuDe(I, cartel(59));
      await I.page.getByRole("button", { name: "Reportar publicación" }).click();
      notas.push(await enviar("Repite lo mismo todos los días 😀"));
    }
    await I.ir(`/comunidades/${DE}/publicacion/${postDe(60)}`);
    for (let i = 0; i < 2; i++) {
      await I.page.locator('section[aria-label="Comentarios"] li').first().getByRole("button", { name: "Reportar" }).click();
      notas.push(await enviar("Insulta"));
    }
    const hechos = filas(`select target_type::text tipo, count(*)::int n from public.reports where reporter_id = ${lit(invitada.id)} group by 1`);
    exigir(hechos.reduce((s, h) => s + h.n, 0) === 2, JSON.stringify(hechos));
    return notas.join(" / ");
  });

  await paso("Fijar tres, la cuarta dice por qué no, y la moderadora quita una", O, async () => {
    falta(DE);
    await O.ir(`/comunidades/${DE}`);
    for (const n of [58, 57, 56]) {
      await menuDe(O, cartel(n));
      await O.page.getByRole("button", { name: "Fijar", exact: true }).click();
      await O.aviso(/Publicación fijada/);
    }
    await menuDe(O, cartel(55));
    await O.page.getByRole("button", { name: "Fijar", exact: true }).click();
    const tope = await O.aviso(/\S/);
    await O.page.keyboard.press("Escape");
    await O.page.getByRole("dialog", { name: "Opciones de publicación" }).waitFor({ state: "detached" });
    const arriba = O.page.getByRole("region", { name: "Publicaciones fijadas" });
    exigir((await arriba.locator("article").count()) === 3, `arriba hay ${await arriba.locator("article").count()}`);
    await O.revisar("muro-con-tres-fijadas", { completa: false });
    await M.ir(`/comunidades/${DE}`);
    const deMila = M.page.getByRole("region", { name: "Publicaciones fijadas" });
    const orden = (await deMila.locator("article p").allInnerTexts()).map((x) => /Aviso \d\d/.exec(x)?.[0]).filter(Boolean);
    await menuDe(M, cartel(58));
    await M.page.getByRole("button", { name: "Quitar de fijadas" }).click();
    const quita = await M.aviso(/quitada de fijadas/);
    await menuDe(O, cartel(55));
    await O.page.getByRole("button", { name: "Fijar", exact: true }).click();
    await O.aviso(/Publicación fijada/);
    const n = una(`select count(*)::int n from public.community_post_pins where community_id = ${lit(DE)}`).n;
    exigir(n === 3, `en la base hay ${n}`);
    return `la cuarta: «${tope}»; la moderadora las ve ${orden.join(", ")}; ${quita}`;
  });

  await paso("Guardadas: se cuentan, se ven, se les da «Me gusta» y se quitan", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    for (const n of [52, 51, 53]) {
      await menuDe(I, cartel(n));
      await I.page.getByRole("button", { name: "Guardar publicación" }).click();
      await I.aviso(/Publicación guardada/);
    }
    await I.ir("/?feed=comunidades&tab=mias");
    await I.page.getByLabel("3 publicaciones guardadas").waitFor();
    await I.page.getByRole("button", { name: /Publicaciones guardadas/ }).click();
    await I.page.getByText("3 publicaciones guardadas").waitFor();
    await I.revisar("guardadas");
    const tarjeta = tarjetaDe(I, cartel(52)).first();
    await tarjeta.getByRole("button", { name: "Me gusta", exact: true }).click();
    await tarjeta.getByRole("button", { name: "Quitar me gusta" }).waitFor();
    await I.page.waitForTimeout(1_200);
    const gusta = una(`select likes_count n from public.community_posts where id = ${lit(postDe(52))}`).n;
    exigir(gusta === 1, `la base cuenta ${gusta} me gusta`);
    await menuDe(I, cartel(51));
    await I.page.getByRole("button", { name: "Quitar de guardadas" }).click();
    await I.aviso(/quitada de guardadas/);
    await I.page.getByText("2 publicaciones guardadas").waitFor();
    exigir((await tarjetaDe(I, cartel(51)).count()) === 0, "sigue en la lista");
    await I.page.getByRole("button", { name: "Volver a Mis comunidades" }).click();
    await I.page.getByLabel("2 publicaciones guardadas").waitFor();
  });

  await paso("Borrar la propia y, como moderadora, la de otra persona", S, async () => {
    falta(DE);
    const [propia, ajena] = [postDe(54), postDe(53)];
    const borrar = async (t, n) => {
      await t.ir(`/comunidades/${DE}`);
      await menuDe(t, cartel(n));
      await t.page.getByRole("button", { name: "Borrar publicación" }).click();
      const pregunta = t.page.getByRole("dialog", { name: "Borrar publicación" });
      await t.revisar(`borrar-publicacion-${n}`, { completa: false });
      await pregunta.getByRole("button", { name: "Borrar", exact: true }).click();
      const dice = await t.aviso(/Publicación borrada/);
      await tarjetaDe(t, cartel(n)).first().waitFor({ state: "detached" });
      return dice;
    };
    const uno = await borrar(S, 54);
    const dos = await borrar(M, 53);
    await I.ir(`/comunidades/${DE}/publicacion/${ajena}`);
    await I.page.getByText("Esta publicación no está disponible").waitFor();
    await I.revisar("publicacion-borrada");
    await I.ir("/?feed=comunidades&tab=mias");
    const cuenta = I.page.getByLabel(/^\d+ publicaciones guardadas$/).first();
    await cuenta.waitFor();
    const guardadas = await cuenta.innerText();
    const quedan = una(`select count(*)::int n from public.community_posts where id in (${lit(propia)}, ${lit(ajena)})`).n;
    exigir(quedan === 0, `siguen ${quedan}`);
    exigir(guardadas.trim() === "1", `las guardadas dicen ${guardadas}`);
    return `${uno} / ${dos}; quien guardo una de las borradas ahora cuenta ${guardadas}`;
  });

  await paso("Borrar un comentario propio", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}/publicacion/${postDe(50)}`);
    await I.page.getByRole("textbox", { name: "Escribe un comentario" }).fill("Este lo voy a borrar");
    await I.page.getByRole("button", { name: "Comentar", exact: true }).click();
    const mio = I.page.locator('section[aria-label="Comentarios"] li').filter({ hasText: "Este lo voy a borrar" });
    await mio.getByRole("button", { name: "Borrar" }).click();
    const pregunta = I.page.getByRole("dialog", { name: "Borrar comentario" });
    await I.revisar("borrar-comentario", { completa: false });
    alDia(I);
    await pregunta.getByRole("button", { name: "Borrar", exact: true }).click();
    const dice = await I.aviso(/Comentario borrado/);
    await mio.waitFor({ state: "detached" });
    const n = una(`select comentarios_count n from public.community_posts where id = ${lit(postDe(50))}`).n;
    exigir(n === 0, `la publicacion cuenta ${n}`);
    return dice;
  });

  await paso("Compartir una publicación: el enlace copiado abre esa publicación", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    await menuDe(I, cartel(49));
    await I.page.getByRole("button", { name: "Compartir publicación" }).click();
    await I.page.getByRole("button", { name: "Copiar enlace" }).waitFor();
    await I.revisar("compartir-publicacion", { completa: false });
    if (MOTOR !== "chrome") {
      await I.page.keyboard.press("Escape");
      return "en WebKit no se puede leer el portapapeles desde la prueba";
    }
    alDia(I);
    await I.page.getByRole("button", { name: "Copiar enlace" }).click();
    await I.aviso(/Enlace copiado/);
    const copiado = await I.page.evaluate(() => navigator.clipboard.readText());
    await S.ir(copiado);
    await S.page.getByText(cartel(49)).first().waitFor();
    await G.ir(copiado);
    return `sin cuenta acaba en ${G.ruta.replace(/[0-9a-f-]{36}/g, "<id>").replace(/%2F/g, "/")}`;
  });

  // ─── Publicar: fotos, textos al tope y la conexion que se cae ─────────────────
  const redactor = (t) => ({
    caja: t.page.getByRole("textbox", { name: `Comparte algo con ${MURO}` }),
    boton: t.page.locator('section[aria-label="Muro"]').getByRole("button", { name: "Publicar", exact: true }),
    muro: t.page.locator('section[aria-label="Muro"]'),
  });
  const cuantasDicen = (texto) => una(`select count(*)::int n from public.community_posts where community_id = ${lit(DE)} and cuerpo = ${lit(texto)}`).n;

  await paso("Cuatro fotos sin texto; la quinta no entra y lo dice", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    const { caja, boton, muro } = redactor(I);
    await caja.fill("   ");
    exigir(await boton.isDisabled(), "deja publicar solo espacios");
    await caja.fill("");
    await muro.locator('input[type="file"]').first().setInputFiles([[200, 60, 60], [60, 200, 60], [60, 60, 200], [200, 200, 60], [60, 200, 200]].map(FOTO));
    const aviso = await muro.getByText(/No se añadieron todas/).innerText();
    await muro.getByAltText("Imagen 4 por publicar").waitFor();
    exigir((await muro.getByAltText("Imagen 5 por publicar").count()) === 0, "entro la quinta");
    await muro.getByRole("button", { name: "Quitar la imagen 2" }).click();
    exigir((await muro.getByAltText(/^Imagen \d por publicar/).count()) === 3, "no se quito");
    await muro.locator('input[type="file"]').first().setInputFiles([FOTO([120, 60, 160])]);
    await muro.getByAltText("Imagen 4 por publicar").waitFor();
    await I.revisar("cuatro-fotos-por-publicar", { completa: false });
    await boton.click();
    const nueva = I.page.locator("article").filter({ has: I.page.getByRole("button", { name: /^Ver Imagen 4 de 4/ }) }).first();
    await nueva.waitFor({ timeout: 60_000 });
    await nueva.scrollIntoViewIfNeeded();
    await I.page.waitForFunction(() => [...document.images].filter((i) => /^Imagen \d de 4/.test(i.alt) && i.naturalWidth > 0).length === 4);
    await I.revisar("cuatro-fotos-publicadas", { completa: false });
    await nueva.getByRole("button", { name: /^Ver Imagen 3 de 4/ }).click();
    const grande = I.page.getByRole("dialog", { name: "Imagen ampliada" });
    await grande.waitFor();
    await I.revisar("foto-tres-ampliada", { completa: false });
    await I.page.keyboard.press("Escape");
    await grande.waitFor({ state: "detached" });
    const guardada = una(`select cardinality(imagenes) n, cuerpo from public.community_posts where community_id = ${lit(DE)} and author_id = ${lit(invitada.id)} and parent_post_id is null order by created_at desc limit 1`);
    exigir(guardada.n === 4 && !guardada.cuerpo, JSON.stringify(guardada));
    return aviso;
  });

  await paso("Un texto al tope que acaba en emoji se publica entero, sin signos raros", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    const { caja, boton } = redactor(I);
    const texto = `Junta 🎄\n\n${"Se acordó podar los árboles y pintar las bancas. ".repeat(40)}`.slice(0, 1_499);
    await caja.click();
    await I.page.keyboard.insertText(`${texto}😀 y lo que sobra`);
    const quedo = await caja.inputValue();
    const contador = await I.page.getByText(/^\d+\/1500$/).first().innerText();
    const partido = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(quedo);
    await I.revisar("texto-al-tope", { completa: false });
    await boton.click();
    await I.page.waitForTimeout(6_000);
    const guardado = una(`select char_length(cuerpo) n, position(chr(65533) in cuerpo) raro, right(cuerpo, 6) fin from public.community_posts where community_id = ${lit(DE)} and author_id = ${lit(invitada.id)} and starts_with(cuerpo, 'Junta')`);
    const dice = limpio((await I.page.locator('section[aria-label="Muro"] [role="status"]').allInnerTexts()).join(" "));
    exigir(!partido && guardado && guardado.raro === 0, `en la caja quedaron ${quedo.length} (${contador})${partido ? ", con medio emoji al final" : ""}; en la base ${JSON.stringify(guardado)}; la app dice «${dice}»`);
    return `${contador}; en la base ${guardado.n} letras, acaba en «${guardado.fin}»`;
  });

  await paso("Una palabra de 120 letras y un enlace largo no rompen el muro ni el hilo", I, async () => {
    falta(DE);
    const texto = `Miren ${GRUPO} y ${"a".repeat(120)}`;
    publicarPorSql(DE, [{ autor: solicita, texto }]);
    await I.ir(`/comunidades/${DE}`);
    await tarjetaDe(I, "Miren https").first().waitFor();
    const enMuro = await cortados(I);
    await I.ir(`/comunidades/${DE}/publicacion/${idDePost(DE, "Miren https")}`);
    await I.page.getByText(/^Miren https/).first().waitFor();
    const enHilo = await cortados(I);
    exigir(!enMuro.length && !enHilo.length, [...enMuro, ...enHilo].join(" | "));
  });

  await paso("Publicar sin internet: lo dice, no se pierde lo escrito y al volver sale una vez", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    const { caja, boton, muro } = redactor(I);
    const texto = "¿Alguien vio a mi gata? Es gris 🐱";
    await caja.fill(texto);
    const contesta = async () => {
      await I.page.waitForTimeout(300);
      for (let i = 0; i < 50; i++) {
        const x = limpio((await muro.locator('[role="status"]').allInnerTexts()).join(" "));
        if (x && !/Publicando|Subiendo/.test(x)) return x;
        await I.page.waitForTimeout(400);
      }
      return "no dice nada";
    };
    const notas = [];
    await sinInternet(I, async () => {
      await boton.click();
      notas.push(`solo texto: «${await contesta()}»`);
      exigir((await caja.inputValue()) === texto, "se perdio lo escrito");
      await I.revisar("publicar-sin-red", { completa: false });
      await muro.locator('input[type="file"]').first().setInputFiles(FOTO([90, 90, 90]));
      await muro.getByRole("button", { name: "Quitar la imagen 1" }).waitFor();
      await boton.click();
      notas.push(`con foto: «${await contesta()}»`);
      exigir((await caja.inputValue()) === texto, "con foto se perdio lo escrito");
      await muro.getByRole("button", { name: "Quitar la imagen 1" }).click();
    });
    await boton.click();
    await tarjetaDe(I, texto).first().waitFor({ timeout: 45_000 });
    await I.page.waitForTimeout(1_000);
    exigir(cuantasDicen(texto) === 1, `en la base hay ${cuantasDicen(texto)}`);
    exigir(!/failed|fetch|load|network/i.test(notas.join()) && !/no dice nada/.test(notas.join()), notas.join("; "));
    return notas.join("; ");
  });

  await paso("Se va la señal mientras escribe: al volver sigue lo escrito, también si toca «Reintentar»", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    const texto = "Se busca dueño de un perrito café que anda por la avenida";
    await redactor(I).caja.fill(texto);
    const tapa = I.page.locator('[role="status"], h1, h2').filter({ hasText: /(Sin|Sigues sin) conexión/ }).first();
    const notas = [];
    try {
      await I.ctx.setOffline(true);
      await tapa.waitFor();
      notas.push(`se ve «${limpio(await tapa.locator("xpath=..").innerText())}»`);
      await I.revisar("sin-conexion", { completa: false });
      await I.ctx.setOffline(false);
      await tapa.waitFor({ state: "detached" });
      notas.push(`al volver sola la señal queda «${await redactor(I).caja.inputValue()}»`);
      await I.ctx.setOffline(true);
      await tapa.waitFor();
      await I.page.getByRole("button", { name: "Reintentar" }).click();
      await I.page.waitForTimeout(3_000);
      notas.push(`tras «Reintentar» sin señal se ve «${limpio(await I.page.locator("body").innerText().catch(() => ""), 160)}»`);
    } finally {
      await I.ctx.setOffline(false);
    }
    // Chrome vuelve a cargar solo la pagina que fallo: se le deja terminar antes de mirar.
    let solo = false;
    for (let i = 0; i < 25 && !solo; i++) {
      await I.page.waitForTimeout(1_000);
      solo = (await redactor(I).caja.count().catch(() => 0)) > 0;
    }
    if (!solo) await I.ir(`/comunidades/${DE}`);
    await I.quieta();
    const quedo = await redactor(I).caja.inputValue();
    exigir(notas[1].includes(texto) && quedo === texto, `${notas.join("; ")}; al regresar la señal la caja quedo «${quedo}»`);
    return notas.join("; ");
  });

  await paso("Escribe, va a ver los eventos y regresa: sigue lo escrito", S, async () => {
    falta(DE);
    await S.ir(`/comunidades/${DE}`);
    const texto = "Vecinos: el sábado nos juntamos a las 9 en el parque, traigan guantes y bolsas.";
    await redactor(S).caja.fill(texto);
    await S.page.locator(`a[href="/comunidades/${DE}/eventos"]`).first().click();
    await S.page.waitForURL(/\/eventos$/);
    await S.quieta();
    await S.page.goBack();
    await S.page.waitForURL(new RegExp(`/comunidades/${DE}$`));
    await S.quieta();
    const quedo = await redactor(S).caja.inputValue();
    exigir(quedo === texto, `al regresar la caja quedo «${quedo}», y al irse nada le aviso`);
    return quedo;
  });

  await paso("Pasarse del límite de publicaciones del día: lo dice y no pierde lo escrito", S, async () => {
    falta(DE);
    // El tope se lleva en su propio libro, que sembrar por SQL no toca: se le apuntan diez.
    psql(`insert into public.community_post_quota (user_id, tipo) select ${lit(solicita.id)}, 'publicacion' from generate_series(1, 10);`);
    await S.ir(`/comunidades/${DE}`);
    const { caja, boton, muro } = redactor(S);
    await caja.fill("Una más: mañana pasa el camión de la basura");
    await boton.click();
    const estado = muro.locator('[role="status"]').filter({ hasText: /\S/ }).filter({ hasNotText: "Publicando" }).first();
    await estado.waitFor();
    const dice = limpio(await estado.innerText());
    psql(`delete from public.community_post_quota where user_id = ${lit(solicita.id)};`);
    exigir((await caja.inputValue()).startsWith("Una más") && /límite/.test(dice), `dice «${dice}» y la caja queda «${await caja.inputValue()}»`);
    return dice;
  });

  await paso("Publicar y comentar con la respuesta perdida: al repetir no salen dos", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    const { caja, boton, muro } = redactor(I);
    const texto = "Regalo macetas, pasen por ellas";
    await caja.fill(texto);
    const quitar = await perderRespuesta(I, (cuerpo) => cuerpo.includes("Regalo macetas"));
    await boton.click();
    const estado = muro.locator('[role="status"]').filter({ hasText: /\S/ }).filter({ hasNotText: "Publicando" }).first();
    await estado.waitFor();
    const uno = limpio(await estado.innerText());
    const trasUno = cuantasDicen(texto);
    await boton.click();
    await tarjetaDe(I, texto).first().waitFor({ timeout: 45_000 });
    exigir((await quitar()) === 1, "no se corto ninguna respuesta");
    await I.page.waitForTimeout(1_000);
    exigir(trasUno === 1 && cuantasDicen(texto) === 1, `tras el corte ${trasUno}; al final ${cuantasDicen(texto)}`);
    exigir((await tarjetaDe(I, texto).count()) === 1, `en pantalla hay ${await tarjetaDe(I, texto).count()}`);
    await I.ir(`/comunidades/${DE}/publicacion/${postDe(48)}`);
    const escribir = I.page.getByRole("textbox", { name: "Escribe un comentario" });
    await escribir.fill("Yo tengo uno de confianza");
    const quitar2 = await perderRespuesta(I, (cuerpo) => cuerpo.includes("uno de confianza"));
    await escribir.press("Enter");
    const aviso = I.page.locator('main [role="status"], [role="status"]').filter({ hasText: /No sabemos|conexión|intent/i }).first();
    await aviso.waitFor();
    const dos = limpio(await aviso.innerText());
    await escribir.press("Enter");
    await I.page.locator('section[aria-label="Comentarios"] li').filter({ hasText: "Yo tengo uno de confianza" }).first().waitFor();
    exigir((await quitar2()) === 1, "no se corto la respuesta del comentario");
    const n = una(`select count(*)::int n from public.community_posts where parent_post_id = ${lit(postDe(48))}`).n;
    exigir(n === 1, `quedaron ${n} comentarios`);
    return `publicar: «${uno}»; comentar: «${dos}»`;
  });

  await paso("Sin internet: «Me gusta», guardar, fijar y borrar contestan en español y regresan a como estaban", M, async () => {
    falta(DE);
    await M.ir(`/comunidades/${DE}`);
    const notas = [];
    const tarjeta = tarjetaDe(M, cartel(47)).first();
    await tarjeta.scrollIntoViewIfNeeded();
    alDia(M);
    await sinInternet(M, async () => {
      await tarjeta.getByRole("button", { name: "Me gusta", exact: true }).click();
      notas.push(`me gusta: ${await loQueDiga(M)}`);
      await tarjeta.getByRole("button", { name: "Me gusta", exact: true }).waitFor();
      const hoja = M.page.getByRole("dialog", { name: "Opciones de publicación" });
      for (const accion of ["Guardar publicación", "Fijar"]) {
        await menuDe(M, cartel(47));
        await M.page.getByRole("button", { name: accion, exact: true }).click();
        notas.push(`${accion}: ${await loQueDiga(M)}`);
        if (await hoja.count()) await M.page.keyboard.press("Escape");
        await hoja.waitFor({ state: "detached" });
      }
      await menuDe(M, cartel(47));
      await M.page.getByRole("button", { name: "Borrar publicación" }).click();
      await M.page.getByRole("dialog", { name: "Borrar publicación" }).getByRole("button", { name: "Borrar", exact: true }).click();
      notas.push(`borrar: ${await loQueDiga(M)}`);
    });
    const ingles = notas.filter((n) => /failed|load|fetch|network|error/i.test(n.replace(/: (error|info|warning|success) · /, ": ")));
    exigir(!ingles.length && !notas.some((n) => /no dice nada$/.test(n)), notas.join(" | "));
    exigir(postDe(47), "se borro");
    return notas.join("; ");
  });

  await paso("Dos personas comentan la misma publicación al mismo tiempo", V, async () => {
    falta(DE);
    await Promise.all([I, V].map((t) => t.ir(`/comunidades/${DE}/publicacion/${postDe(46)}`)));
    await Promise.all([I, V].map((t) => t.page.getByRole("textbox", { name: "Escribe un comentario" }).fill(`Yo puedo ir (${t.quien})`)));
    await Promise.all([I, V].map((t) => t.page.getByRole("button", { name: "Comentar", exact: true }).click()));
    await Promise.all([I, V].map((t) => t.page.locator('section[aria-label="Comentarios"] li').first().waitFor()));
    await V.page.waitForTimeout(1_500);
    await V.page.reload();
    await V.quieta();
    const n = await V.page.locator('section[aria-label="Comentarios"] li').count();
    const { comentarios_count } = una(`select comentarios_count from public.community_posts where id = ${lit(postDe(46))}`);
    exigir(n === 2 && comentarios_count === 2, `en pantalla ${n}, en la base ${comentarios_count}`);
  });

  await paso("Un comentario con foto y sin texto se ve en el otro teléfono, y la moderadora lo borra", S, async () => {
    falta(DE);
    const ruta = `/comunidades/${DE}/publicacion/${postDe(45)}`;
    await Promise.all([S.ir(ruta), M.ir(ruta)]);
    await S.page.locator('main input[type="file"]').first().setInputFiles([FOTO([180, 120, 40])]);
    await S.page.getByAltText("Imagen 1 por publicar").waitFor();
    await S.revisar("comentario-con-foto-por-mandar", { completa: false });
    await S.page.getByRole("button", { name: "Comentar", exact: true }).click();
    const suyo = S.page.locator('section[aria-label="Comentarios"] li').first();
    await suyo.locator("img").last().waitFor({ timeout: 45_000 });
    await M.page.reload();
    await M.quieta();
    const enElOtro = M.page.locator('section[aria-label="Comentarios"] li').first();
    await enElOtro.waitFor();
    await M.page.waitForFunction(() => [...document.querySelectorAll('section[aria-label="Comentarios"] li img')].some((i) => /^Imagen/.test(i.alt) && i.naturalWidth > 0));
    await M.revisar("comentario-con-foto", { completa: false });
    await enElOtro.getByRole("button", { name: "Borrar" }).click();
    alDia(M);
    await M.page.getByRole("dialog", { name: "Borrar comentario" }).getByRole("button", { name: "Borrar", exact: true }).click();
    const dice = await M.aviso(/Comentario borrado/);
    const n = una(`select comentarios_count n, (select count(*)::int from public.community_posts h where h.parent_post_id = p.id) hijos from public.community_posts p where id = ${lit(postDe(45))}`);
    exigir(n.n === 0 && n.hijos === 0, JSON.stringify(n));
    return dice;
  });

  await paso("«Mensaje» en una publicación: abre el chat con esa vecina, le llega y «atrás» regresa al muro", S, async () => {
    falta(DE);
    publicarPorSql(DE, [{ autor: invitada, texto: "Vendo bicicleta de niña, casi nueva" }]);
    await S.ir(`/comunidades/${DE}`);
    const tarjeta = tarjetaDe(S, "Vendo bicicleta de niña").first();
    await tarjeta.scrollIntoViewIfNeeded();
    await tarjeta.getByRole("link", { name: /^Escribirle a Iris/ }).click();
    await S.page.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 45_000 });
    await S.page.getByPlaceholder("Escribe un mensaje...").fill("Hola, ¿todavía tienes la bicicleta? 🚲");
    await S.page.getByRole("button", { name: "Enviar mensaje" }).click();
    await S.page.getByText("¿todavía tienes la bicicleta?").last().waitFor();
    await S.revisar("chat-desde-el-muro", { completa: false });
    const chat = new URL(S.page.url()).pathname;
    await I.ir("/chat");
    await I.page.getByText(/todavía tienes la bicicleta/).first().waitFor();
    await I.ir(chat);
    await I.page.getByText(/todavía tienes la bicicleta/).first().waitFor();
    await S.page.goBack();
    await S.quieta();
    await S.page.waitForTimeout(800);
    exigir(new URL(S.page.url()).pathname === `/comunidades/${DE}`, `con «atrás» acaba en ${rutaCorta(S.page.url())}`);
    return `chat ${rutaCorta(`${BASE}${chat}`)}; con «atrás» vuelve a ${rutaCorta(S.page.url())}`;
  });

  await paso("«Me gusta» con la respuesta perdida, y la persona vuelve a tocar", I, async () => {
    falta(DE);
    await I.ir(`/comunidades/${DE}`);
    const id = postDe(44);
    const tarjeta = tarjetaDe(I, cartel(44)).first();
    await tarjeta.scrollIntoViewIfNeeded();
    const suyos = () => una(`select count(*)::int n from public.community_post_likes where post_id = ${lit(id)} and user_id = ${lit(invitada.id)}`).n;
    const corazon = tarjeta.getByRole("button", { name: /^(Me gusta|Quitar me gusta)$/ });
    const quitar = await perderRespuesta(I, (cuerpo) => cuerpo.startsWith(JSON.stringify([id]).slice(0, -1)));
    alDia(I);
    await corazon.click();
    const uno = await I.aviso(/\S/);
    await I.page.waitForTimeout(600);
    const [trasUno, seVe] = [suyos(), await corazon.getAttribute("aria-label")];
    await corazon.click();
    await I.page.waitForTimeout(2_000);
    exigir((await quitar()) === 1, "no se corto ninguna respuesta");
    const [alFinal, queda] = [suyos(), await corazon.getAttribute("aria-label")];
    exigir(alFinal === 1, `tras el primer toque la base tenia ${trasUno} y la pantalla ofrecia «${seVe}» («${uno}»); tras el segundo la base tiene ${alFinal} y la pantalla ofrece «${queda}»`);
    return `«${uno}»; al final ${alFinal} y «${queda}»`;
  });

  await paso("Borran la publicación mientras alguien le escribe un comentario", S, async () => {
    falta(DE);
    publicarPorSql(DE, [{ autor: vetada, texto: "Rifo una bicicleta" }]);
    const ruta = `/comunidades/${DE}/publicacion/${idDePost(DE, "Rifo una bicicleta")}`;
    await Promise.all([S.ir(ruta), M.ir(ruta)]);
    const caja = S.page.getByRole("textbox", { name: "Escribe un comentario" });
    await caja.fill("Yo quiero dos boletos");
    await menuDe(M, "Rifo una bicicleta");
    await M.page.getByRole("button", { name: "Borrar publicación" }).click();
    await M.page.getByRole("dialog", { name: "Borrar publicación" }).getByRole("button", { name: "Borrar", exact: true }).click();
    await M.aviso(/Publicación borrada/);
    await M.quieta();
    alDia(S);
    await S.page.getByRole("button", { name: "Comentar", exact: true }).click();
    await S.page.waitForTimeout(3_500);
    await S.revisar("comentar-en-una-borrada", { completa: false });
    const dice = limpio((await S.page.locator('main [role="status"]').allInnerTexts()).join(" ")) || S.avisos.slice(S.leidos).join(" ") || "no dice nada";
    const quedo = (await caja.count()) ? await caja.inputValue() : "la caja ya no esta";
    exigir(/disponible/.test(dice), `dice «${dice}» y la caja queda «${quedo}»`);
    return `«${dice}»; la caja queda «${quedo}»; a quien la borró la deja en ${rutaCorta(M.page.url())}`;
  });

  await paso("Bloquear a alguien de la comunidad: dejan de verse en el muro y en los hilos, y al desbloquear regresan", S, async () => {
    falta(DE);
    publicarPorSql(DE, [{ autor: vetada, texto: "Rento mesas y sillas" }, { autor: invitada, texto: "¿Quién sabe de un buen pediatra?" }]);
    const madre = idDePost(DE, "¿Quién sabe de un buen pediatra?");
    psql(`insert into public.community_posts (community_id, parent_post_id, author_id, cuerpo) values
      (${lit(DE)}, ${lit(madre)}, ${lit(vetada.id)}, 'El de la esquina'), (${lit(DE)}, ${lit(madre)}, ${lit(modera.id)}, 'La doctora Ruiz');`);
    const bloqueos = () => una(`select count(*)::int n from public.user_blocks where blocker_id = ${lit(solicita.id)} and blocked_id = ${lit(vetada.id)}`).n;
    const deEsaPersona = (t, nombre) => t.page.locator("article").filter({ has: t.page.getByRole("link", { name: nombre, exact: true }) }).count();
    try {
      await S.ir(`/comunidades/${DE}`);
      await tarjetaDe(S, "Rento mesas y sillas").first().getByRole("link", { name: "Vera Vetada", exact: true }).last().click();
      await S.page.waitForURL(new RegExp(`/vendedor/${vetada.id}`));
      await S.quieta();
      await S.revisar("perfil-desde-el-muro");
      const bloquear = S.page.getByRole("menuitem", { name: "Bloquear usuario" });
      await S.tocarHasta(S.page.getByRole("button", { name: "Más opciones" }).first(), bloquear);
      await bloquear.click();
      alDia(S);
      await S.page.getByRole("dialog", { name: /¿Bloquear a/ }).getByRole("button", { name: "Bloquear", exact: true }).click();
      const dice = await S.aviso(/\S/);
      exigir(bloqueos() === 1, `dice «${dice}» y no quedo bloqueada`);
      await S.ir(`/comunidades/${DE}`);
      const pediatra = tarjetaDe(S, "¿Quién sabe de un buen pediatra?").first();
      await pediatra.waitFor();
      const veSol = await deEsaPersona(S, "Vera Vetada");
      const cuenta = await pediatra.getByRole("link", { name: /^Comentar/ }).getAttribute("aria-label");
      await S.ir(`/comunidades/${DE}/publicacion/${madre}`);
      await S.page.getByText("La doctora Ruiz").waitFor();
      const enElHilo = await S.page.getByText("El de la esquina").count();
      await S.revisar("hilo-con-alguien-bloqueado", { completa: false });
      await V.ir(`/comunidades/${DE}`);
      await tarjetaDe(V, "Rento mesas y sillas").first().waitFor();
      const veVera = await deEsaPersona(V, "Sol Solicita");
      await S.ir("/configuracion/bloqueados");
      await S.page.getByRole("button", { name: "Desbloquear a Vera Vetada" }).click();
      await S.page.getByText("Desbloqueada", { exact: true }).waitFor();
      exigir(bloqueos() === 0, "sigue bloqueada en la base");
      await S.ir(`/comunidades/${DE}`);
      await tarjetaDe(S, "Rento mesas y sillas").first().waitFor();
      exigir(veSol === 0 && enElHilo === 0 && veVera === 0, `bloqueadas: Sol ve ${veSol} publicaciones de Vera y ${enElHilo} comentarios suyos; Vera ve ${veVera} de Sol`);
      return `«${dice}»; con una bloqueada, la publicación con dos comentarios dice «${cuenta}» y se ve uno`;
    } finally {
      psql(`delete from public.user_blocks where blocker_id = ${lit(solicita.id)};`);
    }
  });

  await paso("La sacan mientras escribe: al publicar se lo dice y no pierde el texto", V, async () => {
    falta(DE);
    await V.ir(`/comunidades/${DE}`);
    const { caja, boton, muro } = redactor(V);
    await caja.fill("Vendo tanque de gas casi nuevo");
    psql(`update public.community_members set left_at = now() where community_id = ${lit(DE)} and user_id = ${lit(vetada.id)};`);
    await boton.click();
    await V.page.waitForTimeout(4_000);
    await V.revisar("publicar-ya-fuera", { completa: false });
    const quedo = (await caja.count()) ? await caja.inputValue() : "la caja ya no esta";
    const dice = limpio((await muro.locator('[role="status"]').allInnerTexts()).join(" ") || V.avisos.slice(-1)[0] || "nada");
    meter(DE, vetada);
    exigir(quedo === "Vendo tanque de gas casi nuevo" && /[Úú]nete/.test(dice), `dice «${dice}»; en la caja queda «${quedo}»`);
    return dice;
  });

  // ─── Entrar y salir ───────────────────────────────────────────────────────────
  await paso("«Únete» desde Descubrir con doble toque: entra y no abre nada más", R, async () => {
    falta(DE);
    await R.ir("/?feed=comunidades&tab=descubrir");
    const tarjeta = tarjetaDe(R, MURO).first();
    await tarjeta.waitFor();
    await R.revisar("descubrir");
    await verEnRegistro(R, "Descubrir");
    await tarjeta.scrollIntoViewIfNeeded();
    alDia(R);
    await tarjeta.getByRole("button", { name: "Únete" }).dblclick();
    const aviso = await R.aviso(/\S/);
    await R.page.waitForTimeout(1_200);
    const abiertos = await R.page.getByRole("dialog").count();
    const cual = abiertos ? limpio(await R.page.getByRole("dialog").first().innerText()) : "";
    await R.revisar("descubrir-tras-unirse");
    exigir(dentroDe(DE, rosa), `no quedo dentro: ${aviso}`);
    exigir(abiertos === 0, `el segundo toque abrio «${cual}»`);
    return `${aviso}; en Descubrir ${(await tarjeta.count()) ? `la tarjeta queda «${limpio(await tarjeta.innerText(), 120)}»` : "ya no sale, porque es suya"}`;
  });

  await paso("«Únete» con la respuesta perdida, y la persona vuelve a tocar", T, async () => {
    falta(DE);
    await T.ir(`/comunidades/${DE}`);
    const unete = T.page.getByRole("button", { name: "Únete", exact: true });
    await unete.waitFor();
    const quitar = await perderRespuesta(T, (cuerpo) => cuerpo.startsWith(JSON.stringify([DE]).slice(0, -1)));
    alDia(T);
    await unete.click();
    const uno = await T.aviso(/\S/);
    const trasUno = dentroDe(DE, tarde);
    await T.page.waitForTimeout(1_000);
    await T.revisar("unirse-sin-respuesta", { completa: false });
    const sigue = (await unete.count()) > 0;
    let dos = "";
    if (sigue) {
      await unete.click();
      dos = await T.aviso(/\S/);
    }
    exigir((await quitar()) === 1, "no se corto ninguna respuesta");
    const alFinal = dentroDe(DE, tarde);
    exigir(alFinal, `tras el primer toque la base ${trasUno ? "ya la tenia dentro" : "no la tenia"} y la app dijo «${uno}» con «Únete» otra vez a la vista; al tocarlo dijo «${dos}» y quedo fuera`);
    return `«${uno}»${dos ? ` y luego «${dos}»` : ""}`;
  });

  await paso("La hacen privada mientras alguien de fuera la mira y toca «Únete»", T, async () => {
    falta(DE);
    psql(`update public.community_members set left_at = now() where community_id = ${lit(DE)} and user_id = ${lit(tarde.id)};`);
    await T.ir(`/comunidades/${DE}`);
    await T.page.getByRole("button", { name: "Únete", exact: true }).waitFor();
    try {
      psql(`update public.communities set es_privada = true where id = ${lit(DE)};`);
      alDia(T);
      await T.page.getByRole("button", { name: "Únete", exact: true }).click();
      const dice = await T.aviso(/\S/);
      await T.quieta();
      await T.revisar("unirse-a-la-que-se-hizo-privada", { completa: false });
      const botones = await T.page.locator("header button").allInnerTexts();
      await T.page.reload();
      await T.quieta();
      const alRecargar = await T.page.locator("header button").allInnerTexts();
      exigir(!dentroDe(DE, tarde), "entro a una privada sin permiso");
      return `«${dice}»; botones: ${botones.map((b) => limpio(b)).filter(Boolean)}; al recargar: ${alRecargar.map((b) => limpio(b)).filter(Boolean)}`;
    } finally {
      psql(`update public.communities set es_privada = false where id = ${lit(DE)};`);
    }
  });

  await paso("Hacer pública una privada con alguien esperando respuesta: esa persona se entera", O, async () => {
    const nombre = `Andador Los Fresnos ${SUF}`;
    const id = comunidadDe(organiza, nombre, { grados: [0.01, 0.02] });
    psql(`update public.communities set es_privada = true where id = ${lit(id)};`);
    meter(id, vetada);
    publicarPorSql(id, [{ autor: vetada, texto: "Salgo de viaje del 2 al 9, ¿quién me cuida la casa?" }]);
    await S.ir(`/comunidades/${id}`);
    const hoja = S.page.getByRole("dialog", { name: /Solicitar unirse a/ });
    await S.tocarHasta(S.page.getByRole("button", { name: "Solicitar unirse" }), hoja);
    await hoja.getByRole("button", { name: "Enviar solicitud" }).click();
    await S.aviso(/Solicitud enviada/);
    await O.ir(`/comunidades/${id}/administrar`);
    const espera = await seccion(O, "Solicitudes para unirse").getByRole("button", { name: /^Aceptar a Sol/ }).count();
    alDia(O);
    await seccion(O, "Visibilidad").getByRole("switch").click();
    await O.page.waitForTimeout(900);
    const pregunta = await O.page.getByRole("dialog").count();
    if (pregunta) await O.page.getByRole("dialog").getByRole("button", { name: "Hacer pública" }).click();
    const dice = await O.aviso(/\S/);
    await O.quieta();
    await O.revisar("privada-vuelta-publica");
    const solicitud = una(`select status from public.community_join_requests where community_id = ${lit(id)} and user_id = ${lit(solicita.id)} order by created_at desc limit 1`)?.status;
    const suyos = filas(`select titulo, mensaje from public.notifications where user_id = ${lit(solicita.id)} and data->>'community_id' = ${lit(id)}`);
    await S.ir("/?feed=comunidades&tab=mias");
    const sigue = await S.page.getByText(nombre).count();
    await S.ir(`/comunidades/${id}`);
    const botones = (await S.page.locator("header button, main button").allInnerTexts()).map((b) => limpio(b)).filter(Boolean).slice(0, 3);
    await T.ir(`/comunidades/${id}`);
    const deFuera = (await T.textoVisible()).includes("Salgo de viaje");
    exigir(suyos.length > 0 || dentroDe(id, solicita), `en la cola habia ${espera}; un toque al interruptor ${pregunta ? "pregunta antes" : "la abre sin preguntar"} y dice «${dice}»; la solicitud queda «${solicitud}», a Sol no le llega ningun aviso, no esta dentro, en «Mis comunidades» ${sigue ? "sigue" : "ya no sale"} y en la comunidad ve ${botones.join(", ")}; una persona de fuera ${deFuera ? "ya lee" : "no lee"} lo que se publico cuando era privada`);
    return JSON.stringify(suyos);
  });

  await paso("Cancelar una solicitud sin internet: lo dice bien escrito y la solicitud sigue", S, async () => {
    const id = comunidadDe(rosa, `Privada Los Pinos ${SUF}`, { grados: [-0.01, 0.01] });
    psql(`update public.communities set es_privada = true where id = ${lit(id)};
      insert into public.community_join_requests (community_id, user_id, status) values (${lit(id)}, ${lit(solicita.id)}, 'pendiente');`);
    await S.ir("/?feed=comunidades&tab=mias");
    const parte = S.page.locator("section").filter({ has: S.page.getByRole("heading", { name: "Solicitudes pendientes" }) }).last();
    const cancelar = parte.getByRole("button", { name: "Cancelar" }).first();
    await cancelar.waitFor();
    await S.revisar("mis-solicitudes", { completa: false });
    alDia(S);
    const dice = await sinInternet(S, async () => {
      await cancelar.click();
      return loQueDiga(S);
    });
    await cancelar.waitFor();
    const sin = dice.match(/\b(conexion|intentalo|cancelo)\b/gi) ?? [];
    exigir(!sin.length, `dice «${dice}»: sin acento ${sin.join(", ")}`);
    return dice;
  });

  // ─── Eventos ──────────────────────────────────────────────────────────────────
  const asistir = (t) => t.page.locator('[data-interaccion-control="asistir_evento"]');
  const quitarse = (t) => t.page.locator('[data-interaccion-control="quitar_asistencia_evento"]');
  let CUPO = "";
  await paso("El último lugar: dos personas tocan «Asistiré» a la vez y solo entra una", I, async () => {
    falta(DE);
    CUPO = eventoDe(DE, organiza, { titulo: `Taller con cupo ${SUF}`, inicia: "now() + interval '4 days'", cupo: 2, van: [modera] });
    await Promise.all([I, S].map((t) => t.ir(`/comunidades/${DE}/eventos/${CUPO}`)));
    await Promise.all([I, S].map((t) => asistir(t).waitFor()));
    alDia(I, S);
    await Promise.all([I, S].map((t) => asistir(t).click()));
    await I.page.waitForTimeout(4_000);
    const c = van(CUPO);
    exigir(c.n === 2 && c.filas === 2, `la base cuenta ${c.n} y hay ${c.filas}`);
    await I.revisar("ultimo-lugar-una");
    await verEnRegistro(I, "un evento con cupo", "main", 2_200);
    await S.revisar("ultimo-lugar-otra");
    const dicen = [];
    for (const t of [I, S]) dicen.push(`${t.quien}: ${limpio((await t.page.locator('[data-interaccion-control="asistir_evento"], [data-interaccion-control="quitar_asistencia_evento"]').allInnerTexts()).join(" "))}; ${t.avisos.slice(t.leidos).join(" ") || "sin aviso"}; ${await t.page.getByText(/lugares/).first().innerText()}`);
    return dicen.join(" / ");
  });

  await paso("Quitar «Asistiré» suelta el lugar, otra persona lo toma y la primera ya no puede", S, async () => {
    falta(CUPO);
    const ganoIris = una(`select count(*)::int n from public.community_event_rsvps where event_id = ${lit(CUPO)} and user_id = ${lit(invitada.id)}`).n === 1;
    const [quien, otra] = ganoIris ? [I, S] : [S, I];
    await quien.ir(`/comunidades/${DE}/eventos/${CUPO}`);
    await quitarse(quien).click();
    await asistir(quien).waitFor();
    await quien.page.getByText("1 de 2 lugares ocupados").waitFor();
    await otra.ir(`/comunidades/${DE}/eventos/${CUPO}`);
    await asistir(otra).click();
    await quitarse(otra).waitFor();
    await otra.page.getByText(/2 (de 2 )?lugares/).first().waitFor();
    await quien.ir(`/comunidades/${DE}/eventos/${CUPO}`);
    const lleno = quien.page.getByRole("button", { name: "Cupo lleno" });
    await lleno.waitFor();
    exigir(await lleno.isDisabled(), "«Cupo lleno» se puede tocar");
    await quien.revisar("evento-lleno");
    await quitarse(otra).click();
    await asistir(otra).waitFor();
    await asistir(otra).click();
    await quitarse(otra).waitFor();
    await otra.page.waitForTimeout(1_000);
    exigir(van(CUPO).n === 2 && van(CUPO).filas === 2, JSON.stringify(van(CUPO)));
    return `lleno dice «${limpio(await quien.page.getByText(/lugares/).first().innerText())}»`;
  });

  await paso("Quien sale de la comunidad suelta su lugar en un evento lleno, y otra persona lo toma", S, async () => {
    falta(DE);
    const id = eventoDe(DE, organiza, { titulo: `Clase de un lugar ${SUF}`, inicia: "now() + interval '5 days'", cupo: 1, van: [solicita] });
    await I.ir(`/comunidades/${DE}/eventos/${id}`);
    const antes = await I.page.getByRole("button", { name: "Cupo lleno" }).count();
    await S.ir(`/comunidades/${DE}`);
    const pregunta = S.page.getByRole("dialog").filter({ hasText: "Dejarás de ver el muro" });
    await S.tocarHasta(S.page.getByRole("button", { name: `Salir de ${MURO}` }), pregunta);
    const dice = limpio(await pregunta.innerText(), 260);
    await pregunta.getByRole("button", { name: "Salir", exact: true }).click();
    await S.aviso(/Saliste de/);
    await I.ir(`/comunidades/${DE}/eventos/${id}`);
    await asistir(I).click();
    await quitarse(I).waitFor();
    await I.page.waitForTimeout(1_000);
    const c = van(id);
    meter(DE, solicita);
    exigir(antes === 1 && c.n === 1 && c.filas === 1, `lleno antes: ${antes}; al final ${JSON.stringify(c)}`);
    return `al salir pregunta «${dice}»`;
  });

  // Al salir, Sol suelta tambien el taller si el ultimo lugar era suyo (depende de quien gano la carrera).
  // Los pasos que lo necesitan lleno lo dejan en 2 de 2 con Iris.
  const llenarCupo = () => {
    psql(`insert into public.community_event_rsvps (event_id, user_id) select id, ${lit(invitada.id)} from public.community_events where id = ${lit(CUPO)} and asistentes_count < 2 on conflict do nothing;`);
    const c = van(CUPO);
    exigir(c.n === 2 && c.filas === 2, `el taller no quedo lleno: ${JSON.stringify(c)}`);
  };

  await paso("Reportar un evento, y otra vez el mismo", I, async () => {
    falta(DE);
    const id = eventoDe(DE, organiza, { titulo: `Feria de libros ${SUF}`, inicia: "now() + interval '8 days'", lugar: "Kiosco" });
    await I.ir(`/comunidades/${DE}/eventos/${id}`);
    const llegar = await I.page.getByRole("link", { name: "Cómo llegar" }).getAttribute("href");
    const porWhatsApp = decodeURIComponent((await I.page.getByRole("link", { name: "WhatsApp" }).first().getAttribute("href", { timeout: 2_000 }).catch(() => "")) ?? "");
    const notas = [];
    for (let i = 0; i < 2; i++) {
      const opcion = I.page.getByRole("menuitem", { name: /^Reportar/ });
      await I.tocarHasta(I.page.getByRole("button", { name: "Reportar evento" }), opcion);
      await opcion.click();
      const hoja = I.page.getByRole("dialog", { name: /^Reportar/ });
      await hoja.getByRole("radio").nth(1).check();
      if (!i) await I.revisar("reportar-evento", { completa: false });
      alDia(I);
      await hoja.getByRole("button", { name: "Enviar reporte" }).click();
      notas.push(await I.aviso(/\S/));
      await hoja.waitFor({ state: "detached" });
    }
    const n = una(`select count(*)::int n from public.reports where reporter_id = ${lit(invitada.id)} and target_type::text = 'community_event'`).n;
    exigir(n === 1, `hay ${n} reportes del evento; ${notas.join(" / ")}`);
    return `${notas.join(" / ")}; «Cómo llegar» va a ${llegar}; por WhatsApp: «${porWhatsApp.replace(/[0-9a-f-]{36}/g, "<id>")}»`;
  });

  await paso("Crear un evento con la respuesta perdida, y volver a tocar: no salen dos", O, async () => {
    falta(DE);
    const titulo = `Posada de la cuadra ${SUF}`;
    await O.ir(`/comunidades/${DE}/administrar`);
    const hoja = O.page.getByRole("dialog", { name: "Crear evento" });
    await O.tocarHasta(seccion(O, "Eventos").getByRole("button", { name: "Crear evento" }), hoja);
    await hoja.getByLabel("Título").fill(titulo);
    await hoja.getByLabel("Fecha de inicio").fill(fechaPuebla(3));
    await hoja.getByLabel("Hora de inicio").fill("19:00");
    await hoja.getByPlaceholder("Busca el lugar del evento").click(); // apagado mientras carga el mapa: click espera, teclear no
    await hoja.getByPlaceholder("Busca el lugar del evento").pressSequentially("parque", { delay: 40 });
    await hoja.getByRole("button", { name: /Parque de prueba/ }).first().click();
    await hoja.getByLabel("Nombre del lugar").fill("Parque de prueba");
    const quitar = await perderRespuesta(O, (cuerpo) => cuerpo.includes(titulo));
    const guardar = hoja.getByRole("button", { name: "Crear evento", exact: true });
    await guardar.click();
    await hoja.getByRole("alert").filter({ hasText: /\S/ }).first().waitFor();
    const uno = limpio(await hoja.getByRole("alert").filter({ hasText: /\S/ }).first().innerText());
    const cuantos = () => una(`select count(*)::int n from public.community_events where community_id = ${lit(DE)} and titulo = ${lit(titulo)}`).n;
    const trasUno = cuantos();
    await O.revisar("evento-sin-respuesta", { completa: false });
    await guardar.click();
    await O.page.waitForTimeout(4_000);
    exigir((await quitar()) === 1, "no se corto ninguna respuesta");
    const [alFinal, avisos] = [cuantos(), una(`select count(*)::int n from public.notifications where user_id = ${lit(invitada.id)} and tipo = 'comunidad_evento' and mensaje like ${lit(`${titulo}%`)}`).n];
    exigir(trasUno === 1 && alFinal === 1, `tras el primer toque la base ya tenia ${trasUno} y la hoja dijo «${uno}»; al tocar otra vez quedan ${alFinal} eventos iguales y a cada quien le llegan ${avisos} avisos`);
    return `«${uno}»; al final ${alFinal}`;
  });

  await paso("Quien no es parte ve un evento lleno", T, async () => {
    falta(CUPO);
    llenarCupo();
    await T.ir(`/comunidades/${DE}/eventos/${CUPO}`);
    await T.revisar("evento-lleno-desde-fuera");
    const texto = limpio(await T.textoVisible(), 420);
    exigir(texto.includes("Cupo lleno (2 lugares)"), `no dice que esta lleno: «${texto}»`);
    const conLugar = eventoDe(DE, organiza, { titulo: `Clase de tejido ${SUF}`, inicia: "now() + interval '7 days'" });
    await T.ir(`/comunidades/${DE}/eventos/${conLugar}`);
    await T.revisar("evento-desde-fuera");
    const caminos = await T.page.locator("main a, main button").evaluateAll((es) => es.map((e) => `${(e.getAttribute("aria-label") || e.textContent || "").replace(/\s+/g, " ").trim()}${e.disabled ? " (apagado)" : ""}`).filter(Boolean));
    await G.ir(`/comunidades/${DE}/eventos/${CUPO}`);
    await G.revisar("evento-lleno-sin-cuenta");
    return `con cuenta: «${texto}»; en uno con lugar puede tocar: ${caminos.join(", ")}; sin cuenta: «${limpio(await G.textoVisible(), 420)}»`;
  });

  await paso("Un evento que ya pasó y otro que está pasando", I, async () => {
    falta(DE);
    const pasado = eventoDe(DE, organiza, { titulo: `Posada pasada ${SUF}`, inicia: "now() - interval '26 hours'", termina: "now() - interval '22 hours'", van: [invitada] });
    const ahora = eventoDe(DE, organiza, { titulo: `Kermés en curso ${SUF}`, inicia: "now() - interval '1 hour'" });
    await I.ir(`/comunidades/${DE}/eventos/${pasado}`);
    await I.page.getByText("Ese evento ya pasó.").waitFor();
    exigir((await asistir(I).count()) + (await quitarse(I).count()) === 0, "todavia deja apuntarse");
    await I.revisar("evento-pasado");
    await I.ir(`/comunidades/${DE}/eventos/${ahora}`);
    await asistir(I).waitFor();
    await I.ir(`/comunidades/${DE}/eventos`);
    const proximos = limpio(await I.page.locator('section[aria-labelledby="eventos-proximos"]').innerText(), 600);
    exigir(!proximos.includes("Posada pasada") && proximos.includes("Kermés en curso"), proximos);
    await I.tocarHasta(I.page.getByRole("button", { name: "Eventos pasados" }), I.page.getByRole("link", { name: /Posada pasada/ }));
    await I.revisar("eventos-pasados");
    return proximos;
  });

  await paso("Cancelan el evento mientras otra persona lo mira y toca «Asistiré»", S, async () => {
    falta(DE);
    const id = eventoDe(DE, organiza, { titulo: `Taller de composta ${SUF}`, inicia: "now() + interval '6 days'" });
    await S.ir(`/comunidades/${DE}/eventos/${id}`);
    await asistir(S).waitFor();
    psql(`update public.community_events set cancelado_at = now() where id = ${lit(id)};`);
    alDia(S);
    await asistir(S).click();
    const dice = await S.aviso(/\S/);
    await S.quieta();
    await S.page.waitForTimeout(1_500);
    await S.revisar("asistir-a-uno-cancelado", { completa: false });
    const queda = limpio(await S.textoVisible(), 260);
    exigir(van(id).filas === 0 && /cancelado/i.test(dice) && (await asistir(S).count()) === 0, `dice «${dice}»; queda «${queda}»`);
    return `«${dice}»; queda «${queda}»`;
  });

  await paso("Dos que organizan cambian el mismo evento a la vez", M, async () => {
    falta(DE);
    const rifa = eventoDe(DE, organiza, { titulo: `Rifa navideña ${SUF}`, inicia: "now() + interval '6 days'", van: [invitada] });
    await Promise.all([O, M].map((t) => t.ir(`/comunidades/${DE}/administrar`)));
    const hoja = (t) => t.page.getByRole("dialog", { name: "Editar evento" });
    for (const t of [O, M]) await t.tocarHasta(t.page.getByRole("button", { name: `Editar Rifa navideña ${SUF}` }), hoja(t));
    await hoja(O).getByLabel("Título").fill(`Rifa con tamales ${SUF}`);
    alDia(O, M);
    await hoja(O).getByRole("button", { name: "Guardar cambios" }).click();
    await O.aviso(/Cambios guardados/);
    await hoja(M).getByLabel("Nombre del lugar").fill("Patio de la escuela");
    await hoja(M).getByRole("button", { name: "Guardar cambios" }).click();
    const motivo = limpio(await hoja(M).getByRole("alert").first().innerText());
    await M.revisar("evento-que-cambio-otra-persona", { completa: false });
    const sinPisar = una(`select titulo, lugar_nombre from public.community_events where id = ${lit(rifa)}`);
    exigir(sinPisar.titulo.startsWith("Rifa con tamales") && sinPisar.lugar_nombre === "Parque de prueba", JSON.stringify(sinPisar));
    await hoja(M).getByRole("button", { name: "Ver los cambios" }).click();
    await hoja(M).getByRole("button", { name: "Usar lo que yo escribí" }).waitFor();
    exigir((await hoja(M).getByLabel("Título").inputValue()).startsWith("Rifa con tamales"), "no ensena lo que guardo la otra");
    await M.revisar("evento-con-lo-de-la-otra", { completa: false });
    await hoja(M).getByLabel("Nombre del lugar").fill("Patio de la escuela");
    await hoja(M).getByRole("button", { name: "Guardar cambios" }).click();
    await M.aviso(/Cambios guardados/);
    const final = una(`select titulo, lugar_nombre from public.community_events where id = ${lit(rifa)}`);
    exigir(final.titulo.startsWith("Rifa con tamales") && final.lugar_nombre === "Patio de la escuela", JSON.stringify(final));
    return `«${motivo}»; al final: ${JSON.stringify(final)}`;
  });

  await paso("Bajar el cupo por debajo de quienes ya van, y editar uno que otra persona canceló", O, async () => {
    falta(CUPO);
    llenarCupo();
    await Promise.all([O, M].map((t) => t.ir(`/comunidades/${DE}/administrar`)));
    const hoja = (t) => t.page.getByRole("dialog", { name: "Editar evento" });
    const boton = (t) => t.page.getByRole("button", { name: `Editar Taller con cupo ${SUF}` });
    await O.tocarHasta(boton(O), hoja(O));
    await hoja(O).getByLabel("Cupo (opcional)").fill("1");
    await hoja(O).getByRole("button", { name: "Guardar cambios" }).click();
    const cupo = limpio(await hoja(O).getByRole("alert").first().innerText());
    exigir(una(`select cupo from public.community_events where id = ${lit(CUPO)}`).cupo === 2, "bajo el cupo");
    exigir(cupo === "Ya van 2 personas: el cupo no puede ser menor.", `al bajar el cupo dice «${cupo}»`);
    await O.page.keyboard.press("Escape");
    await hoja(O).waitFor({ state: "detached" });
    await M.tocarHasta(boton(M), hoja(M));
    const pregunta = O.page.getByRole("dialog").filter({ hasText: "Avisaremos a quienes marcaron" });
    await O.tocarHasta(O.page.getByRole("button", { name: `Cancelar Taller con cupo ${SUF}` }), pregunta);
    alDia(O);
    await pregunta.getByRole("button", { name: "Cancelar evento" }).click();
    await O.aviso(/Evento cancelado/);
    await hoja(M).getByLabel("Título").fill(`Taller cambiado ${SUF}`);
    await hoja(M).getByRole("button", { name: "Guardar cambios" }).click();
    const cancelado = limpio(await hoja(M).getByRole("alert").first().innerText());
    await M.revisar("editar-un-evento-cancelado", { completa: false });
    const queda = una(`select titulo, cancelado_at is not null as cancelado from public.community_events where id = ${lit(CUPO)}`);
    exigir(queda.cancelado && queda.titulo.startsWith("Taller con cupo"), JSON.stringify(queda));
    exigir(cancelado === "Ese evento está cancelado.", `al editar el cancelado dice «${cancelado}»`);
    return `cupo: «${cupo}»; cancelado: «${cancelado}»`;
  });

  // ─── Recordatorios ────────────────────────────────────────────────────────────
  const recordar = () => Number(ultimaLinea(psql("select public.recordar_eventos_de_comunidad();")));
  const recordatorios = (persona) =>
    filas(`select titulo, mensaje, data->>'event_id' evento from public.notifications where user_id = ${lit(persona.id)} and tipo = 'comunidad_evento_recordatorio' order by created_at, titulo`);
  let HOY = "";
  let MANANA = "";
  await paso("Recordatorios: el de hoy y el de mañana, una sola vez a quien va", I, async () => {
    falta(DE);
    HOY = eventoDe(DE, organiza, { titulo: `Junta de hoy ${SUF}`, inicia: "now() + interval '50 minutes'", lugar: "Casa de Ana", van: [invitada, modera] });
    MANANA = eventoDe(DE, organiza, { titulo: `Paseo de mañana ${SUF}`, inicia: "now() + interval '24 hours'", lugar: "Los Fuertes", van: [invitada, solicita] });
    const hora = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Mexico_City", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    const uno = recordar();
    const dos = recordar();
    const [iris, mila, sol, vera] = [invitada, modera, solicita, vetada].map((p) => recordatorios(p));
    const deDia = hora >= 9 && hora < 21;
    exigir(uno === (deDia ? 2 : 1) && dos === 0, `la primera vez mando ${uno}, la segunda ${dos} (son las ${hora} en Puebla)`);
    exigir(iris.length === (deDia ? 2 : 1) && mila.length === 1 && sol.length === (deDia ? 1 : 0) && vera.length === 0, `Iris ${iris.length}, Mila ${mila.length}, Sol ${sol.length}, Vera ${vera.length}`);
    return iris.map((a) => `«${a.titulo}: ${a.mensaje}»`).join(" ");
  });

  await paso("El recordatorio se ve en Notificaciones y lleva a su evento", I, async () => {
    falta(HOY, MANANA);
    const suyos = recordatorios(invitada);
    exigir(suyos.length, "no hay recordatorios");
    const notas = [];
    for (const r of suyos) {
      await I.ir("/notificaciones");
      const fila = I.page.getByRole("button").filter({ hasText: r.titulo }).first();
      await fila.waitFor();
      if (!notas.length) await I.revisar("recordatorios-en-notificaciones", { completa: false });
      notas.push(limpio(await fila.innerText(), 160));
      await fila.click();
      await I.page.waitForURL(new RegExp(`/eventos/${r.evento}`));
      await I.page.getByRole("heading", { name: r.titulo.replace("Recordatorio: ", "") }).waitFor();
      await quitarse(I).waitFor();
    }
    await I.revisar("evento-desde-el-recordatorio");
    return notas.map((n) => `«${n}»`).join(" ");
  });

  await paso("Recordatorios: si cambia la hora se repite una vez; cancelado o fuera de la comunidad, no", O, async () => {
    falta(HOY);
    psql(`update public.community_events set inicia_at = inicia_at + interval '20 minutes' where id = ${lit(HOY)};`);
    const cambio = [recordar(), recordar()];
    const nuevos = recordatorios(invitada).filter((r) => r.evento === HOY);
    const otro = eventoDe(DE, organiza, { titulo: `Cancelado ${SUF}`, inicia: "now() + interval '55 minutes'", van: [invitada] });
    psql(`update public.community_events set cancelado_at = now() where id = ${lit(otro)};`);
    const solo = eventoDe(DE, organiza, { titulo: `Se fue ${SUF}`, inicia: "now() + interval '57 minutes'", van: [vetada] });
    psql(`update public.community_members set left_at = now() where community_id = ${lit(DE)} and user_id = ${lit(vetada.id)};`);
    const nadie = recordar();
    meter(DE, vetada);
    exigir(cambio[0] === 1 && cambio[1] === 0 && nuevos.length === 2, `al cambiar la hora: ${cambio}; avisos de Iris para ese evento: ${nuevos.length}`);
    exigir(nadie === 0 && van(solo).n === 0, `cancelado y sin la persona: ${nadie}; siguen apuntadas ${van(solo).n}`);
    return `«${nuevos[1].mensaje}»`;
  });

  await paso("Una junta por videollamada, con el enlace como lugar y sin hora de fin, se lee en todas partes", I, async () => {
    falta(DE);
    const lugar = "https://us02web.zoom.us/j/84512345678?pwd=QWxndW5hQ2xhdmVMYXJnYVBhcmFMYUp1bnRh";
    const id = eventoDe(DE, organiza, { titulo: `Junta por videollamada ${SUF}`, inicia: "now() + interval '45 minutes'", lugar, van: [invitada] });
    recordar();
    exigir(recordatorios(invitada).some((r) => r.evento === id), "no le llego el recordatorio");
    const malos = [];
    const rutas = { lista: `/comunidades/${DE}/eventos`, avisos: "/notificaciones", evento: `/comunidades/${DE}/eventos/${id}` };
    for (const [nombre, ruta] of Object.entries(rutas)) {
      await I.ir(ruta);
      await I.page.getByText(new RegExp(`Junta por videollamada ${SUF}`)).first().waitFor();
      await I.revisar(`videollamada-${nombre}`, { completa: false });
      malos.push(...(await cortados(I)).map((x) => `${nombre}: ${x}`));
    }
    const enlaces = await I.page.locator('a[href^="https://us02web.zoom.us"]').count();
    const horario = /\d\d\/\d\d\/\d{4}, [^ ]+ .\.m\.( – [^ ]+ .\.m\.)?/.exec(await I.textoVisible())?.[0];
    const ics = await (await I.page.request.get(`${BASE}/comunidades/${DE}/eventos/${id}/calendario`)).text();
    const llegar = decodeURIComponent((await I.page.getByRole("link", { name: "Cómo llegar" }).getAttribute("href", { timeout: 2_000 }).catch(() => "")) ?? "");
    const nota = `${horario}; ${/DTSTART.*/.exec(ics)?.[0].trim()} ${/DTEND.*/.exec(ics)?.[0].trim()}; el enlace ${enlaces ? "se puede tocar" : "se ve como texto, no se puede tocar"}; «Cómo llegar» va a ${llegar || "ningún lado"}`;
    exigir(malos.length === 0, `${malos.join(" | ")} (${nota})`);
    return nota;
  });

  // ─── Fotos pesadas, foto de la comunidad y directorio ─────────────────────────
  await paso("Una foto de 6 MB, como las que toman muchos teléfonos, entra", I, async () => {
    falta(DE);
    const foto = FOTO([10, 90, 160]);
    const pesada = { ...foto, buffer: Buffer.concat([foto.buffer, Buffer.alloc(6 * 1024 * 1024)]) };
    await I.ir(`/comunidades/${DE}`);
    const { muro } = redactor(I);
    await muro.locator('input[type="file"]').first().setInputFiles(pesada);
    await I.page.waitForTimeout(1_500);
    const enPost = (await muro.getByAltText("Imagen 1 por publicar").count()) ? "entra" : limpio((await muro.locator("p").allInnerTexts()).find((x) => /MB|añadieron/.test(x)) ?? "no entra y no dice nada");
    await O.ir(`/comunidades/${DE}/administrar`);
    const parte = seccion(O, "Categoría y foto");
    alDia(O);
    await parte.locator('input[type="file"]').setInputFiles(pesada);
    await O.page.waitForTimeout(1_500);
    const recorta = await O.page.getByRole("button", { name: "Recortar y usar" }).count();
    const enComunidad = recorta ? "entra" : O.avisos.slice(O.leidos).join(" ") || "no entra y no dice nada";
    if (recorta) await O.page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
    const hoja = O.page.getByRole("dialog", { name: "Crear evento" });
    await O.tocarHasta(seccion(O, "Eventos").getByRole("button", { name: "Crear evento" }), hoja);
    alDia(O);
    await hoja.locator('input[type="file"]').setInputFiles(pesada);
    await O.page.waitForTimeout(1_500);
    const enEvento = (await hoja.getByAltText("Foto del evento").count()) ? "entra" : O.avisos.slice(O.leidos).join(" ") || "no entra y no dice nada";
    await O.page.keyboard.press("Escape");
    exigir([enPost, enComunidad, enEvento].every((x) => x === "entra"), `publicación: «${enPost}»; foto de la comunidad: «${enComunidad}»; evento: «${enEvento}»`);
  });

  await paso("Foto de la comunidad: se recorta, se ve adentro y en la invitación, y se quita", O, async () => {
    falta(DE);
    await O.ir(`/comunidades/${DE}/administrar`);
    const parte = seccion(O, "Categoría y foto");
    const guardar = parte.getByRole("button", { name: "Guardar categoría y foto" });
    await parte.locator('input[type="file"]').setInputFiles(FOTO([30, 140, 90]));
    const usar = O.page.getByRole("button", { name: "Recortar y usar" });
    await usar.waitFor();
    await O.page.waitForTimeout(900);
    await O.revisar("recortar-foto-de-comunidad", { completa: false });
    await usar.click();
    await usar.waitFor({ state: "detached" });
    alDia(O);
    await guardar.click();
    const pone = await O.aviso(/\S/);
    const seVe = (t) =>
      t.page.waitForFunction((alt) => [...document.images].some((i) => i.alt === alt && i.naturalWidth > 0), `Foto de ${MURO}`, { timeout: 12_000 }).then(() => true, () => false);
    await I.ir(`/comunidades/${DE}`);
    const adentro = await seVe(I);
    await I.revisar("comunidad-con-foto");
    await G.ir(enlaceDe(DE));
    const enInvitacion = await seVe(G);
    await G.revisar("invitacion-con-foto");
    await I.ir("/?feed=comunidades&tab=mias");
    const enLista = await seVe(I);
    await O.ir(`/comunidades/${DE}/administrar`);
    await parte.getByRole("checkbox", { name: "Eliminar foto actual" }).check();
    alDia(O);
    await guardar.click();
    const quita = await O.aviso(/\S/);
    await I.ir(`/comunidades/${DE}`);
    const sigue = await I.page.getByAltText(`Foto de ${MURO}`).count();
    exigir(adentro && enInvitacion && enLista && sigue === 0, `adentro ${adentro}, invitacion ${enInvitacion}, lista ${enLista}; tras quitarla sigue: ${sigue}`);
    return `${pone} / ${quita}`;
  });

  await paso("Directorio: aparece la tienda, los demás la abren y al salir de la comunidad se quita", V, async () => {
    falta(DE);
    const TIENDA = `Tortas Vera ${SUF}`;
    hacerVendedora(vetada, { negocio: TIENDA });
    publicacionDe(vetada, { titulo: `Torta de milanesa ${SUF}`, precio: 75 });
    await I.ir(`/comunidades/${DE}/comercios`);
    await I.revisar("directorio-vacio");
    const vacio = limpio(await I.textoVisible(), 300);
    await V.ir(`/comunidades/${DE}`);
    await V.page.getByRole("link", { name: /^Comercios/ }).click();
    await V.page.waitForURL(/\/comercios$/);
    const llave = V.page.getByRole("switch", { name: /Aparecer en el directorio/ });
    await llave.waitFor();
    alDia(V);
    await llave.click();
    const si = await V.aviso(/ya aparece/);
    await tarjetaDe(V, TIENDA).first().waitFor();
    await V.revisar("directorio-con-tienda");
    await I.ir(`/comunidades/${DE}/comercios`);
    const ficha = tarjetaDe(I, TIENDA).first();
    await ficha.waitFor();
    const dice = limpio(await ficha.innerText());
    await ficha.getByRole("link").first().click();
    await I.page.waitForURL(new RegExp(`/vendedor/${vetada.id}`));
    await I.page.goBack();
    await ficha.waitFor();
    await ficha.getByRole("link").nth(1).click();
    await I.page.getByRole("heading", { name: `Torta de milanesa ${SUF}` }).first().waitFor();
    await T.ir(`/comunidades/${DE}/comercios`);
    await T.revisar("directorio-desde-fuera");
    const fuera = limpio(await T.textoVisible(), 200);
    exigir(!fuera.includes(TIENDA), "quien no es parte ve las tiendas");
    await V.ir(`/comunidades/${DE}`);
    const pregunta = V.page.getByRole("dialog").filter({ hasText: "Dejarás de ver el muro" });
    await V.tocarHasta(V.page.getByRole("button", { name: `Salir de ${MURO}` }), pregunta);
    await pregunta.getByRole("button", { name: "Salir", exact: true }).click();
    await V.aviso(/Saliste de/);
    await I.ir(`/comunidades/${DE}/comercios`);
    const quedan = await tarjetaDe(I, TIENDA).count();
    meter(DE, vetada);
    exigir(quedan === 0, "al salir de la comunidad su tienda sigue en el directorio");
    return `vacio: «${vacio}»; ${si}; la ficha: «${dice}»; desde fuera: «${fuera}»`;
  });

  // ─── Lo principal en una computadora de 1280x800 ──────────────────────────────
  const PC = `Privada San Ángel ${SUF}`;
  const JUNTA = "Reunión el domingo a las 11, traigan silla";
  let EP = "";
  let ENLACE_PC = "";
  await paso("Personas con nombre muy largo: muro, hilo, evento, integrantes, administrar e invitación", I, async () => {
    const CON_ESPACIOS = "María de los Ángeles Guadalupe Hernández Villavicencio López";
    const SEGUIDO = "Mariadelosangelesguadalupehernandezvillavicenciolopeztorres";
    const [larga, seguida, pide] = sembrarPersonas(`larga-${SUF.toLowerCase()}-`, 3).map((id) => ({ id }));
    psql(`update public.profiles set nombre = ${lit(CON_ESPACIOS)} where id = ${lit(larga.id)};
      update public.profiles set nombre = ${lit(SEGUIDO)} where id in (${lit(seguida.id)}, ${lit(pide.id)});`);
    const id = comunidadDe(seguida, `Nombres Largos ${SUF}`, { grados: [0.02, -0.01] });
    const antes = CORTADOS.length;
    try {
      meter(id, invitada, { rol: "moderator" });
      meter(id, larga);
      publicarPorSql(id, [{ autor: seguida, texto: "Buenas tardes, vecinas" }, { autor: larga, texto: "¿A qué hora pasa la basura?" }]);
      const madre = idDePost(id, "Buenas tardes, vecinas");
      psql(`insert into public.community_posts (community_id, parent_post_id, author_id, cuerpo) values (${lit(id)}, ${lit(madre)}, ${lit(seguida.id)}, 'Aquí andamos'), (${lit(id)}, ${lit(madre)}, ${lit(larga.id)}, 'Igualmente');
        update public.communities set es_privada = true where id = ${lit(id)};
        insert into public.community_join_requests (community_id, user_id, status) values (${lit(id)}, ${lit(pide.id)}, 'pendiente');`);
      const evento = eventoDe(id, seguida, { titulo: `Rosca de Reyes ${SUF}`, inicia: "now() + interval '9 days'", van: [seguida, larga] });
      const visitas = { muro: `/comunidades/${id}`, hilo: `/comunidades/${id}/publicacion/${madre}`, evento: `/comunidades/${id}/eventos/${evento}`, administrar: `/comunidades/${id}/administrar`, unificado: "/?feed=comunidades" };
      for (const [nombre, ruta] of Object.entries(visitas)) {
        await I.ir(ruta);
        await I.revisar(`nombre-de-persona-largo-${nombre}`);
      }
      await I.ir(`/comunidades/${id}/administrar`);
      const van = I.page.getByRole("dialog", { name: "Asistentes" });
      await I.tocarHasta(I.page.getByRole("button", { name: `Asistentes de Rosca de Reyes ${SUF}` }), van);
      await van.getByText("María de los Ángeles").first().waitFor();
      await I.revisar("nombre-de-persona-largo-asistentes", { completa: false });
      await I.ir(`/comunidades/${id}`);
      const dentro = I.page.getByRole("dialog", { name: `Integrantes de Nombres Largos ${SUF}` });
      await I.tocarHasta(I.page.getByRole("button", { name: /^Integrantes/ }).first(), dentro);
      await dentro.getByText("María de los Ángeles").first().waitFor();
      await I.revisar("nombre-de-persona-largo-integrantes", { completa: false });
      await G.ir(enlaceDe(id));
      await G.revisar("nombre-de-persona-largo-invitacion");
      exigir(CORTADOS.length === antes, CORTADOS.slice(antes).join(" ;; "));
    } finally {
      psql(`update public.communities set archived_at = now() where id = ${lit(id)};`);
    }
  });

  await paso("En computadora: fundar y publicar con foto", E, async () => {
    await E.ir("/?feed=comunidades&tab=mias");
    await E.revisar("escritorio-mis-comunidades");
    const hoja = E.page.getByRole("dialog", { name: "Fundar comunidad" });
    await E.tocarHasta(E.page.locator('button[aria-label="Fundar comunidad"]').first(), hoja);
    await hoja.locator("#fundar-nombre").fill(PC);
    await hoja.locator("#fundar-categoria").selectOption({ index: 3 });
    await E.revisar("escritorio-fundar", { completa: false });
    await hoja.getByRole("button", { name: "Fundar comunidad", exact: true }).click();
    await E.page.waitForURL(/\/comunidades\/[0-9a-f-]{36}/, { timeout: 45_000 });
    EP = /\/comunidades\/([0-9a-f-]{36})/.exec(E.page.url())[1];
    const muro = E.page.locator('section[aria-label="Muro"]');
    await muro.getByRole("textbox", { name: `Comparte algo con ${PC}` }).fill(JUNTA);
    await muro.locator('input[type="file"]').first().setInputFiles(FOTO([150, 120, 60]));
    await muro.getByAltText("Imagen 1 por publicar").waitFor();
    await muro.getByRole("button", { name: "Publicar", exact: true }).click();
    const tarjeta = tarjetaDe(E, JUNTA).first();
    await tarjeta.waitFor({ timeout: 45_000 });
    await E.page.waitForFunction(() => [...document.images].some((i) => /^Imagen 1/.test(i.alt) && i.naturalWidth > 0));
    await E.revisar("escritorio-comunidad");
    await verEnRegistro(E, "la comunidad en computadora", "body", 3_000);
    await tarjeta.getByRole("button", { name: /^Ver Imagen 1/ }).click();
    const grande = E.page.getByRole("dialog", { name: "Imagen ampliada" });
    await grande.waitFor();
    await E.revisar("escritorio-foto-ampliada", { completa: false });
    await E.page.keyboard.press("Escape");
    await grande.waitFor({ state: "detached" });
  });

  await paso("En computadora: un evento que acaba antes de empezar no pasa; el de dos días sí", E, async () => {
    falta(EP);
    await E.ir(`/comunidades/${EP}/administrar`);
    await E.revisar("escritorio-administrar");
    const hoja = E.page.getByRole("dialog", { name: "Crear evento" });
    const guardar = hoja.getByRole("button", { name: "Crear evento", exact: true });
    await E.tocarHasta(seccion(E, "Eventos").getByRole("button", { name: "Crear evento" }), hoja);
    await hoja.getByLabel("Título").fill(`Torneo de dos días ${SUF}`);
    await hoja.getByLabel("Fecha de inicio").fill(fechaPuebla(3));
    await hoja.getByLabel("Hora de inicio").fill("18:00");
    await hoja.getByRole("button", { name: "Agregar hora de fin" }).click();
    await hoja.getByLabel("Hora de fin").fill("14:00");
    const finPuesto = await hoja.getByLabel("Fecha de fin").inputValue();
    await hoja.getByPlaceholder("Busca el lugar del evento").click(); // apagado mientras carga el mapa: click espera, teclear no
    await hoja.getByPlaceholder("Busca el lugar del evento").pressSequentially("parque", { delay: 40 });
    await hoja.getByRole("button", { name: /Parque de prueba/ }).first().click();
    await hoja.getByLabel("Nombre del lugar").fill("Parque de prueba");
    await guardar.click();
    const antes = limpio(await hoja.getByRole("alert").first().innerText());
    await hoja.getByLabel("Fecha de fin").fill(fechaPuebla(4));
    await hoja.getByLabel("Cupo (opcional)").fill("0");
    await guardar.click();
    await E.page.waitForTimeout(800);
    const conCero = limpio((await hoja.getByRole("alert").allInnerTexts()).join(" "));
    await hoja.getByLabel("Cupo (opcional)").fill("");
    await E.revisar("escritorio-crear-evento", { completa: false });
    alDia(E);
    await guardar.click();
    await E.aviso(/Evento creado/);
    await hoja.waitFor({ state: "detached" });
    const hechos = filas(`select id, inicia_at, termina_at from public.community_events where community_id = ${lit(EP)}`);
    exigir(hechos.length === 1, `en la base hay ${hechos.length}`);
    await E.ir(`/comunidades/${EP}/eventos/${hechos[0].id}`);
    await E.revisar("escritorio-evento-de-dos-dias");
    const texto = await E.textoVisible();
    const horario = /\d\d\/\d\d\/\d{4}, 6:00.{0,40}\d\d\/\d\d\/\d{4}, 2:00.{0,6}/.exec(texto)?.[0];
    exigir(horario, `no dice los dos dias: «${texto.slice(0, 300)}»`);
    const ics = await (await E.page.request.get(await E.page.locator(`a[data-interaccion-control="calendario_evento"][href*="/"]`).evaluateAll((as, base) => as.map((a) => a.href).find((h) => h.startsWith(base)), BASE))).text();
    return `fecha de fin puesta sola ${finPuesto}; al reves: «${antes}»; cupo 0: «${conCero}»; dice «${horario}»; ${/DTSTART.*/.exec(ics)?.[0].trim()} ${/DTEND.*/.exec(ics)?.[0].trim()}`;
  });

  await paso("En computadora se invita; por el teléfono se entra y se comenta, y se ve en la computadora", I, async () => {
    falta(EP);
    await E.ir(`/comunidades/${EP}/administrar`);
    const parte = seccion(E, "Invitar");
    alDia(E);
    await parte.getByRole("button", { name: "Crear enlace" }).click();
    await E.aviso(/Enlace creado/);
    await parte.locator("li").first().getByRole("button", { name: "QR", exact: true }).click();
    await parte.getByAltText("Código QR de la invitación").waitFor();
    await E.revisar("escritorio-invitar");
    ENLACE_PC = `${BASE}/comunidades/unirse/${una(`select token from public.community_invites where community_id = ${lit(EP)}`).token}`;
    await I.ir(ENLACE_PC);
    await I.page.getByRole("button", { name: "Unirme" }).click();
    await I.page.waitForURL(new RegExp(`/comunidades/${EP}$`), { timeout: 45_000 });
    await tarjetaDe(I, JUNTA).first().getByRole("link", { name: /^Comentar/ }).click();
    await I.page.waitForURL(/\/publicacion\//);
    await I.page.getByRole("textbox", { name: "Escribe un comentario" }).fill("Ahí nos vemos, llevo café ☕");
    await I.page.getByRole("button", { name: "Comentar", exact: true }).click();
    await I.page.locator('section[aria-label="Comentarios"] li').first().waitFor();
    await I.page.waitForTimeout(800);
    await E.ir("/notificaciones");
    await E.revisar("escritorio-notificaciones");
    const aviso = avisosDe(dana).find((a) => a.tipo === "comunidad_comentario");
    exigir(aviso, "no llego el aviso del comentario");
    await E.page.getByRole("button").filter({ hasText: aviso.mensaje }).first().click();
    await E.page.waitForURL(/\/publicacion\//);
    await E.page.getByText("Ahí nos vemos, llevo café ☕").waitFor();
    await E.revisar("escritorio-hilo");
    await E.page.getByRole("textbox", { name: "Escribe un comentario" }).click();
    await E.page.keyboard.type("Perfecto, gracias");
    await E.page.keyboard.press("Enter");
    await E.page.locator('section[aria-label="Comentarios"] li').filter({ hasText: "Perfecto, gracias" }).waitFor();
    await E.page.waitForTimeout(800);
    const leLlego = avisosDe(invitada).some((a) => a.tipo === "comunidad_comentario");
    return `«${aviso.mensaje}»; a Iris, que comentó, ${leLlego ? "sí" : "no"} le avisan de la respuesta`;
  });

  await paso("En computadora: integrantes, asistentes, buscar y sacar a alguien", E, async () => {
    falta(EP);
    await E.ir(`/comunidades/${EP}`);
    const integrantes = E.page.getByRole("dialog", { name: `Integrantes de ${PC}` });
    await E.tocarHasta(E.page.getByRole("button", { name: /^Integrantes/ }), integrantes);
    await E.revisar("escritorio-integrantes", { completa: false });
    const lista = limpio(await integrantes.innerText(), 260);
    await E.page.keyboard.press("Escape");
    await E.ir(`/comunidades/${EP}/administrar`);
    const pregunta = E.page.getByRole("dialog").filter({ hasText: /Sacar a Iris/ });
    await E.tocarHasta(E.page.getByRole("button", { name: /^Sacar a Iris/ }), pregunta);
    await E.revisar("escritorio-sacar", { completa: false });
    const pregunto = limpio(await pregunta.innerText(), 260);
    const vetar = pregunta.getByRole("checkbox");
    const yaVenia = await vetar.isChecked();
    await vetar.uncheck();
    alDia(E);
    await pregunta.getByRole("button", { name: "Sacar", exact: true }).click();
    const aviso = await E.aviso(/\S/);
    await I.ir(`/comunidades/${EP}`);
    const queda = limpio(await I.textoVisible(), 200);
    exigir(!dentroDe(EP, invitada), "sigue dentro");
    await I.page.getByRole("button", { name: "Únete", exact: true }).click();
    await I.page.waitForTimeout(2_000);
    exigir(dentroDe(EP, invitada), `sacada sin veto, en una publica, no puede volver a entrar: ${I.avisos.slice(-1)[0]}`);
    return `«${lista}»; «${pregunto}», con vetar ${yaVenia ? "ya marcado" : "sin marcar"}; ${aviso}; ella ve: «${queda}»`;
  });

  await paso("En computadora: muro, descubrir, eventos, directorio e invitación no se cortan, y se asiste con el ratón", E, async () => {
    falta(DE, MANANA, BETA);
    meter(DE, dana);
    const malos = [];
    const rutas = { muro: "/?feed=comunidades", descubrir: "/?feed=comunidades&tab=descubrir", largo: `/comunidades/${DE}`, "hilo-largo": `/comunidades/${DE}/publicacion/${postDe(60)}`, eventos: `/comunidades/${DE}/eventos`, comercios: `/comunidades/${DE}/comercios`, invitacion: enlaceDe(BETA), "cabecera-con-enlace": `/comunidades/${BETA}`, evento: `/comunidades/${DE}/eventos/${MANANA}` };
    let columna = "";
    for (const [nombre, ruta] of Object.entries(rutas)) {
      await E.ir(ruta);
      await E.revisar(`escritorio-${nombre}`);
      malos.push(...(await cortados(E)).map((x) => `${nombre}: ${x}`));
      if (nombre === "cabecera-con-enlace") {
        columna = await E.page.getByText(/^Avisos y apoyo entre vecinas/).first().evaluate((p) => {
          const r = document.createRange();
          r.selectNodeContents(p);
          return `el enlace de la descripción llega a ${Math.round(r.getBoundingClientRect().right)} y su columna acaba en ${Math.round(p.getBoundingClientRect().right)}`;
        });
      }
    }
    await asistir(E).click();
    await quitarse(E).waitFor();
    exigir(malos.length === 0, malos.join(" | "));
    return columna;
  });

  // ─── Con prisa: guardar algo, regresar, ir a otra parte y volver ──────────────
  for (const [t, persona, donde] of [[R, rosa, ""], [E, dana, "En computadora, "]]) {
    await paso(`${donde}con prisa: Descubrir, unirse, atrás, Chat, Inicio y otra vez Comunidades: abre`, t, async () => {
      const nombre = `Paso Rápido ${t.ancho} ${SUF}`;
      const id = comunidadDe(organiza, nombre);
      const laTarjeta = aLaVista(t.page.getByRole("link", { name: `Ver ${nombre}`, exact: true }));
      try {
        await t.ir("/?feed=comunidades");
        const dichos = [await tardaEnSalir(t, "Descubrir", segmento(t, "Descubrir", { exact: true }), laTarjeta)];
        await laTarjeta.click();
        await t.page.waitForURL((u) => u.pathname === `/comunidades/${id}`);
        alDia(t);
        await t.page.getByRole("button", { name: "Únete", exact: true }).click();
        await t.aviso(/Ya eres parte de/);
        exigir(dentroDe(id, persona), "no quedo dentro");
        await t.quieta();
        dichos.push(await regresarConPrisa(t, {
          alRegresar: aLaVista(t.page.getByText(/^Se muestran las|^Ya estás en todas las comunidades cercanas/)),
          arriba: "Comunidades",
          alVolver: segmento(t, "Muro", { exact: true, checked: true }),
        }));
        dichos.push(await tardaEnSalir(t, "Mis comunidades", segmento(t, /^Mis comunidades/), laTarjeta));
        return dichos.join(", ");
      } finally {
        psql(`update public.communities set archived_at = now() where id = ${lit(id)};`);
      }
    });

    await paso(`${donde}con prisa: Mis solicitudes, cerrar una, atrás, Chat, Inicio y otra vez Solicitudes: abre`, t, async () => {
      const id = solicitudDe(persona, `Busco un estante ${t.ancho} ${SUF}`);
      const laFila = aLaVista(t.page.locator(`section[aria-label="Mis solicitudes"] a[href^="/solicitudes/${id}"]`));
      try {
        await t.ir("/?feed=solicitudes");
        const dichos = [await tardaEnSalir(t, "Mis solicitudes", segmento(t, "Mis solicitudes", { exact: true }), laFila)];
        await laFila.click();
        await t.page.waitForURL((u) => u.pathname === `/solicitudes/${id}`);
        await t.page.getByRole("button", { name: "Cerrar solicitud", exact: true }).click();
        alDia(t);
        await t.page.getByRole("dialog").filter({ hasText: "¿Cerrar tu solicitud?" }).getByRole("button", { name: "Cerrar solicitud", exact: true }).click();
        await t.aviso(/Solicitud cerrada/);
        const { status } = una(`select status from public.purchase_requests where id = ${lit(id)}`);
        exigir(status === "closed", `en la base quedo «${status}»`);
        await t.quieta();
        dichos.push(await regresarConPrisa(t, { alRegresar: laFila, arriba: "Solicitudes", alVolver: segmento(t, "Cerca de ti", { exact: true, checked: true }) }));
        return dichos.join(", ");
      } finally {
        psql(`delete from public.purchase_requests where id = ${lit(id)};`);
      }
    });

    await paso(`${donde}con prisa: una categoría de Solicitudes, ofrecer, atrás, Chat, Inicio y otra vez Solicitudes: abre`, t, async () => {
      const id = solicitudDe(organiza, `Busco una repisa ${t.ancho} ${SUF}`);
      const laTarjeta = aLaVista(t.page.locator(`a[data-request-card="${id}"]`));
      const enLaCategoria = aLaVista(t.page.getByRole("button", { name: "Volver a las categorías" }));
      try {
        await t.ir("/?feed=solicitudes");
        // Ir y venir entre las dos vistas cambia la direccion sin cargar nada.
        await segmento(t, "Mis solicitudes", { exact: true }).click();
        await t.page.waitForURL((u) => u.searchParams.get("tab") === "mias");
        await segmento(t, "Cerca de ti", { exact: true }).click();
        await t.page.waitForURL((u) => !u.searchParams.has("tab"));
        const dichos = [await tardaEnSalir(t, "la categoría", t.page.locator('section[data-request-row="hogar"]').getByRole("button", { name: /^Ver más/ }), enLaCategoria)];
        await laTarjeta.click();
        await t.page.waitForURL((u) => u.pathname === `/solicitudes/${id}`);
        await t.page.locator('[data-interaccion-control="abrir_oferta"]').click();
        await t.page.getByPlaceholder("Describe tu oferta...").fill("Tengo una de madera, casi nueva");
        alDia(t);
        await t.page.locator('[data-interaccion-control="enviar_oferta"]').click();
        await t.aviso(/Oferta enviada/);
        const { n } = una(`select count(*)::int n from public.request_responses where request_id = ${lit(id)} and seller_id = ${lit(persona.id)}`);
        exigir(n === 1, `en la base hay ${n} ofertas suyas`);
        await t.quieta();
        dichos.push(await regresarConPrisa(t, { alRegresar: enLaCategoria, arriba: "Solicitudes", alVolver: laTarjeta }));
        return dichos.join(", ");
      } finally {
        psql(`delete from public.purchase_requests where id = ${lit(id)};`);
      }
    });
  }

  // ─── De noche ─────────────────────────────────────────────────────────────────
  await paso("En modo oscuro se lee: comunidades, muro, hilo, evento, invitación y avisos", N8, async () => {
    falta(DE);
    const evento = eventoDe(DE, organiza, { titulo: `Noche de estrellas ${SUF}`, inicia: "now() + interval '8 days'", cupo: 30 });
    const malos = [];
    const rutas = { descubrir: "/?feed=comunidades&tab=descubrir", mias: "/?feed=comunidades&tab=mias", muro: `/comunidades/${DE}`, hilo: `/comunidades/${DE}/publicacion/${postDe(60)}`, eventos: `/comunidades/${DE}/eventos`, evento: `/comunidades/${DE}/eventos/${evento}`, directorio: `/comunidades/${DE}/comercios`, invitacion: enlaceDe(DE), avisos: "/notificaciones" };
    for (const [nombre, ruta] of Object.entries(rutas)) {
      await N8.ir(ruta);
      await N8.revisar(`oscuro-${nombre}`);
      const flojos = (await pocoContraste(N8, 2.5)).filter((x) => !/^«Inicio»/.test(x));
      if (flojos.length) console.log(`   CONTRASTE ${nombre}: ${flojos.join(" | ")}`);
      malos.push(...flojos.map((x) => `${nombre}: ${x}`));
    }
    const oscuro = await N8.page.evaluate(() => document.documentElement.classList.contains("dark"));
    exigir(oscuro, "la app no paso a modo oscuro");
    exigir(malos.length === 0, [...new Set(malos)].join(" | "));
  });

  // ─── Encontrar una comunidad ──────────────────────────────────────────────────
  await paso("La letra chica se lee: la insignia «Nuevo» y la hora de los comentarios", I, async () => {
    falta(DE);
    const medir = async (t) => {
      await t.ir(`/comunidades/${DE}`);
      const tarjeta = tarjetaDe(t, cartel(60)).first();
      await tarjeta.waitFor();
      const insignia = await pintado(t, tarjeta.getByText("Nuevo", { exact: true }).first());
      await t.ir(`/comunidades/${DE}/publicacion/${postDe(60)}`);
      const hora = t.page.locator('section[aria-label="Comentarios"] li').getByText(/^hace /).first();
      await hora.waitFor();
      const letra = await hora.evaluate((e) => getComputedStyle(e).fontSize);
      return { insignia, hora: await pintado(t, hora), letra };
    };
    const claro = await medir(I);
    const oscuro = await medir(N8);
    const nota = `claro: «Nuevo» ${claro.insignia}, hora de ${claro.letra} ${claro.hora}; oscuro: «Nuevo» ${oscuro.insignia}, hora ${oscuro.hora}`;
    exigir([claro, oscuro].every((x) => parseFloat(x.insignia) >= 3 && parseFloat(x.hora) >= 3), nota);
    return nota;
  });

  await paso("Descubrir con 35 comunidades más: se puede llegar a todas", T, async () => {
    const [duena] = sembrarPersonas(`duena-${SUF.toLowerCase()}-`, 1);
    psql(`
      create temp table c as select gen_random_uuid() id, i from generate_series(1, 35) i;
      insert into public.communities (id, nombre, descripcion, owner_id, centro, categoria_id)
        select id, 'Cuadra ' || lpad(i::text, 2, '0') || ' ${SUF}', 'Comunidad de prueba.', ${lit(duena)}, st_setsrid(st_makepoint(-98.21 + 0.01 * (i % 3), 19.04 + 0.01 * (i % 2)), 4326)::geography, 'comunidad-vecinal' from c;
      insert into public.community_members (community_id, user_id, role) select id, ${lit(duena)}, 'owner' from c;`);
    await T.ir("/?feed=comunidades&tab=descubrir");
    await tarjetaDe(T, "Cuadra").first().waitFor();
    await T.page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await T.page.waitForTimeout(2_000);
    await T.revisar("descubrir-con-muchas");
    const vistas = await T.page.locator("article h3").evaluateAll((hs) => new Set(hs.map((h) => h.textContent)).size);
    const pie = limpio(await T.page.getByText(/^Se muestran las/).first().innerText());
    const cerca = una(`select count(*)::int n from public.communities c where archived_at is null and st_dwithin(centro, st_setsrid(st_makepoint(${PUEBLA.lng}, ${PUEBLA.lat}), 4326)::geography, 5000)
      and not exists (select 1 from public.community_members m where m.community_id = c.id and m.user_id = ${lit(tarde.id)} and m.left_at is null)`).n;
    // La lista llega a 30 y el pie lo dice: verlas todas pide un cambio en la base.
    exigir(vistas >= Math.min(cerca, 30) && /30 comunidades más cercanas/.test(pie), `a menos de 5 km hay ${cerca} y se ven ${vistas}; el pie dice «${pie}»`);
    return `${vistas} de ${cerca}`;
  });

  await paso("Buscar una comunidad por su nombre", T, async () => {
    falta(DE);
    await T.ir("/?feed=comunidades&tab=descubrir");
    const cajas = await T.page.locator('main input[type="search"], main input[type="text"], main [role="searchbox"]').count();
    await T.ir(`/buscar?q=${encodeURIComponent(MURO)}`);
    await T.revisar("buscar-comunidad");
    const texto = limpio(await T.textoVisible(), 300);
    const llega = await T.page.locator(`a[href*="/comunidades/${DE}"]`).count();
    exigir(llega > 0 || cajas > 0, `en Descubrir no hay caja de busqueda y el buscador de la app con «${MURO}» dice «${texto}»`);
    return texto;
  });

  // ─── Cerrar ───────────────────────────────────────────────────────────────────
  await paso("Eliminar una comunidad con emojis en el nombre escribiéndolo sin emojis", I, async () => {
    falta(BETA);
    const t = mandaEnBeta();
    await t.ir(`/comunidades/${BETA}/administrar`);
    const hoja = t.page.getByRole("dialog", { name: `Eliminar ${EMOJIS}` });
    await t.tocarHasta(seccion(t, "Eliminar comunidad").getByRole("button"), hoja);
    await hoja.locator("#confirmar-nombre-comunidad").fill(EMOJIS.replace(/\p{Extended_Pictographic}/gu, ""));
    const confirmar = hoja.getByRole("button", { name: "Eliminar", exact: true });
    const sinEmojis = await confirmar.isEnabled();
    await t.revisar("eliminar-con-emojis", { completa: false });
    await hoja.locator("#confirmar-nombre-comunidad").fill(EMOJIS);
    exigir(await confirmar.isEnabled(), "ni con el nombre completo deja");
    exigir(sinEmojis, `«${EMOJIS}»: sin los emojis el boton «Eliminar» queda apagado y no dice que faltan`);
  });

  await paso("Eliminar una comunidad con varios eventos: un solo aviso a quien iba a todos", O, async () => {
    falta(DE);
    const iba = filas(`select e.titulo from public.community_events e join public.community_event_rsvps r on r.event_id = e.id
      where e.community_id = ${lit(DE)} and r.user_id = ${lit(invitada.id)} and e.cancelado_at is null and e.inicia_at > now()`);
    const antes = una(`select count(*)::int n from public.notifications where user_id = ${lit(invitada.id)}`).n;
    await O.ir(`/comunidades/${DE}/administrar`);
    const hoja = O.page.getByRole("dialog", { name: `Eliminar ${MURO}` });
    await O.tocarHasta(seccion(O, "Eliminar comunidad").getByRole("button"), hoja);
    await hoja.locator("#confirmar-nombre-comunidad").fill(` ${MURO.toLowerCase()} `);
    alDia(O);
    await hoja.getByRole("button", { name: "Eliminar", exact: true }).dblclick();
    const aviso = await O.aviso(/\S/);
    await O.quieta();
    const nuevos = filas(`select tipo, titulo, mensaje from public.notifications where user_id = ${lit(invitada.id)} order by created_at desc limit ${una(`select count(*)::int n from public.notifications where user_id = ${lit(invitada.id)}`).n - antes}`);
    await I.ir("/notificaciones");
    await I.revisar("aviso-de-comunidad-eliminada", { completa: false });
    exigir(nuevos.length === 1, `iba a ${iba.length} y le llegaron ${nuevos.length}: ${JSON.stringify(nuevos)}`);
    await I.page.getByRole("button").filter({ hasText: nuevos[0].titulo }).first().click();
    await I.quieta();
    await I.revisar("tras-tocar-el-aviso-de-eliminada");
    return `${aviso}; iba a ${iba.length}: «${nuevos[0].titulo}: ${nuevos[0].mensaje}»; al tocarlo ve «${limpio(await I.textoVisible(), 160)}»`;
  });

  // ─── Quien no tenia cuenta ────────────────────────────────────────────────────
  await paso("Alguien sin cuenta llega por la invitación, se registra y acaba dentro", N, async () => {
    falta(ENLACE_PC);
    await encenderConTopes();
    const correo = `nina-${SUF.toLowerCase()}-${Date.now().toString(36)}@example.invalid`;
    const boton = (nombre) => N.page.getByRole("button", { name: nombre, exact: true });
    await N.ir(ENLACE_PC);
    await N.page.getByRole("link", { name: "Crear cuenta" }).click();
    await N.page.waitForURL(/\/register/);
    await N.quieta();
    await N.page.locator("#nombre").fill("Nina Peña");
    await N.page.locator("#email").fill(correo);
    await N.page.locator("#password").fill(crypto.randomBytes(12).toString("base64url"));
    const desde = Date.now() - 2_000;
    await boton("Crear cuenta").click();
    await N.page.getByRole("heading", { name: "Revisa tu correo" }).waitFor({ timeout: 45_000 }).catch(async (e) => {
      await N.page.locator("#password").fill("");
      throw e;
    });
    await N.page.getByLabel(/Código de verificación/).first().fill(await codigoPara(correo, { desde }));
    await N.page.waitForURL(/\/confirmar-cuenta/, { timeout: 45_000 });
    for (const casilla of await N.page.getByRole("checkbox").all()) await casilla.check();
    await boton("Aceptar y continuar").click();
    await N.page.waitForURL((u) => !u.pathname.startsWith("/confirmar-cuenta"), { timeout: 45_000 });
    await N.quieta();
    const tramos = [rutaCorta(N.page.url())];
    if (N.ruta.startsWith("/bienvenida")) {
      await N.page.getByText("Quiero comprar", { exact: true }).click();
      await boton("Continuar").click();
      await N.page.waitForURL(/\/completar-perfil/);
      for (let i = 0; i < 12 && N.ruta.startsWith("/completar-perfil"); i++) {
        const antes = N.ruta;
        const listo = (await boton("Entrar a VICINO").count()) > 0;
        const omitir = N.page.getByRole("button", { name: /^(Omitir|Ahora no)/ }).first();
        await (listo ? boton("Entrar a VICINO") : (await omitir.count()) ? omitir : boton("Continuar")).click();
        await N.page.waitForURL((u) => u.pathname + u.search !== antes, { timeout: 30_000 });
        await N.page.waitForTimeout(500);
        tramos.push(rutaCorta(N.page.url()));
      }
      await N.quieta();
    }
    await N.revisar("invitada-recien-registrada");
    exigir(/\/comunidades\/unirse\//.test(N.ruta), `tras registrarse acabo en ${rutaCorta(N.page.url())} y no en su invitacion (${tramos.join(" > ")})`);
    await N.page.getByRole("button", { name: "Unirme" }).click();
    await N.page.waitForURL(new RegExp(`/comunidades/${EP}$`), { timeout: 45_000 });
    await N.page.getByRole("textbox", { name: `Comparte algo con ${PC}` }).waitFor();
    await N.revisar("recien-registrada-dentro");
    return tramos.join(" > ");
  });

  await paso("Ninguna pantalla corta texto por la derecha", null, async () => {
    exigir(CORTADOS.length === 0, `${CORTADOS.length} pantallas: ${[...new Set(CORTADOS)].join(" ;; ")}`);
  });
} finally {
  const fallas = escribirResumen();
  await navegador.close();
  contador?.close();
  contador?.closeAllConnections();
  process.exitCode = fallas ? 1 : 0;
}
