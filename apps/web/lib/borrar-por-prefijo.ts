/** Quita del telefono todas las claves que empiezan asi, sean de la cuenta que sean. Nunca lanza. */
export function borrarPorPrefijo(prefijo: string): void {
  try {
    // De atras para adelante: al quitar una, las siguientes se recorren.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const clave = localStorage.key(i);
      if (clave?.startsWith(prefijo)) localStorage.removeItem(clave);
    }
  } catch {
    // Navegacion privada o almacenamiento bloqueado: lo que se guarda asi vence solo en un dia.
  }
}
