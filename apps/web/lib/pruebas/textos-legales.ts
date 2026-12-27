/**
 * Textos legales inventados, para probar un cambio sin tocar los de verdad y sin que las
 * pruebas se rompan el día que cambien.
 */
import * as compartido from "@vicino/shared";
import type { DocumentoLegal, TextoLegal } from "@vicino/shared";
import { createElement } from "react";

const textosDe = (versiones: readonly string[]): TextoLegal[] =>
  versiones.map((version) => ({ version, actualizado: `fecha de la ${version}` }));

/**
 * Los dobles para `cargarReal` de una web que trae esas versiones, de la más vieja a la más
 * nueva. El texto de cada una dice cuál es.
 */
export function conTextosLegales(versiones: Record<DocumentoLegal, readonly string[]>): Record<string, object> {
  const TEXTOS_LEGALES = { terminos: textosDe(versiones.terminos), aviso: textosDe(versiones.aviso) };
  const textoLegal = (documento: string, version: string) =>
    documento === "terminos" || documento === "aviso"
      ? TEXTOS_LEGALES[documento].find((texto) => texto.version === version)
      : undefined;
  return {
    "@vicino/shared": { ...compartido, TEXTOS_LEGALES, textoLegal },
    "@vicino/shared/src/constants/privacy": { TEXTOS_LEGALES, textoLegal },
    "./cargar-texto": {
      cargarTextoLegal: async (documento: DocumentoLegal, pedida: string) => ({ version, actualizado }: TextoLegal) =>
        createElement("p", null, `Texto de ${documento} ${pedida}: versión ${version}, ${actualizado}`),
    },
  };
}

/** Lo que contesta estado_confirmacion_legal. `faltan`: los que la persona no ha confirmado. */
export function estadoLegal(terminos: string, aviso: string, faltan: readonly DocumentoLegal[] = []) {
  return {
    confirmed: faltan.length === 0,
    documents: [
      { documento: "terminos", version: terminos, confirmada: !faltan.includes("terminos") },
      { documento: "aviso", version: aviso, confirmada: !faltan.includes("aviso") },
    ],
  };
}

/** Un cambio anunciado, como lo da avisos_legales_pendientes. */
export const cambioAnunciado = (documento: DocumentoLegal, version: string, vigenteDesde: string) =>
  ({ documento, version, vigente_desde: vigenteDesde, resumen: `Lo que cambia en la ${version}` });
