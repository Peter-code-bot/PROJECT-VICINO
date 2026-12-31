/**
 * Temporal: alguien que quiere vender hoy mismo, con la app compilada y una base desechable.
 * Carla vende por gusto y Nadia tiene negocio, las dos desde el telefono; Olga vende desde la
 * computadora y Bruno compra. Cada paso mira la pantalla y despues la base.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { BASE, SUPA, comoPersona, crearCuenta, exigir, fechaPuebla, filas, hacerVendedora, leerQr, lit, psql, publicacionDe, una } from "./apoyo.mjs";
import { LENTO, MOTOR, SALIDA, Telefono, abrirNavegador, escribirResumen, paso as pasoComun } from "./telefono.mjs";

const SUF = MOTOR === "webkit" ? "W" : "C";
// El trabajo se corta a los 58 minutos y perderia el resumen: antes de eso se deja de probar.
const LIMITE = Date.now() + (LENTO ? 48 : 30) * 60_000;
const paso = (nombre, t, hacer) =>
  pasoComun(nombre, t, async () => {
    exigir(Date.now() < LIMITE, "sin tiempo: se corta antes de los 58 minutos del trabajo");
    try {
      return await hacer();
    } catch (e) {
      // Una falla no deja sin conexion a los pasos que siguen.
      await t?.ctx.setOffline(false).catch(() => {});
      throw e;
    }
  });
const falta = (...cosas) => exigir(cosas.every(Boolean), "no se puede: fallo un paso anterior del que depende");
const ojo = (texto) => console.log(`   OJO ${texto}`);
const limpio = (texto) => String(texto ?? "").replace(/\s+/g, " ").trim();

// ─── Fotos ────────────────────────────────────────────────────────────────────
const COLORES = {
  rojo: [214, 40, 40], verde: [30, 150, 70], azul: [30, 80, 200], amarillo: [240, 200, 30], morado: [120, 50, 160],
  naranja: [240, 130, 30], celeste: [110, 200, 230], rosa: [240, 130, 180], cafe: [110, 70, 40], gris: [128, 128, 128],
  negro: [20, 20, 20], blanco: [250, 250, 250], turquesa: [20, 170, 160], lima: [170, 220, 50],
};
const nombreDe = (rgb) =>
  Object.entries(COLORES)
    .map(([nombre, c]) => [nombre, Math.hypot(c[0] - rgb[0], c[1] - rgb[1], c[2] - rgb[2])])
    .sort((a, b) => a[1] - b[1])[0][0];
const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "fotos-"));
const guardar = (nombre, datos) => {
  const archivo = path.join(carpeta, nombre);
  fs.writeFileSync(archivo, datos);
  return archivo;
};

/** PNG de un solo color; con `ruido` pesa lo que una foto de verdad. */
function pngDe(color, { ancho = 900, alto = 900, ruido = 0 } = {}) {
  const largo = ancho * 3 + 1;
  const crudo = Buffer.alloc(largo * alto);
  if (ruido) crypto.randomFillSync(crudo);
  for (let y = 0; y < alto; y++) {
    const inicio = y * largo;
    crudo[inicio] = 0;
    for (let x = 0; x < ancho * 3; x++) {
      const p = inicio + 1 + x;
      crudo[p] = ruido ? Math.min(255, color[x % 3] + (crudo[p] % ruido)) : color[x % 3];
    }
  }
  const trozo = (tipo, datos) => {
    const cuerpo = Buffer.concat([Buffer.from(tipo, "latin1"), datos]);
    const antes = Buffer.alloc(4);
    antes.writeUInt32BE(datos.length);
    const suma = Buffer.alloc(4);
    suma.writeUInt32BE(zlib.crc32(cuerpo));
    return Buffer.concat([antes, cuerpo, suma]);
  };
  const cabecera = Buffer.alloc(13);
  cabecera.writeUInt32BE(ancho, 0);
  cabecera.writeUInt32BE(alto, 4);
  cabecera.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozo("IHDR", cabecera),
    trozo("IDAT", zlib.deflateSync(crudo, { level: 1 })),
    trozo("IEND", Buffer.alloc(0)),
  ]);
}
const lisa = (color) => guardar(`${color}.png`, pngDe(COLORES[color]));

/** Como la guarda un iPhone en vertical: acostada, con la nota de girarla. Se debe ver verde arriba y blanco abajo. */
async function fotoVertical(t) {
  const css = (c) => `rgb(${c.join(",")})`;
  const base64 = await t.page.evaluate(([a, b]) => {
    const c = document.createElement("canvas");
    c.width = 1200;
    c.height = 900;
    const g = c.getContext("2d");
    g.fillStyle = a;
    g.fillRect(0, 0, 600, 900);
    g.fillStyle = b;
    g.fillRect(600, 0, 600, 900);
    return c.toDataURL("image/jpeg", 0.92).split(",")[1];
  }, [css(COLORES.verde), css(COLORES.blanco)]);
  const jpeg = Buffer.from(base64, "base64");
  const giro = Buffer.from([
    0xff, 0xe1, 0, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 0x2a, 0, 8, 0, 0, 0,
    1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
  ]);
  return guardar("vertical.jpg", Buffer.concat([jpeg.subarray(0, 2), giro, jpeg.subarray(2)]));
}

const originalDe = (src) => {
  const u = new URL(src, BASE);
  return u.pathname === "/_next/image" ? new URL(u.searchParams.get("url"), BASE).href : u.href;
};

/** El color de un punto de un archivo ya guardado. */
async function colorDeUrl(t, url, fx = 0.5, fy = 0.5) {
  const r = await fetch(url).catch(() => null);
  if (!r?.ok) return `archivo ${r?.status ?? "sin respuesta"}`;
  const rgb = await t.page.evaluate(
    async ([b64, x, y]) => {
      const foto = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
      const c = document.createElement("canvas");
      c.width = foto.width;
      c.height = foto.height;
      const g = c.getContext("2d");
      g.drawImage(foto, 0, 0);
      return [...g.getImageData(Math.floor((c.width - 1) * x), Math.floor((c.height - 1) * y), 1, 1).data.slice(0, 3)];
    },
    [Buffer.from(await r.arrayBuffer()).toString("base64"), fx, fy],
  );
  return nombreDe(rgb);
}

/** El color que de verdad se ve en una foto de la pantalla. */
async function colorEn(t, img, fx = 0.5, fy = 0.5) {
  await img.scrollIntoViewIfNeeded().catch(() => {});
  const cargada = () => img.evaluate((e) => (e.complete && e.naturalWidth > 0 ? e.currentSrc || e.src : ""));
  const src = await hasta(cargada, "x", 10_000).catch(() => "");
  if (!src) return "rota";
  if (!/^(blob|data):/.test(src)) return colorDeUrl(t, originalDe(src), fx, fy);
  const rgb = await img.evaluate((e, [x, y]) => {
    const c = document.createElement("canvas");
    c.width = e.naturalWidth;
    c.height = e.naturalHeight;
    const g = c.getContext("2d");
    g.drawImage(e, 0, 0);
    return [...g.getImageData(Math.floor((c.width - 1) * x), Math.floor((c.height - 1) * y), 1, 1).data.slice(0, 3)];
  }, [fx, fy]);
  return nombreDe(rgb);
}

// ─── Apoyos ───────────────────────────────────────────────────────────────────
async function hasta(prueba, mensaje, ms = 20_000) {
  const fin = Date.now() + ms;
  let ultimo;
  while (Date.now() < fin) {
    ultimo = await prueba();
    if (ultimo) return ultimo;
    await new Promise((s) => setTimeout(s, 200));
  }
  throw new Error(typeof mensaje === "function" ? await mensaje() : mensaje);
}

/** Deja en el registro lo que se ve, para leerlo sin abrir la foto. */
async function ver(t, nombre, selector = "main", largo = 2_200) {
  const donde = (await t.page.locator(selector).count()) ? selector : "body";
  console.log(`   VE ${nombre} (${t.ruta.replace(/[0-9a-f-]{36}/g, "<id>")})\n${(await t.leer(donde, largo)).split("\n").map((l) => `      ~ ${l}`).join("\n")}`);
}

const navegador = await abrirNavegador();
async function telefono(quien, opciones) {
  const t = await Telefono.de(navegador, quien, opciones);
  // El tema de la app no sigue al del telefono: vive en el navegador.
  if (opciones?.tema === "dark") {
    await t.ctx.addInitScript(() => {
      try {
        localStorage.setItem("vicino-theme", "dark");
      } catch {
        // Una pagina en blanco no tiene donde guardar.
      }
    });
  }
  // Quince segundos por pantalla se comian la corrida cuando la red no se queda quieta.
  t.quieta = async () => {
    await t.page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
    await t.page.waitForTimeout(350);
  };
  // El optimizador de fotos rechaza la direccion de esta maquina: aqui se le sirve el archivo tal cual.
  await t.ctx.route(
    (u) => u.pathname === "/_next/image",
    async (route) => {
      const original = new URL(originalDe(route.request().url()));
      if (original.hostname !== "127.0.0.1") return route.fallback();
      const r = await fetch(original).catch(() => null);
      if (!r) return route.abort();
      return route
        .fulfill({ status: r.status, contentType: r.headers.get("content-type") ?? "image/jpeg", body: Buffer.from(await r.arrayBuffer()) })
        .catch(() => {});
    },
  );
  t.preguntas = [];
  t.aceptar = false;
  t.page.on("dialog", async (d) => {
    t.preguntas.push(`${d.type()}: ${d.message()}`);
    // Quien toca un enlace con cambios a medias acepta irse: si no, el robot se queda atorado en esa pantalla.
    await (t.aceptar || d.type() === "beforeunload" ? d.accept() : d.dismiss()).catch(() => {});
  });
  return t;
}

async function cuentaSinDocumentos(clave, nombre) {
  const llave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const email = `${clave}-${SUF}@example.invalid`.toLowerCase();
  const password = crypto.randomBytes(18).toString("base64url");
  const r = await fetch(`${SUPA}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: llave, Authorization: `Bearer ${llave}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { full_name: nombre } }),
  });
  exigir(r.ok, `alta de ${clave}: ${r.status}`);
  const { id } = await r.json();
  psql(`update public.profiles set has_seen_onboarding = true, onboarding_paso = null, nombre = ${lit(nombre)} where id = ${lit(id)};`);
  return { id, email, password, nombre };
}

const cuenta = (clave, nombre) => crearCuenta(`${clave}-${SUF}`.toLowerCase(), nombre);
const [casual, negocio, compra, oficina, estrena, sinDocumentos] = await Promise.all([
  cuenta("casual", "Carla Casual"),
  cuenta("negocio", "Nadia Negocio"),
  cuenta("compra", "Bruno Compra"),
  cuenta("oficina", "Olga Oficina"),
  cuenta("estrena", "Elsa Estrena"),
  cuentaSinDocumentos("sindocs", "Dora Documentos"),
]);
psql(`update public.profiles set has_seen_onboarding = false, ubicacion = null, ubicacion_lat = null, ubicacion_lng = null where id = ${lit(estrena.id)};`);
hacerVendedora(oficina, { negocio: "Taller de Olga", categoria: "muebles" });

const G = await telefono("sin cuenta");
const C = await telefono("Carla");
const N = await telefono("Nadia");
const B = await telefono("Bruno");
const E = await telefono("Olga", { escritorio: true });

const h1 = (t, nombre) => t.page.getByRole("heading", { name: nombre, exact: true, level: 1 });
const titular = async (t) => limpio(await t.page.getByRole("heading", { level: 1 }).first().innerText().catch(() => ""));
const boton = (t, nombre) => t.page.getByRole("button", { name: nombre, exact: true });
const continuar = (t) => boton(t, "Continuar");
const radio = (t, valor) => t.page.locator(`label:has(input[value="${valor}"])`);
const PUBLICAR = (t) => t.page.locator('[data-interaccion-control="publicar"]');
const GUARDAR = (t) => t.page.locator('[data-interaccion-control="guardar"]');
const alertaDe = async (t) => {
  const a = t.page.locator('[data-testid="publicar-header"] [role="alert"]');
  return (await a.count()) ? limpio(await a.first().innerText()) : "";
};
const miniaturas = (t) => t.page.locator('[aria-roledescription="sortable"]');
const fotosPuestas = async (t) => {
  const cuantas = await miniaturas(t).count();
  const colores = [];
  for (let i = 0; i < cuantas; i++) colores.push(await colorEn(t, miniaturas(t).nth(i).locator("img").first(), 0.5, 0.2));
  return colores;
};
const filaDe = (persona, titulo) => filas(`select * from public.products_services where creador_id = ${lit(persona.id)} and titulo = ${lit(titulo)} order by created_at`);
const porId = (id) => una(`select * from public.products_services where id = ${lit(id)}`);
const categoriasDe = (id) =>
  filas(`select c.slug, pc.is_primary from public.product_categories pc join public.categories c on c.id = pc.categoria_id where pc.product_id = ${lit(id)} order by pc.is_primary desc, c.slug`);
const enAlmacen = (persona) =>
  filas(`select name from storage.objects where bucket_id = 'product-media' and name like ${lit(`${persona.id}/%`)} order by name`).map((f) => f.name);
const rutaEnAlmacen = (url) => decodeURIComponent(new URL(url).pathname.split("/product-media/")[1] ?? "");
const coloresGuardados = async (t, urls) => {
  const colores = [];
  for (const u of urls ?? []) colores.push(await colorDeUrl(t, u, 0.5, 0.2));
  return colores;
};

async function abrirVender(t, ruta = "/vender") {
  await t.ir(ruta);
  await t.page.locator("form[data-navigation-ready]").waitFor();
}

async function elegirCategoria(t, busca, nombre) {
  const campo = t.page.getByPlaceholder("Buscar categoría...");
  if (!(await campo.isVisible())) await t.page.getByRole("button", { name: /^(Selecciona una categoría|Agregar otra categoría)$/ }).click();
  await campo.fill(busca);
  await t.page.getByRole("button", { name: new RegExp(`^${nombre}`) }).first().click();
  await boton(t, `Quitar ${nombre}`).waitFor();
}

const quitarLugar = (t) => t.page.getByRole("button", { name: /Quitar ubicación/ });
async function elegirLugar(t) {
  await t.page.getByLabel("Busca una ubicación…").fill("parque");
  await t.page.getByRole("button", { name: /^Parque de prueba/ }).first().click();
  await quitarLugar(t).waitFor();
}
async function tocarMapa(t, lat, lng) {
  await t.page.locator("[data-mapkit-falso]").first().scrollIntoViewIfNeeded();
  await t.page.evaluate(([a, b]) => window.__mk.tocar(a, b), [lat, lng]);
  await t.page.waitForTimeout(900);
}

/** Elige archivos y pasa cada uno por el recortador. */
async function subirFotos(t, archivos, esperadas = archivos.length) {
  const antes = await miniaturas(t).count();
  await t.page.locator('form input[type="file"]').setInputFiles(archivos);
  const recortar = t.page.getByRole("button", { name: "Recortar y usar" });
  for (let i = 1; i <= esperadas; i++) {
    await recortar.waitFor({ timeout: 60_000 });
    await recortar.click({ timeout: 40_000 });
    await hasta(async () => (await miniaturas(t).count()) === antes + i, `se recorto la foto ${i} y no aparecio`, 30_000);
  }
}

/** Con el dedo en Chrome; en WebKit y en computadora, con el raton. Se toma lejos de la X. */
async function arrastrar(t, de, a) {
  // Al acomodar la tienda las tarjetas tiemblan (animate-jiggle), y Playwright las espera quietas sin llegar nunca.
  // Al centro siempre: «si hace falta» la da por visible aunque este detras de la barra de abajo, y el dedo le pega a la barra.
  await de.evaluate((e) => e.scrollIntoView({ block: "center", behavior: "instant" }));
  await t.page.waitForTimeout(200);
  const d = await de.boundingBox();
  const h = await a.boundingBox();
  const desde = { x: d.x + 20, y: d.y + d.height - 28 };
  const destino = { x: h.x + 16, y: h.y + h.height - 28 };
  const puntos = Array.from({ length: 12 }, (_, i) => ({ x: desde.x + ((destino.x - desde.x) * (i + 1)) / 12, y: desde.y + ((destino.y - desde.y) * (i + 1)) / 12 }));
  if (MOTOR === "chrome" && t.ancho === 375) {
    const { cdp } = t;
    const tocar = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    await tocar("touchStart", [desde]);
    await t.page.waitForTimeout(260);
    for (const p of puntos) {
      await tocar("touchMove", [p]);
      await t.page.waitForTimeout(30);
    }
    await t.page.waitForTimeout(200);
    await tocar("touchEnd", []);
  } else {
    await t.page.mouse.move(desde.x, desde.y);
    await t.page.mouse.down();
    for (const p of puntos) {
      await t.page.mouse.move(p.x, p.y);
      await t.page.waitForTimeout(30);
    }
    await t.page.waitForTimeout(200);
    await t.page.mouse.up();
  }
  await t.page.waitForTimeout(500);
}

/** Toca «Publicar» y cuenta que senalo la pantalla: el campo que falta o el aviso, y si se alcanza a ver. */
async function tocarPublicar(t) {
  await PUBLICAR(t).click();
  await t.page.waitForTimeout(700);
  return t.page.evaluate(() => {
    const cabecera = document.querySelector('[data-testid="publicar-header"]');
    const malo = [...document.querySelectorAll("form :invalid")].find((e) => e.tagName !== "FIELDSET");
    const r = malo?.getBoundingClientRect();
    const alerta = cabecera.querySelector('[role="alert"]');
    const a = alerta?.getBoundingClientRect();
    return {
      campo: malo?.id || malo?.getAttribute("name") || null,
      seVe: r ? r.top >= cabecera.getBoundingClientRect().bottom - 1 && r.bottom <= innerHeight : null,
      aviso: alerta ? alerta.innerText.replace(/\s+/g, " ").trim() : "",
      avisoSeVe: a ? a.top >= 0 && a.bottom <= innerHeight : null,
    };
  });
}

async function esperarFicha(t, boton, ms = 60_000) {
  const llego = await t.page.waitForURL((u) => u.searchParams.get("from") === "publication", { timeout: ms }).then(() => true, () => false);
  exigir(llego, `no paso a la ficha tras ${boton}; aviso: «${await alertaDe(t)}»`);
  await t.quieta();
  return new URL(t.page.url()).pathname;
}
async function publicarYa(t, { doble = false, sinFoto = false } = {}) {
  await (doble ? PUBLICAR(t).dblclick() : PUBLICAR(t).click());
  if (sinFoto) await boton(t, "Publicar así").click();
  return esperarFicha(t, "«Publicar»");
}
async function guardarYa(t, { doble = false } = {}) {
  await (doble ? GUARDAR(t).dblclick() : GUARDAR(t).click());
  return esperarFicha(t, "«Guardar»");
}
async function cerrarHoja(t) {
  const hoja = t.page.getByRole("dialog").last();
  if (!(await hoja.count())) return;
  await t.page.keyboard.press("Escape");
  await hoja.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
}
async function opcion(t, nombre) {
  await t.tocarHasta(boton(t, "Mas opciones").first(), t.page.getByRole("dialog", { name: "Opciones de publicación" }));
  await boton(t, nombre).click();
}
/** «Editar perfil» va por secciones, y cada dato se abre, se cambia y se guarda en su propia pantalla. */
async function abrirSeccion(t, seccion) {
  // La misma dirección otra vez deja abierta la sección en la que estaba, como al recargar: se entra desde otra pantalla.
  await t.ir("/perfil");
  await t.ir("/perfil/editar");
  await t.page.getByRole("navigation", { name: "Secciones de Editar perfil" }).getByRole("button", { name: seccion, exact: true }).click();
  await h1(t, seccion).waitFor();
}
/** El renglon de un dato dice su nombre y lo que tiene puesto: «WhatsApp Sin agregar». */
const renglon = (t, etiqueta) => t.page.locator("main").getByRole("button", { name: new RegExp(`^${etiqueta}`) });
async function abrirCampo(t, etiqueta) {
  await renglon(t, etiqueta).click();
  await h1(t, etiqueta).waitFor();
}
async function dejarCampo(t, seccion) {
  await boton(t, "Volver a la sección").click();
  await h1(t, seccion).waitFor();
}
/** El boton de arriba se lee «Listo» y se anuncia con el nombre del dato. */
const listo = (t, etiqueta) => boton(t, `Guardar ${etiqueta.toLowerCase()}`);
const avisoDelCampo = async (t) => limpio((await t.page.locator('main [role="alert"]').allInnerTexts()).join(" "));
async function dijoGuardado(t, que) {
  const bien = await t.page.getByText(`Cambios guardados en ${que}.`, { exact: true }).waitFor({ timeout: 30_000 }).then(() => true, () => false);
  exigir(bien, `no dijo que guardo «${que}»; dice «${await avisoDelCampo(t)}»`);
}
/** Desde su seccion: abre el dato, lo escribe, toca «Listo» y espera a que lo diga y regrese a la seccion. */
async function ponerCampo(t, seccion, etiqueta, campo, valor) {
  await abrirCampo(t, etiqueta);
  await t.page.locator(`#${campo}`).fill(valor);
  await listo(t, etiqueta).click();
  await dijoGuardado(t, etiqueta);
  await h1(t, seccion).waitFor();
}
/** Solo las letras que se alcanzan a leer: lo que esta en una capa transparente no cuenta. */
const loQueSeLee = (lugar) =>
  lugar.evaluate((raiz) => {
    const partes = [];
    const camina = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
    for (let n = camina.nextNode(); n; n = camina.nextNode()) {
      let opaco = 1;
      for (let e = n.parentElement; e; e = e.parentElement) opaco *= Number(getComputedStyle(e).opacity);
      if (opaco > 0.1 && n.textContent.trim()) partes.push(n.textContent.trim());
    }
    return partes.join(" ");
  });
