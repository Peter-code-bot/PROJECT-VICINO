import assert from "node:assert/strict";
import test from "node:test";
import { rutaParaTerminarBaja } from "../auth/identidad-reciente";
import { REDACTADO } from "./saneo-coordenadas";
import { sanearBreadcrumb, sanearEvento } from "./saneo-ubicacion";
import {
  esUrlDeAdmin,
  exigeSinQuery,
  ocultarHexadecimalLargo,
  ocultarTokenDeInvitacion,
  quitarQuery,
  sanearParametros,
  sanearUrl,
} from "./saneo-url";

// Datos sinteticos: ni el correo ni el codigo son de nadie.
const CORREO = "correo@ejemplo.com";
const CORREO_CODIFICADO = "correo%40ejemplo.com";
const LAT = "19.0414";
const LNG = "-98.2063";

function sinBusqueda(valor: unknown): void {
  const texto = JSON.stringify(valor);
  for (const huella of ["correo", "ejemplo", "U1234567", "19.04", "98.20"]) {
    assert.ok(!texto.includes(huella), `quedo ${huella} en ${texto}`);
  }
}

test("una ruta /admin pierde la query y el fragmento enteros, relativa o absoluta", () => {
  const casos: Array<[string, string]> = [
    [`/admin/users?q=${CORREO}`, "/admin/users"],
    [`/admin/users?q=${CORREO_CODIFICADO}&role=seller&page=2`, "/admin/users"],
    ["/admin/users?q=U1234567#fila", "/admin/users"],
    [`/admin?q=${CORREO}`, "/admin"],
    [`/admin/?q=${CORREO}`, "/admin/"],
    [`/admin/users/?q=${CORREO}`, "/admin/users/"],
    [`/admin#q=${CORREO}`, "/admin"],
    [`https://vicinomarket.com/admin/users?q=${CORREO}`, "https://vicinomarket.com/admin/users"],
    [`https://vicinomarket.com:443/admin/verifications?id=U1234567`, "https://vicinomarket.com:443/admin/verifications"],
    // La peticion RSC de una navegacion del App Router.
    [`/admin/users?q=${CORREO_CODIFICADO}&_rsc=1a2b3`, "/admin/users"],
    // Variantes codificadas, en mayusculas, con barras invertidas o con segmentos de punto.
    [`/%61dmin/users?q=${CORREO}`, "/%61dmin/users"],
    [`/%2561dmin/users?q=${CORREO}`, "/%2561dmin/users"],
    [`/ADMIN/Users?q=${CORREO}`, "/ADMIN/Users"],
    [`/admin%2Fusers?q=${CORREO}`, "/admin%2Fusers"],
    [`\\admin\\users?q=${CORREO}`, "\\admin\\users"],
    [`/buscar/../admin/users?q=${CORREO}`, "/buscar/../admin/users"],
    [`//admin/users?q=${CORREO}`, "//admin/users"],
    [`https://vicinomarket.com//admin/users?q=${CORREO}`, "https://vicinomarket.com//admin/users"],
    // Las rutas de API del panel.
    [`/api/admin/report-webhook?usuario=${CORREO}`, "/api/admin/report-webhook"],
    [`https://vicinomarket.com/api/admin?q=${CORREO}`, "https://vicinomarket.com/api/admin"],
    // El nombre de una transaccion o la descripcion de un span: metodo y ruta.
    [`GET /admin/users?q=${CORREO}`, "GET /admin/users"],
    [`POST https://vicinomarket.com/admin/users?q=${CORREO}`, "POST https://vicinomarket.com/admin/users"],
  ];
  for (const [entrada, esperada] of casos) {
    assert.equal(sanearUrl(entrada), esperada, entrada);
    sinBusqueda(sanearUrl(entrada));
  }
});

test("solo /admin y lo que cuelga de el: una ruta que solo se parece conserva su query", () => {
  for (const url of [
    "/administrador?q=pan",
    "/adminx?q=pan",
    "/perfil/admin?q=pan",
    "/api/administrar?q=pan",
    "/api/v1/admin?q=pan",
    "/buscar?q=admin",
    "https://vicinomarket.com/buscar?q=pan&page=2",
  ]) {
    assert.equal(sanearUrl(url), url);
  }
  // Una busqueda normal se conserva; solo salen sus coordenadas.
  assert.equal(sanearUrl(`/buscar?q=pan&lat=${LAT}&lng=${LNG}`), "/buscar?q=pan");
});

test("la ruta de admin anidada en ?next= tambien pierde su query", () => {
  // Lo que arma lib/supabase/middleware.ts cuando la sesion de admin caduca en una busqueda.
  const login = `/login?next=${encodeURIComponent(`/admin/users?q=${CORREO_CODIFICADO}`)}`;
  assert.equal(sanearUrl(login), `/login?next=${encodeURIComponent("/admin/users")}`);
  const conOtros = `https://vicinomarket.com/login?modo=1&next=${encodeURIComponent(`/admin/users?q=${CORREO}`)}#x`;
  assert.equal(sanearUrl(conOtros), `https://vicinomarket.com/login?modo=1&next=${encodeURIComponent("/admin/users")}#x`);
  // Sin codificar, la segunda ? queda dentro del valor de next.
  assert.equal(sanearUrl(`/login?next=/admin/users?q=${CORREO}`), `/login?next=${encodeURIComponent("/admin/users")}`);
  // Y las coordenadas anidadas igual: /buscar con zona detras de un login.
  const conZona = `/login?next=${encodeURIComponent(`/buscar?q=pan&lat=${LAT}&lng=${LNG}`)}`;
  assert.equal(sanearUrl(conZona), `/login?next=${encodeURIComponent("/buscar?q=pan")}`);
  // Codificada dos veces (%252F): un redirector que envuelve el next ya codificado.
  const doble = `/login?next=${encodeURIComponent(encodeURIComponent(`/admin/users?q=${CORREO}`))}`;
  assert.equal(sanearUrl(doble), `/login?next=${encodeURIComponent("/admin/users")}`);
  for (const url of [login, conOtros, conZona, doble]) sinBusqueda(sanearUrl(url));
  // Un next que no cambia se queda tal cual, sin recodificar.
  const intacto = `/login?next=${encodeURIComponent("/buscar?q=pan dulce")}`;
  assert.equal(sanearUrl(intacto), intacto);
});

