/**
 * Los estados de «Mis redes». Quien vende tiene que saber, sin preguntarle a nadie,
 * si le están llegando los mensajes y qué toca hacer: ningún estado se puede quedar
 * sin nombre, sin explicación o sin algo que hacer.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ESTADOS_DE_CONEXION,
  NOMBRE_DE_RED,
  REDES_CONECTABLES,
  SIN_CONEXIONES,
  confirmacionDeSoltar,
  permisosDeRed,
  textoDeFallo,
  todaviaNoSePuede,
  vistaDeConexion,
  whatsappSinMeta,
  type EstadoDeConexion,
} from "./estados-de-conexion";

const conConectar = (sePuedeConectar: boolean) => REDES_CONECTABLES.flatMap((red) =>
  ESTADOS_DE_CONEXION.map((estado) => ({
    red, estado, caso: `${red}, ${estado}${sePuedeConectar ? "" : ", sin poder conectar"}`, vista: vistaDeConexion(red, estado, sePuedeConectar),
  })),
);
/** Cuando ya no se puede conectar sigue entrando quien ya conectó alguna: lo que lee también tiene que servirle. */
const SIN_PODER_CONECTAR = conConectar(false);
const TODAS = [...conConectar(true), ...SIN_PODER_CONECTAR];

/** Cómo se ve cada estado en Instagram: nombre, tono, lo que hace el botón, lo que dice y si hay «Opciones». */
const ESPERADO: Record<EstadoDeConexion, readonly [string, string, string, string, boolean]> = {
  no_conectado: ["No conectado", "neutro", "conectar", "Conectar", false],
  conectando: ["Conectando…", "en_curso", "comprobar", "Reintentar", true],
  conectado: ["Conectado", "bien", "abrir_opciones", "Opciones", true],
  falta_permiso: ["Falta un permiso", "atencion", "conectar", "Volver a conectar", true],
  mensajes_apagados: ["Mensajes apagados en Instagram", "atencion", "comprobar", "Comprobar de nuevo", true],
  reconectar: ["Hay que volver a conectarlo", "atencion", "conectar", "Volver a conectar", true],
  sin_meta: ["Ya no está conectado con Meta", "atencion", "conectar", "Volver a conectar", true],
  desconectado: ["Desconectado", "neutro", "conectar", "Volver a conectar", false],
  en_pausa: ["En pausa por el equipo de VICINO", "pausa", "escribir", "Escríbenos", true],
};

for (const estado of ESTADOS_DE_CONEXION) {
  test(`${estado}: su nombre, su tono y su acción`, () => {
    const { etiqueta, tono, principal, conOpciones } = vistaDeConexion("instagram", estado);
    assert.deepEqual([etiqueta, tono, principal.hace, principal.texto, conOpciones], ESPERADO[estado]);
  });
}

test("cada estado de cada red dice qué pasa, qué significa y qué hacer", () => {
  assert.equal(TODAS.length, 54);
  for (const { caso, vista } of TODAS) {
    for (const texto of [vista.etiqueta, vista.explicacion, vista.principal.texto]) assert.ok(texto.trim(), caso);
    // Una frase, no un párrafo: se lee de pie, en el teléfono.
    assert.ok(vista.explicacion.length <= 140, `${caso}: ${vista.explicacion.length} letras`);
  }
});

test("dos estados distintos no se llaman igual", () => {
  for (const red of REDES_CONECTABLES) {
    const etiquetas = ESTADOS_DE_CONEXION.map((estado) => vistaDeConexion(red, estado).etiqueta);
    assert.equal(new Set(etiquetas).size, ESTADOS_DE_CONEXION.length, red);
  }
});

test("si ya no se puede conectar no se ofrece ni se pide, y cada estado se sigue llamando igual", () => {
  for (const { red, estado, caso, vista } of SIN_PODER_CONECTAR) {
    const conPoder = vistaDeConexion(red, estado);
    assert.equal(vista.etiqueta, conPoder.etiqueta, caso);
    if (conPoder.principal.hace !== "conectar") {
      assert.deepEqual(vista, conPoder, caso);
      continue;
    }
    assert.deepEqual([vista.principal.hace, vista.principal.texto], ["escribir", "Escríbenos"], caso);
    assert.match(vista.explicacion, /por ahora no se puede (volver a )?conectar/i, caso);
    assert.doesNotMatch(vista.explicacion, /Vuelve a conectar|Conecta /, caso);
    // Lo demás no cambia: lo que ya está conectado se puede ver y soltar.
    assert.deepEqual([vista.tono, vista.conOpciones, vista.pasos], [conPoder.tono, conPoder.conOpciones, conPoder.pasos], caso);
  }
});

