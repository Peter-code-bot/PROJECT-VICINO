import assert from "node:assert/strict";
import test from "node:test";
import { sanearEvento } from "./saneo-ubicacion";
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

test("una tira de 64 hexadecimales o mas sale entera como [token], fuera de toda URL", () => {
  // Sintetico y de baja entropia, para que el escaneo de secretos no lo confunda con una llave.
  const T = "ab".repeat(32);
  assert.equal(ocultarHexadecimalLargo(T), "[token]");
  assert.equal(ocultarHexadecimalLargo(T.toUpperCase()), "[token]");
  // Los parametros de la ruta en una cabecera, sin nada que parezca URL.
  assert.equal(ocultarHexadecimalLargo(`nxtPtoken=${T}`), "nxtPtoken=[token]");
  // El 22 de %22 va pegado al token: entra en la tira y el final del token no queda a la vista.
  assert.equal(ocultarHexadecimalLargo(`%2C%22${T}%22%2C`), "%2C%[token]%22%2C");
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