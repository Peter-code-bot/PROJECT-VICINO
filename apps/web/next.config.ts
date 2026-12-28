import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { withSentryConfig } from "@sentry/nextjs";
import type { NextConfig } from "next";
import withPWAInit from "@ducanh2912/next-pwa";
import bundleAnalyzer from "@next/bundle-analyzer";

// ---------------------------------------------------------------------------
// Identidad de los despliegues para Sentry.
//
// EL PROBLEMA QUE RESUELVE. Ni las tres Sentry.init ni withSentryConfig
// declaraban `release`. Sin release, Sentry agrupa todo bajo una version que se
// inventa el SDK y que no esta ligada a ningun commit, asi que la pregunta
// operativa -- "que eventos son NUEVOS en este despliegue" -- no se puede
// contestar, y una alerta despues de una migracion o una rotacion de claves no
// distingue lo que rompiste hoy de lo que llevaba semanas fallando.
//
// WEB: el SHA del commit que Vercel ya expone. No hace falta configurar nada.
const RELEASE_WEB = process.env.VERCEL_GIT_COMMIT_SHA ?? "local";

// El HTML de navegacion NO se cachea. Es el punto 0 del plan de onboarding, y
// es un arreglo independiente de el.
//
// Por defecto next-pwa mete la navegacion en tres cachES NetworkFirst
// —"pages", "pages-rsc" y "pages-rsc-prefetch"— con maxAgeSeconds: 86400 y sin
// networkTimeoutSeconds. Ninguna de las tres es inofensiva aqui: cuando la red
// falla o tarda, sirven el HTML de hasta 24 h de antes, y ese HTML apunta a
// chunks de JS que el deploy siguiente ya borro. El resultado no es "la app un
// poco desactualizada": es pantalla en blanco por un 404 de chunk. Por eso
// tambien se apagan cacheStartUrl Y dynamicStartUrl, que entre las dos ponen
// una entrada "start-url" NetworkFirst y se comerian el home —justo la
// pantalla mas importante— antes de llegar a las reglas de abajo.
//
// HACEN FALTA LAS DOS, y no es redundancia: comprobado en el sw.js generado.
// La documentacion del paquete dice que dynamicStartUrl solo aplica "cuando
// cacheStartUrl es true", pero su implementacion registra la ruta mirando
// UNICAMENTE dynamicStartUrl. Con cacheStartUrl: false a solas, el sw.js
// seguia trayendo registerRoute("/", NetworkFirst, "start-url") por delante de
// todo lo demas — o sea el home cacheado, que es justo lo que se venia a
// arreglar. cacheStartUrl gobierna el precache; dynamicStartUrl, la ruta.
//
// EL CAMBIO TIENE UN COSTE, y conviene tenerlo escrito: navegar sin red deja
// de mostrar la ultima pagina vista. Se acepta porque una pantalla en blanco
// intermitente estando ONLINE es peor que un error honesto estando offline, y
// porque la app ya avisa de la falta de red por su cuenta (OfflineDetector en
// app/layout.tsx). Los estaticos —JS, CSS, imagenes, fuentes— siguen cacheados
// igual: aqui solo se toca el documento. El "error honesto" es public/offline.html
// (ver la regla "pages" abajo), no la pagina de error del navegador.
//
// extendDefaultRuntimeCaching: true es OBLIGATORIO, no cosmetico. Su valor por
// defecto es false, y con false pasar `runtimeCaching` REEMPLAZA la lista
// entera de defaults en vez de completarla: se perderia el cacheado de todos
// los estaticos de golpe. Con true, una entrada con el mismo `cacheName` que
// una default la sobreescribe y el resto se conserva intacto.
//
// OJO AL TOCAR LOS urlPattern DE ABAJO: workbox NO los ejecuta aqui, los
// SERIALIZA con .toString() y los escribe dentro de sw.js. O sea que cada
// matcher tiene que bastarse a si mismo. Cualquier cosa que venga del ambito
// de este archivo —un helper, una constante, un import— existe al construir
// pero NO existe en el service worker, y alli se convierte en un
// ReferenceError en cada fetch.
//
// El modo de fallo es de los feos: el build pasa, el sw.js generado ensena las
// estrategias correctas, y la app se rompe solo en el navegador del usuario.
// Aqui ya habia un helper `sinApi(pathname)` compartido por los tres matchers
// y hacia exactamente eso; por eso la condicion va repetida y en crudo.
const withPWA = withPWAInit({
  dest: "public",
  disable: process.env.NODE_ENV === "development",
  // false: el sw-entry.js del paquete registra SIN .catch y cada rechazo
  // (el stub de GoogleOther, un /sw.js que no baja) llegaba a Sentry como
  // unhandledrejection. Lo registra components/registro-service-worker.tsx,
  // montado en app/layout.tsx, con el mismo window.workbox y su catch.
  register: false,
  cacheStartUrl: false,
  dynamicStartUrl: false,
  // Su default es true, y significa un location.reload() DURO en cada evento
  // "online", sin debounce ni guarda. Salir de casa (WiFi a datos) o ir en
  // camion tira la pagina entera y con ella lo que el vendedor estuviera
  // escribiendo. Y como el HTML ya es NetworkOnly, la recarga sale por un
  // enlace que todavia no transporta datos. El OfflineDetector ya avisa de la
  // vuelta de la red y ya ofrece un boton de reintentar: la recarga automatica
  // es redundante y destructiva.
  reloadOnOnline: false,
  extendDefaultRuntimeCaching: true,
  workboxOptions: {
      // Por adelantado se baja solo la pagina sin conexion, que trae todo adentro. Por defecto next-pwa
      // bajaba el codigo de todas las pantallas y todo public/: 329 archivos y 3.1 MB en la primera visita,
      // y los de la propia pagina por segunda vez, porque los pide sin el ?dpl=. Tampoco servian sin red:
      // ninguna pantalla abre sin su HTML, que no se guarda. Lo que se usa se guarda al usarlo (regla
      // "codigo-de-la-app"), asi que la segunda vez abre igual de rapido.
      exclude: [() => true],
      additionalManifestEntries: [{
        url: "/offline.html",
        revision: createHash("md5").update(readFileSync(path.join(process.cwd(), "public/offline.html"))).digest("hex"),
      }],
      // Vercel pide cada archivo del codigo con ?dpl=<publicacion>, y su nombre ya lleva la huella del
      // contenido. Sin ignorarlo, cada publicacion bajaba otra vez lo que el telefono ya tenia.
      // Esta lista reemplaza la de workbox: por eso repite sus dos primeras.
      ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^dpl$/],
      runtimeCaching: [
        {
          // El codigo, los estilos y las tipografias. Su nombre lleva la huella del contenido, asi que lo
          // guardado no caduca: se busca sin el ?dpl= para que otra publicacion no obligue a bajarlo otra vez.
          urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/_next/static/"),
          handler: "CacheFirst",
          options: {
            cacheName: "codigo-de-la-app",
            expiration: { maxEntries: 300, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true },
            plugins: [
              {
                cacheKeyWillBeUsed: async ({ request }) => {
                  const url = new URL(request.url);
                  url.searchParams.delete("dpl");
                  return url.href;
                },
              },
            ],
          },
        },
        {
          // These POST responses contain private viewer context or buyer maps.
          urlPattern: ({ url, sameOrigin }) => sameOrigin &&
            (url.pathname === "/api/map-preview" || url.pathname.startsWith("/api/publications/map")),
          method: "POST",
          handler: "NetworkOnly",
          options: { cacheName: "publication-map-post-no-cache" },
        },
      {
        urlPattern: ({ url, sameOrigin }) => sameOrigin &&
          (url.pathname.startsWith("/api/session/") || /^\/api\/products\/[^/]+\/location-map$/.test(url.pathname)),
        handler: "NetworkOnly",
        options: { cacheName: "session-data-no-cache" },
      },
      {
        urlPattern: ({ request, url: { pathname }, sameOrigin }) =>
          request.headers.get("RSC") === "1" &&
          request.headers.get("Next-Router-Prefetch") === "1" &&
          sameOrigin &&
          !pathname.startsWith("/api/"),
        handler: "NetworkOnly",
        options: { cacheName: "pages-rsc-prefetch" },
      },
      {
        urlPattern: ({ request, url: { pathname }, sameOrigin }) =>
          request.headers.get("RSC") === "1" && sameOrigin && !pathname.startsWith("/api/"),
        handler: "NetworkOnly",
        options: { cacheName: "pages-rsc" },
      },
      {
        // Solo NAVEGACIONES. Antes esta condicion era `sameOrigin && no /api/`,
        // que es un cajon de sastre: casaba tambien /_next/image, los chunks y
        // todo lo demas del mismo origen.
        //
        // Eso no era inofensivo por como funciona extendDefaultRuntimeCaching:
        // NO conserva el orden, empuja las entradas propias PRIMERO y anexa las
        // por defecto detras. `pages` estaba en la posicion 16 de 17, detras de
        // todos los estaticos; el override la subio a la 3. Y como el router de
        // workbox devuelve la PRIMERA coincidencia, tapaba 10 de las 17 reglas
        // — entre ellas next-image, que se quedo sin cache ninguna.
        //
        // request.mode === "navigate" es exactamente lo que esta cache pretende
        // cubrir, y no puede tapar a nadie mas.
        urlPattern: ({ request, sameOrigin }) =>
          request.mode === "navigate" && sameOrigin,
        handler: "NetworkOnly",
        options: {
          cacheName: "pages",
          plugins: [
            {
              // Navegacion que falla por red -> public/offline.html, del precache
              // (es lo unico que hay ahi). Solo actua cuando el fetch
              // FALLA; un 404 o un 500 del servidor siguen llegando tal cual.
              // Es la UNICA HTML del precache, a proposito: autocontenida, sin
              // chunks de Next, asi que no le aplica lo del HTML viejo de arriba.
              //
              // Sin esto, abrir la app Android sin red daba "Webpage not
              // available — net::ERR_FAILED" aunque capacitor.config.ts tiene
              // server.errorPath: esta regla contesta la navegacion, su fetch
              // falla y el WebView pinta su error SIN llamar a onReceivedError,
              // que es lo unico que dispara errorPath en Capacitor. Es web y llega
              // con el deploy, con cualquier AAB. errorPath queda para cuando no
              // hay SW (primer arranque sin red, datos de la app borrados).
              // Detalle en docs/ANDROID-SIN-RED-2026-10-19.md.
              //
              // NO usar `fallbacks` de next-pwa para esto. Mete un
              // fallback-<hash>.js que sw.js carga con importScripts, y en el
              // WebView 113 del emulador el registro del SW se BORRABA en cada
              // arranque en frio de la app (con el SW de antes no pasaba). Aqui
              // todo va dentro de sw.js. Ademas, ese script lo redirigia
              // proxy.ts a /login y tumbaba el SW entero con el build en verde.
              //
              // En crudo y sin nada de este archivo: workbox serializa la funcion
              // con toString() dentro de sw.js (ver la nota de arriba).
              handlerDidError: async () =>
                (await caches.match("/offline.html", { ignoreSearch: true })) ||
                Response.error(),
            },
          ],
        },
      },
      {
        // Las respuestas REST y de Auth de Supabase NUNCA se cachean.
        //
        // La regla por defecto de APIs las guardaba una hora indexadas SOLO por
        // URL, sin distinguir quien las pidio. En un telefono compartido eso
        // deja que la segunda cuenta reciba datos de la primera, y se sirven
        // justo cuando la red va mal, que es cuando nadie sospecha. No es
        // rendimiento: es una fuga entre cuentas.
        //
        // Se acota a /rest/v1/ y /auth/v1/ a proposito: las fotos publicas de
        // /storage/v1/object/public/ no llevan datos de nadie y conviene que
        // sigan cacheandose.
        urlPattern: ({ url }) =>
          url.hostname.endsWith(".supabase.co") &&
          (url.pathname.startsWith("/rest/v1/") ||
            url.pathname.startsWith("/auth/v1/")),
        handler: "NetworkOnly",
        options: { cacheName: "supabase-sin-cache" },
      },
      {
        // De otros sitios, aqui solo se atienden las fotos y videos de Supabase.
        //
        // La regla "cross-origin" de next-pwa repite con fetch() todo lo ajeno,
        // y el navegador mide ese fetch contra connect-src aunque sea una foto o
        // un script que la pagina si permite. Con la CSP aplicada eso quitaria
        // las fotos de perfil de Google, el Stripe de /pagar y los estilos del
        // traductor de Chrome. Lo que esta regla no atiende lo pide la pagina, y
        // decide su propia directiva.
        //
        // El cacheName es el de next-pwa: por eso la reemplaza.
        urlPattern: ({ url, sameOrigin }) =>
          !sameOrigin && url.hostname.endsWith(".supabase.co"),
        handler: "NetworkFirst",
        options: {
          cacheName: "cross-origin",
          expiration: { maxEntries: 32, maxAgeSeconds: 3600 },
          networkTimeoutSeconds: 10,
        },
      },
      // Las dos de Google Fonts, apagadas por lo mismo. La app sirve sus propias
      // fuentes: a esos hosts solo va el traductor de Chrome.
      {
        urlPattern: () => false,
        handler: "NetworkOnly",
        options: { cacheName: "google-fonts-webfonts" },
      },
      {
        urlPattern: () => false,
        handler: "NetworkOnly",
        options: { cacheName: "google-fonts-stylesheets" },
      },
      {
        // El token de MapKit NUNCA se cachea.
        //
        // La regla por defecto de next-pwa para todo /api/ es NetworkFirst con
        // maxAgeSeconds 86400 y networkTimeoutSeconds 10. El token vive 1800
        // segundos. Junta las dos cosas: basta con que la red tarde mas de 10
        // segundos —un metro, un ascensor, datos flojos— para que workbox
        // sirva el token guardado, que puede tener horas. MapKit recibe
        // entonces un JWT caducado y el mapa falla de una forma que no explica
        // ni la ruta ni el hook: el servidor no ve la peticion y el cliente
        // cree que le dieron un token bueno.
        //
        // Ademas ensuciaba el contador del limite nuevo: parte del trafico de
        // arranque salia de la cache y no llegaba nunca a contarse.
        //
        // La condicion va en crudo y sin helpers a proposito: workbox la
        // serializa con toString() dentro de sw.js, y cualquier cosa del
        // ambito de este archivo alli no existe (ver la nota de arriba).
        urlPattern: ({ url: { pathname }, sameOrigin }) =>
          sameOrigin && pathname === "/api/mapkit/token",
        handler: "NetworkOnly",
        options: { cacheName: "mapkit-token-sin-cache" },
      },
    ],
  },
});

