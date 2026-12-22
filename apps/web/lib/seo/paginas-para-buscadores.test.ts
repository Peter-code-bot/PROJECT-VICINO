/**
 * robots.txt y sitemap.xml: lo que un buscador recibe sin sesion.
 *
 * Antes /robots.txt pasaba por el proxy, que lo trataba como una pagina
 * privada mas y lo mandaba a /login; y no habia mapa del sitio. Aqui se
 * vigilan las tres piezas:
 *
 *   1. El matcher de proxy.ts, compilado con el codigo de Next: las dos
 *      direcciones, y solo ellas, quedan fuera del proxy.
 *   2. Lo que Next sirve: app/robots.ts y app/sitemap.ts, pasados por las
 *      mismas funciones con que Next escribe el texto y el XML.
 *   3. Que nada de lo que se deja leer pide sesion: cada regla se compara con
 *      requiereSesion() y con las paginas que hay de verdad en app/.
 *
 * No cubre la respuesta HTTP de un servidor arrancado: eso se mira en la vista
 * previa (las dos direcciones contestan 200 sin cookies).
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import type * as TS from "typescript";
import type { MetadataRoute } from "next";
import robots from "../../app/robots";
import sitemap from "../../app/sitemap";
import { requiereSesion } from "../auth/acceso-invitado";
import { WEB } from "../pruebas/cargar-real";
import { PAGINAS_DEL_MAPA, PATRON_DE_EVENTOS, RECURSOS, ROBOTS_DE_TARJETA } from "./paginas-para-buscadores";

const requireWeb = createRequire(path.join(WEB, "package.json"));
const ORIGEN = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";
// Sinteticos: el repo es publico y no lleva ids ni tokens reales.
const COMUNIDAD = "00000000-0000-4000-8000-0000000000c1";
const EVENTO = "00000000-0000-4000-8000-0000000000e1";
const TOKEN_INVITACION = "ab".repeat(32);

// ---------------------------------------------------------------------------
// El matcher de proxy.ts, compilado como lo compila Next (igual que en
// lib/navigation/ruta-de-ficha.test.ts).
function matcherDeProxy(): string[] {
  const ts = requireWeb("typescript") as typeof TS;
  const archivo = path.join(WEB, "proxy.ts");
  const fuente = ts.createSourceFile(archivo, readFileSync(archivo, "utf8"), ts.ScriptTarget.Latest, true);
  for (const sentencia of fuente.statements) {
    if (!ts.isVariableStatement(sentencia)) continue;
    for (const declaracion of sentencia.declarationList.declarations) {
      const valor = declaracion.initializer;
      if (!ts.isIdentifier(declaracion.name) || declaracion.name.text !== "config") continue;
      if (!valor || !ts.isObjectLiteralExpression(valor)) continue;
      for (const propiedad of valor.properties) {
        if (!ts.isPropertyAssignment(propiedad) || !ts.isIdentifier(propiedad.name)) continue;
        if (propiedad.name.text !== "matcher" || !ts.isArrayLiteralExpression(propiedad.initializer)) continue;
        return propiedad.initializer.elements.map((elemento) => {
          if (!ts.isStringLiteral(elemento)) throw new Error("config.matcher tiene que ser una lista de cadenas literales");
          return elemento.text;
        });
      }
    }
  }
  throw new Error("proxy.ts no exporta config.matcher");
}

// Internos de Next, no API publica. Si una version los mueve, esto falla al
// cargar: es la señal para buscar el reemplazo, no para borrar la prueba.
const { getMiddlewareMatchers } = requireWeb("next/dist/build/analysis/get-page-static-info.js") as {
  getMiddlewareMatchers(matcher: string[], nextConfig: object): unknown[];
};
const { getMiddlewareRouteMatcher } = requireWeb("next/dist/shared/lib/router/utils/middleware-route-matcher.js") as {
  getMiddlewareRouteMatcher(matchers: unknown[]): (ruta: string, req: object, query: object) => boolean;
};
const { resolveRobots, resolveSitemap } = requireWeb("next/dist/build/webpack/loaders/metadata/resolve-route-data.js") as {
  resolveRobots(datos: MetadataRoute.Robots): string;
  resolveSitemap(datos: MetadataRoute.Sitemap): string;
};

const correElProxy = getMiddlewareRouteMatcher(getMiddlewareMatchers(matcherDeProxy(), {}));
const pasaPorElProxy = (ruta: string) => correElProxy(ruta, { headers: {} }, {});

// ---------------------------------------------------------------------------
// robots.txt tal como lo escribe Next, y leido como lo lee un buscador
// (RFC 9309): cada robot sigue el grupo que lo nombra y, si ninguno lo nombra,
// el de `*`; dentro del grupo gana la regla mas larga que case; `*` es
// cualquier cosa y `$`, el final de la direccion. En empate gana Allow.
const TEXTO_ROBOTS = resolveRobots(robots());

interface Regla {
  permite: boolean;
  patron: string;
}
interface Grupo {
  agentes: string[];
  reglas: Regla[];
}
function gruposDe(texto: string): Grupo[] {
  const grupos: Grupo[] = [];
  let actual: Grupo | null = null;
  for (const linea of texto.split("\n")) {
    const [, clave = "", valor = ""] = /^(User-Agent|Allow|Disallow):\s*(\S+)\s*$/i.exec(linea) ?? [];
    if (!clave) continue;
    if (clave.toLowerCase() === "user-agent") {
      // Varias lineas User-Agent seguidas nombran el mismo grupo.
      if (!actual || actual.reglas.length > 0) grupos.push((actual = { agentes: [], reglas: [] }));
      actual.agentes.push(valor.toLowerCase());
    } else if (actual) {
      actual.reglas.push({ permite: clave.toLowerCase() === "allow", patron: valor });
    }
  }
  return grupos;
}
function casa(patron: string, ruta: string): boolean {
  const hastaElFinal = patron.endsWith("$");
  const cuerpo = (hastaElFinal ? patron.slice(0, -1) : patron)
    .split("*")
    .map((trozo) => trozo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${cuerpo}${hastaElFinal ? "$" : ""}`).test(ruta);
}
const GRUPOS = gruposDe(TEXTO_ROBOTS);
const reglasPara = (agente: string): Regla[] =>
  (GRUPOS.find((grupo) => grupo.agentes.includes(agente.toLowerCase())) ?? GRUPOS.find((grupo) => grupo.agentes.includes("*")))?.reglas ?? [];
/** Las reglas de un buscador cualquiera: el grupo de `*`. */
const REGLAS = reglasPara("*");
function seDejaLeer(ruta: string, agente = "Googlebot"): boolean {
  const candidatas = reglasPara(agente).filter((regla) => casa(regla.patron, ruta)).sort(
    (a, b) => b.patron.length - a.patron.length || Number(b.permite) - Number(a.permite),
  );
  return candidatas[0]?.permite ?? true;
}

