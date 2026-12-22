import { z } from "zod";

/**
 * Los avisos de zod, en espanol y con el nombre del campo.
 *
 * Unas 60 acciones ensenan `issues[0].message` tal cual, y un `.max(500)` sin
 * mensaje lo redactaba zod: «Too big: expected string to have <=500
 * characters». Aqui se contesta por todos los cheques que no traen mensaje; el
 * que lo trae sigue mandando.
 *
 * Se aplica con importarlo, y la configuracion de zod es una por proceso. Lo
 * importan el indice de este paquete, que cubre el navegador, y
 * apps/web/instrumentation.ts, que cubre las acciones del servidor que usan
 * zod sin pasar por el indice.
 */

/**
 * Los campos que llena la persona, como los reconoce en pantalla. A un campo
 * que no este aqui el aviso le sale en espanol, pero sin nombrarlo.
 */
const CAMPOS: ReadonlyMap<string, string> = new Map([
  // Perfil
  ["nombre", "Nombre"],
  ["bio", "Bio"],
  ["foto", "Foto"],
  ["ubicacion", "Zona"],
  ["nombre_negocio", "Nombre del negocio"],
  ["descripcion_negocio", "Descripción del negocio"],
  ["metodos_pago_aceptados", "Métodos de pago"],
  // Publicaciones y solicitudes
  ["titulo", "Título"],
  ["descripcion", "Descripción"],
  ["precio", "Precio"],
  ["color", "Color"],
  ["request_title", "Título"],
  ["request_budget", "Presupuesto"],
  ["request_image_url", "Foto"],
  // Chat y ventas
  ["texto", "Mensaje"],
  ["attachments", "Archivos"],
  ["precio_acordado", "Precio acordado"],
  ["price", "Precio"],
  ["cantidad", "Cantidad"],
  ["quantity", "Cantidad"],
  ["metodo_pago", "Método de pago"],
  ["notas", "Notas"],
  ["notes", "Notas"],
  // Resenas, cupones y reportes
  ["rating", "Calificación"],
  ["comentario", "Comentario"],
  ["respuesta", "Respuesta"],
  ["valor", "Valor"],
  ["usos_maximos", "Usos máximos"],
  ["reason", "Motivo"],
  ["description", "Descripción"],
  ["nota", "Nota"],
  ["note", "Nota"],
]);

type Incidencia = z.core.$ZodRawIssue;

const cifra = (n: number | bigint): string => Number(n).toLocaleString("es-MX");

function avisoDeTope(
  tope: "máximo" | "mínimo",
  origen: string,
  limite: number | bigint,
  incluido: boolean | undefined,
): string | null {
  switch (origen) {
    case "string":
      return `${tope} ${cifra(limite)} ${Number(limite) === 1 ? "carácter" : "caracteres"}.`;
    case "array":
      return `${tope} ${cifra(limite)}.`;
    case "number":
    case "int":
      if (incluido) return `el ${tope} es ${cifra(limite)}.`;
      return `debe ser ${tope === "máximo" ? "menor" : "mayor"} que ${cifra(limite)}.`;
    default:
      return null;
  }
}

/** Que hay que corregir; null si no se puede decir nada mas preciso que «no es valido». */
function queCorregir(incidencia: Incidencia): string | null {
  switch (incidencia.code) {
    case "too_big":
      return avisoDeTope("máximo", incidencia.origin, incidencia.maximum, incidencia.inclusive);
    case "too_small":
      return avisoDeTope("mínimo", incidencia.origin, incidencia.minimum, incidencia.inclusive);
    case "not_multiple_of":
      return incidencia.divisor === 0.01 ? "usa máximo 2 decimales." : `debe ser múltiplo de ${cifra(incidencia.divisor)}.`;
    case "invalid_value":
      return "elige una opción de la lista.";
    case "invalid_type":
      if (incidencia.input === undefined || incidencia.input === null) return null;
      if (incidencia.expected === "number") return "escribe un número.";
      return incidencia.expected === "int" ? "debe ser un número entero." : null;
    default:
      return null;
  }
}

function avisoEnEspanol(incidencia: Incidencia): string {
  const correccion = queCorregir(incidencia);
  // El ultimo tramo con nombre: en `attachments[2]` es `attachments`.
  const clave = (incidencia.path ?? []).filter((tramo) => typeof tramo === "string").at(-1);
  const campo = clave === undefined ? undefined : CAMPOS.get(clave);
  if (campo === undefined) {
    if (correccion === null) return "Revisa los datos e inténtalo de nuevo.";
    return correccion.charAt(0).toUpperCase() + correccion.slice(1);
  }
  const falta = incidencia.input === undefined || incidencia.input === null;
  return `${campo}: ${correccion ?? (falta ? "falta este dato." : "este dato no es válido.")}`;
}

z.config({ customError: avisoEnEspanol });