/** Sin conexion la app tapa todo y deja un solo boton: lo toca, vuelve la red y dice si el formulario sigue ahi. */
async function tocarReintentar(t) {
  const tapa = t.page.locator('[role="status"], h1, h2').filter({ hasText: /(Sin|Sigues sin) conexión/ }).first();
  await t.ctx.setOffline(true);
  await tapa.waitFor({ timeout: 8_000 });
  await boton(t, "Reintentar").click();
  await t.page.waitForTimeout(2_500);
  const sigue = await t.page.locator("#titulo").count().catch(() => 0);
  await t.ctx.setOffline(false);
  await t.page.waitForTimeout(1_000);
  return sigue > 0;
}
/** Un video hecho aqui mismo: fondo verde con una franja blanca que cruza. */
async function grabar(t, segundos) {
  const v = await t.page.evaluate(async (s) => {
    const c = Object.assign(document.createElement("canvas"), { width: 480, height: 640 });
    const g = c.getContext("2d");
    const tipo = ["video/mp4;codecs=avc1.42E01E", "video/webm;codecs=vp8"].find((x) => MediaRecorder.isTypeSupported(x));
    const grabadora = new MediaRecorder(c.captureStream(20), { mimeType: tipo, videoBitsPerSecond: 800_000 });
    const partes = [];
    grabadora.ondataavailable = (e) => e.data.size && partes.push(e.data);
    const listo = new Promise((ok) => (grabadora.onstop = ok));
    grabadora.start(500);
    const inicio = performance.now();
    await new Promise((ok) => {
      const pintar = () => {
        const p = performance.now() - inicio;
        g.fillStyle = "rgb(30,150,70)";
        g.fillRect(0, 0, 480, 640);
        g.fillStyle = "rgb(250,250,250)";
        g.fillRect((p / 10) % 480, 560, 60, 80);
        if (p >= s * 1000) ok();
        else setTimeout(pintar, 50);
      };
      pintar();
    });
    grabadora.stop();
    await listo;
    const lector = new FileReader();
    const leido = new Promise((ok) => (lector.onload = ok));
    lector.readAsDataURL(new Blob(partes, { type: tipo.split(";")[0] }));
    await leido;
    return { tipo: tipo.split(";")[0], datos: lector.result.split(",")[1] };
  }, segundos);
  return { name: `video-${segundos}s.${v.tipo.split("/")[1]}`, mimeType: v.tipo, buffer: Buffer.from(v.datos, "base64") };
}
/** Letras mas anchas que su caja, sin puntos suspensivos: se cortan o se encima lo de al lado. */
const seCortan = (t) =>
  t.page.evaluate(() => {
    const malas = [];
    for (const e of document.querySelectorAll("body *")) {
      const propio = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
      const caja = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      if (!propio || caja.width < 2 || caja.height < 2 || s.visibility === "hidden" || s.textOverflow === "ellipsis" || e.closest(".sr-only, option, script, style, .barra-vidrio")) continue; // la barra de vidrio pinta una copia de las pestanas dentro de su lente: recortada a proposito
      const letras = document.createRange();
      letras.selectNodeContents(e);
      const ancho = letras.getBoundingClientRect().right;
      let tope = innerWidth;
      for (let n = e; n; n = n.parentElement) {
        const f = getComputedStyle(n);
        if (n !== e && /hidden|clip/.test(f.overflowX)) tope = Math.min(tope, n.getBoundingClientRect().right);
        // Lo que esta en una fila que se desliza no esta cortado: se llega a ello con el dedo.
        if (f.overflowX === "auto" || f.overflowX === "scroll") {
          tope = Infinity;
          break;
        }
      }
      if (ancho > tope + 1) malas.push(`«${propio.slice(0, 40)}» se pasa ${Math.round(ancho - tope)}px`);
    }
    return [...new Set(malas)].slice(0, 6);
  });
const valores = (t) =>
  t.page.evaluate(() => {
    const de = (id) => document.getElementById(id)?.value ?? null;
    return {
      ...Object.fromEntries(["titulo", "modo_precio", "precio", "unidad_precio", "descripcion", "estado", "color", "tipo_entrega"].map((id) => [id, de(id)])),
      negociable: document.querySelector('input[name="precio_negociable"]')?.value ?? null,
      lat: document.querySelector('input[name="ubicacion_lat"]')?.value ?? null,
      // Solo las de «Categorías»: la X de cada miniatura tambien se llama «Quitar foto».
      categorias: [...document.querySelectorAll('#categorias button[aria-label^="Quitar "]')].map((b) => b.getAttribute("aria-label").slice(7)),
    };
  });
/** Las pantallas de «Editar perfil» que se abren con su direccion. */
const EDITAR = ["?seccion=datos-personales", "?seccion=negocio", "?seccion=contacto", "?seccion=contacto&campo=instagram_usuario"].map((x) => `/perfil/editar${x}`);
const tarjeta = (t, ruta) => t.page.locator(`a[href="${ruta}"], a[href^="${ruta}?"]`).filter({ visible: true }).first();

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
const mensajes = (t) => h1(t, "Mensajes");
const formulario = (t) => t.page.locator("form[data-navigation-ready]:visible");
const miPerfil = (t) => t.page.locator('[data-navigation-kind="profile"]:visible');

/** Editar desde la ficha, guardar, «atras», y volver a entrar enseguida: siempre con lo recien guardado. */
async function editarConPrisa(t, pub, texto) {
  const ficha = t.page.getByRole("heading", { name: pub.titulo, exact: true, level: 1 }).filter({ visible: true }).first();
  const enlace = t.page.getByRole("link", { name: "Editar publicación" }).filter({ visible: true }).first();
  const campo = t.page.locator("#descripcion:visible");
  const escrito = t.page.getByText(texto, { exact: true }).filter({ visible: true }).first();
  const traeLoNuevo = async (cuando) => {
    const dice = await campo.inputValue();
    exigir(dice === texto, `${cuando}, el formulario trae «${dice}» y se guardo «${texto}»`);
  };
  await t.ir("/perfil");
  const notas = [
    await responde(t, "abrir la publicacion", tarjeta(t, pub.ruta), ficha),
    await responde(t, "editar", enlace, campo),
  ];
  await campo.fill(texto);
  notas.push(await responde(t, "guardar", GUARDAR(t), escrito));
  const alAtras = async () => {
    await atras(t)();
    await t.page.waitForURL((u) => u.pathname === pub.ruta && !u.searchParams.has("from"), { timeout: TOPE });
  };
  notas.push(await responde(t, "atras", alAtras, escrito));
  notas.push(await responde(t, "editar otra vez", enlace, campo));
  await traeLoNuevo("tras «atras»");
  const salio = Date.now();
  notas.push(await responde(t, "atras a la ficha", atras(t), ficha));
  notas.push(await responde(t, "atras al perfil", atras(t), miPerfil(t)));
  notas.push(await responde(t, "Chat en la barra", pestana(t, "chat"), mensajes(t)));
  notas.push(await responde(t, "Perfil en la barra", pestana(t, "perfil"), miPerfil(t)));
  notas.push(await responde(t, "abrir la publicacion otra vez", tarjeta(t, pub.ruta), ficha));
  notas.push(await responde(t, "volver a editar", enlace, campo));
  await traeLoNuevo("al volver a entrar");
  exigir(porId(pub.id).descripcion === texto, `en la base quedo «${porId(pub.id).descripcion}»`);
  return `volvio a los ${segundos(salio)} · ${notas.join(" · ")}`;
}

/** Desde el perfil: «Vender», «atras», otra vez «Vender», salir con su flecha, ir a otra parte y volver. */
async function venderConPrisa(t) {
  const notas = [
    await responde(t, "Vender en la barra", pestana(t, "vender"), formulario(t)),
    await responde(t, "atras", atras(t), miPerfil(t)),
    await responde(t, "Vender otra vez", pestana(t, "vender"), formulario(t)),
  ];
  const salio = Date.now();
  notas.push(await responde(t, "salir con «Volver»", boton(t, "Volver"), miPerfil(t)));
  notas.push(await responde(t, "Chat en la barra", pestana(t, "chat"), mensajes(t)));
  notas.push(await responde(t, "volver a Vender", pestana(t, "vender"), formulario(t)));
  const fuera = segundos(salio);
  const titulo = t.page.locator("#titulo:visible");
  exigir((await titulo.inputValue()) === "", `el formulario nuevo trae el titulo «${await titulo.inputValue()}»`);
  await titulo.fill("Se puede escribir");
  exigir((await titulo.inputValue()) === "Se puede escribir", "el formulario abrio y no deja escribir");
  await titulo.fill("");
  return `volvio a los ${fuera} · ${notas.join(" · ")}`;
}

/** Si `ruta` sale en una lista del catalogo; recarga porque puede estar unos segundos en memoria. */
async function saleEn(t, lista, ruta, esperado = true, ms = 25_000) {
  const fin = Date.now() + ms;
  for (;;) {
    await t.ir(lista);
    const esta = (await tarjeta(t, ruta).count()) > 0;
    if (esta === esperado) return true;
    if (Date.now() > fin) return false;
    await t.page.waitForTimeout(1_500);
  }
}

