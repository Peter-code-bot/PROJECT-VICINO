import assert from "node:assert/strict";
import test from "node:test";
import {
  LARGO_DE_RED,
  codigoPorElTexto,
  etiquetaUltimoMensajeDeRed,
  etiquetaVentanaDeRed,
  mensajeParaUsuarioDeRed,
  motivoDeMeta,
  nombreDeContacto,
  textoDeMensajeDeRed,
} from "./presentacion";
import {
  CODIGO_CUENTA_PERSONAL,
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_MENSAJES_APAGADOS,
  CODIGO_RESPUESTA_INESPERADA,
  CODIGO_SIN_CONFIGURAR,
} from "../whatsapp/presentacion";

test("el largo se cuenta como lo cuenta Meta: Instagram en bytes, Messenger en caracteres", () => {
  const conAcentos = "ñ".repeat(501);
  assert.equal(LARGO_DE_RED.instagram.medir(conAcentos), 1002);
  assert.ok(LARGO_DE_RED.instagram.medir(conAcentos) > LARGO_DE_RED.instagram.maximo, "501 eñes no caben en Instagram");
  assert.equal(LARGO_DE_RED.messenger.medir(conAcentos), 501);
  assert.equal(LARGO_DE_RED.messenger.maximo, 2000);
});

test("el nombre: el de Meta, si no su usuario, si no de que red es", () => {
  const contacto = { plataforma: "instagram", nombre_perfil: "Ana López", usuario_perfil: "ana.lopez" };
  assert.equal(nombreDeContacto(contacto), "Ana López");
  assert.equal(nombreDeContacto({ ...contacto, nombre_perfil: null }), "@ana.lopez");
  assert.equal(nombreDeContacto({ ...contacto, nombre_perfil: null, usuario_perfil: null }), "Cliente de Instagram");
  assert.equal(nombreDeContacto({ plataforma: "messenger", nombre_perfil: null, usuario_perfil: null }), "Cliente de Messenger");
});

test("un mensaje sin texto dice que es, en el hilo y en la lista", () => {
  assert.equal(textoDeMensajeDeRed({ tipo: "text", texto: "Hola" }), "Hola");
  assert.equal(textoDeMensajeDeRed({ tipo: "image", texto: null }), "[Imagen]");
  assert.equal(textoDeMensajeDeRed({ tipo: "story_reply", texto: "¡Qué rico!" }), "[Respuesta a una historia] ¡Qué rico!");
  assert.equal(textoDeMensajeDeRed({ tipo: "deleted", texto: null }), "[Mensaje eliminado]");
  assert.equal(textoDeMensajeDeRed({ tipo: "algo_nuevo", texto: null }), "[Mensaje no compatible con la bandeja]");

  // El extracto de la lista lo escribe la base con el tipo de Meta, que puede llevar guion bajo.
  assert.equal(etiquetaUltimoMensajeDeRed("[story_mention]"), "[Mención en una historia]");
  assert.equal(etiquetaUltimoMensajeDeRed("[image]"), "[Imagen]");
  assert.equal(etiquetaUltimoMensajeDeRed("¿Tienen pan?"), "¿Tienen pan?");
  assert.equal(etiquetaUltimoMensajeDeRed(null), "Sin mensajes todavía");
});

test("cada tipo que guarda la base tiene su etiqueta", () => {
  const tipos = ["image", "audio", "video", "file", "sticker", "share", "story_mention", "story_reply", "template", "postback", "deleted"];
  for (const tipo of tipos) assert.doesNotMatch(textoDeMensajeDeRed({ tipo, texto: null }), /no compatible/, tipo);
});

test("la ventana dice cuanto queda y de que red", () => {
  assert.match(etiquetaVentanaDeRed("instagram", { abierta: true, restanteMs: 2 * 3600_000 }), /durante 2 h más.*Instagram/);
  assert.match(etiquetaVentanaDeRed("messenger", { abierta: false, restanteMs: 0 }), /cerró\. Messenger solo permite/);
});

