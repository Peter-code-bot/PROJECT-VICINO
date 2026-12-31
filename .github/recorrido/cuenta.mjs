/**
 * Recorrido de quien maneja su cuenta: perfil, configuracion, varias cuentas en el mismo telefono,
 * contrasena y sesion vencida, guardados y avisos, eliminar la cuenta, y la app sin red o con red lenta.
 */
import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { BASE, SUPA, PUEBLA, comoPersona, correoPara, crearCuenta, exigir, fechaPuebla, filas, hacerVendedora, lit, png, psql, publicacionDe, una } from "./apoyo.mjs";
import { LENTO, MOTOR, Telefono, abrirNavegador, escribirResumen, paso } from "./telefono.mjs";

const SUF = MOTOR === "webkit" ? "w" : "c";
const NO_EXISTE = "00000000-0000-4000-8000-000000000001";
const FOTO = (color, ancho = 900, alto = 600) => ({ name: "foto.png", mimeType: "image/png", buffer: png(ancho, alto, color) });
const espera = (ms) => new Promise((s) => setTimeout(s, ms));
const limpio = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const corto = (s, n = 260) => limpio(s).slice(0, n);
const navegador = await abrirNavegador();

/* ------------------------------------------------------------------ apoyos */

const enBase = (id) => una(`select nombre, username, bio, ubicacion, foto, nombre_negocio, notification_preferences as prefs from public.profiles where id = ${lit(id)}`);
const sesionesDe = (id) => una(`select count(*)::int as n from auth.sessions where user_id = ${lit(id)}`).n;
const olvidarSesiones = (id) => psql(`delete from auth.sessions where user_id = ${lit(id)};`);

/** Vuelve a mirar hasta que se cumpla; devuelve lo ultimo que vio. */
async function hastaQue(mirar, cumple, ms = 15_000) {
  const fin = Date.now() + ms;
  let visto = await mirar();
  while (!cumple(visto) && Date.now() < fin) {
    await espera(400);
    visto = await mirar();
  }
  return visto;
}

async function abrir(cuenta, opciones = {}) {
  const t = await Telefono.de(navegador, cuenta.nombre.split(" ")[0], opciones);
  await t.ir("/login");
  await t.entrar(cuenta);
  return t;
}

/** Lo que haya salido antes ya no cuenta: solo los avisos de aqui en adelante. */
const olvidarAvisos = (t) => {
  t.leidos = t.avisos.length;
};
const avisosNuevos = (t) => t.avisos.slice(t.leidos).join(" | ");
/** Deja a `quien` dentro, venga de donde venga el paso anterior. */
async function dentro(t, quien) {
  await t.ir("/perfil");
  if (t.ruta.startsWith("/login")) await t.entrar(quien);
  olvidarAvisos(t);
}
/** El titulo que de verdad se ve: Next guarda ocultas otras pantallas. */
const titulo = (t) => t.page.locator("h1:visible").first().innerText({ timeout: 5_000 }).then((s) => corto(s, 60), () => "sin titulo");

const boton = (t, nombre, exacto = false) => t.page.getByRole("button", { name: nombre, exact: exacto });
const cuerpo = async (t) => limpio(await t.page.locator("body").innerText());
const alertas = async (t) => (await t.page.locator('[role="alert"]:not(#__next-route-announcer__)').allInnerTexts()).map(limpio).filter(Boolean);
const nombreEnPerfil = (t, nombre) => t.page.locator('[data-navigation-kind="profile"] h1').filter({ hasText: nombre }).first();

/** Lo que aguanta alguien con prisa; con la red lenta, mas. */
const TOPE = LENTO ? 15_000 : 8_000;
/** Un solo toque y a esperar lo que debe verse: cuenta cuantos ms tardo, y falla si pasa del tope. */
async function responde(t, que, tocar, visible) {
  const desde = Date.now();
  try {
    await (typeof tocar === "function" ? tocar() : tocar.click({ timeout: TOPE, noWaitAfter: true }));
    await visible.waitFor({ timeout: Math.max(1, TOPE - (Date.now() - desde)) });
  } catch (e) {
    const van = Date.now() - desde;
    const seLee = limpio(await t.leer("main", 200).catch(() => ""));
    throw new Error(`${que}: a los ${van} ms no estaba lo esperado, en ${t.ruta}; se lee «${seLee}»; ${limpio(e.message).slice(0, 200)}`);
  }
  return `${que} ${Date.now() - desde} ms`;
}
/** El «atras» del telefono o del navegador. */
const atras = (t) => () => t.page.goBack({ timeout: TOPE });
/** Una pestana de la barra de abajo; en computadora, de la barra de la izquierda. */
const pestana = (t, cual) => (t.ancho === 1280 ? t.page.locator(`aside a[href="/${cual}"]`).filter({ visible: true }).first() : t.page.locator(`#nav-${cual}`));
const segundos = (desde) => `${((Date.now() - desde) / 1000).toFixed(1)} s`;
const mensajes = (t) => t.page.getByRole("heading", { name: "Mensajes", exact: true, level: 1 });

/* Editar perfil: secciones → renglones → un campo. «Listo» guarda ese campo y regresa a su seccion. Lo escrito sin
   guardar sigue ahi mientras no se salga del editor, y «Guardar cambios» guarda junto lo de la seccion. */
const SECCIONES_DE_EDITAR = 'nav[aria-label="Secciones de Editar perfil"]';
const PERSONALES = "Datos personales";
const RENGLONES = {
  nombre: [PERSONALES, "Nombre"],
  username: [PERSONALES, "ID de usuario"],
  bio: [PERSONALES, "Biografía"],
  ubicacion: [PERSONALES, "Zona"],
  nombre_negocio: ["Modo Vendedor y negocio", "Nombre de la tienda"],
};
const editor = (t) => t.page.locator(".editar-perfil:visible");
const enEditor = (t, texto) => editor(t).getByText(texto, { exact: true });
async function abrirEditor(t) {
  // La misma dirección otra vez deja abierta la sección en la que estaba, como al recargar: se entra desde otra pantalla.
  await t.ir("/perfil");
  await t.ir("/perfil/editar");
  await t.page.locator(SECCIONES_DE_EDITAR).waitFor();
}
async function abrirSeccion(t, seccion) {
  const letrero = editor(t).getByRole("heading", { name: seccion, exact: true });
  if (!(await letrero.isVisible())) await editor(t).getByRole("button", { name: seccion, exact: true }).click();
  await letrero.waitFor();
}
/** Desde la lista o desde su seccion. */
async function abrirCampo(t, campo) {
  const [seccion, etiqueta] = RENGLONES[campo];
  await abrirSeccion(t, seccion);
  await editor(t).getByRole("button").filter({ has: t.page.getByText(etiqueta, { exact: true }) }).click();
  const c = t.page.locator(`#${campo}`);
  await c.waitFor();
  return c;
}
async function escribirCampo(t, campo, valor) {
  const c = await abrirCampo(t, campo);
  await c.fill(valor);
  return c;
}
async function aLaSeccion(t) {
  await t.page.getByLabel("Volver a la sección").click();
  await t.page.locator("#perfil-campo-form").waitFor({ state: "hidden" });
}
/** El «Listo» de un campo: para un lector de pantalla se llama «Guardar biografía», tambien mientras guarda. */
const listoDe = (t, campo) => boton(t, `Guardar ${RENGLONES[campo][1].toLowerCase()}`, true);
/** Lo que contesta el editor: que guardo justo eso, o su aviso. */
async function contestaEditor(t, etiquetas) {
  const alerta = editor(t).getByRole("alert").first();
  const r = await Promise.race([
    enEditor(t, `Cambios guardados en ${etiquetas.join(", ")}.`).waitFor({ timeout: 25_000 }).then(() => "guardado"),
    alerta.waitFor({ timeout: 25_000 }).then(() => "aviso"),
  ]).catch(() => "ni guardo ni aviso");
  if (r === "guardado") await t.page.locator("#perfil-campo-form").waitFor({ state: "hidden" });
  await t.quieta();
  return r === "aviso" ? `aviso: ${limpio(await alerta.innerText())}` : r;
}
async function guardarCampo(t, campo, doble = false) {
  await (doble ? listoDe(t, campo).dblclick() : listoDe(t, campo).click());
  return contestaEditor(t, [RENGLONES[campo][1]]);
}
async function guardarSeccion(t, etiquetas, doble = false) {
  const b = boton(t, "Guardar cambios", true);
  await (doble ? b.dblclick() : b.click());
  return contestaEditor(t, etiquetas);
}
const usuarioDisponible = (t) => enEditor(t, "Este ID está disponible.").waitFor();

/** Controles a la vista cuyo nombre promete regresar. */
const regresos = (t) =>
  t.page.evaluate(() =>
    [...document.querySelectorAll("a[href], button")]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== "hidden" && !e.closest("aside, footer");
      })
      .map((e) => (e.getAttribute("aria-label") || e.innerText || e.title || "").replace(/\s+/g, " ").trim())
      .filter((n) => /volver|regresar|atr[aá]s|^configuraci[oó]n$|^mis tarjetas$/i.test(n)),
  );

/** Botones y enlaces a la vista que un lector de pantalla no sabria nombrar. */
const sinNombre = (t) =>
  t.page.evaluate(() =>
    [...document.querySelectorAll("button, a[href]")]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        const nombre = [e.getAttribute("aria-label"), e.innerText, e.title, ...[...e.querySelectorAll("img[alt], svg[aria-label]")].map((i) => i.getAttribute("alt") || i.getAttribute("aria-label"))].join("").trim();
        return !nombre && r.width > 1 && r.height > 1 && s.display !== "none" && s.visibility !== "hidden" && !e.closest('[aria-hidden="true"]');
      })
      .map((e) => `${e.tagName.toLowerCase()} de ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`),
  );