/** Las paginas que hay de verdad en app/, sin las de segmento dinamico. */
function paginasFijasDeLaApp(): string[] {
  const rutas: string[] = [];
  const recorrer = (carpeta: string, segmentos: string[]) => {
    for (const entrada of readdirSync(carpeta, { withFileTypes: true })) {
      if (entrada.isDirectory()) {
        if (entrada.name.startsWith("_") || entrada.name.startsWith("@") || entrada.name.startsWith("[")) continue;
        const esGrupo = entrada.name.startsWith("(") && entrada.name.endsWith(")");
        recorrer(path.join(carpeta, entrada.name), esGrupo ? segmentos : [...segmentos, entrada.name]);
      } else if (entrada.name === "page.tsx") {
        rutas.push(`/${segmentos.join("/")}`);
      }
    }
  };
  recorrer(path.join(WEB, "app"), []);
  return rutas.sort();
}
const PAGINAS_FIJAS = paginasFijasDeLaApp();

// ---------------------------------------------------------------------------

test("robots.txt y sitemap.xml no pasan por el proxy: nada los manda a /login", () => {
  assert.equal(pasaPorElProxy("/robots.txt"), false, "/robots.txt pasa por el proxy y, sin sesion, acaba en /login");
  assert.equal(pasaPorElProxy("/sitemap.xml"), false, "/sitemap.xml pasa por el proxy y, sin sesion, acaba en /login");
});

test("solo salen del proxy esas dos direcciones exactas: lo que se les parece sigue pidiendo sesion", () => {
  for (const ruta of ["/robots.txt/x", "/robots.txtx", "/robots", "/sitemap.xml/x", "/sitemap.xml.bak", "/sitemap", "/x/robots.txt", "/admin/sitemap.xml"]) {
    assert.equal(pasaPorElProxy(ruta), true, `${ruta} se salta el proxy`);
    assert.equal(requiereSesion(ruta), true, `${ruta} no exige sesion`);
  }
});