// A3 sub-fase 3.7: bundle analyzer solo activo con ANALYZE=true env.
// Builds normales (Vercel, dev) NO se afectan — pasa-through cuando enabled=false.
const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

// Content-Security-Policy
//
// Bloquea desde diciembre de 2026 (antes iba en Report-Only): lo que no este en
// la lista no carga. Un servicio externo nuevo entra aqui en el mismo cambio que
// lo estrena. Que se comprobo y como volver atras: docs/CSP-BLOQUEO-2026-12-21.md.
//
// connect-src must include both https://*.supabase.co (REST/Auth/Storage)
// AND wss://*.supabase.co (chat Realtime) — without wss the chat breaks.
// https://*.upstash.io is pre-listed for the rate-limit helper in Bloque 3.
// worker-src 'self' blob: is required by @ducanh2912/next-pwa, which can
// register the SW from a blob URL during hot-reload.
// manifest-src 'self' keeps the PWA manifest fetchable for "Add to Home".
/**
 * Endpoint de reportes de CSP, derivado del DSN de Sentry.
 *
 * Sin un destino, un bloqueo solo aparece en la consola de quien casualmente
 * tenga las DevTools abiertas. Con esto llega a Sentry: es como nos enteramos de
 * que algo que la app necesita se quedo fuera de la lista.
 *
 * Los reportes de CSP no estan sujetos a la propia CSP, asi que no hace falta
 * tocar connect-src.
 *
 * Se usa report-uri y no el Report-To moderno a proposito: es lo que documenta
 * Sentry y lo que entienden todos los navegadores hoy.
 */
