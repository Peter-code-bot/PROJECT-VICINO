/** Una por cuenta: lo de una no se le ofrece a otra del mismo teléfono. */
export const PREFIJO_FUNDACION = "vicino:fundar:";
const DURA_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lo que se mandó al fundar, con su id: volver a mandarlo no crea otra comunidad. */
export interface FundacionEnDuda {
  id: string;
  nombre: string;
  categoria: string;
  descripcion: string;
  privada: boolean;
  lat: number;
  lng: number;
}

const texto = (valor: unknown) => (typeof valor === "string" ? valor : "");

/** El envío de esta cuenta que se quedó sin respuesta hace menos de un día. Nunca lanza. */
export function leerFundacion(userId: string): FundacionEnDuda | null {
  try {
    const guardado = JSON.parse(localStorage.getItem(PREFIJO_FUNDACION + userId) ?? "null") as Partial<
      Record<keyof FundacionEnDuda | "cuando", unknown>
    > | null;
    if (!guardado) return null;
    const { id, lat, lng, cuando } = guardado;
    // Con el reloj del teléfono movido hacia atrás no se sabe cuánto tiene.
    const edad = typeof cuando === "number" ? Date.now() - cuando : -1;
    if (edad < 0 || edad >= DURA_MS || !UUID.test(texto(id)) || typeof lat !== "number" || typeof lng !== "number") {
      borrarFundacion(userId);
      return null;
    }
    return {
      id: texto(id), nombre: texto(guardado.nombre), categoria: texto(guardado.categoria),
      descripcion: texto(guardado.descripcion), privada: guardado.privada === true, lat, lng,
    };
  } catch {
    return null;
  }
}

export function guardarFundacion(userId: string, fundacion: FundacionEnDuda): void {
  try {
    localStorage.setItem(PREFIJO_FUNDACION + userId, JSON.stringify({ ...fundacion, cuando: Date.now() }));
  } catch {
    // Navegación privada, lleno o bloqueado: se funda igual, solo sin recuperarlo al volver.
  }
}

export function borrarFundacion(userId: string): void {
  try {
    localStorage.removeItem(PREFIJO_FUNDACION + userId);
  } catch {
    // Vence solo en un día.
  }
}