test("Next sirve las dos: app/robots.ts y app/sitemap.ts existen y escriben un texto y un XML validos", () => {
  assert.equal(existsSync(path.join(WEB, "app", "robots.ts")), true);
  assert.equal(existsSync(path.join(WEB, "app", "sitemap.ts")), true);
  // Un archivo en public/ con el mismo nombre taparia la ruta.
  assert.equal(existsSync(path.join(WEB, "public", "robots.txt")), false);
  assert.equal(existsSync(path.join(WEB, "public", "sitemap.xml")), false);

  assert.match(TEXTO_ROBOTS, /^User-Agent: \*\n/);
  assert.equal(TEXTO_ROBOTS.includes(`\nSitemap: ${ORIGEN}/sitemap.xml\n`), true, TEXTO_ROBOTS);

  const xml = resolveSitemap(sitemap());
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset /);
  assert.equal(xml.trimEnd().endsWith("</urlset>"), true);
});

test("robots.txt cierra todo y abre solo lo apuntado: no nombra ninguna ruta privada", () => {
  assert.deepEqual(REGLAS.filter((regla) => !regla.permite), [{ permite: false, patron: "/" }], "la unica regla que cierra es Disallow: /");
  assert.deepEqual(
    REGLAS.filter((regla) => regla.permite).map((regla) => regla.patron),
    [...PAGINAS_DEL_MAPA.map((ruta) => `${ruta}$`), PATRON_DE_EVENTOS, ...RECURSOS],
  );
  assert.deepEqual(GRUPOS.map((grupo) => grupo.agentes.length), [1, ROBOTS_DE_TARJETA.length], "hay dos grupos: el general y el de las tarjetas");
  for (const privada of ["admin", "seller", "chat", "pagar", "pagos", "unirse", "perfil", "vender", "configuracion", "notificaciones", "api", "auth"]) {
    assert.equal(new RegExp(`/${privada}\\b`).test(TEXTO_ROBOTS), false, `robots.txt nombra /${privada}`);
    assert.equal(new RegExp(`/${privada}\\b`).test(resolveSitemap(sitemap())), false, `sitemap.xml nombra /${privada}`);
  }
});

test("ninguna pagina de la app que pida sesion se deja leer", () => {
  assert.ok(PAGINAS_FIJAS.length > 40, `solo encontre ${PAGINAS_FIJAS.length} paginas: la lectura de app/ se rompio`);
  for (const ruta of ["/admin", "/chat", "/perfil", "/vender", "/buscar"]) {
    assert.equal(PAGINAS_FIJAS.includes(ruta), true, `${ruta} ya no es una pagina: actualiza esta prueba`);
  }
  const abiertasDeMas = PAGINAS_FIJAS.filter((ruta) => seDejaLeer(ruta) && requiereSesion(ruta));
  assert.deepEqual(abiertasDeMas, [], "robots.txt deja leer paginas que piden sesion");
});

test("lo que cuelga de una pagina abierta, lo privado con segmento dinamico y las invitaciones quedan cerrados", () => {
  for (const ruta of [
    "/admin/users",
    "/admin/moderation/reportes",
    "/chat/00000000-0000-4000-8000-000000000001",
    "/pagar/00000000-0000-4000-8000-000000000002",
    `/comunidades/unirse/${TOKEN_INVITACION}`,
    "/comunidades",
    `/comunidades/${COMUNIDAD}`,
    `/comunidades/${COMUNIDAD}/miembros`,
    "/comida/publicacion-de-prueba-0a1b2c",
    "/vendedor/00000000-0000-4000-8000-000000000003",
    "/login/otra-cosa",
    "/login?next=%2Fadmin",
    "/?feed=siguiendo",
    "/forgot-password",
    "/api/session/datos",
    "/auth/callback-server",
  ]) {
    assert.equal(seDejaLeer(ruta), false, `robots.txt deja leer ${ruta}`);
  }
});