test("las URLs de Supabase salen sin query: PostgREST, Storage, Functions, Auth y Realtime", () => {
  const casos: Array<[string, string]> = [
    [
      `https://abcdefghijklmnop.supabase.co/rest/v1/products_services?select=*&ubicacion_lat=gte.${LAT}&ubicacion_lng=lte.${LNG}`,
      "https://abcdefghijklmnop.supabase.co/rest/v1/products_services",
    ],
    [
      `https://abcdefghijklmnop.supabase.co/rest/v1/rpc/search_nearby_products_v4?user_lat=${LAT}&user_lng=${LNG}`,
      "https://abcdefghijklmnop.supabase.co/rest/v1/rpc/search_nearby_products_v4",
    ],
    [
      "https://abcdefghijklmnop.supabase.co/storage/v1/object/sign/product-media/u/foto.webp?token=TOKEN_SINTETICO",
      "https://abcdefghijklmnop.supabase.co/storage/v1/object/sign/product-media/u/foto.webp",
    ],
    [
      `https://abcdefghijklmnop.supabase.co/functions/v1/geocode?lat=${LAT}&q=pan`,
      "https://abcdefghijklmnop.supabase.co/functions/v1/geocode",
    ],
    [
      "https://abcdefghijklmnop.supabase.co/auth/v1/verify?token=TOKEN_SINTETICO&type=signup",
      "https://abcdefghijklmnop.supabase.co/auth/v1/verify",
    ],
    [
      "wss://abcdefghijklmnop.supabase.co/realtime/v1/websocket?apikey=LLAVE_SINTETICA&vsn=1.0.0",
      "wss://abcdefghijklmnop.supabase.co/realtime/v1/websocket",
    ],
    // Por la ruta aunque el host sea otro (Supabase local, un dominio propio).
    [`http://127.0.0.1:54321/rest/v1/profiles?or=(nombre.ilike.*pan*)`, "http://127.0.0.1:54321/rest/v1/profiles"],
    [`/rest/v1/rpc/feed_nearby_requests_v2?user_lat=${LAT}`, "/rest/v1/rpc/feed_nearby_requests_v2"],
    // Con el metodo delante, como la descripcion del span de fetch.
    [`GET https://abcdefghijklmnop.supabase.co/rest/v1/x?lat=${LAT}`, "GET https://abcdefghijklmnop.supabase.co/rest/v1/x"],
    // Y como el span que Next 16 abre para cada fetch del servidor (server/lib/patch-fetch.js).
    [
      `fetch GET https://abcdefghijklmnop.supabase.co/rest/v1/x?or=(ubicacion_lat.gte.${LAT})`,
      "fetch GET https://abcdefghijklmnop.supabase.co/rest/v1/x",
    ],
  ];
  for (const [entrada, esperada] of casos) assert.equal(sanearUrl(entrada), esperada, entrada);
  // Los mosaicos de MapKit JS llevan la zona que se mira como x, y, z, sin nombre de ubicacion.
  assert.equal(
    sanearUrl("https://cdn3.apple-mapkit.com/ti/tile?style=46&x=14612&y=29287&z=16&scale=2"),
    "https://cdn3.apple-mapkit.com/ti/tile",
  );
  assert.equal(sanearUrl("https://gspe19-ssl.ls.apple.com/tile?x=14612&y=29287&z=16"), "https://gspe19-ssl.ls.apple.com/tile");
  assert.equal(sanearUrl("https://appleby.example.com/x?z=16"), "https://appleby.example.com/x?z=16");
  // Otro host con /rest en otro sitio de la ruta no recibe la regla.
  assert.equal(sanearUrl("https://vicinomarket.com/api/rest/v1?q=pan"), "https://vicinomarket.com/api/rest/v1?q=pan");
});

test("quitarQuery, exigeSinQuery y esUrlDeAdmin", () => {
  assert.equal(quitarQuery(`/buscar?q=pan#x`), "/buscar");
  assert.equal(quitarQuery(`GET /buscar?q=pan`), "GET /buscar");
  assert.equal(quitarQuery("/perfil"), "/perfil");
  for (const url of [
    "/admin",
    "/admin/users",
    "https://vicinomarket.com/admin/users?q=x",
    "GET /admin/users",
    "https://x.supabase.co/rest/v1/tabla",
    "https://snapshot.apple-mapkit.com/api/v1/snapshot",
    "/storage/v1/object/sign/a/b",
  ]) {
    assert.ok(exigeSinQuery(url), url);
  }
  for (const url of ["/buscar", "/administrador", "https://vicinomarket.com/perfil?q=1", ""]) {
    assert.ok(!exigeSinQuery(url), url);
  }
  assert.ok(esUrlDeAdmin("GET /admin/users?q=x"));
  assert.ok(esUrlDeAdmin("/admin"));
  assert.ok(!esUrlDeAdmin("https://x.supabase.co/rest/v1/tabla"));
});

test("sanearParametros quita lo de ubicacion y desanida un next de admin", () => {
  assert.equal(sanearParametros(`?q=pan&radius=500&west=${LNG}`), "?q=pan");
  assert.equal(
    sanearParametros(`next=${encodeURIComponent(`/admin/users?q=${CORREO}`)}`),
    `next=${encodeURIComponent("/admin/users")}`,
  );
});

test("una cadena de next anidados no revienta ni deja la busqueda", () => {
  let url = `/admin/users?q=${CORREO}`;
  for (let i = 0; i < 12; i++) url = `/login?next=${encodeURIComponent(url)}`;
  const limpia = sanearUrl(url);
  sinBusqueda(limpia);
  assert.ok(limpia.startsWith("/login"));
});

// Apple Wallet: el identificador del dispositivo viaja en la ruta
// (/api/wallet/apple/v1/devices/<dispositivo>/registrations/...). Sinteticos.
const DISPOSITIVO = "dispositivo-sintetico-wallet-0000";
const TIPO_DE_PASE = "pass.sintetico.vicino";
const SERIE = "vicino-00000000-0000-4000-8000-000000000000";
const RUTA_WALLET = "/api/wallet/apple/v1/devices";
/** El @usuario que se prueba en el onboarding (/api/onboarding/usuario?username=...). */
const USUARIO = "persona_sintetica";

function sinDispositivoNiUsuario(valor: unknown): void {
  const texto = JSON.stringify(valor);
  for (const huella of [DISPOSITIVO, USUARIO]) {
    assert.ok(!texto.includes(huella), `quedo ${huella} en ${texto}`);
  }
}

test("la ruta de Apple Wallet pierde el identificador del dispositivo y conserva el resto", () => {
  const casos: Array<[string, string]> = [
    [`${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}`, `${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}`],
    [
      `${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}?passesUpdatedSince=1733500000`,
      `${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}?passesUpdatedSince=1733500000`,
    ],
    [
      `https://vicinomarket.com${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}/${SERIE}`,
      `https://vicinomarket.com${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}/${SERIE}`,
    ],
    // El nombre de la transaccion y el del span de cada fetch del servidor.
    [
      `POST ${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}/${SERIE}`,
      `POST ${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}/${SERIE}`,
    ],
    [
      `fetch DELETE https://vicinomarket.com${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}/${SERIE}`,
      `fetch DELETE https://vicinomarket.com${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}/${SERIE}`,
    ],
    // Sin nada detras, con fragmento, en mayusculas, con barras invertidas o con //.
    [`${RUTA_WALLET}/${DISPOSITIVO}`, `${RUTA_WALLET}/${REDACTADO}`],
    [`${RUTA_WALLET}/${DISPOSITIVO}#x`, `${RUTA_WALLET}/${REDACTADO}#x`],
    [`/API/Wallet/Apple/V1/Devices/${DISPOSITIVO}/registrations`, `/API/Wallet/Apple/V1/Devices/${REDACTADO}/registrations`],
    [
      `\\api\\wallet\\apple\\v1\\devices\\${DISPOSITIVO}\\registrations`,
      `\\api\\wallet\\apple\\v1\\devices\\${REDACTADO}\\registrations`,
    ],
    [`/api//wallet/apple/v1/devices//${DISPOSITIVO}/registrations`, `/api//wallet/apple/v1/devices//${REDACTADO}/registrations`],
    // Dentro de un next.
    [
      `/login?next=${encodeURIComponent(`${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}`)}`,
      `/login?next=${encodeURIComponent(`${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}`)}`,
    ],
  ];
  for (const [entrada, esperada] of casos) {
    assert.equal(sanearUrl(entrada), esperada, entrada);
    assert.equal(sanearUrl(esperada), esperada, `no es idempotente: ${esperada}`);
  }
  assert.equal(
    quitarQuery(`${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}?passesUpdatedSince=1733500000`),
    `${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}`,
  );
});

test("la plantilla de la ruta, el resto de Apple Wallet y otras rutas con devices quedan igual", () => {
  for (const url of [
    `${RUTA_WALLET}/[deviceId]/registrations/[passTypeId]`,
    `GET ${RUTA_WALLET}/[deviceId]/registrations/[passTypeId]/[serial]`,
    `/api/wallet/apple/v1/passes/${TIPO_DE_PASE}/${SERIE}`,
    "/api/wallet/apple/v1/log",
    RUTA_WALLET,
    `${RUTA_WALLET}/`,
    `/ajustes/devices/${SERIE}`,
  ]) {
    assert.equal(sanearUrl(url), url, url);
  }
});