test("los codigos de Meta se agrupan por lo que hay que hacer", () => {
  for (const [codigo, motivo] of [
    [2534022, "ventana"], [2018278, "ventana"], [551, "persona"], [2018108, "persona"], [230, "persona"], [2018300, "otra_app"],
    [190, "permiso"], [10, "permiso"], [200, "permiso"], [299, "permiso"], [613, "ritmo"], [4, "ritmo"],
    [341, "ritmo"], [80001, "ritmo"], [80002, "ritmo"], [80006, "ritmo"], [80007, "ritmo"], [80004, "otro"],
    [2, "temporal"], [1200, "temporal"], [368, "sancion"], [100, "otro"], [null, "otro"],
  ] as const) assert.equal(motivoDeMeta(codigo), motivo, String(codigo));
});

test("los mensajes apagados y la cuenta personal se distinguen de un permiso que falta por lo que dice Meta", () => {
  const APAGADOS = "The account owner has disabled access to Instagram Direct Messaging Outside of Instagram App.";
  const PERSONAL = "Access is denied because the instagram account type is not business or creator.";
  for (const [texto, codigo] of [
    [`(#200) ${APAGADOS}`, CODIGO_MENSAJES_APAGADOS], [`HTTP 403: (#200) ${APAGADOS.toUpperCase()} | fbtrace AbC`, CODIGO_MENSAJES_APAGADOS],
    [`(#10) ${PERSONAL}`, CODIGO_CUENTA_PERSONAL], [`HTTP 403: ${PERSONAL.toLowerCase()}`, CODIGO_CUENTA_PERSONAL],
    ["(#10) App is missing the instagram_manage_messages permission to access Instagram user information.", null],
    ["(#200) Requires pages_messaging permission", null], ["", null],
  ] as const) {
    assert.equal(codigoPorElTexto("instagram", texto), codigo, texto);
    for (const red of ["messenger", "whatsapp"] as const) assert.equal(codigoPorElTexto(red, texto), null, "solo lo dice de un Instagram");
  }
  // Son propios: ninguna tabla de Meta los explica.
  for (const codigo of [CODIGO_MENSAJES_APAGADOS, CODIGO_CUENTA_PERSONAL]) assert.equal(motivoDeMeta(codigo), "otro");
});

test("la persona lee que paso y que hacer, sin nombres de variables ni ingles", () => {
  assert.match(mensajeParaUsuarioDeRed("instagram", 2534022), /24 horas.*Instagram/);
  assert.match(mensajeParaUsuarioDeRed("messenger", 551), /Messenger/);
  assert.match(mensajeParaUsuarioDeRed("instagram", 190), /Avisa al equipo de VICINO/);
  assert.match(mensajeParaUsuarioDeRed("instagram", CODIGO_SIN_CONFIGURAR), /no está configurado/);
  assert.match(mensajeParaUsuarioDeRed("instagram", CODIGO_RESPUESTA_INESPERADA), /error interno/);
  assert.equal(mensajeParaUsuarioDeRed("instagram", CODIGO_HAY_QUE_RECONECTAR), "Hay que volver a conectar tu Instagram. Hazlo en Mis redes.");
  assert.equal(mensajeParaUsuarioDeRed("messenger", CODIGO_LLAVE_EN_DUDA), "Messenger no reconoció tu conexión esta vez. Intenta de nuevo en un momento.");
  assert.equal(mensajeParaUsuarioDeRed("instagram", CODIGO_MENSAJES_APAGADOS), "Instagram tiene apagado el acceso a mensajes de tu cuenta. En Mis redes te decimos cómo prenderlo.");
  assert.equal(mensajeParaUsuarioDeRed("instagram", CODIGO_CUENTA_PERSONAL), "Tu Instagram es personal. Cámbialo a cuenta profesional en su app y vuelve a conectarlo en Mis redes.");
  assert.match(mensajeParaUsuarioDeRed("messenger", 987654), /código 987654/);
  assert.match(mensajeParaUsuarioDeRed("messenger", null), /Intenta de nuevo/);
  for (const codigo of [2534022, 551, 2018300, 190, 613, 2, 368, 100, null, -1, -2, -3, -4, -5, -6])
    assert.doesNotMatch(mensajeParaUsuarioDeRed("instagram", codigo), /META_|WHATSAPP_|token|error \d|recarga/i, String(codigo));
});
