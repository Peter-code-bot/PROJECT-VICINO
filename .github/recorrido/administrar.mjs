/**
 * Temporal: recorrido de quien cuida VICINO (/admin), con la app compilada y una base desechable.
 * Dos administradoras y una moderadora en su computadora y en su telefono, y a la vez la gente a la
 * que le toca: quien reporta, a quien reportan, quien se verifica y quien solo pasa por ahi.
 * Cada paso mira la pantalla y despues la base.
 */
import fs from "node:fs";
import { BASE, PUEBLA, comoPersona, crearCuenta, exigir, filas, hacerVendedora, lit, png, psql, publicacionDe, sembrarPersonas, una } from "./apoyo.mjs";
import { MOTOR, Telefono, abrirNavegador, escribirResumen, paso, rutaCorta } from "./telefono.mjs";

const SUF = MOTOR === "webkit" ? "W" : "C";
const CLAVE = "recorrido-local-clave";
const LLAVE = process.env.CRON_SECRET ?? "recorrido-local";
const NEGOCIO = `Panadería Ñandú ${SUF}`;
const TALLER = `Taller Único ${SUF}`;
const falta = (...cosas) => exigir(cosas.every(Boolean), "no se puede: fallo un paso anterior del que depende");

/** Que peticiones siguen abiertas cuando una pantalla no termina de callar. */
const enVuelo = new WeakMap();
const sinCallar = new Map();
Telefono.prototype.quieta = async function quieta() {
  const callo = await this.page.waitForLoadState("networkidle", { timeout: 6_000 }).then(() => true, () => false);
  if (!callo) {
    const abiertas = [...(enVuelo.get(this.page) ?? [])].filter(([, desde]) => Date.now() - desde > 1_000).map(([r]) => `${r.method()} ${r.resourceType()} ${rutaCorta(r.url())}`);
    const clave = `${rutaCorta(this.page.url())} (${this.quien}): ${[...new Set(abiertas)].slice(0, 4).join(", ") || "ninguna a la vista"}`;
    sinCallar.set(clave, (sinCallar.get(clave) ?? 0) + 1);
  }
  await this.page.waitForTimeout(350);
};
async function telefono(quien, opciones) {
  const t = await Telefono.de(navegador, quien, opciones);
  const abiertas = new Map();
  enVuelo.set(t.page, abiertas);
  t.page.on("request", (r) => abiertas.set(r, Date.now()));
  for (const fin of ["requestfinished", "requestfailed"]) t.page.on(fin, (r) => abiertas.delete(r));
  return t;
}

// ─── Personas ───────────────────────────────────────────────────────────────────
const navegador = await abrirNavegador();
const cuenta = (clave, nombre) => crearCuenta(`${clave}-${SUF}`.toLowerCase(), nombre);
const [jefa, socio, llaves, modera, vende, verifica, reporta, vecina, tercera] = await Promise.all([
  cuenta("jefa", "Julia Jefa"),
  cuenta("socio", "Saúl Socio"),
  cuenta("llaves", "Lía Llaves"),
  cuenta("modera", "Mila Modera"),
  cuenta("vende", "Vera Vende"),
  cuenta("verifica", "Víctor Verifica"),
  cuenta("reporta", "Rita Reporta"),
  cuenta("vecina", "Nadia Vecina"),
  cuenta("tercera", "Tania Tercera"),
]);
const darRol = (persona, rol) => psql(`insert into public.user_roles (user_id, role) values (${lit(persona.id)}, ${lit(rol)}) on conflict do nothing;`);
const quitarRoles = (persona) => psql(`delete from public.user_roles where user_id = ${lit(persona.id)};`);
hacerVendedora(vende, { negocio: NEGOCIO });
hacerVendedora(verifica, { negocio: TALLER });
darRol(jefa, "admin");
darRol(socio, "admin");
darRol(llaves, "admin");
darRol(modera, "moderator");

const G = await telefono("sin cuenta");
const A = await telefono("jefa", { escritorio: true });
const B = await telefono("socio", { escritorio: true });
const P = await telefono("socio en su telefono", { tema: "dark" });
const K = await telefono("llaves", { escritorio: true });
const M = await telefono("modera");
const V = await telefono("vende");
const W = await telefono("verifica");
const R = await telefono("reporta");
const N = await telefono("vecina", { escritorio: true });
const T = await telefono("tercera");

// ─── Ayudas ─────────────────────────────────────────────────────────────────────
const cuantos = (consulta) => una(`select count(*)::int n from ${consulta}`).n;
/** Un insert de una fila; devuelve su id. */
const insertar = (sql) => psql(`${sql} returning id;`);
const ver = async (t, titulo, selector = "main", largo = 1_800) =>
  console.log([`      ${titulo}, en pantalla:`, ...(await t.leer(selector, largo)).split("\n").map((l) => `      > ${l}`)].join("\n"));
const avisosDe = (persona, tope = 4) =>
  filas(`select tipo, titulo, mensaje from public.notifications where user_id = ${lit(persona.id)} order by created_at desc limit ${tope}`)
    .map((n) => `[${n.tipo}] ${n.titulo}: ${n.mensaje}`).join(" | ") || "ninguno";
const reporteDe = (id, quien = null) =>
  una(`select id, status::text, reason::text, description, reviewed_by from public.reports where target_id = ${lit(id)}
       ${quien ? `and reporter_id = ${lit(quien.id)}` : ""} order by created_at desc limit 1`);
const oculta = (p) => una(`select is_hidden from public.products_services where id = ${lit(p.id)}`).is_hidden;
const suspendida = (persona) => una(`select is_hidden from public.profiles where id = ${lit(persona.id)}`).is_hidden;
const roles = (persona) => filas(`select role::text from public.user_roles where user_id = ${lit(persona.id)} order by 1`).map((r) => r.role).join(",");

/** Hace algo y devuelve el primer aviso flotante que sale despues, sea el que sea. */
async function loQueDice(t, accion) {
  t.leidos = t.avisos.length;
  await accion();
  return t.aviso(/./);
}
/** Lo que quedo escrito en la pantalla en avisos fijos, y en una hoja si hay una abierta. */
const enAvisosFijos = async (t) =>
  [...new Set((await t.page.locator('[role="alert"]:visible, [role="status"]:visible, [role="dialog"]:visible').allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim().slice(0, 170)).filter(Boolean))];

/** Las tarjetas del panel: cada reporte, solicitud, persona o disputa es una. */
const fila = (t, ...textos) => textos.reduce((l, texto) => l.filter({ hasText: texto }), t.page.locator("div.rounded-lg.border")).first();
const boton = (donde, name) => donde.getByRole("button", { name, exact: true });

/** Abre el menu de tres puntos y elige reportar. */
async function menuReportar(t, abre) {
  const opcion = t.page.getByRole("menuitem", { name: /^Reportar/ });
  await t.tocarHasta(abre, opcion);
  await opcion.click();
}
async function abrirReporteDeFicha(t, p) {
  await t.ir(`/${p.categoria}/${p.slug}`);
  if (t.ancho > 400) return menuReportar(t, t.page.locator('button[aria-label="Reportar esta publicación"]:visible').first());
  await t.tocarHasta(t.page.locator('button[aria-label="Mas opciones"]:visible').first(), t.page.getByRole("dialog", { name: "Opciones de publicación" }));
  await t.page.getByRole("button", { name: "Reportar publicación" }).click();
}
/** La hoja de reportar, ya abierta: motivo, texto y enviar. */
async function llenarReporte(t, { motivo, texto = "" }) {
  const hoja = t.page.getByRole("dialog", { name: /^Reportar / });
  await hoja.waitFor();
  const enviar = hoja.getByRole("button", { name: "Enviar reporte" });
  exigir(await enviar.isDisabled(), "deja enviar un reporte sin motivo");
  await hoja.getByRole("radio", { name: motivo, exact: true }).check();
  if (texto) await hoja.locator("#report-description").fill(texto);
  return { hoja, enviar };
}
async function reportar(t, opciones) {
  const { enviar } = await llenarReporte(t, opciones);
  await enviar.click();
  return t.aviso(/Tu reporte fue enviado|Ya reportaste/);
}
/** El mismo reporte por la direccion que usa la hoja: para juntar varios sin repetir pantallas. */
const pedirReporte = (t, tipo, id, motivo, texto = null) =>
  t.page.request.post(`${BASE}/api/reports`, { headers: { origin: BASE }, data: { target_type: tipo, target_id: id, reason: motivo, description: texto } });
async function reportarRapido(t, tipo, id, motivo = "spam", texto = null) {
  const r = await pedirReporte(t, tipo, id, motivo, texto);
  exigir(r.status() === 201, `/api/reports contesto ${r.status()}: ${(await r.text()).slice(0, 160)}`);
}

/** Donde se encuentra una publicacion quien esta comprando. */
async function dondeSeVe(t, p, tienda = vende) {
  const enlace = t.page.locator(`a[href*="${p.slug}"]`);
  const hay = async (ruta) => {
    await t.ir(ruta);
    return (await enlace.count()) > 0 ? "si" : "no";
  };
  const inicio = await hay("/");
  const busqueda = await hay(`/buscar?q=${encodeURIComponent(p.titulo)}`);
  const suTienda = await hay(`/vendedor/${tienda.id}`);
  const respuesta = await t.page.goto(`${BASE}/${p.categoria}/${p.slug}`, { timeout: 60_000 });
  await t.quieta();
  const abre = (await t.textoVisible("body")).includes(p.titulo) ? "si" : "no";
  return { inicio, busqueda, tienda: suTienda, ficha: abre, estado: respuesta?.status() };
}
const enUna = (v) => Object.entries(v).map(([k, x]) => `${k} ${x}`).join(", ");
const seVeEnTodo = (v) => ["inicio", "busqueda", "tienda", "ficha"].every((k) => v[k] === "si");
const noSeVe = (v) => ["inicio", "busqueda", "tienda", "ficha"].every((k) => v[k] === "no");

/** El dialogo que pide la clave del panel. */
async function conClave(t, clave) {
  const dialogo = t.page.getByRole("dialog", { name: "Confirmar acción de seguridad" });
  await dialogo.waitFor();
  await dialogo.getByLabel("Clave de seguridad del panel").fill(clave);
  await dialogo.getByRole("button", { name: "Confirmar", exact: true }).click();
  return dialogo;
}