test("el ?username= del onboarding no sale en ninguna URL", () => {
  const casos: Array<[string, string]> = [
    [`/api/onboarding/usuario?username=${USUARIO}`, "/api/onboarding/usuario"],
    [`https://vicinomarket.com/api/onboarding/usuario?username=${USUARIO}`, "https://vicinomarket.com/api/onboarding/usuario"],
    [`GET /api/onboarding/usuario?username=${USUARIO}&intento=2`, "GET /api/onboarding/usuario?intento=2"],
    [`/api/onboarding/usuario?USERNAME=${USUARIO}`, "/api/onboarding/usuario"],
    [`/api/onboarding/usuario?user%6Eame=${USUARIO}`, "/api/onboarding/usuario"],
    [`/onboarding#username=${USUARIO}`, "/onboarding"],
    [
      `/login?next=${encodeURIComponent(`/api/onboarding/usuario?username=${USUARIO}`)}`,
      `/login?next=${encodeURIComponent("/api/onboarding/usuario")}`,
    ],
  ];
  for (const [entrada, esperada] of casos) {
    assert.equal(sanearUrl(entrada), esperada, entrada);
  }
  assert.equal(sanearParametros(`?username=${USUARIO}`), "");
  assert.equal(sanearParametros(`username=${USUARIO}&page=2`), "page=2");
  // Solo la clave exacta: otra que contiene la palabra no lleva el @usuario.
  assert.equal(sanearUrl("/perfil?username_disponible=1"), "/perfil?username_disponible=1");
});

test("el secreto de un pago, que Stripe deja en la direccion al volver del banco, no sale en ninguna URL", () => {
  const SECRETO = "pi_1_sintetico";
  const vuelta = `/pagar/o1?payment_intent=pi_1&payment_intent_client_secret=${SECRETO}&redirect_status=succeeded`;
  const limpia = "/pagar/o1?redirect_status=succeeded";
  const casos: Array<[string, string]> = [
    [vuelta, limpia],
    [`https://vicinomarket.com${vuelta}`, `https://vicinomarket.com${limpia}`],
    [`GET ${vuelta}`, `GET ${limpia}`],
    [`/login?next=${encodeURIComponent(vuelta)}`, `/login?next=${encodeURIComponent(limpia)}`],
  ];
  for (const [entrada, esperada] of casos) assert.equal(sanearUrl(entrada), esperada, entrada);

  const evento = sanearEvento({
    request: { url: `https://vicinomarket.com${vuelta}`, query_string: vuelta.slice(vuelta.indexOf("?") + 1), headers: { referer: `https://vicinomarket.com${vuelta}` } },
    breadcrumbs: [{ category: "navigation", data: { from: vuelta, to: "/chat/c1" } }],
  });
  assert.doesNotMatch(JSON.stringify(evento), /pi_1/);
});

test("las llaves de una cuenta y los pases de un solo uso no salen en ninguna URL", () => {
  const SECRETO = "SECRETO_SINTETICO";
  const claves = [
    // Entrar a VICINO: con Google o Apple, y desde un correo.
    ...["code", "state", "access_token", "refresh_token", "id_token", "token_hash", "provider_token", "provider_refresh_token"],
    // Conectar una cuenta de Meta y dar de alta sus avisos.
    ...["client_secret", "input_token", "fb_exchange_token", "appsecret_proof", "appsecret_time", "signed_request", "hub.verify_token"],
    // Los pases de VICINO para conectar una red.
    ...["boleto", "conexion"],
  ];
  for (const clave of claves) {
    const casos: Array<[string, string]> = [
      [`https://vicinomarket.com/x?a=1&${clave}=${SECRETO}&b=2`, "https://vicinomarket.com/x?a=1&b=2"],
      [`/x?${clave.toUpperCase()}=${SECRETO}`, "/x"],
      [`/x#${clave}=${SECRETO}&expires_in=3600`, "/x#expires_in=3600"],
      [`vicino://auth/callback?${clave}=${SECRETO}`, "vicino://auth/callback"],
      [`fetch GET https://graph.example.invalid/x?${clave}=${SECRETO}&b=2`, "fetch GET https://graph.example.invalid/x?b=2"],
      [`/login?next=${encodeURIComponent(`/x?${clave}=${SECRETO}`)}`, `/login?next=${encodeURIComponent("/x")}`],
    ];
    for (const [entrada, esperada] of casos) assert.equal(sanearUrl(entrada), esperada, entrada);
    assert.equal(sanearParametros(`?${clave}=${SECRETO}&next=%2F`), "?next=%2F");
  }
  // Solo la clave exacta: el motivo de un fallo al entrar se sigue viendo.
  const fallo = "/login?error=access_denied&error_code=otp_expired&estado=1";
  assert.equal(sanearUrl(fallo), fallo);
});

test("una direccion escrita dentro de un texto de la consola pierde lo mismo que suelta", () => {
  const CUENTA = "00000000-0000-4000-8000-00000000000a";
  const enConfirmar = (url: string) => `https://vicinomarket.com/confirmar-cuenta?next=${encodeURIComponent(url)}`;
  // Lo que escribe Next cuando falla la navegacion, al volver de Google o Apple.
  const frase = (url: string, punto = "") => `Failed to fetch RSC payload for ${enConfirmar(url)}${punto} Falling back to browser navigation.`;
  const miga = (texto: string) => ({
    category: "console",
    message: `${texto} TypeError: Load failed`,
    data: { logger: "console", arguments: [texto, "sin direccion"] },
  });
  const entrada = miga(frase(rutaParaTerminarBaja(CUENTA), "."));
  assert.ok(JSON.stringify(entrada).includes(CUENTA));
  assert.deepEqual(sanearBreadcrumb(entrada), miga(frase("/configuracion")));
  assert.deepEqual(sanearEvento({ breadcrumbs: [entrada] }).breadcrumbs, [miga(frase("/configuracion"))]);

  const casos: Array<[string, string]> = [
    ["500 en https://vicinomarket.com/admin/users?q=ana@example.invalid al cargar", "500 en https://vicinomarket.com/admin/users al cargar"],
    ['pidio "https://vicinomarket.com/api/onboarding/usuario?username=ana" y (https://vicinomarket.com/rankings?lat=19.04)', 'pidio "https://vicinomarket.com/api/onboarding/usuario" y (https://vicinomarket.com/rankings)'],
  ];
  for (const [texto, esperado] of casos) assert.equal(sanearBreadcrumb({ message: texto })?.message, esperado);

  // Sin nada que quitar sale el mismo objeto.
  const limpia = { category: "console", message: "1/2 listo: ver https://vicinomarket.com/buscar?q=pan. ¿Seguir? y/n", data: { arguments: ["a/b"] } };
  assert.equal(sanearBreadcrumb(limpia), limpia);
});

test("el id de la cuenta que se va a borrar no sale en ninguna URL", () => {
  const CUENTA = "00000000-0000-4000-8000-00000000000a";
  for (const pantalla of ["/configuracion", "/eliminar-cuenta"]) {
    // La direccion la arma la app: si el parametro cambia de nombre, esto falla.
    const vuelta = rutaParaTerminarBaja(CUENTA, pantalla);
    assert.ok(vuelta.includes(CUENTA));
    const enNext = (url: string) => `https://vicinomarket.com/auth/callback-server?next=${encodeURIComponent(url)}`;
    const casos: Array<[string, string]> = [
      [vuelta, pantalla],
      [`https://vicinomarket.com${vuelta}`, `https://vicinomarket.com${pantalla}`],
      [`GET ${vuelta}&_rsc=abc`, `GET ${pantalla}?_rsc=abc`],
      // La vuelta de Google, de Apple y del correo, en la web y en la app.
      [enNext(vuelta), enNext(pantalla)],
      [`vicino://auth/callback?next=${encodeURIComponent(vuelta)}`, `vicino://auth/callback?next=${encodeURIComponent(pantalla)}`],
      // Y esa vuelta dentro de otra direccion.
      [`/login?next=${encodeURIComponent(enNext(vuelta))}`, `/login?next=${encodeURIComponent(enNext(pantalla))}`],
    ];
    for (const [entrada, esperada] of casos) assert.equal(sanearUrl(entrada), esperada, entrada);

    const evento = sanearEvento({
      transaction: `GET ${vuelta}`,
      request: {
        url: `https://vicinomarket.com${vuelta}`,
        query_string: vuelta.slice(vuelta.indexOf("?") + 1),
        headers: { referer: enNext(vuelta) },
      },
      breadcrumbs: [{ category: "navigation", data: { from: enNext(vuelta), to: vuelta } }],
    });
    assert.ok(!JSON.stringify(evento).includes(CUENTA), JSON.stringify(evento));
  }
});