function sentryCspReportUri(): string | null {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn) return null;

  try {
    const u = new URL(dsn);
    const projectId = u.pathname.replace(/^\//, "");
    if (!projectId || !u.username) return null;
    return `${u.protocol}//${u.host}/api/${projectId}/security/?sentry_key=${u.username}`;
  } catch {
    // Un DSN mal formado no puede tumbar el build: se queda sin reportes y ya.
    return null;
  }
}

/**
 * Solo PRODUCCION reporta.
 *
 * Estas cabeceras tambien las sirve Vercel en cada preview, y encima de la
 * pagina de deployment-protection, que es suya y no nuestra. De ahi salian los
 * "Blocked 'font' from 'vercel.com'" y los "Blocked 'connect' from
 * 'vicinomarket-<hash>-peters-projects-*.vercel.app'": violaciones reales de
 * una pagina que no es de la app, mezcladas con las nuestras en el mismo
 * proyecto de Sentry. Ademas el flujo de despliegue no usa el preview como
 * puerta, asi que esos reportes no tenian lector.
 */
const cspReportUri =
  process.env.VERCEL_ENV === "production" ? sentryCspReportUri() : null;

/**
 * Supabase en esta maquina (`supabase start`) va por http y no cabe en
 * *.supabase.co. Entra solo si la app apunta a el: en produccion queda vacio.
 */