/** Textos que casi no se distinguen de su fondo (razon menor que 3). */
async function contraste(t, nombre) {
  const flojos = await t.page.evaluate(() => {
    const c = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    const rgba = (color) => {
      c.clearRect(0, 0, 1, 1);
      c.fillStyle = color;
      c.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const sobre = (arriba, abajo) => abajo.map((v, i) => arriba[i] * arriba[3] + v * (1 - arriba[3]));
    const fondoDe = (e) => {
      const capas = [];
      for (let n = e; n; n = n.parentElement) {
        const f = rgba(getComputedStyle(n).backgroundColor);
        if (f[3] > 0) capas.push(f);
        if (f[3] > 0.99) break;
      }
      return capas.reverse().reduce((abajo, capa) => sobre(capa, abajo), [255, 255, 255]);
    };
    const luz = (rgb) => rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const malos = new Map();
    for (const e of document.querySelectorAll('main *, [role="dialog"] *')) {
      const r = e.getBoundingClientRect();
      const propio = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
      if (!propio || r.width < 2 || r.height < 2 || e.closest(':disabled, [aria-disabled="true"], .sr-only, select')) continue;
      const fondo = fondoDe(e);
      const [x, y] = [luz(sobre(rgba(getComputedStyle(e).color), fondo)), luz(fondo)].sort((m, n) => n - m);
      const razon = (x + 0.05) / (y + 0.05);
      if (razon < 3) malos.set(e.innerText.trim().slice(0, 40), razon.toFixed(1));
    }
    return [...malos].slice(0, 8).map(([texto, razon]) => `«${texto}» ${razon}`);
  });
  if (flojos.length) console.log(`   CONTRASTE ${nombre}: ${flojos.join(" | ")}`);
  return flojos;
}

// ─── Las direcciones del panel ──────────────────────────────────────────────────
const COLAS = ["listings", "users", "messages", "reviews", "community-posts", "community-events", "hidden", "critical"].map((c) => `/admin/moderation/${c}`);
const PANEL = [
  "/admin", "/admin/estadisticas", "/admin/estadisticas?seccion=general", "/admin/estadisticas?seccion=categorias",
  "/admin/estadisticas?seccion=chat&subseccion=bandeja", "/admin/users", "/admin/users?q=ana&role=admin&page=2", "/admin/verifications",
  "/admin/comunidades", "/admin/disputes", "/admin/moderation", ...COLAS, "/admin/pagos", "/admin/redes", "/admin/whatsapp", "/admin/no-existe",
];
const PRIVADO = /Buscar usuarios|Cuentas registradas|Cola administrativa|Filtrar por rol|Verificaciones pendientes|Sin verificaciones|Contenido oculto|reportad[oa]s pendientes|(?:Productos|Usuarios|Mensajes|Eventos) reportados|Reseñas reportadas|comunidad reportadas|Pulsaciones|Sin disputas abiertas|Acción legal|Indicadores generales|Volver a Estadísticas|Buscar comunidades/;
/** Como lo pide el navegador al tocar un enlace del menu (solo el trozo que cambia); se copia de una de verdad. */
let MENU = null;
const sinTitulo = (cuerpo) => cuerpo.replace(/<title>[^<]*<\/title>/g, "").replace(/Admin — [^"<\\]*/g, "");
async function pedir(t, ruta, porMenu) {
  const headers = porMenu ? MENU : {};
  let r = await t.page.request.get(`${BASE}${ruta}`, { maxRedirects: 0, headers });
  const otra = r.headers().location ?? "";
  if (r.status() === 307 && otra.includes("_rsc=")) r = await t.page.request.get(new URL(otra, BASE).href, { maxRedirects: 0, headers });
  return { estado: r.status(), a: (r.headers().location ?? "").replace(BASE, ""), cuerpo: await r.text() };
}
async function puertas(t, abiertas = []) {
  const cuenta = new Map();
  const raras = [];
  for (const [i, ruta] of PANEL.entries())
    for (const porMenu of [false, true]) {
      if (porMenu && (!MENU || ruta === "/admin")) continue;
      const { estado, a, cuerpo } = await pedir(t, ruta, porMenu);
      const clave = `${estado}${a ? ` a ${a.replace(/next=.*/, "next=…")}` : ""}`;
      cuenta.set(clave, (cuenta.get(clave) ?? 0) + 1);
      const seLee = PRIVADO.test(sinTitulo(cuerpo));
      if (seLee !== abiertas.includes(ruta)) raras.push(`${i}${porMenu ? "m" : ""}:${estado}:${seLee ? "si" : "no"}`);
    }
  return { raras, resumen: [...cuenta].map(([k, n]) => `${n}x ${k}`).join(", ") };
}
/** La peticion con la que el panel hizo algo, para repetirla desde otra cuenta. */
const acciones = [];
A.page.on("request", (r) => {
  if (r.method() === "POST" && r.headers()["next-action"]) acciones.push({ url: r.url(), headers: r.headers(), cuerpo: r.postData() ?? "" });
});
const repetir = (t, accion, cuerpo) =>
  t.page.request.post(accion.url, {
    maxRedirects: 0,
    data: cuerpo,
    headers: Object.fromEntries(["next-action", "next-router-state-tree", "content-type", "accept"].filter((h) => accion.headers[h]).map((h) => [h, accion.headers[h]]).concat([["origin", BASE]])),
  });

let CHAT = "", MENSAJE = "", COMUNIDAD = "", PUBLICACION = "", EVENTO = "";
let pan, mesa, tres, nino, doble1, doble2, movil, cobija;
const TEXTO_CHAT = `Págame por fuera y te lo mando ${SUF}`;
const TEXTO_MURO = `Vendo boletos falsos ${SUF}`;
const TITULO_EVENTO = `Rifa sospechosa ${SUF}`;
const NOMBRE_COMUNIDAD = `Colonia del Recorrido ${SUF}`;

try {
  // ─── 1. Quien entra ─────────────────────────────────────────────────────────────
  await paso("La administradora escribe /admin, entra y llega al panel", A, async () => {
    await A.ir("/admin");
    const pide = A.ruta;
    await A.entrar(jefa);
    exigir(A.ruta === "/admin", `acabo en ${A.ruta}`);
    await A.page.getByRole("heading", { name: "Resumen" }).waitFor();
    await ver(A, "Portada con la base casi vacia", "body", 4_500);
    await A.revisar("admin-portada-vacia");
    await A.ir("/");
    const entradas = await A.page.locator('a[href="/admin"]:visible').count();
    return `sin sesion mando a ${pide}; en el inicio, a 1280, hay ${entradas} enlaces al panel`;
  });

  await paso("El enlace del correo de un reporte sobrevive al inicio de sesion", K, async () => {
    const enlace = "/admin/moderation?focus=11111111-1111-4111-8111-111111111111";
    await K.ir(enlace);
    const pide = K.ruta;
    await K.entrar(llaves);
    exigir(K.ruta.startsWith("/admin/moderation"), `acabo en ${K.ruta}`);
    return `pide ${pide.replace(/[0-9a-f-]{36}/, "<id>")}; llega a ${K.ruta.replace(/[0-9a-f-]{36}/, "<id>")}`;
  });

  await paso("Entran las demas personas, cada una en su aparato", R, async () => {
    const llegadas = [];
    for (const [t, quien, a] of [[B, socio, "/admin"], [P, socio, "/admin"], [M, modera, "/admin"], [V, vende, "/"], [W, verifica, "/"], [R, reporta, "/"], [N, vecina, "/"], [T, tercera, "/"]]) {
      await t.ir(`/login?next=${encodeURIComponent(a)}`);
      await t.entrar(quien);
      llegadas.push(`${t.quien}: ${t.ruta}`);
    }
    return llegadas.join("; ");
  });

  await paso("Como pide el navegador una pantalla del panel al tocar el menu", A, async () => {
    await A.ir("/admin");
    const [pide] = await Promise.all([
      A.page.waitForRequest((r) => {
        const h = r.headers();
        return h.rsc === "1" && !h["next-router-prefetch"] && !h["next-router-segment-prefetch"] && new URL(r.url()).pathname === "/admin/users";
      }),
      A.page.getByRole("navigation", { name: "Administración" }).getByRole("link", { name: "Usuarios" }).first().click(),
    ]);
    const h = await pide.allHeaders();
    const suyas = Object.fromEntries(["rsc", "next-router-state-tree", "next-url"].filter((k) => h[k]).map((k) => [k, h[k]]));
    exigir(suyas["next-router-state-tree"], `sin arbol de rutas: ${Object.keys(h).join(", ")}`);
    MENU = suyas;
    await A.page.waitForURL(/\/admin\/users/);
    await A.quieta();
    return Object.keys(MENU).join(", ");
  });

  await paso("Con el rol se abre cada direccion del panel", A, async () => {
    const abiertas = PANEL.filter((r) => !/redes|whatsapp|no-existe|pagos/.test(r));
    const { raras, resumen } = await puertas(A, abiertas);
    console.log(`      administradora: ${resumen}; distintas de lo esperado: ${raras.join(" ") || "ninguna"}`);
    exigir(raras.filter((r) => !/^(?:19|20|21|22)m?:/.test(r)).length === 0, `no contestaron como se esperaba: ${raras.join(" ")}`);
    return resumen;
  });

  for (const [t, quien] of [[G, "sin cuenta"], [R, "una persona normal"], [V, "una vendedora"]])
    await paso(`Sin el rol no se abre nada del panel: ${quien}`, t, async () => {
      const { raras, resumen } = await puertas(t);
      exigir(raras.length === 0, `no contestaron como se esperaba: ${raras.join(" ")}`);
      const aTeclado = [];
      for (const ruta of ["/admin", "/admin/users", "/admin/moderation/critical"]) {
        await t.ir(ruta);
        aTeclado.push(`${ruta} → ${t.ruta}`);
        exigir(!PRIVADO.test(await t.textoVisible("body")), "se leyo algo del panel");
      }
      exigir((await t.page.locator('a[href="/admin"]').count()) === 0, "le ofrece el enlace al panel");
      return `${resumen}; escribiendo la direccion: ${aTeclado.join(", ")}`;
    });

  await paso("La moderadora solo abre la moderacion", M, async () => {
    const suyas = ["/admin/moderation", ...COLAS.filter((c) => !c.endsWith("critical"))];
    const { raras, resumen } = await puertas(M, suyas);
    await M.ir("/admin");
    const alEntrar = M.ruta;
    await ver(M, "Panel de quien modera", "body", 2_500);
    await M.revisar("moderadora-panel");
    exigir(raras.length === 0, `no contestaron como se esperaba: ${raras.join(" ")}`);
    return `/admin la manda a ${alEntrar}; ${resumen}`;
  });

  await paso("Las direcciones de /api/admin no contestan sin su llave", R, async () => {
    const vistas = [];
    for (const e of fs.readdirSync("apps/web/app/api/admin", { recursive: true }).filter((x) => String(x).endsWith("route.ts"))) {
      const ruta = `/api/admin/${String(e).replace(/\\/g, "/").replace(/\/route\.ts$/, "")}`;
      for (const t of [G, R])
        for (const como of ["get", "post"]) {
          const r = await t.page.request[como](`${BASE}${ruta}`, como === "post" ? { data: { record: { id: "x" } } } : {});
          vistas.push(`${como} ${ruta} (${t.quien}): ${r.status()} ${(await r.text()).slice(0, 60)}`);
          exigir(r.status() >= 400, "contesto bien");
        }
    }
    return vistas.join(" | ");
  });

  // ─── 7. Los trabajos que corren solos, con la base casi vacia ───────────────────
  await paso("Los trabajos de /api/cron: con su llave contestan, sin ella 401", null, async () => {
    const dicho = [];
    const mal = [];
    for (const nombre of fs.readdirSync("apps/web/app/api/cron"))
      for (const method of ["GET", "POST"]) {
        const pide = async (headers) => {
          const r = await fetch(`${BASE}/api/cron/${nombre}`, { method, headers });
          return { estado: r.status, texto: (await r.text()).slice(0, 220) };
        };
        const [sin, otra, vacia, buena] = [await pide({}), await pide({ Authorization: "Bearer otra" }), await pide({ Authorization: "Bearer " }), await pide({ Authorization: `Bearer ${LLAVE}` })];
        dicho.push(`${method} ${nombre}: sin ${sin.estado}, otra ${otra.estado}, vacia ${vacia.estado}, buena ${buena.estado} ${buena.texto}`);
        if ([sin, otra, vacia].some((r) => r.estado !== 401)) mal.push(`${method} ${nombre} sin llave`);
        // recompute-rankings llama a una Edge Function, y aqui no hay ninguna.
        const sinFuncion = nombre === "recompute-rankings" && /name resolution failed/.test(buena.texto);
        if (buena.estado !== 200 && !sinFuncion) mal.push(`${method} ${nombre} con llave: ${buena.estado}`);
      }
    console.log(dicho.map((l) => `      ${l}`).join("\n"));
    exigir(mal.length === 0, mal.join("; "));
    return `${dicho.length} pruebas`;
  });

  const correrTrabajosDeLaBase = () => {
    const lista = filas("select jobname, schedule, command from cron.job where active order by jobname");
    const rotos = [];
    for (const { jobname, command } of lista) {
      const inicio = Date.now();
      try {
        psql(`begin;\nset local statement_timeout = '30s';\n${command.replace(/;\s*$/, "")};\nrollback;`);
      } catch (e) {
        rotos.push(`${jobname}: ${String(e.message).replace(/\s+/g, " ").slice(0, 220)}`);
      }
      if (Date.now() - inicio > 3_000) console.log(`      ${jobname} tardo ${Date.now() - inicio} ms`);
    }
    return { lista, rotos };
  };
  await paso("Los trabajos programados de la base corren con la base casi vacia", null, async () => {
    const { lista, rotos } = correrTrabajosDeLaBase();
    exigir(rotos.length === 0, rotos.join(" || "));
    return `${lista.length}: ${lista.map((j) => j.jobname).join(", ")}`;
  });

  // ─── Cada pantalla del panel con la base casi vacia ─────────────────────────────
  await paso("El menu del panel no ofrece lo apagado", A, async () => {
    await A.ir("/admin");
    const enlaces = await A.page.getByRole("navigation", { name: "Administración" }).getByRole("link").evaluateAll((l) => l.map((a) => `${a.innerText.trim()} ${a.getAttribute("href")}`));
    const apagadas = [];
    for (const ruta of ["/admin/redes", "/admin/whatsapp", "/admin/pagos"]) {
      const r = await A.page.goto(`${BASE}${ruta}`);
      await A.quieta();
      apagadas.push(`${ruta} ${r.status()} «${(await A.textoVisible("main")).slice(0, 110)}»`);
    }
    for (const e of enlaces) exigir(!/redes|whatsapp/.test(e), `el menu ofrece ${e}`);
    return `menu: ${enlaces.join(", ")}; ${apagadas.join("; ")}`;
  });

  for (const ruta of PANEL.filter((r) => !/redes|whatsapp|no-existe|pagos|page=2/.test(r) && r !== "/admin"))
    await paso(`Panel casi vacio: ${ruta}`, A, async () => {
      const r = await A.page.goto(`${BASE}${ruta}`, { timeout: 60_000 });
      await A.quieta();
      const texto = await A.textoVisible("main");
      exigir(r.status() === 200, `contesto ${r.status()}`);
      exigir(!/no se pud|no pudimos|algo salió mal|error/i.test(texto), `dice: ${texto.slice(0, 300)}`);
      await A.revisar(`vacio${ruta.replace(/[^a-z]+/g, "-")}`);
      return `«${texto.slice(0, 230)}»`;
    });

  // ─── Lo que hace falta y no es de este recorrido ────────────────────────────────
  await paso("Encender la medicion del panel, que en una base nueva nace apagada", null, async () => {
    psql(`update actividad_panel_privada.configuracion set presencia_habilitada = true;
      update actividad_panel_privada.interacciones_configuracion set captura_en = now() - interval '9 days', secciones_desde = now() - interval '9 days', categorias_desde = now() - interval '9 days';`);
  });
  await paso("Sembrar publicaciones, chat y comunidad", null, async () => {
    const p = (titulo, precio) => publicacionDe(vende, { titulo: `${titulo} ${SUF}`, precio });
    [pan, mesa, tres, nino, doble1, doble2, movil, cobija] = [["Pan de muerto casero", 35], ["Mesa de madera", 900], ["Lámpara de pie", 450], ["Bicicleta infantil", 1200], ["Silla plegable", 180], ["Espejo redondo", 320], ["Maceta grande", 90], ["Cobija tejida", 250]].map((x) => p(...x));
    comoPersona(reporta.id, `select public.get_or_create_chat(${lit(reporta.id)}, ${lit(vende.id)}, ${lit(pan.id)});`);
    CHAT = una(`select id from public.chats where comprador_id = ${lit(reporta.id)} and vendedor_id = ${lit(vende.id)}`).id;
    comoPersona(reporta.id, `insert into public.messages (chat_id, autor_id, texto) values (${lit(CHAT)}, ${lit(reporta.id)}, 'Hola, ¿sigue disponible?');`);
    comoPersona(vende.id, `insert into public.messages (chat_id, autor_id, texto) values (${lit(CHAT)}, ${lit(vende.id)}, ${lit(TEXTO_CHAT)});`);
    MENSAJE = una(`select id from public.messages where chat_id = ${lit(CHAT)} and autor_id = ${lit(vende.id)} order by created_at desc limit 1`).id;
    comoPersona(vecina.id, `select public.fundar_comunidad_v2(${lit(NOMBRE_COMUNIDAD)}, ${PUEBLA.lat}, ${PUEBLA.lng}, 'Vecinas y vecinos que se ayudan.', 'comunidad-vecinal', false, null);`);
    COMUNIDAD = una(`select id from public.communities where nombre = ${lit(NOMBRE_COMUNIDAD)}`).id;
    psql(`insert into public.community_members (community_id, user_id) values (${lit(COMUNIDAD)}, ${lit(vende.id)}), (${lit(COMUNIDAD)}, ${lit(reporta.id)});`);
    PUBLICACION = insertar(`insert into public.community_posts (community_id, author_id, cuerpo) values (${lit(COMUNIDAD)}, ${lit(vende.id)}, ${lit(TEXTO_MURO)})`);
    EVENTO = insertar(`insert into public.community_events (community_id, creado_por, titulo, descripcion, inicia_at, lugar_nombre)
      values (${lit(COMUNIDAD)}, ${lit(vecina.id)}, ${lit(TITULO_EVENTO)}, 'Trae tu dinero en efectivo.', now() + interval '3 days', 'Parque Juárez')`);
    comoPersona(reporta.id, `insert into public.favorites (usuario_id, producto_id) values (${lit(reporta.id)}, ${lit(mesa.id)});`);
    exigir([CHAT, MENSAJE, COMUNIDAD, PUBLICACION, EVENTO].every((x) => /^[0-9a-f-]{36}$/.test(x)), "no quedo sembrado");
  });

  // ─── 2. La gente reporta ────────────────────────────────────────────────────────
  const QUEJA = "Me pidió el pago antes de enseñármelo… ¿es normal? 😡 Ñandú, café y “comillas”";
  await paso("Reportar una publicacion desde el telefono: sin motivo no deja, y un doble toque manda uno", R, async () => {
    falta(pan);
    await abrirReporteDeFicha(R, pan);
    const { hoja, enviar } = await llenarReporte(R, { motivo: "Fraude o estafa", texto: QUEJA });
    await R.revisar("hoja-de-reportar", { completa: false });
    await enviar.dblclick();
    const dice = await R.aviso(/Tu reporte fue enviado|Ya reportaste/);
    await hoja.waitFor({ state: "hidden" });
    exigir(cuantos(`public.reports where target_id = ${lit(pan.id)}`) === 1, "no quedo un solo reporte");
    exigir(reporteDe(pan.id).description === QUEJA, `se guardo: ${reporteDe(pan.id).description}`);
    return dice;
  });
  await paso("Volver a reportar lo mismo dice que ya estaba", R, async () => {
    falta(pan);
    await abrirReporteDeFicha(R, pan);
    const dice = await reportar(R, { motivo: "Spam", texto: "Otra vez" });
    exigir(cuantos(`public.reports where target_id = ${lit(pan.id)}`) === 1, "se duplico");
    return dice;
  });
  const tapaDe = (t) => t.page.locator('[role="status"], h1, h2').filter({ hasText: /(Sin|Sigues sin) conexión/ }).first();
  await paso("Se va la conexion con el reporte escrito: al volver sigue ahi y se manda", R, async () => {
    falta(mesa);
    const texto = "La foto no es de una mesa";
    await abrirReporteDeFicha(R, mesa);
    const { hoja, enviar } = await llenarReporte(R, { motivo: "Contenido inapropiado", texto });
    await R.ctx.setOffline(true);
    let dice;
    try {
      await tapaDe(R).waitFor();
      dice = (await tapaDe(R).innerText()).replace(/\s+/g, " ");
    } finally {
      await R.ctx.setOffline(false);
    }
    await tapaDe(R).waitFor({ state: "hidden" });
    exigir((await hoja.locator("#report-description").inputValue()) === texto, "se perdio lo escrito");
    await enviar.click();
    const despues = await R.aviso(/Tu reporte fue enviado/);
    exigir(reporteDe(mesa.id)?.status === "pending", "no llego");
    return `sin red, la pantalla entera dice «${dice}»; al volver, ${despues}`;
  });
  await paso("Sin conexion, «Reintentar» no borra lo que se estaba escribiendo", R, async () => {
    falta(movil);
    await abrirReporteDeFicha(R, movil);
    const { hoja } = await llenarReporte(R, { motivo: "Otro", texto: "Llevo rato escribiendo esto" });
    await R.ctx.setOffline(true);
    try {
      await tapaDe(R).waitFor();
      await tapaDe(R).getByRole("button", { name: "Reintentar" }).click();
      await R.page.waitForTimeout(2_000);
    } finally {
      await R.ctx.setOffline(false);
    }
    const quedo = R.page.url().startsWith(BASE) && (await R.page.locator("main").count()) ? "la pagina sigue" : "la pagina se fue";
    if (quedo !== "la pagina sigue") await R.ir(`/${movil.categoria}/${movil.slug}`);
    exigir((await hoja.count()) === 1 && (await hoja.locator("#report-description").inputValue()) === "Llevo rato escribiendo esto", `${quedo}; al volver la red la hoja esta cerrada y lo escrito ya no esta`);
    return "sigue escrito";
  });
  await paso("Reportar a una persona desde su tienda", R, async () => {
    await R.ir(`/vendedor/${vende.id}`);
    await menuReportar(R, R.page.locator('button[aria-label="Más opciones"]:visible').first());
    const dice = await reportar(R, { motivo: "Fraude o estafa", texto: "Cobra y no entrega" });
    exigir(reporteDe(vende.id)?.status === "pending", "no llego");
    return dice;
  });
  await paso("Reportar un mensaje del chat", R, async () => {
    falta(CHAT);
    await R.ir(`/chat/${CHAT}`);
    await R.page.getByText(TEXTO_CHAT).waitFor();
    await menuReportar(R, R.page.locator('button[aria-label="Reportar mensaje"]').last());
    const dice = await reportar(R, { motivo: "Fraude o estafa", texto: "Quiere que pague por fuera" });
    exigir(reporteDe(MENSAJE)?.status === "pending", "no llego");
    return dice;
  });
  await paso("Reportar lo que alguien publico en una comunidad", R, async () => {
    falta(PUBLICACION);
    await R.ir(`/comunidades/${COMUNIDAD}`);
    const suya = R.page.locator('section[aria-label="Muro"] article').filter({ hasText: TEXTO_MURO });
    const opciones = R.page.getByRole("dialog", { name: "Opciones de publicación" });
    await R.tocarHasta(suya.getByRole("button", { name: "Más opciones" }), opciones);
    await opciones.getByRole("button", { name: "Reportar publicación" }).click();
    const dice = await reportar(R, { motivo: "Fraude o estafa", texto: "Son boletos falsos" });
    exigir(reporteDe(PUBLICACION)?.status === "pending", "no llego");
    return dice;
  });
  await paso("Reportar un evento de una comunidad", R, async () => {
    falta(EVENTO);
    await R.ir(`/comunidades/${COMUNIDAD}/eventos/${EVENTO}`);
    await menuReportar(R, R.page.getByRole("button", { name: "Reportar evento" }));
    const dice = await reportar(R, { motivo: "Fraude o estafa", texto: "Pide dinero en efectivo" });
    exigir(reporteDe(EVENTO)?.status === "pending", "no llego");
    return dice;
  });
  await paso("Reportes con datos raros contestan 4xx y no guardan nada", R, async () => {
    const antes = cuantos("public.reports");
    const casos = [["listing", "no-es-un-id", "spam"], ["listing", "22222222-2222-4222-8222-222222222222", "spam"], ["planeta", pan.id, "spam"], ["listing", mesa.id, "porque-si"], ["listing", tres.id, "spam", "x".repeat(501)]];
    const dicho = [];
    for (const c of casos) {
      const r = await pedirReporte(R, ...c);
      dicho.push(`${r.status()} ${(await r.text()).slice(0, 70)}`);
    }
    const propio = await pedirReporte(V, "listing", pan.id, "spam");
    const sinCuenta = await pedirReporte(G, "listing", pan.id, "spam");
    dicho.push(`lo propio ${propio.status()} ${(await propio.text()).slice(0, 70)}`, `sin cuenta ${sinCuenta.status()}`);
    exigir(cuantos("public.reports") === antes, `guardo algo: ${dicho.join(" | ")}`);
    exigir(dicho.every((d) => /\b4\d\d\b/.test(d)), dicho.join(" | "));
    return dicho.join(" | ");
  });

  // ─── Quien administra los atiende, a 1280 ───────────────────────────────────────
  await paso("La portada y Moderacion cuentan los reportes que hay", A, async () => {
    await A.ir("/admin");
    const porTipo = Object.fromEntries(filas("select target_type::text tipo, count(*)::int n from public.reports where status = 'pending' group by 1").map((f) => [f.tipo, f.n]));
    const pendientes = Object.values(porTipo).reduce((suma, n) => suma + n, 0);
    const cola = await A.page.getByRole("list", { name: "Cola administrativa" }).innerText();
    exigir(new RegExp(`Reportes por revisar\\s+${pendientes}\\b`).test(cola), `la base tiene ${pendientes} y dice: ${cola.replace(/\s+/g, " ")}`);
    await A.page.getByRole("link", { name: /Reportes por revisar/ }).click();
    await A.page.waitForURL(/\/admin\/moderation/);
    await A.quieta();
    await ver(A, "Moderacion con reportes", "main", 2_500);
    await A.revisar("moderacion-con-reportes");
    const texto = await A.textoVisible("main");
    const tipos = { "Productos reportados": "listing", "Usuarios reportados": "user", "Mensajes reportados": "message", "Reseñas reportadas": "review", "Publicaciones de comunidad reportadas": "community_post", "Eventos reportados": "community_event" };
    const cuenta = (n) => (n ? `${n} pendiente${n === 1 ? "" : "s"}` : "Sin pendientes");
    const mal = Object.entries(tipos).filter(([titulo, tipo]) => !texto.includes(`${titulo} ${cuenta(porTipo[tipo])}`));
    exigir(mal.length === 0, `no cuadra ${mal.map(([titulo]) => titulo).join(", ")} con ${JSON.stringify(porTipo)}: ${texto.slice(0, 500)}`);
    return `${cola.replace(/\s+/g, " ")}; la base: ${JSON.stringify(porTipo)}`;
  });

  await paso("La cola dice quien, por que y que escribio, y abre lo reportado", A, async () => {
    falta(pan);
    await A.ir("/admin/moderation/listings");
    const suya = fila(A, pan.titulo);
    const texto = (await suya.innerText()).replace(/\s+/g, " ");
    for (const parte of ["Rita Reporta", "Fraude o estafa", QUEJA, NEGOCIO, "Visible"]) exigir(texto.includes(parte), `falta «${parte}»: ${texto}`);
    await A.revisar("cola-de-productos");
    await contraste(A, "cola-de-productos");
    const [otra] = await Promise.all([A.ctx.waitForEvent("page"), suya.locator('a[target="_blank"]').first().click()]);
    await otra.waitForLoadState("networkidle").catch(() => {});
    const abre = (await otra.locator("body").innerText()).includes(pan.titulo);
    await otra.close();
    exigir(abre, "el enlace no abre la publicacion");
    return texto;
  });

  await paso("Resolver y ocultar: deja de verse en inicio, busqueda, tienda y ficha", A, async () => {
    falta(pan);
    const antes = await dondeSeVe(R, pan);
    await A.ir("/admin/moderation/listings");
    await boton(fila(A, pan.titulo), "Resolver y ocultar").click();
    const dice = await A.aviso(/Resuelto y ocultado/);
    await fila(A, pan.titulo).waitFor({ state: "hidden" });
    exigir(oculta(pan) && reporteDe(pan.id).status === "resolved", "la base no quedo asi");
    const despues = await dondeSeVe(R, pan);
    console.log(`      antes: ${enUna(antes)}; despues: ${enUna(despues)}`);
    await R.revisar("ficha-que-se-oculto");
    await ver(R, "Ficha oculta para quien la reporto", "main", 900);
    exigir(seVeEnTodo(antes), `antes no se veia en todo: ${enUna(antes)}`);
    exigir(noSeVe(despues), `se sigue viendo: ${enUna(despues)}`);
    return dice;
  });
  await paso("Lo oculto, visto por quien lo oculto: tiene que notar que los demas ya no lo ven", A, async () => {
    falta(pan && oculta(pan));
    const suyo = await dondeSeVe(A, pan);
    const enFicha = await A.textoVisible("main");
    await A.revisar("administradora-ficha-oculta");
    await A.ir(`/vendedor/${vende.id}`);
    const tarjeta = A.page.locator(`main a[href*="${pan.slug}"]`).first();
    const enTienda = (await tarjeta.count()) ? `sale: «${(await tarjeta.innerText()).replace(/\s+/g, " ")}»` : "no sale";
    await A.ir(`/buscar?q=${encodeURIComponent(pan.titulo)}`);
    const enBusqueda = (await tarjeta.count()) ? `sale: «${(await tarjeta.innerText()).replace(/\s+/g, " ")}»` : "no sale";
    const nota = `${enUna(suyo)}; en la tienda ${enTienda}; en la busqueda ${enBusqueda}; la ficha dice «${enFicha.slice(0, 200)}»`;
    const enSuFicha = suyo.ficha === "no" ? "no sale" : enFicha;
    exigir([enTienda, enBusqueda, enSuFicha].every((x) => x === "no sale" || /ocult|revisi/i.test(x)), `sale como si nada: ${nota}`);
    return nota;
  });
  await paso("Que ve la duena de lo oculto, y que aviso recibe cada lado", V, async () => {
    falta(pan);
    await V.ir("/seller/listings");
    const lista = await V.textoVisible("main");
    await V.revisar("duena-publicaciones-con-una-oculta");
    await V.ir(`/${pan.categoria}/${pan.slug}`);
    const ficha = await V.textoVisible("main");
    await V.revisar("duena-ficha-oculta");
    console.log(`      avisos a la duena: ${avisosDe(vende)}\n      avisos a quien reporto: ${avisosDe(reporta)}`);
    exigir(/revisión/i.test(ficha), `su ficha no dice que esta en revision: ${ficha.slice(0, 300)}`);
    exigir(/revisión/i.test(lista), `su lista no dice que esta en revision: ${lista.slice(0, 400)}`);
    return `lista «${lista.slice(0, 260)}»; ficha «${ficha.slice(0, 260)}»`;
  });
  await paso("Contenido oculto: se regresa y vuelve a verse", A, async () => {
    falta(pan);
    await A.ir("/admin/moderation/hidden");
    await ver(A, "Contenido oculto", "main", 1_500);
    await A.revisar("contenido-oculto");
    await boton(fila(A, pan.titulo), "Restaurar producto").click();
    const dice = await A.aviso(/Producto restaurado/);
    exigir(!oculta(pan), "sigue oculta en la base");
    const despues = await dondeSeVe(R, pan);
    exigir(seVeEnTodo(despues), `no volvio: ${enUna(despues)}`);
    return `${dice}; ${enUna(despues)}`;
  });
  await paso("Desestimar: el reporte se va y la publicacion sigue igual", A, async () => {
    falta(mesa);
    if (reporteDe(mesa.id)?.status !== "pending") await reportarRapido(R, "listing", mesa.id, "inappropriate_content", "La foto no es de una mesa");
    await A.ir("/admin/moderation/listings");
    await boton(fila(A, mesa.titulo), "Desestimar").click();
    const dice = await A.aviso(/Reporte desestimado/);
    await fila(A, mesa.titulo).waitFor({ state: "hidden" });
    exigir(!oculta(mesa) && reporteDe(mesa.id).status === "dismissed", "la base no quedo asi");
    await A.revisar("cola-de-productos-vacia");
    return `${dice}; queda «${(await A.textoVisible("main")).slice(0, 120)}»; avisos a quien reporto: ${avisosDe(reporta)}`;
  });

  // Mensaje, publicacion del muro y evento: ocultar, mirar los dos lados, regresar.
  const muroDe = async (t) => {
    await t.ir(`/comunidades/${COMUNIDAD}`);
    return (await t.textoVisible("body")).includes(TEXTO_MURO) ? "si" : "no";
  };
  const chatDe = async (t) => {
    await t.ir(`/chat/${CHAT}`);
    await t.page.waitForTimeout(800);
    return (await t.textoVisible("body")).includes(TEXTO_CHAT) ? "si" : "no";
  };
  const eventoDe = async (t) => {
    const r = await t.page.goto(`${BASE}/comunidades/${COMUNIDAD}/eventos/${EVENTO}`);
    await t.quieta();
    return `${(await t.textoVisible("body")).includes(TITULO_EVENTO) ? "si" : "no"} (${r.status()})`;
  };
  const OTROS = [
    { que: "un mensaje del chat", cola: "messages", texto: TEXTO_CHAT, restaurar: "Restaurar mensaje", aviso: /Mensaje restaurado/, id: () => MENSAJE, guarda: "is_hidden v from public.messages", mira: async () => ({ "quien reporto": await chatDe(R), "quien lo escribio": await chatDe(V) }) },
    { que: "lo publicado en una comunidad", cola: "community-posts", texto: TEXTO_MURO, restaurar: "Restaurar publicación", aviso: /Publicación restaurada/, id: () => PUBLICACION, guarda: "is_hidden v from public.community_posts", mira: async () => ({ "otra vecina": await muroDe(N), "quien lo escribio": await muroDe(V) }) },
    { que: "un evento", cola: "community-events", texto: TITULO_EVENTO, restaurar: "Restaurar evento", aviso: /Evento restaurado/, id: () => EVENTO, guarda: "oculto_por_moderacion v from public.community_events", mira: async () => ({ "sin cuenta": await eventoDe(G), "una vecina": await eventoDe(R), "quien lo creo": await eventoDe(N) }) },
  ];
  for (const o of OTROS)
    await paso(`Ocultar y regresar ${o.que}`, A, async () => {
      falta(o.id());
      const guardado = () => una(`select ${o.guarda} where id = ${lit(o.id())}`).v;
      const antes = await o.mira();
      await A.ir(`/admin/moderation/${o.cola}`);
      const suya = fila(A, o.texto);
      const tarjeta = (await suya.innerText()).replace(/\s+/g, " ");
      const enlaces = await suya.locator("a[href]").evaluateAll((l) => l.map((a) => a.getAttribute("href").replace(/[0-9a-f-]{36}/g, "<id>")));
      await A.revisar(`cola-${o.cola}`);
      await boton(suya, "Resolver y ocultar").click();
      await A.aviso(/Resuelto y ocultado/);
      exigir(guardado(), "no quedo oculto en la base");
      const mientras = await o.mira();
      await A.ir("/admin/moderation/hidden");
      const enOcultos = (await fila(A, o.texto).innerText().catch(() => "no sale")).replace(/\s+/g, " ");
      await boton(fila(A, o.texto), o.restaurar).click();
      const dice = await A.aviso(o.aviso);
      exigir(!guardado(), "sigue oculto en la base");
      const despues = await o.mira();
      console.log(`      tarjeta: ${tarjeta} [enlaces: ${enlaces.join(", ") || "ninguno"}]\n      en ocultos: ${enOcultos}\n      se ve antes: ${enUna(antes)}; oculto: ${enUna(mientras)}; al regresar: ${enUna(despues)}`);
      exigir(Object.values(antes).every((v) => v.startsWith("si")) && Object.values(despues).every((v) => v.startsWith("si")), "antes o despues no se veia");
      exigir(Object.values(mientras).some((v) => v.startsWith("no")), "oculto se sigue viendo igual");
      return dice;
    });

  // ─── Suspender y reactivar ──────────────────────────────────────────────────────
  /** La respuesta de publicar o guardar: el aviso de arriba, o a donde se fue. */
  const loQueContesta = async (t) => {
    const alerta = t.page.locator('[data-testid="publicar-header"] [role="alert"]').first();
    const inicio = t.page.url();
    for (let i = 0; i < 50; i++) {
      if ((await alerta.count()) && (await alerta.innerText()).trim()) return (await alerta.innerText()).replace(/\s+/g, " ").trim();
      if (t.page.url() !== inicio) return `(paso a ${rutaCorta(t.page.url())})`;
      await t.page.waitForTimeout(300);
    }
    return "nada en 15 segundos";
  };
  await paso("Suspender pide la clave: vacia no deja, equivocada lo dice, buena suspende", A, async () => {
    await A.ir("/admin/moderation/users");
    const suya = fila(A, NEGOCIO);
    await A.revisar("cola-de-usuarios");
    await boton(suya, "Suspender autor").click();
    const dialogo = A.page.getByRole("dialog", { name: "Confirmar acción de seguridad" });
    await dialogo.waitFor();
    exigir(await dialogo.getByRole("button", { name: "Confirmar", exact: true }).isDisabled(), "deja confirmar sin clave");
    await conClave(A, "no-es-esta");
    const mala = await dialogo.getByRole("alert").innerText();
    exigir(!suspendida(vende), "se suspendio con la clave equivocada");
    await A.revisar("dialogo-de-clave", { completa: false });
    await conClave(A, CLAVE);
    const dice = await A.aviso(/Usuario suspendido/);
    exigir(suspendida(vende), "la base no dice que este suspendida");
    await A.quieta();
    return `${mala}; ${dice}; la tarjeta queda «${(await suya.innerText()).replace(/\s+/g, " ")}»`;
  });
  await paso("Suspendida: lo que ven los demas", R, async () => {
    falta(suspendida(vende));
    const visto = await dondeSeVe(R, mesa);
    await R.ir(`/vendedor/${vende.id}`);
    const tienda = await R.textoVisible("main");
    await R.ir(`/buscar/usuarios?q=${encodeURIComponent("Ñandú")}`);
    const personas = (await R.textoVisible("main")).includes(NEGOCIO) ? "sale" : "no sale";
    await R.ir(`/comunidades/${COMUNIDAD}`);
    const muro = (await R.textoVisible("main")).includes(TEXTO_MURO) ? "sigue" : "ya no sale";
    await R.ir("/rankings");
    const rankings = (await R.textoVisible("main")).includes(NEGOCIO) ? "sale" : "no sale";
    await R.ir("/favoritos");
    await R.revisar("favoritos-con-suspendida");
    const favoritos = (await R.textoVisible("main")).slice(0, 170);
    exigir(noSeVe(visto), `sus publicaciones se siguen viendo: ${enUna(visto)}`);
    return `${enUna(visto)}; tienda «${tienda.slice(0, 100)}»; buscando personas ${personas}; lo que publico en la comunidad ${muro}; en rankings ${rankings}; en Favoritos «${favoritos}»`;
  });
  await paso("Suspendida: quien tenia un chat con ella lo abre y toca su nombre", R, async () => {
    falta(suspendida(vende));
    await R.ir(`/chat/${CHAT}`);
    await R.page.waitForTimeout(1_000);
    await ver(R, "Chat con alguien suspendida", "body", 1_400);
    await R.revisar("chat-con-suspendida");
    // Con la cuenta suspendida la cabecera dice «Usuario» y ya no es un enlace: su tienda daria 404.
    const nombre = R.page.locator("main p:visible").filter({ hasText: /^Usuario$/ }).first();
    await nombre.waitFor();
    await R.page.getByRole("alert").filter({ hasText: "Esta conversación ya no está disponible." }).first().waitFor();
    const enlaces = await R.page.locator(`a[href*="/vendedor/${vende.id}"]:visible`).count();
    await nombre.click();
    await R.page.waitForTimeout(2_500);
    const nota = `se llama «Usuario», con ${enlaces} enlaces a su tienda; al tocarlo queda en ${rutaCorta(R.page.url())}: «${(await R.textoVisible("body")).slice(0, 110)}»`;
    exigir(enlaces === 0 && R.ruta === `/chat/${CHAT}` && !/404|no existe o fue movida/.test(nota), nota);
    return nota;
  });
  await paso("Suspendida: lo que encuentra quien administra al buscarla y al abrir su tienda", A, async () => {
    falta(suspendida(vende));
    await A.ir(`/admin/users?q=${encodeURIComponent(NEGOCIO)}`);
    const enUsuarios = (await fila(A, NEGOCIO).innerText()).replace(/\s+/g, " ");
    const r = await A.page.goto(`${BASE}/vendedor/${vende.id}`);
    await A.quieta();
    const nota = `en Usuarios: «${enUsuarios}»; su tienda (${r.status()}): «${(await A.textoVisible("main")).slice(0, 220)}»`;
    exigir(/suspendid|ocult/i.test(enUsuarios), `la lista de usuarios no dice que esta suspendida; ${nota}`);
    return nota;
  });
  await paso("Suspendida: quien le compra le escribe", R, async () => {
    falta(suspendida(vende));
    await R.ir(`/chat/${CHAT}`);
    const caja = R.page.getByPlaceholder(/Escribe/);
    if (!(await caja.count())) return `no hay donde escribir: «${(await R.textoVisible("body")).slice(-260)}»`;
    await caja.fill("¿Sigues ahí?");
    await R.page.getByRole("button", { name: "Enviar mensaje" }).click();
    await R.page.waitForTimeout(3_000);
    await R.revisar("escribirle-a-una-suspendida", { completa: false });
    const llego = cuantos(`public.messages where chat_id = ${lit(CHAT)} and texto = '¿Sigues ahí?'`);
    const dice = (await R.page.getByRole("alert").allInnerTexts()).join(" / ").replace(/\s+/g, " ");
    await V.ir(`/chat/${CHAT}`);
    const leLlega = (await V.textoVisible("body")).includes("¿Sigues ahí?") ? "si" : "no";
    return `${llego ? "se guarda" : "no se guarda"}; quien escribe lee «${dice}»; a la suspendida le sale: ${leLlega}`;
  });
  await paso("Suspendida: que se le dice a ella en cada pantalla", V, async () => {
    falta(suspendida(vende));
    const dicho = [];
    for (const ruta of ["/", "/perfil", "/seller", "/seller/listings", "/vender", "/chat", `/chat/${CHAT}`, "/notificaciones", "/configuracion"]) {
      await V.ir(ruta);
      const texto = await V.textoVisible("body");
      const aviso = /[^.]*(?:en revisión|suspendid)[^.]*\./i.exec(texto)?.[0]?.trim().slice(-140);
      dicho.push(`${ruta.replace(CHAT, "<id>")}: ${aviso ? `«${aviso}»` : "nada"}`);
    }
    await V.ir("/seller");
    await V.revisar("suspendida-seller");
    const mudos = await V.page.locator("a[href]").evaluateAll((l) => l.filter((a) => a.getClientRects().length && !(a.getAttribute("aria-label") || a.innerText || a.title).trim()).map((a) => a.outerHTML.replace(/\s+/g, " ").slice(0, 150)));
    if (mudos.length) console.log(`      enlaces sin nombre en /seller: ${mudos.join(" || ")}`);
    await V.ir("/vender");
    await ver(V, "Publicar, con la cuenta suspendida", "body", 1_800);
    return `${dicho.join("; ")}; avisos: ${avisosDe(vende)}`;
  });
  await paso("Suspendida: escribe en el chat", V, async () => {
    falta(suspendida(vende));
    await V.ir(`/chat/${CHAT}`);
    const caja = V.page.getByPlaceholder(/Escribe/);
    if (!(await caja.count())) return `no hay donde escribir: «${(await V.textoVisible("body")).slice(-260)}»`;
    await caja.fill("¿Me lees?");
    await V.page.getByRole("button", { name: "Enviar mensaje" }).click();
    await V.page.waitForTimeout(4_000);
    await V.revisar("suspendida-escribe", { completa: false });
    const llego = cuantos(`public.messages where chat_id = ${lit(CHAT)} and texto = '¿Me lees?'`);
    const fallo = await V.page.getByRole("alert").allInnerTexts();
    exigir(llego === 0, "el mensaje se guardo");
    return `no se guarda; en pantalla: ${JSON.stringify(fallo).replace(/\\n/g, " ")}; avisos flotantes: ${JSON.stringify(V.avisos.slice(-2))}`;
  });
  await paso("Suspendida: publica en el muro de su comunidad", V, async () => {
    falta(suspendida(vende), COMUNIDAD);
    await V.ir(`/comunidades/${COMUNIDAD}`);
    const muro = V.page.locator('section[aria-label="Muro"]');
    const caja = muro.getByRole("textbox").first();
    if (!(await caja.count())) return `no hay donde escribir: «${(await V.textoVisible("main")).slice(0, 240)}»`;
    await caja.fill(`¿Alguien me recomienda un plomero? ${SUF}`);
    V.leidos = V.avisos.length;
    await boton(muro, "Publicar").click();
    await V.page.waitForTimeout(4_000);
    const lee = [...V.avisos.slice(V.leidos), ...(await enAvisosFijos(V))];
    const enBase = cuantos(`public.community_posts where author_id = ${lit(vende.id)} and cuerpo like '¿Alguien me recomienda%'`);
    const nota = `guardadas ${enBase}; lee ${JSON.stringify(lee)}; en la caja ${(await caja.inputValue().catch(() => "")) ? "sigue lo escrito" : "ya no esta lo escrito"}`;
    exigir(lee.some((x) => /suspendid|cuenta/i.test(x)), `no le dice que es por su cuenta: ${nota}`);
    return nota;
  });
  await paso("Suspendida: guarda un cambio en su publicacion", V, async () => {
    falta(suspendida(vende), mesa);
    await V.ir(`/vender/${mesa.id}/editar`);
    const titulo = V.page.locator("#titulo");
    await titulo.waitFor();
    await titulo.fill(`${mesa.titulo} nueva`);
    await V.page.getByRole("button", { name: "Guardar", exact: true }).first().click();
    const dice = await loQueContesta(V);
    const nota = `lee «${dice}»; en la base se llama «${una(`select titulo from public.products_services where id = ${lit(mesa.id)}`).titulo}»`;
    exigir(/suspendid|cuenta/i.test(dice), `no le dice que es por su cuenta: ${nota}`);
    return nota;
  });
  await paso("Suspendida: llena una publicacion entera y la manda", V, async () => {
    falta(suspendida(vende));
    const titulo = `Rosca de reyes ${SUF}`;
    await V.ir("/vender");
    await V.page.locator("form[data-navigation-ready]").waitFor();
    const avisaAntes = /suspendid|en revisión/i.test(await V.textoVisible("body")) ? "avisa al abrir" : "no avisa al abrir";
    await V.page.locator("#titulo").fill(titulo);
    await V.page.locator("#precio").fill("120");
    const buscador = V.page.getByPlaceholder("Buscar categoría...");
    if (!(await buscador.isVisible())) await V.page.getByRole("button", { name: /^Selecciona una categoría$/ }).click();
    await buscador.fill("postre");
    await V.page.getByRole("button", { name: /^Dulces y Postres/ }).first().click();
    await boton(V.page, "Quitar Dulces y Postres").waitFor();
    await V.page.getByLabel("Busca una ubicación…").fill("parque");
    await V.page.getByRole("button", { name: /^Parque de prueba/ }).first().click();
    await V.page.getByRole("button", { name: /Quitar ubicación/ }).waitFor();
    await V.page.locator('[data-interaccion-control="publicar"]').click();
    await boton(V.page, "Publicar así").click();
    const dice = await loQueContesta(V);
    await V.revisar("suspendida-publica", { completa: false });
    const nota = `${avisaAntes}; al publicar lee «${dice}»; en la base ${cuantos(`public.products_services where titulo = ${lit(titulo)}`)}`;
    exigir(/suspendid|cuenta/i.test(dice), `no le dice que es por su cuenta: ${nota}`);
    return nota;
  });
  await paso("Reactivar: vuelve todo, y la persona puede escribir", A, async () => {
    falta(suspendida(vende));
    await A.ir("/admin/moderation/users");
    await boton(fila(A, NEGOCIO), "Restaurar autor").click();
    await conClave(A, CLAVE);
    const dice = await A.aviso(/Usuario restaurado/);
    exigir(!suspendida(vende), "sigue suspendida en la base");
    await A.quieta();
    const tarjeta = (await fila(A, NEGOCIO).innerText()).replace(/\s+/g, " ");
    await boton(fila(A, NEGOCIO), "Resolver sin suspender").click();
    await A.aviso(/Reporte resuelto sin suspender la cuenta\./);
    const visto = await dondeSeVe(R, mesa);
    await V.ir(`/chat/${CHAT}`);
    await V.page.getByPlaceholder(/Escribe/).fill("Ya estoy de vuelta");
    await V.page.getByRole("button", { name: "Enviar mensaje" }).click();
    await V.page.waitForTimeout(2_500);
    const llego = cuantos(`public.messages where chat_id = ${lit(CHAT)} and texto = 'Ya estoy de vuelta'`);
    exigir(seVeEnTodo(visto) && llego === 1, `${enUna(visto)}; mensajes guardados ${llego}`);
    return `${dice}; «${tarjeta}»; ${enUna(visto)}; avisos a ella: ${avisosDe(vende)}`;
  });

  await paso("Reportar otra vez a alguien cuyo reporte ya se cerro, por algo nuevo", R, async () => {
    falta(!suspendida(vende));
    const antes = filas(`select status::text s from public.reports where target_id = ${lit(vende.id)} and reporter_id = ${lit(reporta.id)}`).map((f) => f.s).join(",");
    await R.ir(`/vendedor/${vende.id}`);
    await menuReportar(R, R.page.locator('button[aria-label="Más opciones"]:visible').first());
    const dice = await reportar(R, { motivo: "Acoso", texto: "Ahora me está amenazando por mensaje" });
    const abiertos = cuantos(`public.reports where target_id = ${lit(vende.id)} and status in ('pending', 'reviewed')`);
    const nota = `el anterior esta ${antes}; lee «${dice}»; reportes abiertos sobre esa persona en la base: ${abiertos}`;
    exigir(abiertos > 0, `el nuevo no llega a nadie: ${nota}`);
    return nota;
  });
  await paso("Dos a la vez: una suspende y la otra, con la pantalla vieja, toca «Resolver sin suspender»", A, async () => {
    falta(mesa);
    await reportarRapido(N, "user", tercera.id, "fake_profile", "No es su foto");
    await Promise.all([A.ir("/admin/moderation/users"), B.ir("/admin/moderation/users")]);
    await boton(fila(B, "Tania Tercera"), "Suspender autor").click();
    await conClave(B, CLAVE);
    await B.aviso(/Usuario suspendido/);
    exigir(suspendida(tercera), "la base no dice que este suspendida");
    const dice = await loQueDice(A, () => boton(fila(A, "Tania Tercera"), "Resolver sin suspender").click());
    const sigue = suspendida(tercera);
    const { status } = reporteDe(tercera.id);
    const nota = `la segunda lee «${dice}»; en la base la cuenta esta ${sigue ? "suspendida" : "activa"} y el reporte ${status}`;
    // El aviso cuenta lo que hizo ella (cerrar el reporte), sin decir que la cuenta este activa.
    exigir(sigue && status === "resolved" && /Reporte resuelto sin suspender la cuenta\./.test(dice), nota);
    return nota;
  });
  await paso("Suspendida quien solo compra: que lee al querer contactar a alguien", T, async () => {
    falta(mesa, suspendida(tercera));
    const dicho = [];
    for (const ruta of ["/", "/perfil", "/notificaciones", "/configuracion"]) {
      await T.ir(ruta);
      dicho.push(`${ruta}: ${/[^.]*(?:en revisión|suspendid)[^.]*/i.exec(await T.textoVisible("body"))?.[0]?.trim().slice(-120) ?? "nada"}`);
    }
    const toca = async (control) => {
      await T.ir(`/${mesa.categoria}/${mesa.slug}`);
      T.leidos = T.avisos.length;
      await T.page.locator(`[data-interaccion-control="${control}"]`).filter({ visible: true }).first().click();
      await T.page.waitForTimeout(4_500);
      await T.revisar(`suspendida-toca-${control}`, { completa: false });
      return `queda en ${rutaCorta(T.page.url())} y lee ${JSON.stringify([...T.avisos.slice(T.leidos), ...(await enAvisosFijos(T))])}`;
    };
    const contactar = await toca("mensaje");
    const comprar = await toca("comprar");
    const nota = `${dicho.join("; ")}; al contactar ${contactar}; al comprar ${comprar}`;
    exigir(/suspendid/i.test(contactar) && /suspendid/i.test(comprar), `no le dice por que: ${nota}`);
    return nota;
  });
  await paso("Reactivar desde «Contenido oculto», con su reporte ya cerrado", B, async () => {
    falta(suspendida(tercera));
    await B.ir("/admin/moderation/hidden");
    const suya = fila(B, "Tania Tercera");
    const tarjeta = (await suya.innerText()).replace(/\s+/g, " ");
    await B.revisar("ocultos-con-una-cuenta");
    await suya.getByLabel("Clave de seguridad del panel").fill(CLAVE);
    await boton(suya, "Restaurar cuenta").click();
    const dice = await B.aviso(/Cuenta restaurada/);
    exigir(!suspendida(tercera), "sigue suspendida en la base");
    return `«${tarjeta}»; ${dice}`;
  });

  // ─── Varios reportes de lo mismo, y seguridad infantil ──────────────────────────
  await paso("Tres reportes de personas distintas ocultan solos; desestimar uno, que pasa con los otros", A, async () => {
    falta(tres);
    for (const [t, texto] of [[R, "No sirve"], [N, "Es otra lámpara"], [T, "Engaña"]]) await reportarRapido(t, "listing", tres.id, "fraud_or_scam", texto);
    exigir(oculta(tres), "con tres reportes no se oculto");
    await A.ir("/admin/moderation/listings");
    const suyas = A.page.locator("div.rounded-lg.border").filter({ hasText: tres.titulo });
    const antes = await suyas.count();
    const botones = await suyas.first().getByRole("button").allInnerTexts();
    const [otra] = await Promise.all([A.ctx.waitForEvent("page"), suyas.first().locator('a[target="_blank"]').first().click()]);
    await otra.waitForLoadState("networkidle").catch(() => {});
    const abre = (await otra.locator("body").innerText()).replace(/\s+/g, " ");
    await otra.close();
    await boton(suyas.first(), "Desestimar y restaurar").click();
    const dice = await A.aviso(/Reporte desestimado|sigue abierto/);
    await A.quieta();
    const despues = await suyas.count();
    const abiertos = cuantos(`public.reports where target_id = ${lit(tres.id)} and status = 'pending'`);
    return `${antes} tarjetas (${botones.join(" / ")}); lo oculto ${abre.includes(tres.titulo) ? "se abre" : `no se abre: «${abre.slice(0, 120)}»`}; ${dice}; quedan ${despues} tarjetas, ${abiertos} abiertos en la base; oculta: ${oculta(tres)}`;
  });
  await paso("Ya se desestimo y se restauro: un reporte mas no la vuelve a ocultar sola", A, async () => {
    falta(tres && !oculta(tres));
    const abiertos = cuantos(`public.reports where target_id = ${lit(tres.id)} and status = 'pending'`);
    await reportarRapido(W, "listing", tres.id, "spam", "No me gustó");
    const nota = `quedaban ${abiertos} de los reportes que ya se habian visto; con uno nuevo queda oculta: ${oculta(tres)}`;
    exigir(!oculta(tres), nota);
    return nota;
  });
  await paso("Quien administra no cierra un reporte sobre lo suyo", B, async () => {
    hacerVendedora(socio);
    const suyo = publicacionDe(socio, { titulo: `Libro usado ${SUF}`, precio: 60 });
    await reportarRapido(T, "listing", suyo.id, "spam", "Lo publica a cada rato");
    await B.ir("/admin/moderation/listings");
    await boton(fila(B, suyo.titulo), "Desestimar").click();
    const dice = await B.aviso(/./);
    exigir(reporteDe(suyo.id).status === "pending", `lo cerro: ${dice}`);
    await A.ir("/admin/moderation/listings");
    await boton(fila(A, suyo.titulo), "Desestimar").click();
    await A.aviso(/Reporte desestimado/);
    exigir(/propio/.test(dice), `no le dice por que: ${dice}`);
    return dice;
  });
  await paso("La duena elimina lo reportado antes de que lo revisen", A, async () => {
    const borrada = publicacionDe(vende, { titulo: `Taza rota ${SUF}`, precio: 40 });
    await reportarRapido(T, "listing", borrada.id, "fraud_or_scam", "Me vendió una igual y llegó rota");
    await V.ir("/seller/listings");
    const suya = V.page.getByText(borrada.titulo, { exact: true }).first().locator("xpath=ancestor::*[.//button[@aria-label='Eliminar publicación']][1]");
    await suya.getByRole("button", { name: "Eliminar publicación" }).first().click();
    await V.page.getByRole("dialog", { name: "¿Eliminar esta publicación?" }).getByRole("button", { name: "Eliminar publicación" }).click();
    const estado = () => una(`select estatus::text e from public.products_services where id = ${lit(borrada.id)}`)?.e ?? "ya no esta";
    for (let i = 0; i < 40 && estado() === "disponible"; i++) await V.page.waitForTimeout(300);
    exigir(estado() !== "disponible", "no se elimino");
    await A.ir("/admin/moderation/listings");
    const tarjeta = fila(A, "Me vendió una igual y llegó rota");
    const texto = (await tarjeta.innerText()).replace(/\s+/g, " ");
    const enlace = tarjeta.locator('a[target="_blank"]').first();
    let abre = "sin enlace";
    if (await enlace.count()) {
      const r = await A.page.request.get(`${BASE}${await enlace.getAttribute("href")}`);
      abre = `${r.status()}, ${(await r.text()).includes(borrada.titulo) ? "se lee" : "no se lee"}`;
    }
    await boton(tarjeta, "Resolver y ocultar").click();
    const dice = await A.aviso(/./);
    return `en la base queda ${estado()}; la cola dice «${texto}»; al abrirla: ${abre}; al resolver: ${dice}`;
  });
  await paso("Una reseña ofensiva: la vendedora la reporta, se oculta y se regresa", A, async () => {
    const COMENTARIO = `Son unos rateros ${SUF}`;
    comoPersona(reporta.id, `select public.publicar_resena_local(${lit(vende.id)}, 1, ${lit(COMENTARIO)});`);
    comoPersona(vecina.id, `select public.publicar_resena_local(${lit(vende.id)}, 5, 'Muy buen pan');`);
    const calificacion = () => una(`select average_rating::float8 c, reviews_count n from public.profiles where id = ${lit(vende.id)}`);
    const enTienda = async (t) => {
      await t.ir(`/vendedor/${vende.id}`);
      await t.page.getByRole("button", { name: /^Reseñas/ }).first().click();
      await t.page.waitForTimeout(800);
      return (await t.textoVisible("main")).includes(COMENTARIO) ? "si" : "no";
    };
    const enLasSuyas = async () => {
      await V.ir("/seller/reviews");
      return (await V.textoVisible("main")).includes(COMENTARIO) ? "si" : "no";
    };
    const mira = async () => ({ "otra persona": await enTienda(T), "quien la escribio": await enTienda(R), "la vendedora en Mis reseñas": await enLasSuyas(), calificacion: JSON.stringify(calificacion()) });
    const antes = await mira();
    await V.ir("/perfil?tab=reviews");
    const suya = V.page.getByText(COMENTARIO).first().locator("xpath=ancestor::*[.//button[@aria-label='Reportar reseña']][1]");
    await menuReportar(V, suya.getByRole("button", { name: "Reportar reseña" }).first());
    const dice = await reportar(V, { motivo: "Acoso", texto: "Nunca me compró nada" });
    await A.ir("/admin/moderation/reviews");
    const tarjeta = (await fila(A, COMENTARIO).innerText()).replace(/\s+/g, " ");
    await A.revisar("cola-de-resenas");
    await boton(fila(A, COMENTARIO), "Resolver y ocultar").click();
    await A.aviso(/Resuelto y ocultado/);
    const mientras = await mira();
    await A.ir("/admin/moderation/hidden");
    await boton(fila(A, COMENTARIO), "Restaurar reseña").click();
    await A.aviso(/Reseña restaurada/);
    const despues = await mira();
    console.log(`      ${dice}\n      tarjeta: ${tarjeta}\n      antes: ${enUna(antes)}\n      oculta: ${enUna(mientras)}\n      al regresar: ${enUna(despues)}\n      avisos a la vendedora: ${avisosDe(vende)}`);
    exigir(antes["otra persona"] === "si" && mientras["otra persona"] === "no" && despues["otra persona"] === "si", "no se oculto o no volvio");
    exigir(antes.calificacion === despues.calificacion && antes.calificacion !== mientras.calificacion, "la calificacion no siguio a las reseñas");
    exigir(mientras["la vendedora en Mis reseñas"] === "no", "oculta para todos, y a la vendedora que la reporto le sigue saliendo igual en Mis reseñas");
    return "se oculto y se regreso";
  });
  await paso("Una comunidad o una solicitud entera: hay como reportarla o quitarla", T, async () => {
    falta(COMUNIDAD);
    const solicitudDe = insertar(`insert into public.purchase_requests (buyer_id, title, description, ubicacion_geo, expires_at)
      values (${lit(vecina.id)}, ${lit(`Busco una bici ${SUF}`)}, 'Barata y en buen estado', st_setsrid(st_makepoint(${PUEBLA.lng}, ${PUEBLA.lat}), 4326)::geography, now() + interval '5 days')`);
    const controles = async () => [...new Set(await T.page.locator('button:visible, a[href]:visible, [role="menuitem"]:visible').evaluateAll((l) => l.map((e) => (e.getAttribute("aria-label") || e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 40)).filter(Boolean)))];
    await T.ir(`/comunidades/${COMUNIDAD}`);
    const deComunidad = await controles();
    await T.ir(`/solicitudes/${solicitudDe}`);
    const titulo = (await T.textoVisible("body")).includes(`Busco una bici ${SUF}`);
    const deSolicitud = await controles();
    await T.revisar("solicitud-de-otra-persona");
    await A.ir("/admin/comunidades");
    const delPanel = await A.page.locator("main li").filter({ hasText: NOMBRE_COMUNIDAD }).getByRole("button").allInnerTexts();
    const porLaRuta = [];
    for (const tipo of ["community", "purchase_request", "request"]) porLaRuta.push(`${tipo} ${(await pedirReporte(T, tipo, COMUNIDAD, "spam")).status()}`);
    console.log(`      en la comunidad: ${deComunidad.join(" | ")}\n      en la solicitud (${titulo ? "se lee" : "no se lee"}): ${deSolicitud.join(" | ")}\n      en el panel, por comunidad: ${delPanel.join(", ")}\n      /api/reports: ${porLaRuta.join(", ")}`);
    exigir(deComunidad.some((x) => /reportar(?! publicación)/i.test(x)) && deSolicitud.some((x) => /reportar/i.test(x)), `no hay con que reportarlas, y en el panel la comunidad solo trae: ${delPanel.join(", ")}`);
    return "se pueden reportar";
  });
  await paso("Seguridad infantil: se oculta al primer reporte y pasa a lo critico", N, async () => {
    falta(nino);
    await abrirReporteDeFicha(N, nino);
    const { hoja, enviar } = await llenarReporte(N, { motivo: "Seguridad infantil", texto: "Las fotos no están bien" });
    const advierte = await hoja.getByText(/revisión prioritaria/).innerText();
    await enviar.click();
    const dice = await N.aviso(/Tu reporte fue enviado/);
    exigir(oculta(nino), "no se oculto al primer reporte");
    await A.ir("/admin/moderation");
    const aviso = /\d+ reportes? críticos?[^.]*/i.exec(await A.textoVisible("main"))?.[0] ?? "sin aviso";
    await A.ir("/admin/moderation/critical");
    await ver(A, "Reportes criticos", "main", 2_600);
    await A.revisar("criticos");
    const enlaces = await A.page.locator("main a[href]").evaluateAll((l) => l.map((a) => a.getAttribute("href")));
    return `«${advierte.slice(0, 90)}…»; ${dice}; moderacion dice «${aviso}»; enlaces en criticos: ${enlaces.join(", ")}`;
  });
  await paso("La moderadora no puede cerrar lo de seguridad infantil", M, async () => {
    falta(nino);
    await M.ir("/admin/moderation/listings");
    const suya = fila(M, nino.titulo);
    const texto = (await suya.innerText()).replace(/\s+/g, " ");
    const activos = await suya.getByRole("button").evaluateAll((l) => l.filter((b) => !b.disabled).map((b) => b.innerText));
    await M.revisar("moderadora-seguridad-infantil");
    exigir(activos.length === 0, `puede tocar: ${activos.join(", ")}`);
    return texto;
  });
  await paso("Marcar como denunciado: pide folio y clave, y pasa al historial", A, async () => {
    falta(nino);
    await A.ir("/admin/moderation/critical");
    const forma = A.page.locator("form").filter({ hasText: "Marcar denuncia presentada" }).first();
    const listo = forma.getByRole("button", { name: "Marcar como denunciado" });
    const vacio = await listo.isDisabled();
    await forma.getByLabel("Folio o expediente").fill("FGR/PUE/ñ-001");
    const sinClave = await listo.isDisabled();
    await forma.getByLabel("Notas de la denuncia").fill("Se llamó a la policía cibernética");
    await forma.getByLabel("Clave de seguridad del panel").fill(CLAVE);
    await B.ir("/admin/moderation/critical");
    await listo.click();
    const dice = await A.aviso(/Marcado como denunciado/);
    await A.quieta();
    const queda = await A.textoVisible("main");
    exigir(vacio && sinClave, "deja mandar sin folio o sin clave");
    exigir(oculta(nino), "se volvio a ver");
    const estado = reporteDe(nino.id).status;
    await A.ir("/admin/moderation/listings");
    const enCola = (await fila(A, nino.titulo).count()) ? "sigue en la cola de productos" : "ya no esta en la cola";
    return `${dice}; «${queda.slice(-160)}»; el reporte queda ${estado} y ${enCola}`;
  });

  // ─── 6. Dos administran lo mismo ────────────────────────────────────────────────
  await paso("Dos a la vez: la otra, con la pantalla vieja, registra la misma denuncia con otro folio", B, async () => {
    falta(nino);
    const forma = B.page.locator("form").filter({ hasText: "Marcar denuncia presentada" }).first();
    await forma.getByLabel("Folio o expediente").fill("FGR/PUE/otro-002");
    await forma.getByLabel("Clave de seguridad del panel").fill(CLAVE);
    const dice = await loQueDice(B, () => boton(forma, "Marcar como denunciado").click());
    const { folio } = una(`select c.authority_notification_reference folio from public.critical_reports c join public.reports r on r.id = c.report_id where r.target_id = ${lit(nino.id)}`);
    const nota = `la segunda lee «${dice}»; en la base queda el folio ${folio}`;
    exigir(folio === "FGR/PUE/ñ-001", `se cambio el primer folio: ${nota}`);
    exigir(/\bya\b/i.test(dice), `no le dice que ya se denuncio: ${nota}`);
    return nota;
  });
  await paso("Dos a la vez: una oculta y la otra, con la pantalla vieja, desestima", B, async () => {
    falta(doble1);
    await reportarRapido(N, "listing", doble1.id, "spam", "Repetida");
    await Promise.all([A.ir("/admin/moderation/listings"), B.ir("/admin/moderation/listings")]);
    await boton(fila(A, doble1.titulo), "Resolver y ocultar").click();
    await A.aviso(/Resuelto y ocultado/);
    await boton(fila(B, doble1.titulo), "Desestimar").click();
    const dice = await B.aviso(/./);
    const estado = reporteDe(doble1.id);
    const nota = `la segunda lee «${dice}»; el reporte quedo ${estado.status}, firmado por ${estado.reviewed_by === socio.id ? "la segunda" : "la primera"}, y la publicacion ${oculta(doble1) ? "oculta" : "visible"}`;
    exigir(/Este reporte ya estaba cerrado\./.test(dice) && estado.status === "resolved" && estado.reviewed_by === jefa.id && oculta(doble1), nota);
    return nota;
  });
  await paso("Dos a la vez: una desestima y la otra, con la pantalla vieja, oculta", B, async () => {
    falta(doble2);
    await reportarRapido(N, "listing", doble2.id, "spam", "Repetida");
    await Promise.all([A.ir("/admin/moderation/listings"), B.ir("/admin/moderation/listings")]);
    await boton(fila(A, doble2.titulo), "Desestimar").click();
    await A.aviso(/Reporte desestimado/);
    await boton(fila(B, doble2.titulo), "Resolver y ocultar").click();
    const dice = await B.aviso(/./);
    const estado = reporteDe(doble2.id);
    const nota = `la segunda lee «${dice}»; el reporte quedo ${estado.status}, firmado por ${estado.reviewed_by === socio.id ? "la segunda" : "la primera"}, y la publicacion ${oculta(doble2) ? "oculta" : "visible"}`;
    exigir(/Este reporte ya estaba cerrado\./.test(dice) && estado.status === "dismissed" && estado.reviewed_by === jefa.id && !oculta(doble2), nota);
    return nota;
  });

  // ─── Lo mismo a 375 y en modo oscuro ────────────────────────────────────────────
  await paso("En el telefono: atender un reporte de principio a fin", P, async () => {
    falta(movil);
    await reportarRapido(T, "listing", movil.id, "illegal_product", "La maceta es de un parque");
    await P.ir("/");
    const entrada = P.page.locator('a[aria-label="Panel de admin"]:visible').first();
    await entrada.click();
    await P.page.waitForURL(/\/admin$/);
    await P.revisar("telefono-portada");
    await contraste(P, "telefono-portada");
    await P.page.getByRole("link", { name: /Reportes por revisar/ }).click();
    await P.page.waitForURL(/\/admin\/moderation$/);
    await P.page.getByRole("link", { name: /Productos reportados/ }).click();
    await P.page.waitForURL(/\/listings$/);
    await P.quieta();
    await P.revisar("telefono-cola-de-productos");
    await contraste(P, "telefono-cola-de-productos");
    await boton(fila(P, movil.titulo), "Resolver y ocultar").dblclick();
    await P.aviso(/Resuelto y ocultado/);
    exigir(oculta(movil), "no quedo oculta");
    await P.page.waitForTimeout(1_500);
    const avisados = P.avisos.filter((a) => /Resuelto y ocultado/.test(a)).length;
    await P.page.goBack();
    await P.quieta();
    const alVolver = (await P.textoVisible("main")).slice(0, 200);
    await P.ir("/admin/moderation/hidden");
    await P.revisar("telefono-ocultos");
    await contraste(P, "telefono-ocultos");
    await boton(fila(P, movil.titulo), "Restaurar producto").click();
    await P.aviso(/Producto restaurado/);
    exigir(!oculta(movil), "no volvio");
    return `con doble toque salen ${avisados} avisos; al regresar con atras: «${alVolver}»`;
  });
  for (const [ruta, nombre] of [["/admin/moderation/users", "usuarios-reportados"], ["/admin/moderation/critical", "criticos"], ["/admin/users", "usuarios"], ["/admin/comunidades", "comunidades"], ["/admin/estadisticas", "estadisticas"], ["/admin/estadisticas?seccion=general", "generales"], ["/admin/estadisticas?seccion=categorias", "categorias"]])
    await paso(`En el telefono, modo oscuro: ${ruta}`, P, async () => {
      if (nombre === "usuarios-reportados") await reportarRapido(N, "user", vende.id, "harassment", "Me escribe a cada rato y no para, aunque ya le dije que no me interesa comprar nada de su tienda");
      await P.ir(ruta);
      await P.revisar(`telefono-${nombre}`);
      const flojos = await contraste(P, `telefono-${nombre}`);
      if (nombre === "usuarios-reportados") {
        await boton(fila(P, NEGOCIO), "Suspender autor").click();
        await P.revisar("telefono-clave", { completa: false });
        await contraste(P, "telefono-clave");
        await P.page.getByRole("button", { name: "Cancelar" }).click();
      }
      return flojos.length ? `letra poco visible: ${flojos.join(" | ")}` : "";
    });

  await paso("La moderadora ante una cuenta reportada: sabe que suspender es de un admin", M, async () => {
    falta(reporteDe(vende.id, vecina)?.status === "pending");
    await M.ir("/admin/moderation/users");
    const suya = fila(M, NEGOCIO);
    const nota = `«${(await suya.innerText()).replace(/\s+/g, " ")}»; puede tocar: ${(await suya.getByRole("button").allInnerTexts()).join(", ")}`;
    await M.revisar("moderadora-cuenta-reportada");
    exigir(/admin/i.test(await M.textoVisible("main")), `nada le dice que suspender la cuenta lo hace un admin: ${nota}`);
    return nota;
  });

  // ─── 3. Verificaciones ──────────────────────────────────────────────────────────
  const solicitud = () => una(`select status::text, reviewer_note, document_type, selfie_url is not null s, ine_front_url is not null f, ine_back_url is not null r from public.seller_verification where user_id = ${lit(verifica.id)} order by created_at desc limit 1`);
  const rutasDeFotos = (quien) => una(`select selfie_url selfie, ine_front_url ine_front, ine_back_url ine_back from public.seller_verification where user_id = ${lit(quien.id)} order by created_at desc limit 1`) ?? {};
  const fotoDe = (color) => ({ name: "Identificación ñ.png", mimeType: "image/png", buffer: png(1200, 800, color) });
  const subir = async (t, cual, color, quien = verifica) => {
    const antes = rutasDeFotos(quien)[cual] ?? null;
    await t.page.locator(`#file-upload-${cual}`).setInputFiles(fotoDe(color));
    for (let i = 0; i < 60 && (rutasDeFotos(quien)[cual] ?? null) === antes; i++) await t.page.waitForTimeout(500);
    exigir((rutasDeFotos(quien)[cual] ?? null) !== antes, `no subio ${cual}: ${(await t.textoVisible("main")).slice(0, 500)}`);
    await t.page.getByText(/^(?:Preparando la foto…|Procesando\.\.\.)$/).first().waitFor({ state: "hidden", timeout: 40_000 });
    await t.quieta();
  };
  const darPermiso = async (t) => {
    const casilla = t.page.getByRole("checkbox").first();
    await casilla.click();
    for (let i = 0; i < 40 && (await casilla.count()) && !(await casilla.isChecked()); i++) await t.page.waitForTimeout(300);
  };
  await paso("La vendedora manda su verificacion desde el telefono", W, async () => {
    await W.ir("/seller/verificacion");
    await ver(W, "Verificacion sin empezar", "main", 2_200);
    await W.revisar("verificacion-vacia");
    await W.page.getByRole("checkbox").first().waitFor();
    await W.page.locator("#file-upload-selfie").setInputFiles(fotoDe([40, 90, 160]));
    const sinPermiso = await W.page.getByText(/necesitas aceptar/).first().innerText();
    exigir(!solicitud(), "subio la foto sin su permiso");
    await darPermiso(W);
    await W.page.locator("#file-upload-selfie").setInputFiles({ name: "recibo.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 recibo") });
    const noEsFoto = await W.page.getByText(/no tiene un formato/).first().innerText();
    await subir(W, "selfie", [40, 90, 160]);
    const aMedias = await W.textoVisible("main");
    await A.ir("/admin/verifications");
    const incompleta = (await fila(A, TALLER).innerText().catch(() => "no sale")).replace(/\s+/g, " ");
    await A.ir("/admin");
    const portada = (await A.page.getByRole("list", { name: "Cola administrativa" }).innerText()).replace(/\s+/g, " ");
    await subir(W, "ine_front", [160, 90, 40]);
    await subir(W, "ine_back", [60, 160, 60]);
    await W.page.waitForTimeout(1_500);
    await W.revisar("verificacion-enviada");
    const s = solicitud();
    console.log(`      sin permiso: «${sinPermiso}»; con un PDF: «${noEsFoto}»\n      a medias: «${aMedias.slice(0, 330)}»\n      a medias, en el panel: «${incompleta}»; la portada: «${portada}»\n      avisos a quien administra: ${avisosDe(jefa)}`);
    exigir(s?.s && s.f && s.r, `la base tiene ${JSON.stringify(s)}`);
    return `al final «${(await W.textoVisible("main")).slice(0, 330)}»; en la base ${s.status}`;
  });
  const tarjetaDe = (t) => fila(t, TALLER);
  const mirarFotos = async (t) => {
    for (const cual of ["Selfie", "Frente", "Reverso"]) {
      const mini = tarjetaDe(t).locator(`button[aria-label="Ver ${cual} en grande"]`);
      await mini.scrollIntoViewIfNeeded();
      await t.page.waitForTimeout(700);
    }
  };
  await paso("Quien administra ve la solicitud y abre sus fotos", A, async () => {
    falta(solicitud());
    await A.ir("/admin");
    const cola = (await A.page.getByRole("list", { name: "Cola administrativa" }).innerText()).replace(/\s+/g, " ");
    exigir(/Verificaciones pendientes 1\b/.test(cola), `la portada dice: ${cola}`);
    await A.ir("/admin/verifications");
    await ver(A, "Verificaciones", "main", 1_800);
    await mirarFotos(A);
    await A.revisar("verificaciones");
    await contraste(A, "verificaciones");
    await tarjetaDe(A).locator('button[aria-label="Ver Frente en grande"]').click();
    const visor = A.page.getByRole("dialog");
    await visor.waitFor();
    await A.revisar("visor-de-documentos", { completa: false });
    const grande = await visor.locator("img").first().evaluate((i) => `${i.naturalWidth}x${i.naturalHeight} a ${Math.round(i.getBoundingClientRect().width)} px`);
    // Siguiente y anterior dan la vuelta completa, y cada documento carga su propia imagen.
    const mira = async () => {
      const texto = (await visor.innerText()).replace(/\s+/g, " ").trim();
      const foto = visor.locator("img").first();
      const [carga, src] = await foto.evaluate(async (i) => [await i.decode().then(() => i.naturalWidth > 0, () => false), i.src.split("?")[0]]);
      exigir(carga, `no carga la imagen de «${texto}»`);
      return { texto, src };
    };
    const vuelta = [await mira()];
    for (const cual of ["Documento siguiente", "Documento siguiente", "Documento siguiente", "Documento anterior"]) {
      await boton(visor, cual).click();
      await A.page.waitForTimeout(400);
      vuelta.push(await mira());
    }
    const orden = vuelta.map((d) => d.texto).join(" → ");
    const espera = [/^Frente 2 de 3/, /^Reverso 3 de 3/, /^Selfie 1 de 3/, /^Frente 2 de 3/, /^Selfie 1 de 3/];
    exigir(vuelta.every((d, i) => espera[i].test(d.texto)), `siguiente y anterior van: ${orden}`);
    exigir(new Set(vuelta.slice(0, 3).map((d) => d.src)).size === 3, "dos documentos ensenan la misma imagen");
    await A.page.keyboard.press("Escape");
    await visor.waitFor({ state: "hidden" });
    return `${cola}; el documento se ve ${grande}; ${orden}`;
  });
  const MOTIVO = "La foto del frente sale borrosa. Mándala otra vez, con más luz.";
  await paso("Rechazar con motivo, y la segunda persona se entera", B, async () => {
    falta(solicitud());
    await Promise.all([A.ir("/admin/verifications"), B.ir("/admin/verifications")]);
    await mirarFotos(B);
    await boton(tarjetaDe(A), "Rechazar").click();
    await tarjetaDe(A).getByPlaceholder("Motivo del rechazo...").fill(MOTIVO);
    await boton(tarjetaDe(A), "Confirmar rechazo").click();
    const dice = await A.aviso(/Verificación rechazada/);
    await A.quieta();
    exigir(solicitud().status === "rejected" && solicitud().reviewer_note === MOTIVO, `la base tiene ${JSON.stringify(solicitud())}`);
    await boton(tarjetaDe(B), "Aprobar").click();
    const alerta = tarjetaDe(B).getByRole("alert");
    await alerta.waitFor();
    const segunda = await alerta.innerText();
    exigir(solicitud().status === "rejected", "la segunda la aprobo encima");
    await B.revisar("verificacion-ya-decidida");
    return `${dice}; la cola queda «${(await A.textoVisible("main")).slice(0, 90)}»; la segunda lee «${segunda}»`;
  });
  await paso("La vendedora lee el motivo, en el aviso y en su pantalla", W, async () => {
    falta(solicitud());
    await W.ir("/notificaciones");
    await W.revisar("aviso-de-rechazo");
    const aviso = W.page.getByText(/fue rechazada/).first();
    const texto = (await aviso.innerText()).replace(/\s+/g, " ");
    await aviso.click();
    await W.page.waitForTimeout(2_000);
    await W.quieta();
    const lleva = W.ruta;
    await W.ir("/seller/verificacion");
    const pantalla = await W.textoVisible("main");
    await W.revisar("verificacion-rechazada");
    exigir(pantalla.includes(MOTIVO), `no dice el motivo: ${pantalla.slice(0, 400)}`);
    return `aviso «${texto}», al tocarlo abre ${lleva}; pantalla «${pantalla.slice(0, 460)}»`;
  });
  await paso("La vendedora corrige la foto y la manda otra vez", W, async () => {
    falta(solicitud()?.status === "rejected");
    await W.ir("/seller/verificacion");
    await subir(W, "ine_front", [200, 40, 90]);
    await W.page.waitForTimeout(1_500);
    await W.revisar("verificacion-corregida");
    exigir(solicitud().status === "pending", `la base tiene ${JSON.stringify(solicitud())}`);
    return `«${(await W.textoVisible("main")).slice(0, 420)}»; filas suyas: ${cuantos(`public.seller_verification where user_id = ${lit(verifica.id)}`)}`;
  });
  await paso("En el telefono: se aprueba la segunda vez, y la otra se entera", P, async () => {
    falta(solicitud()?.status === "pending");
    await A.ir("/admin/verifications");
    await mirarFotos(A);
    await P.ir("/admin/verifications");
    await ver(P, "Verificacion que vuelve", "main", 1_800);
    await mirarFotos(P);
    await P.revisar("telefono-verificaciones");
    await contraste(P, "telefono-verificaciones");
    await tarjetaDe(P).locator('button[aria-label="Ver Selfie en grande"]').click();
    await P.page.getByRole("dialog").waitFor();
    await P.revisar("telefono-visor", { completa: false });
    await P.page.getByRole("button", { name: "Cerrar" }).click();
    await boton(tarjetaDe(P), "Aprobar").click();
    const dice = await P.aviso(/Verificación aprobada/);
    exigir(solicitud().status === "approved", `la base tiene ${JSON.stringify(solicitud())}`);
    await boton(tarjetaDe(A), "Rechazar").click();
    await boton(tarjetaDe(A), "Confirmar rechazo").click();
    const alerta = tarjetaDe(A).getByRole("alert");
    await alerta.waitFor();
    exigir(solicitud().status === "approved", "la segunda la rechazo encima");
    return `${dice}; la segunda lee «${await alerta.innerText()}»`;
  });
  await paso("La insignia aparece en su tienda y en sus publicaciones, con su aviso", W, async () => {
    falta(solicitud()?.status === "approved");
    const suya = publicacionDe(verifica, { titulo: `Afinación de motor ${SUF}`, precio: 800, tipo: "servicio" });
    await W.ir("/seller/verificacion");
    const pantalla = (await W.textoVisible("main")).slice(0, 200);
    await R.ir(`/vendedor/${verifica.id}`);
    const tienda = await R.page.locator('main :is([aria-label*="erificad"], [title*="erificad"])').count() + (/Verificad/.test(await R.textoVisible("main")) ? 1 : 0);
    await R.revisar("tienda-verificada");
    await R.ir(`/${suya.categoria}/${suya.slug}`);
    const ficha = await R.page.locator('main :is([aria-label*="erificad"], [title*="erificad"])').count() + (/Verificad/.test(await R.textoVisible("main")) ? 1 : 0);
    exigir(tienda > 0 && ficha > 0, `insignias: tienda ${tienda}, ficha ${ficha}`);
    return `«${pantalla}»; avisos: ${avisosDe(verifica)}`;
  });

  await paso("Rechazar sin escribir el motivo: que lee la persona", V, async () => {
    await V.ir("/seller/verificacion");
    await darPermiso(V);
    for (const [cual, color] of [["selfie", [90, 90, 30]], ["ine_front", [30, 90, 90]], ["ine_back", [90, 30, 90]]]) await subir(V, cual, color, vende);
    await A.ir("/admin/verifications");
    await boton(fila(A, NEGOCIO), "Rechazar").click();
    await boton(fila(A, NEGOCIO), "Confirmar rechazo").click();
    const dice = await A.aviso(/./);
    await V.ir("/seller/verificacion");
    return `quien administra lee «${dice}»; a ella le llega ${avisosDe(vende, 1)}; su pantalla «${(await V.textoVisible("main")).slice(0, 330)}»`;
  });

  // ─── 3b. Borrar una foto de identidad y verificarse con credencial universitaria ───
  const papelera = (cual) => V.page.locator(`#file-upload-${cual}`).locator("xpath=ancestor::label/../button[@title='Eliminar']");
  const enElAlmacen = (rutas) => cuantos(`storage.objects where bucket_id = 'verification-documents' and name in (${rutas.map(lit).join(",")})`);
  const deVera = () => una(`select status::text, document_type tipo, university_name uni, selfie_url selfie, ine_front_url ine_front, ine_back_url ine_back from public.seller_verification where user_id = ${lit(vende.id)} order by created_at desc limit 1`);
  const conFotos = (s) => ["selfie", "ine_front", "ine_back"].filter((c) => s?.[c]);
  /** Espera a que la base quede como se pide; si no, dice que tiene. */
  const queQuede = async (condicion, que) => {
    for (let i = 0; i < 80; i++) {
      if (condicion(deVera())) return;
      await V.page.waitForTimeout(500);
    }
    const s = deVera();
    throw new Error(`${que}: ${JSON.stringify({ status: s?.status, tipo: s?.tipo, uni: s?.uni, fotos: conFotos(s) })}; en pantalla: ${(await V.textoVisible("main")).slice(0, 400)}`);
  };

  await paso("Vera borra la foto del reverso: se va del almacen y la pantalla la pide otra vez", V, async () => {
    const antes = deVera();
    falta(conFotos(antes).length === 3);
    exigir(enElAlmacen([antes.ine_back]) === 1, "antes de empezar, el archivo no estaba en el almacen");
    await V.ir("/seller/verificacion");
    const avisa = V.page.getByText(/Eliminamos el documento/).first();
    await V.tocarHasta(papelera("ine_back"), avisa);
    await queQuede((s) => !s.ine_back && s.selfie && s.ine_front && s.status === "pending", "no quedo sin el reverso");
    await V.quieta();
    await V.revisar("verificacion-sin-reverso");
    const pantalla = await V.textoVisible("main");
    exigir(/Falta subir: ine \(reverso\)/i.test(pantalla), `no dice cual falta: ${pantalla.slice(0, 400)}`);
    exigir(!(await papelera("ine_back").count()), "todavia ofrece borrar una foto que ya no esta");
    exigir(enElAlmacen([antes.ine_back]) === 0, "el archivo borrado sigue en el almacen");
    exigir(enElAlmacen([antes.selfie, antes.ine_front]) === 2, "se llevo tambien otra foto");
    return `«${pantalla.slice(0, 200)}»`;
  });

  const UNI = "Universidad Anáhuac";
  await paso("Vera cambia a credencial universitaria: cancelar no toca nada y aceptar borra las fotos", V, async () => {
    const antes = deVera();
    falta(conFotos(antes).length === 2);
    await V.ir("/seller/verificacion");
    const credencial = V.page.getByRole("button", { name: /Credencial Universitaria/ });
    const pregunta = V.page.getByRole("dialog", { name: "¿Estás seguro que quieres cambiar a credencial universitaria?" });
    await V.tocarHasta(credencial, pregunta);
    await V.revisar("verificacion-cambiar-de-documento", { completa: false });
    await boton(pregunta, "Cancelar").click();
    await pregunta.waitFor({ state: "hidden" });
    exigir(conFotos(deVera()).length === 2 && deVera().tipo === antes.tipo, `cancelar cambio algo: ${deVera().tipo}, ${conFotos(deVera())}`);
    exigir((await credencial.getAttribute("aria-pressed")) === "false", "cancelo y la pantalla quedo en credencial");
    await V.tocarHasta(credencial, pregunta);
    await boton(pregunta, "Sí, eliminar y cambiar").click();
    await queQuede((s) => !conFotos(s).length && s.tipo === "Credencial Universitaria", "no quedo como credencial y sin fotos");
    await pregunta.waitFor({ state: "hidden" });
    await V.quieta();
    exigir((await credencial.getAttribute("aria-pressed")) === "true", "acepto y la pantalla no cambio");
    exigir(enElAlmacen([antes.selfie, antes.ine_front]) === 0, "las fotos de la INE siguen en el almacen");
  });

  await paso("Vera manda su credencial de la Anahuac y quien administra la aprueba", V, async () => {
    falta(deVera()?.tipo === "Credencial Universitaria");
    await V.page.locator("main select").selectOption(UNI);
    for (const [cual, color] of [["selfie", [20, 60, 140]], ["ine_front", [140, 60, 20]], ["ine_back", [20, 140, 60]]]) await subir(V, cual, color, vende);
    await V.revisar("credencial-enviada");
    const enviada = deVera();
    exigir(conFotos(enviada).length === 3 && enviada.tipo === "Credencial Universitaria" && enviada.uni === UNI && enviada.status === "pending", `la base tiene ${enviada.tipo}, ${enviada.uni}, ${enviada.status}, ${conFotos(enviada)}`);
    await A.ir("/admin/verifications");
    const suya = fila(A, NEGOCIO);
    for (const cual of ["Selfie", "Frente", "Reverso"]) {
      await suya.locator(`button[aria-label="Ver ${cual} en grande"]`).scrollIntoViewIfNeeded();
      await A.page.waitForTimeout(700);
    }
    await A.revisar("verificacion-con-credencial");
    const lee = (await suya.innerText()).replace(/\s+/g, " ");
    exigir(lee.includes("Credencial Universitaria") && lee.includes(UNI), `en el panel no dice que es credencial de la ${UNI}: ${lee.slice(0, 400)}`);
    await boton(suya, "Aprobar").click();
    const dice = await A.aviso(/Verificación aprobada/);
    exigir(deVera().status === "approved", `la base tiene ${deVera().status}`);
    return `«${lee.slice(0, 220)}»; ${dice}`;
  });

  await paso("Ya aprobada, borrar una foto pregunta antes; al aceptar vuelve a revision", V, async () => {
    falta(deVera()?.status === "approved");
    await V.ir("/seller/verificacion");
    const pregunta = V.page.getByRole("dialog", { name: "¿Estás seguro que quieres eliminar esta foto?" });
    await V.tocarHasta(papelera("selfie"), pregunta);
    const avisa = (await pregunta.innerText()).replace(/\s+/g, " ");
    exigir(/volverá a revisión/.test(avisa), `no avisa que pierde la aprobacion: ${avisa}`);
    await V.revisar("verificacion-borrar-aprobada", { completa: false });
    await boton(pregunta, "Cancelar").click();
    await pregunta.waitFor({ state: "hidden" });
    exigir(deVera().status === "approved" && conFotos(deVera()).length === 3, "cancelar le quito la aprobacion o la foto");
    await V.tocarHasta(papelera("selfie"), pregunta);
    await boton(pregunta, "Sí, eliminar la foto").click();
    await queQuede((s) => !s.selfie && s.status === "pending", "no volvio a revision sin la foto");
    await V.quieta();
    const pantalla = await V.textoVisible("main");
    exigir(/Falta subir: selfie/i.test(pantalla), `no dice que falta: ${pantalla.slice(0, 400)}`);
    return `insignia en su perfil: ${una(`select is_verified v from public.profiles where id = ${lit(vende.id)}`).v}; «${pantalla.slice(0, 180)}»`;
  });

  // ─── 4. Usuarios ────────────────────────────────────────────────────────────────
  let jose;
  await paso("Usuarios: 120 personas mas, y se pasa de pagina", A, async () => {
    sembrarPersonas(`multitud${SUF.toLowerCase()}`, 120);
    jose = await cuenta("jose", `José Ñúñez Ávila ${SUF}`);
    const total = cuantos("public.profiles");
    await A.ir("/admin/users");
    const primera = await A.textoVisible("main");
    exigir(primera.includes(`de ${total} cuentas`), `la base tiene ${total} y dice: ${/Mostrando[^.]{0,40}/.exec(primera)?.[0]}`);
    await A.revisar("usuarios-muchos");
    const vistos = new Set();
    const juntar = async () => (await A.page.locator("main div.rounded-lg.border span:text-matches('^@')").allInnerTexts()).forEach((u) => vistos.add(u));
    await juntar();
    const paginas = [];
    for (let i = 0; i < 6; i++) {
      const sigue = A.page.getByRole("link", { name: /Siguiente/ });
      if (!(await sigue.count())) break;
      await sigue.click();
      await A.page.waitForURL(new RegExp(`page=${i + 2}`));
      await A.quieta();
      await juntar();
      paginas.push(/Página \d+ de \d+/.exec(await A.textoVisible("main"))?.[0]);
    }
    exigir(vistos.size === total, `entre todas las paginas salieron ${vistos.size} de ${total}`);
    const raras = [];
    for (const p of ["99", "-3", "abc", "0", "1.5"]) {
      await A.ir(`/admin/users?page=${p}`);
      raras.push(`page=${p}: ${/Página \d+ de \d+/.exec(await A.textoVisible("main"))?.[0] ?? "sin paginas"}, ${await A.page.locator("main div.rounded-lg.border.p-4").count()} filas`);
    }
    return `${total} cuentas; ${paginas.join(", ")}; ${raras.join("; ")}`;
  });
  await paso("Usuarios: buscar por nombre, usuario, correo, sin acentos y con simbolos", A, async () => {
    falta(jose);
    const { username, user_id } = una(`select username, user_id from public.profiles where id = ${lit(jose.id)}`);
    const busca = async (q, rol = "") => {
      await A.ir("/admin/users");
      await A.page.getByLabel("Buscar usuarios").fill(q);
      if (rol) await A.page.getByLabel("Filtrar por rol").selectOption(rol);
      await boton(A.page, "Buscar").click();
      await A.page.waitForURL(/q=/);
      await A.quieta();
      const texto = await A.textoVisible("main");
      return { texto, sale: texto.includes("José Ñúñez"), dice: /(?:\d+ resultados?|Ninguna cuenta)[^·]{0,60}/.exec(texto)?.[0] ?? texto.slice(90, 220) };
    };
    const dicho = [];
    for (const q of ["jose nunez", "JOSÉ ÑÚÑEZ", "nunez avila", `@${username ?? user_id}`, jose.email, "jose-", "  José   Ñúñez  "]) {
      const r = await busca(q);
      dicho.push(`«${q}» ${r.sale ? "sale" : "NO SALE"} (${r.dice})`);
      exigir(r.sale, dicho.join("; "));
    }
    for (const q of ["%", "_", "'; drop", "zzzz", "🙂", "a".repeat(300)]) {
      const r = await busca(q);
      dicho.push(`«${q.slice(0, 12)}» ${r.dice.slice(0, 60)}`);
      exigir(!/No se pudo/.test(r.texto), `con «${q.slice(0, 12)}» dice que no se pudo cargar`);
    }
    const admins = await busca("a", "admin");
    await ver(A, "Buscar solo administradores", "main", 1_400);
    return `${dicho.join("; ")}; administradores con «a»: ${admins.dice}`;
  });
  await paso("Usuarios: abrir a alguien desde la lista", A, async () => {
    falta(jose);
    await A.ir(`/admin/users?q=${encodeURIComponent(NEGOCIO)}`);
    const suya = fila(A, NEGOCIO);
    const enlaces = await suya.locator("a[href]").evaluateAll((l) => l.map((a) => a.getAttribute("href")));
    const botones = await suya.getByRole("button").allInnerTexts();
    exigir(enlaces.length > 0, `la tarjeta no abre a la persona: «${(await suya.innerText()).replace(/\s+/g, " ")}»; botones: ${botones.join(", ")}`);
    return enlaces.join(", ");
  });
  await paso("Roles: clave vacia, equivocada y buena; entra sin volver a iniciar sesion", A, async () => {
    await A.ir(`/admin/users?q=${encodeURIComponent("Tania Tercera")}`);
    const suya = fila(A, "Tania Tercera");
    await boton(suya, "Hacer Mod").click();
    const dialogo = A.page.getByRole("dialog", { name: "Confirmar acción de seguridad" });
    await dialogo.waitFor();
    const pregunta = (await dialogo.innerText()).replace(/\s+/g, " ");
    exigir(await dialogo.getByRole("button", { name: "Confirmar", exact: true }).isDisabled(), "deja confirmar sin clave");
    await conClave(A, "equivocada ñ");
    const mala = await dialogo.getByRole("alert").innerText();
    exigir(roles(tercera) === "", "dio el rol con la clave equivocada");
    await dialogo.getByLabel("Clave de seguridad del panel").fill(CLAVE);
    await dialogo.getByRole("button", { name: "Confirmar", exact: true }).dblclick();
    const dice = await A.aviso(/Rol/);
    exigir(roles(tercera) === "moderator", `la base dice «${roles(tercera)}»`);
    await T.ir("/admin/moderation");
    const entra = T.ruta;
    await T.ir("/");
    const enlace = await T.page.locator('a[href="/admin"]:visible, a[aria-label="Panel de admin"]:visible').count();
    exigir(entra === "/admin/moderation", `con el rol acabo en ${entra}`);
    const anotado = cuantos(`public.audit_log where actor_id = ${lit(jefa.id)} and action ilike '%role%'`);
    return `«${pregunta}»; ${mala}; ${dice}; entra a ${entra}; en su cabecera hay ${enlace} enlaces al panel; en la bitacora ${anotado}`;
  });
  await paso("Una accion del panel repetida desde otra cuenta no hace nada", R, async () => {
    falta(cobija);
    const deRol = acciones.filter((a) => a.cuerpo.includes(CLAVE) && a.cuerpo.includes(tercera.id)).at(-1);
    const deReporte = acciones.filter((a) => /hideTarget/.test(a.cuerpo)).at(-1);
    exigir(deRol && deReporte, `no se guardaron las peticiones (${acciones.length})`);
    await reportarRapido(R, "listing", cobija.id, "spam", "Ya la vi en otro lado");
    const abierto = reporteDe(cobija.id).id;
    const vistas = [];
    for (const [t, cual] of [[R, "persona"], [G, "sin cuenta"]]) {
      const uno = await repetir(t, deReporte, deReporte.cuerpo.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, abierto));
      const dos = await repetir(t, deRol, deRol.cuerpo.replace(tercera.id, reporta.id));
      vistas.push(`${cual}: ${uno.status()} y ${dos.status()}`);
    }
    const deModera = await repetir(M, deRol, deRol.cuerpo.replace(tercera.id, modera.id));
    vistas.push(`moderadora: ${deModera.status()} ${(await deModera.text()).slice(-90).replace(/\s+/g, " ")}`);
    exigir(reporteDe(cobija.id).status === "pending" && !oculta(cobija) && roles(reporta) === "" && roles(modera) === "moderator", "algo cambio en la base");
    return vistas.join("; ");
  });
  await paso("Quitar el rol con la pantalla abierta: deja de poder, sin salir de su sesion", T, async () => {
    falta(cobija, roles(tercera) === "moderator");
    await T.ir("/admin/moderation/listings");
    await fila(T, cobija.titulo).waitFor();
    await A.ir(`/admin/users?q=${encodeURIComponent("Tania Tercera")}`);
    await boton(fila(A, "Tania Tercera"), "Quitar Mod").click();
    await conClave(A, CLAVE);
    const dice = await A.aviso(/retirado/);
    await boton(fila(T, cobija.titulo), "Resolver y ocultar").click();
    const lee = await T.aviso(/./);
    exigir(reporteDe(cobija.id).status === "pending" && !oculta(cobija), "todavia pudo");
    await T.page.locator('a[href="/admin/moderation"]:visible').first().click();
    await T.page.waitForTimeout(2_500);
    const porMenu = (await T.textoVisible("body")).slice(0, 130);
    await T.page.reload();
    await T.quieta();
    exigir(!PRIVADO.test(await T.textoVisible("body")), "sigue leyendo el panel");
    return `${dice}; al tocar lee «${lee}»; por el menu «${porMenu}»; al recargar queda en ${T.ruta}`;
  });
  await paso("Nadie se quita a si misma el rol de administradora", A, async () => {
    await A.ir(`/admin/users?q=${encodeURIComponent("Julia Jefa")}`);
    await boton(fila(A, "Julia Jefa"), "Quitar Admin").click();
    const dialogo = await conClave(A, CLAVE);
    const dice = await dialogo.getByRole("alert").innerText();
    exigir(roles(jefa) === "admin", "se lo quito");
    await dialogo.getByRole("button", { name: "Cancelar" }).click();
    return dice;
  });
  await paso("Una jornada normal: once cambios de rol seguidos con la clave buena", K, async () => {
    falta(jose);
    const url = `/admin/users?q=${encodeURIComponent(jose.email)}`;
    await K.ir(url);
    for (let i = 1; i <= 11; i++) {
      const suya = fila(K, "José Ñúñez");
      const que = (await boton(suya, "Hacer Mod").count()) ? "Hacer Mod" : "Quitar Mod";
      await boton(suya, que).click();
      const dialogo = await conClave(K, CLAVE);
      const alerta = dialogo.getByRole("alert");
      const como = await Promise.race([K.aviso(/Rol Moderador/).then(() => "bien"), alerta.waitFor({ timeout: 25_000 }).then(() => alerta.innerText())]);
      if (como !== "bien") {
        await K.revisar("clave-bloqueada", { completa: false });
        await dialogo.getByRole("button", { name: "Cancelar" }).click();
        throw new Error(`al intento ${i}, con la clave buena las ${i} veces, dice «${como}»`);
      }
      await boton(fila(K, "José Ñúñez"), que === "Hacer Mod" ? "Quitar Mod" : "Hacer Mod").waitFor();
    }
    return "las once pasaron";
  });
  await paso("Salir de la cuenta y regresar con «atras»", K, async () => {
    await K.ir("/admin/users");
    await K.page.getByRole("navigation", { name: "Administración" }).getByRole("link", { name: "Configuración" }).first().click();
    await K.page.waitForURL(/\/configuracion/);
    await K.quieta();
    const si = K.page.getByRole("button", { name: "Sí, cerrar sesión" });
    await K.tocarHasta(K.page.getByRole("button", { name: "Cerrar sesión", exact: true }).first(), si);
    await si.click();
    await K.page.waitForURL((u) => !u.pathname.startsWith("/configuracion"), { timeout: 30_000 });
    await K.quieta();
    const cae = K.ruta;
    const pasos = [];
    for (let i = 0; i < 3; i++) {
      await K.page.goBack({ timeout: 15_000 }).catch(() => {});
      await K.quieta();
      pasos.push(`${K.ruta} ${PRIVADO.test(await K.textoVisible("body")) ? 1 : 0}`);
    }
    return `cae en ${cae}; atras: ${pasos.join(", ")}`;
  });
  await paso("Cuentas internas: se marcan y no se cuentan", A, async () => {
    falta(jose);
    psql(`insert into public.cuentas_internas (user_id, tipo, motivo) values (${lit(jose.id)}, 'prueba', 'recorrido');`);
    await A.ir(`/admin/users?q=${encodeURIComponent(jose.email)}`);
    const tarjeta = (await fila(A, "José Ñúñez").innerText()).replace(/\s+/g, " ");
    await A.ir("/admin");
    const texto = await A.textoVisible("main");
    const externas = cuantos("public.profiles p where not exists (select 1 from public.cuentas_internas c where c.user_id = p.id)");
    const venden = cuantos("public.profiles p where es_vendedor and not exists (select 1 from public.cuentas_internas c where c.user_id = p.id)");
    exigir(texto.includes(`Ver cuentas registradas ${externas} ${venden} con Modo Vendedor`) || new RegExp(`\\b${externas}\\b.{0,12}${venden} con Modo Vendedor`).test(texto), `la base: ${externas} y ${venden}; dice: ${texto.slice(0, 420)}`);
    return `«${tarjeta}»; ${externas} cuentas, ${venden} venden`;
  });

  // ─── 5. Comunidades, disputas y estadisticas, con datos ─────────────────────────
  await paso("Comunidades: la cifra es la de la base, se busca y se verifica al organizador", A, async () => {
    falta(COMUNIDAD);
    const gente = filas(`select id from public.profiles where id in (select id from auth.users where email like 'multitud%') order by id limit 12`).map((f) => f.id);
    const todas = `unnest(array[${gente.map(lit).join(",")}]) x`;
    psql(`insert into public.community_members (community_id, user_id, joined_at) select ${lit(COMUNIDAD)}, x::uuid, now() - interval '1 day' from ${todas};
      insert into public.community_posts (community_id, author_id, cuerpo) select ${lit(COMUNIDAD)}, x::uuid, 'Hola vecinas' from ${todas};
      insert into public.purchase_requests (buyer_id, title, expires_at) select x::uuid, ${lit(`Busco pastel ${SUF}`)}, now() + interval '5 days' from ${todas};
      insert into public.purchase_request_categories (request_id, categoria_id) select r.id, c.id from public.purchase_requests r, public.categories c where r.title = ${lit(`Busco pastel ${SUF}`)} and c.slug = ${lit(pan.categoria)} on conflict do nothing;
      begin;
      alter table public.community_posts disable trigger user;
      alter table public.purchase_requests disable trigger user;
      update public.community_posts set created_at = now() - interval '1 day' where cuerpo = 'Hola vecinas';
      update public.purchase_requests set created_at = now() - interval '1 day' where title = ${lit(`Busco pastel ${SUF}`)};
      alter table public.community_posts enable trigger user;
      alter table public.purchase_requests enable trigger user;
      commit;`);
    const miembros = cuantos(`public.community_members where community_id = ${lit(COMUNIDAD)} and left_at is null`);
    await A.ir("/admin/comunidades");
    await A.page.getByLabel("Buscar comunidades").fill("colonia del");
    await boton(A.page, "Buscar").click();
    await A.page.waitForURL(/q=/);
    await A.quieta();
    const suya = A.page.locator("main li").filter({ hasText: NOMBRE_COMUNIDAD });
    const texto = (await suya.innerText()).replace(/\s+/g, " ");
    await A.revisar("comunidades-con-datos");
    const enlaces = await suya.locator("a[href]").count();
    await boton(suya, "Verificar organizador").click();
    const dice = await A.aviso(/Organizador verificado/);
    await G.ir("/comunidades");
    await N.ir(`/comunidades/${COMUNIDAD}`);
    const sello = await N.page.locator('[aria-label*="erificad"], [title*="erificad"]').count();
    exigir(texto.includes(`${miembros} miembros`), `la base tiene ${miembros} y dice: ${texto}`);
    return `«${texto}», ${enlaces} enlaces para abrirla; ${dice}; en la comunidad se ven ${sello} sellos`;
  });

  await paso("Comunidades: se le quita la verificacion al organizador y deja de verse", A, async () => {
    falta(COMUNIDAD);
    const sellos = () => N.page.locator('[aria-label*="erificad"], [title*="erificad"]').count();
    await N.ir(`/comunidades/${COMUNIDAD}`);
    const antes = await sellos();
    await A.ir("/admin/comunidades?q=colonia%20del");
    const suya = A.page.locator("main li").filter({ hasText: NOMBRE_COMUNIDAD });
    await boton(suya, "Quitar verificación").click();
    const dice = await A.aviso(/Verificación quitada/);
    await boton(suya, "Verificar organizador").waitFor();
    const enPanel = await suya.locator('[aria-label="Verificada"]').count();
    await N.ir(`/comunidades/${COMUNIDAD}`);
    const despues = await sellos();
    exigir(enPanel === 0, "el panel todavia la ensena verificada");
    exigir(antes > despues, `sellos en la comunidad: antes ${antes}, despues ${despues}`);
    return `${dice}; sellos en la comunidad: de ${antes} a ${despues}`;
  });

  let ventas = [];
  await paso("Disputas: con nota corta no deja, se resuelve, y la segunda se entera", B, async () => {
    const venta = (comprador, p, precio, cantidad) =>
      insertar(`insert into public.sale_confirmations (product_id, buyer_id, seller_id, precio_acordado, cantidad, initiated_by, status, completed_at)
        values (${lit(p.id)}, ${lit(comprador.id)}, ${lit(vende.id)}, ${precio}, ${cantidad}, ${lit(vende.id)}, 'completed', now())`);
    ventas = [venta(reporta, pan, 105, 3), venta(vecina, mesa, 900, 1)];
    psql(`insert into public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo, descripcion, status) values
      (${lit(ventas[0])}, ${lit(reporta.id)}, ${lit(vende.id)}, ${lit(`Llegó duro ${SUF}`)}, 'El pan llegó duro y no me contesta.', 'open'),
      (${lit(ventas[1])}, ${lit(vecina.id)}, ${lit(vende.id)}, ${lit(`Le falta una pata ${SUF}`)}, 'La mesa llegó incompleta.', 'open');`);
    await Promise.all([A.ir("/admin/disputes"), B.ir("/admin/disputes")]);
    await ver(A, "Disputas", "main", 1_800);
    await A.revisar("disputas-con-datos");
    const suya = fila(A, `Llegó duro ${SUF}`);
    await suya.getByRole("textbox").fill("corta");
    await boton(suya, "A favor del comprador").click();
    const corta = await suya.getByRole("alert").innerText();
    await suya.getByRole("textbox").fill("La vendedora no contestó y hay fotos del pan duro.");
    await boton(suya, "A favor del comprador").click();
    await suya.waitFor({ state: "hidden" });
    const estado = una(`select status::text from public.disputes where sale_confirmation_id = ${lit(ventas[0])}`).status;
    const salio = A.avisos.slice(A.leidos);
    const vieja = fila(B, `Llegó duro ${SUF}`);
    await vieja.getByRole("textbox").fill("Yo digo que tiene razón la vendedora.");
    await boton(vieja, "A favor del vendedor").click();
    const segunda = await vieja.getByRole("alert").innerText();
    exigir(una(`select status::text from public.disputes where sale_confirmation_id = ${lit(ventas[0])}`).status === estado, "la segunda cambio la decision");
    return `corta: «${corta}»; queda ${estado}, aviso al resolver: ${JSON.stringify(salio)}; la segunda lee «${segunda}»; avisos a quien compro: ${avisosDe(reporta, 2)}; a quien vende: ${avisosDe(vende, 2)}`;
  });
  await paso("La gente puede abrir una disputa donde la app se lo promete", R, async () => {
    await R.ir("/terminos");
    const promesa = /[^.]*sistema de disputas[^.]*\./i.exec(await R.textoVisible("body"))?.[0]?.trim() ?? "";
    const donde = [];
    for (const ruta of [`/chat/${CHAT}`, "/perfil", "/historial", "/centro-de-ayuda", `/${pan.categoria}/${pan.slug}`]) {
      await R.ir(ruta);
      const n = await R.page.locator("a, button").filter({ hasText: /disput|reclam|problema con/i }).count();
      donde.push(`${ruta.replace(CHAT, "<id>").replace(pan.slug, "<ficha>")}: ${n}`);
    }
    const permiso = (() => {
      try {
        comoPersona(reporta.id, `insert into public.disputes (sale_confirmation_id, reporter_id, reported_id, motivo) values (${lit(ventas[0])}, ${lit(reporta.id)}, ${lit(vende.id)}, 'Prueba');`);
        return "la base la deja";
      } catch (e) {
        return `la base contesta: ${String(e.message).replace(/\s+/g, " ").slice(0, 110)}`;
      }
    })();
    const nota = `terminos: «${promesa}»; botones o enlaces para abrirla: ${donde.join(", ")}; ${permiso}`;
    exigir(!promesa || donde.some((d) => !d.endsWith(": 0")), nota);
    return nota;
  });
  await paso("La portada dice las mismas ventas y publicaciones que la base", A, async () => {
    await A.ir("/admin");
    const texto = await A.textoVisible("main");
    const ps = cuantos("public.products_services s join public.profiles p on p.id = s.creador_id where s.estatus = 'disponible' and not s.is_hidden and not p.is_hidden");
    // precio_acordado es el total de la venta, no el de una pieza.
    const { n, total } = una("select count(*)::int n, coalesce(sum(precio_acordado), 0)::float8 total from public.sale_confirmations where status = 'completed'");
    const dice = { publicaciones: /Productos y servicios (\d+)/.exec(texto)?.[1], ventas: /MXN (\d+)/.exec(texto)?.[1], dinero: /Ventas históricas (\S+) MXN/.exec(texto)?.[1], mes: /Ventas del mes (\d+)/.exec(texto)?.[1] };
    await A.revisar("admin-portada-con-datos");
    const nota = `dice ${JSON.stringify(dice)}; la base: ${ps} publicaciones, ${n} ventas, $${total}`;
    exigir(Number(dice.publicaciones) === ps && Number(dice.ventas) === n && Number(dice.mes) === n && Number(dice.dinero?.replace(/[^0-9.]/g, "")) === total, nota);
    return nota;
  });
  await paso("El historial de la portada: las visitas de hoy son las de la base", A, async () => {
    // La vista semanal solo tiene semanas completas; el dia de hoy sale en la mensual, que corta hoy.
    await A.ir("/admin?vista=mensual");
    const { dia } = una("select (now() at time zone 'America/Mexico_City')::date::text dia");
    const hoy = async (metrica) => {
      await A.page.getByLabel("Métrica").selectOption(metrica);
      const cifras = A.page.locator('section[aria-labelledby="historial-actividad"] details');
      if (!(await cifras.count())) return "sin cifras";
      if ((await cifras.getAttribute("open")) === null) await cifras.locator("summary").click();
      const ultimo = await cifras.locator("dt time").last().getAttribute("datetime");
      exigir(ultimo === dia, `el ultimo dia del historial es ${ultimo} y hoy es ${dia}`);
      return (await cifras.locator("dd").last().innerText()).trim();
    };
    const visitas = await hoy("visitas");
    const activos = await hoy("activos");
    const base = cuantos("public.actividad_diaria a where a.dia = (now() at time zone 'America/Mexico_City')::date and not exists (select 1 from public.cuentas_internas c where c.user_id = a.user_id)");
    const nota = `hoy: visitas ${visitas}, activos ${activos}; en la base entraron ${base} cuentas`;
    exigir(Number(visitas) === base, nota);
    return nota;
  });
  await paso("Estadisticas: lo que la gente toco es lo que dice cada seccion", A, async () => {
    for (const t of [R, N, T, W, V, M]) await t.ir(`/buscar?category=${pan.categoria}`);
    await M.page.waitForTimeout(1_500);
    // El panel solo publica dias completos: lo que se toco hoy en el recorrido pasa a ser de ayer.
    psql("update actividad_panel_privada.interacciones_eventos set ocurrio_en = ocurrio_en - interval '1 day';");
    const deAyer = `actividad_panel_privada.interacciones_eventos e join public.profiles p on p.id = e.actor_id
      where not p.is_hidden and not exists (select 1 from public.cuentas_internas i where i.user_id = p.id)
        and (e.ocurrio_en at time zone 'America/Mexico_City')::date = (now() at time zone 'America/Mexico_City')::date - 1`;
    const base = new Map(filas(`select e.evento, count(distinct e.actor_id)::int personas, count(*)::int veces from ${deAyer} group by 1 order by 1`).map((f) => [f.evento, f]));
    const medidas = [];
    let seccion = "";
    let grupo = "";
    for (const m of fs.readFileSync("apps/web/lib/admin/estadisticas-catalogo.ts", "utf8").matchAll(/\n {4}id: "([^"]+)"|\{ id: "([^"]+)", titulo|medida\("([^"]+)", "([^"]+)"\)/g)) {
      if (m[1]) seccion = m[1];
      else if (m[2]) grupo = m[2];
      else medidas.push({ clave: `${seccion}&subseccion=${grupo}`, etiqueta: m[3], evento: m[4] });
    }
    exigir(medidas.length > 20, `solo lei ${medidas.length} medidas del catalogo`);
    const paginas = new Map();
    const mal = [];
    const bien = [];
    for (const { clave, etiqueta, evento } of medidas) {
      if (!paginas.has(clave)) {
        const html = await (await A.page.request.get(`${BASE}/admin/estadisticas?seccion=${clave}`)).text();
        paginas.set(clave, html.replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " "));
      }
      const literal = etiqueta.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const lee = new RegExp(`${literal} (?:(\\d+) personas únicas(?: (\\d+))?|Sin cifra publicable)`).exec(paginas.get(clave));
      const hay = base.get(evento);
      const esVista = /[_:]vista$/.test(evento);
      const espera = hay?.personas >= 5 ? `${hay.personas}${esVista ? "" : `/${hay.veces}`}` : "sin cifra";
      const dice = !lee ? "no sale" : lee[1] ? `${lee[1]}${lee[2] && !esVista ? `/${lee[2]}` : ""}` : "sin cifra";
      if (dice !== espera) mal.push(`${clave} «${etiqueta}» (${evento}): dice ${dice} y es ${espera}`);
      else if (espera !== "sin cifra") bien.push(`${etiqueta} ${dice}`);
    }
    console.log(`      lo que se guardo (personas/veces): ${[...base.values()].map((f) => `${f.evento} ${f.personas}/${f.veces}`).join(", ")}`);
    const buscadas = una(`select c.nombre, count(distinct (e.actor_id, e.sesion_id))::int sesiones from ${deAyer.replace("public.profiles p", "public.categories c on c.id = e.categoria_id join public.profiles p")} and e.evento = 'buscar:filtro' group by 1 order by 2 desc limit 1`);
    await A.ir("/admin/estadisticas?seccion=categorias");
    const lista = (await A.page.getByRole("list", { name: "Categorías más buscadas" }).innerText().catch(() => "sin lista")).replace(/\s+/g, " ");
    exigir(buscadas && lista.includes(buscadas.nombre) && new RegExp(`\\b${buscadas.sesiones}\\b`).test(lista), `mas buscadas: la base ${JSON.stringify(buscadas)} y dice «${lista}»`);
    exigir(mal.length === 0, mal.join("; "));
    exigir(bien.length > 0, "nadie llego a 5 personas: no se comparo ninguna cifra");
    return `${medidas.length} medidas en ${paginas.size} pantallas; con cifra: ${bien.join(", ")}; mas buscadas «${lista}»`;
  });
  await paso("Estadisticas: todas las secciones abren y ninguna dice que no pudo", A, async () => {
    const porVer = ["/admin/estadisticas"];
    const vistas = new Map();
    while (porVer.length && vistas.size < 90) {
      const ruta = porVer.shift();
      if (vistas.has(ruta)) continue;
      const r = await A.page.request.get(`${BASE}${ruta}`);
      const html = await r.text();
      vistas.set(ruta, r.status() !== 200 ? `contesto ${r.status()}` : /No se pud|no pudimos|undefined|NaN/i.exec(html.replace(/<script[\s\S]*?<\/script>/g, ""))?.[0] ?? "");
      for (const [, h] of html.matchAll(/href="(\/admin\/estadisticas\?[^"]+)"/g)) porVer.push(h.replace(/&amp;/g, "&"));
    }
    const mal = [...vistas].filter(([, v]) => v);
    exigir(mal.length === 0, mal.map(([r, v]) => `${r}: ${v}`).join("; "));
    return `${vistas.size} direcciones`;
  });
  await paso("Estadisticas de comunidades: lo de ayer es lo que hay en la base", A, async () => {
    const ayer = (tabla, columna) => cuantos(`${tabla} where (${columna} at time zone 'America/Mexico_City')::date = (now() at time zone 'America/Mexico_City')::date - 1`);
    await A.ir("/admin/estadisticas?seccion=comunidades&subseccion=muro");
    const muro = await A.textoVisible("main");
    await A.revisar("estadisticas-muro");
    await A.ir("/admin/estadisticas?seccion=comunidades&subseccion=membresias");
    const altas = await A.textoVisible("main");
    const base = { publicaciones: ayer("public.community_posts", "created_at"), altas: ayer("public.community_members", "joined_at") };
    const dice = { publicaciones: /Publicaciones guardadas .{0,30}?únicas (\d+)/.exec(muro)?.[1], altas: /Altas de miembros .{0,30}?únicas (\d+)/.exec(altas)?.[1] };
    exigir(Number(dice.publicaciones) === base.publicaciones && Number(dice.altas) === base.altas, `dice ${JSON.stringify(dice)} y la base ${JSON.stringify(base)}: «${muro.slice(-300)}»`);
    return `${JSON.stringify(dice)}`;
  });
  await paso("Estadisticas de solicitudes y categorias: lo de ayer es lo que hay en la base", A, async () => {
    const base = cuantos("public.purchase_requests where (created_at at time zone 'America/Mexico_City')::date = (now() at time zone 'America/Mexico_City')::date - 1");
    const nombre = una(`select nombre from public.categories where slug = ${lit(pan.categoria)}`).nombre;
    await A.ir("/admin/estadisticas?seccion=solicitudes&subseccion=publicar");
    const publicar = await A.textoVisible("main");
    await A.ir("/admin/estadisticas?seccion=categorias");
    const pedidas = (await A.page.getByRole("list", { name: "Categorías más solicitadas" }).innerText().catch(() => "sin lista")).replace(/\s+/g, " ");
    await A.revisar("estadisticas-categorias");
    const dice = /solicitud completadas .{0,30}?únicas (\d+)/.exec(publicar)?.[1];
    const nota = `la base ${base}; Solicitudes dice ${dice}; Categorias dice «${pedidas}»`;
    exigir(Number(dice) === base && pedidas.includes(nombre) && new RegExp(`\\b${base}\\b`).test(pedidas), `${nota}: «${publicar.slice(-300)}»`);
    return nota;
  });
  await paso("Estadisticas: el historial cambia de vista y la presencia sigue viva sin conexion", A, async () => {
    await A.ir("/admin");
    await A.page.getByRole("link", { name: "Mensual" }).click();
    await A.page.waitForURL(/vista=mensual/);
    await A.quieta();
    await A.revisar("historial-mensual");
    const mensual = await A.textoVisible('section[aria-labelledby="historial-actividad"]');
    await A.ctx.setOffline(true);
    await A.page.waitForTimeout(1_200);
    const sinRed = (await A.textoVisible("main")).slice(0, 140);
    await A.ctx.setOffline(false);
    await A.page.waitForTimeout(6_000);
    return `«${mensual.slice(0, 200)}»; sin conexion «${sinRed}»; al volver «${(await A.textoVisible("main")).slice(0, 140)}»`;
  });

  await paso("Activos ahora cuenta personas, no aparatos, y baja cuando se van o se quedan sin red", A, async () => {
    for (const t of [G, K]) await t.page.goto("about:blank");
    for (const t of [R, N, T, W, V, M, B, P]) await t.ir("/");
    await A.ir("/admin");
    const espera = async (n) => {
      const desde = Date.now();
      let dice = "";
      while (Date.now() - desde < 45_000) {
        dice = /Activos ahora\s+(?:i\s+)?(\d+|—)/.exec(await A.textoVisible("main"))?.[1] ?? "nada";
        if (dice === String(n)) return `${dice} (a los ${Math.round((Date.now() - desde) / 1_000)} s)`;
        await A.page.waitForTimeout(1_000);
      }
      return `${dice} y eran ${n}`;
    };
    const visto = [`con ocho personas, una de ellas en dos aparatos: ${await espera(8)}`];
    await R.page.goto("about:blank");
    visto.push(`una cierra la app: ${await espera(7)}`);
    await T.ctx.setOffline(true);
    visto.push(`otra se queda sin red: ${await espera(6)}`);
    await T.ctx.setOffline(false);
    visto.push(`vuelve la red: ${await espera(7)}`);
    exigir(!visto.some((v) => / y eran /.test(v)), visto.join("; "));
    return visto.join("; ");
  });

  // ─── Al final: los trabajos solos, ya con datos ─────────────────────────────────
  await paso("Los trabajos programados de la base, ya con datos", null, async () => {
    const { lista, rotos } = correrTrabajosDeLaBase();
    const solos = filas(`select j.jobname, d.status, left(d.return_message, 160) dice, count(*)::int n from cron.job_run_details d join cron.job j using (jobid) where d.status = 'failed' group by 1, 2, 3 order by 1`);
    const veces = cuantos("cron.job_run_details");
    const rankings = [];
    for (const periodo of ["weekly", "monthly", "week", "month", "all_time"]) {
      try {
        psql(`begin; select public.recompute_seller_rankings(${lit(periodo)}); rollback;`);
        rankings.push(`${periodo} bien`);
      } catch (e) {
        rankings.push(`${periodo} ${String(e.message).replace(/\s+/g, " ").slice(0, 90)}`);
      }
    }
    console.log(`      rankings: ${rankings.join("; ")}`);
    exigir(rotos.length === 0 && solos.length === 0, [...rotos, ...solos.map((s) => `${s.jobname} fallo solo ${s.n} veces: ${s.dice}`)].join(" || "));
    return `${lista.length} trabajos; corrieron solos ${veces} veces sin fallar`;
  });
} finally {
  const lista = [...sinCallar].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, n]) => `- ${n}x ${k}`);
  console.log(`\n## Pantallas que a los 6 segundos seguian pidiendo algo\n${lista.join("\n") || "- ninguna"}`);
  const fallas = escribirResumen();
  await navegador.close();
  process.exitCode = fallas ? 1 : 0;
}
