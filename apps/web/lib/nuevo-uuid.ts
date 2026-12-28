/** Un uuid v4 hecho aqui. No llama a `crypto.randomUUID`: es lo que se pone en su lugar. */
function uuidDeBytes(): ReturnType<Crypto["randomUUID"]> {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte, i) => {
    // La version (4) y la variante van fijas, como en randomUUID.
    const fijado = i === 6 ? (byte & 0x0f) | 0x40 : i === 8 ? (byte & 0x3f) | 0x80 : byte;
    return fijado.toString(16).padStart(2, "0");
  }).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Un uuid v4. La app admite iOS 15 y su Safari no trae `crypto.randomUUID` hasta la 15.4. */
export function nuevoUuid(): string {
  return typeof crypto.randomUUID === "function" ? crypto.randomUUID() : uuidDeBytes();
}

/**
 * Le pone `crypto.randomUUID` al navegador que no lo trae. Lo llama
 * instrumentation-client.ts, que corre entero antes de que React pinte nada: asi
 * sirve cualquier pantalla que lo use a secas (publicar, verificarse, pedir,
 * confirmar una venta) sin acordarse de nuevoUuid. Nunca lanza.
 */
export function asegurarRandomUuid(): void {
  try {
    if (typeof crypto.randomUUID === "function") return;
    Object.defineProperty(crypto, "randomUUID", { value: uuidDeBytes, configurable: true, writable: true });
  } catch {
    // Sin crypto, o con uno que no se deja tocar, todo sigue como estaba.
  }
}
