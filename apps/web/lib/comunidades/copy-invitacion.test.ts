import assert from "node:assert/strict";
import test from "node:test";
import { copyDeEstado, copyDeResultado, type EstadoPaginaInvitacion } from "./copy-invitacion";

const ESTADOS: readonly EstadoPaginaInvitacion[] = [
  "vigente",
  "caducada",
  "revocada",
  "agotada",
  "no_disponible",
  "no_existe",
];

const PIDE_OTRO = "Pide uno nuevo a quien te lo compartió.";

test("copy por estado y por resultado", () => {
  // Los textos del plan, con sus tildes: la interfaz no habla en ASCII.
  assert.deepEqual(copyDeEstado("no_existe"), {
    titulo: "Este enlace no funciona",
    texto: "Revisa que esté completo o pide uno nuevo a quien te lo compartió.",
  });
  assert.deepEqual(copyDeEstado("caducada"), { titulo: "Este enlace ya caducó", texto: PIDE_OTRO });
  assert.deepEqual(copyDeEstado("revocada"), { titulo: "Este enlace ya no está activo", texto: PIDE_OTRO });
  assert.deepEqual(copyDeEstado("agotada"), { titulo: "Este enlace ya se usó todas las veces", texto: PIDE_OTRO });
  assert.deepEqual(copyDeEstado("no_disponible"), {
    titulo: "Esta comunidad no está disponible",
    texto: "Puede que la hayan cerrado.",
  });

  // Cada estado da su titulo y su texto; ninguno vacio y ningun titulo repetido.
  const titulos = ESTADOS.map((estado) => {
    const { titulo, texto } = copyDeEstado(estado);
    assert.ok(titulo.trim().length > 0, `titulo vacio en ${estado}`);
    assert.ok(texto.trim().length > 0, `texto vacio en ${estado}`);
    return titulo;
  });
  assert.equal(new Set(titulos).size, ESTADOS.length);

  assert.equal(copyDeResultado("solicitud"), "Listo: enviamos tu solicitud. Te avisaremos cuando te acepten.");
  assert.equal(copyDeResultado("ya_habias_solicitado"), "Ya habías pedido unirte. Te avisaremos cuando te acepten.");
});

test("si el enlace vigente manda una solicitud, lo explica; los demás estados no cambian", () => {
  assert.deepEqual(copyDeEstado("vigente", false), copyDeEstado("vigente"));
  assert.deepEqual(copyDeEstado("vigente", true), {
    titulo: copyDeEstado("vigente").titulo,
    texto: "Para entrar, alguien de la comunidad revisa tu solicitud. Te avisaremos cuando te acepten.",
  });
  for (const estado of ESTADOS.filter((e) => e !== "vigente")) {
    assert.deepEqual(copyDeEstado(estado, true), copyDeEstado(estado), estado);
  }
});