test("sanearEvento quita el dispositivo y el username de la peticion, los contextos y la transaccion", () => {
  const ruta = `${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}`;
  const evento = {
    transaction: `POST ${ruta}/${SERIE}`,
    request: {
      url: `https://vicinomarket.com${ruta}/${SERIE}`,
      headers: { referer: `https://vicinomarket.com/api/onboarding/usuario?username=${USUARIO}` },
    },
    contexts: {
      nextjs: { request_path: `${ruta}?passesUpdatedSince=1733500000` },
      trace: { data: { "url.path": ruta, "http.route": `${RUTA_WALLET}/[deviceId]/registrations/[passTypeId]` } },
    },
    sdkProcessingMetadata: { dynamicSamplingContext: { transaction: `POST ${ruta}/${SERIE}` } },
  };
  const resultado = sanearEvento(evento);

  sinDispositivoNiUsuario(resultado);
  const limpia = `${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}`;
  assert.equal(resultado.transaction, `POST ${limpia}/${SERIE}`);
  assert.equal(resultado.request.url, `https://vicinomarket.com${limpia}/${SERIE}`);
  assert.equal(resultado.request.headers.referer, "https://vicinomarket.com/api/onboarding/usuario");
  assert.equal(resultado.contexts.nextjs.request_path, `${limpia}?passesUpdatedSince=1733500000`);
  assert.deepEqual(resultado.contexts.trace.data, {
    "url.path": limpia,
    "http.route": `${RUTA_WALLET}/[deviceId]/registrations/[passTypeId]`,
  });
  assert.equal(resultado.sdkProcessingMetadata.dynamicSamplingContext.transaction, `POST ${limpia}/${SERIE}`);
});

test("sanearEvento quita el username de request.query_string en texto, objeto o pares", () => {
  const url = "https://vicinomarket.com/api/onboarding/usuario";
  assert.equal(sanearEvento({ request: { url, query_string: `username=${USUARIO}` } }).request.query_string, undefined);
  assert.deepEqual(
    sanearEvento({ request: { url, query_string: { username: USUARIO, intento: "2" } } }).request.query_string,
    { intento: "2" },
  );
  assert.deepEqual(
    sanearEvento({ request: { url, query_string: [["username", USUARIO], ["intento", "2"]] } }).request.query_string,
    [["intento", "2"]],
  );
});

test("el respaldo tampoco deja el dispositivo en el nombre de la transaccion ni en el contexto de muestreo", () => {
  const ruta = `${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}`;
  const evento = {
    event_id: "4".repeat(32),
    transaction: `GET ${ruta}?passesUpdatedSince=1733500000`,
    request: {
      get url(): string {
        throw new Error("sintetico");
      },
    },
    sdkProcessingMetadata: { dynamicSamplingContext: { transaction: `GET ${ruta}` } },
  };
  const resultado = sanearEvento(evento);

  sinDispositivoNiUsuario(resultado);
  assert.equal(resultado.request, undefined);
  assert.equal(resultado.transaction, `GET ${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}`);
});

/**
 * En Vercel la CDN enruta la ruta dinamica y le anade a la query sus
 * parametros: nxtP<segmento> (nxtI<segmento> en una ruta interceptada). Next
 * los quita de req.url despues (normalizeCdnUrl en
 * next/dist/server/server-utils.js), cuando el SDK ya leyo la URL. Repiten la
 * ruta, asi que salen todos, tambien cuando la ruta es la plantilla.
 */
test("los parametros de ruta que la CDN anade a la query (nxtP, nxtI) no salen", () => {
  const plantilla = `${RUTA_WALLET}/[deviceId]/registrations/[passTypeId]/[serial]`;
  const deLaCdn = `nxtPdeviceId=${DISPOSITIVO}&nxtPpassTypeId=${TIPO_DE_PASE}&nxtPserial=${SERIE}`;
  const casos: Array<[string, string]> = [
    [
      `${RUTA_WALLET}/${DISPOSITIVO}/registrations/${TIPO_DE_PASE}/${SERIE}?${deLaCdn}`,
      `${RUTA_WALLET}/${REDACTADO}/registrations/${TIPO_DE_PASE}/${SERIE}`,
    ],
    [`${plantilla}?${deLaCdn}`, plantilla],
    [
      `GET https://vicinomarket.com${plantilla}?passesUpdatedSince=1733500000&${deLaCdn}`,
      `GET https://vicinomarket.com${plantilla}?passesUpdatedSince=1733500000`,
    ],
    [`/fotos/${SERIE}?nxtIid=${SERIE}&vista=1`, `/fotos/${SERIE}?vista=1`],
  ];
  for (const [entrada, esperada] of casos) {
    assert.equal(sanearUrl(entrada), esperada, entrada);
  }
  assert.equal(sanearParametros(`?${deLaCdn}`), "");
  assert.equal(sanearParametros(`nxtPdeviceId=${DISPOSITIVO}&passesUpdatedSince=1733500000`), "passesUpdatedSince=1733500000");
  // Solo el prefijo de Next: una clave que empieza parecido se queda.
  assert.equal(sanearUrl("/buscar?nxt=1&next=3"), "/buscar?nxt=1&next=3");
});

/**
 * Vercel tambien manda esos parametros en la cabecera x-now-route-matches (en
 * las revalidaciones, segun base-server.js), que el SDK copia a request.headers
 * y a los atributos del span raiz.
 */
test("sanearEvento quita los nxtP de la CDN de la peticion, sus cabeceras y los atributos del span raiz", () => {
  const plantilla = `${RUTA_WALLET}/[deviceId]/registrations/[passTypeId]`;
  const query = `nxtPdeviceId=${DISPOSITIVO}&nxtPpassTypeId=${TIPO_DE_PASE}`;
  const url = `https://vicinomarket.com${plantilla}`;
  const resultado = sanearEvento({
    request: { url: `${url}?${query}`, query_string: query, headers: { host: "vicinomarket.com", "x-now-route-matches": query } },
    contexts: {
      trace: {
        data: {
          "http.target": `${plantilla}?${query}`,
          "url.query": `?${query}`,
          "http.route": plantilla,
          "http.request.header.x_now_route_matches": query,
        },
      },
    },
  });

  sinDispositivoNiUsuario(resultado);
  assert.equal(resultado.request.url, url);
  assert.equal(resultado.request.query_string, undefined);
  assert.deepEqual(resultado.request.headers, { host: "vicinomarket.com" });
  assert.equal(resultado.contexts.trace.data["http.target"], plantilla);
  assert.deepEqual(
    sanearEvento({ request: { url, query_string: { nxtPdeviceId: DISPOSITIVO, passesUpdatedSince: "1733500000" } } }).request
      .query_string,
    { passesUpdatedSince: "1733500000" },
  );
  assert.deepEqual(
    sanearEvento({ request: { url, query_string: [["nxtPdeviceId", DISPOSITIVO], ["passesUpdatedSince", "1733500000"]] } })
      .request.query_string,
    [["passesUpdatedSince", "1733500000"]],
  );
});

