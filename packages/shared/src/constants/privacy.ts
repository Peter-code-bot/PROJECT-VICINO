/**
 * Los textos legales que esta web sabe enseñar, en un solo sitio.
 *
 * La página los pinta desde aquí y la confirmación guarda la versión que se leyó: no
 * pueden decir cosas distintas.
 *
 * Cuál vale hoy NO lo dice este archivo. Lo dice la base (legal_documents), con su reloj:
 * mientras se anuncia un cambio la web lleva los dos textos y pasa sola del uno al otro.
 *
 * PARA PUBLICAR UN TEXTO NUEVO: su archivo en apps/web/components/legal/textos y un
 * renglón aquí. En qué orden, y cómo se deshace: docs/CAMBIAR-TEXTOS-LEGALES.md. Un texto
 * publicado no se edita: quien ya lo aceptó quedaría registrado con algo que no leyó.
 *
 * HISTORIAL
 *   Aviso 2.2 -> 2.3 (8-nov-2026): seccion 4.6 nueva (enlaces de contacto y
 *   redes sociales que el Vendedor decide publicar: son publicos, VICINO no se
 *   conecta a esas redes ni comprueba la cuenta, se quitan al apagar el Modo
 *   Vendedor), registro sin identidad de sus aperturas (4.3 y 15, 90 dias),
 *   dos finalidades primarias (5.1) y la salida a servicios de terceros (8).
 *   La fila de legal_documents la inserta 20261108235000; si Pedro califica
 *   el cambio como sustancial, ver la cabecera de esa migracion.
 *
 *   Aviso 2.1 -> 2.2 y Terminos 1.0 -> 1.1 (26-ago-2026): la seccion 4.2 del
 *   Aviso y la 7 de los Terminos solo declaraban la Credencial para Votar del
 *   INE, mientras el producto YA acepta la credencial universitaria. Se
 *   sustituyen por una formula abierta que enumera las aceptadas hoy y remite
 *   al flujo de verificacion para las que se habiliten despues, de modo que
 *   ampliar los documentos aceptados no obligue a reeditar los textos legales.
 *
 *   OJO, y es decision de Pedro, no del codigo: el propio Aviso promete en su
 *   seccion 18 avisar los cambios SUSTANCIALES con 30 dias de anticipacion. Si
 *   este cambio se considera sustancial, el aviso tiene que salir ANTES de que
 *   la version nueva entre en vigor. Con 11 usuarios eso cabe en un correo. Si se edita el texto sin tocar esto, los usuarios quedan
 * registrados como si hubieran aceptado algo que ya no dice lo mismo.
 */

/** Los dos documentos, con el nombre que llevan en la base. */
export type DocumentoLegal = "terminos" | "aviso";

export interface TextoLegal {
  /** La misma que en legal_documents. Con ella se llama su archivo: terminos-1.1.tsx. */
  version: string;
  /** La fecha que se lee arriba del texto. Desde cuándo vale lo dice la base. */
  actualizado: string;
}

/** De cada documento, del texto más viejo al más nuevo. */
export const TEXTOS_LEGALES: Record<DocumentoLegal, readonly [TextoLegal, ...TextoLegal[]]> = {
  terminos: [
    { version: "1.1", actualizado: "26 de agosto de 2026" },
  ],
  aviso: [
    { version: "2.3", actualizado: "8 de noviembre de 2026" },
  ],
};

/** El texto de esa versión, si esta web lo tiene. */
export function textoLegal(documento: string, version: string): TextoLegal | undefined {
  if (documento !== "terminos" && documento !== "aviso") return undefined;
  return TEXTOS_LEGALES[documento].find((texto) => texto.version === version);
}

/**
 * Tipos de consentimiento que se registran en `verification_consent`.
 *
 * `biometrico` cubre la selfie de verificación de identidad. Es dato
 * biométrico y por tanto sensible bajo la LFPDPPP: exige consentimiento
 * EXPRESO y por escrito, no el tácito que basta para el resto.
 */
export const TIPO_CONSENTIMIENTO = {
  biometrico: "biometrico",
} as const;

export type TipoConsentimiento =
  (typeof TIPO_CONSENTIMIENTO)[keyof typeof TIPO_CONSENTIMIENTO];
