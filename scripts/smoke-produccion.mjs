#!/usr/bin/env node
/**
 * Smoke de produccion que mira CONTENIDO, no solo codigos de estado.
 *
 *   node scripts/smoke-produccion.mjs
 *   node scripts/smoke-produccion.mjs --url https://vicinomarket.com
 *
 * POR QUE EXISTE, Y ES UNA LECCION PAGADA. El 26-ago-2026 una migracion mia
 * duplico search_nearby_products_v4 (CREATE OR REPLACE anadiendo un parametro
 * crea una SOBRECARGA, no reemplaza). PostgREST empezo a devolver 300 PGRST203
 * y el feed de inicio, el universitario, "Cerca de ti" y el cargar-mas
 * quedaron caidos.
 *
 * El smoke de entonces comprobo que / devolvia 200. Y devolvia 200: la pagina
 * cargaba perfecta y pintaba "No hay vendedores cerca de ti" con la base llena.
 * Un 200 no dice absolutamente nada sobre si la pagina hace su trabajo.
 *
 * De ahi la forma de este archivo: cada comprobacion declara algo que TIENE que
 * aparecer en el HTML, y a veces algo que NO puede aparecer. El caso del feed
 * lleva la cookie de ubicacion, porque sin ella la home no ejerce el RPC que se
 * rompio.
 *
 * Una comprobacion tambien puede declarar `redirigeA`: entonces NO se sigue la
 * redireccion y lo que se exige es el 3xx con ese destino. Hace falta porque
 * desde el muro de sesion (proxy.ts, commit 269b926) /buscar manda a los
 * invitados a /login, y seguir la redireccion a ciegas hacia que el smoke
 * evaluara el HTML del login creyendo que era el de la busqueda: dos rojos
 * falsos durante semanas (21-oct-2026). Un smoke sin sesion no puede ver
 * resultados de busqueda; lo que si puede comprobar es que el muro existe y
 * que conserva la busqueda en `next` para despues del login.
 *
 * En las API el codigo de estado SI es el contrato, y por eso una comprobacion
 * puede declarar `estado`: se exige ese codigo exacto ademas del cuerpo (o del
 * destino, junto con `redirigeA`). `nota` se imprime solo si falla, para decir
 * que hacer cuando el rojo es un cambio a proposito y no una caida.
 *
 * Sale 0 si todo pasa, 1 si algo falla.
 */

import fs from 'node:fs';

const BASE_POR_DEFECTO = 'https://vicinomarket.com';

/**
 * Version vigente del Aviso, leida del mismo archivo que pinta la pagina
 * (packages/shared/src/constants/privacy.ts). Fijarla aqui a mano hacia que el
 * smoke diera rojo en cada subida de version (2.2 -> 2.3, 8-nov-2026).
 */
const AVISO_VERSION = (() => {
  const texto = fs.readFileSync(new URL('../packages/shared/src/constants/privacy.ts', import.meta.url), 'utf8');
  const m = /AVISO_PRIVACIDAD_VERSION = "([0-9]+\.[0-9]+)"/.exec(texto);
  if (!m) throw new Error('No encontre AVISO_PRIVACIDAD_VERSION en packages/shared/src/constants/privacy.ts');
  return m[1];
})();

/** Puebla centro. Sin cookie de ubicacion la home no llama al RPC del feed. */
const COOKIE_UBICACION = 'vicino_location=19.0414,-98.2063; vicino_radius=25000';

