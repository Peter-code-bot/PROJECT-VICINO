import assert from "node:assert/strict";
import test from "node:test";
import {
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_RESPUESTA_INESPERADA,
  CODIGO_SIN_CONFIGURAR,
  etiquetaUltimoMensaje,
  mensajeParaUsuario,
  nombreDeCliente,
  numeroLegible,
  textoDeMensaje,
  usuarioONumero,
} from "./presentacion";

test("textoDeMensaje: texto plano tal cual, adjunto con pie precedido de su etiqueta, sin texto solo la etiqueta", () => {
  assert.equal(textoDeMensaje({ tipo: "text", texto: "hola" }), "hola");
  assert.equal(textoDeMensaje({ tipo: "image", texto: "mi pastel" }), "[Imagen] mi pastel");
  assert.equal(textoDeMensaje({ tipo: "audio", texto: null }), "[Audio]");
  assert.equal(textoDeMensaje({ tipo: "location", texto: "Casa" }), "[Ubicación] Casa");
  assert.equal(textoDeMensaje({ tipo: "lo_que_sea", texto: null }), "[Adjunto]");
  assert.equal(textoDeMensaje({ tipo: "unsupported", texto: null }), "[Mensaje no compatible con la bandeja]");
});

test("un mensaje eliminado lo dice, sea del tipo que sea; uno que no, se lee como siempre", () => {
  const cuando = "2026-12-21T18:00:00+00:00";
  assert.equal(textoDeMensaje({ tipo: "unknown", texto: null, eliminado_at: cuando }), "Se eliminó este mensaje");
  assert.equal(textoDeMensaje({ tipo: "image", texto: null, eliminado_at: cuando }), "Se eliminó este mensaje");
  assert.equal(textoDeMensaje({ tipo: "text", texto: "hola", eliminado_at: null }), "hola");
  assert.equal(etiquetaUltimoMensaje("Se eliminó este mensaje"), "Se eliminó este mensaje", "la lista recibe la frase ya escrita");
});

test("etiquetaUltimoMensaje traduce el tipo entre corchetes que guarda la base y deja el texto normal", () => {
  assert.equal(etiquetaUltimoMensaje("[image]"), "[Imagen]");
  assert.equal(etiquetaUltimoMensaje("[unknown]"), "[Mensaje no compatible con la bandeja]");
  assert.equal(etiquetaUltimoMensaje("[cosa_rara]"), "[cosa_rara]"); // no casa el regex (guion bajo): se deja
  assert.equal(etiquetaUltimoMensaje("[x9]"), "[x9]");
  assert.equal(etiquetaUltimoMensaje("hola [image]"), "hola [image]");
  assert.equal(etiquetaUltimoMensaje(null), "Sin mensajes todavía");
  assert.equal(etiquetaUltimoMensaje(""), "Sin mensajes todavía");
});

test("mensajeParaUsuario: codigos propios, codigos de Meta, sin codigo y por defecto; nunca ingles ni internos", () => {
  assert.match(mensajeParaUsuario(CODIGO_SIN_CONFIGURAR), /no está configurado/);
  assert.match(mensajeParaUsuario(CODIGO_RESPUESTA_INESPERADA), /error interno/);
  assert.equal(mensajeParaUsuario(CODIGO_HAY_QUE_RECONECTAR), "Tu WhatsApp dejó de funcionar en VICINO. En Mis redes te decimos qué hacer.");
  assert.equal(mensajeParaUsuario(CODIGO_LLAVE_EN_DUDA), "WhatsApp no reconoció tu conexión esta vez. Intenta de nuevo en un momento.");
  assert.match(mensajeParaUsuario(131047), /24 horas/);
  assert.match(mensajeParaUsuario(131030), /destinatarios de prueba/);
  assert.match(mensajeParaUsuario(190), /token/);
  assert.match(mensajeParaUsuario(131062), /no muestra su número/);
  assert.match(mensajeParaUsuario(null), /Revisa tu conexión/);
  assert.match(mensajeParaUsuario(undefined), /Revisa tu conexión/);
  assert.equal(mensajeParaUsuario(999999), "WhatsApp no aceptó el mensaje (código 999999).");
  const propios = [CODIGO_SIN_CONFIGURAR, CODIGO_RESPUESTA_INESPERADA, CODIGO_HAY_QUE_RECONECTAR, CODIGO_LLAVE_EN_DUDA];
  assert.equal(new Set(propios).size, 4, "la base guarda el codigo: dos iguales se leerian igual");
  for (const codigo of [...propios, 131047, 190, null, 999999]) {
    const m = mensajeParaUsuario(codigo);
    assert.ok(!/HTTP|fbtrace|WHATSAPP_/.test(m), m);
  }
});

test("numeroLegible antepone el +", () => {
  assert.equal(numeroLegible("5215512345678"), "+5215512345678");
});

test("el cliente se ve por su nombre y su número; sin número, por su nombre de usuario", () => {
  const cliente = { nombre_perfil: "Clara", wa_id: "5215512345678", usuario_perfil: "clara.mx" };
  const casos = [
    [cliente, "Clara", "+5215512345678"],
    [{ ...cliente, nombre_perfil: null }, "+5215512345678", "+5215512345678"],
    [{ ...cliente, wa_id: null }, "Clara", "@clara.mx"],
    [{ ...cliente, wa_id: null, nombre_perfil: null }, "@clara.mx", "Sin número visible"],
    [{ ...cliente, wa_id: null, usuario_perfil: null }, "Clara", "Sin número visible"],
    [{ wa_id: null, nombre_perfil: null, usuario_perfil: null }, "Cliente de WhatsApp", "Sin número visible"],
    // Con la base de antes de 20261227000700 no viene el nombre de usuario.
    [{ nombre_perfil: "Clara", wa_id: "5215512345678" }, "Clara", "+5215512345678"],
  ] as const;
  for (const [de, nombre, debajo] of casos) assert.deepEqual([nombreDeCliente(de), usuarioONumero(de)], [nombre, debajo]);
});
