interface Opciones {
  metodo?: "POST" | "PATCH" | "PUT";
  /** Cuánto se espera, en milisegundos. */
  tope: number;
  /** Para poder cortarlo antes desde fuera. */
  corte?: AbortController;
}

/**
 * Pide algo a una ruta nuestra y, si no contesta antes de `tope`, lo corta y lanza. Es lo que una acción de servidor no
 * puede hacer: esa no se corta, y mientras no contesta detiene a las que siguen.
 */
export async function pedirConTope<T>(
  ruta: string,
  pedido: unknown,
  { metodo = "POST", tope, corte = new AbortController() }: Opciones,
): Promise<T> {
  const reloj = setTimeout(() => corte.abort(), tope);
  try {
    const respuesta = await fetch(ruta, {
      method: metodo,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pedido),
      credentials: "same-origin",
      cache: "no-store",
      signal: corte.signal,
    });
    if (!respuesta.ok) throw new Error(`${ruta} ${respuesta.status}`);
    return await respuesta.json();
  } finally {
    clearTimeout(reloj);
  }
}