/** Letras que casi no se leen: su color contra el que de verdad quedo pintado detras. Las barras fijas no se miden. */
async function pocoContraste(t, minimo = 3) {
  await t.page.evaluate(() => {
    for (const e of document.querySelectorAll("body *")) if (getComputedStyle(e).position === "fixed") e.dataset.fijo = "si";
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  });
  const foto = await t.page.screenshot({ fullPage: true, animations: "disabled", style: "[data-fijo] { visibility: hidden !important }" });
  const { malos, medidos } = await t.page.evaluate(
    async ([b64, tope]) => {
      const imagen = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
      const g = Object.assign(document.createElement("canvas"), { width: imagen.width, height: imagen.height }).getContext("2d", { willReadFrequently: true });
      g.drawImage(imagen, 0, 0);
      const escala = imagen.width / document.documentElement.clientWidth;
      const punto = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
      const leer = (color) => {
        punto.clearRect(0, 0, 1, 1);
        punto.fillStyle = "rgba(0,0,0,0)";
        punto.fillStyle = color;
        punto.fillRect(0, 0, 1, 1);
        const [r, v, a, o] = punto.getImageData(0, 0, 1, 1).data;
        return [r, v, a, o / 255];
      };
      const luz = (c) => {
        const [r, v, a] = c.map((x) => (x / 255 <= 0.03928 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * v + 0.0722 * a;
      };
      const malos = new Map();
      let medidos = 0;
      for (const e of document.querySelectorAll("body *")) {
        const propio = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
        if (!/[\p{L}\p{N}]/u.test(propio) || e.closest('[data-fijo], [aria-hidden="true"], :disabled, option, script, style, noscript, .sr-only, [data-sonner-toaster]')) continue;
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        let opaco = 1;
        for (let n = e; n; n = n.parentElement) opaco *= Number(getComputedStyle(n).opacity);
        if (r.width < 4 || r.height < 4 || s.visibility === "hidden" || opaco < 0.35) continue;
        const x = Math.round((r.left + scrollX) * escala);
        const y = Math.round((r.top + scrollY) * escala);
        const ancho = Math.min(Math.round(r.width * escala), imagen.width - x);
        const alto = Math.min(Math.round(r.height * escala), imagen.height - y);
        if (x < 0 || y < 0 || ancho < 4 || alto < 4) continue;
        const d = g.getImageData(x, y, ancho, alto).data;
        const veces = new Map();
        for (let i = 0; i < d.length; i += 12) {
          const clave = `${d[i]},${d[i + 1]},${d[i + 2]}`;
          veces.set(clave, (veces.get(clave) ?? 0) + 1);
        }
        const [clave, cuantas] = [...veces].sort((a, b) => b[1] - a[1])[0];
        const tinta = leer(s.color);
        // Una foto o un degradado detras, o letras pintadas de otro modo: no hay un solo color contra que medir.
        if (cuantas < d.length / 48 || tinta[3] === 0) continue;
        medidos += 1;
        const fondo = clave.split(",").map(Number);
        const fuerza = tinta[3] * opaco;
        const letra = fondo.map((f, i) => tinta[i] * fuerza + f * (1 - fuerza));
        const [a, b] = [luz(letra), luz(fondo)].sort((m, n) => n - m);
        const razon = (a + 0.05) / (b + 0.05);
        if (razon < tope) malos.set(propio.slice(0, 40), `${razon.toFixed(1)} (${letra.map(Math.round)} sobre ${clave}, ${s.fontSize})`);
      }
      return { malos: [...malos].map(([k, v]) => `«${k}» ${v}`), medidos };
    },
    [foto.toString("base64"), minimo],
  );
  console.log(`   letras medidas en ${t.ruta.replace(/[0-9a-f-]{36}/g, "<id>")}: ${medidos}`);
  return malos;
}

async function abrirAgenda(t) {
  const hoja = t.page.getByRole("dialog", { name: "Agendar cita" });
  await t.tocarHasta(t.page.getByRole("button", { name: /^Agendar cita/ }).first(), hoja);
  return hoja;
}
async function elegirDia(hoja, fecha) {
  const dia = hoja.getByRole("button", { name: String(Number(fecha.slice(8))), exact: true });
  for (let i = 0; i < 3; i++) {
    if ((await dia.count()) && (await dia.first().isEnabled())) return dia.first().click();
    await hoja.getByRole("button", { name: "Mes siguiente" }).click();
  }
  throw new Error(`el dia ${fecha} no se puede elegir`);
}
const hora = (hoja, h) => hoja.getByRole("button", { name: new RegExp(`^${h}:00`) }).first();
const proximoLunes = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => fechaPuebla(n)).find((f) => new Date(`${f}T12:00:00Z`).getUTCDay() === 1);
const citasDe = (id) => filas(`select status, appointment_date, appointment_start, notes from public.appointments where product_id = ${lit(id)} order by appointment_start`);

const DESCRIPCION = "Hecho hoy en la mañana 🍋\n\nIncluye:\n- Base de galleta\n- Merengue tostado\n\n¿Dudas? Escríbeme: ¡entrego en El Carmen!";
const P = { titulo: `Pay de limón casero 🍋 ${SUF}`, nuevo: `Pay de limón grande 🍋🥧 ${SUF}` };
const Q = { titulo: `Galletas de nuez ${SUF}` };
const S = { titulo: `Corte y peinado a domicilio ✂️ ${SUF}` };
const R = { titulo: `Cuarto amueblado cerca de la BUAP ${SUF}` };
const M = { titulo: `Mesa de centro de parota ${SUF}` };
/** Si publicar fallo, lo demas se prueba con una puesta por SQL. */
function asegurar(cosa, persona, opciones = {}) {
  if (cosa.ruta) return;
  const p = publicacionDe(persona, { titulo: cosa.titulo, ...opciones });
  Object.assign(cosa, { id: p.id, slug: p.slug, ruta: `/${p.categoria}/${p.slug}`, sembrada: true });
  ojo(`${cosa.titulo} se puso por SQL`);
}
const NEGOCIO = `Estudio Ñandú & Café ☕ ${SUF}`;
const DESC_NEGOCIO = "Cortes, peinados y café de la casa.\nAtendemos con cita 💇‍♀️";

try {
  // ─── 1. Empezar a vender ──────────────────────────────────────────────────────
  await paso("Sin cuenta, «empezar a vender» pide entrar y recuerda a donde iba", G, async () => {
    await G.ir("/empezar-a-vender");
    const a = G.ruta;
    await G.ir("/vender");
    const b = G.ruta;
    exigir(/^\/login\?.*next=(%2F|\/)empezar-a-vender/.test(a), `empezar-a-vender lleva a ${a}`);
    exigir(/^\/login\?.*next=(%2F|\/)vender/.test(b), `vender lleva a ${b}`);
    return `${a} y ${b}`;
  });

  await paso("Carla entra a su perfil y de ahi llega a «Empieza a vender»", C, async () => {
    await C.ir("/login?next=%2Fperfil");
    await C.entrar(casual);
    exigir(C.ruta.startsWith("/perfil"), `tras entrar quedo en ${C.ruta}`);
    await C.revisar("perfil-de-quien-no-vende");
    await ver(C, "perfil de quien no vende");
    await C.tocarHasta(C.page.getByRole("link", { name: /Empieza a vender/ }).first(), h1(C, "¿Qué vendes?"));
    await C.revisar("alta-categoria");
    exigir(await continuar(C).isDisabled(), "«Continuar» esta encendido sin haber elegido");
    return C.ruta;
  });

  await paso("Carla elige, regresa con «atras» y su categoria sigue elegida", C, async () => {
    const elegida = () => C.page.locator('input[name="seller-category"][value="postres"]').isChecked();
    await radio(C, "postres").click();
    await continuar(C).click();
    await h1(C, "¿Cómo vas a vender?").waitFor();
    await C.revisar("alta-tipo");
    await C.page.goBack();
    await h1(C, "¿Qué vendes?").waitFor();
    exigir(await elegida(), "con «atras» del telefono se perdio la categoria");
    await continuar(C).click();
    await h1(C, "¿Cómo vas a vender?").waitFor();
    await boton(C, "Regresar").click();
    await h1(C, "¿Qué vendes?").waitFor();
    exigir(await elegida(), "con «Regresar» se perdio la categoria");
    await continuar(C).click();
    await h1(C, "¿Cómo vas a vender?").waitFor();
  });

  await paso("Carla recarga a la mitad del alta: sigue en el mismo paso y con su categoria", C, async () => {
    await C.page.reload();
    await C.quieta();
    await h1(C, "¿Cómo vas a vender?").waitFor();
    await boton(C, "Regresar").click();
    await h1(C, "¿Qué vendes?").waitFor();
    const elegidas = await C.page.locator('input[name="seller-category"]:checked').evaluateAll((todos) => todos.map((e) => e.value));
    exigir(elegidas.join() === "postres", `al recargar la categoria quedo «${elegidas}»`);
    return C.ruta;
  });

  await paso("Carla activa el modo vendedor con dos toques y llega a publicar", C, async () => {
    await C.ir("/empezar-a-vender");
    await radio(C, "postres").click();
    await continuar(C).click();
    await h1(C, "¿Cómo vas a vender?").waitFor();
    await radio(C, "casual").click();
    await continuar(C).click();
    await h1(C, "Tu perfil para vender").waitFor();
    await C.revisar("alta-listo");
    const resumen = await C.textoVisible("body");
    exigir(/Carla Casual/.test(resumen) && /Dulces y Postres/.test(resumen), `el resumen dice: ${resumen.slice(0, 500)}`);
    await boton(C, "Activar y entrar").dblclick();
    await C.page.waitForURL((u) => u.pathname === "/vender", { timeout: 40_000 });
    await C.quieta();
    const p = una(`select es_vendedor, seller_type, categoria_negocio, alta_vendedor_paso from public.profiles where id = ${lit(casual.id)}`);
    exigir(p.es_vendedor && p.seller_type === "casual" && p.categoria_negocio === "postres", JSON.stringify(p));
    await C.page.goBack();
    await C.quieta();
    const atras = C.ruta;
    exigir(!atras.startsWith("/empezar-a-vender"), `«atras» la regresa al alta ya hecha: ${atras}`);
    return `«atras» desde publicar lleva a ${atras}`;
  });

  const hastaElNombre = async (t) => {
    await h1(t, "¿Qué vendes?").waitFor();
    await radio(t, "servicios-belleza").click();
    await continuar(t).click();
    await h1(t, "¿Cómo vas a vender?").waitFor();
    await radio(t, "business").click();
    await continuar(t).click();
    await h1(t, "¿Cómo se llama tu negocio?").waitFor();
  };
  const ponerLogo = async (t, color) => {
    await t.page.locator('input[type="file"]').first().setInputFiles(lisa(color));
    await t.page.getByRole("button", { name: "Recortar y usar" }).click({ timeout: 40_000 });
  };

  await paso("Nadia da de alta su negocio: un correo no pasa como nombre; acentos y emojis si", N, async () => {
    await N.ir("/login?next=%2Fempezar-a-vender");
    await N.entrar(negocio);
    exigir(N.ruta.startsWith("/empezar-a-vender"), `tras entrar quedo en ${N.ruta}`);
    await hastaElNombre(N);
    exigir(await continuar(N).isDisabled(), "«Continuar» esta encendido sin nombre");
    await N.page.locator("#nombre-negocio").fill("ventas@negocio.com");
    await continuar(N).click();
    const aviso = limpio(await N.page.locator('[data-onboarding-scroll] [role="alert"]').innerText());
    exigir(/correo/.test(aviso), `dijo: ${aviso}`);
    await N.page.locator("#nombre-negocio").fill(NEGOCIO);
    await continuar(N).click();
    await h1(N, "Agrega una foto").waitFor();
    await N.revisar("alta-foto");
    return aviso;
  });

  await paso("Nadia: una foto danada se rechaza con un aviso, y la buena entra", N, async () => {
    await N.page.locator('input[type="file"]').first().setInputFiles({ name: "logo.jpg", mimeType: "image/jpeg", buffer: Buffer.from("esto no es una foto") });
    await N.page.waitForTimeout(3_000);
    const conMala = await N.textoVisible("body");
    const recortar = N.page.getByRole("button", { name: "Recortar y usar" });
    const abierto = (await recortar.count()) > 0;
    const apagado = abierto && (await recortar.isDisabled());
    if (abierto) await boton(N, "Cancelar").click();
    await ponerLogo(N, "morado");
    await hasta(async () => !(await continuar(N).isDisabled()), "la foto buena no encendio «Continuar»", 30_000);
    await N.revisar("alta-foto-puesta");
    await continuar(N).click();
    await h1(N, "Describe tu negocio").waitFor();
    exigir(/(no pudimos|no es|elige una|formato|inténtalo|dañad)/i.test(conMala), `con la foto danada no dijo nada (recortador abierto: ${abierto}, su boton apagado: ${apagado}): ${conMala.slice(0, 300)}`);
    return `con la danada: ${conMala.slice(0, 200)}`;
  });

  await paso("Nadia recarga en el quinto paso: lo que ya habia escrito sigue ahi", N, async () => {
    await N.page.locator("#descripcion-negocio").fill(DESC_NEGOCIO);
    await N.page.waitForTimeout(800);
    await N.page.reload();
    await N.quieta();
    const donde = await titular(N);
    const descripcion = await N.page.locator("#descripcion-negocio").inputValue({ timeout: 5_000 }).catch(() => "no esta el campo");
    exigir(/Describe tu negocio/.test(donde) && descripcion === DESC_NEGOCIO, `al recargar quedo en «${donde}» con la descripcion «${descripcion}»`);
    let nombre = "";
    for (const anterior of ["Agrega una foto", "¿Cómo se llama tu negocio?", "¿Cómo vas a vender?", "¿Qué vendes?"]) {
      await boton(N, "Regresar").click();
      await h1(N, anterior).waitFor();
      if (await N.page.locator("#nombre-negocio").count()) nombre = await N.page.locator("#nombre-negocio").inputValue();
    }
    exigir(nombre === NEGOCIO, `el nombre del negocio quedo «${nombre}»`);
  });

  await paso("Nadia termina su alta de negocio y el resumen dice lo que eligio", N, async () => {
    await N.ir("/empezar-a-vender");
    await hastaElNombre(N);
    await N.page.locator("#nombre-negocio").fill(NEGOCIO);
    await continuar(N).click();
    await h1(N, "Agrega una foto").waitFor();
    await ponerLogo(N, "morado");
    await hasta(async () => !(await continuar(N).isDisabled()), "la foto no encendio «Continuar»", 30_000);
    await continuar(N).click();
    await h1(N, "Describe tu negocio").waitFor();
    await N.page.locator("#descripcion-negocio").fill(DESC_NEGOCIO);
    await continuar(N).click();
    await h1(N, "¿Cómo aceptas pagos?").waitFor();
    await N.page.getByRole("button", { name: /Selecciona métodos de pago/ }).click();
    for (const m of ["Efectivo", "Transferencia bancaria"]) await N.page.locator("label", { hasText: m }).first().click();
    await N.revisar("alta-pagos");
    await continuar(N).click();
    await h1(N, "Tu perfil para vender").waitFor();
    await N.revisar("alta-listo-negocio");
    const resumen = await N.textoVisible("body");
    const faltan = [NEGOCIO, "Belleza y Cuidado Personal", "Cortes, peinados", "Efectivo, Transferencia bancaria"].filter((x) => !resumen.includes(x));
    exigir(!faltan.length, `el resumen no dice ${faltan.join(" ni ")}: ${resumen.slice(0, 600)}`);
    await boton(N, "Activar y entrar").click();
    await N.page.waitForURL((u) => u.pathname === "/vender", { timeout: 40_000 });
    await N.quieta();
    const p = una(`select es_vendedor, seller_type, nombre_negocio, descripcion_negocio, metodos_pago_aceptados, foto from public.profiles where id = ${lit(negocio.id)}`);
    exigir(p.es_vendedor && p.seller_type === "business" && p.nombre_negocio === NEGOCIO && p.descripcion_negocio === DESC_NEGOCIO && p.foto, JSON.stringify(p));
    return `${p.metodos_pago_aceptados}; foto ${await colorDeUrl(N, p.foto)}`;
  });

  const D = await telefono("Dora");
  await paso("Dora no ha aceptado los documentos: se le piden y despues sigue donde iba", D, async () => {
    await D.ir("/login?next=%2Fempezar-a-vender");
    await D.entrar(sinDocumentos);
    const primera = D.ruta;
    exigir(primera.startsWith("/confirmar-cuenta"), `sin aceptar nada llego a ${primera}`);
    await D.revisar("confirmar-cuenta");
    for (const casilla of await D.page.locator('input[type="checkbox"]').all()) await casilla.check();
    await D.page.locator('form button[type="submit"]').last().click();
    await D.page.waitForURL((u) => u.pathname.startsWith("/empezar-a-vender"), { timeout: 30_000 });
    await h1(D, "¿Qué vendes?").waitFor();
    return primera;
  });
  await D.cerrar();

  const L = await telefono("Elsa", { ubicacion: false });
  await paso("Elsa, recien registrada, toca «empezar a vender» y termina su alta de principio a fin", L, async () => {
    await L.ir("/login?next=%2Fempezar-a-vender");
    await L.entrar(estrena);
    // Entrar la deja en /empezar-a-vender, y de ahi la app la lleva al alta: hay que darle tiempo.
    await L.page.waitForURL((u) => u.pathname.startsWith("/completar-perfil/"), { timeout: 40_000 });
    await L.quieta();
    const vistas = [];
    for (let i = 0; i < 14 && L.ruta.startsWith("/completar-perfil"); i++) {
      const cual = new URL(L.page.url()).pathname.split("/").at(-1);
      vistas.push(cual);
      if (cual === "categoria") await radio(L, "postres").click();
      if (cual === "usuario") {
        const campo = L.page.locator("#onboarding-username");
        const puesto = await campo.inputValue();
        const estado = limpio(await L.page.locator("#username-status").innerText());
        if (puesto) ojo(`el ID que ya venia puesto es «${puesto.replace(/\d/g, "9")}» y debajo dice «${estado}»; «Continuar» apagado: ${await continuar(L).isDisabled()}`);
        await campo.fill(`elsa_vende_${SUF.toLowerCase()}`);
      }
      if (cual === "descripcion") await L.page.locator("#onboarding-bio").fill("Hago postres en casa 🧁");
      if (cual === "ubicacion") {
        await L.page.getByPlaceholder(/Busca/).first().fill("parque");
        await L.page.getByRole("button", { name: /^Parque de prueba/ }).first().click();
      }
      await L.revisar(`bienvenida-${cual}`);
      const sigue = L.page.getByRole("button", { name: /^(Continuar|Activar y entrar|Entrar a VICINO)$/ }).last();
      const omite = L.page.getByRole("button", { name: /^(Omitir|Ahora no)$/ }).last();
      const encendido = await hasta(async () => (await sigue.count()) && (await sigue.isEnabled()), "x", 8_000).then(() => true, () => false);
      const tocado = (cual === "notificaciones" && (await omite.count())) || !encendido ? omite : sigue;
      await tocado.click({ timeout: 25_000 });
      await L.page.waitForURL((u) => !u.pathname.endsWith(`/${cual}`), { timeout: 40_000 });
      await L.quieta();
    }
    const p = una(`select es_vendedor, has_seen_onboarding, categoria_negocio from public.profiles where id = ${lit(estrena.id)}`);
    exigir(L.ruta.startsWith("/vender") && p.es_vendedor && p.has_seen_onboarding, `acabo en ${L.ruta} con ${JSON.stringify(p)}; paso por ${vistas.join(", ")}`);
    return `${vistas.join(", ")} → ${L.ruta}`;
  });
  await L.cerrar();

  // Pilar hace todo con prisa: un toque por cosa, «atras» a media pantalla, y vuelve a entrar enseguida.
  const pilar = await cuenta("prisa", "Pilar Prisa");
  const Y = await telefono("Pilar");
  const F = { titulo: `Flan de prisa ${SUF}` };
  const invitacion = Y.page.getByRole("link", { name: /Empieza a vender/ }).filter({ visible: true }).first();
  const sigueElegida = async (cuando) => exigir(await Y.page.locator('input[name="seller-category"][value="postres"]').isChecked(), `${cuando} se perdio la categoria`);
  let aMedioAlta = false;
  await paso("Con prisa, «Empieza a vender»: «atras» del telefono a medio camino, y sigue enseguida", Y, async () => {
    await Y.ir("/login?next=%2Fperfil");
    await Y.entrar(pilar);
    const notas = [await responde(Y, "abrir", invitacion, h1(Y, "¿Qué vendes?"))];
    await radio(Y, "postres").click();
    notas.push(await responde(Y, "«Continuar»", continuar(Y), h1(Y, "¿Cómo vas a vender?")));
    notas.push(await responde(Y, "atras", atras(Y), h1(Y, "¿Qué vendes?")));
    await sigueElegida("con «atras»");
    notas.push(await responde(Y, "«Continuar» otra vez", continuar(Y), h1(Y, "¿Cómo vas a vender?")));
    aMedioAlta = true;
    return notas.join(" · ");
  });

  await paso("Con prisa, «Empieza a vender»: sale a medias, vuelve antes de 30 segundos, y activa", Y, async () => {
    falta(aMedioAlta);
    const notas = [
      await responde(Y, "atras", atras(Y), h1(Y, "¿Qué vendes?")),
      await responde(Y, "atras al perfil", atras(Y), invitacion),
    ];
    const salio = Date.now();
    notas.push(await responde(Y, "Chat en la barra", pestana(Y, "chat"), mensajes(Y)));
    notas.push(await responde(Y, "Perfil en la barra", pestana(Y, "perfil"), invitacion));
    notas.push(await responde(Y, "volver a entrar", invitacion, h1(Y, "¿Qué vendes?")));
    const fuera = segundos(salio);
    await hasta(() => Y.page.locator('input[name="seller-category"][value="postres"]').isChecked(), "al volver a entrar se perdio la categoria", TOPE);
    notas.push(await responde(Y, "«Continuar»", continuar(Y), h1(Y, "¿Cómo vas a vender?")));
    await radio(Y, "casual").click();
    notas.push(await responde(Y, "«Continuar» al final", continuar(Y), h1(Y, "Tu perfil para vender")));
    notas.push(await responde(Y, "activar", boton(Y, "Activar y entrar"), formulario(Y)));
    notas.push(await responde(Y, "atras desde publicar", atras(Y), pestana(Y, "vender")));
    exigir(una(`select es_vendedor from public.profiles where id = ${lit(pilar.id)}`).es_vendedor, "no quedo como vendedora");
    return `volvio a los ${fuera} · ${notas.join(" · ")}`;
  });
  if (!una(`select es_vendedor from public.profiles where id = ${lit(pilar.id)}`).es_vendedor) hacerVendedora(pilar);

  await paso("Con prisa, «Vender»: publica, «atras» del telefono, sale por la barra y vuelve antes de 30 segundos", Y, async () => {
    await Y.ir("/perfil");
    const notas = [await responde(Y, "abrir", pestana(Y, "vender"), formulario(Y))];
    await Y.page.locator("#titulo").fill(F.titulo);
    await Y.page.locator("#precio").fill("45");
    await elegirCategoria(Y, "postre", "Dulces y Postres");
    await elegirLugar(Y);
    notas.push(await responde(Y, "«Publicar»", PUBLICAR(Y), boton(Y, "Publicar así")));
    notas.push(await responde(Y, "«Publicar así»", boton(Y, "Publicar así"), h1(Y, F.titulo).filter({ visible: true }).first()));
    F.ruta = new URL(Y.page.url()).pathname;
    notas.push(await responde(Y, "atras", atras(Y), miPerfil(Y)));
    const [fila, ...otras] = filaDe(pilar, F.titulo);
    exigir(fila && !otras.length, `hay ${(fila ? 1 : 0) + otras.length} publicaciones guardadas`);
    F.id = fila.id;
    return `${notas.join(" · ")} · ${await venderConPrisa(Y)}`;
  });

  await paso("Con prisa, editar una publicacion: guarda, «atras» del telefono, sale y vuelve antes de 30 segundos", Y, async () => {
    falta(F.id, F.ruta);
    return editarConPrisa(Y, F, "Con caramelo, recien hecho");
  });
  await Y.cerrar();
  // Lo de Pilar no se queda en las listas que miran los demas pasos.
  psql(`update public.products_services set estatus = 'eliminado' where creador_id = ${lit(pilar.id)};`);

  // ─── 2. Publicar un producto ──────────────────────────────────────────────────
  await paso("Publicar con todo vacio senala cada dato que falta, uno por uno", C, async () => {
    await abrirVender(C);
    await C.revisar("publicar-vacio");
    await ver(C, "publicar vacio", "form", 4_500);
    const dicho = [];
    const espera = async (que, prueba) => {
      const r = await tocarPublicar(C);
      dicho.push(`${que} → ${r.campo ?? r.aviso}`);
      exigir(prueba(r), `${que}: ${JSON.stringify(r)}`);
    };
    await espera("vacio", (r) => r.campo === "titulo" && r.seVe);
    await C.page.locator("#titulo").fill("ab");
    await espera("titulo de dos letras", (r) => r.campo === "titulo" && r.seVe);
    await C.page.locator("#titulo").fill(P.titulo);
    await espera("sin precio", (r) => r.campo === "precio" && r.seVe);
    await C.page.locator("#precio").fill("0");
    await espera("precio en cero", (r) => r.campo === "precio" && r.seVe);
    await C.page.locator("#precio").fill("120.50");
    await espera("sin ubicacion", (r) => /ubicación/.test(r.aviso) && r.avisoSeVe);
    await elegirLugar(C);
    await espera("sin categoria", (r) => /categoría/.test(r.aviso) && r.avisoSeVe);
    return dicho.join("; ");
  });

  await paso("Carla busca categorias, agrega dos y elige la principal", C, async () => {
    await elegirCategoria(C, "postre", "Dulces y Postres");
    await elegirCategoria(C, "comida", "Comida y Bebidas");
    await boton(C, "Marcar Comida y Bebidas como principal").click();
    await boton(C, "Comida y Bebidas es la principal").waitFor();
    await boton(C, "Marcar Dulces y Postres como principal").click();
    await boton(C, "Dulces y Postres es la principal").waitFor();
    await C.page.getByRole("button", { name: "Agregar otra categoría" }).click();
    await C.page.getByPlaceholder("Buscar categoría...").fill("zzzz");
    await C.page.getByText("No la encontramos.").waitFor();
    await C.revisar("categoria-que-no-existe");
    await C.page.getByRole("button", { name: "Agregar otra categoría" }).click();
  });

  await paso("Un titulo de puros espacios se rechaza diciendo que falta el titulo", C, async () => {
    await C.page.locator("#titulo").fill("     ");
    const r = await tocarPublicar(C);
    await C.page.locator("#titulo").fill(P.titulo);
    exigir(r.campo === "titulo" || /título/i.test(r.aviso), `el aviso solo dice «${r.aviso}»`);
    return r.aviso;
  });

  await paso("El precio escrito como se acostumbra, «1,500», se entiende", C, async () => {
    const precio = C.page.locator("#precio");
    await precio.fill("");
    await precio.click();
    await precio.pressSequentially("1,500", { delay: 40 });
    const asi = await precio.evaluate((e) => ({ valor: e.value, malo: e.validity.badInput, dice: e.validationMessage }));
    const alPublicar = asi.valor === "1500" ? null : await tocarPublicar(C);
    if (alPublicar) await C.revisar("precio-con-coma", { completa: false });
    await cerrarHoja(C);
    await precio.fill("120.50");
    exigir(asi.valor === "1500", `escribio «1,500» y el campo entendio «${asi.valor}» (${asi.malo ? "lo da por malo" : "lo da por bueno"}; dice «${asi.dice}»); al tocar «Publicar»: ${JSON.stringify(alPublicar)}`);
  });

  await paso("Sin foto pregunta antes de publicar, y «Agregar foto» abre los archivos", C, async () => {
    await PUBLICAR(C).click();
    await C.page.getByRole("dialog", { name: "¿Publicar sin foto?" }).waitFor();
    await C.revisar("publicar-sin-foto");
    const elector = C.page.waitForEvent("filechooser", { timeout: 8_000 }).then(() => true, () => false);
    await boton(C, "Agregar foto").click();
    exigir(await elector, "no se abrio el selector de archivos");
    exigir(!filaDe(casual, P.titulo).length, "ya se habia publicado");
  });

  await paso("Carla escribe los detalles, recarga y recupera lo escrito", C, async () => {
    await C.page.locator("#descripcion").fill(DESCRIPCION);
    await C.page.locator("#unidad_precio").selectOption("pieza");
    await C.page.getByRole("switch", { name: "Precio negociable" }).click();
    await C.page.locator("#estado").selectOption("nuevo");
    await C.page.locator("#color").fill("Amarillo");
    await C.page.locator("#tipo_entrega").selectOption("entrega_domicilio");
    const antes = await valores(C);
    await C.page.waitForTimeout(1_300);
    await C.page.reload();
    await C.page.locator("form[data-navigation-ready]").waitFor();
    const aviso = limpio(await C.page.getByText(/Recuperamos lo que habías escrito/).innerText());
    const despues = await valores(C);
    const perdidos = Object.keys(antes).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(despues[k]));
    await C.revisar("publicar-recuperado");
    const sinDecir = perdidos.filter((k) => !["lat", "tipo_entrega"].includes(k));
    exigir(!sinDecir.length, `se perdio sin decirlo: ${sinDecir.map((k) => `${k} (${JSON.stringify(antes[k])} → ${JSON.stringify(despues[k])})`).join(", ")}; el aviso: «${aviso}»`);
    return `se pierde ${perdidos.join(", ")}; aviso: «${aviso}»`;
  });

  await paso("La ubicacion se busca, se quita y se pone tocando el mapa; fuera de cobertura avisa", C, async () => {
    await C.page.getByLabel("Busca una ubicación…").fill("calle que no existe");
    const nada = await C.page.getByText(/No se encontraron ubicaciones/).first().waitFor({ timeout: 8_000 }).then(() => true, () => false);
    await C.revisar("ubicacion-que-no-existe", { completa: false });
    await elegirLugar(C);
    const previa = limpio(await C.page.getByText(/Vista previa: los compradores/).innerText());
    await quitarLugar(C).click();
    await quitarLugar(C).waitFor({ state: "detached" });
    await tocarMapa(C, 23.1136, -82.3666);
    const fuera = await C.page.getByText(/fuera de la cobertura/).count();
    const quedoPuesto = await quitarLugar(C).count();
    await tocarMapa(C, 19.0433, -98.198);
    await quitarLugar(C).waitFor();
    exigir(fuera && !quedoPuesto, `un punto en La Habana: avisos ${fuera}, puesto ${quedoPuesto}`);
    exigir(nada, "buscar un lugar que no existe no dice nada");
    return previa;
  });

  const cerrarRecortador = async (t) => {
    for (let i = 0; i < 12 && (await t.page.getByRole("button", { name: "Recortar y usar" }).count()); i++) {
      await boton(t, "Cancelar").last().click().catch(() => {});
      await t.page.waitForTimeout(400);
    }
  };
  await paso("Una foto danada entre dos buenas se salta con su aviso, y las otras entran", C, async () => {
    const desde = C.avisos.length;
    try {
      await subirFotos(C, [lisa("azul"), guardar("rota.jpg", Buffer.from("esto no es una foto")), lisa("lima")], 2);
    } finally {
      await cerrarRecortador(C);
    }
    const dicho = C.avisos.slice(desde).join(" | ");
    const colores = await fotosPuestas(C);
    for (let quedan = await miniaturas(C).count(); quedan > 0; quedan--) {
      await miniaturas(C).nth(0).locator("button").click();
      await hasta(async () => (await miniaturas(C).count()) === quedan - 1, "la X no quito la foto");
    }
    exigir(colores.join() === "azul,lima" && /rota\.jpg/.test(dicho), `quedaron ${colores.join(", ")}; dijo «${dicho}»`);
    return dicho;
  });

  await paso("Doce fotos de una vez: entran diez, con una muy pesada y una vertical derecha", C, async () => {
    const pesada = guardar("pesada.png", pngDe(COLORES.rojo, { ancho: 4000, alto: 3000, ruido: 32 }));
    const vertical = await fotoVertical(C);
    const archivos = [pesada, vertical, ...["azul", "amarillo", "morado", "naranja", "celeste", "rosa", "cafe", "gris", "negro", "lima"].map(lisa)];
    const inicio = Date.now();
    await subirFotos(C, archivos, 10);
    const segundos = ((Date.now() - inicio) / 1000).toFixed(1);
    await C.page.waitForTimeout(400);
    exigir(!(await C.page.getByRole("button", { name: "Recortar y usar" }).count()), "despues de diez sigue pidiendo recortar");
    exigir(await C.page.getByText("Máximo 10 archivos entre fotos y videos").count(), "no dijo que el tope son diez");
    const colores = await fotosPuestas(C);
    const abajo = await colorEn(C, miniaturas(C).nth(1).locator("img").first(), 0.5, 0.8);
    await C.revisar("publicar-diez-fotos");
    exigir(colores.join() === "rojo,verde,azul,amarillo,morado,naranja,celeste,rosa,cafe,gris" && abajo === "blanco", `quedaron ${colores.join(", ")}; la vertical abajo es ${abajo}`);
    return `${(fs.statSync(pesada).size / 1e6).toFixed(1)} MB la pesada; ${segundos} s con diez recortes`;
  });

  await paso("Con diez puestas «Agregar» lo dice; Carla quita la tercera y pone otra de portada", C, async () => {
    await C.page.getByRole("button", { name: "Agregar", exact: true }).click();
    await C.page.getByText("Máximo 10 archivos entre fotos y videos").waitFor();
    await miniaturas(C).nth(2).locator("button").click();
    await hasta(async () => (await miniaturas(C).count()) === 9, "la X no quito la foto");
    await arrastrar(C, miniaturas(C).nth(3), miniaturas(C).nth(0));
    const colores = await fotosPuestas(C);
    exigir(colores.join() === "morado,rojo,verde,amarillo,naranja,celeste,rosa,cafe,gris", `tras arrastrar quedo ${colores.join(", ")}`);
    exigir(await miniaturas(C).nth(0).getByText("Portada").count(), "la primera no dice «Portada»");
    return colores.join(", ");
  });

  await paso("Se cae la conexion en la tercera foto: lo dice, no publica y no pierde nada", C, async () => {
    let subidas = 0;
    const almacen = /\/storage\/v1\/object\/product-media\//;
    const cortar = async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      subidas += 1;
      if (subidas !== 3) return route.fallback();
      await C.ctx.setOffline(true);
      return route.abort("internetdisconnected");
    };
    await C.ctx.route(almacen, cortar);
    try {
      await PUBLICAR(C).click();
      await hasta(async () => (await alertaDe(C)) && (await PUBLICAR(C).isEnabled()), "sin conexion no salio ningun aviso en dos minutos", 120_000);
      const aviso = await alertaDe(C);
      await C.revisar("publicar-sin-conexion");
      const v = await valores(C);
      const fotos = await miniaturas(C).count();
      exigir(v.titulo === P.titulo && fotos === 9, `quedo ${JSON.stringify(v)} con ${fotos} fotos`);
      exigir(!filaDe(casual, P.titulo).length, "se publico a medias");
      return `«${aviso}» tras ${subidas} subidas`;
    } finally {
      await C.ctx.unroute(almacen, cortar);
      await C.ctx.setOffline(false);
    }
  });

  await paso("Con la conexion de vuelta toca «Publicar» dos veces y sale una sola", C, async () => {
    if (await C.page.getByRole("switch", { name: "Precio negociable" }).getAttribute("aria-checked") !== "true") await C.page.getByRole("switch", { name: "Precio negociable" }).click();
    await C.page.locator("#estado").selectOption("nuevo");
    await C.page.locator("#color").fill("Amarillo");
    await C.page.locator("#tipo_entrega").selectOption("entrega_domicilio");
    P.ruta = await publicarYa(C, { doble: true });
    const [fila, ...otras] = filaDe(casual, P.titulo);
    exigir(fila && !otras.length, `hay ${1 + otras.length} publicaciones`);
    Object.assign(P, { id: fila.id, slug: fila.slug });
    exigir(P.ruta === `/postres/${fila.slug}`, `la direccion es ${P.ruta}`);
    exigir(fila.descripcion.replace(/\r\n/g, "\n") === DESCRIPCION, `descripcion guardada: ${JSON.stringify(fila.descripcion)}`);
    const colores = await coloresGuardados(C, fila.galeria_imagenes);
    exigir(colores.join() === "morado,rojo,verde,amarillo,naranja,celeste,rosa,cafe,gris", `se guardaron ${colores.join(", ")}`);
    exigir(fila.imagen_principal === fila.galeria_imagenes[0], "la portada guardada no es la primera");
    const huerfanos = enAlmacen(casual).filter((n) => !fila.galeria_imagenes.map(rutaEnAlmacen).includes(n));
    if (huerfanos.length) ojo(`tras el corte quedaron ${huerfanos.length} fotos sin dueno en el almacen`);
    return `${P.ruta}; ${JSON.stringify(categoriasDe(fila.id))}; de sobra en el almacen: ${huerfanos.length}`;
  });

  await paso("Al terminar ve que ya salio, comparte el enlace y «atras» no la regresa al formulario", C, async () => {
    falta(P.id);
    await C.page.getByText("Tu publicación ya está en VICINO").waitFor();
    await C.revisar("recien-publicada");
    await ver(C, "hoja de recien publicada", '[role="dialog"]', 900);
    await boton(C, "Compartir").click();
    const aviso = await C.aviso(/Enlace copiado|No se pudo copiar/, 8_000).catch(() => "sin aviso");
    const copiado = MOTOR === "chrome" ? await C.page.evaluate(() => navigator.clipboard.readText()) : "";
    if (MOTOR === "chrome") exigir(copiado === `${BASE}${P.ruta}`, `se copio «${copiado}» y dijo ${aviso}`);
    await cerrarHoja(C);
    await C.page.goBack();
    await C.quieta();
    const atras = C.ruta;
    exigir(!atras.startsWith("/vender"), `«atras» la regresa a ${atras}`);
    return `${aviso}; «atras» lleva a ${atras}`;
  });

  asegurar(P, casual, { categoria: "postres", precio: 120.5 });

  // ─── Como la ven los demas ────────────────────────────────────────────────────
  await paso("Bruno la encuentra en el inicio", B, async () => {
    await B.ir("/login?next=%2F");
    await B.entrar(compra);
    const sale = await saleEn(B, "/", P.ruta);
    if (!sale) await ver(B, "inicio de Bruno", "main", 3_000);
    exigir(sale, "recien publicada no sale en el inicio");
    const texto = limpio(await tarjeta(B, P.ruta).innerText());
    const foto = await colorEn(B, tarjeta(B, P.ruta).locator("img").first(), 0.5, 0.2);
    await B.revisar("inicio-con-la-nueva", { completa: false });
    exigir(foto === "morado" || P.sembrada, `la portada de la tarjeta es ${foto}`);
    return `«${texto}», portada ${foto}`;
  });

  await paso("Bruno la busca sin acentos, con mayusculas y por su categoria", B, async () => {
    const no = [];
    for (const q of ["/buscar?q=pay%20de%20limon", "/buscar?q=PAY%20DE%20LIM%C3%93N", "/buscar?category=postres"]) if (!(await saleEn(B, q, P.ruta, true, 9_000))) no.push(q);
    await B.revisar("busqueda-con-la-nueva", { completa: false });
    exigir(!no.length, `no sale en ${no.join(" ni ")}`);
    return limpio(await tarjeta(B, P.ruta).innerText());
  });

  await paso("Bruno la busca como escribe la gente: «pay limon» y «limon pay»", B, async () => {
    const no = [];
    for (const q of ["pay limon", "limon pay"]) if (!(await saleEn(B, `/buscar?q=${encodeURIComponent(q)}`, P.ruta, true, 5_000))) no.push(`«${q}»`);
    await ver(B, "busqueda sin la palabra de en medio", "main", 700);
    exigir(!no.length, `«Pay de limón casero» no sale al buscar ${no.join(" ni ")}`);
  });

  await paso("Bruno abre la ficha: precio, detalles, saltos de linea y las fotos en su orden", B, async () => {
    await B.ir(P.ruta);
    await B.revisar("ficha-como-comprador");
    await ver(B, "ficha como comprador", "main", 3_500);
    const texto = await B.textoVisible("main");
    const faltan = P.sembrada ? [] : ["$120.50 por pieza", "Negociable", "Nuevo", "Amarillo", "domicilio"].filter((x) => !texto.toLowerCase().includes(x.toLowerCase()));
    exigir(!faltan.length, `no se ve ${faltan.join(" ni ")}: ${texto.slice(0, 700)}`);
    if (P.sembrada) return "sembrada";
    const lineas = (await B.page.locator('p:has-text("Base de galleta")').filter({ visible: true }).first().innerText()).split("\n").filter((l) => l.trim()).length;
    exigir(lineas === 5, `la descripcion de 5 renglones se ve en ${lineas}`);
    const fuentes = await B.page.locator('main img[src*="product-media"]').evaluateAll((l) => l.filter((e) => e.getClientRects().length).map((e) => e.currentSrc || e.src));
    const urls = [...new Set(fuentes.map(originalDe))];
    const colores = await coloresGuardados(B, urls);
    exigir(colores[0] === "morado" && colores[1] === "rojo", `la galeria va ${colores.join(", ")}`);
    return `${lineas} renglones; galeria ${colores.join(", ")}`;
  });

  await paso("Bruno entra a la tienda de Carla y ahi esta", B, async () => {
    await B.ir(`/vendedor/${casual.id}`);
    await tarjeta(B, P.ruta).waitFor();
    await B.revisar("tienda-de-carla");
    await ver(B, "tienda de Carla", "main", 1_800);
  });

  await paso("Sin cuenta, el enlace compartido pide entrar y promete regresar a la publicacion", G, async () => {
    await G.ir(P.ruta);
    const donde = G.ruta;
    exigir(donde === P.ruta || donde.includes(encodeURIComponent(P.ruta)), `el enlace lleva a ${donde}`);
    await G.revisar("enlace-sin-cuenta");
    return donde;
  });

  // ─── La respuesta que se pierde ───────────────────────────────────────────────
  await paso("Carla deja otra a medias, regresa y toca «Empezar de nuevo»", C, async () => {
    await abrirVender(C, "/vender?from=/perfil");
    await C.page.locator("#titulo").fill("Algo que ya no quiero");
    await C.page.locator("#precio").fill("10");
    await C.page.waitForTimeout(1_300);
    await C.page.locator('[data-testid="volver-vender-btn"]').click();
    await C.page.waitForURL((u) => !u.pathname.startsWith("/vender"));
    const donde = C.ruta;
    const otra = await C.ctx.newPage();
    await otra.goto(`${BASE}/vender`);
    await otra.locator("form[data-navigation-ready]").waitFor();
    const enOtraVentana = await otra.locator("#titulo").inputValue();
    await otra.close();
    await abrirVender(C);
    exigir((await C.page.locator("#titulo").inputValue()) === "Algo que ya no quiero", "al regresar no estaba lo escrito");
    exigir(enOtraVentana === "Algo que ya no quiero", `al cerrar y abrir de nuevo el titulo dice «${enOtraVentana}»`);
    await boton(C, "Empezar de nuevo").click();
    await hasta(async () => !(await C.page.locator("#titulo").inputValue()), "«Empezar de nuevo» no vacio el titulo");
    const v = await valores(C);
    exigir(!v.precio && !v.categorias.length, `quedo ${JSON.stringify(v)}`);
    return `«Volver» lleva a ${donde}`;
  });

  await paso("Se pierde la respuesta al publicar: lo dice, y al repetir no sale doble", C, async () => {
    await C.page.locator("#titulo").fill(Q.titulo);
    await C.page.locator("#precio").fill("60");
    await elegirCategoria(C, "postre", "Dulces y Postres");
    const usar = C.page.getByRole("button", { name: /Usar la ubicación de tu última publicación/ });
    if (await usar.count()) await usar.click();
    else await elegirLugar(C);
    await quitarLugar(C).waitFor();
    await subirFotos(C, [lisa("cafe")]);
    let perdidas = 0;
    const alPublicar = (u) => u.pathname === "/vender";
    const perder = async (route) => {
      if (route.request().method() !== "POST" || perdidas) return route.fallback();
      perdidas += 1;
      await route.fetch({ maxRedirects: 0 }).catch(() => {});
      return route.abort("connectionreset");
    };
    await C.ctx.route(alPublicar, perder);
    await PUBLICAR(C).click();
    await hasta(() => alertaDe(C), "se perdio la respuesta y no dijo nada", 70_000);
    const aviso = await alertaDe(C);
    await C.ctx.unroute(alPublicar, perder);
    await C.revisar("publicar-sin-respuesta");
    const trasElCorte = filaDe(casual, Q.titulo).length;
    Q.ruta = await publicarYa(C);
    const lista = filaDe(casual, Q.titulo);
    exigir(lista.length === 1, `hay ${lista.length} iguales`);
    Object.assign(Q, { id: lista[0].id, slug: lista[0].slug });
    exigir(/confirmar/.test(aviso), `dijo «${aviso}»`);
    await cerrarHoja(C);
    return `«${aviso}»; tras el corte habia ${trasElCorte} guardada`;
  });

  if (MOTOR === "chrome") {
    const V = { titulo: `Gelatina que baila ${SUF}` };
    await paso("Un video de mas de diez segundos se rechaza diciendo el tope", C, async () => {
      await abrirVender(C);
      const desde = C.avisos.length;
      await C.page.locator('form input[type="file"]').setInputFiles([await grabar(C, 12)]);
      const dijo = await hasta(async () => C.avisos.slice(desde).join(" | ") || (await alertaDe(C)), "un video de 12 segundos no dijo nada en un minuto", 60_000).finally(() => cerrarRecortador(C));
      exigir(/10 segundos/.test(dijo) && !(await miniaturas(C).count()), `dijo «${dijo}» y quedaron ${await miniaturas(C).count()} puestos`);
      return dijo;
    });

    await paso("Carla publica con un video corto de portada, y Bruno lo ve", C, async () => {
      await abrirVender(C);
      await C.page.locator("#titulo").fill(V.titulo);
      await C.page.locator("#precio").fill("35");
      await elegirCategoria(C, "postre", "Dulces y Postres");
      await elegirLugar(C);
      const inicio = Date.now();
      const corto = await grabar(C, 4);
      await subirFotos(C, [guardar(corto.name, corto.buffer), lisa("rosa")]);
      const segundos = ((Date.now() - inicio) / 1000).toFixed(1);
      await C.revisar("publicar-con-video");
      V.ruta = await publicarYa(C);
      const [fila] = filaDe(casual, V.titulo);
      Object.assign(V, { id: fila.id });
      await cerrarHoja(C);
      await C.revisar("ficha-con-video");
      const guardados = fila.galeria_imagenes.map((u) => rutaEnAlmacen(u).split(".").at(-1));
      const portada = enAlmacen(casual).filter((n) => n.endsWith("_thumb.jpg")).length;
      const sale = await saleEn(B, "/buscar?q=gelatina%20que%20baila", V.ruta);
      const color = sale ? await colorEn(B, tarjeta(B, V.ruta).locator("img").first(), 0.5, 0.2) : "no sale";
      await B.revisar("busqueda-con-video", { completa: false });
      await B.ir(V.ruta);
      const video = await hasta(() => B.page.evaluate(() => {
        const v = [...document.querySelectorAll("main video")].find((e) => e.getClientRects().length);
        return v && v.readyState >= 1 ? `${v.videoWidth}x${v.videoHeight}, ${v.duration.toFixed(1)} s` : v?.error ? `error ${v.error.code}` : "";
      }), "el video de la ficha no cargo", 15_000);
      await B.revisar("ficha-con-video-comprador");
      exigir(guardados.join() === "mp4,jpg" && portada === 1 && color === "verde", `guardo ${guardados.join(", ")}; portadas ${portada}; la tarjeta de Bruno se ve ${color}`);
      return `${segundos} s con el recorte; en la ficha ${video}`;
    });
    if (V.id) psql(`update public.products_services set estatus = 'eliminado' where id = ${lit(V.id)};`);
  }
  asegurar(Q, casual, { categoria: "postres", precio: 60 });

  // ─── Servicio con citas ───────────────────────────────────────────────────────
  await paso("Nadia publica un servicio con dias, horario y citas, sin foto", N, async () => {
    await abrirVender(N);
    await N.page.locator("label", { hasText: "Servicio local" }).click();
    await N.page.locator("#titulo").fill(S.titulo);
    await N.page.locator("#precio").fill("350");
    await N.page.locator("#unidad_precio").selectOption("hora");
    await N.page.getByRole("switch", { name: "Permitir agendar citas" }).click();
    for (const dia of [/^s[aá]bado$/i, /^domingo$/i]) await N.page.getByRole("button", { name: dia }).click();
    await N.page.locator("#appointment_start_time").selectOption("09:00");
    await N.page.locator("#appointment_end_time").selectOption("18:00");
    await N.page.locator("#appointment_duration_minutes").selectOption("60");
    await N.page.locator("#descripcion").fill("Voy a tu casa.\nLlevo todo.");
    await elegirCategoria(N, "belleza", "Belleza y Cuidado Personal");
    await N.page.locator("#tipo_entrega").selectOption("domicilio_cliente");
    await elegirLugar(N);
    await N.revisar("publicar-servicio");
    await ver(N, "publicar servicio", "form", 3_500);
    S.ruta = await publicarYa(N, { sinFoto: true });
    const [fila] = filaDe(negocio, S.titulo);
    Object.assign(S, { id: fila.id, slug: fila.slug });
    await cerrarHoja(N);
    const texto = await N.textoVisible("main");
    exigir(/Atiende de lunes a viernes, de 9 a 18 h/.test(texto) && /\$350 por hora/.test(texto), `la ficha dice: ${texto.slice(0, 700)}`);
    await N.revisar("ficha-servicio-propia");
    return `${S.ruta}; dias ${JSON.stringify(fila.appointment_days)}`;
  });
  asegurar(S, negocio, {
    categoria: "servicios-belleza", tipo: "servicio", precio: 350,
    extra: { allow_appointments: "true", appointment_start_time: "'09:00'", appointment_end_time: "'18:00'", appointment_duration_minutes: "60" },
  });

  await paso("Una jornada en la que no cabe ni una cita se avisa antes de publicar", N, async () => {
    await N.ir(`/vender/${S.id}/editar`);
    await N.page.locator("#appointment_start_time").selectOption("09:00");
    await N.page.locator("#appointment_end_time").selectOption("09:30");
    await GUARDAR(N).click();
    await hasta(() => alertaDe(N), "no aviso");
    const aviso = await alertaDe(N);
    exigir(/no alcanza/.test(aviso), aviso);
    return aviso;
  });

  await paso("Bruno y Carla quieren la misma hora: Bruno la aparta y a Carla se le dice", B, async () => {
    await B.ir(S.ruta);
    const deBruno = await abrirAgenda(B);
    await B.revisar("agenda");
    await ver(B, "agenda", '[role="dialog"]', 2_500);
    await elegirDia(deBruno, proximoLunes);
    await C.ir(S.ruta);
    const deCarla = await abrirAgenda(C);
    await elegirDia(deCarla, proximoLunes);
    await hora(deCarla, 10).click();
    await hora(deBruno, 10).click();
    await deBruno.getByPlaceholder("Notas para el prestador del servicio...").fill("Traigo el cabello largo 💇‍♀️");
    await boton(B, "Confirmar y Agendar").dblclick();
    await B.page.getByText("¡Cita agendada!").first().waitFor();
    await boton(C, "Confirmar y Agendar").click();
    const aviso = limpio(await deCarla.getByRole("alert").first().innerText());
    exigir(/acaba de ocuparse/.test(aviso), `a Carla le dijo «${aviso}»`);
    await hora(deCarla, 11).click();
    await boton(C, "Confirmar y Agendar").click();
    await C.page.getByText("¡Cita agendada!").first().waitFor();
    const citas = citasDe(S.id);
    exigir(citas.length === 2 && citas.every((c) => c.status === "confirmed"), JSON.stringify(citas));
    return `${aviso} ${citas.map((c) => `${c.appointment_date} ${c.appointment_start}`).join(" y ")}`;
  });

  await paso("Nadia recorta el horario con citas ya hechas: dice cuantas quedan fuera y no las borra", N, async () => {
    const cuantas = citasDe(S.id).length;
    falta(cuantas);
    const dice = async (patron) => limpio(await N.page.getByText(patron).first().innerText({ timeout: 2_500 }).catch(() => ""));
    await N.ir(`/vender/${S.id}/editar`);
    await N.page.locator("#appointment_start_time").selectOption("14:00");
    const porHora = await dice(/fuera de ese horario/);
    await N.page.getByRole("button", { name: /^lunes$/i }).click();
    const porDia = await dice(/por venir en lunes/);
    await N.page.getByRole("switch", { name: "Permitir agendar citas" }).click();
    const sinCitas = await dice(/Tienes \d+ citas? por venir\./);
    await N.page.getByRole("switch", { name: "Permitir agendar citas" }).click();
    await N.revisar("recortar-horario");
    await guardarYa(N);
    const texto = await N.textoVisible("main");
    exigir(citasDe(S.id).filter((c) => c.status === "confirmed").length === cuantas, `cambio las citas: ${JSON.stringify(citasDe(S.id))}`);
    exigir(/Atiende de martes a viernes, de 14 a 18 h/.test(texto), `la ficha dice: ${texto.slice(0, 700)}`);
    exigir(porDia.includes(`Tienes ${cuantas} cita`), `al apagar el lunes dijo «${porDia}»`);
    exigir(porHora && sinCitas, `con ${cuantas} citas a las 10 y a las 11: al empezar a las 14 dijo «${porHora}»; al dejar de dar citas dijo «${sinCitas}» (solo avisa al apagar el dia: «${porDia}»)`);
    return `«${porHora}» «${porDia}» «${sinCitas}»`;
  });

  await paso("Nadia publica un cuarto en renta por mes, con la ubicacion de antes y una foto vertical", N, async () => {
    await abrirVender(N, "/vender?from=%2Fseller");
    await N.page.locator("label", { hasText: "Renta o inmueble" }).click();
    await N.revisar("publicar-renta");
    await ver(N, "publicar renta", "form", 3_500);
    await boton(N, "Inmuebles es la principal").waitFor();
    await N.page.locator("#titulo").fill(R.titulo);
    await N.page.locator("#precio").fill("4500");
    await N.page.locator("#unidad_precio").selectOption("mes");
    await N.page.locator("#descripcion").fill("Incluye agua, luz e internet.\nDepósito de un mes.");
    await N.page.getByRole("button", { name: /Usar la ubicación de tu última publicación/ }).click();
    const nota = limpio(await N.page.getByText(/Pusimos la ubicación/).innerText());
    await subirFotos(N, [await fotoVertical(N)]);
    R.ruta = await publicarYa(N);
    const [fila] = filaDe(negocio, R.titulo);
    Object.assign(R, { id: fila.id, slug: fila.slug });
    await cerrarHoja(N);
    const arriba = await colorDeUrl(N, fila.imagen_principal, 0.5, 0.2);
    const abajo = await colorDeUrl(N, fila.imagen_principal, 0.5, 0.8);
    exigir(arriba === "verde" && abajo === "blanco", `la foto vertical quedo ${arriba} arriba y ${abajo} abajo`);
    const texto = await N.textoVisible("main");
    exigir(/\$4,500 por mes/.test(texto) && R.ruta.startsWith("/inmuebles/"), `${R.ruta}: ${texto.slice(0, 500)}`);
    await N.revisar("ficha-renta-propia");
    return `${R.ruta}; ${nota}`;
  });
  asegurar(R, negocio, { categoria: "inmuebles", tipo: "servicio", precio: 4500 });

  await paso("Bruno ve el cuarto con su precio por mes en la busqueda y en la ficha", B, async () => {
    exigir(await saleEn(B, "/buscar?q=cuarto%20amueblado", R.ruta), "no sale en la busqueda");
    const texto = limpio(await tarjeta(B, R.ruta).innerText());
    await B.ir(R.ruta);
    await B.revisar("ficha-renta-comprador");
    await ver(B, "ficha de la renta", "main", 2_800);
    exigir(/\$4,500\/mes/.test(texto), `la tarjeta dice «${texto}»`);
    return texto;
  });

  await paso("En la tienda, una publicacion sin foto dice que es", B, async () => {
    await B.ir(`/vendedor/${negocio.id}`);
    const casilla = tarjeta(B, S.ruta);
    await casilla.waitFor();
    const seLee = await loQueSeLee(casilla);
    const conFoto = await loQueSeLee(tarjeta(B, R.ruta));
    await B.revisar("tienda-con-una-sin-foto");
    exigir(/Corte y peinado/.test(seLee), `en la casilla sin foto solo se ve «${seLee}» y en la que si tiene, «${conFoto}»`);
  });

  // ─── 3. Editar ────────────────────────────────────────────────────────────────
  await paso("Al editar, todo llega como se publico, y guardar sin cambios no cambia nada", C, async () => {
    const antes = porId(P.id);
    await C.ir(P.ruta);
    await opcion(C, "Editar publicación");
    await C.page.waitForURL((u) => u.pathname.endsWith("/editar"));
    await C.quieta();
    await C.revisar("editar");
    await ver(C, "editar", "form", 4_500);
    const v = await valores(C);
    const fotos = await miniaturas(C).count();
    if (!P.sembrada) {
      const mal = Object.entries({ titulo: P.titulo, precio: "120.5", unidad_precio: "pieza", estado: "nuevo", color: "Amarillo", negociable: "true" }).filter(([k, x]) => String(v[k]) !== x);
      exigir(!mal.length && fotos === 9 && v.categorias.length === 2, `llego distinto: ${JSON.stringify(mal)}, ${fotos} fotos, ${v.categorias.join(", ")}`);
    }
    await guardarYa(C);
    const despues = porId(P.id);
    const cambio = Object.keys(antes).filter((k) => !/updated|embedding|search|tsv/.test(k) && JSON.stringify(antes[k]) !== JSON.stringify(despues[k]));
    exigir(!cambio.length, `guardar sin tocar nada cambio ${cambio.map((k) => `${k}: ${JSON.stringify(antes[k])} → ${JSON.stringify(despues[k])}`).join("; ").slice(0, 600)}`);
    return `entrega al abrir: «${v.tipo_entrega}»; ${fotos} fotos`;
  });

  await paso("Carla cambia los campos, la portada y la categoria principal", C, async () => {
    P.vieja = P.ruta;
    await C.ir(`/vender/${P.id}/editar`);
    await C.page.locator("#titulo").fill(P.nuevo);
    await C.page.locator("#precio").fill("180");
    await C.page.locator("#unidad_precio").selectOption("");
    const negociable = C.page.getByRole("switch", { name: "Precio negociable" });
    if ((await negociable.getAttribute("aria-checked")) === "true") await negociable.click();
    await C.page.locator("#descripcion").fill("Ahora para doce personas.\n¡Avísame un día antes!");
    await C.page.locator("#estado").selectOption("como_nuevo");
    await C.page.locator("#color").fill("");
    await C.page.locator("#tipo_entrega").selectOption("recoger_local");
    await elegirCategoria(C, "regalo", "Regalos y Detalles");
    await boton(C, "Marcar Regalos y Detalles como principal").click();
    if (await boton(C, "Quitar Dulces y Postres").count()) await boton(C, "Quitar Dulces y Postres").click();
    const antes = porId(P.id);
    if (!P.sembrada) {
      await miniaturas(C).nth(0).locator("button").click();
      await hasta(async () => (await miniaturas(C).count()) === 8, "la X no quito la portada");
    }
    await subirFotos(C, [lisa("turquesa")]);
    const ahi = await fotosPuestas(C);
    P.ruta = await guardarYa(C, { doble: true });
    const fila = porId(P.id);
    const texto = await C.textoVisible("main");
    await C.revisar("ficha-editada");
    exigir(P.ruta === `/regalos/${P.slug}`, `la direccion nueva es ${P.ruta}`);
    exigir(fila.titulo === P.nuevo && Number(fila.precio) === 180 && !fila.precio_negociable && fila.estado === "como_nuevo" && !fila.color && fila.tipo_entrega === "recoger_local", JSON.stringify(fila).slice(0, 700));
    exigir(texto.includes(P.nuevo) && texto.includes("$180") && !texto.includes("por pieza") && !texto.includes("Amarillo"), `la ficha dice: ${texto.slice(0, 600)}`);
    const guardadas = await coloresGuardados(C, fila.galeria_imagenes);
    exigir(guardadas.join() === ahi.join() && guardadas.at(-1) === "turquesa", `en pantalla ${ahi.join(", ")}; guardadas ${guardadas.join(", ")}`);
    const sobra = enAlmacen(casual).filter((n) => antes.galeria_imagenes.map(rutaEnAlmacen).includes(n) && !fila.galeria_imagenes.map(rutaEnAlmacen).includes(n));
    if (sobra.length) ojo(`la foto quitada sigue en el almacen: ${sobra.length}`);
    return `${P.vieja} → ${P.ruta}; ${JSON.stringify(categoriasDe(P.id))}; fotos ${guardadas.join(", ")}`;
  });

  await paso("Tras cambiar de categoria, el enlace que Bruno ya tenia sigue abriendo", B, async () => {
    falta(P.vieja, P.vieja !== P.ruta);
    await B.ir(P.vieja);
    const texto = await B.textoVisible("main");
    exigir(texto.includes(P.nuevo), `el enlace viejo ${P.vieja} acaba en ${B.ruta} y dice: ${texto.slice(0, 300)}`);
    const sale = await saleEn(B, "/buscar?category=regalos", P.ruta, true, 12_000);
    const enLaVieja = (await saleEn(B, "/buscar?category=postres", P.ruta, false, 12_000));
    exigir(sale && enLaVieja, `en regalos sale: ${sale}; ya no sale en postres: ${enLaVieja}`);
    return `abre en ${B.ruta}`;
  });

  await paso("Carla edita, sale sin guardar y se le avisa que pierde los cambios", C, async () => {
    await C.ir(P.ruta);
    await C.ir(`/vender/${P.id}/editar`);
    const larga = "Una descripción larga que me tomó diez minutos escribir con el dedo.";
    await C.page.locator("#descripcion").fill(larga);
    await C.page.waitForTimeout(1_300);
    const antes = C.preguntas.length;
    await C.page.locator('[data-testid="volver-vender-btn"]').click();
    await C.page.waitForTimeout(2_000);
    const pregunto = C.preguntas.length > antes || (await C.page.getByRole("dialog").count()) > 0;
    const donde = C.ruta;
    await C.ir(`/vender/${P.id}/editar`);
    const quedo = await C.page.locator("#descripcion").inputValue();
    exigir(pregunto || quedo === larga, `«Volver» la llevo a ${donde.replace(/[0-9a-f-]{36}/, "<id>")} sin preguntar, y al reabrir la descripcion es «${quedo.slice(0, 60)}»`);
  });

  await paso("Se va la conexion a media edicion y regresa sola: lo escrito sigue y se guarda", C, async () => {
    const ruta = `/vender/${P.id}/editar`;
    await C.ir(ruta);
    await C.page.locator("#precio").fill("195");
    const tapa = C.page.locator('[role="status"], h1, h2').filter({ hasText: /(Sin|Sigues sin) conexión/ }).first();
    await C.ctx.setOffline(true);
    await tapa.waitFor({ timeout: 8_000 });
    await C.revisar("sin-conexion");
    await C.ctx.setOffline(false);
    await tapa.waitFor({ state: "detached", timeout: 8_000 });
    const sigue = await C.page.locator("#precio").inputValue();
    exigir(sigue === "195", `al volver la conexion el precio dice «${sigue}»`);
    let cortes = 0;
    const alGuardar = (u) => u.pathname === ruta;
    const cortar = (route) => {
      if (route.request().method() !== "POST" || cortes) return route.fallback();
      cortes += 1;
      return route.abort("connectionreset");
    };
    await C.ctx.route(alGuardar, cortar);
    await GUARDAR(C).click();
    const aviso = await hasta(() => alertaDe(C), "se corto al guardar y no dijo nada", 70_000).finally(() => C.ctx.unroute(alGuardar, cortar));
    await guardarYa(C);
    exigir(Number(porId(P.id).precio) === 195, `precio ${porId(P.id).precio}`);
    return `«${aviso}»`;
  });

  await paso("Editando sin conexion toca «Reintentar», lo unico que hay: lo escrito sigue ahi", C, async () => {
    const ruta = `/vender/${P.id}/editar`;
    await C.ir(ruta);
    const larga = "Una descripción nueva que me tomó diez minutos escribir con el dedo.";
    await C.page.locator("#descripcion").fill(larga);
    const sigue = await tocarReintentar(C);
    if (!sigue) await C.ir(ruta);
    const quedo = await C.page.locator("#descripcion").inputValue();
    exigir(quedo === larga, `«Reintentar» recargo la pagina y la descripcion volvio a «${quedo.slice(0, 50)}»`);
  });

  await paso("Publicando sin conexion toca «Reintentar»: siguen sus fotos, su ubicacion y lo escrito", C, async () => {
    await abrirVender(C);
    const deNuevo = boton(C, "Empezar de nuevo");
    if (await deNuevo.count()) await deNuevo.click();
    await C.page.locator("#titulo").fill("Flan napolitano");
    await C.page.locator("#precio").fill("90");
    await elegirCategoria(C, "postre", "Dulces y Postres");
    await elegirLugar(C);
    await C.page.locator("#estado").selectOption("nuevo");
    await subirFotos(C, [lisa("cafe"), lisa("amarillo")]);
    await C.page.waitForTimeout(1_300);
    const sigue = await tocarReintentar(C);
    if (!sigue) await abrirVender(C);
    const v = await valores(C);
    const fotos = await miniaturas(C).count();
    const perdido = [v.titulo !== "Flan napolitano" && "el titulo", fotos !== 2 && `las fotos (quedan ${fotos} de 2)`, !v.lat && "la ubicacion", v.estado !== "nuevo" && "el estado"].filter(Boolean);
    if (await deNuevo.count()) await deNuevo.click();
    exigir(!perdido.length, `«Reintentar» recargo la pagina y se perdio: ${perdido.join(", ")}`);
  });

  const X = await telefono("Carla en otro telefono");
  await paso("Carla edita en dos telefonos: guardar en uno no borra lo que guardo en el otro", X, async () => {
    await X.ir(`/login?next=${encodeURIComponent(`/vender/${P.id}/editar`)}`);
    await X.entrar(casual);
    await X.page.locator("#precio").waitFor();
    await C.ir(`/vender/${P.id}/editar`);
    const nueva = "Cambio hecho en el primer teléfono.";
    await C.page.locator("#descripcion").fill(nueva);
    await guardarYa(C);
    const precioAntes = Number(porId(P.id).precio);
    await X.page.locator("#precio").fill("210");
    await GUARDAR(X).click();
    const aviso = await hasta(() => alertaDe(X), () => `en el segundo no aviso nada; quedo ${JSON.stringify({ precio: porId(P.id).precio, descripcion: porId(P.id).descripcion.slice(0, 60) })}`, 40_000);
    const trasAviso = porId(P.id);
    exigir(aviso.includes("Esta publicación cambió después de que abriste este formulario"), `el segundo dijo «${aviso}»`);
    exigir(trasAviso.descripcion === nueva && Number(trasAviso.precio) === precioAntes, `aviso, pero ya habia guardado: precio ${trasAviso.precio} y descripcion «${trasAviso.descripcion.slice(0, 60)}»`);
    await X.revisar("editar-cambio-en-otro-telefono", { completa: false });
    await boton(X, "Actualizar").click();
    await hasta(async () => (await X.page.locator("#descripcion").inputValue({ timeout: 1_000 }).catch(() => "")) === nueva, "tras «Actualizar» no se ve lo que guardo el otro telefono", 30_000);
    // Al editar, el formulario no lleva data-navigation-ready: solo al publicar.
    await X.quieta();
    await X.page.locator("#precio").fill("210");
    await guardarYa(X);
    const fila = porId(P.id);
    exigir(Number(fila.precio) === 210 && fila.descripcion === nueva, `en el segundo solo cambio el precio (${fila.precio}) y la descripcion volvio a «${fila.descripcion.slice(0, 60)}» sin decirlo`);
    return aviso;
  });

  await paso("Se le cierra la sesion mientras escribe: al publicar se le dice y no pierde lo escrito", X, async () => {
    await abrirVender(X);
    await X.page.locator("#titulo").fill("Flan de coco");
    await X.page.locator("#precio").fill("95");
    await elegirCategoria(X, "postre", "Dulces y Postres");
    await elegirLugar(X);
    await subirFotos(X, [lisa("celeste")]);
    await X.page.waitForTimeout(1_300);
    await X.ctx.clearCookies();
    await PUBLICAR(X).click();
    await hasta(async () => (await alertaDe(X)) || X.ruta.startsWith("/login"), "no dijo nada en un minuto", 60_000);
    const aviso = await alertaDe(X);
    const donde = X.ruta;
    await X.revisar("publicar-sin-sesion", { completa: false });
    await X.ir("/login?next=%2Fvender");
    if (X.ruta.startsWith("/login")) await X.entrar(casual);
    await X.page.locator("form[data-navigation-ready]").waitFor();
    const quedo = await X.page.locator("#titulo").inputValue();
    if (await boton(X, "Empezar de nuevo").count()) await boton(X, "Empezar de nuevo").click();
    exigir(quedo === "Flan de coco", `al volver a entrar el titulo dice «${quedo}»`);
    exigir(donde.startsWith("/login") || /sesión|entrar|inicia/i.test(aviso), `con la sesion cerrada solo dice «${aviso}» y se queda en ${donde}`);
    return `«${aviso}» en ${donde}`;
  });
  await X.cerrar();

  await paso("Quitar la ubicacion al editar avisa que deja de salir cerca de la gente", C, async () => {
    await C.ir(`/vender/${P.id}/editar`);
    await quitarLugar(C).click();
    await C.page.waitForTimeout(500);
    const cerca = await C.page.locator("form").innerText();
    const avisa = /(no (saldrá|aparecerá|podrán)|dej(a|ará) de (salir|aparecer|verse)|sin ubicación)/i.exec(cerca)?.[0];
    await GUARDAR(C).click();
    await C.page.waitForTimeout(3_500);
    const guardo = C.ruta.includes("from=publication");
    const fila = porId(P.id);
    const enInicio = await saleEn(B, "/", P.ruta, true, 8_000);
    const enBusqueda = await saleEn(B, "/buscar?q=pay%20de%20limon", P.ruta, true, 8_000);
    // Se vuelve a poner para lo que sigue.
    await C.ir(`/vender/${P.id}/editar`);
    if (!(await quitarLugar(C).count())) await elegirLugar(C);
    await guardarYa(C);
    exigir(avisa || !guardo || fila.ubicacion_geo, `se guardo sin ubicacion y sin decir nada; despues sale en el inicio: ${enInicio}, en la busqueda: ${enBusqueda}`);
    return `aviso: ${avisa}; guardo: ${guardo}; inicio ${enInicio}; busqueda ${enBusqueda}`;
  });

  // ─── 4. Manejar ───────────────────────────────────────────────────────────────
  await paso("Carla oculta una publicacion: ella lo ve dicho y Bruno deja de verla", C, async () => {
    await C.ir(Q.ruta);
    await opcion(C, "Ocultar publicación");
    await C.page.getByText(/Listado pausado/).filter({ visible: true }).first().waitFor();
    await C.revisar("ficha-pausada");
    exigir(porId(Q.id).estatus === "pausado", porId(Q.id).estatus);
    const fuera = await saleEn(B, "/buscar?q=galletas%20de%20nuez", Q.ruta, false);
    await B.ir(Q.ruta);
    const ve = await B.textoVisible("body");
    await B.revisar("ficha-pausada-para-otro");
    exigir(fuera && !ve.includes("Me interesa") && !ve.includes("Quiero comprarlo"), `sigue en la busqueda: ${!fuera}; Bruno lee: ${ve.slice(0, 400)}`);
    return `Bruno lee: ${ve.slice(0, 220)}`;
  });

  await paso("Carla la vuelve a mostrar y Bruno la encuentra otra vez", C, async () => {
    await C.ir(Q.ruta);
    await opcion(C, "Mostrar publicación");
    await hasta(async () => porId(Q.id).estatus === "disponible", "sigue pausada");
    await hasta(async () => !(await C.page.getByText(/Listado pausado/).filter({ visible: true }).count()), "la ficha sigue diciendo que esta pausada");
    exigir(await saleEn(B, "/buscar?q=galletas%20de%20nuez", Q.ruta), "Bruno no la encuentra");
  });

  await paso("«Mis publicaciones»: la marca agotada, lo dice, y vuelve a venderla", C, async () => {
    await C.ir("/seller/listings");
    await C.revisar("mis-publicaciones");
    await ver(C, "mis publicaciones", "main", 2_500);
    const renglon = C.page.locator("div").filter({ has: C.page.locator(`a[href="${Q.ruta}"]`) }).filter({ has: C.page.getByRole("button", { name: "Eliminar publicación" }) }).last();
    await renglon.getByRole("button", { name: "Marcar agotada" }).click();
    const aviso = await C.aviso(/Agotada/);
    await renglon.getByRole("button", { name: "Volver a vender" }).waitFor();
    const letrero = await hasta(async () => (await renglon.getByText("Agotada", { exact: true }).count()) > 0, "x", 6_000).then(() => true, () => false);
    exigir(porId(Q.id).estatus === "agotado", porId(Q.id).estatus);
    const fuera = await saleEn(B, "/buscar?q=galletas%20de%20nuez", Q.ruta, false);
    await renglon.getByRole("button", { name: "Volver a vender" }).click();
    await hasta(async () => porId(Q.id).estatus === "disponible", "no volvio a estar disponible");
    exigir(fuera, "agotada, sigue saliendo en la busqueda");
    exigir(letrero, "se marco agotada y el letrero «Agotada» no aparece sin recargar");
    return aviso;
  });

  await paso("Ocultar desde «Mis publicaciones» con dos toques seguidos deja un estado claro", C, async () => {
    await C.ir("/seller/listings");
    const renglon = C.page.locator("div").filter({ has: C.page.locator(`a[href="${Q.ruta}"]`) }).filter({ has: C.page.getByRole("button", { name: "Eliminar publicación" }) }).last();
    await renglon.getByRole("button", { name: "Ocultar publicación" }).dblclick();
    await C.page.waitForTimeout(3_000);
    const real = porId(Q.id).estatus;
    const dice = (await renglon.getByRole("button", { name: "Mostrar publicación" }).count()) ? "pausado" : "disponible";
    const letrero = await renglon.getByText("En pausa", { exact: true }).count();
    psql(`update public.products_services set estatus = 'disponible' where id = ${lit(Q.id)};`);
    exigir(real === dice && Boolean(letrero) === (real === "pausado"), `en la base ${real}, el ojo dice ${dice}, letrero «En pausa»: ${letrero}`);
    return `quedo ${real}`;
  });

  await paso("El panel de Carla: resumen, siguiente paso y compartir la tienda", C, async () => {
    await C.ir("/perfil");
    await C.page.getByRole("link", { name: "Mi tienda" }).first().click();
    await C.page.waitForURL((u) => u.pathname === "/seller");
    await C.quieta();
    await C.revisar("panel");
    await ver(C, "panel de Carla", "main", 2_600);
    const titulo = await C.page.title();
    await boton(C, "Compartir tienda").click();
    const aviso = await C.aviso(/tienda/, 8_000).catch(() => "sin aviso");
    if (MOTOR === "chrome") {
      const copiado = await C.page.evaluate(() => navigator.clipboard.readText());
      exigir(copiado.endsWith(`/vendedor/${casual.id}`), `copio ${copiado.replace(casual.id, "<id>")}`);
      await B.ir(new URL(copiado).pathname);
    } else await B.ir(`/vendedor/${casual.id}`); // con cuenta: a quien no la tiene, la tienda le pide entrar
    await tarjeta(B, P.ruta).waitFor();
    await B.revisar("tienda-con-cuenta");
    exigir(!/dashboard/i.test(titulo), `la pestana se titula «${titulo}»; al compartir: ${aviso}`);
    return `${titulo}; ${aviso}`;
  });

  await paso("El menu de la tienda lleva a cada pantalla y ninguna esta rota", N, async () => {
    await N.ir("/seller");
    await N.revisar("panel-negocio");
    await ver(N, "panel de Nadia", "main", 2_600);
    await N.tocarHasta(boton(N, "Abrir menú de tienda"), N.page.getByRole("link", { name: "Estadísticas" }).last());
    await N.revisar("menu-de-tienda");
    await N.page.keyboard.press("Escape");
    const dichos = [];
    for (const ruta of ["/seller/ventas", "/seller/reviews", "/seller/analytics", "/seller/lealtad", "/seller/verificacion", "/citas"]) {
      await N.ir(ruta);
      await N.revisar(`panel${ruta.replace(/\//g, "-")}`);
      await ver(N, ruta, "main", 1_300);
      dichos.push(`${ruta}: ${await titular(N)}`);
    }
    return dichos.join("; ");
  });

  await paso("El QR de una publicacion lleva a ella, y cambia segun donde se ponga", C, async () => {
    await C.ir(P.ruta);
    await opcion(C, "Enlace y QR");
    const hoja = C.page.getByRole("dialog", { name: "Enlace y QR" });
    await hoja.waitFor();
    const leer = async (canal) => {
      await hoja.getByRole("button", { name: canal, exact: true }).click();
      const imagen = hoja.getByAltText("Código QR de tu publicación");
      await imagen.waitFor();
      await C.page.waitForTimeout(400);
      const archivo = path.join(SALIDA, `qr-${canal}.png`);
      await imagen.screenshot({ path: archivo, style: "[data-sonner-toaster] { visibility: hidden !important }" });
      return leerQr(archivo);
    };
    const impreso = await leer("Impreso");
    const whatsapp = await leer("WhatsApp");
    await C.revisar("enlace-y-qr");
    const escrito = limpio(await hoja.getByText(/^https?:/).innerText());
    exigir(impreso.startsWith(`${BASE}${P.ruta}?`) && whatsapp === escrito && impreso !== whatsapp, `impreso ${impreso}; whatsapp ${whatsapp}; escrito ${escrito}`);
    await cerrarHoja(C);
    return whatsapp;
  });

  await paso("Eliminar pregunta; «Cancelar» la deja y confirmar la quita para todos", C, async () => {
    const fotos = (porId(Q.id).galeria_imagenes ?? []).map(rutaEnAlmacen);
    await C.ir("/seller/listings");
    const renglon = C.page.locator("div").filter({ has: C.page.locator(`a[href="${Q.ruta}"]`) }).filter({ has: C.page.getByRole("button", { name: "Eliminar publicación" }) }).last();
    const pregunta = C.page.getByRole("dialog", { name: "¿Eliminar esta publicación?" });
    await C.tocarHasta(renglon.getByRole("button", { name: "Eliminar publicación" }), pregunta);
    await C.revisar("eliminar");
    await pregunta.getByRole("button", { name: "Cancelar" }).click();
    await pregunta.waitFor({ state: "hidden" });
    exigir(porId(Q.id)?.estatus === "disponible", "con «Cancelar» cambio algo");
    await renglon.getByRole("button", { name: "Eliminar publicación" }).click();
    await pregunta.getByRole("button", { name: "Eliminar publicación" }).dblclick();
    await C.page.waitForURL((u) => u.pathname !== "/seller/listings", { timeout: 25_000 }).catch(() => {});
    await C.quieta();
    const donde = C.ruta;
    const fila = porId(Q.id);
    exigir(!fila || fila.estatus === "eliminado", `sigue ${fila?.estatus}`);
    const quedan = enAlmacen(casual).filter((n) => fotos.includes(n)).length;
    if (quedan) ojo(`eliminada, y quedan ${quedan} fotos suyas en el almacen`);
    await B.ir(Q.ruta);
    const ve = await B.textoVisible("body");
    await B.revisar("ficha-eliminada");
    return `acaba en ${donde}; Bruno lee: ${ve.slice(0, 200)}`;
  });

  await paso("Con todo en pausa, el panel lo dice y lleva a sus publicaciones", C, async () => {
    psql(`update public.products_services set estatus = 'pausado' where id = ${lit(P.id)};`);
    await C.ir("/seller");
    await C.page.getByText("Ninguna de tus publicaciones está activa").waitFor();
    await C.page.getByRole("link", { name: "Ver mis publicaciones" }).click();
    await C.page.waitForURL((u) => u.pathname === "/seller/listings");
    await C.page.getByRole("button", { name: "Mostrar publicación" }).first().click();
    await hasta(async () => porId(P.id).estatus === "disponible", "no se reactivo");
  });

  // ─── 5. Cupones y lealtad ─────────────────────────────────────────────────────
  await paso("Nadia crea un cupon: pasarse de 100 % y repetir el codigo se avisan", N, async () => {
    await N.ir("/seller/cupones");
    await N.revisar("cupones-vacio");
    await N.page.getByRole("link", { name: /^Crear/ }).first().click();
    await N.page.waitForURL((u) => u.pathname === "/seller/cupones/nuevo");
    const crear = async (codigo, valor, fecha, usos) => {
      await N.page.locator("#codigo").fill(codigo);
      await N.page.locator("#valor").fill(valor);
      if (usos) await N.page.locator("#usos_maximos").fill(usos);
      if (fecha) await N.page.locator("#fecha_expiracion").fill(fecha);
      await boton(N, "Crear cupón").click();
      await N.page.waitForTimeout(2_500);
      await N.quieta();
      return N.textoVisible("main");
    };
    const pasado = await crear("verano15", "150");
    await N.revisar("cupon-error");
    exigir(/100/.test(pasado) && N.ruta === "/seller/cupones/nuevo", `con 150 % dice: ${pasado.slice(0, 300)}`);
    await crear("verano15", "15", fechaPuebla(10), "5");
    exigir(N.ruta === "/seller/cupones", `tras crearlo quedo en ${N.ruta}: ${(await N.textoVisible("main")).slice(0, 300)}`);
    await N.ir("/seller/cupones/nuevo");
    const repetido = await crear("VERANO15", "10");
    exigir(/ya existe/i.test(repetido), `repetido dice: ${repetido.slice(0, 300)}`);
    await N.ir("/seller/cupones/nuevo");
    await crear("AYER10", "10", fechaPuebla(-1));
    const vencido = `con fecha de ayer queda en ${N.ruta}`;
    await N.ir("/seller/cupones");
    await N.revisar("cupones");
    await ver(N, "cupones", "main", 1_600);
    return `${vencido}; ${JSON.stringify(filas(`select codigo, valor, fecha_expiracion, activo from public.coupons where vendedor_id = ${lit(negocio.id)}`))}`;
  });

  const cuponDe = (codigo) => una(`select id, activo from public.coupons where vendedor_id = ${lit(negocio.id)} and codigo = ${lit(codigo)}`);
  await paso("Bruno ve el cupon vigente en la publicacion, y no el vencido", B, async () => {
    falta(cuponDe("VERANO15"));
    await B.ir(R.ruta);
    const chip = B.page.getByRole("button", { name: /VERANO15/ }).first();
    await chip.click();
    await B.page.getByRole("dialog", { name: "Cupones disponibles" }).waitFor();
    await B.revisar("cupones-como-comprador");
    const texto = limpio(await B.page.getByRole("dialog", { name: "Cupones disponibles" }).innerText());
    await cerrarHoja(B);
    exigir(!/AYER10/.test(texto), `ofrece el vencido: ${texto}`);
    return texto;
  });

  await paso("Un cupon que ya se uso las veces que se pidio deja de ofrecerse", B, async () => {
    const id = cuponDe("VERANO15")?.id;
    falta(id);
    const antes = una(`select usos_maximos, usos_actuales from public.coupons where id = ${lit(id)}`);
    psql(`update public.coupons set usos_actuales = usos_maximos where id = ${lit(id)};`);
    await N.ir("/seller/cupones");
    const lista = limpio(await N.page.getByText(/Usos: \d+\/\d+/).first().innerText().catch(() => "sin cuenta de usos"));
    await B.ir(R.ruta);
    const sigue = await B.page.getByRole("button", { name: /VERANO15/ }).count();
    psql(`update public.coupons set usos_actuales = 0 where id = ${lit(id)};`);
    exigir(antes.usos_maximos === 5, `se guardo con ${JSON.stringify(antes)}`);
    exigir(!sigue, `Nadia lee «${lista}» y a Bruno se le sigue ofreciendo`);
    return lista;
  });

  await paso("Nadia apaga el cupon y Bruno ya no lo ve; borrarlo pregunta", N, async () => {
    falta(cuponDe("VERANO15"));
    await N.ir("/seller/cupones");
    const caja = N.page.locator("main div").filter({ hasText: "VERANO15" }).filter({ has: N.page.getByRole("button", { name: "Eliminar" }) }).last();
    await caja.getByRole("button", { name: "Desactivar" }).click();
    await N.aviso(/desactivado/);
    await caja.getByText("Inactivo").waitFor({ timeout: 8_000 });
    await B.ir(R.ruta);
    exigir(!(await B.page.getByRole("button", { name: /VERANO15/ }).count()), "Bruno sigue viendo el cupon apagado");
    const pregunta = N.page.getByRole("dialog", { name: "¿Eliminar el cupón VERANO15?", exact: true });
    await caja.getByRole("button", { name: "Eliminar" }).click();
    await pregunta.waitFor();
    await N.revisar("cupon-eliminar", { completa: false });
    const dice = limpio(await pregunta.innerText());
    await pregunta.getByRole("button", { name: "Cancelar", exact: true }).click();
    await pregunta.waitFor({ state: "hidden" });
    await N.page.waitForTimeout(800);
    exigir(cuponDe("VERANO15"), "se borro aunque dijo que no");
    await caja.getByRole("button", { name: "Eliminar" }).click();
    await pregunta.getByRole("button", { name: "Eliminar", exact: true }).click();
    await N.aviso(/eliminado/);
    exigir(!cuponDe("VERANO15"), "sigue en la base");
    return dice;
  });

  await paso("Nadia hace su tarjeta de lealtad, la publica y Bruno se une", N, async () => {
    await N.ir("/seller/lealtad");
    await N.page.getByRole("link", { name: /Crear mi programa/ }).first().click();
    await N.page.waitForURL((u) => u.pathname === "/seller/lealtad/editar");
    await N.page.locator("#nombre").fill("Club Ñandú ☕");
    await N.page.locator("#premio").fill("1 corte gratis");
    await N.page.locator("#meta_sellos").fill("2");
    await boton(N, "Guardar borrador").click();
    await N.page.waitForTimeout(800);
    exigir(N.ruta === "/seller/lealtad/editar", "acepto una meta de 2 sellos");
    await N.page.locator("#meta_sellos").fill("5");
    await N.page.locator("#condiciones").fill("Una compra, un sello.\nNo acumulable.");
    await N.revisar("lealtad-editar");
    await boton(N, "Guardar borrador").click();
    await N.page.waitForURL((u) => u.pathname === "/seller/lealtad", { timeout: 25_000 });
    await N.quieta();
    await N.revisar("lealtad-borrador");
    await ver(N, "lealtad en borrador", "main", 2_200);
    await B.ir(`/vendedor/${negocio.id}`);
    exigir(!(await B.page.getByText("Club Ñandú").count()), "Bruno ya ve la tarjeta en borrador");
    await boton(N, "Publicar programa").click();
    await N.aviso(/Programa activo/);
    await B.ir(`/vendedor/${negocio.id}`);
    await B.revisar("tienda-con-tarjeta");
    await B.page.getByRole("button", { name: /Unirme/ }).first().click();
    await B.page.waitForURL((u) => u.pathname.startsWith("/tarjetas/"), { timeout: 25_000 });
    await B.quieta();
    await B.revisar("tarjeta");
    await ver(B, "tarjeta de Bruno", "main", 1_800);
    await B.ir("/tarjetas");
    await B.revisar("mis-tarjetas");
    exigir((await B.textoVisible("main")).includes("Club Ñandú"), "la tarjeta no sale en «Mis tarjetas»");
  });

  await paso("Nadia edita el premio y pausa el programa: Bruno conserva su tarjeta y lo sabe", N, async () => {
    await N.ir("/seller/lealtad/editar");
    await N.page.locator("#premio").fill("1 corte y peinado gratis");
    await boton(N, "Guardar cambios").click();
    await N.page.waitForURL((u) => u.pathname === "/seller/lealtad", { timeout: 25_000 });
    await N.quieta();
    await B.ir("/tarjetas");
    const conNuevo = (await B.textoVisible("main")).includes("1 corte y peinado gratis");
    await boton(N, "Pausar programa").click();
    await N.page.getByText(/¿Pausar\?/).waitFor();
    await N.revisar("lealtad-pausar");
    await boton(N, "Sí, pausar").click();
    await N.aviso(/en pausa/);
    await B.ir("/tarjetas");
    const enPausa = await B.textoVisible("main");
    await B.revisar("mis-tarjetas-en-pausa");
    await B.ir(`/vendedor/${negocio.id}`);
    const enLaTienda = await B.textoVisible("main");
    await boton(N, "Reanudar programa").click();
    await N.aviso(/Programa activo/);
    exigir(enPausa.includes("Club Ñandú"), `Bruno se quedo sin tarjeta: ${enPausa.slice(0, 300)}`);
    return `premio nuevo a la vista: ${conNuevo}; en pausa lee: ${enPausa.slice(0, 260)}; en la tienda: ${/Ñandú ☕ [CW].*Club/.test(enLaTienda)}`;
  });

  // ─── 6. Verificacion ──────────────────────────────────────────────────────────
  const solicitud = () => filas(`select status, document_type, (selfie_url is not null) selfie, (ine_front_url is not null) frente, (ine_back_url is not null) atras from public.seller_verification where user_id = ${lit(negocio.id)}`);
  await paso("Sin aceptar el tratamiento de sus datos, la verificacion no recibe fotos", N, async () => {
    await N.ir("/seller/verificacion");
    await N.revisar("verificacion");
    await ver(N, "verificacion", "main", 3_000);
    const campo = N.page.locator("#file-upload-selfie");
    const apagado = await campo.isDisabled();
    if (!apagado) await campo.setInputFiles(lisa("rosa"));
    await N.page.waitForTimeout(2_000);
    const texto = await N.textoVisible("main");
    exigir(!solicitud().length, `se guardo sin permiso: ${JSON.stringify(solicitud())}`);
    exigir(apagado || /necesitas aceptar/.test(texto), `no dijo por que: ${texto.slice(0, 400)}`);
    return apagado ? "los botones estan apagados" : "lo dice";
  });

  await paso("Una foto que no sirve se rechaza y lo dice; un PDF tambien", N, async () => {
    // La casilla se apaga mientras se guarda el permiso.
    const casilla = N.page.locator('main input[type="checkbox"]').first();
    if (!(await casilla.isChecked())) await casilla.click();
    await hasta(async () => (await casilla.isChecked()) && !(await N.page.locator("#file-upload-ine_front").isDisabled()), "acepto y los botones siguen apagados", 15_000);
    const dichos = [];
    for (const [name, mimeType] of [["ine.jpg", "image/jpeg"], ["ine.pdf", "application/pdf"]]) {
      await N.page.locator("#file-upload-ine_front").setInputFiles({ name, mimeType, buffer: Buffer.from("%PDF-1.4 esto no es una foto") });
      await N.page.waitForTimeout(3_000);
      dichos.push(limpio((await N.page.locator('main [role="alert"], main [class*="danger"], main [class*="destructive"]').allInnerTexts()).join(" ")));
    }
    await N.revisar("verificacion-foto-mala");
    exigir(!solicitud().some((s) => s.frente), JSON.stringify(solicitud()));
    exigir(dichos.every(Boolean), `dijo: ${JSON.stringify(dichos)}`);
    return dichos.join(" / ");
  });

  await paso("Nadia sube sus tres fotos y la solicitud queda enviada; al regresar lo sigue viendo", N, async () => {
    for (const [cual, color] of [["selfie", "rosa"], ["ine_front", "celeste"], ["ine_back", "gris"]]) {
      await N.page.locator(`#file-upload-${cual}`).setInputFiles(lisa(color));
      await hasta(() => solicitud().some((s) => s[{ selfie: "selfie", ine_front: "frente", ine_back: "atras" }[cual]]), `la foto «${cual}» no se guardo`, 40_000);
      await N.page.waitForTimeout(800);
    }
    await N.page.waitForTimeout(4_000);
    await N.quieta();
    const alEnviar = await N.textoVisible("main");
    await N.revisar("verificacion-enviada");
    const lista = solicitud();
    await N.ir("/perfil");
    await N.ir("/seller/verificacion");
    const alVolver = await N.textoVisible("main");
    await N.revisar("verificacion-al-volver");
    exigir(lista.length === 1 && lista[0].selfie && lista[0].frente && lista[0].atras, JSON.stringify(lista));
    exigir(/(Recibimos tu|revisando|revisar)/.test(alVolver), `al volver dice: ${alVolver.slice(0, 500)}`);
    return `al enviar: ${alEnviar.slice(0, 260)} || al volver: ${alVolver.slice(0, 260)}; ${JSON.stringify(lista)}`;
  });

  await paso("Rechazada dice el motivo y deja volver a mandar; aprobada lo dice", N, async () => {
    falta(solicitud().length);
    psql(`update public.seller_verification set status = 'rejected', reviewer_note = 'La foto de atrás salió borrosa', reviewed_at = now() where user_id = ${lit(negocio.id)};`);
    await N.ir("/seller/verificacion");
    const rechazada = await N.textoVisible("main");
    await N.revisar("verificacion-rechazada");
    exigir(/La foto de atrás salió borrosa/.test(rechazada), `no dice el motivo: ${rechazada.slice(0, 400)}`);
    await N.page.locator("#file-upload-ine_back").setInputFiles(lisa("azul"));
    await hasta(() => solicitud()[0]?.status === "pending", () => `sigue ${JSON.stringify(solicitud())}`, 40_000);
    psql(`update public.seller_verification set status = 'approved', reviewer_note = null, reviewed_at = now() where user_id = ${lit(negocio.id)};`);
    await N.ir("/seller/verificacion");
    const aprobada = await N.textoVisible("main");
    await N.revisar("verificacion-aprobada");
    exigir(/aprobada|verificada/i.test(aprobada), aprobada.slice(0, 400));
    return `rechazada: ${rechazada.slice(0, 240)} || aprobada: ${aprobada.slice(0, 200)}`;
  });

  // ─── 7. Perfil de tienda ──────────────────────────────────────────────────────
  const DATOS = "Datos personales";
  const MODO = "Modo Vendedor y negocio";
  const CONTACTO = "Contacto y redes sociales";
  await paso("Nadia edita su tienda: sin nombre, telefono corto o red mal escrita se avisan", N, async () => {
    await N.ir("/perfil/editar");
    await N.revisar("editar-perfil");
    await ver(N, "editar perfil", "main", 1_500);
    for (const [seccion, nombre] of [[DATOS, "datos"], [MODO, "negocio"], [CONTACTO, "contacto"]]) {
      await abrirSeccion(N, seccion);
      await N.revisar(`editar-perfil-${nombre}`);
      await ver(N, `editar perfil, ${seccion}`, "main", 2_500);
    }
    const guardado = () => JSON.stringify(una(`select nombre_negocio, whatsapp_numero, instagram_usuario from public.profiles where id = ${lit(negocio.id)}`));
    const antes = guardado();
    const intentar = async (seccion, etiqueta, campo, valor) => {
      await abrirSeccion(N, seccion);
      await abrirCampo(N, etiqueta);
      await N.page.locator(`#${campo}`).fill(valor);
      await listo(N, etiqueta).click();
      await N.page.waitForTimeout(2_500);
      if (!(await h1(N, etiqueta).count())) return `guardo y paso a ${N.ruta}`;
      return avisoDelCampo(N);
    };
    const sinNombre = await intentar(MODO, "Nombre de la tienda", "nombre_negocio", "");
    await N.revisar("editar-perfil-sin-nombre");
    const corto = await intentar(CONTACTO, "WhatsApp", "whatsapp_nacional", "123");
    await N.revisar("editar-perfil-whatsapp-corto");
    const red = await intentar(CONTACTO, "Instagram", "instagram_usuario", "no es un usuario!!");
    const despues = guardado();
    exigir(
      sinNombre === "Escribe el nombre de la tienda." && corto === "Escribe los 10 dígitos del número de México." && red === "El usuario de Instagram solo admite letras, números, puntos y guion bajo (máximo 30).",
      `sin nombre: «${sinNombre}»; telefono corto: «${corto}»; red: «${red}»`,
    );
    exigir(despues === antes, `aviso, pero guardo: ${antes} → ${despues}`);
    return `«${sinNombre}» «${corto}» «${red}»`;
  });

  await paso("Nadia sale de editar su perfil sin guardar: se le pregunta, y si se queda sigue lo que escribio", N, async () => {
    const bioDe = () => una(`select bio from public.profiles where id = ${lit(negocio.id)}`).bio;
    const antes = bioDe();
    const aMedias = "Esto lo dejo a medias.";
    await abrirSeccion(N, DATOS);
    await abrirCampo(N, "Biografía");
    await N.page.locator("#bio").fill(aMedias);
    await dejarCampo(N, DATOS);
    await boton(N, "Volver a Editar perfil").click();
    await h1(N, "Editar perfil").waitFor();
    const pregunta = N.page.getByRole("dialog", { name: "¿Salir sin guardar?", exact: true });
    await boton(N, "Volver al perfil").click();
    await pregunta.waitFor();
    await N.revisar("editar-perfil-salir", { completa: false });
    await pregunta.getByRole("button", { name: "Seguir editando", exact: true }).click();
    await pregunta.waitFor({ state: "hidden" });
    await boton(N, DATOS).click();
    await abrirCampo(N, "Biografía");
    const sigue = await N.page.locator("#bio").inputValue();
    await dejarCampo(N, DATOS);
    await boton(N, "Volver a Editar perfil").click();
    await h1(N, "Editar perfil").waitFor();
    await boton(N, "Volver al perfil").click();
    await pregunta.getByRole("button", { name: "Salir sin guardar", exact: true }).click();
    await N.page.waitForURL((u) => u.pathname === "/perfil", { timeout: 30_000 });
    exigir(sigue === aMedias, `se quedo a seguir y la biografia dice «${sigue}»`);
    exigir(bioDe() === antes, `salio sin guardar y quedo guardado «${bioDe()}»`);
  });

  const BIO = "Estilista en Puebla ✂️\nMartes a viernes.";
  await paso("Nadia pone foto, WhatsApp, redes y mapa, y queda guardado", N, async () => {
    const fotoDe = () => una(`select foto from public.profiles where id = ${lit(negocio.id)}`).foto;
    const fotoAntes = fotoDe();
    await abrirSeccion(N, DATOS);
    await N.page.locator('main input[type="file"]').first().setInputFiles(lisa("turquesa"));
    await N.page.getByRole("button", { name: "Recortar y usar" }).click({ timeout: 40_000 });
    const avatar = N.page.locator('main img[alt="Avatar"]');
    await hasta(async () => /^blob:/.test((await avatar.getAttribute("src", { timeout: 1_000 }).catch(() => "")) ?? ""), async () => `la foto recortada no se ve; dice «${await avisoDelCampo(N)}»`, 30_000);
    const previa = await colorEn(N, avatar);
    exigir(fotoDe() === fotoAntes, "la foto se guardo antes de tocar «Guardar cambios»");
    await N.revisar("editar-perfil-foto-lista");
    await boton(N, "Guardar cambios").click();
    await dijoGuardado(N, "Foto de perfil");
    await ponerCampo(N, DATOS, "Biografía", "bio", BIO);
    await ponerCampo(N, DATOS, "Zona", "ubicacion", "Barrio del Artista");
    await abrirSeccion(N, MODO);
    await ponerCampo(N, MODO, "Descripción de la tienda", "descripcion_negocio", "Descripción de la tienda: cortes desde 1998.");
    await abrirSeccion(N, CONTACTO);
    await ponerCampo(N, CONTACTO, "WhatsApp", "whatsapp_nacional", "222 123 45 67");
    await ponerCampo(N, CONTACTO, "Instagram", "instagram_usuario", "@estudio.nandu");
    await ponerCampo(N, CONTACTO, "Facebook", "facebook_ruta", "https://www.facebook.com/estudionandu");
    await ponerCampo(N, CONTACTO, "TikTok", "tiktok_usuario", "https://www.tiktok.com/@estudionandu");
    await ponerCampo(N, CONTACTO, "Google Maps", "google_maps_url", "maps.app.goo.gl/AbCdEf123456");
    await N.revisar("editar-perfil-contacto-lleno");
    // Al abrirlo de nuevo, cada renglon dice lo que quedo.
    await abrirSeccion(N, CONTACTO);
    const vacios = [];
    for (const etiqueta of ["WhatsApp", "Instagram", "Facebook", "TikTok", "Google Maps"]) if (/Sin agregar/.test(await renglon(N, etiqueta).innerText())) vacios.push(etiqueta);
    await N.ir("/perfil");
    await N.revisar("perfil-de-negocio");
    const p = una(`select nombre_negocio, descripcion_negocio, bio, foto, whatsapp_numero, instagram_usuario, facebook_ruta, tiktok_usuario, google_maps_url, ubicacion from public.profiles where id = ${lit(negocio.id)}`);
    exigir(p.whatsapp_numero && p.instagram_usuario && p.facebook_ruta && p.tiktok_usuario && p.google_maps_url && p.bio.replace(/\r\n/g, "\n") === BIO, JSON.stringify(p));
    exigir(p.nombre_negocio === NEGOCIO && p.descripcion_negocio === "Descripción de la tienda: cortes desde 1998." && p.ubicacion === "Barrio del Artista", JSON.stringify(p));
    exigir((await colorDeUrl(N, p.foto)) === "turquesa", `la foto guardada es ${await colorDeUrl(N, p.foto)}; antes de guardar se veia ${previa}`);
    exigir(!vacios.length, `quedo guardado, pero al abrir «${CONTACTO}» dice «Sin agregar» en ${vacios.join(", ")}`);
    return JSON.stringify({ ...p, foto: "turquesa" });
  });

  await paso("Un visitante ve en la tienda el nombre, la descripcion, las redes y la foto", B, async () => {
    await B.ir(`/vendedor/${negocio.id}`);
    await B.revisar("tienda-de-negocio");
    await ver(B, "tienda de Nadia", "main", 3_200);
    const texto = await B.textoVisible("main");
    const enlaces = await B.page.locator('nav[aria-label="Contacto y redes del negocio"] a').evaluateAll((l) => l.map((a) => a.href));
    const foto = await colorEn(B, B.page.locator("main img").first());
    const bio = await B.page.locator('p:has-text("Estilista en Puebla")').first().innerText().catch(() => "");
    const faltan = [NEGOCIO, "Barrio del Artista", "Estilista en Puebla", "cortes desde 1998"].filter((x) => !texto.includes(x));
    exigir(enlaces.some((e) => /wa\.me\/52\d{10}|whatsapp/.test(e)) && enlaces.length >= 5, `enlaces: ${enlaces.join(" ")}`);
    if (!bio.includes("\n")) ojo("la bio de dos renglones se ve en uno solo en la tienda");
    exigir(!faltan.length, `el visitante no ve ${faltan.join(" ni ")}; foto ${foto}; enlaces ${enlaces.length}`);
    exigir(foto === "turquesa", `el visitante ve la foto ${foto}`);
    // Con cuatro enlaces o mas, las redes van dentro de un boton.
    await B.tocarHasta(B.page.getByRole("button", { name: /^Redes sociales/ }), B.page.locator('nav[aria-label="Contacto y redes del negocio"] a[href*="instagram.com"]'));
    await B.revisar("tienda-de-negocio-redes");
    return `foto ${foto}; ${enlaces.join(" ")}`;
  });

  await paso("Nadia elige como le pagan, y Bruno lo ve en la tienda y en la publicacion", N, async () => {
    falta(S.ruta);
    // Distintos de los que eligio al darse de alta: sin cambios no sale «Guardar cambios».
    const elegidos = ["Efectivo", "Mercado Pago"];
    const pagosDe = () => una(`select metodos_pago_aceptados from public.profiles where id = ${lit(negocio.id)}`).metodos_pago_aceptados ?? "";
    await abrirSeccion(N, MODO);
    const casillas = N.page.locator('main label:has(input[type="checkbox"])');
    const casilla = (nombre) => casillas.filter({ has: N.page.getByText(nombre, { exact: true }) });
    // El boton dice lo elegido o «Selecciona…»: es el que sigue al letrero.
    const abre = N.page.locator('main p:text-is("Métodos de pago") + button');
    await abre.click();
    await N.page.waitForTimeout(500);
    for (const nombre of ["Efectivo", "Tarjeta de crédito", "Transferencia bancaria", "Mercado Pago"]) {
      const puesta = await casilla(nombre).locator("input").isChecked();
      if (puesta !== elegidos.includes(nombre)) await casilla(nombre).click();
    }
    // Una se pone y se quita: no debe quedar.
    await casilla("PayPal").click();
    await casilla("PayPal").click();
    await N.revisar("editar-perfil-metodos-de-pago");
    await boton(N, "Guardar cambios").click();
    await dijoGuardado(N, "Métodos de pago");
    const quedo = pagosDe().split(",").map((x) => x.trim()).filter(Boolean).sort();
    exigir(JSON.stringify(quedo) === JSON.stringify([...elegidos].sort()), `en la base quedo «${pagosDe()}»`);
    await B.ir(`/vendedor/${negocio.id}`);
    const ventana = B.page.getByRole("dialog", { name: "Métodos de pago" });
    await B.tocarHasta(B.page.getByRole("button", { name: "Ver métodos de pago" }).filter({ visible: true }).first(), ventana);
    const dice = limpio(await ventana.innerText());
    await B.revisar("tienda-metodos-de-pago", { completa: false });
    exigir(elegidos.every((x) => dice.includes(x)) && !dice.includes("PayPal"), `en la tienda dice «${dice}»`);
    await cerrarHoja(B);
    await B.ir(S.ruta);
    const ficha = await B.textoVisible("main");
    exigir(/m[eé]todos de pago/i.test(ficha) && elegidos.every((x) => ficha.includes(x)), `la publicacion no dice como pagarle: ${ficha.slice(0, 700)}`);
    return `«${pagosDe()}»; en la tienda: «${dice.slice(0, 160)}»`;
  });

  await paso("Bruno toca WhatsApp y cada red de la tienda: salen a donde deben y se cuentan", B, async () => {
    const cuentas = () => filas(`select canal, count(*)::int as n from public.clics_enlaces_negocio where vendedor_id = ${lit(negocio.id)} group by canal`).reduce((suma, f) => suma + f.n, 0);
    const antes = cuentas();
    await B.ir(`/vendedor/${negocio.id}`);
    const barra = B.page.getByRole("navigation", { name: "Contacto y redes del negocio" });
    const plegadas = barra.getByRole("button", { name: /^Redes sociales/ });
    if (await plegadas.count()) await B.tocarHasta(plegadas, barra.locator('a[href*="instagram.com"]'));
    const salidas = [];
    // El robot no deja salir a internet: se mira a donde intento ir la pestana nueva.
    for (const [nombre, esperado] of [["wa.me", /^https:\/\/wa\.me\/52\d{10}\?text=/], ["instagram.com", /instagram\.com\/estudio\.nandu/], ["facebook.com", /facebook\.com\/estudionandu/], ["tiktok.com", /tiktok\.com\/@estudionandu/], ["maps.app.goo.gl", /^https:\/\/maps\.app\.goo\.gl\/AbCdEf123456/]]) {
      const enlace = barra.locator(`a[href*="${nombre}"]`);
      exigir((await enlace.count()) === 1, `hay ${await enlace.count()} enlaces a ${nombre}`);
      const [peticion, nueva] = await Promise.all([
        B.ctx.waitForEvent("request", { predicate: (r) => r.isNavigationRequest() && new URL(r.url()).hostname.endsWith(nombre), timeout: 15_000 }),
        B.ctx.waitForEvent("page", { timeout: 15_000 }),
        enlace.click(),
      ]);
      exigir(esperado.test(peticion.url()), `${nombre} lleva a ${peticion.url()}`);
      await nueva.close();
      exigir(new URL(B.page.url()).pathname === `/vendedor/${negocio.id}`, `al tocar ${nombre} la tienda se fue a ${B.ruta}`);
      salidas.push(nombre);
    }
    await hasta(async () => cuentas() >= antes + salidas.length, () => `toco ${salidas.length} y se contaron ${cuentas() - antes}`);
    exigir(cuentas() === antes + salidas.length, `toco ${salidas.length} y se contaron ${cuentas() - antes}`);
    return salidas.join(", ");
  });

  await paso("Bruno comparte la tienda desde «…»", B, async () => {
    await B.ir(`/vendedor/${negocio.id}`);
    const compartir = B.page.getByRole("menuitem", { name: "Compartir perfil" });
    await B.tocarHasta(B.page.locator("main").getByRole("button", { name: "Más opciones", exact: true }).filter({ visible: true }).first(), compartir);
    await B.revisar("tienda-opciones", { completa: false });
    await compartir.click();
    const dijo = await B.aviso(/Enlace del perfil copiado|No pudimos copiar/, 10_000);
    if (MOTOR === "chrome") {
      const copiado = await B.page.evaluate(() => navigator.clipboard.readText());
      exigir(copiado.endsWith(`/vendedor/${negocio.id}`), `copio ${copiado.replace(negocio.id, "<id>")}`);
      exigir(/copiado/.test(dijo), `dijo «${dijo}»`);
    }
    exigir(!(await compartir.count()), "el menu se quedo abierto");
    return dijo;
  });

  await paso("Nadia ve su publicacion como visitante y regresa a la suya", N, async () => {
    falta(S.ruta);
    await N.ir(S.ruta);
    const franja = N.page.getByRole("status").filter({ hasText: "Estás viendo como visitante", visible: true });
    const editar = N.page.getByRole("link", { name: "Editar publicación" }).filter({ visible: true });
    const comprar = N.page.getByRole("link", { name: /Me interesa|Quiero comprarlo/ }).filter({ visible: true });
    await editar.first().waitFor();
    exigir(!(await comprar.count()), "siendo suya le ofrece comprarla");
    await N.tocarHasta(N.page.getByRole("link", { name: "Ver como visitante" }).filter({ visible: true }).first(), franja.first());
    await comprar.first().waitFor();
    await N.revisar("ficha-como-visitante");
    exigir(!(await editar.count()), "como visitante todavia ofrece «Editar publicación»");
    await franja.first().getByRole("button", { name: "Salir de vista de visitante" }).click();
    await franja.first().waitFor({ state: "hidden" });
    await editar.first().waitFor();
    exigir(!(await comprar.count()) && !new URL(N.page.url()).searchParams.has("preview"), `al salir quedo en ${N.ruta}`);
  });

  await paso("Nadia toca «Casual» y regresa a «Negocio»: su nombre y su descripcion siguen", N, async () => {
    const negocioDe = () => una(`select seller_type, nombre_negocio, descripcion_negocio from public.profiles where id = ${lit(negocio.id)}`);
    const antes = negocioDe();
    falta(antes.seller_type === "business", antes.nombre_negocio, antes.descripcion_negocio);
    const tipo = (cual) => N.page.getByRole("group", { name: "Tipo de vendedor" }).getByRole("button", { name: cual, exact: true }).click();
    const enElCampo = async (etiqueta, campo) => {
      await abrirCampo(N, etiqueta);
      const valor = await N.page.locator(`#${campo}`).inputValue();
      await dejarCampo(N, MODO);
      return valor;
    };
    const quejas = [];
    await abrirSeccion(N, MODO);
    await abrirCampo(N, "Descripción de la tienda");
    await N.page.locator("#descripcion_negocio").fill("Texto nuevo que todavía no guardo.");
    await dejarCampo(N, MODO);
    await tipo("Casual");
    await tipo("Negocio");
    const trasTocar = await enElCampo("Descripción de la tienda", "descripcion_negocio");
    if (trasTocar !== "Texto nuevo que todavía no guardo.") quejas.push(`sin guardar: tocar «Casual» y luego «Negocio» le quita lo que estaba escribiendo (queda «${trasTocar.slice(0, 40)}»)`);
    // Se abre de nuevo para soltar lo que no se guardo.
    await abrirSeccion(N, MODO);
    await tipo("Casual");
    const avisa = /(se borra|se pierde|se quita|se guarda)/i.exec(await N.textoVisible("main"))?.[0] ?? "nada";
    await N.revisar("negocio-a-casual");
    await boton(N, "Guardar cambios").click();
    await dijoGuardado(N, "Tipo de vendedor");
    const enCasual = negocioDe();
    if (enCasual.seller_type !== "casual") quejas.push(`dijo que guardo «Casual» y en la base es ${enCasual.seller_type}`);
    await abrirSeccion(N, MODO);
    await tipo("Negocio");
    const vuelve = { nombre: await enElCampo("Nombre de la tienda", "nombre_negocio"), descripcion: await enElCampo("Descripción de la tienda", "descripcion_negocio") };
    if (vuelve.nombre !== antes.nombre_negocio || vuelve.descripcion !== antes.descripcion_negocio) quejas.push(`guardando: paso a ${enCasual.seller_type} y al volver el nombre es «${vuelve.nombre}» y la descripcion «${vuelve.descripcion.slice(0, 40)}»; antes de guardar le aviso: ${avisa}`);
    if (vuelve.nombre) {
      await boton(N, "Guardar cambios").click();
      await dijoGuardado(N, "Tipo de vendedor");
    }
    const alFinal = negocioDe();
    if (JSON.stringify(alFinal) !== JSON.stringify(antes)) {
      quejas.push(`al regresar a «Negocio» quedo ${JSON.stringify(alFinal)}`);
      // Lo que sigue necesita su tienda como estaba.
      psql(`update public.profiles set seller_type = ${lit(antes.seller_type)}, nombre_negocio = ${lit(antes.nombre_negocio)}, descripcion_negocio = ${lit(antes.descripcion_negocio)} where id = ${lit(negocio.id)};`);
    }
    exigir(!quejas.length, quejas.join(" || "));
  });

  await paso("Nadia acomoda su tienda arrastrando, y Bruno la ve en ese orden", N, async () => {
    const orden = async () => {
      await B.ir(`/vendedor/${negocio.id}`);
      await tarjeta(B, S.ruta).waitFor();
      const rutas = await B.page.locator("main a[href]").evaluateAll((l) => l.map((a) => new URL(a.href).pathname));
      return [...new Set(rutas)].filter((r) => r === S.ruta || r === R.ruta).map((r) => (r === S.ruta ? "corte" : "cuarto")).join(", ");
    };
    const antes = await orden();
    await N.ir("/perfil?edit=products");
    await N.page.getByText(/Estás editando tus productos/).waitFor();
    await N.revisar("acomodar-tienda");
    await arrastrar(N, miniaturas(N).nth(1), miniaturas(N).nth(0));
    await boton(N, "Guardar").click();
    await N.page.waitForURL((u) => !u.searchParams.has("edit"), { timeout: 25_000 });
    const despues = await orden();
    exigir(antes !== despues && antes.split(", ").length === 2, `antes: ${antes}; despues: ${despues}`);
    return `${antes} → ${despues}`;
  });

  const ventaDe = (cosa, total, cantidad) =>
    psql(`insert into public.sale_confirmations (product_id, buyer_id, seller_id, initiated_by, precio_acordado, cantidad, buyer_confirmed, seller_confirmed)
      values (${lit(cosa.id)}, ${lit(compra.id)}, ${lit(negocio.id)}, ${lit(compra.id)}, ${total}, ${cantidad}, true, false) returning id;`);
  const confirmarVenta = (id) => psql(`update public.sale_confirmations set seller_confirmed = true where id = ${lit(id)};`);
  await paso("El panel cuenta una venta, una por confirmar y una resena, y Nadia la responde", N, async () => {
    const hecha = ventaDe(S, 700, 2);
    confirmarVenta(hecha);
    ventaDe(R, 4500, 1);
    exigir(una(`select status from public.sale_confirmations where id = ${lit(hecha)}`).status === "completed", "la venta confirmada por los dos no quedo completa");
    comoPersona(compra.id, `insert into public.reviews (sale_confirmation_id, product_id, reviewer_id, reviewed_id, review_type, rating, comentario)
      values (${lit(hecha)}, ${lit(S.id)}, ${lit(compra.id)}, ${lit(negocio.id)}, 'buyer_to_seller', 4, 'Muy buen corte 💇 y llegó puntual.');`);
    await N.ir("/seller");
    await N.revisar("panel-con-ventas");
    await ver(N, "panel con ventas", "main", 2_600);
    const panel = await N.textoVisible("main");
    await N.ir("/seller/ventas");
    await N.revisar("ventas");
    const ventas = await N.textoVisible("main");
    await N.ir("/seller/analytics");
    await N.revisar("estadisticas-con-ventas");
    await ver(N, "estadisticas con ventas", "main", 2_600);
    await N.ir("/seller/reviews");
    await N.page.getByRole("button", { name: "Responder", exact: true }).click();
    await N.page.getByLabel("Tu respuesta").fill("¡Gracias, Bruno! Te espero pronto 🙌");
    await N.revisar("responder-resena");
    await boton(N, "Enviar").dblclick();
    await N.aviso(/Respuesta publicada/);
    await N.page.getByText("Tu respuesta:").waitFor();
    await N.revisar("resena-respondida");
    const faltan = ["$700", "4.0"].filter((x) => !panel.includes(x)).map((x) => `el panel no dice ${x}`)
      .concat(["Completada", "Pendiente", "$700 total · 2 unidades", "Falta que la confirmes"].filter((x) => !ventas.includes(x)).map((x) => `ventas no dice ${x}`));
    exigir(!faltan.length, `${faltan.join("; ")}. Panel: ${panel.slice(0, 500)}. Ventas: ${ventas.slice(0, 400)}`);
    return ventas.slice(0, 260);
  });

  await paso("Bruno ve la resena con la respuesta de Nadia, en la publicacion y en la tienda", B, async () => {
    falta(filas(`select 1 from public.reviews where reviewed_id = ${lit(negocio.id)} and respuesta is not null`).length);
    await B.ir(S.ruta);
    await B.page.getByRole("button", { name: /^Ver .*reseña/ }).filter({ visible: true }).first().click();
    const cajon = B.page.getByRole("dialog").last();
    await cajon.waitFor();
    await B.revisar("resenas-de-la-publicacion");
    const enLaFicha = (await cajon.innerText()).includes("Te espero pronto");
    await cerrarHoja(B);
    await B.ir(`/vendedor/${negocio.id}`);
    await B.page.getByRole("button", { name: /Reseñas/ }).filter({ visible: true }).first().click();
    await B.page.getByText("Muy buen corte").filter({ visible: true }).first().waitFor();
    await B.revisar("resenas-de-la-tienda");
    const enLaTienda = (await B.textoVisible("main")).includes("Te espero pronto");
    exigir(enLaFicha && enLaTienda, `la respuesta se ve en la publicacion: ${enLaFicha}; en la tienda: ${enLaTienda}`);
  });

  await paso("Un mes de muchas ventas cabe en su recuadro del panel", N, async () => {
    const medir = async () => {
      await N.ir("/seller");
      return N.page.evaluate(() => {
        const malas = [];
        for (const p of document.querySelectorAll("main p")) {
          if (!/^\$[\d,.]+$/.test(p.innerText.trim())) continue;
          const letras = document.createRange();
          letras.selectNodeContents(p);
          const caja = p.closest("[class*=rounded]").getBoundingClientRect();
          const l = letras.getBoundingClientRect();
          malas.push({ dice: p.innerText.trim(), sale: Math.round(l.right - caja.right), renglones: Math.round(l.height / parseFloat(getComputedStyle(p).lineHeight)) });
        }
        return malas;
      });
    };
    confirmarVenta(ventaDe(R, 128000, 1));
    const primera = await medir();
    await N.revisar("panel-con-128-mil");
    confirmarVenta(ventaDe(R, 1850000, 1));
    const segunda = await medir();
    await N.revisar("panel-con-dos-millones");
    const malas = [...primera, ...segunda].filter((m) => m.sale > 0 || m.renglones > 1);
    exigir(!malas.length, `se sale de su recuadro: ${JSON.stringify(malas)}`);
    return JSON.stringify([...primera, ...segunda]);
  });

  // ─── En computadora ───────────────────────────────────────────────────────────
  await paso("En computadora, Olga publica a cotizar con dos fotos", E, async () => {
    await E.ir("/login?next=%2Fvender");
    await E.entrar(oficina);
    await E.page.locator("form[data-navigation-ready]").waitFor();
    await E.revisar("pc-publicar");
    await E.page.locator("#titulo").fill(M.titulo);
    await E.page.locator("#modo_precio").selectOption("cotizacion");
    await E.page.locator("#descripcion").fill("Hecha a la medida.\nEntrego en Puebla.");
    await elegirCategoria(E, "mueble", "Muebles");
    await elegirLugar(E);
    await subirFotos(E, [lisa("naranja"), lisa("azul")]);
    await arrastrar(E, miniaturas(E).nth(1), miniaturas(E).nth(0));
    const colores = await fotosPuestas(E);
    M.ruta = await publicarYa(E, { doble: true });
    const [fila, ...otras] = filaDe(oficina, M.titulo);
    exigir(fila && !otras.length, `hay ${1 + otras.length}`);
    Object.assign(M, { id: fila.id, slug: fila.slug });
    await E.revisar("pc-recien-publicada");
    await cerrarHoja(E);
    await E.revisar("pc-ficha-propia");
    await ver(E, "ficha propia en computadora", "main", 2_600);
    const texto = await E.textoVisible("main");
    exigir(colores.join() === "azul,naranja", `con el raton quedo ${colores.join(", ")}`);
    exigir(/Cotización/i.test(texto) && !/\$\s?\d/.test(texto), `la ficha dice: ${texto.slice(0, 500)}`);
    return `${M.ruta}; modo ${fila.modo_precio}; precio ${fila.precio}`;
  });
  asegurar(M, oficina, { categoria: "muebles", precio: 2500 });

  await paso("En computadora edita de cotizacion a precio fijo desde la ficha, quita una foto y agrega dos", E, async () => {
    await E.ir(M.ruta);
    await E.page.getByRole("link", { name: "Editar publicación" }).filter({ visible: true }).first().click();
    await E.page.waitForURL((u) => u.pathname.endsWith("/editar"));
    await E.quieta();
    await E.revisar("pc-editar");
    await E.page.locator("#modo_precio").selectOption("precio");
    await E.page.locator("#precio").fill("2500");
    await E.page.getByRole("switch", { name: "Precio negociable" }).click();
    if (await miniaturas(E).count()) await miniaturas(E).nth(0).locator("button").click();
    await subirFotos(E, [lisa("rosa"), lisa("cafe")]);
    const ahi = await fotosPuestas(E);
    M.ruta = await guardarYa(E);
    const texto = await E.textoVisible("main");
    const fila = porId(M.id);
    const guardadas = await coloresGuardados(E, fila.galeria_imagenes);
    exigir(texto.includes("$2,500") && fila.modo_precio === "precio" && fila.precio_negociable, `${JSON.stringify({ m: fila.modo_precio, p: fila.precio, n: fila.precio_negociable })}: ${texto.slice(0, 400)}`);
    exigir(guardadas.join() === ahi.join() && guardadas.at(-1) === "cafe", `en pantalla ${ahi.join(", ")}; guardadas ${guardadas.join(", ")}`);
    return `${M.ruta}; ${guardadas.join(", ")}`;
  });

  await paso("En computadora y con prisa, «Vender»: abre, «atras», sale por la barra y vuelve antes de 30 segundos", E, async () => {
    await E.ir("/perfil");
    return venderConPrisa(E);
  });

  await paso("En computadora y con prisa, editar una publicacion: guarda, «atras», sale y vuelve antes de 30 segundos", E, async () => {
    falta(M.id, M.ruta);
    return editarConPrisa(E, M, "Hecha a la medida, con entrega en Puebla");
  });

  await paso("En computadora, pasar la rueda del raton sobre el precio no lo cambia", E, async () => {
    await E.ir(`/vender/${M.id}/editar`);
    const precio = E.page.locator("#precio");
    await precio.fill("2500");
    await precio.hover();
    for (let i = 0; i < 4; i++) {
      await E.page.mouse.wheel(0, 120);
      await E.page.waitForTimeout(150);
    }
    const abajo = await precio.inputValue();
    exigir(Number(abajo) === 2500, `queria bajar por la pagina y el precio paso de 2500 a ${abajo}`);
  });

  await paso("En computadora, «Editar diseño» cambia la portada y el tamano, y Bruno los ve asi", E, async () => {
    const antes = porId(M.id);
    falta((antes.galeria_imagenes ?? []).length > 1);
    await E.ir(M.ruta);
    await E.page.getByRole("button", { name: "Editar diseño" }).click();
    const cuadros = E.page.locator("main .foto-sin-menu.border-dashed").filter({ visible: true });
    await cuadros.first().waitFor();
    await E.revisar("pc-editar-diseno");
    const sinNombre = await E.page.locator("main .foto-sin-menu.border-dashed button").evaluateAll((l) => l.filter((b) => !b.innerText.trim() && !b.getAttribute("aria-label")).length);
    if (sinNombre) ojo(`en «Editar diseño» hay ${sinNombre} flechas sin nombre para un lector de pantalla`);
    await cuadros.nth(1).locator("button:has(svg)").first().click();
    await cuadros.nth(0).getByRole("button", { name: "XL", exact: true }).click();
    await boton(E, "Guardar").filter({ visible: true }).first().click();
    await boton(E, "Editar diseño").waitFor();
    await E.quieta();
    const fila = porId(M.id);
    const esperado = [antes.galeria_imagenes[1], antes.galeria_imagenes[0], ...antes.galeria_imagenes.slice(2)];
    exigir(JSON.stringify(fila.galeria_imagenes) === JSON.stringify(esperado) && fila.imagen_principal === esperado[0], "no quedo guardado el orden nuevo");
    await B.ir(M.ruta);
    const deBruno = await B.page.locator('main img[src*="product-media"]').evaluateAll((l) => l.filter((e) => e.getClientRects().length).map((e) => e.currentSrc || e.src));
    exigir(originalDe(deBruno[0]) === esperado[0], "en el telefono de Bruno la portada sigue siendo la de antes");
    return `tamanos ${JSON.stringify(fila.gallery_sizes)}`;
  });

  await paso("Un local revisado con ubicacion exacta la conserva al editar, y puede volver a la aproximada", E, async () => {
    psql(`update public.products_services set tipo_entrega = 'recoger_local' where id = ${lit(M.id)};`);
    psql(`update public.products_services set ubicacion_precision = 'exacta' where id = ${lit(M.id)};`);
    await E.ir(`/vender/${M.id}/editar`);
    const exacta = E.page.getByRole("switch", { name: "Ubicación exacta" });
    exigir((await exacta.getAttribute("aria-checked")) === "true", "el interruptor sale apagado");
    await E.revisar("pc-ubicacion-exacta");
    await E.page.locator("#precio").fill("2600");
    await guardarYa(E);
    const trasPrecio = porId(M.id).ubicacion_precision;
    await E.ir(`/vender/${M.id}/editar`);
    await exacta.click();
    const dice = limpio(await E.page.getByText(/Los compradores verán un área/).first().innerText());
    await guardarYa(E);
    const trasApagar = porId(M.id).ubicacion_precision;
    exigir(trasPrecio === "exacta" && trasApagar === "aproximada", `tras cambiar el precio ${trasPrecio}; tras apagarla ${trasApagar}`);
    return dice;
  });

  await paso("En computadora, «Mis publicaciones» da el enlace con su QR y el panel cabe", E, async () => {
    await E.ir("/seller/listings");
    await E.revisar("pc-mis-publicaciones");
    const hoja = E.page.getByRole("dialog", { name: "Enlace y QR" });
    await E.tocarHasta(boton(E, "Enlace y QR").first(), hoja);
    const imagen = hoja.getByAltText("Código QR de tu publicación");
    await imagen.waitFor();
    const archivo = path.join(SALIDA, "qr-pc.png");
    await E.page.waitForTimeout(500);
    await imagen.screenshot({ path: archivo, style: "[data-sonner-toaster] { visibility: hidden !important }" });
    const dice = leerQr(archivo);
    await E.revisar("pc-enlace-y-qr");
    const [bajada] = await Promise.all([E.page.waitForEvent("download", { timeout: 15_000 }), hoja.getByRole("link", { name: "Descargar QR" }).click()]);
    const nombre = bajada.suggestedFilename();
    await cerrarHoja(E);
    for (const ruta of ["/seller", "/seller/analytics", "/seller/verificacion", "/perfil", "/perfil/editar", ...EDITAR, `/vendedor/${oficina.id}`]) {
      await E.ir(ruta);
      await E.revisar(`pc${ruta.replace(oficina.id, "id").replace(/[/?=&]/g, "-")}`);
    }
    exigir(dice.startsWith(`${BASE}${M.ruta}`), `el QR dice ${dice}`);
    return `${dice}; ${nombre}`;
  });

  await paso("Olga apaga el Modo Vendedor: se le dice que pasa y su mesa deja de verse", E, async () => {
    await abrirSeccion(E, "Modo Vendedor y negocio");
    const interruptor = E.page.getByRole("switch", { name: "Modo Vendedor", exact: true });
    await interruptor.click();
    await hasta(async () => !(await interruptor.isChecked()), "toco el interruptor y sigue prendido", 5_000);
    await boton(E, "Guardar cambios").click();
    const pregunta = E.page.getByRole("alertdialog", { name: "¿Desactivar Modo Vendedor?", exact: true });
    await pregunta.waitFor();
    await E.revisar("pc-apagar-vendedor");
    const dicho = limpio(await pregunta.innerText());
    exigir(una(`select es_vendedor from public.profiles where id = ${lit(oficina.id)}`).es_vendedor, "se apago antes de confirmar");
    // Dos toques al mismo boton. Con el raton, el segundo caeria en lo que suba a su lugar al irse la pregunta, como un enlace del pie.
    await pregunta.getByRole("button", { name: "Desactivar Modo Vendedor", exact: true }).evaluate((b) => { b.click(); b.click(); });
    await dijoGuardado(E, "Modo Vendedor");
    await E.revisar("pc-vendedor-apagado");
    await E.ir("/perfil");
    await E.revisar("pc-perfil-sin-vender");
    const p = una(`select es_vendedor from public.profiles where id = ${lit(oficina.id)}`);
    const estatus = porId(M.id).estatus;
    const fuera = await saleEn(B, "/buscar?q=mesa%20de%20centro%20de%20parota", M.ruta, false);
    await E.ir("/seller");
    const panel = E.ruta;
    await E.ir("/vender");
    const letrero = await E.page.getByText("Tu perfil de vendedor está inactivo").count();
    await E.revisar("pc-publicar-sin-vender");
    exigir(!p.es_vendedor && estatus === "pausado" && fuera, `vendedora: ${p.es_vendedor}; su mesa: ${estatus}; Bruno ya no la ve: ${fuera}`);
    exigir(/se pausarán? y dejarán? de verse/.test(dicho), `no le dijo que le pasa a su mesa: «${dicho}»`);
    return `«${dicho.slice(0, 260)}…»; el panel lleva a ${panel}; publicar dice que esta inactivo: ${Boolean(letrero)}`;
  });

  await paso("Olga lo prende otra vez: sus datos siguen y vuelve a mostrar su mesa", E, async () => {
    falta(!una(`select es_vendedor from public.profiles where id = ${lit(oficina.id)}`).es_vendedor);
    await E.ir("/perfil");
    await E.page.getByRole("link", { name: /Empieza a vender/ }).filter({ visible: true }).first().click();
    await h1(E, "¿Qué vendes?").waitFor();
    const categoria = await E.page.locator('input[name="seller-category"]:checked').getAttribute("value").catch(() => "ninguna");
    const vistas = [];
    let nombre = "";
    for (let i = 0; i < 8 && E.ruta.startsWith("/empezar-a-vender"); i++) {
      const cual = await titular(E);
      vistas.push(cual);
      if (await E.page.locator("#nombre-negocio").count()) nombre = await E.page.locator("#nombre-negocio").inputValue();
      const sigue = E.page.getByRole("button", { name: /^(Continuar|Activar y entrar)$/ });
      const encendido = await hasta(() => sigue.isEnabled(), "x", 3_000).then(() => true, () => false);
      await (encendido ? sigue : boton(E, "Omitir")).click();
      await hasta(async () => !E.ruta.startsWith("/empezar-a-vender") || (await titular(E)) !== cual, `se quedo en «${cual}»`, 40_000);
    }
    await E.quieta();
    const p = una(`select es_vendedor, seller_type, nombre_negocio from public.profiles where id = ${lit(oficina.id)}`);
    await E.ir("/seller/listings");
    await E.page.getByRole("button", { name: "Mostrar publicación" }).first().click();
    await hasta(async () => porId(M.id).estatus === "disponible", "su mesa no se pudo volver a mostrar");
    exigir(p.es_vendedor && p.seller_type === "business" && p.nombre_negocio === "Taller de Olga", `quedo ${JSON.stringify(p)}`);
    exigir(categoria === "muebles" && nombre === "Taller de Olga", `al prenderlo otra vez la categoria es «${categoria}» y el nombre «${nombre}»`);
    return vistas.join(" → ");
  });

  // ─── Lo que nadie espera: textos sin espacios y cifras enormes ────────────────
  await paso("Un titulo de 120 letras sin espacios, un precio de millones y un enlace larguisimo caben", B, async () => {
    const titulo = `Supercalifragilistico${"MuebleDeRoble".repeat(9)}`.slice(0, 118) + SUF;
    const cosa = publicacionDe(casual, { titulo, precio: 99999999, categoria: "hogar", extra: { descripcion: lit(`Mira más en https://ejemplo.invalid/${"catalogo-de-muebles".repeat(9)}`) } });
    const ruta = `/${cosa.categoria}/${cosa.slug}`;
    const malos = [];
    const mirar = async (t, nombre, donde) => {
      await t.ir(donde);
      const r = await t.revisar(nombre, { completa: false });
      const cortadas = await seCortan(t);
      if (r.sobra > 0) malos.push(`${nombre} se sale ${r.sobra}px (${r.culpables.slice(0, 2).join(" | ")})`);
      if (cortadas.length) malos.push(`${nombre}: ${cortadas.join("; ")}`);
    };
    try {
      await saleEn(B, "/", ruta, true, 12_000);
      await mirar(B, "larga-inicio", "/");
      await mirar(B, "larga-busqueda", "/buscar?q=Supercalifragilistico");
      await mirar(B, "larga-ficha", ruta);
      await mirar(B, "larga-tienda", `/vendedor/${casual.id}`);
      await mirar(C, "larga-mis-publicaciones", "/seller/listings");
      await mirar(C, "larga-editar", `/vender/${cosa.id}/editar`);
      await mirar(E, "pc-larga-ficha", ruta);
      await mirar(E, "pc-larga-busqueda", "/buscar?q=Supercalifragilistico");
    } finally {
      psql(`update public.products_services set estatus = 'eliminado' where id = ${lit(cosa.id)};`);
    }
    exigir(!malos.length, malos.join(" || "));
  });

  // ─── Modo oscuro ──────────────────────────────────────────────────────────────
  const K = await telefono("Carla de noche", { tema: "dark" });
  await paso("En modo oscuro, publicar, la ficha y el panel se leen", K, async () => {
    await K.ir("/login?next=%2Fvender");
    await K.entrar(casual);
    const oscuro = await K.page.evaluate(() => document.documentElement.className);
    exigir(/\bdark\b/.test(oscuro), `el modo oscuro no encendio: ${oscuro}`);
    const malos = [];
    const mirar = async (nombre) => {
      await K.revisar(`oscuro-${nombre}`);
      for (const m of await pocoContraste(K)) malos.push(`${nombre}: ${m}`);
    };
    await K.page.locator("form[data-navigation-ready]").waitFor();
    await elegirCategoria(K, "postre", "Dulces y Postres");
    await tocarPublicar(K);
    await mirar("publicar");
    await K.ir(P.ruta);
    await mirar("ficha");
    await K.ir("/seller");
    await mirar("panel");
    await K.ir("/seller/listings");
    await mirar("mis-publicaciones");
    await K.ir("/perfil/editar");
    await mirar("editar-perfil");
    for (const [i, ruta] of EDITAR.entries()) {
      await K.ir(ruta);
      await mirar(`editar-perfil-${i + 1}`);
    }
    exigir(!malos.length, `casi no se lee: ${malos.slice(0, 14).join(" | ")}`);
    return oscuro;
  });
  await paso("De dia tambien se lee todo", C, async () => {
    const malos = [];
    for (const [t, nombre, ruta] of [[C, "publicar", "/vender"], [C, "ficha", P.ruta], [C, "panel", "/seller"], [C, "mis-publicaciones", "/seller/listings"], [C, "editar-perfil", "/perfil/editar"], ...EDITAR.map((ruta, i) => [C, `editar-perfil-${i + 1}`, ruta]), [N, "ventas", "/seller/ventas"], [N, "cupones", "/seller/cupones"], [N, "estadisticas", "/seller/analytics"], [N, "ficha de servicio", S.ruta]]) {
      await t.ir(ruta);
      for (const m of await pocoContraste(t)) malos.push(`${nombre}: ${m}`);
    }
    exigir(!malos.length, `casi no se lee: ${malos.slice(0, 16).join(" | ")}`);
  });

  await paso("Nadia elimina un servicio con citas por venir: se le dice, y la gente se entera", N, async () => {
    const cuantas = citasDe(S.id).filter((c) => c.status === "confirmed").length;
    falta(cuantas);
    const desde = psql("select now();");
    await N.ir(S.ruta);
    await opcion(N, "Eliminar publicación");
    const pregunta = N.page.getByRole("dialog", { name: "¿Eliminar esta publicación?" });
    await pregunta.waitFor();
    // Las cuenta al abrir la pregunta: el aviso llega un momento despues.
    const abierta = Date.now();
    const llego = await pregunta.getByRole("status").waitFor({ timeout: 10_000 }).then(() => true, () => false);
    console.log(`      el aviso de las citas ${llego ? `llego a los ${Date.now() - abierta} ms` : "no llego en 10 s"}`);
    await N.revisar("eliminar-con-citas");
    const dice = limpio(await pregunta.innerText());
    await pregunta.getByRole("button", { name: "Eliminar publicación" }).click();
    await hasta(async () => porId(S.id).estatus === "eliminado", "no se elimino", 25_000);
    await N.quieta();
    const quedan = citasDe(S.id).map((c) => c.status);
    const avisos = filas(`select titulo, mensaje from public.notifications where user_id = ${lit(compra.id)} and created_at >= ${lit(desde)}::timestamptz`);
    await B.ir("/citas");
    await B.revisar("citas-de-algo-eliminado");
    const lista = await B.textoVisible("main");
    await N.ir("/citas");
    await ver(N, "citas de Nadia tras eliminar", "main", 1_500);
    exigir(/cita/i.test(dice), `la pregunta solo dice «${dice}»; quedan ${quedan.join(", ")}; avisos a Bruno: ${JSON.stringify(avisos)}; Bruno sigue leyendo: ${lista.slice(0, 260)}`);
    return dice;
  });
  await K.cerrar();
} finally {
  const fallas = escribirResumen();
  await navegador.close();
  process.exitCode = fallas ? 1 : 0;
}