// Token de invitacion a una comunidad: secreto de 64 hex, sintetico aqui.
const TOKEN_INVITACION = "0123456789abcdef".repeat(4);

test("el token de invitacion se oculta en toda forma de URL", () => {
  const T = TOKEN_INVITACION;
  const casos: Array<[string, string]> = [
    [`/comunidades/unirse/${T}`, "/comunidades/unirse/[token]"],
    [`https://vicinomarket.com/comunidades/unirse/${T}`, "https://vicinomarket.com/comunidades/unirse/[token]"],
    [`GET /comunidades/unirse/${T}`, "GET /comunidades/unirse/[token]"],
    [`/comunidades/unirse/${T}?x=1`, "/comunidades/unirse/[token]?x=1"],
    [`/comunidades/unirse/${T}#ancla`, "/comunidades/unirse/[token]#ancla"],
    [`/comunidades/unirse/${T}/qr`, "/comunidades/unirse/[token]/qr"],
    [`/comunidades/unirse/${T}/qr?x=1`, "/comunidades/unirse/[token]/qr?x=1"],
    [`/COMUNIDADES/UNIRSE/${T.toUpperCase()}`, "/COMUNIDADES/UNIRSE/[token]"],
    // No es hex ni de 64: se reemplaza igual lo que haya en el tramo.
    ["/comunidades/unirse/no-es-hex_Zz", "/comunidades/unirse/[token]"],
    // Dentro de next=, codificada en minusculas o mayusculas.
    [`/login?next=${encodeURIComponent(`/comunidades/unirse/${T}`)}`, "/login?next=%2Fcomunidades%2Funirse%2F[token]"],
    [`/login?next=%2fcomunidades%2funirse%2f${T}&x=1`, "/login?next=%2fcomunidades%2funirse%2f[token]&x=1"],
    [`/login?next=%2Fcomunidades%2Funirse%2F${T}%2Fqr`, "/login?next=%2Fcomunidades%2Funirse%2F[token]%2Fqr"],
    // Doble codificada.
    [`/login?next=%252Fcomunidades%252Funirse%252F${T}`, "/login?next=%252Fcomunidades%252Funirse%252F[token]"],
  ];
  for (const [entrada, esperada] of casos) {
    const limpia = sanearUrl(entrada);
    assert.equal(limpia, esperada, entrada);
    assert.ok(!limpia.toLowerCase().includes(T), limpia);
    // Idempotente: una segunda pasada no cambia nada.
    assert.equal(sanearUrl(limpia), limpia, `segunda pasada de ${entrada}`);
  }
  for (const texto of ["/comunidades/unirse/[token]", "/comunidades/unirse", "/comunidades/unirse/", "/comunidades/otra-cosa/abc"]) {
    assert.equal(ocultarTokenDeInvitacion(texto), texto);
    assert.equal(sanearUrl(texto), texto);
  }
  // Tambien como texto suelto, sin pasar por sanearUrl.
  assert.equal(ocultarTokenDeInvitacion(`ir a /comunidades/unirse/${T} ya`), "ir a /comunidades/unirse/[token] ya");
  // Lineal: un tramo enorme sin separadores no se cuelga.
  const inicio = Date.now();
  ocultarTokenDeInvitacion(`/comunidades/unirse/${"a".repeat(200_000)}`);
  ocultarTokenDeInvitacion(`/comunidades/unirse/${"%25".repeat(50_000)}`);
  assert.ok(Date.now() - inicio < 2_000, "el saneo tardo demasiado");
});

test("el codigo de una solicitud de borrado sale como [redactado] en toda forma de URL y en cada visita", () => {
  const C = "0a".repeat(16);
  const casos: Array<[string, string]> = [
    [`/borrado-de-datos/${C}`, `/borrado-de-datos/${REDACTADO}`],
    [`https://vicinomarket.com/borrado-de-datos/${C}`, `https://vicinomarket.com/borrado-de-datos/${REDACTADO}`],
    [`GET /borrado-de-datos/${C}`, `GET /borrado-de-datos/${REDACTADO}`],
    [`/borrado-de-datos/${C}/?x=1#ancla`, `/borrado-de-datos/${REDACTADO}/?x=1#ancla`],
    [`//borrado-de-datos//${C.toUpperCase()}`, `//borrado-de-datos//${REDACTADO}`],
    [`/login?next=${encodeURIComponent(`/borrado-de-datos/${C}`)}`, `/login?next=${encodeURIComponent(`/borrado-de-datos/${REDACTADO}`)}`],
  ];
  for (const [entrada, esperada] of casos) {
    assert.equal(sanearUrl(entrada), esperada, entrada);
    assert.equal(sanearUrl(esperada), esperada, `segunda pasada de ${entrada}`);
  }
  // La plantilla de la ruta y lo que solo se parece se quedan igual.
  for (const texto of ["GET /borrado-de-datos/[codigo]", "/borrado-de-datos", "/borrado-de-datos/", `/x-borrado-de-datos/${C}`, `/borrado-de-datosx/${C}`]) {
    assert.equal(sanearUrl(texto), texto);
  }

  const ruta = `/borrado-de-datos/${C}`;
  const visita = sanearEvento({
    transaction: `GET ${ruta}`,
    request: { url: `https://vicinomarket.com${ruta}?nxtPcodigo=${C}`, query_string: `nxtPcodigo=${C}`, headers: { referer: `https://vicinomarket.com${ruta}`, "x-now-route-matches": `nxtPcodigo=${C}` } },
    contexts: { trace: { data: { "http.target": ruta, "url.path": ruta, "http.route": "/borrado-de-datos/[codigo]" } }, nextjs: { request_path: ruta } },
    breadcrumbs: [{ category: "navigation", data: { from: ruta, to: "/" } }],
    spans: [{ description: `GET ${ruta}`, data: { "url.full": `https://vicinomarket.com${ruta}` } }],
    sdkProcessingMetadata: { dynamicSamplingContext: { transaction: `GET ${ruta}` } },
  } as never);
  assert.ok(!JSON.stringify(visita).includes(C), JSON.stringify(visita));

  const inicio = Date.now();
  sanearUrl(`/borrado-de-datos${"/".repeat(200_000)}`);
  sanearUrl("/borrado-de-datos".repeat(20_000));
  assert.ok(Date.now() - inicio < 2_000, "el saneo tardo demasiado");
});

test("el token de invitacion tambien se oculta en la query como texto y en el evento", () => {
  const T = TOKEN_INVITACION;
  assert.equal(
    sanearParametros(`next=%2Fcomunidades%2Funirse%2F${T}`),
    "next=%2Fcomunidades%2Funirse%2F[token]",
  );
  assert.equal(sanearParametros(`?next=/comunidades/unirse/${T}`), "?next=/comunidades/unirse/[token]");
  assert.equal(
    sanearParametros(`?a=1&next=%2Fcomunidades%2Funirse%2F${T}%2Fqr`),
    "?a=1&next=%2Fcomunidades%2Funirse%2F[token]%2Fqr",
  );
  assert.equal(quitarQuery(`GET /comunidades/unirse/${T}?x=1`), "GET /comunidades/unirse/[token]");
  const evento = sanearEvento({
    request: { url: `https://vicinomarket.com/login?next=%2Fcomunidades%2Funirse%2F${T}`, query_string: `next=%2Fcomunidades%2Funirse%2F${T}` },
    breadcrumbs: [{ category: "navigation", data: { "http.query": `?next=%2Fcomunidades%2Funirse%2F${T}` } }],
  } as never);
  assert.ok(!JSON.stringify(evento).toLowerCase().includes(T), JSON.stringify(evento));
});