const supabaseLocal =
  /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?=\/|$)/.exec(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")?.[0];
const mediosLocales = supabaseLocal ? ` ${supabaseLocal}` : "";
const conexionesLocales = supabaseLocal ? ` ${supabaseLocal} ${supabaseLocal.replace("http:", "ws:")}` : "";

const cspDirectives = [
  "default-src 'self'",
  // js.stripe.com: Payment Element de /pagar (Pago al recibir); su iframe y el
  // de 3D Secure van en frame-src, y la API en connect-src.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.apple-mapkit.com https://js.stripe.com https://*.js.stripe.com",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https://*.supabase.co https://firebasestorage.googleapis.com https://picsum.photos https://i.pravatar.cc https://images.unsplash.com https://*.googleusercontent.com https://*.apple-mapkit.com https://*.apple.com${mediosLocales}`,
  // media-src NO EXISTIA, asi que el video caia en default-src 'self' y cada
  // reproduccion se reportaba: los .mov/.mp4 de product-media en Supabase y las
  // previsualizaciones blob: de /vender y de la resena.
  `media-src 'self' blob: https://*.supabase.co${mediosLocales}`,
  "font-src 'self' data:",
  // *.ingest.us.sentry.io NO es laxitud, es algo que la app de verdad pide: en
  // el shell de Capacitor, si el SDK nativo no arranca, @sentry/capacitor
  // reinicia el SDK de JS con su transporte fetch por defecto y manda los
  // envelopes directo al ingest, sin pasar por el tunel. Sin esta entrada, la
  // CSP apagaria el Sentry del movil.
  //
  // blob: aqui y *.apple-mapkit.com en frame-src y worker-src los documenta
  // Apple para MapKit JS. La libreria se actualiza sola (mk/5.x.x): va completo
  // aunque la version de hoy no los use todos.
  `connect-src 'self' blob: https://*.supabase.co wss://*.supabase.co https://*.upstash.io https://*.apple-mapkit.com https://*.apple.com https://*.ingest.us.sentry.io https://api.stripe.com${conexionesLocales}`,
  "frame-src 'self' https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://*.apple-mapkit.com",
  "worker-src 'self' blob: https://*.apple-mapkit.com",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  ...(cspReportUri ? [`report-uri ${cspReportUri}`] : []),
].join("; ");

/**
 * La de conectar.vicinomarket.com («Mis redes»): solo sus guiones, su formulario y sus
 * estilos en linea. Nada de otro sitio, ni siquiera lo que la app usa. No avisa a
 * Sentry de lo bloqueado: ahi casi todo lo mete el navegador interno de otra app.
 */
const DEL_VIAJE = {
  "default-src": "'none'",
  "script-src": "'self'",
  "style-src": "'unsafe-inline'",
  "img-src": "data:",
  "connect-src": "'self'",
  "form-action": "'self'",
  "base-uri": "'none'",
  "frame-ancestors": "'none'",
};

/**
 * La misma para la pagina que abre la ventana de WhatsApp: ahi si cabe el script de
 * Facebook, y que hable con facebook.com. Meta no publica que politica necesita: falta
 * verlo con la ventana de verdad.
 */
const DE_WHATSAPP = {
  ...DEL_VIAJE,
  "script-src": "'self' https://connect.facebook.net",
  "connect-src": "'self' https://www.facebook.com",
  "frame-src": "https://www.facebook.com https://staticxx.facebook.com",
};

const enUnaLinea = (politica: Record<string, string>): string =>
  Object.entries(politica).map(([directiva, fuentes]) => `${directiva} ${fuentes}`).join("; ");

const securityHeaders = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "geolocation=(self), camera=(), microphone=()",
  },
  { key: "Content-Security-Policy", value: cspDirectives },
];