/** Textos que casi no se leen contra su fondo liso (contraste menor a `minimo`). */
const pocoContraste = (t, minimo = 3) =>
  t.page.evaluate((min) => {
    const lienzo = document.createElement("canvas");
    lienzo.width = lienzo.height = 1;
    const c = lienzo.getContext("2d", { willReadFrequently: true });
    const rgba = (color) => {
      c.clearRect(0, 0, 1, 1);
      c.fillStyle = "rgba(0,0,0,0)";
      c.fillStyle = color;
      c.fillRect(0, 0, 1, 1);
      const d = c.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const luz = (rgb) => {
      const f = (v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
    };
    const sobre = (arriba, abajo) => [0, 1, 2].map((i) => arriba[i] * arriba[3] + abajo[i] * (1 - arriba[3]));
    const malos = new Map();
    for (const e of document.querySelectorAll("body *")) {
      const texto = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim();
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      if (!texto || r.width < 2 || r.height < 2 || s.visibility === "hidden" || e.closest('[aria-hidden="true"], .sr-only, button:disabled')) continue;
      let opacidad = 1;
      let conDibujo = false;
      const capas = [];
      for (let n = e; n; n = n.parentElement) {
        const sn = getComputedStyle(n);
        opacidad *= Number(sn.opacity);
        if (sn.backgroundImage !== "none") conDibujo = true;
        const f = rgba(sn.backgroundColor);
        if (f[3] > 0 && !capas.some((k) => k[3] === 1)) capas.push(f);
      }
      if (conDibujo || opacidad === 0) continue;
      const fondo = capas.reverse().reduce((abajo, capa) => sobre(capa, abajo), [255, 255, 255]);
      const letra = rgba(s.color);
      const visto = sobre([letra[0], letra[1], letra[2], letra[3] * opacidad], fondo);
      const [a, b] = [luz(visto), luz(fondo)].sort((x, y) => y - x);
      const razon = (a + 0.05) / (b + 0.05);
      if (razon < min) malos.set(texto.slice(0, 45), razon.toFixed(1));
    }
    return [...malos].map(([texto, razon]) => `«${texto}» ${razon}`);
  }, minimo);

/* La sesion vive en una o varias cookies `...-auth-token(.n)`, en base64url. */
async function cookiesDeSesion(t) {
  return (await t.ctx.cookies(BASE)).filter((c) => /-auth-token(\.\d+)?$/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
}
/** El token vence ya, con la sesion viva en la base: la app debe renovarlo sin que se note. */
async function caducarToken(t) {
  const trozos = await cookiesDeSesion(t);
  const crudo = trozos.map((c) => decodeURIComponent(c.value)).join("");
  const sesion = JSON.parse(crudo.startsWith("base64-") ? Buffer.from(crudo.slice(7), "base64url").toString("utf8") : crudo);
  const nuevo = `base64-${Buffer.from(JSON.stringify({ ...sesion, expires_at: Math.floor(Date.now() / 1000) - 120, expires_in: 0 })).toString("base64url")}`;
  const nombre = trozos[0].name.replace(/\.\d+$/, "");
  const partes = nuevo.match(/.{1,3000}/g);
  for (const c of trozos) await t.ctx.clearCookies({ name: c.name });
  await t.ctx.addCookies(partes.map((value, i) => ({ name: partes.length === 1 ? nombre : `${nombre}.${i}`, value, url: BASE, sameSite: "Lax" })));
}
async function borrarCookies(t) {
  for (const c of await cookiesDeSesion(t)) await t.ctx.clearCookies({ name: c.name });
}

/** Lo que recuerda este telefono: solo nombres, nunca los tokens. */
const guardadasEn = (t) => t.page.evaluate(() => JSON.parse(localStorage.getItem("vicino_cuentas_v1") ?? "[]").map((c) => c.nombre));

/** La peticion que guarda algo (accion de servidor) se corta a media via, sin que el navegador se declare sin red. */
async function cortarGuardados(t, hacer) {
  const cortar = (r) => (r.request().method() === "POST" ? r.abort("connectionfailed") : r.fallback());
  await t.ctx.route(`${BASE}/**`, cortar);
  try {
    return await hacer();
  } finally {
    await t.ctx.unroute(`${BASE}/**`, cortar);
  }
}

/* ------------------------------------------------------------------ siembra */

const ultima = (texto) => texto.split("\n").filter(Boolean).at(-1);

/** `quien` le escribe a la tienda y la tienda le contesta con `textos`: quedan sin leer. */
function chatDe(quien, tienda, producto, textos) {
  comoPersona(quien.id, `select public.iniciar_conversacion(${lit(tienda.id)}, ${lit(producto.id)}, 'contacto');`);
  const chat = una(`select id from public.chats where comprador_id = ${lit(quien.id)} and vendedor_id = ${lit(tienda.id)}`);
  for (const texto of textos) comoPersona(tienda.id, `insert into public.messages (chat_id, autor_id, texto) values (${lit(chat.id)}, ${lit(tienda.id)}, ${lit(texto)});`);
  return chat.id;
}
function avisar(quien, { tipo, titulo, mensaje, data = {}, leida = false, hace = 1 }) {
  psql(`insert into public.notifications (user_id, tipo, titulo, mensaje, data, leida, created_at)
    values (${lit(quien.id)}, ${lit(tipo)}, ${lit(titulo)}, ${lit(mensaje)}, ${lit(JSON.stringify(data))}::jsonb, ${leida}, now() - interval '${hace} minutes');`);
}
const guardar = (quien, producto) => psql(`insert into public.favorites (usuario_id, producto_id) values (${lit(quien.id)}, ${lit(producto.id)}) on conflict do nothing;`);
function ventaSembrada(tienda, quien, producto, estado, chat = null) {
  const hecha = estado === "completed";
  return JSON.parse(psql(`insert into public.sale_confirmations (seller_id, buyer_id, product_id, initiated_by, precio_acordado, cantidad, status, seller_confirmed, buyer_confirmed, completed_at, chat_id)
    values (${lit(tienda.id)}, ${lit(quien.id)}, ${lit(producto.id)}, ${lit(tienda.id)}, 150, 1, ${lit(estado)}, true, ${hecha}, ${hecha ? "now()" : "null"}, ${chat ? lit(chat) : "null"})
    returning json_build_object('id', id);`)).id;
}
function citaSembrada(tienda, quien, producto, dias = 3) {
  return JSON.parse(psql(`insert into public.appointments (appointment_date, appointment_start, appointment_end, buyer_id, seller_id, product_id, status)
    values (${lit(fechaPuebla(dias))}, '11:00', '11:30', ${lit(quien.id)}, ${lit(tienda.id)}, ${lit(producto.id)}, 'confirmed') returning json_build_object('id', id);`)).id;
}
const avisosSinLeer = (id) => una(`select count(*)::int as n from public.notifications where user_id = ${lit(id)} and not coalesce(leida, false) and tipo <> 'message'`).n;

const g = {};
const cosas = {};
let sembrado = false;
await paso("Siembra: personas, publicaciones, chats, ventas y avisos", null, async () => {
  const nombres = { ana: "Ana Cuenta", beto: "Beto Vendedor", memo: "Memo Molesto", gema: "Gema Tejidos", nora: "Nora Uno", olga: "Olga Dos", hugo: "Hugo Uno", ines: "Inés Dos", dora: "Dora Clave", elsa: "Elsa Adiós", fito: "Fito Adiós", paco: "Paco Red" };
  for (const [clave, nombre] of Object.entries(nombres)) g[clave] = { ...(await crearCuenta(`${clave}-${SUF}`, nombre)), clave };
  const { ana, beto, gema, nora, olga, hugo, ines, fito, paco } = g;
  hacerVendedora(beto, { negocio: "Dulces Beto" });
  hacerVendedora(gema, { negocio: "Tejidos Gema" });
  hacerVendedora(olga);
  hacerVendedora(ines);
  const pub = (de, titulo, estatus = "disponible") => publicacionDe(de, { titulo, extra: { estatus: lit(estatus) } });
  Object.assign(cosas, {
    pan: pub(beto, "Pan de anís"),
    pausada: pub(beto, "Mermelada en pausa", "pausado"),
    agotada: pub(beto, "Cajeta agotada", "agotado"),
    eliminada: pub(beto, "Alegrías retiradas", "eliminado"),
    deGema: pub(gema, "Gorro tejido"),
    galletas: pub(beto, "Caja de galletas"),
  });
  for (const cual of ["pan", "pausada", "agotada", "eliminada", "deGema"]) guardar(ana, cosas[cual]);
  psql(`update public.profiles set is_hidden = true where id = ${lit(gema.id)};`);
  cosas.chatAna = chatDe(ana, beto, cosas.galletas, ["Hola Ana, ya están las galletas"]);
  cosas.chatPaco = chatDe(paco, beto, cosas.pan, ["Hola Paco"]);
  cosas.ventaAna = ventaSembrada(beto, ana, cosas.galletas, "completed", cosas.chatAna);
  // Cada cuenta de una pareja tiene todo marcado con su nombre: lo que se cuele a la otra, se lee.
  for (const [quien, nombre, recados] of [[nora, "Nora", 2], [olga, "Olga", 1], [hugo, "Hugo", 2], [ines, "Inés", 1]]) {
    const suya = pub(beto, `Rosca para ${nombre}`);
    guardar(quien, suya);
    chatDe(quien, beto, suya, Array.from({ length: recados }, (_, i) => `Recado ${i + 1} para ${nombre}`));
    ventaSembrada(beto, quien, suya, "completed");
    citaSembrada(beto, quien, suya, recados + 3);
    psql(`delete from public.notifications where user_id = ${lit(quien.id)} and tipo <> 'message';`);
    for (let i = 0; i < recados + 1; i++) avisar(quien, { tipo: "sale_completed", titulo: `Aviso ${i + 1} para ${nombre}`, mensaje: `Esto es solo de ${nombre}` });
  }
  pub(olga, "Cobija de Olga");
  pub(ines, "Cuadro de Inés");
  ventaSembrada(beto, fito, cosas.pan, "pending_confirmation", chatDe(fito, beto, cosas.pan, []));
  citaSembrada(beto, fito, cosas.pan, 5);
  sembrado = true;
});
if (!sembrado) {
  process.exitCode = escribirResumen() ? 1 : 0;
  await navegador.close();
  process.exit();
}
const { ana, beto, memo, nora, olga, hugo, ines, dora, elsa, fito, paco } = g;

await paso("Siembra: resena y tarjeta de lealtad", null, async () => {
  comoPersona(ana.id, `insert into public.reviews (sale_confirmation_id, reviewer_id, reviewed_id, product_id, rating, comentario, review_type)
    values (${lit(cosas.ventaAna)}, ${lit(ana.id)}, ${lit(beto.id)}, ${lit(cosas.galletas.id)}, 5, 'Galletas muy ricas', 'buyer_to_seller');`);
  comoPersona(beto.id, "select public.loyalty_programa_guardar(p_nombre => 'Club de las galletas', p_premio => 'Una caja gratis', p_meta_sellos => 5); select public.loyalty_programa_estado('activo');");
  const programa = una(`select id from public.loyalty_programs where seller_id = ${lit(beto.id)}`).id;
  comoPersona(ana.id, `select public.loyalty_inscribirse(${lit(programa)});`);
});

/* ------------------------------------------------------------------ 1. mi perfil */

async function recorrerPerfil(t, yo, et, { breve = false } = {}) {
  const pg = t.page;
  const pila = yo.nombre.split(" ")[0];
  const regresar = async () => {
    await pg.getByLabel("Volver a Editar perfil").click();
    await pg.locator(SECCIONES_DE_EDITAR).waitFor();
    await pg.getByLabel("Volver al perfil").click();
  };
  const pregunta = pg.getByRole("dialog", { name: "¿Salir sin guardar?" });
  const salirSinGuardar = async () => {
    await pregunta.waitFor();
    await pregunta.getByRole("button", { name: "Salir sin guardar" }).click();
    await pg.waitForURL((u) => u.pathname === "/perfil");
  };

  await paso(`${et} Perfil: se ve, abre editar y regresa`, t, async () => {
    await t.ir("/perfil");
    await nombreEnPerfil(t, yo.nombre).waitFor();
    await t.revisar(`${et}-perfil`);
    const mudos = await sinNombre(t);
    await pg.getByRole("link", { name: "Editar perfil" }).first().click();
    await pg.waitForURL(/\/perfil\/editar/);
    await pg.locator(SECCIONES_DE_EDITAR).waitFor();
    await t.revisar(`${et}-editar`);
    await abrirSeccion(t, PERSONALES);
    await t.revisar(`${et}-editar-datos`);
    const fila = enBase(yo.id);
    for (const campo of ["nombre", "username", "bio", "ubicacion"]) {
      const dice = await (await abrirCampo(t, campo)).inputValue();
      exigir(dice === (fila[campo] ?? ""), `${campo} abre con «${corto(dice, 60)}» y en la base dice «${corto(fila[campo], 60)}»`);
      await t.revisar(`${et}-editar-${campo}`);
      await aLaSeccion(t);
    }
    await regresar();
    await pg.waitForURL((u) => u.pathname === "/perfil");
    return mudos.length ? `sin nombre para un lector de pantalla: ${mudos.join(", ")}` : "";
  });

  await paso(`${et} Perfil: guardar un dato, atras del telefono y abrir otra seccion; salir y volver a entrar enseguida`, t, async () => {
    const entra = async () => {
      await pg.getByRole("link", { name: "Editar perfil" }).first().click();
      await pg.waitForURL(/\/perfil\/editar/);
      const abrio = await pg.locator(SECCIONES_DE_EDITAR).waitFor({ timeout: 12_000 }).then(() => true, () => false);
      exigir(abrio, `«Editar perfil» no abrio en 12 s; se ve: «${(await t.leer("main", 160)).replace(/\s+/g, " ")}»`);
    };
    await t.ir("/perfil");
    await entra();
    await escribirCampo(t, "bio", `Vecina del parque ${Date.now() % 10_000}`);
    const dijo = await guardarCampo(t, "bio");
    exigir(dijo === "guardado", dijo);
    await pg.waitForTimeout(1_500);
    await pg.goBack();
    await pg.locator(SECCIONES_DE_EDITAR).waitFor({ timeout: 12_000 });
    await abrirSeccion(t, PERSONALES);
    await pg.goBack();
    await pg.locator(SECCIONES_DE_EDITAR).waitFor({ timeout: 12_000 });
    await pg.goBack();
    await pg.waitForURL((u) => u.pathname === "/perfil");
    await entra();
    await abrirSeccion(t, PERSONALES);
  });

  /* Con prisa: cada toque es uno solo, en cuanto se ve a donde tocar. */
  const renglon = (texto) => editor(t).getByRole("button").filter({ has: pg.getByText(texto, { exact: true }) });
  const letrero = (texto) => editor(t).getByRole("heading", { name: texto, exact: true });
  const lista = pg.locator(SECCIONES_DE_EDITAR).filter({ visible: true });
  const campoAbierto = (campo) => pg.locator(`#${campo}:visible`);
  const enlaceEditar = pg.getByRole("link", { name: "Editar perfil" }).filter({ visible: true }).first();
  /** Desde el perfil, con toques, hasta dejar escrita otra biografia sin guardar. */
  const escribirBio = async (bio) => {
    await t.ir("/perfil");
    await responde(t, "abrir «Editar perfil»", enlaceEditar, lista);
    await responde(t, `abrir «${PERSONALES}»`, renglon(PERSONALES), letrero(PERSONALES));
    await responde(t, "abrir «Biografía»", renglon("Biografía"), campoAbierto("bio"));
    await pg.locator("#bio").fill(bio);
  };

  await paso(`${et} Perfil con prisa: guardar, atras del telefono, y abrir enseguida otra seccion y otro dato`, t, async () => {
    const bio = `Con prisa uno ${Date.now() % 100_000}`;
    await escribirBio(bio);
    const notas = [
      await responde(t, "guardar", listoDe(t, "bio"), renglon("Zona")),
      await responde(t, "atras", atras(t), lista),
      await responde(t, "otra seccion", renglon("Modo Vendedor y negocio"), letrero("Modo Vendedor y negocio")),
      await responde(t, "atras otra vez", atras(t), lista),
      await responde(t, `«${PERSONALES}»`, renglon(PERSONALES), letrero(PERSONALES)),
      await responde(t, "otro dato", renglon("ID de usuario"), campoAbierto("username")),
    ];
    exigir(enBase(yo.id).bio === bio, `en la base quedo «${corto(enBase(yo.id).bio, 60)}»`);
    return notas.join(" · ");
  });

  await paso(`${et} Perfil con prisa: guardar, salir por la barra y volver a entrar antes de 30 segundos`, t, async () => {
    const bio = `Con prisa dos ${Date.now() % 100_000}`;
    await escribirBio(bio);
    const notas = [await responde(t, "guardar", listoDe(t, "bio"), renglon("Zona"))];
    const salio = Date.now();
    // En el telefono la barra no se ve dentro del editor: se regresa al perfil con sus flechas.
    if (t.ancho === 375) {
      notas.push(await responde(t, "regresar a las secciones", pg.getByLabel("Volver a Editar perfil"), lista));
      notas.push(await responde(t, "regresar al perfil", pg.getByLabel("Volver al perfil"), pestana(t, "chat")));
    }
    notas.push(await responde(t, "Chat en la barra", pestana(t, "chat"), mensajes(t)));
    notas.push(await responde(t, "Perfil en la barra", pestana(t, "perfil"), enlaceEditar));
    notas.push(await responde(t, "volver a entrar", enlaceEditar, lista));
    const fuera = segundos(salio);
    notas.push(await responde(t, `«${PERSONALES}»`, renglon(PERSONALES), letrero(PERSONALES)));
    notas.push(await responde(t, "«Biografía»", renglon("Biografía"), campoAbierto("bio")));
    const dice = await pg.locator("#bio:visible").inputValue();
    exigir(dice === bio, `al volver a entrar la biografia dice «${corto(dice, 60)}» y se guardo «${bio}»`);
    return `volvio a los ${fuera} · ${notas.join(" · ")}`;
  });

  await paso(`${et} Perfil con prisa: guardar y tocar otro renglon sin esperar el aviso`, t, async () => {
    const bio = `Con prisa tres ${Date.now() % 100_000}`;
    await escribirBio(bio);
    const guardarYTocar = async () => {
      await listoDe(t, "bio").click({ timeout: TOPE });
      await renglon("Zona").click({ timeout: TOPE });
    };
    const notas = [
      await responde(t, "guardar y tocar «Zona»", guardarYTocar, campoAbierto("ubicacion")),
      await responde(t, "regresar a la seccion", pg.getByLabel("Volver a la sección"), letrero(PERSONALES)),
      await responde(t, "tocar «Nombre»", renglon("Nombre"), campoAbierto("nombre")),
      await responde(t, "atras", atras(t), letrero(PERSONALES)),
      await responde(t, "regresar a las secciones", pg.getByLabel("Volver a Editar perfil"), lista),
    ];
    exigir(enBase(yo.id).bio === bio, `en la base quedo «${corto(enBase(yo.id).bio, 60)}»`);
    return notas.join(" · ");
  });

  const nuevo = { nombre: `${pila} Sofía Núñez`, usuario: `${yo.clave}_nueva_${SUF}`, bio: "Hago pan 🥐 y mandados.\nCerca del parque, ¡pregunta!", ubicacion: "San Andrés Cholula, Pue." };
  await paso(`${et} Perfil: cambiar nombre, usuario, descripcion y ubicacion con doble toque`, t, async () => {
    let salieron = 0;
    const contar = (r) => {
      if (r.method() === "POST" && r.headers()["next-action"] && new URL(r.url()).pathname === "/perfil/editar") salieron++;
    };
    await abrirEditor(t);
    pg.on("request", contar);
    // El nombre, con su «Listo»; los otros tres se quedan escritos y se guardan juntos.
    await escribirCampo(t, "nombre", nuevo.nombre);
    const solo = await guardarCampo(t, "nombre", true);
    exigir(solo === "guardado" && enBase(yo.id).nombre === nuevo.nombre, `el nombre: ${solo}, en la base «${enBase(yo.id).nombre}»`);
    await escribirCampo(t, "username", nuevo.usuario);
    await usuarioDisponible(t);
    await aLaSeccion(t);
    await escribirCampo(t, "bio", nuevo.bio);
    await aLaSeccion(t);
    await escribirCampo(t, "ubicacion", nuevo.ubicacion);
    await aLaSeccion(t);
    const r = await guardarSeccion(t, ["ID de usuario", "Biografía", "Zona"], true);
    pg.off("request", contar);
    exigir(r === "guardado", r);
    await t.ir("/perfil");
    await nombreEnPerfil(t, nuevo.nombre).waitFor();
    const texto = await cuerpo(t);
    for (const algo of [`@${nuevo.usuario}`, "Hago pan 🥐 y mandados.", nuevo.ubicacion]) exigir(texto.includes(algo), `en el perfil no se lee «${algo}»`);
    const fila = enBase(yo.id);
    exigir(fila.nombre === nuevo.nombre && fila.username === nuevo.usuario && fila.bio === nuevo.bio && fila.ubicacion === nuevo.ubicacion, `en la base quedo ${JSON.stringify(fila).slice(0, 300)}`);
    return `guardados que salieron con los dos dobles toques: ${salieron}`;
  });

  const SIN_ESPACIOS = "El ID no puede tener espacios. Usa guion bajo (_) para separar palabras.";
  await paso(`${et} Perfil: nombres de usuario que no se pueden`, t, async () => {
    const ajeno = enBase(beto.id).username;
    const EN_USO = ["Este ID ya está en uso. Elige otro.", "Ese nombre de usuario ya esta en uso."];
    // Lo que dice el campo y, si se puede mandar con «Guardar cambios», lo que contesta el servidor.
    const intentos = [["repetido", ajeno, ...EN_USO], ["con espacios", "pan de anis", SIN_ESPACIOS], ["con acentos", "pañería", "Usa solo letras sin acentos (a–z), números y guion bajo (_)."]];
    if (!breve) intentos.push(["repetido en mayusculas", ajeno.toUpperCase(), ...EN_USO], ["corto", "ab", "Usa al menos 3 caracteres.", "Usa al menos 3 caracteres."], ["vacio", "", "Escribe un ID.", "Escribe un ID."], ["reservado", "vicino", "Este ID está reservado. Elige otro.", "Ese nombre de usuario esta reservado."]);
    const dichos = [];
    const malos = [];
    for (const [cual, valor, enElCampo, alMandarlo] of intentos) {
      await abrirEditor(t);
      const bio = `Bio escrita junto a un usuario ${cual}`;
      await escribirCampo(t, "bio", bio);
      await aLaSeccion(t);
      const campo = await escribirCampo(t, "username", valor);
      const dijo = await enEditor(t, enElCampo).waitFor({ timeout: 10_000 }).then(() => true, () => false);
      if (await listoDe(t, "username").isEnabled()) {
        await listoDe(t, "username").click();
        await espera(1500);
      }
      const visto = corto(await editor(t).innerText(), 200);
      const sigue = await campo.isVisible();
      dichos.push(`${cual} → ${dijo ? enElCampo : visto}`);
      if (!dijo || !sigue || enBase(yo.id).username !== nuevo.usuario) malos.push(`${cual}: dice «${visto}», en la base @${enBase(yo.id).username}`);
      if (sigue) await aLaSeccion(t);
      if ((await (await abrirCampo(t, "bio")).inputValue()) !== bio) malos.push(`${cual}: se perdio lo escrito en la bio`);
      if (!alMandarlo) continue;
      // «Guardar cambios» si lo manda: la bio se guarda, el usuario no, y se dice por que.
      await aLaSeccion(t);
      await boton(t, "Guardar cambios", true).click();
      const aMedias = await enEditor(t, "Cambios guardados en Biografía. Corrige los campos señalados para terminar.").waitFor({ timeout: 25_000 }).then(() => true, () => false);
      const aviso = await editor(t).getByRole("alert").first().innerText({ timeout: 5_000 }).then(limpio, () => "nada");
      const fila = enBase(yo.id);
      dichos.push(`${cual}, con «Guardar cambios» → ${aviso}`);
      if (!aMedias || aviso !== alMandarlo || fila.username !== nuevo.usuario || fila.bio !== bio) malos.push(`${cual}, con «Guardar cambios»: dice «${aviso}», en la base @${fila.username} y bio «${corto(fila.bio, 60)}»`);
    }
    psql(`update public.profiles set bio = ${lit(nuevo.bio)} where id = ${lit(yo.id)};`);
    console.log(`      ${dichos.join("\n      ")}`);
    exigir(!malos.length, malos.join(" ;; "));
  });

  await paso(`${et} Perfil: volver al usuario de antes y con espacios a los lados`, t, async () => {
    const otro = `${yo.clave}_otra_${SUF}`;
    // Con espacios ya no se guarda recortado: el campo no los acepta, lo dice y se queda como estaba.
    await abrirEditor(t);
    const campo = await escribirCampo(t, "username", `  ${otro}  `);
    await enEditor(t, SIN_ESPACIOS).waitFor();
    const quedo = await campo.inputValue();
    exigir(quedo === nuevo.usuario && (await listoDe(t, "username").isDisabled()) && enBase(yo.id).username === nuevo.usuario, `con espacios a los lados el campo dice «${quedo}» y la base @${enBase(yo.id).username}`);
    for (const valor of [otro, nuevo.usuario]) {
      await abrirEditor(t);
      await escribirCampo(t, "username", valor);
      await usuarioDisponible(t);
      const r = await guardarCampo(t, "username");
      exigir(r === "guardado" && enBase(yo.id).username === valor, `«${valor}»: ${r}, en la base @${enBase(yo.id).username}`);
    }
  });

  await paso(`${et} Perfil: vaciar descripcion y zona las quita`, t, async () => {
    await abrirEditor(t);
    await escribirCampo(t, "bio", "");
    await aLaSeccion(t);
    await escribirCampo(t, "ubicacion", "");
    await aLaSeccion(t);
    const r = await guardarSeccion(t, ["Biografía", "Zona"]);
    const fila = enBase(yo.id);
    await t.ir("/perfil");
    await nombreEnPerfil(t, nuevo.nombre).waitFor();
    const sigue = (await cuerpo(t)).includes("Hago pan");
    psql(`update public.profiles set bio = ${lit(nuevo.bio)}, ubicacion = ${lit(nuevo.ubicacion)} where id = ${lit(yo.id)};`);
    exigir(r === "guardado" && !fila.bio && !fila.ubicacion && !sigue, `${r}; quedo descripcion «${corto(fila.bio, 40)}» y zona «${fila.ubicacion}»`);
  });

  await paso(`${et} Perfil: un nombre de puros espacios no se acepta callado`, t, async () => {
    await abrirEditor(t);
    await escribirCampo(t, "nombre", "     ");
    const r = await guardarCampo(t, "nombre");
    const { nombre } = enBase(yo.id);
    if (nombre !== nuevo.nombre) psql(`update public.profiles set nombre = ${lit(nuevo.nombre)} where id = ${lit(yo.id)};`);
    exigir(nombre === nuevo.nombre, `${r}: el nombre paso de «${nuevo.nombre}» a «${nombre}» sin avisar`);
    exigir(r === "aviso: El nombre es obligatorio", `no se guardo, pero dice «${r}»`);
    return r;
  });

  await paso(`${et} Perfil: salir sin guardar pregunta o conserva lo escrito`, t, async () => {
    const escrito = { nombre: `${pila} Cambio Sin Guardar`, bio: "Una descripción larga que me costó escribir y que no he guardado." };
    await abrirEditor(t);
    for (const campo of ["nombre", "bio"]) {
      await escribirCampo(t, campo, escrito[campo]);
      await aLaSeccion(t);
    }
    await regresar();
    exigir(await pregunta.waitFor({ timeout: 5_000 }).then(() => true, () => false), `salio a ${t.ruta} sin preguntar`);
    await t.revisar(`${et}-salir-sin-guardar`, { completa: false });
    await pregunta.getByRole("button", { name: "Seguir editando" }).click();
    await pregunta.waitFor({ state: "hidden" });
    for (const campo of ["nombre", "bio"]) {
      const queda = await (await abrirCampo(t, campo)).inputValue();
      exigir(queda === escrito[campo], `tras «Seguir editando», ${campo} dice «${queda}»: lo escrito se perdio`);
      await aLaSeccion(t);
    }
    await regresar();
    await salirSinGuardar();
    const fila = enBase(yo.id);
    exigir(fila.nombre === nuevo.nombre && fila.bio === nuevo.bio, `se guardo sin tocar Listo: ${JSON.stringify(fila).slice(0, 200)}`);
  });

  await paso(`${et} Perfil: foto con el recortador (mover, acercar, cancelar, guardar)`, t, async () => {
    await t.ir("/perfil");
    const entrada = pg.locator('[data-navigation-kind="profile"] input[type="file"]').first();
    await entrada.setInputFiles({ name: "nota.txt", mimeType: "text/plain", buffer: Buffer.from("hola") });
    const noEsFoto = await t.aviso(/no es una imagen/, 8_000).catch(() => "sin aviso");
    const dialogo = pg.getByRole("dialog", { name: "Ajusta tu foto de perfil" });
    const antes = enBase(yo.id).foto;
    await entrada.setInputFiles(FOTO([200, 60, 60]));
    await dialogo.waitFor();
    await t.revisar(`${et}-recortador`, { completa: false });
    const caja = await dialogo.locator(".reactEasyCrop_Container, [data-testid='container']").first().boundingBox();
    if (caja) {
      await pg.mouse.move(caja.x + caja.width / 2, caja.y + caja.height / 2);
      await pg.mouse.down();
      await pg.mouse.move(caja.x + caja.width / 2 - 60, caja.y + caja.height / 2 + 10, { steps: 6 });
      await pg.mouse.up();
    }
    await dialogo.getByLabel("Zoom").fill("2");
    await dialogo.getByRole("button", { name: "Cancelar" }).click();
    await dialogo.waitFor({ state: "hidden" });
    exigir(enBase(yo.id).foto === antes, "cancelar el recorte cambio la foto");
    await entrada.setInputFiles(FOTO([40, 120, 200]));
    await dialogo.waitFor();
    await dialogo.getByLabel("Zoom").fill("1.6");
    const sinSubir = (r) => r.abort("connectionfailed");
    olvidarAvisos(t);
    await t.ctx.route(`${SUPA}/storage/**`, sinSubir);
    await dialogo.getByRole("button", { name: "Guardar foto" }).click();
    const alFallar = await t.aviso(/foto/i, 20_000);
    await t.ctx.unroute(`${SUPA}/storage/**`, sinSubir);
    exigir((await dialogo.isVisible()) && enBase(yo.id).foto === antes, "al fallar la subida se cerro el recortador o cambio la foto");
    await dialogo.getByRole("button", { name: "Guardar foto" }).dblclick();
    await dialogo.waitFor({ state: "hidden", timeout: 25_000 });
    const foto = await hastaQue(() => enBase(yo.id).foto, (f) => f && f !== antes);
    exigir(foto && foto !== antes, "la foto no quedo en la base");
    await t.quieta();
    // El optimizador de Next no acepta imagenes de 127.0.0.1: aqui se mira que la pantalla pida la nueva y que el archivo sirva.
    const archivoNuevo = foto.split("/").at(-1);
    const pide = await hastaQue(() => pg.locator('[data-navigation-kind="profile"] img').first().evaluate((i) => decodeURIComponent(i.currentSrc || i.src)).catch(() => ""), (s) => s.includes(archivoNuevo), 8_000);
    const archivo = await fetch(foto);
    exigir(pide.includes(archivoNuevo) && archivo.ok && /image/.test(archivo.headers.get("content-type")), `la pantalla pide «${pide.slice(-60)}» y el archivo contesta ${archivo.status}`);
    return `${noEsFoto} · subida cortada: ${alFallar}${caja ? "" : " · no se encontro el area para arrastrar"}`;
  });

  {
    await paso(`${et} Perfil: textos muy largos no rompen la pantalla`, t, async () => {
      await abrirEditor(t);
      const largo = "Mariaguadalupedelosangelesconcepcion".repeat(3).slice(0, 100);
      await escribirCampo(t, "nombre", largo);
      await aLaSeccion(t);
      await escribirCampo(t, "bio", "🥐".repeat(40) + "supercalifragilisticoespialidoso".repeat(12).slice(0, 380));
      await aLaSeccion(t);
      const r = await guardarSeccion(t, ["Nombre", "Biografía"]);
      exigir(r === "guardado", r);
      const datos = await t.revisar(`${et}-editar-largo`);
      await t.ir("/perfil");
      await nombreEnPerfil(t, largo).waitFor();
      const suyo = await t.revisar(`${et}-perfil-largo`);
      let menu = suyo;
      if (t.ancho !== 1280) {
        await abrirMenu(t);
        menu = await t.revisar(`${et}-menu-largo`, { completa: false });
        await boton(t, "Cerrar menú").click();
      }
      await t.ir(`/vendedor/${yo.id}`);
      const publico = await t.revisar(`${et}-tienda-larga`);
      psql(`update public.profiles set nombre = ${lit(nuevo.nombre)}, bio = ${lit(nuevo.bio)} where id = ${lit(yo.id)};`);
      const mal = [["editar perfil", datos], ["perfil", suyo], ["menu", menu], ["perfil publico", publico]].filter(([, i]) => i.sobra > 0).map(([n, i]) => `${n} se sale ${i.sobra}px`);
      exigir(!mal.length, mal.join(", "));
    });

    await paso(`${et} Perfil: foto desde Editar perfil, sin Listo y con Listo`, t, async () => {
      const antes = enBase(yo.id).foto;
      const archivos = () => una(`select count(*)::int as n from storage.objects where bucket_id = 'avatars' and name like ${lit(`${yo.id}/%`)}`).n;
      const habia = archivos();
      // La foto elegida se queda en el telefono, a la vista, hasta «Guardar cambios».
      const elegir = async (color) => {
        await abrirEditor(t);
        await abrirSeccion(t, PERSONALES);
        await editor(t).locator('input[type="file"]').setInputFiles(FOTO(color, 600, 900));
        const d = pg.getByRole("dialog", { name: "Ajustar foto o video" });
        await d.waitFor();
        await d.getByRole("button", { name: "Recortar y usar" }).click();
        await d.waitFor({ state: "hidden", timeout: 25_000 });
        const enseña = await hastaQue(() => editor(t).getByAltText("Avatar", { exact: true }).getAttribute("src", { timeout: 1_000 }).catch(() => ""), (s) => (s ?? "").startsWith("blob:"));
        exigir((enseña ?? "").startsWith("blob:"), `la foto elegida no se ve: «${corto(enseña, 80)}»; dice ${(await alertas(t)).join(" ") || "nada"}`);
        await t.quieta();
      };
      await elegir([30, 160, 90]);
      await regresar();
      exigir(await pregunta.waitFor({ timeout: 5_000 }).then(() => true, () => false), `sin guardar: salio a ${t.ruta} y la foto elegida se perdio sin avisar`);
      await salirSinGuardar();
      exigir(enBase(yo.id).foto === antes && archivos() === habia, `sin guardar: la foto cambio o quedo un archivo suelto (${habia} → ${archivos()})`);
      await elegir([160, 30, 160]);
      const r = await guardarSeccion(t, ["Foto de perfil"]);
      const foto = enBase(yo.id).foto;
      exigir(r === "guardado" && foto && foto !== antes, `con «Guardar cambios»: ${r}`);
      const archivo = await fetch(foto);
      exigir(archivo.ok && /image/.test(archivo.headers.get("content-type")), `el archivo de la foto nueva contesta ${archivo.status}`);
      const deAntes = await fetch(antes).then((x) => x.status, () => 0);
      return `sin guardar pregunta y no deja archivo; archivos ${habia} → ${archivos()}, el de antes ${deAntes}`;
    });
  }
  return nuevo;
}

/* ------------------------------------------------------------------ 2. configuracion */

async function abrirMenu(t) {
  const titulo = t.page.getByRole("heading", { name: "Mi cuenta" });
  if (!(await titulo.isVisible().catch(() => false))) await t.tocarHasta(boton(t, "Menú de cuenta"), titulo);
}
async function ponerTema(t, oscuro) {
  await t.ir("/perfil");
  if (t.ancho === 1280) {
    await t.tocarHasta(boton(t, oscuro ? "Cambiar a modo oscuro" : "Cambiar a modo claro"), boton(t, oscuro ? "Cambiar a modo claro" : "Cambiar a modo oscuro"));
    return;
  }
  await abrirMenu(t);
  const s = t.page.getByRole("switch", { name: "Modo oscuro" });
  if ((await s.getAttribute("aria-checked")) !== String(oscuro)) await s.click();
  await espera(300);
  await boton(t, "Cerrar menú").click();
}
/** Anota cada tema que se llega a pintar, cuadro por cuadro. */
function grabarTema() {
  window.__temas = [];
  const mirar = () => {
    if (document.body) {
      const v = `${document.documentElement.classList.contains("dark") ? "oscuro" : "claro"} ${getComputedStyle(document.body).backgroundColor}`;
      if (window.__temas.at(-1) !== v) window.__temas.push(v);
    }
    requestAnimationFrame(mirar);
  };
  requestAnimationFrame(mirar);
}

async function recorrerConfiguracion(t, yo, et, { breve = false } = {}) {
  const pg = t.page;
  /** Marca los renglones de la pantalla de Configuracion, sin contar menus ni pie. */
  const renglones = () =>
    pg.evaluate(() => {
      const h = [...document.querySelectorAll("h1")].find((e) => e.textContent.trim() === "Configuración");
      let caja = h;
      while (caja.parentElement && caja.querySelectorAll('a[href^="/"]').length < 4) caja = caja.parentElement;
      return [...caja.querySelectorAll('a[href^="/"]')].map((a, i) => {
        a.setAttribute("data-renglon", String(i));
        return { texto: a.innerText.replace(/\s+/g, " ").trim(), href: a.getAttribute("href") };
      });
    });

  await paso(`${et} Configuracion: cada renglon abre algo y deja regresar`, t, async () => {
    await t.ir("/configuracion");
    await pg.getByRole("heading", { name: "Configuración", level: 1 }).waitFor();
    await t.revisar(`${et}-configuracion`);
    const lista = await renglones();
    const malos = [];
    for (let i = 0; i < lista.length; i++) {
      if (!t.ruta.startsWith("/configuracion")) await t.ir("/configuracion");
      await renglones();
      await pg.locator(`[data-renglon="${i}"]`).click();
      const abrio = await pg.waitForURL((u) => u.pathname === lista[i].href.split(/[?#]/)[0], { timeout: 20_000 }).then(() => true, () => false);
      await t.quieta();
      await espera(700);
      const h1 = await titulo(t);
      const vuelta = await regresos(t);
      await pg.goBack();
      const regreso = await pg.waitForURL((u) => u.pathname === "/configuracion", { timeout: 15_000 }).then(() => true, () => false);
      await t.quieta();
      console.log(`      «${corto(lista[i].texto, 40)}» → ${lista[i].href} · ${h1} · para regresar: ${vuelta.join(", ") || "nada en la pantalla"} · atras: ${regreso ? "vuelve" : t.ruta}`);
      if (!abrio || !regreso || h1 === "sin titulo" || /404/.test(h1)) malos.push(`${lista[i].texto}: abrio ${abrio}, atras ${regreso}, titulo «${h1}»`);
    }
    exigir(lista.length >= 5 && !malos.length, malos.join(" ;; ") || `solo hay ${lista.length} renglones`);
    return `${lista.length} renglones`;
  });

  if (!breve) {
    await paso(`${et} Menu de cuenta: todo lo que ofrece existe`, t, async () => {
      await t.ir("/perfil");
      await abrirMenu(t);
      await t.revisar(`${et}-menu`, { completa: false });
      const hrefs = await pg.locator('[data-modal-open="true"] a[href^="/"]').evaluateAll((as) => as.map((a) => [a.innerText.replace(/\s+/g, " ").trim(), a.getAttribute("href")]));
      await boton(t, "Cerrar menú").click();
      const malos = [];
      for (const [texto, href] of hrefs) {
        const r = await pg.goto(`${BASE}${href}`, { timeout: 60_000 });
        await t.quieta();
        const h1 = await titulo(t);
        console.log(`      «${corto(texto, 40)}» → ${href} (${r?.status()}) · ${h1} · para regresar: ${(await regresos(t)).join(", ") || "nada en la pantalla"}`);
        if ((r?.status() ?? 500) >= 400 || h1 === "sin titulo") malos.push(`${texto}: ${r?.status()} «${h1}»`);
      }
      exigir(hrefs.length >= 9 && !malos.length, malos.join(" ;; ") || `solo hay ${hrefs.length} enlaces`);
    });
  }

  await paso(`${et} Notificaciones por tipo: se guardan, tambien con doble toque`, t, async () => {
    await t.ir("/configuracion/notificaciones");
    await pg.locator('[data-preferencias-listas="true"]').waitFor();
    await t.revisar(`${et}-notificaciones-tipos`);
    const claves = { "Mensajes de chat": "chat", "Ventas y citas": "ventas", Comunidades: "comunidades", "Novedades de VICINO": "novedades" };
    const enPantalla = async (n) => (await pg.getByRole("switch", { name: n }).getAttribute("aria-checked")) === "true";
    const prefiere = (k) => enBase(yo.id).prefs?.[k] !== false;
    for (const [nombre, clave] of Object.entries(claves)) {
      const antes = await enPantalla(nombre);
      await pg.getByRole("switch", { name: nombre }).click();
      const quedo = await hastaQue(() => prefiere(clave), (v) => v === !antes, 10_000);
      exigir(quedo === !antes && (await enPantalla(nombre)) === !antes, `${nombre}: estaba ${antes}, en la base quedo ${quedo}`);
    }
    await pg.getByRole("switch", { name: "Comunidades" }).dblclick();
    await espera(3000);
    const dobles = [await enPantalla("Comunidades"), prefiere("comunidades")];
    exigir(dobles[0] === dobles[1], `tras el doble toque la pantalla dice ${dobles[0]} y la base ${dobles[1]}`);
    const fuera = Object.fromEntries(await Promise.all(Object.keys(claves).map(async (n) => [n, await enPantalla(n)])));
    await t.ir("/configuracion/notificaciones");
    await pg.locator('[data-preferencias-listas="true"]').waitFor();
    for (const n of Object.keys(claves)) exigir((await enPantalla(n)) === fuera[n], `${n} cambio al recargar`);
    return corto((/Aquí puedes elegir[^.]*\.?/.exec(await cuerpo(t)) ?? ["sin explicar que aqui no suenan"])[0]);
  });

  await paso(`${et} Notificaciones: si no se guarda, lo dice, regresa el interruptor y deja reintentar`, t, async () => {
    olvidarAvisos(t);
    const s = pg.getByRole("switch", { name: "Ventas y citas" });
    const antes = await s.getAttribute("aria-checked");
    const dicho = await cortarGuardados(t, async () => {
      await s.click();
      return t.aviso(/./, 15_000);
    });
    await espera(600);
    exigir((await s.getAttribute("aria-checked")) === antes, "el interruptor quedo en lo que no se guardo");
    const reintentar = pg.locator("[data-sonner-toast]").getByRole("button", { name: "Reintentar" });
    if (await reintentar.count()) {
      await reintentar.first().click();
      await hastaQue(() => s.getAttribute("aria-checked"), (v) => v !== antes, 8_000);
      // El interruptor se mueve antes de que conteste el servidor.
      const base = await hastaQue(() => enBase(yo.id).prefs?.ventas !== false, (v) => String(v) !== antes, 15_000);
      exigir(String(base) === (await s.getAttribute("aria-checked")) && String(base) !== antes, "Reintentar no lo guardo");
    }
    return dicho;
  });

  await paso(`${et} Bloquear desde el perfil y desbloquear desde Configuracion`, t, async () => {
    await t.ir(`/vendedor/${memo.id}`);
    await t.tocarHasta(pg.locator("main, body").first().getByRole("button", { name: "Más opciones" }).first(), pg.getByText("Bloquear usuario").first());
    await pg.getByText("Bloquear usuario").first().click();
    await pg.getByText("¿Bloquear a Memo Molesto?").waitFor();
    await boton(t, "Bloquear", true).click();
    const cuantos = () => una(`select count(*)::int as n from public.user_blocks where blocker_id = ${lit(yo.id)}`).n;
    exigir((await hastaQue(cuantos, (n) => n === 1)) === 1, "no quedo bloqueado");
    await t.quieta();
    const despues = `${t.ruta} · ${corto((await t.avisos.at(-1)) ?? "sin aviso", 90)}`;
    await t.ir("/configuracion/bloqueados");
    await t.revisar(`${et}-bloqueados`);
    await boton(t, "Desbloquear a Memo Molesto").click();
    await pg.getByText("Desbloqueada", { exact: true }).waitFor();
    exigir((await hastaQue(cuantos, (n) => n === 0)) === 0, "sigue bloqueado en la base");
    await espera(1500);
    await t.quieta();
    await t.ir("/configuracion/bloqueados");
    await pg.getByText("No has bloqueado a nadie").waitFor();
    return `tras bloquear: ${despues}`;
  });

  await paso(`${et} Tema oscuro: se queda al recargar y no parpadea`, t, async () => {
    await ponerTema(t, true);
    exigir(await pg.evaluate(() => document.documentElement.classList.contains("dark")), "no cambio a oscuro");
    await t.ctx.addInitScript(grabarTema);
    const vistos = {};
    for (const ruta of ["/configuracion", "/perfil"]) {
      await t.ir(ruta);
      vistos[ruta] = await pg.evaluate(() => window.__temas);
    }
    const parpadeo = Object.entries(vistos).filter(([, v]) => v.some((x) => x.startsWith("claro")));
    const flojos = {};
    for (const ruta of breve ? ["/configuracion"] : ["/configuracion", "/perfil", "/perfil/editar", "/perfil/editar?seccion=datos-personales", "/perfil/editar?seccion=datos-personales&campo=bio", "/notificaciones", "/favoritos", "/historial", "/tarjetas", "/configuracion/notificaciones"]) {
      await t.ir(ruta);
      const malos = await pocoContraste(t);
      if (malos.length) flojos[ruta] = malos.slice(0, 6);
      if (ruta === "/configuracion" || ruta === "/perfil") await t.revisar(`${et}-oscuro${ruta.replace(/\//g, "-")}`);
    }
    if (Object.keys(flojos).length) console.log(`      poco contraste en oscuro: ${JSON.stringify(flojos)}`);
    exigir(!parpadeo.length, `parpadea: ${JSON.stringify(parpadeo)}`);
    return `pintado: ${JSON.stringify(vistos["/perfil"])}`;
  });

  await paso(`${et} Tema claro: vuelve y tambien se queda`, t, async () => {
    await ponerTema(t, false);
    await t.ir("/configuracion");
    const r = await pg.evaluate(() => ({ oscuro: document.documentElement.classList.contains("dark"), guardado: localStorage.getItem("vicino-theme"), temas: window.__temas }));
    exigir(!r.oscuro && r.guardado === "light" && r.temas.every((x) => x.startsWith("claro")), JSON.stringify(r));
    const flojos = await pocoContraste(t);
    return flojos.length ? `poco contraste en claro: ${flojos.slice(0, 5).join(", ")}` : "";
  });
}

/* ------------------------------------------------------------------ 3. varias cuentas */

async function abrirCuentas(t) {
  const lista = t.page.getByRole("list", { name: "Cuentas en este dispositivo" });
  if (await lista.isVisible().catch(() => false)) return lista;
  if (t.ancho === 1280) await t.tocarHasta(boton(t, "Cuentas", true), lista);
  else {
    await abrirMenu(t);
    await t.tocarHasta(boton(t, /^Cuentas: /), lista);
  }
  await espera(400);
  return lista;
}
async function irAAgregar(t) {
  await t.ir("/perfil");
  await abrirCuentas(t);
  await boton(t, "Agregar cuenta").click();
  await t.page.getByText("Estás agregando otra cuenta.").waitFor();
  await t.page.locator("#email").waitFor();
  await espera(500);
}
async function cambiarA(t, quien) {
  await t.ir("/perfil");
  await abrirCuentas(t);
  const inicio = Date.now();
  await boton(t, `Cambiar a ${quien.nombre}`).click();
  await nombreEnPerfil(t, quien.nombre).waitFor({ timeout: 30_000 });
  await t.quieta();
  return ((Date.now() - inicio) / 1000).toFixed(1);
}
/** Otra pestana del mismo navegador: comparte la sesion y lo guardado. */
async function otraPestana(t) {
  const otra = Object.assign(Object.create(Object.getPrototypeOf(t)), t, { page: await t.ctx.newPage() });
  otra.page.setDefaultTimeout(20_000);
  return otra;
}
const activaEn = async (t) => {
  await t.ir("/perfil");
  return limpio(await t.page.locator('[data-navigation-kind="profile"] h1').first().innerText({ timeout: 8_000 }).catch(() => `(${t.ruta})`));
};

async function recorrerCuentas(t, a, b, et) {
  const pg = t.page;
  const pila = (c) => c.nombre.split(" ")[0];
  const enOrden = () => guardadasEn(t).then((n) => n.join(" + ") || "ninguna");

  await paso(`${et} Cuentas: cancelar al agregar deja la que estaba`, t, async () => {
    await t.ir("/perfil");
    await abrirCuentas(t);
    await t.revisar(`${et}-hoja-cuentas`, { completa: false });
    await irAAgregar(t);
    await t.revisar(`${et}-agregar-cuenta`);
    await boton(t, "Cancelar", true).click();
    await nombreEnPerfil(t, a.nombre).waitFor();
    return `guardadas: ${await enOrden()}`;
  });

  await paso(`${et} Cuentas: contrasena equivocada al agregar no toca la que estaba`, t, async () => {
    await irAAgregar(t);
    await pg.locator("#email").fill(b.email);
    await pg.locator("#password").fill("no-es-esta-clave");
    await pg.locator('button[type="submit"]').first().click();
    const dicho = await hastaQue(async () => (await alertas(t)).join(" "), Boolean, 15_000);
    exigir((await activaEn(t)) === a.nombre, "se perdio la sesion de la primera");
    return dicho || "sin mensaje";
  });

  await paso(`${et} Cuentas: agregar otra y ver las dos`, t, async () => {
    await irAAgregar(t);
    await t.entrar(b);
    await nombreEnPerfil(t, b.nombre).waitFor();
    const guardadas = await guardadasEn(t);
    exigir(guardadas.length === 2, `el telefono recuerda: ${guardadas.join(", ")}`);
    await abrirCuentas(t);
    await t.revisar(`${et}-hoja-dos-cuentas`, { completa: false });
    const texto = await cuerpo(t);
    exigir(texto.includes(a.nombre) && texto.includes(b.nombre), "la hoja no muestra las dos");
  });

  await paso(`${et} Cuentas: cambiar entre las dos sin volver a entrar`, t, async () => {
    const tiempos = [];
    for (const quien of [a, b, a]) tiempos.push(`${pila(quien)} ${await cambiarA(t, quien)} s`);
    return tiempos.join(", ");
  });

  await paso(`${et} Cuentas: nada de una se ve en la otra`, t, async () => {
    const rutas = ["/perfil", "/chat", "/notificaciones", "/favoritos", "/historial?tab=compras", "/citas", "/tarjetas", "/configuracion/notificaciones"];
    const mal = [];
    const vistos = [];
    for (const [quien, otra] of [[a, b], [b, a]]) {
      if ((await activaEn(t)) !== quien.nombre) await cambiarA(t, quien);
      for (const ruta of rutas) {
        await t.ir(ruta);
        const texto = await cuerpo(t);
        const colado = new RegExp(`.{0,40}\\b${pila(otra)}(?![a-záéíóú]).{0,40}`, "i").exec(texto);
        if (colado) mal.push(`como ${pila(quien)} en ${ruta}: «${colado[0]}»`);
        if (["/chat", "/notificaciones", "/favoritos", "/historial?tab=compras", "/citas"].includes(ruta) && !new RegExp(`para ${pila(quien)}`).test(texto)) vistos.push(`${pila(quien)} no ve lo suyo en ${ruta}: «${corto(texto.slice(-300), 200)}»`);
      }
    }
    exigir(!mal.length && !vistos.length, [...mal, ...vistos].join(" ;; "));
  });

  await paso(`${et} Cuentas: cambiar de cuenta y regresar con «atras» ensena lo de la que esta abierta`, t, async () => {
    const mal = [];
    for (const ruta of ["/notificaciones", "/chat"]) {
      if ((await activaEn(t)) !== a.nombre) await cambiarA(t, a);
      await t.ir(ruta);
      await abrirCuentas(t);
      await boton(t, `Cambiar a ${b.nombre}`).click();
      await nombreEnPerfil(t, b.nombre).waitFor({ timeout: 30_000 });
      await t.quieta();
      await pg.goBack();
      await t.quieta();
      await espera(1200);
      const texto = await cuerpo(t);
      const de = [a, b].map(pila).filter((n) => new RegExp(`para ${n}`).test(texto));
      console.log(`      ${ruta}: tras cambiar a ${pila(b)} y regresar queda en ${t.ruta} con lo de ${de.join(" y ") || "nadie"}`);
      if (de.includes(pila(a))) mal.push(ruta);
    }
    exigir(!mal.length, `al regresar a ${mal.join(" y ")} se ve lo de ${pila(a)}`);
  });

  await paso(`${et} Cuentas: el contador es el de la cuenta abierta`, t, async () => {
    const enLaBarra = (cual) => pg.locator(`aside a[href="${cual === "mensajes" ? "/chat" : "/notificaciones"}"]`).first().innerText().then((s) => /\d+/.exec(s)?.[0] ?? "0");
    const leer = (cual) => t.ancho === 1280 ? enLaBarra(cual) : pg.locator(`[aria-label$="${cual} sin leer"]`).evaluateAll((es) => es.filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.getAttribute("aria-label")).at(0) ?? "0");
    const dichos = [];
    const mal = [];
    for (const quien of [a, b]) {
      if ((await activaEn(t)) !== quien.nombre) await cambiarA(t, quien);
      await t.ir("/buscar");
      await espera(1500);
      const chats = una(`select coalesce(sum(no_leidos_comprador), 0)::int as n from public.chats where comprador_id = ${lit(quien.id)}`).n;
      const [enChat, enCampana] = [await leer("mensajes"), await leer("notificaciones")];
      dichos.push(`${pila(quien)}: chat «${enChat}» de ${chats}, campana «${enCampana}» de ${avisosSinLeer(quien.id)}`);
      if ((parseInt(enChat, 10) !== chats || parseInt(enCampana, 10) !== avisosSinLeer(quien.id))) mal.push(dichos.at(-1));
    }
    exigir(!mal.length, mal.join(" ;; "));
    return dichos.join(" ;; ");
  });

  await paso(`${et} Cuentas: cambiar sin red avisa y no deja a medias`, t, async () => {
    if ((await activaEn(t)) !== a.nombre) await cambiarA(t, a);
    await abrirCuentas(t);
    const corta = (r) => r.abort("connectionfailed");
    await t.ctx.route(`${SUPA}/auth/**`, corta);
    olvidarAvisos(t);
    await boton(t, `Cambiar a ${b.nombre}`).click();
    const dicho = await hastaQue(async () => [...(await alertas(t)), avisosNuevos(t)].filter(Boolean).join(" | "), Boolean, 40_000);
    await t.ctx.unroute(`${SUPA}/auth/**`, corta);
    t.leidos = t.avisos.length;
    exigir(dicho, "no dijo nada en 40 s");
    exigir((await activaEn(t)) === a.nombre, `quedo como ${await activaEn(t)}`);
    exigir((await guardadasEn(t)).length === 2, `el telefono olvido una: ${await enOrden()}`);
    return dicho;
  });

  await paso(`${et} Cuentas: con una pestana abierta de cada una no se mezclan`, t, async () => {
    if ((await activaEn(t)) !== a.nombre) await cambiarA(t, a);
    await abrirEditor(t);
    await escribirCampo(t, "bio", `Texto que ${pila(a)} estaba escribiendo`);
    const bioDeB = enBase(b.id).bio;
    const otra = await otraPestana(t);
    await cambiarA(otra, b);
    await espera(4000);
    const primera = `${t.ruta} · ${corto(await cuerpo(t), 110)}`;
    const sigueEnElFormulario = t.ruta.startsWith("/perfil/editar");
    if (sigueEnElFormulario) {
      await listoDe(t, "bio").click().catch(() => {});
      await espera(4000);
    }
    exigir(enBase(b.id).bio === bioDeB && enBase(b.id).nombre === b.nombre, `lo que escribia ${pila(a)} se guardo en la cuenta de ${pila(b)}: ${JSON.stringify(enBase(b.id)).slice(0, 200)}`);
    const quien = await activaEn(t);
    await otra.page.close();
    exigir(quien === b.nombre, `la primera pestana quedo como ${quien}`);
    return `al cambiar en la otra, la primera quedo en ${primera}${sigueEnElFormulario ? " (seguia con el formulario de la otra cuenta)" : ""}`;
  });

  await paso(`${et} Cuentas: con red lenta, el formulario de la otra pestana no se guarda en la cuenta que no es`, t, async () => {
    if ((await activaEn(t)) !== a.nombre) await cambiarA(t, a);
    const deB = enBase(b.id);
    await abrirEditor(t);
    await escribirCampo(t, "bio", `Descripción que ${pila(a)} estaba escribiendo`);
    // La primera pestana se entera del cambio y se va al inicio, pero el inicio tarda ocho segundos en llegar.
    const alInicio = (u) => u.pathname === "/";
    const tarda = async (r) => {
      await espera(8_000);
      await r.fallback().catch(() => {});
    };
    await pg.route(alInicio, tarda);
    const otra = await otraPestana(t);
    await cambiarA(otra, b);
    const sigue = await pg.locator("#bio").isVisible().catch(() => false);
    const seVeia = `${t.ruta} «${corto(await cuerpo(t).catch(() => ""), 90)}»`;
    const toco = sigue && (await listoDe(t, "bio").click({ timeout: 4_000, noWaitAfter: true }).then(() => true, () => false));
    // Desde el PR del 28-dic en la noche el servidor compara de quién es el formulario y lo dice.
    const dice = toco ? await pg.getByRole("alert").filter({ hasText: "otra cuenta" }).first().innerText({ timeout: 4_000 }).catch(() => "") : "";
    const quedo = await hastaQue(() => enBase(b.id), (x) => x.bio !== deB.bio, 9_000);
    await pg.unroute(alInicio, tarda);
    await otra.page.close();
    await espera(1_500);
    psql(`update public.profiles set nombre = ${lit(deB.nombre)}, bio = ${deB.bio ? lit(deB.bio) : "null"}, ubicacion = ${deB.ubicacion ? lit(deB.ubicacion) : "null"}, foto = ${deB.foto ? lit(deB.foto) : "null"} where id = ${lit(b.id)};`);
    exigir(quedo.bio === deB.bio && quedo.nombre === deB.nombre, `la cuenta de ${pila(b)} quedo con nombre «${quedo.nombre}» y descripcion «${quedo.bio}», que eran de ${pila(a)}`);
    return sigue ? `el formulario seguia a la vista${toco ? `, al tocar «Listo» ${dice ? `dice «${corto(dice, 140)}»` : "no alcanzo a decir nada"}` : ", no se alcanzo a tocar «Listo»"} y no se guardo en la otra` : `el formulario ya no estaba: ${seVeia}`;
  });

  await paso(`${et} Cuentas: si la otra ya vencio, lo explica y deja entrar`, t, async () => {
    if ((await activaEn(t)) !== a.nombre) await cambiarA(t, a);
    olvidarSesiones(b.id);
    await abrirCuentas(t);
    olvidarAvisos(t);
    await boton(t, `Cambiar a ${b.nombre}`).click();
    const dicho = await hastaQue(async () => [...(await alertas(t)), avisosNuevos(t)].filter(Boolean).join(" | "), Boolean, 25_000);
    t.leidos = t.avisos.length;
    await t.quieta();
    const donde = t.ruta;
    const correo = await pg.locator("#email").inputValue({ timeout: 1500 }).catch(() => null);
    exigir(dicho || donde.startsWith("/login"), "no dijo nada");
    exigir((await activaEn(t)) === a.nombre, "se perdio la que si servia");
    return `${dicho || "sin mensaje"} · quedo en ${donde}${correo === null ? "" : ` con el correo «${correo ? "puesto" : "vacio"}»`} · guardadas: ${await enOrden()}`;
  });

  await paso(`${et} Cuentas: quitar una desde Configuracion`, t, async () => {
    if ((await guardadasEn(t)).length < 2) {
      await irAAgregar(t);
      await t.entrar(b);
      await nombreEnPerfil(t, b.nombre).waitFor();
      await cambiarA(t, a);
    }
    await t.ir("/configuracion");
    await boton(t, `Quitar ${b.nombre} de este dispositivo`).click();
    await pg.getByText(`¿Quitar ${b.nombre}?`).waitFor();
    await t.revisar(`${et}-quitar-cuenta`, { completa: false });
    await boton(t, "Quitar", true).click();
    const dicho = await t.aviso(/ya no está en este dispositivo/);
    exigir((await enOrden()) === a.nombre || (await guardadasEn(t)).length === 1, `el telefono recuerda: ${await enOrden()}`);
    exigir((await hastaQue(() => sesionesDe(b.id), (n) => n === 0, 10_000)) === 0, "la sesion quitada sigue viva en la base");
    exigir((await activaEn(t)) === a.nombre, "se perdio la que quedaba");
    return dicho;
  });

  await paso(`${et} Cuentas: salir de una pasa a la otra sin contrasena`, t, async () => {
    await irAAgregar(t);
    await t.entrar(b);
    await nombreEnPerfil(t, b.nombre).waitFor();
    await t.ir("/configuracion");
    await boton(t, "Cerrar sesión", true).click();
    const pregunta = corto(/¿Cerrar sesión\?.{0,220}/.exec(await cuerpo(t))?.[0] ?? "sin pregunta");
    await boton(t, `Sí, pasar a ${a.nombre}`).click();
    await hastaQue(() => t.ruta, (r) => !r.startsWith("/configuracion"), 25_000);
    await t.quieta();
    exigir((await activaEn(t)) === a.nombre, `quedo como ${await activaEn(t)}`);
    exigir((await enOrden()) === (await guardadasEn(t))[0] && sesionesDe(b.id) === 0, `recuerda ${await enOrden()}; sesiones de la que salio: ${sesionesDe(b.id)}`);
    return pregunta;
  });

  await paso(`${et} Cuentas: con cinco guardadas, agregar otra lo explica`, t, async () => {
    await t.ir("/perfil");
    const antes = await pg.evaluate(() => localStorage.getItem("vicino_cuentas_v1"));
    await pg.evaluate(() => {
      const cuentas = JSON.parse(localStorage.getItem("vicino_cuentas_v1") ?? "[]");
      const extra = Array.from({ length: 5 - cuentas.length }, (_, i) => ({ userId: `00000000-0000-4000-8000-00000000000${i + 2}`, email: `extra${i}@example.invalid`, nombre: `Extra ${i + 1}`, username: null, foto: null, accessToken: "x", refreshToken: "x", ultimoUso: i + 1 }));
      localStorage.setItem("vicino_cuentas_v1", JSON.stringify([...cuentas, ...extra]));
      window.dispatchEvent(new StorageEvent("storage", { key: "vicino_cuentas_v1" }));
    });
    try {
      const cuantas = (await guardadasEn(t)).length;
      const hoja = await abrirCuentas(t);
      const nota = await t.revisar(`${et}-cinco-cuentas`, { completa: false });
      const pie = limpio(await boton(t, "Agregar cuenta").innerText());
      olvidarAvisos(t);
      await boton(t, "Agregar cuenta").click({ timeout: 4_000 }).catch(() => {});
      const dicho = await hastaQue(async () => [...(await alertas(t)), avisosNuevos(t)].filter(Boolean).join(" | "), Boolean, 6_000);
      exigir(cuantas === 5 && !t.ruta.startsWith("/login") && /máximo|gestiona/i.test(`${pie} ${dicho}`), `con ${cuantas}: «${pie}», y al tocar «${dicho}» en ${t.ruta}`);
      return `«${pie}» · al tocar: «${dicho}» · filas ${await hoja.getByRole("listitem").count()} · se sale ${nota.sobra ?? 0}px`;
    } finally {
      await pg.evaluate((v) => localStorage.setItem("vicino_cuentas_v1", v), antes);
      await t.ir("/perfil");
    }
  });

  await paso(`${et} Cuentas: salir de todas no deja nada en el telefono`, t, async () => {
    await irAAgregar(t);
    await t.entrar(b);
    await nombreEnPerfil(t, b.nombre).waitFor();
    const otra = await otraPestana(t);
    await otra.ir("/notificaciones");
    await t.ir("/notificaciones");
    await t.ir("/configuracion");
    await boton(t, "Salir de todas las cuentas").click();
    await pg.getByText("¿Salir de todas las cuentas?").waitFor();
    await t.revisar(`${et}-salir-de-todas`, { completa: false });
    await boton(t, "Confirmar salir de todas las cuentas").click();
    await hastaQue(() => t.ruta, (r) => r.startsWith("/login") || r === "/", 30_000);
    await t.quieta();
    const donde = t.ruta;
    await hastaQue(() => otra.ruta, (r) => r.startsWith("/login"), 15_000);
    const enLaOtra = otra.ruta;
    await otra.page.close();
    for (let i = 0; i < 2; i++) {
      await pg.goBack({ timeout: 10_000 }).catch(() => {});
      await espera(1200);
    }
    const alRegresar = `${t.ruta}, marcas ${((await cuerpo(t)).match(new RegExp(`para (${pila(a)}|${pila(b)})`, "g")) ?? []).length}`;
    await t.ir("/login");
    const saludo = await pg.getByText("Continuar como", { exact: true }).count();
    exigir((await guardadasEn(t)).length === 0 && saludo === 0, `el telefono aun recuerda: ${await enOrden()}`);
    const vivas = [sesionesDe(a.id), sesionesDe(b.id)];
    exigir(vivas.every((n) => n === 0), `sesiones vivas en la base: ${vivas.join(" y ")}`);
    await t.ir("/perfil");
    exigir(t.ruta.startsWith("/login"), `sin sesion abrio ${t.ruta}`);
    exigir(enLaOtra.startsWith("/login"), `la otra pestana se quedo en ${enLaOtra}`);
    return `quedo en ${donde}; la otra pestana en ${enLaOtra}; al regresar: ${alRegresar}`;
  });
}

try {
  /* ---------------------------------------------------------------- a 375 px */
  const A = await abrir(ana);
  const B = await abrir(beto);
  const nuevo = await recorrerPerfil(A, ana, "375");

  await paso("375 El cambio se ve en el chat, en las resenas y en el perfil publico", B, async () => {
    const mal = [];
    const buscar = async (ruta, que) => {
      await B.ir(ruta);
      const texto = await cuerpo(B);
      for (const algo of que) if (!texto.includes(algo)) mal.push(`en ${ruta.replace(/[0-9a-f-]{36}/, "<id>")} no se lee «${algo}»`);
      if (/Ana Cuenta/.test(texto)) mal.push(`en ${ruta.replace(/[0-9a-f-]{36}/, "<id>")} sigue el nombre viejo`);
    };
    await buscar("/chat", [nuevo.nombre]);
    await buscar(`/chat/${cosas.chatAna}`, [nuevo.nombre]);
    await buscar(`/vendedor/${ana.id}`, [nuevo.nombre, "Hago pan 🥐 y mandados."]);
    await B.ir(`/vendedor/${beto.id}`);
    await B.tocarHasta(boton(B, /^Reseñas/), B.page.getByText("Galletas muy ricas"));
    const texto = await cuerpo(B);
    if (!texto.includes(nuevo.nombre)) mal.push("en las reseñas de la tienda no sale el nombre nuevo");
    exigir(!mal.length, mal.join(" ;; "));
  });

  await paso("375 El nombre nuevo de la tienda se ve en guardados, chat y tienda", B, async () => {
    await abrirEditor(B);
    await escribirCampo(B, "nombre_negocio", "Dulces Beto y Familia");
    const r = await guardarCampo(B, "nombre_negocio");
    exigir(r === "guardado" && enBase(beto.id).nombre_negocio === "Dulces Beto y Familia", `${r}; en la base: ${enBase(beto.id).nombre_negocio}`);
    const mal = [];
    for (const ruta of ["/favoritos", "/chat", `/chat/${cosas.chatAna}`, `/vendedor/${beto.id}`]) {
      await A.ir(ruta);
      if (!(await cuerpo(A)).includes("Dulces Beto y Familia")) mal.push(ruta.replace(/[0-9a-f-]{36}/, "<id>"));
    }
    exigir(!mal.length, `sigue el nombre viejo en ${mal.join(", ")}`);
  });

  await paso("375 Dos personas piden el mismo usuario a la vez: una se lo queda y a la otra se le dice", A, async () => {
    const mismo = `mismo_${SUF}`;
    for (const t of [A, B]) {
      await abrirEditor(t);
      await escribirCampo(t, "username", mismo);
      // A las dos se les dice que esta libre: quien decide es la base.
      await usuarioDisponible(t);
    }
    const dichos = await Promise.all([A, B].map((t) => guardarCampo(t, "username")));
    const quedo = [ana, beto].map((c) => enBase(c.id).username);
    exigir(quedo.filter((u) => u === mismo).length === 1 && dichos.includes("guardado") && dichos.some((d) => /en uso/.test(d)), `se dijo ${JSON.stringify(dichos)} y en la base quedo ${JSON.stringify(quedo)}`);
    return dichos.join(" / ");
  });

  await recorrerConfiguracion(A, ana, "375");

  await paso("375 Chat: el aviso de la lista", A, async () => {
    await A.ir(`/chat?chatError=${encodeURIComponent("Prueba uno dos tres")}`);
    return (await cuerpo(A)).includes("Prueba uno dos tres") ? "a la vista" : "no sale";
  });

  await paso("375 Ayuda y legales: cada enlace abre algo", A, async () => {
    const vistos = new Map();
    const malos = [];
    for (const ruta of ["/centro-de-ayuda", "/terminos", "/privacidad", "/acerca-de", "/eliminar-cuenta"]) {
      await A.ir(ruta);
      const { dentroDeLaApp, anclas, correos } = await A.page.evaluate(() => {
        const as = [...document.querySelectorAll("main a[href]")].map((a) => [a.innerText.replace(/\s+/g, " ").trim(), a.getAttribute("href")]);
        return {
          dentroDeLaApp: as.filter(([, h]) => /^\/(?!\/)/.test(h)),
          anclas: as.filter(([, h]) => h.startsWith("#") && h.length > 1 && !document.getElementById(decodeURIComponent(h.slice(1)))).map(([t]) => t),
          correos: as.filter(([, h]) => /^mailto:[^@]+@[^@]+/.test(h)).length,
        };
      });
      if (anclas.length) malos.push(`${ruta}: no llevan a ningun lado ${anclas.join(", ")}`);
      const lineas = [];
      for (const [texto, href] of dentroDeLaApp) {
        if (!vistos.has(href)) {
          const r = await A.ctx.request.get(`${BASE}${href}`, { timeout: 60_000 });
          vistos.set(href, `${r.status()} ${new URL(r.url()).pathname}`);
          if (r.status() >= 400) malos.push(`${ruta} · «${texto}» → ${href}: ${r.status()}`);
        }
        const fue = vistos.get(href);
        if (!fue.endsWith(` ${href.split(/[?#]/)[0]}`)) lineas.push(`«${corto(texto, 40)}» ${href} → ${fue}`);
      }
      console.log(`      ${ruta}: ${dentroDeLaApp.length} enlaces, ${correos} de correo${lineas.length ? ` · terminan en otra parte: ${lineas.join(", ")}` : ""}`);
    }
    exigir(!malos.length, malos.join(" ;; "));
  });

  await paso("375 Aviso de cambio legal: se lee, se abre el documento, se cierra y ya no vuelve a salir", A, async () => {
    const resumen = `Prueba del robot ${SUF}: cambia como te avisamos.`;
    const aviso = (t) => t.page.getByRole("status").filter({ hasText: resumen });
    psql(`insert into public.legal_documents (documento, version, publicado_en, vigente_desde, sustancial, resumen)
      values ('aviso', '99.9', now(), now() + interval '45 days', true, ${lit(resumen)});`);
    try {
      await A.ir("/perfil");
      await aviso(A).waitFor();
      const dice = corto(await aviso(A).innerText(), 200);
      exigir(/Vamos a actualizar .*Aviso de Privacidad/.test(dice) && /Entra en vigor el .*\d{4}/.test(dice), `el aviso dice «${dice}»`);
      await A.revisar("375-aviso-cambio-legal");
      await aviso(A).getByRole("link", { name: "Leer el documento actual" }).click();
      await A.page.waitForURL((u) => u.pathname === "/privacidad");
      await A.page.getByRole("heading", { level: 1, name: /Privacidad/ }).first().waitFor();
      await A.page.goBack();
      await aviso(A).waitFor();
      await aviso(A).getByRole("button", { name: "Cerrar el aviso" }).click();
      await aviso(A).waitFor({ state: "hidden" });
      for (const ruta of ["/perfil", "/"]) {
        await A.ir(ruta);
        await A.quieta();
        exigir((await aviso(A).count()) === 0, `cerrado, volvio a salir en ${ruta}`);
      }
      await B.ir("/perfil");
      await aviso(B).waitFor();
      return `${dice} · cerrado por una persona, a otra le sigue saliendo`;
    } finally {
      psql("delete from public.legal_documents where documento = 'aviso' and version = '99.9';");
    }
  });

  await paso("375 Con la pantalla quieta no se piden cosas sin parar", A, async () => {
    const pedidos = new Map();
    const alPedir = (r) => pedidos.set(r, `${r.method()} ${new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, "<id>").slice(0, 60)}`);
    const alAcabar = (r) => pedidos.delete(r);
    A.page.on("request", alPedir);
    A.page.on("requestfinished", alAcabar);
    A.page.on("requestfailed", alAcabar);
    const malos = [];
    for (const ruta of [`/chat/${cosas.chatAna}`, "/perfil", "/notificaciones"]) {
      await A.page.goto(`${BASE}${ruta}`);
      await espera(5_000);
      const colgados = [...pedidos.values()];
      const nuevos = [];
      const contar = (r) => nuevos.push(`${r.method()} ${new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/g, "<id>").slice(0, 60)}`);
      A.page.on("request", contar);
      await espera(10_000);
      A.page.off("request", contar);
      console.log(`      ${ruta.replace(/[0-9a-f-]{36}/g, "<id>")}: a los 5 s sin terminar ${colgados.join(", ") || "nada"}; en 10 s quieta pidio ${nuevos.length}: ${[...new Set(nuevos)].join(", ") || "nada"}`);
      if (nuevos.length > 5) malos.push(`${ruta}: ${nuevos.length} en 10 s`);
    }
    A.page.off("request", alPedir);
    A.page.off("requestfinished", alAcabar);
    A.page.off("requestfailed", alAcabar);
    exigir(!malos.length, malos.join(" ;; "));
  });

  /* ---------------------------------------------------------------- 5. guardados, tarjetas, historial y avisos */
  await paso("375 Guardados: en pausa, agotada, eliminada y de alguien suspendido", A, async () => {
    await A.ir("/favoritos");
    await A.revisar("375-favoritos");
    const tarjetas = await A.page.getByRole("region").filter({ has: A.page.getByLabel("Quitar de favoritos") }).evaluateAll((es) => es.map((e) => `${e.getAttribute("aria-label")}: ${e.innerText.replace(/\s+/g, " ").trim()}`));
    console.log(`      ${tarjetas.join("\n      ")}`);
    const texto = await cuerpo(A);
    exigir(texto.includes("Pan de anís"), "no sale la que si esta a la venta");
    exigir(tarjetas.length === 4, `esperaba 4 que ya no estan y hay ${tarjetas.length}`);
    const enPausa = tarjetas.filter((x) => x.includes("Mermelada en pausa"));
    exigir(enPausa.length === 1 && !tarjetas.some((x) => /\bUsuario\b/.test(x)), `la que esta en pausa, la agotada, la eliminada y la de la suspendida se ven iguales, sin decir cual era: ${[...new Set(tarjetas)].join(" ;; ")}`);
  });

  await paso("375 Guardados: quitar cada una; al final no queda la pantalla vacia", A, async () => {
    const guardados = () => una(`select count(*)::int as n from public.favorites where usuario_id = ${lit(ana.id)}`).n;
    await A.ir("/favoritos");
    for (let i = 0; i < 4; i++) {
      const quedan = guardados();
      await A.page.getByRole("region").getByLabel("Quitar de favoritos").first().click();
      exigir((await hastaQue(guardados, (n) => n === quedan - 1)) === quedan - 1, "no se quito de la base");
      await espera(500);
    }
    await A.page.getByLabel(/quitar de favoritos|favorito/i).first().click();
    exigir((await hastaQue(guardados, (n) => n === 0)) === 0, "la que si esta a la venta no se quito");
    await espera(2500);
    const texto = limpio(await A.textoVisible("main"));
    await A.ir("/favoritos");
    await A.page.getByText("Sin favoritos").waitFor();
    exigir(/Sin favoritos|Pan de anís/.test(texto), `tras quitar la ultima solo se lee «${corto(texto, 120)}»`);
    return `tras quitar la ultima: «${corto(texto, 120)}»`;
  });

  await paso("375 Tarjetas de lealtad: lista, detalle, regreso y programa en pausa", A, async () => {
    await A.ir("/tarjetas");
    await A.page.getByText("Club de las galletas").first().waitFor();
    await A.revisar("375-tarjetas");
    await A.page.locator('a[href^="/tarjetas/"]').first().click();
    await A.page.getByAltText("Código QR de tu tarjeta").waitFor();
    await A.revisar("375-tarjeta");
    const detalle = corto(/\d+ de \d+ sellos.{0,90}/.exec(await cuerpo(A))?.[0]);
    await A.page.getByRole("link", { name: "Mis tarjetas" }).click();
    await A.page.waitForURL((u) => u.pathname === "/tarjetas");
    comoPersona(beto.id, "select public.loyalty_programa_estado('pausado');");
    await A.ir("/tarjetas");
    await A.page.getByText("Programa en pausa").waitFor();
    await A.ir(`/tarjetas/${NO_EXISTE}`);
    return `${detalle} · una que no existe: «${corto(await A.textoVisible("main"), 120)}»`;
  });

  await paso("375 Historial: compras, ventas, estados y regreso", A, async () => {
    ventaSembrada(beto, ana, cosas.pan, "cancelled");
    ventaSembrada(beto, ana, cosas.pan, "expired");
    ventaSembrada(beto, ana, cosas.pan, "pending_confirmation", cosas.chatAna);
    await A.ir("/historial");
    const alAbrir = corto(await A.textoVisible("main"), 160);
    await A.tocarHasta(boton(A, /^Mis compras/), A.page.getByText("Caja de galletas"));
    await A.revisar("375-historial");
    const texto = await cuerpo(A);
    for (const algo of ["Completada", "Pendiente", "Cancelada", "Expirada", "Reseña dejada"]) exigir(texto.includes(algo), `no se lee «${algo}»`);
    const vuelta = await regresos(A);
    await A.page.reload();
    await A.quieta();
    exigir((await cuerpo(A)).includes("Caja de galletas"), "al recargar vuelve a Mis ventas");
    return `al abrir: «${alAbrir}» · para regresar: ${vuelta.join(", ") || "sin nombre"} · sin nombre: ${(await sinNombre(A)).join(", ") || "nada"}`;
  });

  await paso("375 Avisos: el de venta completada lleva a quien compro a su compra", A, async () => {
    const venta = una(`select id from public.sale_confirmations where buyer_id = ${lit(ana.id)} and status = 'pending_confirmation' limit 1`).id;
    psql(`delete from public.notifications where user_id = ${lit(ana.id)};`);
    comoPersona(ana.id, `select public.confirmar_venta(${lit(venta)});`);
    const aviso = una(`select titulo, mensaje from public.notifications where user_id = ${lit(ana.id)} and tipo = 'sale_completed' limit 1`);
    await A.ir("/notificaciones");
    await A.page.getByRole("button", { name: /Venta completada/ }).first().click();
    await A.page.waitForURL((u) => u.pathname !== "/notificaciones", { timeout: 20_000 });
    await A.quieta();
    await espera(700);
    const texto = corto(await A.textoVisible("main"), 200);
    exigir(!/Sin ventas aún/.test(texto) && /Pan de anís/.test(texto), `dice «${aviso.titulo} ${aviso.mensaje}» y abre ${A.ruta}: «${texto}»`);
    return `${A.ruta} · «${texto}»`;
  });

  await paso("375 Historial con prisa: abrir una compra, atras, salir por la barra y volver antes de 30 segundos", A, async () => {
    const porResenar = una(`select count(*)::int as n from public.sale_confirmations where buyer_id = ${lit(ana.id)} and product_id = ${lit(cosas.pan.id)} and status = 'completed'`).n;
    exigir(porResenar > 0, "no se puede: fallo el paso anterior, que deja una compra completada");
    const historial = A.page.getByRole("heading", { name: "Historial", exact: true, level: 1 });
    // Solo sale en «Mis compras», en la compra completada que falta resenar.
    const compra = A.page.getByRole("link", { name: /^Dejar reseña/ }).filter({ visible: true }).first();
    const entrar = async (cual) => [
      await responde(A, `${cual}: menu`, boton(A, "Menú de cuenta"), A.page.getByRole("heading", { name: "Mi cuenta" })),
      await responde(A, `${cual}: «Compras y ventas»`, A.page.getByRole("link", { name: "Compras y ventas" }), historial),
      await responde(A, `${cual}: «Mis compras»`, boton(A, /^Mis compras/), compra),
    ];
    await A.ir("/perfil");
    const notas = await entrar("primera vez");
    notas.push(await responde(A, "abrir la compra", compra, A.page.getByRole("heading", { name: "Dejar reseña", exact: true, level: 1 })));
    notas.push(await responde(A, "atras", atras(A), compra));
    notas.push(await responde(A, "«Mis ventas»", boton(A, /^Mis ventas/), A.page.getByText("Sin ventas aún")));
    // Historial no tiene barra de abajo: se sale por «Volver al Inicio», y de ahi por la barra.
    const salio = Date.now();
    notas.push(await responde(A, "salir a Inicio", A.page.getByTitle("Volver al Inicio"), pestana(A, "chat")));
    notas.push(await responde(A, "Chat en la barra", pestana(A, "chat"), mensajes(A)));
    const otraVez = await entrar("segunda vez");
    return `volvio y respondio a los ${segundos(salio)} · ${[...notas, ...otraVez].join(" · ")}`;
  });

  await paso("375 Avisos: leer uno, el globo baja y se queda", A, async () => {
    psql(`delete from public.notifications where user_id = ${lit(ana.id)} and tipo <> 'message';`);
    avisar(ana, { tipo: "sale_completed", titulo: "Venta lista", mensaje: "Tu compra quedó confirmada", hace: 1 });
    avisar(ana, { tipo: "cita_agendada", titulo: "Cita que ya no existe", mensaje: "Mañana a las 11:00", data: { appointment_id: NO_EXISTE }, hace: 2 });
    avisar(ana, { tipo: "comunidad_comentario", titulo: "Comentario en comunidad borrada", mensaje: "Alguien comentó", data: { community_id: NO_EXISTE, post_id: NO_EXISTE }, hace: 3 });
    avisar(ana, { tipo: "comunidad_evento", titulo: "Evento de comunidad borrada", mensaje: "El evento cambió", data: { community_id: NO_EXISTE, event_id: NO_EXISTE }, hace: 4 });
    avisar(ana, { tipo: "solicitud_oferta", titulo: "Oferta en solicitud borrada", mensaje: "Te ofrecieron algo", data: { request_id: NO_EXISTE }, hace: 5 });
    avisar(ana, { tipo: "recordatorio_cliente", titulo: "Chat que ya no existe", mensaje: "Escríbele a tu cliente", data: { chat_id: NO_EXISTE }, hace: 6 });
    avisar(ana, { tipo: "tipo_nuevo", titulo: "Aviso sin destino", mensaje: "No lleva a ningún lado", hace: 7 });
    await A.ir("/notificaciones");
    await A.revisar("375-avisos");
    const globo = () => A.page.locator('[aria-label$="notificaciones sin leer"]').first().getAttribute("aria-label", { timeout: 3_000 }).catch(() => "sin globo");
    const antes = await globo();
    await A.page.getByRole("button", { name: /Aviso sin destino/ }).click();
    await hastaQue(() => avisosSinLeer(ana.id), (n) => n === 6);
    const despues = await hastaQue(globo, (g1) => g1.startsWith("6"), 6_000);
    exigir(avisosSinLeer(ana.id) === 6 && despues.startsWith("6"), `globo: «${antes}» → «${despues}», en la base quedan ${avisosSinLeer(ana.id)}`);
    const cabecera = /\d+ sin leer/.exec(await cuerpo(A))?.[0];
    return `globo «${antes}» → «${despues}», cabecera «${cabecera}», y al tocarlo se quedo en ${A.ruta}`;
  });

  await paso("375 Avisos que llevan a algo que ya no existe: se entiende y se puede volver", A, async () => {
    const malos = [];
    for (const titulo of ["Cita que ya no existe", "Comentario en comunidad borrada", "Evento de comunidad borrada", "Oferta en solicitud borrada", "Chat que ya no existe"]) {
      await A.ir("/notificaciones");
      await A.page.getByRole("button", { name: new RegExp(titulo) }).click();
      await A.page.waitForURL((u) => u.pathname !== "/notificaciones", { timeout: 20_000 }).catch(() => {});
      await A.quieta();
      await espera(500);
      const texto = corto(await A.textoVisible("main"), 170);
      const ruta = A.ruta.replace(/[0-9a-f-]{36}/g, "<id>");
      await A.page.goBack();
      await A.quieta();
      const volvio = A.ruta.startsWith("/notificaciones");
      console.log(`      ${titulo} → ${ruta} · «${texto}» · atras: ${volvio ? "vuelve" : A.ruta}`);
      if (!volvio || !texto || /undefined|null/.test(texto)) malos.push(`${titulo}: ${ruta} «${texto}», atras lleva a ${A.ruta}`);
    }
    exigir(!malos.length, malos.join(" ;; "));
  });

  await paso("375 Avisos: marcar todo como leido, sin red y con red", A, async () => {
    psql(`update public.notifications set leida = false where user_id = ${lit(ana.id)} and tipo <> 'message';`);
    await A.ir("/notificaciones");
    olvidarAvisos(A);
    const todo = boton(A, "Marcar todo como leído");
    const dicho = await cortarGuardados(A, async () => {
      await todo.click();
      return A.aviso(/./, 15_000);
    });
    exigir(avisosSinLeer(ana.id) === 7 && (await todo.isVisible()), "sin guardarse, la pantalla los dio por leidos");
    await todo.click();
    exigir((await hastaQue(() => avisosSinLeer(ana.id), (n) => n === 0)) === 0, `quedan ${avisosSinLeer(ana.id)}`);
    await A.ir("/notificaciones");
    exigir((await todo.count()) === 0 && !/sin leer/.test(await A.textoVisible("main")), "al recargar siguen sin leer");
    return dicho;
  });

  /* ---------------------------------------------------------------- 3. varias cuentas a 375 */
  const N = await abrir(nora);
  await recorrerCuentas(N, nora, olga, "375");
  await N.cerrar();

  /* ---------------------------------------------------------------- 4. contrasena y acceso */
  const D = await abrir(dora);
  const D2 = await abrir(dora);
  const claveVieja = dora.password;
  const claveNueva = `${claveVieja.slice(0, 12)}-Ñu3va`;

  await paso("375 Contrasena: el camino de la ayuda con la sesion abierta", D, async () => {
    await D.ir("/configuracion");
    const enConfiguracion = /contrase/i.test(await D.textoVisible("main"));
    await D.ir("/centro-de-ayuda");
    await D.page.getByText("¿Cómo cambio o recupero mi contraseña?").click();
    await D.page.getByRole("link", { name: "Pedir el enlace" }).click();
    await D.page.waitForURL(/\/forgot-password/);
    await D.page.locator("#email").fill(dora.email);
    const desde = Date.now() - 1000;
    await D.page.locator('button[type="submit"]').first().click();
    const correo = await correoPara(dora.email, { desde });
    await D.quieta();
    await D.revisar("375-correo-enviado");
    return `en Configuracion ${enConfiguracion ? "si" : "no"} se menciona la contrasena; llego «${correo.asunto}» y la pantalla dice «${corto(await D.textoVisible("main"), 200)}»`;
  });

  await paso("375 Contrasena: el enlace del correo abre la pantalla y valida", D, async () => {
    const { recovery_token: token } = una(`select recovery_token from auth.users where id = ${lit(dora.id)}`);
    const regreso = `${BASE}/auth/callback-server?next=${encodeURIComponent("/reset-password?next=/")}`;
    const r = await fetch(`${SUPA}/auth/v1/verify?token=${encodeURIComponent(token)}&type=recovery&redirect_to=${encodeURIComponent(regreso)}`, { redirect: "manual" });
    const code = new URL(r.headers.get("location") ?? "http://x/").searchParams.get("code");
    exigir(code, `el enlace del correo no trajo codigo: ${r.status}`);
    await D.ir(`${regreso}&code=${code}`);
    exigir(D.ruta.startsWith("/reset-password"), `el enlace llevo a ${D.ruta}`);
    await D.revisar("375-contrasena-nueva");
    const probar = async (una1, otra) => {
      await D.page.getByLabel("Nueva contraseña").fill(una1);
      await D.page.getByLabel("Confirmar contraseña").fill(otra);
      await D.page.locator('button[type="submit"]').first().click();
      await espera(2500);
      return D.ruta.startsWith("/reset-password") ? (await alertas(D)).join(" ") || "sin mensaje" : `fue a ${D.ruta}`;
    };
    const dichos = [`distintas: ${await probar(claveNueva, `${claveNueva}x`)}`, `la misma de antes: ${await probar(claveVieja, claveVieja)}`];
    const final = await probar(claveNueva, claveNueva);
    await hastaQue(() => D.ruta, (x) => !x.startsWith("/reset-password"), 15_000);
    exigir(!D.ruta.startsWith("/reset-password"), `con la buena: ${final}`);
    return `${dichos.join(" ;; ")} ;; la buena llevo a ${D.ruta}`;
  });

  await paso("375 Contrasena: la vieja deja de servir y la nueva entra", null, async () => {
    const X = await Telefono.de(navegador, "Dora en otro");
    try {
      await X.ir("/login");
      await X.page.locator("#email").fill(dora.email);
      await X.page.locator("#password").fill(claveVieja);
      await X.page.locator('button[type="submit"]').first().click();
      const dicho = await hastaQue(async () => (await alertas(X)).join(" "), Boolean, 15_000);
      exigir(X.ruta.startsWith("/login"), "entro con la contrasena vieja");
      dora.password = claveNueva;
      await X.entrar(dora);
      exigir((await activaEn(X)) === dora.nombre, "no entro con la nueva");
      return `con la vieja: ${dicho}`;
    } finally {
      await X.cerrar();
    }
  });

  await paso("375 Contrasena: el otro telefono pide entrar y regresa a donde iba", D2, async () => {
    await D2.ir("/favoritos");
    exigir(D2.ruta.startsWith("/login"), `el otro telefono sigue dentro: ${D2.ruta}`);
    const dice = corto(await D2.textoVisible("main"), 200);
    const ruta = D2.ruta;
    await D2.entrar(dora);
    exigir(D2.ruta.startsWith("/favoritos"), `tras entrar quedo en ${D2.ruta}`);
    return `${ruta} · «${dice}»`;
  });

  /* La sesion se vence con algo a medio hacer: se dice y se vuelve a donde estaba. */
  const hablaDeSesion = (s) => /sesi[oó]n|vuelve a entrar|inicia/i.test(s);
  /** Lo primero que la app le dice a la persona: que la mando a entrar, un aviso o un error. */
  const loQueDice = (t, ms = 25_000) =>
    hastaQue(async () => (t.ruta.startsWith("/login") ? `fue a ${t.ruta}` : [...(await alertas(t)), avisosNuevos(t)].filter(Boolean).join(" | ")), Boolean, ms);
  const seExplica = (dicho) => dicho.startsWith("fue a /login") || hablaDeSesion(dicho);

  await paso("375 Sesion vencida al guardar el perfil: se explica", D2, async () => {
    await dentro(D2, dora);
    await abrirEditor(D2);
    await escribirCampo(D2, "bio", "Descripción que escribí con la sesión ya vencida");
    olvidarSesiones(dora.id);
    const dichos = [];
    for (let i = 0; i < 2; i++) {
      await listoDe(D2, "bio").click();
      await espera(300);
      dichos.push(await loQueDice(D2));
      if (D2.ruta.startsWith("/login")) break;
      await espera(1500);
    }
    const sigueEscrito = await D2.page.locator("#bio").inputValue({ timeout: 2_000 }).catch(() => null);
    exigir(dichos.every(seExplica), `dice «${dichos.join("», y al tocar otra vez «")}», sin mencionar la sesion ni como entrar (lo escrito ${sigueEscrito ? "sigue en el campo" : "se perdio"})`);
    return dichos.join(" ;; ");
  });

  await paso("375 Sesion vencida al cambiar la foto: se explica", D2, async () => {
    await dentro(D2, dora);
    await borrarCookies(D2);
    await D2.page.locator('[data-navigation-kind="profile"] input[type="file"]').first().setInputFiles(FOTO([90, 90, 200]));
    const d = D2.page.getByRole("dialog", { name: "Ajusta tu foto de perfil" });
    // Con el telefono lento la app nota antes que la sesion se cerro, y la lleva a entrar: tambien vale.
    const primero = await hastaQue(async () => (D2.ruta.startsWith("/login") ? "entrar" : (await d.isVisible()) ? "recortador" : ""), Boolean, 40_000);
    exigir(primero, "ni salio el recortador ni la llevo a entrar");
    if (primero === "recortador") await d.getByRole("button", { name: "Guardar foto" }).click();
    const dicho = await loQueDice(D2);
    exigir(seExplica(dicho), `dice «${dicho || "nada"}» y no menciona la sesion`);
    return dicho;
  });

  await paso("375 Sesion vencida al cambiar una preferencia: se explica", D2, async () => {
    await dentro(D2, dora);
    await D2.ir("/configuracion/notificaciones");
    await D2.page.locator('[data-preferencias-listas="true"]').waitFor();
    olvidarSesiones(dora.id);
    await D2.page.getByRole("switch", { name: "Comunidades" }).click();
    const dicho = await loQueDice(D2);
    exigir(seExplica(dicho), `dice «${dicho || "nada"}» y no menciona la sesion`);
    return dicho;
  });

  await paso("375 Sesion vencida al quitar un guardado: se explica", D2, async () => {
    await dentro(D2, dora);
    guardar(dora, cosas.pausada);
    await D2.ir("/favoritos");
    olvidarSesiones(dora.id);
    await D2.page.getByLabel("Quitar de favoritos").first().click();
    const dicho = await loQueDice(D2);
    exigir(seExplica(dicho), `dice «${dicho || "nada"}» y no menciona la sesion`);
    return dicho;
  });

  await paso("375 Sesion vencida al marcar los avisos como leidos: se explica", D2, async () => {
    await dentro(D2, dora);
    avisar(dora, { tipo: "tipo_nuevo", titulo: "Aviso de Dora", mensaje: "Para marcar" });
    await D2.ir("/notificaciones");
    olvidarSesiones(dora.id);
    await boton(D2, "Marcar todo como leído").click();
    const dicho = await loQueDice(D2);
    exigir(seExplica(dicho), `dice «${dicho || "nada"}» y no menciona la sesion`);
    return dicho;
  });

  await paso("375 Sesion vencida al escribir en un chat: regresa al chat y el mensaje no se pierde", D2, async () => {
    await dentro(D2, dora);
    const chat = chatDe(dora, beto, cosas.pan, ["Hola Dora"]);
    await D2.ir(`/chat/${chat}`);
    const campo = D2.page.getByPlaceholder("Escribe un mensaje...");
    const texto = "Mensaje que escribí con la sesión vencida";
    await campo.fill(texto);
    olvidarSesiones(dora.id);
    await boton(D2, "Enviar mensaje").click();
    await espera(1200);
    const alMomento = D2.ruta.startsWith("/login") ? D2.ruta : corto((await cuerpo(D2)).slice(-200), 200);
    const dicho = await loQueDice(D2, 20_000);
    if (!D2.ruta.startsWith("/login")) await D2.ir(`/chat/${chat}`);
    if (D2.ruta.startsWith("/login")) await D2.entrar(dora);
    const regreso = D2.ruta;
    const queda = await campo.inputValue({ timeout: 8_000 }).catch(() => "(no hay campo)");
    const enviados = una(`select count(*)::int as n from public.messages where chat_id = ${lit(chat)} and texto = ${lit(texto)}`).n;
    exigir(seExplica(dicho), `al enviar se lee «${alMomento}», luego «${dicho}»`);
    exigir(regreso.startsWith(`/chat/${chat}`), `tras entrar quedo en ${regreso}`);
    exigir(enviados > 0 || queda === texto, `al enviar: «${alMomento}»; ${dicho}; al volver a entrar el mensaje no se envio y el campo dice «${queda}»`);
    return `${dicho} · enviados ${enviados} · campo «${queda}»`;
  });

  await paso("375 Sesion vencida al navegar: entra con «Continuar como» y regresa a donde iba", D2, async () => {
    await dentro(D2, dora);
    olvidarSesiones(dora.id);
    const toques = [];
    for (const id of ["nav-chat", "nav-buscar", "nav-perfil"]) {
      await D2.page.locator(`#${id}`).click();
      await espera(2500);
      toques.push(`${id} → ${D2.ruta}`);
      if (D2.ruta.startsWith("/login")) break;
    }
    if (!D2.ruta.startsWith("/login")) await D2.ir("/chat");
    exigir(D2.ruta.startsWith("/login"), `sigue dentro: ${toques.join(", ")}`);
    await D2.quieta();
    const [ruta, dice] = [D2.ruta, corto(await D2.textoVisible("main"), 130)];
    await boton(D2, `Continuar como ${dora.nombre}`).click();
    const alContinuar = await hastaQue(async () => (await alertas(D2)).join(" "), Boolean, 20_000);
    const correo = await D2.page.locator("#email").inputValue().catch(() => null);
    await D2.entrar(dora);
    const destino = decodeURIComponent(new URL(ruta, BASE).searchParams.get("next") ?? "/");
    exigir(D2.ruta.startsWith(destino.split("?")[0]), `tras entrar quedo en ${D2.ruta}, venia de ${ruta}`);
    exigir(hablaDeSesion(alContinuar), `«Continuar como» dice «${alContinuar || "nada"}»`);
    return `${toques.join(", ")} · la pantalla de entrar dice «${dice}» · Continuar como: «${alContinuar}», correo ${correo ? "ya puesto" : "vacio"}`;
  });

  await paso("375 La sesion se cierra en otro telefono con un formulario a medias: lo explica y regresa", D2, async () => {
    await dentro(D2, dora);
    await abrirEditor(D2);
    await escribirCampo(D2, "bio", "Lo que estaba escribiendo cuando cerraron mi sesión en otro teléfono");
    olvidarSesiones(dora.id);
    await caducarToken(D2);
    const inicio = Date.now();
    await hastaQue(() => D2.ruta, (r) => r.startsWith("/login"), 75_000);
    const segundos = Math.round((Date.now() - inicio) / 1000);
    exigir(D2.ruta.startsWith("/login"), `a los ${segundos} s sigue en ${D2.ruta}`);
    await D2.quieta();
    const [ruta, dice] = [D2.ruta, corto(await D2.textoVisible("main"), 150)];
    await D2.entrar(dora);
    const regreso = D2.ruta;
    exigir(hablaDeSesion(dice.replace(/Iniciar sesión/g, "")) && regreso.startsWith("/perfil/editar"), `a los ${segundos} s la saco del formulario a ${ruta}; ahi se lee «${dice}», sin decir por que, y al entrar quedo en ${regreso}`);
    return `${ruta} · «${dice}» · ${regreso}`;
  });

  await paso("375 Token vencido con la sesion viva: se renueva sin que se note", D2, async () => {
    await dentro(D2, dora);
    await caducarToken(D2);
    await D2.ir("/perfil");
    exigir(D2.ruta === "/perfil", `quedo en ${D2.ruta}`);
    await caducarToken(D2);
    await D2.page.locator("#nav-chat").click();
    await D2.page.waitForURL(/\/(chat|login)/);
    exigir(D2.ruta.startsWith("/chat"), `al tocar Chat quedo en ${D2.ruta}`);
    await abrirEditor(D2);
    await escribirCampo(D2, "bio", "Guardado con el token vencido y la sesión viva");
    await caducarToken(D2);
    await listoDe(D2, "bio").click();
    const bio = await hastaQue(() => enBase(dora.id).bio, (x) => /token vencido/.test(x ?? ""), 20_000);
    exigir(/token vencido/.test(bio ?? ""), `no se guardo: ${(await alertas(D2)).join(" ") || D2.ruta}`);
  });
  await D.cerrar();
  await D2.cerrar();

  /* ---------------------------------------------------------------- 6. eliminar la cuenta */
  const E = await abrir(elsa);
  const entera = (id) => una(`select (select count(*) from auth.users where id = ${lit(id)})::int as cuenta, (select count(*) from public.profiles where id = ${lit(id)})::int as perfil`);
  const pedirBaja = async (t, ruta) => {
    await t.ir(ruta);
    await boton(t, "Eliminar mi cuenta", true).click();
    await t.page.getByText("¿Eliminar tu cuenta permanentemente?").waitFor();
  };

  await paso("375 Eliminar: la palabra se pide bien y Cancelar no hace nada", E, async () => {
    await pedirBaja(E, "/configuracion");
    await E.revisar("375-eliminar");
    const campo = E.page.getByLabel("Escribe ELIMINAR para confirmar");
    const confirmar = boton(E, "Confirmar eliminación de cuenta");
    const estados = {};
    for (const valor of ["", "eliminar", "Eliminar", "ELIMINAR ", "ELIMINAR"]) {
      await campo.fill(valor);
      estados[`«${valor}»`] = (await confirmar.isEnabled()) ? "deja" : "apagado";
    }
    await boton(E, "Cancelar", true).click();
    await boton(E, "Eliminar mi cuenta", true).waitFor();
    exigir(estados["«»"] === "apagado" && estados["«ELIMINAR»"] === "deja" && entera(elsa.id).cuenta === 1, JSON.stringify(estados));
    return JSON.stringify(estados);
  });

  await paso("375 Eliminar recien entrada: si el ultimo paso falla lo dice y no deja a medias", E, async () => {
    const mal = [];
    const dichos = [];
    for (const ruta of ["/configuracion", "/eliminar-cuenta"]) {
      await pedirBaja(E, ruta);
      await E.page.getByLabel("Escribe ELIMINAR para confirmar").fill("ELIMINAR");
      await boton(E, "Confirmar eliminación de cuenta").click();
      const dicho = await hastaQue(async () => (await alertas(E)).join(" "), Boolean, 25_000);
      dichos.push(`${ruta}: ${dicho || `nada, en ${E.ruta}`}`);
      if (!dicho) mal.push(`${ruta}: no dijo nada`);
      if (!(await boton(E, "Confirmar eliminación de cuenta").isEnabled().catch(() => false))) mal.push(`${ruta}: no se puede reintentar`);
    }
    const sinRedAhi = (r) => r.abort("connectionfailed");
    await pedirBaja(E, "/configuracion");
    await E.page.getByLabel("Escribe ELIMINAR para confirmar").fill("ELIMINAR");
    await E.ctx.route(`${BASE}/api/account/delete`, sinRedAhi);
    await boton(E, "Confirmar eliminación de cuenta").click();
    dichos.push(`sin red: ${await hastaQue(async () => (await alertas(E)).join(" "), Boolean, 15_000)}`);
    await E.ctx.unroute(`${BASE}/api/account/delete`, sinRedAhi);
    const queda = entera(elsa.id);
    exigir(queda.cuenta === 1 && queda.perfil === 1, `quedo a medias: ${JSON.stringify(queda)}`);
    exigir((await activaEn(E)) === elsa.nombre, "se perdio la sesion sin borrar la cuenta");
    exigir(!mal.length, mal.join(" ;; "));
    return dichos.join(" ;; ");
  });

  await paso("375 Eliminar bien (respuesta simulada): despedida legible y telefono limpio", E, async () => {
    await E.ctx.route(`${BASE}/api/account/delete`, (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"success":true}' }));
    await pedirBaja(E, "/configuracion");
    await E.page.getByLabel("Escribe ELIMINAR para confirmar").fill("ELIMINAR");
    await boton(E, "Confirmar eliminación de cuenta").click();
    await E.page.waitForURL(/\/cuenta-eliminada/, { timeout: 25_000 });
    await E.quieta();
    await E.revisar("375-cuenta-eliminada");
    console.log(`      la despedida dice: «${corto(await E.textoVisible("main"), 330)}»`);
    const guardadas = await guardadasEn(E);
    await E.ctx.unroute(`${BASE}/api/account/delete`);
    await E.page.evaluate(() => localStorage.setItem("vicino-theme", "dark"));
    const flojos = {};
    for (const ruta of ["/cuenta-eliminada", "/eliminar-cuenta"]) {
      await E.ir(ruta);
      const malos = await pocoContraste(E);
      if (malos.length) flojos[ruta] = malos.slice(0, 5);
    }
    await E.page.evaluate(() => localStorage.setItem("vicino-theme", "light"));
    exigir(!guardadas.length, `el telefono recuerda la cuenta eliminada: ${guardadas.join(", ")}`);
    exigir(!Object.keys(flojos).length, `en oscuro casi no se lee: ${JSON.stringify(flojos)}`);
  });
  await E.cerrar();

  const F = await abrir(fito);
  await paso("375 Eliminar con venta y cita pendientes y la sesion de hace rato", F, async () => {
    await pedirBaja(F, "/configuracion");
    const antes = await F.textoVisible("main");
    const avisaPendientes = /pendiente|cita|venta en curso|compras en curso/i.test(antes);
    psql(`update auth.mfa_amr_claims set created_at = now() - interval '2 hours', updated_at = now() - interval '2 hours' where session_id in (select id from auth.sessions where user_id = ${lit(fito.id)});`);
    await caducarToken(F);
    await pedirBaja(F, "/configuracion");
    await F.page.getByLabel("Escribe ELIMINAR para confirmar").fill("ELIMINAR");
    await boton(F, "Confirmar eliminación de cuenta").click();
    await F.page.getByText("Confirma que eres tú").waitFor({ timeout: 25_000 });
    await F.revisar("375-confirma-identidad");
    const pregunta = corto(/Confirma que eres tú.{0,260}/.exec(await cuerpo(F))?.[0], 300);
    await F.page.locator('input[type="password"]').fill("no-es-esta");
    await boton(F, "Eliminar mi cuenta", true).click();
    const conClave = await hastaQue(async () => (await alertas(F)).join(" "), Boolean, 20_000);
    const porCorreo = boton(F, "Recibir un código por correo");
    let conCodigo = "no se ofrece";
    if (await porCorreo.count()) {
      await porCorreo.click();
      await boton(F, "Enviarme un código").click();
      conCodigo = await hastaQue(async () => (await alertas(F)).join(" ") || (await F.page.getByRole("status").allInnerTexts()).map(limpio).join(" "), Boolean, 20_000);
    }
    const queda = entera(fito.id);
    exigir(queda.cuenta === 1 && queda.perfil === 1, `quedo a medias: ${JSON.stringify(queda)}`);
    exigir(conClave, "la contrasena equivocada no dijo nada");
    return `${avisaPendientes ? "avisa" : "NO avisa"} de la venta y la cita pendientes · ${pregunta} · clave equivocada: ${conClave} · codigo: ${conCodigo}`;
  });

  await paso("375 Eliminar: la pagina publica se entiende sin sesion", F, async () => {
    const X = await Telefono.de(navegador, "Sin cuenta");
    try {
      await X.ir("/eliminar-cuenta");
      await X.revisar("375-eliminar-publica");
      await X.page.getByRole("link", { name: "inicia sesión" }).click();
      await X.page.waitForURL(/\/login/);
      const ruta = X.ruta;
      await X.entrar(fito);
      exigir(X.ruta.startsWith("/eliminar-cuenta"), `tras entrar quedo en ${X.ruta}`);
      await X.page.getByText("Elimina tu cuenta desde aquí").waitFor();
      return ruta;
    } finally {
      await X.cerrar();
    }
  });
  await F.cerrar();

  await paso("375 Baja con una cita confirmada: la otra persona se entera", B, async () => {
    const cita = una(`select id, appointment_date::text as dia from public.appointments where buyer_id = ${lit(fito.id)} and status = 'confirmed'`);
    await B.ir(`/citas/${cita.id}`);
    const antes = corto(await B.textoVisible("main"), 150);
    psql(`delete from public.notifications where user_id = ${lit(beto.id)};`);
    // Lo mismo que hace la funcion de la baja, que aqui no existe: borrar los datos con su RPC y despues la cuenta.
    const resumen = psql(`select public.delete_user_data(${lit(fito.id)});`);
    psql(`delete from auth.users where id = ${lit(fito.id)};`);
    const queda = una(`select (select count(*) from public.appointments where id = ${lit(cita.id)})::int as citas,
      (select count(*) from public.sale_confirmations where seller_id = ${lit(beto.id)} and status = 'pending_confirmation')::int as ventas,
      (select count(*) from public.notifications where user_id = ${lit(beto.id)})::int as avisos`);
    await B.ir(`/citas/${cita.id}`);
    const despues = corto(await B.textoVisible("main"), 120);
    await B.ir("/citas");
    const lista = corto(await B.textoVisible("main"), 200);
    console.log(`      antes: «${antes}» · despues: «${despues}» · lista: «${lista}» · ${JSON.stringify(queda)} · ${corto(resumen, 300)}`);
    exigir(queda.citas > 0 || queda.avisos > 0, `la cita confirmada del ${cita.dia} se borro sin avisarle a quien la iba a atender: antes «${antes}», despues «${despues}», avisos ${queda.avisos}`);
  });

  /** La funcion delete-account de verdad, con Deno en esta maquina (ver baja-de-verdad.mjs). Devuelve como apagarla. */
  const encenderLaBaja = async () => {
    const dicho = [];
    const deno = spawn("deno", ["run", "--no-config", "--no-lock", "--allow-net", "--allow-env", "supabase/functions/delete-account/index.ts"], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, DENO_DIR: process.env.DENO_DIR ?? `${process.env.HOME}/.cache/deno`, DENO_NO_PACKAGE_JSON: "1", SUPABASE_URL: SUPA,
        SB_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, SB_SECRET_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY },
    });
    for (const salida of [deno.stdout, deno.stderr]) salida.on("data", (d) => dicho.push(String(d)));
    deno.on("error", (e) => dicho.push(String(e)));
    const apagar = () => {
      rmSync(process.env.FUNCION_DE_BAJA, { force: true });
      deno.kill();
    };
    const lista = await hastaQue(() => fetch("http://127.0.0.1:8000/", { method: "OPTIONS" }).then((r) => r.ok, () => false), Boolean, 40_000);
    if (!lista) {
      apagar();
      throw new Error(`la funcion de la baja no encendio: ${corto(dicho.join(" "), 500)}`);
    }
    writeFileSync(process.env.FUNCION_DE_BAJA, "");
    return { apagar, dicho: () => corto(dicho.join(" "), 500) };
  };
  const subirArchivo = async (cubeta, cuenta, nombre) => {
    const llave = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const r = await fetch(`${SUPA}/storage/v1/object/${cubeta}/${cuenta.id}/${nombre}.png`, { method: "POST", headers: { apikey: llave, Authorization: `Bearer ${llave}`, "Content-Type": "image/png" }, body: png(300, 300, [90, 120, 60]) });
    if (!r.ok) throw new Error(`archivo en ${cubeta}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  };
  const archivosDe = (id) => una(`select count(*)::int as n from storage.objects where name like ${lit(`${id}/%`)}`).n;

  await paso("375 Eliminar de verdad: se van la cuenta, sus datos y sus archivos, y nada de los demas", null, async () => {
    const gala = await crearCuenta(`gala-${SUF}`, "Gala Adiós");
    hacerVendedora(gala);
    const suya = publicacionDe(gala, { titulo: "Lámpara de Gala" });
    chatDe(gala, beto, cosas.pan, ["Hola Gala"]);
    guardar(gala, cosas.pan);
    await subirArchivo("product-media", gala, "lampara");
    await subirArchivo("verification-documents", gala, "credencial");
    await subirArchivo("product-media", beto, "de-beto");
    exigir(archivosDe(gala.id) === 2, `antes habia ${archivosDe(gala.id)} archivos suyos`);
    const deBeto = archivosDe(beto.id);
    const G = await abrir(gala);
    const OTRO = await abrir(gala);
    const baja = await encenderLaBaja();
    try {
      await pedirBaja(G, "/configuracion");
      await G.page.getByLabel("Escribe ELIMINAR para confirmar").fill("ELIMINAR");
      await boton(G, "Confirmar eliminación de cuenta").click();
      await G.page.waitForURL(/\/cuenta-eliminada/, { timeout: 60_000 }).catch(async () => {
        throw new Error(`no llego a la despedida: ${(await alertas(G)).join(" ") || G.ruta}; la funcion dijo: ${baja.dicho()}`);
      });
      await G.quieta();
      const queda = { ...entera(gala.id), archivos: archivosDe(gala.id), sesiones: sesionesDe(gala.id),
        ...una(`select (select count(*) from public.products_services where id = ${lit(suya.id)})::int as publicaciones,
          (select count(*) from public.favorites where usuario_id = ${lit(gala.id)})::int as guardados,
          (select count(*) from public.storage_cleanup_pending where former_user_id = ${lit(gala.id)})::int as pendientes`) };
      exigir(Object.values(queda).every((n) => n === 0), `quedo algo suyo: ${JSON.stringify(queda)}; la funcion dijo: ${baja.dicho()}`);
      exigir(entera(beto.id).perfil === 1 && archivosDe(beto.id) === deBeto, "se llevo algo de Beto");
      const recuerda = await guardadasEn(G);
      exigir(!recuerda.length, `el telefono recuerda la cuenta: ${recuerda.join(", ")}`);
      await OTRO.ir("/perfil");
      exigir(OTRO.ruta.startsWith("/login"), `el otro telefono sigue dentro, en ${OTRO.ruta}`);
      // Una cuenta cerrada desde otro lado se sigue ofreciendo hasta tocarla (continuar-como.tsx): no debe entrar, y se quita.
      await OTRO.quieta();
      await boton(OTRO, `Continuar como ${gala.nombre}`).click();
      const alContinuar = await hastaQue(async () => (await alertas(OTRO)).join(" "), Boolean, 20_000);
      exigir(alContinuar && OTRO.ruta.startsWith("/login"), `«Continuar como» una cuenta eliminada quedo en ${OTRO.ruta} y dice «${alContinuar || "nada"}»`);
      const sigue = await guardadasEn(OTRO);
      exigir(!sigue.length, `el otro telefono la sigue ofreciendo despues de «${alContinuar}»: ${sigue.join(", ")}`);
      await G.ir("/login");
      await G.page.locator("#email").fill(gala.email);
      await G.page.locator("#password").fill(gala.password);
      await G.page.locator('button[type="submit"]').first().click();
      const alEntrar = await hastaQue(async () => (await alertas(G)).join(" "), Boolean, 20_000);
      exigir(alEntrar && G.ruta.startsWith("/login"), `con su contrasena de antes quedo en ${G.ruta}`);
      return `no queda nada suyo · otro telefono: ${OTRO.ruta}, «${corto(alContinuar, 120)}» · al querer entrar: ${corto(alEntrar, 120)}`;
    } catch (e) {
      await G.foto("FALLA-eliminar-de-verdad", false).catch(() => {});
      await OTRO.foto("FALLA-eliminar-de-verdad-otro", false).catch(() => {});
      throw e;
    } finally {
      baja.apagar();
      await G.cerrar();
      await OTRO.cerrar();
    }
  });

  /* ---------------------------------------------------------------- 7. sin conexion y con red lenta */
  /** Un telefono con el service worker de verdad: `Telefono.de` lo bloquea. `mentirosa`: hay senal pero no hay internet. */
  const conTrabajador = async (quien, { mentirosa = false } = {}) => {
    const t = Object.assign(new Telefono(), { quien, ancho: 375, avisos: [], leidos: 0 });
    t.ctx = await navegador.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "es-MX", timezoneId: "America/Mexico_City", serviceWorkers: "allow" });
    await t.ctx.addCookies([{ name: "vicino_location", value: encodeURIComponent(`${PUEBLA.lat},${PUEBLA.lng}`), url: BASE }]);
    await t.ctx.route((u) => !["localhost", "127.0.0.1"].includes(u.hostname) && /^https?:$/.test(u.protocol), (r) => r.abort());
    if (mentirosa)
      await t.ctx.addInitScript(() => {
        window.addEventListener("offline", (e) => e.stopImmediatePropagation(), true);
        Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => true });
      });
    t.page = await t.ctx.newPage();
    t.page.setDefaultTimeout(20_000);
    return t;
  };
  const sinRed = (t) => t.page.locator('[role="status"], h1, h2').filter({ hasText: /(Sin|Sigues sin) conexión/ }).first();
  const instalado = (t) => t.page.evaluate(() => Promise.race([navigator.serviceWorker?.ready.then(() => (navigator.serviceWorker.controller ? "instalado y al mando" : "instalado")), new Promise((s) => setTimeout(() => s("no se instalo en 15 s"), 15_000))]));

  const S = await conTrabajador("Paco sin red");
  await paso("Sin red: abrir la app dice que no hay conexion y se recupera sola", S, async () => {
    await S.ir("/login");
    await S.entrar(paco);
    const estado = await instalado(S);
    await S.ir("/perfil");
    await S.ctx.setOffline(true);
    const fue = await S.page.goto(`${BASE}/chat`, { timeout: 20_000 }).then(() => "abrio", (e) => String(e.message).split("\n")[0].slice(0, 120));
    const visto = await sinRed(S).waitFor({ timeout: 8_000 }).then(() => true, () => false);
    const texto = corto(await cuerpo(S).catch(() => ""), 160);
    const flojos = visto ? await pocoContraste(S).catch(() => []) : [];
    let reintento = "";
    if (visto) {
      await boton(S, "Reintentar").first().click();
      await espera(2500);
      reintento = corto(await cuerpo(S).catch(() => ""), 100);
    }
    await S.ctx.setOffline(false);
    const volvio = await hastaQue(async () => cuerpo(S).then((s) => /Dulces Beto|Paco Red/.test(s) && !/Sin conexión/.test(s), () => false), Boolean, 20_000);
    exigir(visto, `${estado}; sin red: ${fue}, se lee «${texto}»`);
    exigir(volvio, `volvio la red y sigue en «${corto(await cuerpo(S).catch(() => ""), 120)}»`);
    return `${estado} · sin red: ${fue} · «${texto}» · Reintentar sin red: «${reintento}» · al volver: ${S.ruta}${flojos.length ? ` · poco contraste: ${flojos.join(", ")}` : ""}`;
  });

  await paso("Sin red a media pantalla: se avisa, y al volver sigue lo escrito y se puede enviar y navegar", S, async () => {
    await S.ir(`/chat/${cosas.chatPaco}`);
    const campo = S.page.getByPlaceholder("Escribe un mensaje...");
    await campo.fill("Mensaje a medio escribir cuando se fue la red");
    await S.ctx.setOffline(true);
    const aviso = await sinRed(S).waitFor({ timeout: 8_000 }).then(() => true, () => false);
    await S.revisar("375-sin-red", { completa: false });
    await S.ctx.setOffline(false);
    await sinRed(S).waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
    const queda = await campo.inputValue().catch(() => "(no hay campo)");
    exigir(aviso, "no aviso que se fue la red");
    exigir(queda.includes("a medio escribir"), `al volver la red el campo dice «${queda}»`);
    await boton(S, "Enviar mensaje").click();
    const n = await hastaQue(() => una(`select count(*)::int as n from public.messages where chat_id = ${lit(cosas.chatPaco)} and texto like 'Mensaje a medio%'`).n, (x) => x > 0);
    exigir(n === 1, `se enviaron ${n}`);
    await S.page.getByLabel("Volver a mensajes").click();
    await S.page.waitForURL((u) => u.pathname === "/chat");
    await S.page.locator("#nav-buscar").click();
    await S.page.waitForURL((u) => u.pathname === "/buscar");
  });

  await paso("Sin red a media pantalla: Reintentar no borra lo escrito", S, async () => {
    const perdidos = [];
    const elChat = async () => {
      await S.ir(`/chat/${cosas.chatPaco}`);
      return S.page.getByPlaceholder("Escribe un mensaje...");
    };
    const laBio = async () => {
      await abrirEditor(S);
      return abrirCampo(S, "bio");
    };
    for (const [cual, abre] of [["chat", elChat], ["editar perfil", laBio]]) {
      const campo = await abre();
      await campo.fill("Algo largo que todavía no guardo ni envío");
      await S.ctx.setOffline(true);
      await sinRed(S).waitFor({ timeout: 8_000 });
      await boton(S, "Reintentar").first().click();
      await espera(2500);
      const alReintentar = corto(await cuerpo(S).catch(() => ""), 60);
      await S.ctx.setOffline(false);
      await campo.waitFor({ timeout: 25_000 });
      await S.quieta();
      const queda = await campo.inputValue();
      console.log(`      ${cual}: al tocar Reintentar sin red «${alReintentar}»; al volver el campo dice «${queda}»`);
      if (!queda.includes("Algo largo")) perdidos.push(`${cual}: el campo volvio con «${queda}»`);
    }
    exigir(!perdidos.length, `tocar Reintentar sin red recarga la pantalla y se pierde lo escrito en ${perdidos.join(" ;; ")}`);
  });
  await S.cerrar();

  const M = await conTrabajador("Paco con senal y sin internet", { mentirosa: true });
  await paso("Con senal pero sin internet: tocar las pestanas no deja la pantalla muda", M, async () => {
    await M.ir("/login");
    await M.entrar(paco);
    const estado = await instalado(M);
    const mudas = [];
    for (const [id, nombre, propio] of [["nav-buscar", "Buscar", /Resultados|Filtros|Rosca/], ["nav-chat", "Chat", /Mensajes/], ["nav-inicio", "Inicio", /Categorías|Cerca de ti/]]) {
      await M.ir("/perfil");
      await M.ctx.setOffline(true);
      await M.page.locator(`#${id}`).click({ timeout: 5_000, noWaitAfter: true }).catch(() => {});
      const inicio = Date.now();
      const avisa = /sin conexi|no pudimos|no se pudo|reintent|revisa tu conexi/i;
      const visto = await hastaQue(async () => corto(await cuerpo(M).catch(() => ""), 600), (s) => avisa.test(s) || (propio.test(s) && !/Editar perfil/.test(s)), 12_000);
      const dice = avisa.exec(visto)?.[0];
      const abrio = propio.test(visto) && !/Editar perfil/.test(visto);
      console.log(`      ${nombre}: a los ${((Date.now() - inicio) / 1000).toFixed(1)} s en ${M.ruta} · ${dice ? "avisa" : abrio ? "abre con lo guardado, sin avisar" : "no cambia ni dice nada"}: «${corto(visto, 130)}»`);
      if (!dice && !abrio) mudas.push(nombre);
      await M.ctx.setOffline(false);
      await espera(800);
    }
    exigir(!mudas.length, `${estado}; en 12 s no cambio ni dijo nada al tocar ${mudas.join(", ")}`);
    return estado;
  });

  await paso("Con senal pero sin internet: guardar el perfil lo dice y no pierde lo escrito", M, async () => {
    await abrirEditor(M);
    await escribirCampo(M, "bio", "Escrito justo cuando se cayó el internet");
    await M.ctx.setOffline(true);
    await listoDe(M, "bio").click();
    const dicho = await hastaQue(async () => (await alertas(M)).join(" "), Boolean, 20_000);
    await M.ctx.setOffline(false);
    const queda = await M.page.locator("#bio").inputValue().catch(() => "(no hay campo)");
    exigir(dicho && queda.includes("se cayó"), `dice «${dicho}», el campo «${queda}»`);
    const r = await guardarCampo(M, "bio");
    exigir(r === "guardado" && enBase(paco.id).bio === "Escrito justo cuando se cayó el internet", `al volver el internet: ${r}; en la base: ${enBase(paco.id).bio}`);
    return dicho;
  });
  await M.cerrar();

  const L = await abrir(paco);
  /** Mas o menos 3G con mala senal: segundo y pico de espera por peticion y 50 KB por segundo. */
  const conRedLenta = async (hacer) => {
    let quitar;
    if (MOTOR === "chrome") {
      const { cdp } = L; // la de sus barras: otra conexion se las quitaria
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 1200, downloadThroughput: 50_000, uploadThroughput: 20_000 });
      quitar = () => cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    } else {
      const tarda = async (r) => {
        await espera(2000);
        await r.fallback().catch(() => {});
      };
      await L.ctx.route(`${BASE}/**`, tarda);
      quitar = () => L.ctx.unroute(`${BASE}/**`, tarda);
    }
    try {
      return await hacer();
    } finally {
      await quitar();
    }
  };
  /** Lo que se mueve en la pantalla y en la barra de abajo desde que se toca. */
  const huella = () =>
    L.page
      .evaluate(() => ({
        cuerpo: document.querySelector("main")?.innerHTML.length ?? 0,
        carga: !!document.querySelector('main [class*="animate-pulse"], main [class*="skeleton"], main [aria-busy="true"], [role="progressbar"], .animate-spin'),
        barra: [...document.querySelectorAll('nav[aria-label="Navegación principal"] *')].map((e) => `${e.getAttribute("data-selected") ?? ""}${e.getAttribute("aria-current") ?? ""}${getComputedStyle(e).transform}${getComputedStyle(e).opacity}`).join("|"),
      }))
      .catch(() => null);

  await paso("Red muy lenta: al tocar una pestana se ve que algo esta pasando", L, async () => {
    const lentas = [];
    for (const [id, nombre, propio] of [["nav-chat", "Chat", /Mensajes/], ["nav-inicio", "Inicio", /Categorías/], ["nav-perfil", "Perfil", /Editar perfil/], ["nav-buscar", "Buscar", /Rosca|Cobija/], ["nav-perfil", "Perfil otra vez", /Editar perfil/]]) {
      await conRedLenta(async () => {
        const antes = await huella();
        const inicio = Date.now();
        await L.page.locator(`#${id}`).click({ noWaitAfter: true });
        let enPantalla = 0;
        let enBarra = 0;
        while ((!enPantalla || !enBarra) && Date.now() - inicio < 12_000) {
          const h = await huella();
          const van = Date.now() - inicio;
          if (!enPantalla && (!h || h.carga || Math.abs(h.cuerpo - antes.cuerpo) > 50)) enPantalla = van;
          if (!enBarra && h && h.barra !== antes.barra) enBarra = van;
          if (enPantalla && van - enPantalla > 1500) break;
          await espera(80);
        }
        await hastaQue(() => cuerpo(L), (s) => propio.test(s), 40_000);
        console.log(`      ${nombre}: la pantalla cambia a ${enPantalla} ms, la barra a ${enBarra || "nunca"} ms, el contenido a ${Date.now() - inicio} ms, en ${L.ruta}`);
        const primera = Math.min(enPantalla || Infinity, enBarra || Infinity);
        if (primera > 1500) lentas.push(`${nombre} ${primera} ms`);
      });
      await L.quieta();
      await espera(800);
    }
    exigir(!lentas.length, `nada se mueve en la pantalla ni en la barra hasta: ${lentas.join(", ")}`);
  });

  await paso("Red muy lenta: tocar un renglon o un boton da senal", L, async () => {
    const casos = [
      ["/configuracion", 'main a[href="/perfil/editar"]', "Configuracion → Editar perfil", SECCIONES_DE_EDITAR],
      ["/configuracion", 'main a[href="/configuracion/bloqueados"]', "Configuracion → Personas bloqueadas", "text=No has bloqueado a nadie"],
      ["/configuracion", 'main a[href="/centro-de-ayuda"]', "Configuracion → Centro de ayuda", "text=¿Cómo cambio o recupero mi contraseña?"],
      ["/perfil", 'main a[href="/perfil/editar"]', "Perfil → Editar perfil", SECCIONES_DE_EDITAR],
      ["/perfil", 'header a[href="/notificaciones"]', "Perfil → campana", "h1:has-text('Notificaciones')"],
    ];
    const mirada = () =>
      L.page
        .evaluate(() => ({
          ruta: location.pathname,
          texto: (document.querySelector("main")?.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
          carga: !!document.querySelector('main [class*="animate-pulse"], main [class*="skeleton"], main [aria-busy="true"], [role="progressbar"], .animate-spin'),
        }))
        .catch(() => null);
    const lentas = [];
    for (const [desde, toque, nombre, listo] of casos) {
      await L.ir(desde);
      await conRedLenta(async () => {
        const antes = await mirada();
        const inicio = Date.now();
        await L.page.locator(toque).first().click({ noWaitAfter: true });
        let primera = 0;
        let que = "";
        while (Date.now() - inicio < 30_000) {
          const h = await mirada();
          if (!primera && (!h || h.ruta !== antes.ruta || h.texto !== antes.texto || h.carga)) {
            primera = Date.now() - inicio;
            que = h ? `${h.ruta} «${h.texto}»${h.carga ? " cargando" : ""}` : "otra pagina";
          }
          if (await L.page.locator(listo).first().isVisible().catch(() => false)) break;
          await espera(80);
        }
        console.log(`      ${nombre}: primera senal a ${primera} ms (${que}), listo a ${Date.now() - inicio} ms`);
        if (primera > 1500) lentas.push(`${nombre} ${primera} ms`);
      });
    }
    exigir(!lentas.length, `la pantalla no se mueve hasta: ${lentas.join(", ")}`);
  });

  await paso("Red muy lenta: guardar el perfil dice que esta guardando y no deja tocar dos veces", L, async () => {
    await abrirEditor(L);
    await escribirCampo(L, "bio", "Guardado con la red muy lenta");
    return conRedLenta(async () => {
      const b = listoDe(L, "bio");
      await b.click({ noWaitAfter: true });
      await espera(500);
      const dice = `${limpio(await b.innerText())}${(await b.isDisabled()) ? " (apagado)" : ""}`;
      await enEditor(L, "Cambios guardados en Biografía.").waitFor({ timeout: 45_000 });
      exigir(dice === "Guardando… (apagado)", `al medio segundo el boton dice «${dice}»`);
      exigir(enBase(paco.id).bio === "Guardado con la red muy lenta", `en la base: ${enBase(paco.id).bio}`);
      return dice;
    });
  });

  await paso("375 Cerrar sesion con una sola cuenta: el doble toque no la cierra y al confirmar no queda nada", L, async () => {
    await L.ir("/configuracion");
    await boton(L, "Cerrar sesión", true).dblclick();
    await espera(1500);
    exigir(L.ruta.startsWith("/configuracion") && sesionesDe(paco.id) > 0, `el doble toque la cerro: ${L.ruta}`);
    const pregunta = corto(/¿Cerrar sesión\?.{0,160}/.exec(await cuerpo(L))?.[0] ?? "sin pregunta", 200);
    await boton(L, "Sí, cerrar sesión").click();
    await hastaQue(() => L.ruta, (r) => !r.startsWith("/configuracion"), 25_000);
    await L.quieta();
    const donde = L.ruta;
    exigir((await guardadasEn(L)).length === 0 && sesionesDe(paco.id) === 0, `recuerda ${(await guardadasEn(L)).join(", ")}; sesiones ${sesionesDe(paco.id)}`);
    return `${pregunta} · quedo en ${donde}`;
  });
  await L.cerrar();

  /* ---------------------------------------------------------------- lo mismo a 1280 */
  const H = await abrir(hugo, { escritorio: true });
  await recorrerPerfil(H, hugo, "1280", { breve: true });
  psql(`update public.profiles set nombre = ${lit(hugo.nombre)} where id = ${lit(hugo.id)};`);
  await recorrerConfiguracion(H, hugo, "1280", { breve: true });
  await recorrerCuentas(H, hugo, ines, "1280");
  await H.cerrar();
} finally {
  const fallas = escribirResumen();
  await navegador.close();
  process.exitCode = fallas ? 1 : 0;
}