test("el token de invitacion se oculta tambien tras barras repetidas, tal cual o codificadas", () => {
  // Sintetico y de baja entropia, para que el escaneo de secretos no lo confunda con una llave.
  const T = "ab".repeat(32);
  const casos: Array<[string, string]> = [
    // Dos barras o mas en cada separador: antes de comunidades, antes de unirse y antes del token.
    [`/comunidades/unirse//${T}`, "/comunidades/unirse//[token]"],
    [`/comunidades//unirse/${T}`, "/comunidades//unirse/[token]"],
    [`//comunidades/unirse/${T}`, "//comunidades/unirse/[token]"],
    [`///comunidades///unirse///${T}/qr`, "///comunidades///unirse///[token]/qr"],
    [`https://vicinomarket.com/comunidades/unirse//${T}?x=1`, "https://vicinomarket.com/comunidades/unirse//[token]?x=1"],
    [
      `https://vicinomarket.com//comunidades//unirse//${T}#ancla`,
      "https://vicinomarket.com//comunidades//unirse//[token]#ancla",
    ],
    [`GET /comunidades//unirse//${T}`, "GET /comunidades//unirse//[token]"],
    // Codificadas (%2F%2F), dos veces (%252F%252F) y mezcladas con las barras tal cual.
    [`/login?next=%2Fcomunidades%2Funirse%2F%2F${T}`, "/login?next=%2Fcomunidades%2Funirse%2F%2F[token]"],
    [
      `/login?next=%2F%2Fcomunidades%2F%2Funirse%2F%2F${T}&x=1`,
      "/login?next=%2F%2Fcomunidades%2F%2Funirse%2F%2F[token]&x=1",
    ],
    [
      `/login?next=%252Fcomunidades%252F%252Funirse%252F%252F${T}`,
      "/login?next=%252Fcomunidades%252F%252Funirse%252F%252F[token]",
    ],
    [
      `/login?next=%2fcomunidades%2F%252funirse/%2F${T}%2Fqr`,
      "/login?next=%2fcomunidades%2F%252funirse/%2F[token]%2Fqr",
    ],
    [`/comunidades/%2Funirse%2F/${T}`, "/comunidades/%2Funirse%2F/[token]"],
  ];
  for (const [entrada, esperada] of casos) {
    const limpia = sanearUrl(entrada);
    assert.equal(limpia, esperada, entrada);
    assert.ok(!limpia.toLowerCase().includes(T), limpia);
    assert.equal(sanearUrl(limpia), limpia, `segunda pasada de ${entrada}`);
  }
  // En la query suelta: el valor de un parametro, codificado o no.
  assert.equal(
    sanearParametros(`next=%2Fcomunidades%2F%2Funirse%2F%2F${T}`),
    "next=%2Fcomunidades%2F%2Funirse%2F%2F[token]",
  );
  assert.equal(sanearParametros(`?a=1&next=/comunidades//unirse//${T}`), "?a=1&next=/comunidades//unirse//[token]");
  assert.equal(quitarQuery(`GET /comunidades/unirse//${T}?x=1`), "GET /comunidades/unirse//[token]");
  // En una miga de navegacion y en el evento (query como texto y como objeto).
  const miga = sanearBreadcrumb({
    category: "navigation",
    data: { from: `/comunidades//unirse//${T}`, to: `https://vicinomarket.com/comunidades/unirse/%2F${T}/qr` },
  });
  assert.deepEqual(miga?.data, {
    from: "/comunidades//unirse//[token]",
    to: "https://vicinomarket.com/comunidades/unirse/%2F[token]/qr",
  });
  const evento = sanearEvento({
    request: {
      url: `https://vicinomarket.com/login?next=%2Fcomunidades%2F%2Funirse%2F%2F${T}`,
      query_string: `next=%252Fcomunidades%252F%252Funirse%252F%252F${T}`,
    },
    breadcrumbs: [{ category: "http", data: { url: "/login", "http.query": { next: `%2Fcomunidades%2F/unirse/%2F${T}` } } }],
  });
  assert.deepEqual(evento.request, {
    url: "https://vicinomarket.com/login?next=%2Fcomunidades%2F%2Funirse%2F%2F[token]",
    query_string: "next=%252Fcomunidades%252F%252Funirse%252F%252F[token]",
  });
  assert.deepEqual(evento.breadcrumbs?.[0]?.data, {
    url: "/login",
    "http.query": { next: "%2Fcomunidades%2F/unirse/%2F[token]" },
  });
  for (const limpio of [miga, evento]) {
    assert.ok(!JSON.stringify(limpio).toLowerCase().includes(T), JSON.stringify(limpio));
  }
  // Sin tramo detras de las barras, o en una ruta que solo se parece, no hay nada que ocultar.
  for (const texto of [
    "/comunidades/unirse/",
    "/comunidades/unirse//",
    "/comunidades//unirse///",
    "/comunidades/unirse//?x=1",
    "/comunidades/unirse//#ancla",
    "/login?next=%2Fcomunidades%2Funirse%2F%2F",
    "/login?next=%2Fcomunidades%2Funirse%2F%2F&x=1",
    "/comunidades//otra-cosa//abc",
    "/micomunidades//unirse//abc",
  ]) {
    assert.equal(ocultarTokenDeInvitacion(texto), texto);
    assert.equal(sanearUrl(texto), texto);
  }
  // Lineal: tiras enormes de barras, delante o detras de comunidades y unirse, no lo cuelgan.
  const inicio = Date.now();
  ocultarTokenDeInvitacion(`unirse${"/".repeat(200_000)}comunidades`);
  ocultarTokenDeInvitacion(`/comunidades${"/".repeat(200_000)}unirse`);
  ocultarTokenDeInvitacion(`/comunidades${"%2F".repeat(60_000)}`);
  ocultarTokenDeInvitacion(`/comunidades/unirse${"%2F".repeat(60_000)}?`);
  ocultarTokenDeInvitacion(`/comunidades/unirse/${"%252F".repeat(40_000)}`);
  ocultarTokenDeInvitacion("/comunidades/unirse".repeat(20_000));
  assert.ok(Date.now() - inicio < 2_000, "el saneo tardo demasiado");
});