const nextConfig: NextConfig = {
  // Los argumentos de las Server Actions pueden incluir contraseñas de acceso.
  logging: { serverFunctions: false },
  turbopack: {},
  // Vercel conserva la cache de webpack entre despliegues. Next la tira si cambia
  // este archivo, pero no si cambia «browserslist» (package.json) ni si una
  // libreria se parcha sin cambiar de version (pnpm-lock.yaml guarda la huella de
  // cada parche): sin esto se publica lo que ya estaba compilado.
  webpack: (config) => ({
    ...config,
    cache: config.cache && {
      ...config.cache,
      buildDependencies: {
        ...config.cache.buildDependencies,
        vicino: ["package.json", "../../pnpm-lock.yaml"].map((archivo) => path.join(process.cwd(), archivo)),
      },
    },
  }),
  // VERCEL_GIT_COMMIT_SHA no es NEXT_PUBLIC_, asi que el navegador no la ve.
  // Aqui se expone con nombre propio para que la Sentry.init del cliente pueda
  // etiquetar sus eventos con el mismo release que el servidor. La app no usa
  // esto: cada telefono manda la version que tiene instalada (sentry-nativo.ts).
  env: { NEXT_PUBLIC_RELEASE: RELEASE_WEB },
  // www -> apex con 308, conservando ruta y query, SALVO los dos archivos de
  // asociacion: /.well-known/assetlinks.json y
  // /.well-known/apple-app-site-association.
  //
  // Google (Digital Asset Links) y Apple (AASA) piden esos archivos con 200 y
  // sin redireccion. El 7-nov-2026 el 308 de www lo ponia Vercel a nivel de
  // dominio, para todo, y Google rechazaba www (ERROR_CODE_REDIRECT): sus App
  // Links no se verificaban. Esta regla hace el mismo 308 con esa excepcion,
  // para que www pueda servir Production sin duplicar el sitio.
  //
  // - Esta INERTE mientras Vercel siga redirigiendo www a nivel de dominio: esa
  //   redireccion contesta antes de llegar aqui.
  // - No se quita mientras www sirva Production: www quedaria sirviendo la app
  //   completa. Para deshacer, primero Vercel y despues el codigo.
  // - El `has` es lo que impide que el apex se redirija a si mismo (bucle 308 y
  //   sitio caido). Un has: [] tambien compila.
  // - Solo esos dos archivos, exactos (el $ va dentro del lookahead): el resto
  //   de /.well-known/ (security.txt, y lo que atiende [categoria]/[slug]) en www
  //   se redirige como cualquier otra ruta. Un archivo de asociacion nuevo que
  //   haya que servir en www (por ejemplo el de Apple Pay) se agrega a la
  //   excepcion, aqui, en el matcher de proxy.ts y en las dos pruebas.
  // - Next antepone (?!/_next) a toda redireccion propia, asi que /_next/ en www
  //   no se redirige. Es inocuo: son los estaticos y nadie los enlaza con www.
  // - Una regla igual para startup-marketplace-web.vercel.app tendria que llevar
  //   la misma excepcion: Android 11 o anterior verifica ese host.
  //
  // Prueba: pnpm exec tsx scripts/test-redirect-www.mjs. Orden de operaciones:
  // docs/APP-LINKS-WWW-2026-11-07.md.
  async redirects() {
    return [
      {
        source: "/:path((?!\\.well-known/(?:assetlinks\\.json|apple-app-site-association)$).*)",
        has: [{ type: "host", value: "www.vicinomarket.com" }],
        destination: "https://vicinomarket.com/:path",
        permanent: true,
      },
      // El enlace corto para invitar a quien vende. Con sesión, el registro lo manda a su alta.
      {
        source: "/vende",
        destination: "/register?next=/empezar-a-vender",
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      // La invitacion lleva un token secreto en la ruta: sin Referer hacia otros sitios y fuera de buscadores.
      // Va despues de la entrada global: con la misma llave, la ultima gana.
      {
        source: "/comunidades/unirse/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // Lo mismo con la de una solicitud de borrado: lleva su codigo.
      {
        source: "/borrado-de-datos/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/conectar/:path*",
        headers: [
          { key: "Content-Security-Policy", value: enUnaLinea(DEL_VIAJE) },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // Solo en conectar.: en VICINO esta direccion no existe, y ahi tampoco cabe Facebook.
      // Ninguna pone Cross-Origin-Opener-Policy: cortaria la relacion con la ventana que se abre.
      {
        source: "/conectar/whatsapp",
        has: [{ type: "host", value: "conectar\\.(?:vicinomarket\\.com|localhost)" }],
        headers: [{ key: "Content-Security-Policy", value: enUnaLinea(DE_WHATSAPP) }],
      },
      // Su «Cancelar» es un formulario. Con no-referrer mandaria Origin: null, y un
      // Safari sin Sec-Fetch-Site no tendria como decir que sale de esta pagina.
      {
        source: "/conectar/listo",
        headers: [{ key: "Referrer-Policy", value: "same-origin" }],
      },
    ];
  },
  images: {
    formats: ["image/avif", "image/webp"],
    // Sin estas dos listas, Next usa sus defaults: 8 deviceSizes + 8 imageSizes,
    // o sea hasta 16 anchos distintos por imagen, cada uno en avif y webp. Eso
    // no es un problema de velocidad, es de CUOTA: el plan Hobby de Vercel tiene
    // topes duros de optimizacion de imagenes y al superarlos pausa el proyecto
    // hasta el siguiente ciclo. Con un marketplace donde cada publicacion lleva
    // galeria, se llega antes de lo que parece.
    //
    // Se recortan los extremos que VICINO no usa:
    //   - 2048 y 3840 son pantallas 4K/5K. La app es movil primero y su vista
    //     mas ancha en escritorio es una tarjeta dentro de una rejilla.
    //   - de los imageSizes se quitan 16, 32 y 64: los avatares mas pequeños
    //     del producto son de 48 px, y por debajo de eso no hay nada.
    //
    // Degrada con gracia: si un componente pide un ancho que ya no esta, Next
    // sirve el siguiente mayor. Se ve igual, pesa un poco mas, no se rompe nada.
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    // Se anade 480. Sin el, una tarjeta de 160 px a DPR2 pide 393 px de
    // dispositivo, se pasa por NUEVE pixeles del candidato de 384 y salta al
    // siguiente, que es 640: 19.551 B en vez de 9.012 B por foto.
    imageSizes: [48, 96, 128, 256, 384, 480],
    // Sin esto Vercel tira la variante optimizada a las 4 h y la vuelve a
    // transformar, y cada re-transformacion vuelve a bajar el original desde
    // Supabase. Con seis anchos vivos por foto en AVIF y WebP, es cuota
    // quemada en repetir trabajo ya hecho — la misma cuota que, agotada,
    // pausa el proyecto. 31 dias es el maximo que acepta Next.
    // Un dia, no un mes. Con 31 dias, borrar una foto dejaba de borrarla: la
    // variante optimizada se sigue sirviendo desde la cache aunque el original ya
    // no exista en Storage, porque la clave es (url, ancho, calidad) y esa url se
    // puede volver a pedir. Un dia ya quita de encima el grueso de las
    // re-transformaciones frente a las 4 h por defecto.
    minimumCacheTTL: 86400,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**.supabase.co",
      },
      {
        protocol: "https",
        hostname: "firebasestorage.googleapis.com",
      },
      {
        protocol: "https",
        hostname: "picsum.photos",
      },
      {
        protocol: "https",
        hostname: "i.pravatar.cc",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "**.googleusercontent.com",
      },
    ],
  },
  experimental: {
    // Cache del router en el cliente para las paginas dinamicas.
    //
    // Por defecto `dynamic` vale 0: cada vuelta a una pestaña ya visitada
    // vuelve a pedir el RSC al servidor, y con el, en el inicio, la RPC de
    // 150 filas. Con 30 s el ir y venir entre pestañas es instantaneo: el
    // router sirve el payload que ya tiene y no toca la red.
    //
    // No deja datos viejos colgados: las Server Actions con revalidatePath
    // purgan esta cache igual, y la memoria de sesion (SessionCache) sigue
    // refrescando por su cuenta al volver. La contrapartida es que el router
    // puede volver a entregar el MISMO payload de un render ya visto, y con
    // el la misma semilla: por eso SessionCache.seed deduplica por renderId,
    // para que una copia servida por el router no pise lo que Realtime o una
    // revalidacion ya pusieron encima.
    staleTimes: { dynamic: 30 },
    // A3 sub-fase 3.2: tree-shake barrel exports of the UI libraries we actually
    // import. Confirmed against apps/web/package.json — only these 6 packages
    // are direct deps. Next.js will silently skip any package here that isn't
    // installed, so the list is safe even if a Radix dep is removed later.
    optimizePackageImports: [
      "lucide-react",
      "framer-motion",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-popover",
    ],
    // A5.3 (historico): aqui vivia `viewTransition: true`. Next 16.3.0 quito
    // la clave del esquema ("Remove inert experimental.viewTransition flag",
    // vercel/next.js#96098): ya era INERTE en 16.2, porque el App Router usa
    // React canary y las navegaciones son transiciones de React de serie, asi
    // que `<ViewTransition>` y los `viewTransitionName` inline de
    // product-card.tsx / product-gallery-carousel.tsx funcionan sin bandera.
    // Con 16.3 la clave rompe `tsc` (TS2353) y el esquema `strictObject` de
    // next.config la rechaza. No hay kill-switch que preservar: no hacia nada.
  },
};

// Sentry wraps PWA's transformed config (Sentry outermost). tunnelRoute keeps
// ingest requests same-origin so CSP/ad-blockers don't drop them; the
// middleware matcher excludes /sentry-tunnel so it stays a pass-through.
// A3 sub-fase 3.7: bundleAnalyzer en medio (entre Sentry y PWA) — solo
// intercepta build stats cuando ANALYZE=true; con enabled=false es identity.
export default withSentryConfig(withBundleAnalyzer(withPWA(nextConfig)), {
  org: "vicino-5r",
  // Los dos proyectos que reciben errores de este codigo. La app carga esta misma
  // web, pero reporta a "capacitor", y Sentry solo busca el mapa en el proyecto
  // del error. Si el token no llega a uno de los dos, no sube ninguno y el build
  // sale en verde igual: se ve en el registro, en la linea "Projects:".
  project: ["vicino-web", "capacitor"],
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  tunnelRoute: "/sentry-tunnel",
  // Crea el release en Sentry y le asocia los source maps que ya se suben
  // abajo. Sin esto, los mapas se suben huerfanos y los stack traces de
  // produccion siguen sin desminificar.
  release: { name: RELEASE_WEB },
  // hideSourceMaps was removed in @sentry/nextjs 8+. The equivalent is now
  // nested under sourcemaps — uploads still happen, but the public client
  // bundle does not ship the .map files alongside.
  sourcemaps: {
    deleteSourcemapsAfterUpload: true,
  },
  // Sube tambien los mapas de los trozos compartidos (static/chunks/1919-….js).
  // Sin esto solo suben los de cada pagina, y un error que pasa por un trozo
  // compartido llega minificado: no se sabe en que linea nuestra fue.
  widenClientFileUpload: true,
  disableLogger: true,
  // Saca del bundle del navegador codigo que aqui no se usa nunca. El chunk
  // compartido pesa 277.979 B gzip y es el 73% de lo que se descarga en TODA
  // pagina; buena parte es @sentry/nextjs con instrumentacion que no aplica a
  // un navegador.
  bundleSizeOptimizations: {
    excludeDebugStatements: true,
    // shadowDom e iframe son seguras: la app no usa ninguna (Radix no monta shadow
    // DOM). excludeReplayWorker NO se pone: sin un workerUrl propio que lo
    // sustituya, quitar el worker no ahorra red, solo hace que los replays de
    // error se suban SIN comprimir.
    excludeReplayShadowDom: true,
    excludeReplayIframe: true,
  },
  automaticVercelMonitors: false,
});