test("el botón dice de qué red es a quien solo lo oye", () => {
  for (const { red, caso, vista } of TODAS) assert.ok(vista.principal.complemento.endsWith(NOMBRE_DE_RED[red]), caso);
});

test("ninguna red habla de otra", () => {
  for (const { red, caso, vista } of TODAS) {
    const texto = JSON.stringify(vista);
    for (const otra of REDES_CONECTABLES) if (otra !== red) assert.ok(!texto.includes(NOMBRE_DE_RED[otra]), `${caso}: ${texto}`);
  }
});

test("el camino para prender los mensajes sale solo en Instagram con los mensajes apagados", () => {
  const conPasos = TODAS.filter(({ vista }) => vista.pasos.length > 0).map(({ caso }) => caso);
  assert.deepEqual(conPasos, ["instagram, mensajes_apagados", "instagram, mensajes_apagados, sin poder conectar"]);
});

test("el camino empieza por la app de la red: en esta pantalla «Configuración» es la de VICINO", () => {
  const [primero] = vistaDeConexion("instagram", "mensajes_apagados").pasos;
  assert.equal(`${primero?.haz} ${primero?.nombre}`, "En Instagram, abre Configuración");
});

test("conectando no hace esperar a que cambie solo: la pantalla no vuelve a preguntar si no se toca Reintentar", () => {
  for (const red of REDES_CONECTABLES) {
    const { explicacion } = vistaDeConexion(red, "conectando");
    assert.equal(explicacion, `Falta la confirmación de ${NOMBRE_DE_RED[red]}. Toca Reintentar para volver a preguntar.`);
  }
});

test("cuando se corta la conexión se dice qué pasa con las conversaciones", () => {
  for (const red of REDES_CONECTABLES) {
    for (const sePuedeConectar of [true, false]) {
      for (const estado of ["reconectar", "sin_meta", "desconectado"] as const) {
        assert.match(vistaDeConexion(red, estado, sePuedeConectar).explicacion, /conversaciones siguen en Mensajes/, `${red}, ${estado}`);
      }
      const desconectar = confirmacionDeSoltar("desconectar", red, sePuedeConectar, true);
      assert.equal(desconectar.titulo, `¿Desconectar ${NOMBRE_DE_RED[red]}?`);
      assert.match(desconectar.descripcion, /conversaciones se quedan en Mensajes hasta 30 días; después se borran\./, red);
      // Si no se borra sola, lo mismo sin plazo.
      assert.equal(confirmacionDeSoltar("desconectar", red, sePuedeConectar).descripcion, desconectar.descripcion.replace(" hasta 30 días; después se borran", ""), red);
      const quitar = confirmacionDeSoltar("quitar", red, sePuedeConectar);
      assert.equal(quitar.titulo, `¿Quitar ${NOMBRE_DE_RED[red]} y borrar sus conversaciones?`);
      // Con su cuenta, dice cuál: no se puede deshacer.
      assert.equal(confirmacionDeSoltar("quitar", red, sePuedeConectar, true, "@ana").titulo, `¿Quitar ${NOMBRE_DE_RED[red]} (@ana) y borrar sus conversaciones?`);
      // Que en su app siguen no se dice: un número puede no estar en ningún teléfono.
      assert.match(quitar.descripcion, new RegExp(`no se pueden recuperar\\. En la app de ${NOMBRE_DE_RED[red]} no borramos nada\\.`), red);
      assert.doesNotMatch(quitar.descripcion, /siguen/, red);
      // Antes de soltarla se sabe que no hay vuelta atrás, no después.
      for (const { descripcion } of [desconectar, quitar]) {
        assert.equal(/por ahora no podrás volver a conectarl[oa]/i.test(descripcion), !sePuedeConectar, descripcion);
        // Un WhatsApp puede seguir conectado en el teléfono aunque VICINO ya no lo use.
        assert.equal(/en la app WhatsApp Business, ve a Ajustes > Cuenta > Plataforma de negocio > Desconectar\.$/.test(descripcion), red === "whatsapp", descripcion);
      }
    }
  }
});