test("con el prefijo de invitacion repetido, el token es lo que va tras el ultimo", () => {
  // Sintetico y de baja entropia, para que el escaneo de secretos no lo confunda con una llave.
  const T = "ab".repeat(32);
  const casos: Array<[string, string]> = [
    [`/comunidades/unirse/comunidades/unirse/${T}`, "/comunidades/unirse/comunidades/unirse/[token]"],
    [`/comunidades/unirse//comunidades/unirse/${T}`, "/comunidades/unirse//comunidades/unirse/[token]"],
    [`/comunidades//unirse/comunidades/unirse/${T}`, "/comunidades//unirse/comunidades/unirse/[token]"],
    // Tres veces, en cualquier mayuscula, y con lo que sigue al token.
    [
      `/comunidades/unirse/comunidades/unirse///comunidades//unirse//${T}/qr?x=1`,
      "/comunidades/unirse/comunidades/unirse///comunidades//unirse//[token]/qr?x=1",
    ],
    [`/Comunidades/Unirse/COMUNIDADES/UNIRSE/${T.toUpperCase()}`, "/Comunidades/Unirse/COMUNIDADES/UNIRSE/[token]"],
    // Con host, y con el metodo delante.
    [
      `https://vicinomarket.com/comunidades/unirse//comunidades/unirse/${T}?x=1`,
      "https://vicinomarket.com/comunidades/unirse//comunidades/unirse/[token]?x=1",
    ],
    [
      `https://vicinomarket.com/comunidades/unirse/comunidades/unirse/${T}#ancla`,
      "https://vicinomarket.com/comunidades/unirse/comunidades/unirse/[token]#ancla",
    ],
    [`GET /comunidades//unirse/comunidades/unirse/${T}`, "GET /comunidades//unirse/comunidades/unirse/[token]"],
    // En el next= del login: tal cual, codificado, dos veces y mezclado.
    [
      `/login?next=/comunidades/unirse/comunidades/unirse/${T}&x=1`,
      "/login?next=/comunidades/unirse/comunidades/unirse/[token]&x=1",
    ],
    [
      `/login?next=%2Fcomunidades%2Funirse%2Fcomunidades%2Funirse%2F${T}&x=1`,
      "/login?next=%2Fcomunidades%2Funirse%2Fcomunidades%2Funirse%2F[token]&x=1",
    ],
    [
      `/login?next=%2Fcomunidades%2Funirse%2F%2Fcomunidades%2Funirse%2F${T}`,
      "/login?next=%2Fcomunidades%2Funirse%2F%2Fcomunidades%2Funirse%2F[token]",
    ],
    [
      `/login?next=%2fcomunidades%2F%2funirse%2fcomunidades%2Funirse%2f${T}%2Fqr`,
      "/login?next=%2fcomunidades%2F%2funirse%2fcomunidades%2Funirse%2f[token]%2Fqr",
    ],
    [
      `/login?next=%252Fcomunidades%252Funirse%252Fcomunidades%252Funirse%252F${T}`,
      "/login?next=%252Fcomunidades%252Funirse%252Fcomunidades%252Funirse%252F[token]",
    ],
    [`/comunidades/unirse/%2Fcomunidades%2Funirse/${T}`, "/comunidades/unirse/%2Fcomunidades%2Funirse/[token]"],
  ];
  for (const [entrada, esperada] of casos) {
    const limpia = sanearUrl(entrada);
    assert.equal(limpia, esperada, entrada);
    assert.ok(!limpia.toLowerCase().includes(T), limpia);
    assert.equal(sanearUrl(limpia), limpia, `segunda pasada de ${entrada}`);
  }
  assert.equal(
    sanearParametros(`next=%2Fcomunidades%2Funirse%2F%2Fcomunidades%2Funirse%2F${T}`),
    "next=%2Fcomunidades%2Funirse%2F%2Fcomunidades%2Funirse%2F[token]",
  );
  assert.equal(
    quitarQuery(`GET /comunidades/unirse/comunidades/unirse/${T}?x=1`),
    "GET /comunidades/unirse/comunidades/unirse/[token]",
  );
  // Un tramo que solo empieza como el prefijo es un tramo como cualquier otro.
  assert.equal(sanearUrl("/comunidades/unirse/comunidades"), "/comunidades/unirse/[token]");
  assert.equal(sanearUrl("/comunidades/unirse/comunidades?x=1"), "/comunidades/unirse/[token]?x=1");
  assert.equal(sanearUrl(`/comunidades/unirse/comunidades${T}`), "/comunidades/unirse/[token]");
  // Lineal: el prefijo miles de veces, y tiras enormes de barras alrededor del segundo, no lo cuelgan.
  const inicio = Date.now();
  ocultarTokenDeInvitacion("/comunidades/unirse/".repeat(20_000));
  ocultarTokenDeInvitacion("/comunidades/unirse/comunidades////////".repeat(10_000));
  ocultarTokenDeInvitacion(`/comunidades/unirse${"/".repeat(200_000)}comunidades/unirse/x`);
  ocultarTokenDeInvitacion(`/comunidades/unirse/comunidades${"/".repeat(200_000)}`);
  ocultarTokenDeInvitacion(`/comunidades/unirse/comunidades${"%2F".repeat(60_000)}unirse`);
  ocultarTokenDeInvitacion(`/comunidades/unirse${"%252F".repeat(40_000)}comunidades%252Funirse%252F`);
  assert.ok(Date.now() - inicio < 2_000, "el saneo tardo demasiado");
});

test("una tira de 64 hexadecimales o mas sale entera como [token], fuera de toda URL", () => {
  // Sintetico y de baja entropia, para que el escaneo de secretos no lo confunda con una llave.
  const T = "ab".repeat(32);
  assert.equal(ocultarHexadecimalLargo(T), "[token]");
  assert.equal(ocultarHexadecimalLargo(T.toUpperCase()), "[token]");
  // Los parametros de la ruta en una cabecera, sin nada que parezca URL.
  assert.equal(ocultarHexadecimalLargo(`nxtPtoken=${T}`), "nxtPtoken=[token]");
  // El 22 de %22 va pegado al token y no es suyo: se queda, y el final del token no queda a la vista.
  assert.equal(ocultarHexadecimalLargo(`%2C%22${T}%22%2C`), "%2C%22[token]%22%2C");
  assert.equal(ocultarHexadecimalLargo(`%C3%A1${T}`), "%C3%A1[token]");
  assert.equal(ocultarHexadecimalLargo(`%2522${T}%2522`), "%2522[token]%2522");
  // Un porcentaje suelto no es un codigo: no se lleva las dos primeras letras del token.
  assert.equal(ocultarHexadecimalLargo(`100%${T}`), "100%[token]");
  assert.equal(ocultarHexadecimalLargo(`${T}${T}`), "[token]");
  // Menos de 64 se queda: identificadores de traza (32) o de una Server Action (42).
  const corto = T.slice(0, 63);
  assert.equal(ocultarHexadecimalLargo(corto), corto);
  // Sin tiras largas, el mismo texto; y una segunda pasada no cambia nada.
  for (const texto of ["[token]", "nxtPtoken=[token]", "sintetico", ""]) {
    assert.equal(ocultarHexadecimalLargo(texto), texto);
  }
  // Lineal: tiras de 63 una tras otra no lo cuelgan.
  const inicio = Date.now();
  ocultarHexadecimalLargo(`${corto}-`.repeat(5_000));
  assert.ok(Date.now() - inicio < 2_000, "el saneo tardo demasiado");
});

test("lo que el SDK de Upstash escribe en la consola llega a Sentry sin las ordenes que mando", () => {
  // «Failed to record analytics»: lo escribe el SDK, con el error entero, si el freno contesta y su analitica no.
  const ordenes = JSON.stringify([["zincrby", "rl:auth:events:1", 1, { identifier: "otp:v:ana@example.invalid" }]]);
  const error = Object.assign(new Error(`ERR max daily request limit exceeded, command was: ${ordenes}`), { name: "UpstashError" });
  const miga = {
    category: "console",
    message: `Failed to record analytics ${error}`,
    data: { logger: "console", arguments: ["Failed to record analytics", error] },
  };
  assert.deepEqual(sanearBreadcrumb(miga), {
    category: "console",
    message: "Failed to record analytics UpstashError: ERR max daily request limit exceeded",
    data: { logger: "console", arguments: ["Failed to record analytics", "UpstashError: ERR max daily request limit exceeded"] },
  });
  // Cualquier otro error pasa tal cual, con su pila.
  const otra = { category: "console", message: "fallo Error: x", data: { arguments: ["fallo", new Error("x")] } };
  assert.equal(sanearBreadcrumb(otra), otra);
});

test("una direccion con miles de digitos dentro de una frase no frena la pagina", () => {
  const inicio = Date.now();
  sanearBreadcrumb({ category: "console", message: `ver https://vicinomarket.com/?${"1".repeat(100_000)}a=1` });
  assert.ok(Date.now() - inicio < 2_000, "el saneo tardo demasiado");
});

