import type { ComponentType } from "react";
import type { DocumentoLegal, TextoLegal } from "@vicino/shared";

/**
 * El texto de esa versión, de la carpeta `textos`. El empaquetador mete en la web todos
 * los que haya ahí: para publicar otro basta su archivo y su renglón en TEXTOS_LEGALES.
 */
export async function cargarTextoLegal(documento: DocumentoLegal, version: string): Promise<ComponentType<TextoLegal>> {
  const modulo: { default: ComponentType<TextoLegal> } = await import(`./textos/${documento}-${version}.tsx`);
  return modulo.default;
}