test("ya desconectada se dice hasta qué día pueden seguir las conversaciones, sin asegurar que duren: desde Facebook se pueden borrar antes", () => {
  // La fecha más larga que puede tocar: también tiene que caber en una frase.
  const hasta = "23 de septiembre de 2027";
  for (const red of REDES_CONECTABLES) {
    for (const sePuedeConectar of [true, false]) {
      const { explicacion } = vistaDeConexion(red, "desconectado", sePuedeConectar, hasta);
      assert.match(explicacion, /conversaciones siguen en Mensajes, a lo más hasta el 23 de septiembre de 2027\.$/, red);
      assert.ok(explicacion.length <= 140, `${red}: ${explicacion.length} letras`);
    }
  }
});

test("la que ya se vació dice que sus conversaciones se borraron, y no que siguen", () => {
  for (const red of REDES_CONECTABLES) {
    for (const sePuedeConectar of [true, false]) {
      const { explicacion } = vistaDeConexion(red, "desconectado", sePuedeConectar, null);
      assert.match(explicacion, /Tus conversaciones ya se borraron\.$/, red);
      assert.doesNotMatch(explicacion, /siguen|hasta/, red);
      assert.ok(explicacion.length <= 140, `${red}: ${explicacion.length} letras`);
    }
  }
});

test("un WhatsApp que ahora no está conectado con Meta pide esperar primero, y nombra el botón que se ve", () => {
  const DICE = "Tu WhatsApp no está conectado con Meta en este momento. Si acabas de cambiar de teléfono, espera unos minutos y toca " +
    "«Comprobar de nuevo». Si sigue igual, desconéctalo y vuelve a conectarlo.";
  // «Comprobar de nuevo» está en «Opciones»; mientras se conecta, el que pregunta es el botón principal.
  for (const estado of ["conectado", "mensajes_apagados", "en_pausa"] as const) assert.equal(whatsappSinMeta(estado), DICE, estado);
  assert.equal(whatsappSinMeta("conectando"), DICE.replace("Comprobar de nuevo", "Reintentar"));
  // Donde ya se ve «Volver a conectar» no hace falta que lo suelte antes.
  for (const estado of ["falta_permiso", "sin_meta"] as const) {
    assert.equal(whatsappSinMeta(estado), DICE.replace("desconéctalo y vuelve a conectarlo", "toca «Volver a conectar»"), estado);
  }
  // Cuando ya no se puede conectar, no se le pide que la suelte: no podría volver.
  for (const estado of ["conectado", "sin_meta"] as const) {
    assert.equal(whatsappSinMeta(estado, false), DICE.replace("desconéctalo y vuelve a conectarlo", "escríbenos"), estado);
  }
});

test("los permisos que dio se distinguen de los que faltan", () => {
  assert.deepEqual(permisosDeRed([]).map(({ dado }) => dado), [false, false]);
  assert.deepEqual(permisosDeRed(["mensajes"]).filter(({ dado }) => dado).map(({ texto }) => texto), ["Leer y contestar tus mensajes"]);
  assert.deepEqual(permisosDeRed(["mensajes", "ver_cuenta"]).map(({ dado }) => dado), [true, true]);
});

test("si la acción no contesta, el texto no asegura lo que no sabe", () => {
  assert.match(textoDeFallo("conectar", "whatsapp"), /^No pudimos conectar WhatsApp\./);
  assert.match(textoDeFallo("comprobar", "messenger"), /^No pudimos comprobar Messenger\./);
  // La baja pudo hacerse y perderse solo la respuesta.
  assert.match(textoDeFallo("desconectar", "instagram"), /^No sabemos si Instagram se desconectó\./);
  assert.match(textoDeFallo("quitar", "instagram"), /^No sabemos si Instagram se quitó\./);
});

test("hoy las tres están sin conectar, y conectar contesta que todavía no se puede", () => {
  assert.deepEqual(SIN_CONEXIONES.map(({ red, estado, cuenta, permisos }) => [red, estado, cuenta, permisos.length]), [
    ["instagram", "no_conectado", null, 0],
    ["messenger", "no_conectado", null, 0],
    ["whatsapp", "no_conectado", null, 0],
  ]);
  for (const red of REDES_CONECTABLES) {
    assert.ok(todaviaNoSePuede(red).startsWith(`Todavía no se puede conectar ${NOMBRE_DE_RED[red]}.`), todaviaNoSePuede(red));
  }
});