test("el token de invitacion tampoco sale si el enlace llega escrito de otra forma", () => {
  const T = TOKEN_INVITACION;
  const rutas = [
    // Letras codificadas en la ruta.
    `/%63omunidades/unirse/${T}`,
    `/comunidades/%75nirse/${T}`,
    `/%63omunidades/%75nirse/${T.toUpperCase()}/qr`,
    // Segmentos de punto entre medias, tal cual o codificados.
    `/comunidades/./unirse/${T}`,
    `/comunidades/unirse/./${T}`,
    `/comunidades/unirse/%2E/${T}`,
    `/comunidades/x/../unirse/${T}`,
  ];
  for (const ruta of rutas) {
    const formas: Array<[string, (texto: string) => string]> = [
      [ruta, sanearUrl],
      [`https://vicinomarket.com${ruta}?x=1#ancla`, sanearUrl],
      [`/login?next=${encodeURIComponent(ruta)}`, sanearUrl],
      [`/login?next=${encodeURIComponent(encodeURIComponent(ruta))}`, sanearUrl],
      [`GET ${ruta}?x=1`, quitarQuery],
      [`?a=1&next=${encodeURIComponent(ruta)}`, sanearParametros],
      [`next=${ruta}`, sanearParametros],
    ];
    for (const [texto, limpiar] of formas) {
      const limpio = limpiar(texto);
      assert.doesNotMatch(limpio, /[\da-f]{32}/i, `quedo el token en ${limpio}`);
      assert.ok(limpio.includes("[token]"), limpio);
      assert.equal(limpiar(limpio), limpio, "una segunda pasada no cambia nada");
    }
  }
  // Solo cambia el token: las barras de alrededor, tal cual o codificadas, se quedan.
  assert.equal(sanearUrl(`/comunidades/./unirse/${T}/qr?x=1`), "/comunidades/./unirse/[token]/qr?x=1");
  assert.equal(
    sanearUrl(`/login?next=%2Fcomunidades%2F.%2Funirse%2F${T}%2Fqr`),
    "/login?next=%2Fcomunidades%2F.%2Funirse%2F[token]%2Fqr",
  );
  assert.equal(
    sanearUrl(`/login?next=%252F%2563omunidades%252Funirse%252F${T}`),
    "/login?next=%252F%2563omunidades%252Funirse%252F[token]",
  );
  // Lineal: miles de porcentajes, o un porcentaje con miles de 25 detras, no lo cuelgan.
  const inicio = Date.now();
  sanearUrl(`/x?a=${"%25".repeat(50_000)}`);
  sanearUrl(`/x?a=%${"25".repeat(100_000)}`);
  assert.ok(Date.now() - inicio < 2_000, "el saneo tardo demasiado");
});

test("el token tampoco sale si alguna de sus letras llega codificada, una o dos veces", () => {
  const T = TOKEN_INVITACION;
  const una = (letra: string) => `%${letra.charCodeAt(0).toString(16)}`;
  const dos = (letra: string) => encodeURIComponent(una(letra));
  /** El token con la letra de cada sitio de `sitios` escrita con `forma`. */
  const con = (forma: (letra: string) => string, ...sitios: number[]) =>
    [...T].map((letra, i) => (sitios.includes(i) ? forma(letra) : letra)).join("");
  const formas = [
    con(una, 0),
    con(una, 63),
    con(una, 31),
    con(una, 5, 6, 40).toUpperCase(),
    con(dos, 0, 20, 63),
    [...T].map(una).join(""),
    [...T].map(dos).join(""),
  ];
  for (const forma of formas) {
    assert.equal(ocultarHexadecimalLargo(forma), "[token]");
    assert.equal(ocultarHexadecimalLargo(`"${forma}"`), '"[token]"');
    // Con la ruta tambien codificada, la regla de /comunidades/unirse/ no la reconoce.
    for (const ruta of [`/%63omunidades/unirse/${forma}`, `/comunidades/%75nirse/${forma}/qr?x=1`]) {
      for (const limpio of [
        sanearUrl(ruta),
        sanearUrl(`https://vicinomarket.com${ruta}`),
        sanearUrl(`/login?next=${encodeURIComponent(ruta)}`),
        quitarQuery(`GET ${ruta}`),
        sanearParametros(`?a=1&next=${encodeURIComponent(ruta)}`),
      ]) {
        const abierto = decodeURIComponent(decodeURIComponent(limpio));
        assert.doesNotMatch(abierto, /[\da-f]{16}/i, `quedo el token en ${limpio}`);
        assert.ok(limpio.includes("[token]"), limpio);
      }
    }
  }
  assert.equal(sanearUrl(`/%63omunidades/unirse/${con(una, 0)}/qr`), "/%63omunidades/unirse/[token]/qr");
  // El identificador de una Server Action (42) se queda, tambien codificado.
  const corto = [...T.slice(0, 42)].map(una).join("");
  assert.equal(ocultarHexadecimalLargo(corto), corto);
  // Lineal: tiras que casi llegan a 64, una tras otra, no lo cuelgan.
  const inicio = Date.now();
  ocultarHexadecimalLargo(`${[...T.slice(0, 62)].map(una).join("")}-`.repeat(3_000));
  ocultarHexadecimalLargo("%61".repeat(100_000));
  assert.ok(Date.now() - inicio < 2_000, "el saneo tardo demasiado");
});

test("una imagen incrustada se queda como esta, aunque sus letras parezcan un token", () => {
  // En base64, una franja del mismo color son muchas A seguidas, y la A tambien es hexadecimal.
  const imagen = `data:image/png;base64,iVBORw0KGgo${"A".repeat(200)}ggg==`;
  assert.equal(sanearUrl(imagen), imagen);
  assert.equal(quitarQuery(imagen), imagen);
});

test("una direccion con su ? o su # codificados pierde lo mismo que escrita normal", () => {
  const casos: Array<[string, string]> = [
    [`/admin/users%3Fq=${CORREO}`, "/admin/users"],
    [`/admin/users%3fq%3D${CORREO_CODIFICADO}`, "/admin/users"],
    [`/admin/users%253Fq%253D${CORREO}`, "/admin/users"],
    [`/admin/users%23${CORREO}`, "/admin/users"],
    [`https://vicinomarket.com/buscar%3Fq=pan&lat=${LAT}&lng=${LNG}`, "https://vicinomarket.com/buscar?q=pan"],
    [`GET /mapa%3Fmodo%3Dcerca%26lat%3D${LAT}%26lng%3D${LNG}`, "GET /mapa?modo=cerca"],
    [`/buscar%3Flat=${LAT}?q=pan&lng=${LNG}`, "/buscar?q=pan"],
    [`/login%3Fnext%3D%252Fadmin%252Fusers%253Fq%253D${CORREO}`, "/login?next=%2Fadmin%2Fusers"],
    // Y dentro del valor de un parametro que no empieza con barra.
    [`/ir?a=buscar%3Fq%3Dpan%26lat%3D${LAT}`, "/ir?a=buscar%3Fq%3Dpan"],
  ];
  for (const [entrada, esperada] of casos) {
    assert.equal(sanearUrl(entrada), esperada, entrada);
    assert.equal(sanearUrl(esperada), esperada, "una segunda pasada no cambia nada");
    sinBusqueda(sanearUrl(entrada));
  }
  assert.equal(quitarQuery(`/buscar%3Fq=${CORREO}`), "/buscar");
  // Un signo que es parte del nombre, y una pregunta de verdad, se quedan como estan.
  for (const igual of ["/comida/a%2Fb%3Fc", "/comida/pan%231", "/buscar%3Fq=pan", "/buscar?q=%C2%BFd%C3%B3nde%3F", "/50%", "/%3", "/a%3F%"]) {
    assert.equal(sanearUrl(igual), igual);
  }
});

test("un codigo repetido muchas veces delante del ? tampoco deja pasar la query", () => {
  const limpia = sanearUrl(`/buscar%${"25".repeat(50)}3Flat=${LAT}`);
  sinBusqueda(limpia);
});

test("toda llave de larga o corta vida sale de la direccion, se llame como se llame", () => {
  for (const clave of ["long_lived_token", "LONG_LIVED_TOKEN", "long_lived_access_token", "short_lived_token", "longLivedToken", "page_token", "app_secret", "token"]) {
    assert.equal(sanearUrl(`/x?a=1&${clave}=LLAVE-SINTETICA&b=2`), "/x?a=1&b=2", clave);
  }
  // Lo que solo se parece se queda.
  assert.equal(sanearUrl("/x?tokens_usados=3&secretaria=1"), "/x?tokens_usados=3&secretaria=1");
});