const COMPROBACIONES = [
  {
    nombre: 'home con ubicacion: el feed trae productos',
    ruta: '/',
    cookie: COOKIE_UBICACION,
    // Lo que de verdad demuestra que el feed vive: hay media de producto.
    debe: [/product-media/],
    // Y el estado vacio es justo lo que se pinto durante el incidente.
    nunca: [/No hay vendedores cerca de ti/],
  },
  {
    nombre: 'buscar sin sesion: el muro manda al login y conserva la busqueda',
    ruta: '/buscar?q=sandia',
    // Antes esta comprobacion esperaba el titulo de un anuncio real. Con el muro
    // de sesion un invitado nunca ve resultados: lo que tiene que pasar es un
    // 307 a /login con la busqueda entera en `next`.
    redirigeA: /^\/login\?next=%2Fbuscar%3Fq%3Dsandia$/,
  },
  {
    nombre: 'buscar sin sesion: el login al que manda conserva el destino',
    ruta: '/buscar?q=gomitas',
    // Esta si sigue la redireccion: comprueba que la pagina de login existe,
    // pide contrasena y lleva `next` con la busqueda para volver tras entrar.
    debe: [/type="password"/, /next=%2Fbuscar%3Fq%3Dgomitas/],
  },
  {
    nombre: 'aviso de privacidad publicado y versionado',
    ruta: '/privacidad',
    // El `<!-- -->` no es adorno: React lo intercala entre el texto estatico y
    // el valor interpolado. Sin contemplarlo, esta comprobacion daba rojo con la
    // pagina perfectamente bien — y un chequeo que grita en falso es un chequeo
    // que alguien acaba apagando.
    debe: [
      new RegExp(String.raw`[Vv]ersi[oó]n\s*(?:<!--\s*-->)?\s*` + AVISO_VERSION.replace('.', String.raw`\.`)),
      /credencial de estudiante/,
      // Seccion 4.6 (Aviso 2.3): los enlaces y redes que publica el Vendedor.
      /Datos de contacto y redes sociales que el Vendedor decide publicar/,
    ],
  },
  {
    nombre: 'terminos publicados',
    ruta: '/terminos',
    debe: [/[Tt].rminos/],
  },
  {
    nombre: 'canonical apunta al dominio bueno',
    ruta: '/privacidad',
    debe: [/<link rel="canonical" href="https:\/\/vicinomarket\.com\/privacidad"\/?>/],
  },
  {
    nombre: 'rankings responde con contenido',
    ruta: '/rankings',
    debe: [/[Rr]anking/],
  },
  {
    nombre: 'los enlaces de vendedor no apuntan a la ruta muerta /tienda/',
    ruta: '/',
    cookie: COOKIE_UBICACION,
    nunca: [/href="\/tienda\//],
  },
];

/**
 * Wallet y lealtad, sin sesion (docs/LEALTAD-WALLET-2026-10-20.md, seccion
 * «Comprobado en produccion»). Bloque aparte y al final. En las API se exige
 * estado Y cuerpo: un 503 o un 401 solos no distinguen el caso esperado de
 * otra falla con el mismo codigo.
 */
const COMPROBACIONES_WALLET = [
  {
    nombre: 'Apple Wallet apagado: el pase responde 503 apple_wallet_no_configurado',
    // UUID nulo: bien formado (con otro id la ruta da 404 antes de mirar la
    // configuracion) y sin membresia detras. Apagado, ni consulta la base.
    ruta: '/api/wallet/apple/pase/00000000-0000-0000-0000-000000000000',
    estado: 503,
    debe: [/"error":"apple_wallet_no_configurado"/],
    nota:
      'Si Apple Wallet se encendio A PROPOSITO, un invitado recibe 401 {"ok":false}: cambiar este caso a ' +
      'estado 401 y quitar el error del cuerpo. Un 401 sin que nadie lo encendiera quiere decir que las ' +
      'variables APPLE_WALLET_* quedaron completas en Production.',
  },
  {
    nombre: 'cron de Wallet sin secreto: 401 unauthorized (CRON_SECRET puesto)',
    // Nunca se manda el secreto. Sin CRON_SECRET en Vercel la ruta responderia
    // 500 "CRON_SECRET not configured" (apps/web/app/api/cron/wallet-sync/route.ts).
    ruta: '/api/cron/wallet-sync',
    estado: 401,
    debe: [/"error":"unauthorized"/],
    nunca: [/CRON_SECRET not configured/],
  },
  {
    nombre: 'tarjetas sin sesion: 307 al login, que conserva el destino',
    ruta: '/tarjetas',
    estado: 307,
    redirigeA: /^\/login\?next=%2Ftarjetas$/,
  },
  {
    nombre: 'panel de lealtad sin sesion: 307 al login, que conserva el destino',
    ruta: '/seller/lealtad',
    estado: 307,
    redirigeA: /^\/login\?next=%2Fseller%2Flealtad$/,
  },
];

const traer = async (url, cookie, sinSeguir = false) => {
  const res = await fetch(url, {
    headers: cookie ? { Cookie: cookie } : {},
    redirect: sinSeguir ? 'manual' : 'follow',
  });
  return { status: res.status, html: await res.text(), location: res.headers.get('location') };
};

/**
 * Ruta y query del destino de una redireccion, venga relativo (`/login?...`,
 * como lo manda proxy.ts) o absoluto (`https://vicinomarket.com/login?...`).
 */
const destinoRelativo = (location, base) => {
  if (!location) return '';
  try {
    const u = new URL(location, base);
    return u.pathname + u.search;
  } catch {
    return location;
  }
};

const main = async () => {
  const args = process.argv.slice(2);
  const i = args.indexOf('--url');
  const base = i !== -1 ? args[i + 1] : BASE_POR_DEFECTO;

  const todas = [...COMPROBACIONES, ...COMPROBACIONES_WALLET];
  let fallos = 0;
  for (const c of todas) {
    const url = base + c.ruta;
    let html = '';
    let status = 0;
    let location = null;
    try {
      ({ status, html, location } = await traer(url, c.cookie, Boolean(c.redirigeA)));
    } catch (error) {
      console.log(`FALLA  ${c.nombre}\n       no se pudo pedir ${url}: ${error.message}`);
      fallos++;
      continue;
    }

    if (c.redirigeA) {
      const destino = destinoRelativo(location, base);
      const estadoOk = c.estado === undefined ? status >= 300 && status < 400 : status === c.estado;
      if (estadoOk && c.redirigeA.test(destino)) {
        console.log(`OK     ${c.nombre}`);
      } else {
        fallos++;
        console.log(`FALLA  ${c.nombre}   (HTTP ${status}, Location: ${destino || '(sin Location)'})`);
        console.log(`       esperaba ${c.estado ?? '3xx'} a ${c.redirigeA}`);
        if (c.nota) console.log(`       nota:   ${c.nota}`);
      }
      continue;
    }

    const faltan = (c.debe ?? []).filter((re) => !re.test(html));
    const sobran = (c.nunca ?? []).filter((re) => re.test(html));
    const estadoMal = c.estado !== undefined && status !== c.estado;

    if (faltan.length === 0 && sobran.length === 0 && !estadoMal) {
      console.log(`OK     ${c.nombre}`);
      continue;
    }

    fallos++;
    console.log(`FALLA  ${c.nombre}   (HTTP ${status}, ${html.length} bytes)`);
    if (estadoMal) console.log(`       estado: esperaba HTTP ${c.estado}`);
    for (const re of faltan) console.log(`       falta:  ${re}`);
    for (const re of sobran) console.log(`       sobra:  ${re}`);
    if (c.nota) console.log(`       nota:   ${c.nota}`);
  }

  console.log(
    fallos === 0
      ? `\n${todas.length} comprobaciones, todas en verde.\n`
      : `\n${fallos} de ${todas.length} en rojo.\n`,
  );
  process.exit(fallos === 0 ? 0 : 1);
};

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
