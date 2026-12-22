// Clasificacion de errores del SDK de Stripe (stripe@23.3.0, Error.d.ts) en
// `rechazo` (definitivo) o `desconocido` (se consulta antes de reintentar), y lo
// que de ellos se puede escribir en el registro. Modulo puro; nunca lee `message`.

const CODIGO = /^[a-z0-9_]{1,64}$/;

export function clasificarErrorStripe(e: unknown): { resultado: "rechazo" | "desconocido"; codigo: string } {
  const o = e !== null && typeof e === "object" ? (e as Record<string, unknown>) : {};
  const tipo = typeof o.type === "string" ? o.type : "";
  const status = typeof o.statusCode === "number" ? o.statusCode : null;

  // Otra peticion con la misma clave sigue en curso o la clave se uso con otros
  // parametros: no se sabe si hubo efecto.
  if (tipo === "StripeIdempotencyError" || status === 409) return { resultado: "desconocido", codigo: "clave_en_uso" };
  // La llave restringida no alcanza: no es culpa del pago, se reintenta cuando se arregle.
  if (status === 401 || status === 403 || tipo === "StripeAuthenticationError" || tipo === "StripePermissionError") {
    return { resultado: "desconocido", codigo: "llave_sin_permiso" };
  }
  if (tipo === "StripeCardError" || tipo === "StripeInvalidRequestError") {
    const codigo = typeof o.code === "string" && CODIGO.test(o.code) ? o.code : "rechazo_proveedor";
    return { resultado: "rechazo", codigo };
  }
  // Red, tiempo agotado, 429, 5xx y lo demas.
  return { resultado: "desconocido", codigo: "proveedor_no_disponible" };
}

const TIPO = /^[A-Za-z]{1,64}$/;
/** Mas largo que CODIGO: los de la API v2 pasan de 64 letras. */
const CODIGO_COMPLETO = /^[a-z0-9_]{1,128}$/;
const PARAMETRO = /^[A-Za-z0-9_.[\]]{1,120}$/;
const PETICION = /^req_[A-Za-z0-9_]{1,64}$/;
/** Una llave o el id de un objeto de Stripe (tras el guion lleva un numero o una mayuscula, y un codigo no): no se escriben, vengan donde vengan. */
const IDENTIFICADOR = /^(sk|rk|pk|whsec)_|^(acct|person|cus|pi|pm|ch|re|du|dp)_[a-z_]*[0-9A-Z]/;

/** Lo unico de un error del proveedor que se escribe en el registro de la funcion. */
export interface ErrorDescrito {
  tipo: string | null;
  estado: number | null;
  codigo: string | null;
  parametro: string | null;
  peticion: string | null;
}

/**
 * Error del SDK -> campos cerrados para el registro. Nunca `message`: trae parte
 * de la llave y el id de la cuenta. Con `peticion` (`req_...`) se busca el texto
 * completo en el panel de Stripe, en Workbench > Registros.
 */
export function describirErrorStripe(e: unknown): ErrorDescrito {
  const o = e !== null && typeof e === "object" ? (e as Record<string, unknown>) : {};
  const texto = (v: unknown, forma: RegExp) =>
    typeof v === "string" && forma.test(v) && !IDENTIFICADOR.test(v) ? v : null;
  return {
    tipo: texto(o.type, TIPO) ?? texto(o.name, TIPO),
    estado: typeof o.statusCode === "number" ? o.statusCode : null,
    codigo: texto(o.code, CODIGO_COMPLETO),
    parametro: texto(o.param, PARAMETRO),
    peticion: texto(o.requestId, PETICION),
  };
}
