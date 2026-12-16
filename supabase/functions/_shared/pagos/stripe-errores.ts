// Clasificacion de errores del SDK de Stripe (stripe@23.3.0, Error.d.ts) en
// `rechazo` (definitivo) o `desconocido` (se consulta antes de reintentar).
// Modulo puro: lee `type`, `statusCode` y `code`, nunca `message`.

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