test("lo que se deja leer abre sin sesion: las paginas apuntadas, el evento publico y lo que una pagina necesita para pintarse", () => {
  for (const ruta of PAGINAS_DEL_MAPA) {
    assert.equal(seDejaLeer(ruta), true, `robots.txt cierra ${ruta}`);
    assert.equal(requiereSesion(ruta), false, `${ruta} pide sesion: ya no puede ir en robots.txt`);
    assert.equal(PAGINAS_FIJAS.includes(ruta), true, `${ruta} no es una pagina de la app`);
  }
  for (const ruta of [`/comunidades/${COMUNIDAD}/eventos/${EVENTO}`, `/comunidades/${COMUNIDAD}/eventos/${EVENTO}/calendario`]) {
    assert.equal(seDejaLeer(ruta), true, `robots.txt cierra ${ruta}`);
    assert.equal(requiereSesion(ruta), false, `${ruta} pide sesion: el patron de eventos ya no puede ir en robots.txt`);
  }
  for (const recurso of ["/_next/static/chunks/main-app-281413b9ea418d45.js", "/_next/static/css/a.css", "/_next/image?url=%2Fog-image.jpg&w=640&q=75", "/icons/icon-192.png", "/og-image.jpg", "/apple-touch-icon.png", "/manifest.json"]) {
    assert.equal(seDejaLeer(recurso), true, `robots.txt cierra ${recurso}`);
    const [sinParametros = ""] = recurso.split("?");
    assert.equal(pasaPorElProxy(sinParametros), false, `${recurso} pasa por el proxy: sin sesion no se serviria`);
  }
});

test("los verificadores de enlaces de Android y iPhone pueden leer sus dos archivos de /.well-known", () => {
  for (const archivo of ["/.well-known/assetlinks.json", "/.well-known/apple-app-site-association"]) {
    assert.equal(seDejaLeer(archivo), true, `robots.txt cierra ${archivo}: los enlaces dejarian de abrir la app`);
    assert.equal(pasaPorElProxy(archivo), false, `${archivo} pasa por el proxy: sin sesion no se serviria`);
    assert.equal(existsSync(path.join(WEB, "public", archivo)), true, `${archivo} ya no esta en public/`);
  }
});

test("quien solo arma la tarjeta de un enlace puede leerlo; un buscador, no", () => {
  const publicacion = "/comida/publicacion-de-prueba-0a1b2c";
  assert.deepEqual(GRUPOS[1]?.agentes, ROBOTS_DE_TARJETA.map((agente) => agente.toLowerCase()));
  assert.deepEqual(GRUPOS[1]?.reglas, [{ permite: true, patron: "/" }], "el grupo de las tarjetas solo abre: no cierra ni nombra nada");
  for (const agente of ROBOTS_DE_TARJETA) {
    assert.equal(seDejaLeer(publicacion, agente), true, `${agente} no puede leer el enlace de una publicacion: no saldria su tarjeta`);
    assert.equal(seDejaLeer("/", agente), true);
  }
  for (const buscador of ["Googlebot", "bingbot", "*"]) {
    assert.equal(seDejaLeer(publicacion, buscador), false, `${buscador} puede leer una publicacion, que pide sesion`);
  }
  // No abre nada nuevo: esa direccion sigue pasando por el proxy y pidiendo sesion.
  assert.equal(pasaPorElProxy(publicacion), true);
  assert.equal(requiereSesion(publicacion), true);
});

test("el mapa del sitio lleva solo las paginas que abren sin sesion, una vez cada una y bajo el dominio publico", () => {
  const urls = sitemap().map((entrada) => entrada.url);
  assert.deepEqual(urls, PAGINAS_DEL_MAPA.map((ruta) => new URL(ruta, ORIGEN).href));
  assert.equal(new Set(urls).size, urls.length);
  assert.deepEqual([...PAGINAS_DEL_MAPA], ["/", "/login", "/register", "/privacidad", "/terminos", "/eliminar-cuenta", "/centro-de-ayuda"]);
  for (const url of urls) {
    const { origin, pathname, search } = new URL(url);
    assert.equal(origin, new URL(ORIGEN).origin);
    assert.equal(search, "");
    assert.equal(requiereSesion(pathname), false, `${pathname} pide sesion: no puede ir en el mapa`);
    assert.equal(PAGINAS_FIJAS.includes(pathname), true, `${pathname} no es una pagina de la app`);
    assert.equal(seDejaLeer(pathname), true, `${pathname} va en el mapa y robots.txt la cierra`);
  }
});
