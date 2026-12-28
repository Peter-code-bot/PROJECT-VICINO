import { CATEGORIES } from "@vicino/shared";
import { DURA_MS, PREFIJO_RESPALDO } from "@/lib/publicaciones/respaldo-de-publicar";

/** Con el prefijo de Publicar: se borra al salir de la cuenta, y al vencer, junto con aquellos. */
const claveDe = (userId: string) => `${PREFIJO_RESPALDO}alta:${userId}`;

export interface DatosDelAlta {
  categoria: string | null;
  tipo: "casual" | "business";
  nombre: string;
  descripcion: string;
  pagos: string[];
  /** La que se subió aquí. Vacía: la del perfil. */
  foto: string;
}

/** Lo que alguien lleva en «Empieza a vender» antes de activar. */
export interface AvanceDelAlta {
  paso: string;
  /** Lo que tienen los campos, y lo que ya se dio por bueno con «Continuar». */
  escrito: DatosDelAlta;
  aceptado: DatosDelAlta;
}

const objeto = (valor: unknown): valor is Record<string, unknown> => typeof valor === "object" && valor !== null;
const texto = (valor: unknown, tope: number) => (typeof valor === "string" ? valor.slice(0, tope) : "");

function leerDatos(guardado: unknown): DatosDelAlta {
  const datos = objeto(guardado) ? guardado : {};
  const foto = texto(datos.foto, 2048);
  return {
    categoria: CATEGORIES.find(({ slug }) => slug === datos.categoria)?.slug ?? null,
    tipo: datos.tipo === "business" ? "business" : "casual",
    nombre: texto(datos.nombre, 100),
    descripcion: texto(datos.descripcion, 1000),
    pagos: (Array.isArray(datos.pagos) ? datos.pagos : []).filter((pago): pago is string => typeof pago === "string"),
    foto: /^https?:\/\//.test(foto) ? foto : "",
  };
}

/** Lo que esta cuenta dejó a medias hace menos de un día. Nunca lanza: sin almacén, se empieza de nuevo. */
export function leerAvance(userId: string): AvanceDelAlta | null {
  try {
    const guardado: unknown = JSON.parse(localStorage.getItem(claveDe(userId)) ?? "null");
    if (!objeto(guardado) || typeof guardado.cuando !== "number") return null;
    const edad = Date.now() - guardado.cuando;
    if (edad < 0 || edad >= DURA_MS) {
      borrarAvance(userId);
      return null;
    }
    return { paso: texto(guardado.paso, 20), escrito: leerDatos(guardado.escrito), aceptado: leerDatos(guardado.aceptado) };
  } catch {
    return null;
  }
}

export function guardarAvance(userId: string, avance: AvanceDelAlta): void {
  try {
    localStorage.setItem(claveDe(userId), JSON.stringify({ ...avance, cuando: Date.now() }));
  } catch {
    // Navegación privada, lleno o bloqueado: el alta sigue igual, solo que al recargar empieza de nuevo.
  }
}

/** Esas fotos ya no están en el almacén: en su lugar queda la del perfil. */
export function olvidarFotos(userId: string, borradas: string[]): void {
  const avance = borradas.length > 0 ? leerAvance(userId) : null;
  if (!avance) return;
  const sinEllas = (datos: DatosDelAlta) => (borradas.includes(datos.foto) ? { ...datos, foto: "" } : datos);
  guardarAvance(userId, { ...avance, escrito: sinEllas(avance.escrito), aceptado: sinEllas(avance.aceptado) });
}

export function borrarAvance(userId: string): void {
  try {
    localStorage.removeItem(claveDe(userId));
  } catch {
    // Nada que hacer: vence solo.
  }
}
