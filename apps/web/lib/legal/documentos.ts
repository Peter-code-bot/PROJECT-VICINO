import type { DocumentoLegal } from "@vicino/shared";

/** Cómo se llama cada documento y dónde se lee: el que vale hoy y el que viene. */
export const DOCUMENTOS_LEGALES: Record<DocumentoLegal, { nombre: string; vigente: string; proximo: string }> = {
  terminos: { nombre: "Términos y Condiciones", vigente: "/terminos", proximo: "/terminos/proximos" },
  aviso: { nombre: "Aviso de Privacidad", vigente: "/privacidad", proximo: "/privacidad/proxima" },
};

/** Lo que contesta la base si lo que se acepta ya no es lo que vale hoy. La pantalla abierta lo reconoce por este texto. */
export const DOCUMENTOS_CAMBIARON = "Los documentos cambiaron. Recarga y revisa las versiones actuales.";

export function esDocumentoLegal(documento: string): documento is DocumentoLegal {
  return Object.hasOwn(DOCUMENTOS_LEGALES, documento);
}

/** La dirección de un texto exacto: lo que se acepta es lo que se abre, aunque cambie entre medias. */
export function rutaDelTexto(documento: DocumentoLegal, version: string): string {
  return `${DOCUMENTOS_LEGALES[documento].vigente}?version=${encodeURIComponent(version)}`;
}

/** El día en que un texto empieza a valer. El de la Ciudad de México, para que todos lean el mismo. */
export function diaDelCambio(vigenteDesde: string): string {
  return new Date(vigenteDesde).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "America/Mexico_City",
  });
}
