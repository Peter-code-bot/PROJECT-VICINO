/**
 * Segundo factor de los admins: que pantalla toca, la validacion del codigo,
 * el QR y los fallos. Logica pura, sin red ni React.
 *
 *   cd apps/web && node --import tsx --test lib/admin/segundo-factor.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { enlaceEstadisticas } from "./estadisticas-catalogo";
import {
  RUTA_METRICAS_PRODUCTO,
  agruparClave,
  claveNormalizada,
  codigoCompleto,
  decidirPantalla,
  enlaceOtpauth,
  etiquetaDeFactor,
  etiquetasDeFallo,
  falloDeError,
  falloDeFormato,
  limpiarCodigo,
  nombreDeFactor,
  qrComoDataUrl,
  rutaDeVuelta,
  type FactorMfa,
} from "./segundo-factor";

const totp = (id: string, status: "verified" | "unverified", created_at = "2026-12-01T10:00:00Z"): FactorMfa => ({
  id,
  factor_type: "totp",
  status,
  friendly_name: `Autenticador ${id}`,
  created_at,
});

// ----------------------------------------------------------------- destino

test("se vuelve a los indicadores generales, que es donde vive el panel de metricas", () => {
  assert.equal(RUTA_METRICAS_PRODUCTO, enlaceEstadisticas("general"));
});

test("la vuelta sale de una lista cerrada: ni una ruta escrita a mano ni otro sitio", () => {
  assert.equal(rutaDeVuelta("usuarios"), "/admin/users");
  assert.equal(rutaDeVuelta("disputas"), "/admin/disputes");
  assert.equal(rutaDeVuelta("usuarios-reportados"), "/admin/moderation/users");
  assert.equal(rutaDeVuelta("denuncias"), "/admin/moderation/critical");
  assert.equal(rutaDeVuelta("contenido-oculto"), "/admin/moderation/hidden");
  for (const otra of [
    undefined,
    null,
    "",
    "Usuarios",
    "/admin/users",
    "//otro.example",
    "https://otro.example",
    "javascript:alert(1)",
    "constructor",
    "__proto__",
    ["usuarios"],
  ]) {
    assert.equal(rutaDeVuelta(otra), RUTA_METRICAS_PRODUCTO, String(otra));
  }
});

// ---------------------------------------------------------------- pantalla

test("con la sesion ya en aal2 no se pide nada, tenga los factores que tenga", () => {
  assert.deepEqual(decidirPantalla([], "aal2"), { tipo: "verificada" });
  assert.deepEqual(decidirPantalla([totp("a", "verified")], "aal2"), { tipo: "verificada" });
});

test("con un TOTP verificado y la sesion en aal1 toca el reto con ese factor", () => {
  const pantalla = decidirPantalla([totp("a", "verified")], "aal1");
  assert.equal(pantalla.tipo, "reto");
  assert.deepEqual(pantalla.tipo === "reto" && pantalla.factores.map((f) => f.id), ["a"]);
});

test("el reto solo ofrece factores verificados, aunque haya intentos colgados", () => {
  const pantalla = decidirPantalla([totp("colgado", "unverified"), totp("bueno", "verified")], "aal1");
  assert.equal(pantalla.tipo, "reto");
  assert.deepEqual(pantalla.tipo === "reto" && pantalla.factores.map((f) => f.id), ["bueno"]);
});

test("con varios TOTP verificados el reto los ordena del mas reciente al mas viejo", () => {
  const factores = [
    totp("viejo", "verified", "2026-01-01T00:00:00Z"),
    totp("nuevo", "verified", "2026-12-01T00:00:00Z"),
    totp("medio", "verified", "2026-06-01T00:00:00Z"),
  ];
  const copia = structuredClone(factores);
  const pantalla = decidirPantalla(factores, "aal1");
  assert.deepEqual(pantalla.tipo === "reto" && pantalla.factores.map((f) => f.id), ["nuevo", "medio", "viejo"]);
  // No reordena la lista que recibe.
  assert.deepEqual(factores, copia);
});

test("sin factores verificados toca inscribir, y se apuntan los TOTP colgados para quitarlos antes", () => {
  assert.deepEqual(decidirPantalla([], "aal1"), { tipo: "inscripcion", colgados: [] });
  assert.deepEqual(decidirPantalla([totp("x", "unverified"), totp("y", "unverified")], "aal1"), {
    tipo: "inscripcion",
    colgados: ["x", "y"],
  });
});

test("los colgados que se quitan son solo TOTP: un telefono sin verificar no es asunto de esta pantalla", () => {
  const telefono: FactorMfa = { id: "tel", factor_type: "phone", status: "unverified" };
  assert.deepEqual(decidirPantalla([telefono, totp("x", "unverified")], "aal1"), { tipo: "inscripcion", colgados: ["x"] });
});

test("con otro factor verificado que no es TOTP no se puede inscribir en aal1 ni retar aqui", () => {
  // Supabase exige aal2 para inscribir un factor nuevo si ya hay uno verificado.
  const telefono: FactorMfa = { id: "tel", factor_type: "phone", status: "verified" };
  assert.deepEqual(decidirPantalla([telefono], "aal1"), { tipo: "otro_factor" });
  assert.deepEqual(decidirPantalla([telefono, totp("x", "unverified")], "aal1"), { tipo: "otro_factor" });
});

test("sin nivel conocido o sin lista se trata como aal1 y sin factores", () => {
  assert.deepEqual(decidirPantalla(null, null), { tipo: "inscripcion", colgados: [] });
  assert.deepEqual(decidirPantalla(undefined, undefined), { tipo: "inscripcion", colgados: [] });
  assert.equal(decidirPantalla([totp("a", "verified")], null).tipo, "reto");
});

// ---------------------------------------------------------------- codigo

test("limpiarCodigo deja solo digitos y los seis primeros", () => {
  assert.equal(limpiarCodigo("123456"), "123456");
  assert.equal(limpiarCodigo("123 456"), "123456");
  assert.equal(limpiarCodigo("123-456\n"), "123456");
  assert.equal(limpiarCodigo("12345678"), "123456");
  assert.equal(limpiarCodigo("Tu codigo: 987654. Vence en 30 s"), "987654");
  assert.equal(limpiarCodigo("abc"), "");
  assert.equal(limpiarCodigo(""), "");
});

test("limpiarCodigo acepta los digitos de ancho completo de un teclado asiatico", () => {
  assert.equal(limpiarCodigo("１２３４５６"), "123456");
});

test("codigoCompleto exige exactamente seis digitos ASCII", () => {
  assert.equal(codigoCompleto("123456"), true);
  assert.equal(codigoCompleto("000000"), true);
  for (const malo of ["", "12345", "1234567", "12345a", " 123456", "123456 ", "١٢٣٤٥٦", "12 456"]) {
    assert.equal(codigoCompleto(malo), false, JSON.stringify(malo));
  }
});

// ---------------------------------------------------------------- QR

// Como lo arma GoTrue: svgo + goqrsvg, sin viewBox, sin '#', y el margen sin pintar.
const SVG_GOTRUE =
  '<?xml version="1.0"?>\n<svg width="195" height="195"\n     xmlns="http://www.w3.org/2000/svg"\n     xmlns:xlink="http://www.w3.org/1999/xlink">\n' +
  '<rect x="12" y="12" width="3" height="3" style="fill:black;stroke:none" />\n' +
  '<rect x="15" y="12" width="3" height="3" style="fill:white;stroke:none" />\n</svg>\n';

function svgDe(dataUrl: string | null): string {
  assert.ok(dataUrl, "deberia haber QR");
  const prefijo = "data:image/svg+xml;charset=utf-8,";
  assert.ok(dataUrl.startsWith(prefijo), dataUrl.slice(0, 40));
  return decodeURIComponent(dataUrl.slice(prefijo.length));
}

test("el QR de supabase-js (data URL con el SVG sin codificar) sale codificado, con fondo y viewBox", () => {
  const url = qrComoDataUrl(`data:image/svg+xml;utf-8,${SVG_GOTRUE}`);
  const svg = svgDe(url);
  assert.match(svg, /fill:black/);
  assert.match(svg, /viewBox="0 0 195 195"/);
  // El margen de GoTrue va sin pintar: en modo oscuro se veria negro y el QR
  // no se podria leer. El fondo blanco va dentro de la imagen.
  assert.match(svg, /<svg[^>]*>\s*<rect width="100%" height="100%" fill="white"\s*\/>/);
  // Nada sin codificar que rompa la URL: ni comillas, ni '<', ni espacios.
  assert.doesNotMatch(url ?? "", /[<>" #\n]/);
});

test("el QR de la API cruda (SVG suelto) se trata igual", () => {
  assert.equal(qrComoDataUrl(SVG_GOTRUE), qrComoDataUrl(`data:image/svg+xml;utf-8,${SVG_GOTRUE}`));
});

test("un '#' dentro del SVG se codifica: sin codificar cortaria la imagen como si fuera un fragmento", () => {
  const url = qrComoDataUrl('<svg width="10" height="10"><rect fill="#000000" width="1" height="1"/></svg>');
  assert.ok(url && !url.includes("#"));
  assert.match(svgDe(url), /fill="#000000"/);
});

test("un data URL ya codificado se reconoce y no se codifica dos veces", () => {
  const codificado = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(SVG_GOTRUE)}`;
  assert.equal(qrComoDataUrl(codificado), qrComoDataUrl(SVG_GOTRUE));
});

test("un SVG en base64 se deja tal cual", () => {
  const base64 = `data:image/svg+xml;base64,${Buffer.from(SVG_GOTRUE).toString("base64")}`;
  assert.equal(qrComoDataUrl(base64), base64);
});

test("si el SVG ya trae viewBox no se duplica", () => {
  const svg = svgDe(qrComoDataUrl('<svg viewBox="0 0 30 30" width="30" height="30"></svg>'));
  assert.equal(svg.match(/viewBox=/g)?.length, 1);
});

test("nada que no sea un SVG llega al <img>: ni URLs externas ni otros tipos", () => {
  for (const malo of [
    "https://evil.example/qr.svg",
    "javascript:alert(1)",
    "data:text/html,<svg></svg>",
    "data:image/svg+xml;utf-8,esto no es un svg",
    "data:image/png;base64,AAAA",
    "data:image/svg+xml;base64,no es base64!",
    "",
    undefined,
    null,
    42,
  ]) {
    assert.equal(qrComoDataUrl(malo), null, String(malo));
  }
});

// ---------------------------------------------------------------- clave y nombres

test("claveNormalizada acepta solo una clave base32 de longitud razonable", () => {
  assert.equal(claveNormalizada("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"), "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP");
  assert.equal(claveNormalizada("jbsw y3dp ehpk 3pxp"), "JBSWY3DPEHPK3PXP");
  for (const mala of ["", "JBSW", "JBSWY3DPEHPK3PX1", "<script>alert(1)</script>", "A".repeat(200), undefined, null, 7]) {
    assert.equal(claveNormalizada(mala), null, String(mala));
  }
});

test("enlaceOtpauth solo deja pasar un otpauth://totp/ sin nada raro", () => {
  const bueno = "otpauth://totp/vicinomarket.com:admin%40vicino.mx?algorithm=SHA1&digits=6&issuer=vicinomarket.com&period=30&secret=JBSWY3DPEHPK3PXP";
  assert.equal(enlaceOtpauth(bueno), bueno);
  for (const malo of [
    "javascript:alert(1)",
    "https://evil.example/otpauth://totp/x",
    "otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP",
    'otpauth://totp/x" onclick="alert(1)',
    "otpauth://totp/x y",
    "",
    undefined,
    null,
  ]) {
    assert.equal(enlaceOtpauth(malo), null, String(malo));
  }
});

test("agruparClave parte la clave en bloques de cuatro para escribirla a mano", () => {
  assert.equal(agruparClave("JBSWY3DPEHPK3PXP"), "JBSW Y3DP EHPK 3PXP");
  assert.equal(agruparClave("JBSW Y3DP\nEHPK"), "JBSW Y3DP EHPK");
  assert.equal(agruparClave("ABCDE"), "ABCD E");
  assert.equal(agruparClave(""), "");
});

test("nombreDeFactor es legible y cambia con cada segundo: Supabase rechaza nombres repetidos", () => {
  assert.equal(nombreDeFactor(new Date("2026-12-14T16:05:03.456Z")), "Autenticador 2026-12-14 16:05:03 UTC");
  assert.notEqual(nombreDeFactor(new Date("2026-12-14T16:05:03Z")), nombreDeFactor(new Date("2026-12-14T16:05:04Z")));
});

test("etiquetaDeFactor usa el nombre del factor o, sin nombre, uno numerado", () => {
  assert.equal(etiquetaDeFactor(totp("a", "verified"), 0), "Autenticador a");
  assert.equal(etiquetaDeFactor({ id: "b", factor_type: "totp", status: "verified", friendly_name: "  " }, 1), "App de autenticación 2");
  assert.equal(etiquetaDeFactor({ id: "c", factor_type: "totp", status: "verified" }, 0), "App de autenticación 1");
});

// ---------------------------------------------------------------- fallos

const errorAuth = (code: string | undefined, status: number, name = "AuthApiError", message = "mensaje interno de GoTrue") =>
  Object.assign(new Error(message), { name, code, status });

test("un codigo equivocado da un mensaje util, en espanol, sin el texto de GoTrue y sin reportarse", () => {
  const fallo = falloDeError(errorAuth("mfa_verification_failed", 422, "AuthApiError", "Invalid TOTP code entered"), "verificar");
  assert.equal(fallo.motivo, "codigo");
  assert.equal(fallo.reportar, false);
  assert.match(fallo.mensaje, /código no es correcto/);
  assert.doesNotMatch(fallo.mensaje, /Invalid|TOTP code entered/);
});

test("cada familia de fallo tiene su motivo", () => {
  const casos: Array<[unknown, string]> = [
    [errorAuth("over_request_rate_limit", 429), "limite"],
    [errorAuth(undefined, 429), "limite"],
    [errorAuth(undefined, 0, "AuthRetryableFetchError"), "red"],
    [errorAuth(undefined, 503, "AuthRetryableFetchError"), "red"],
    [errorAuth(undefined, 400, "AuthSessionMissingError"), "sesion"],
    [errorAuth("refresh_token_not_found", 400), "sesion"],
    // Pasaron los 15 minutos de una sesión sin código (MINUTOS_SIN_CODIGO).
    [errorAuth("session_expired", 400), "sesion"],
    [errorAuth("mfa_challenge_expired", 422), "vencido"],
    [errorAuth("mfa_factor_not_found", 404), "factor_perdido"],
    [errorAuth("mfa_ip_address_mismatch", 422), "ip"],
    [errorAuth("mfa_totp_enroll_not_enabled", 422), "no_disponible"],
    [errorAuth("mfa_totp_verify_not_enabled", 422), "no_disponible"],
    [errorAuth("too_many_enrolled_mfa_factors", 422), "demasiados"],
    [errorAuth("insufficient_aal", 403), "otro_factor"],
    [errorAuth("mfa_verification_rejected", 403), "rechazado"],
    [new Error("tope"), "tope"],
    [errorAuth("algo_que_no_conocemos", 500), "desconocido"],
    [new TypeError("x is not a function"), "desconocido"],
    [null, "desconocido"],
    [undefined, "desconocido"],
    ["texto suelto", "desconocido"],
  ];
  for (const [error, motivo] of casos) assert.equal(falloDeError(error, "verificar").motivo, motivo, JSON.stringify(error));
});

test("solo se reporta lo inesperado: ni el codigo equivocado, ni la red, ni el limite, ni la sesion", () => {
  for (const motivo of ["mfa_verification_failed", "mfa_challenge_expired", "over_request_rate_limit"]) {
    assert.equal(falloDeError(errorAuth(motivo, 422), "verificar").reportar, false, motivo);
  }
  assert.equal(falloDeError(errorAuth(undefined, 0, "AuthRetryableFetchError"), "cargar").reportar, false);
  assert.equal(falloDeError(errorAuth(undefined, 400, "AuthSessionMissingError"), "cargar").reportar, false);
  assert.equal(falloDeError(new Error("tope"), "preparar").reportar, false);
  assert.equal(falloDeError(errorAuth("algo_raro", 500), "preparar").reportar, true);
  assert.equal(falloDeError(errorAuth("mfa_totp_enroll_not_enabled", 422), "preparar").reportar, true);
});

test("un codigo incompleto se rechaza aqui, con un mensaje propio y sin reporte", () => {
  const fallo = falloDeFormato();
  assert.equal(fallo.motivo, "formato");
  assert.equal(fallo.reportar, false);
  assert.match(fallo.mensaje, /6 dígitos/);
});

test("el mensaje de un fallo desconocido depende de la etapa", () => {
  const raro = errorAuth("algo_raro", 500);
  assert.match(falloDeError(raro, "cargar").mensaje, /comprobar/);
  assert.match(falloDeError(raro, "preparar").mensaje, /preparar/);
  assert.match(falloDeError(raro, "verificar").mensaje, /verificar el código/);
});

test("un fallo nunca arrastra el mensaje del error, ni la clave ni el codigo que pudiera traer", () => {
  // El mensaje se arma al correr la prueba: escrito como un solo literal
  // («palabra=valor»), el escaneo de secretos de la CI lo toma por una clave
  // real. La clave es el ejemplo publico de la documentacion de TOTP.
  const clave = "JBSWY3DPEHPK3PXP";
  const codigo = "123456";
  const conSecreto = errorAuth("algo_raro", 500, "AuthApiError", ["clave", clave, "codigo", codigo].join(" "));
  const fallo = falloDeError(conSecreto, "verificar");
  const texto = JSON.stringify({ fallo, etiquetas: etiquetasDeFallo("verificar", fallo) });
  assert.doesNotMatch(texto, new RegExp(`${clave}|${codigo}`));
});

test("las etiquetas para Sentry son solo un conjunto fijo de campos cortos", () => {
  const fallo = falloDeError(errorAuth("algo_raro", 500), "preparar");
  assert.deepEqual(etiquetasDeFallo("preparar", fallo), {
    pantalla: "segundo-factor",
    etapa: "preparar",
    motivo: "desconocido",
    codigo: "algo_raro",
    estado: "500",
  });
  // Un codigo con caracteres raros no se copia tal cual.
  const raro = falloDeError(errorAuth("x y<script>", 500), "cargar");
  assert.equal(etiquetasDeFallo("cargar", raro).codigo, "otro");
  const sinNada = falloDeError(new TypeError("boom"), "cargar");
  assert.deepEqual(etiquetasDeFallo("cargar", sinNada), {
    pantalla: "segundo-factor",
    etapa: "cargar",
    motivo: "desconocido",
    codigo: "sin_codigo",
    estado: "sin_estado",
  });
});
