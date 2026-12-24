/**
 * Directorio de comercios de una comunidad (fase 2, 20261217110000).
 *
 * Solo lo puro: tipos derivados de las RPC, el cursor y como se juntan los
 * comercios con su vista previa de productos. La lectura con el cliente de
 * Supabase vive en leer-directorio.ts (server-only), para que este modulo lo
 * pueda importar un componente de cliente y su prueba sin cargar Next.
 */
import type { Database } from "@/types/database.types";

type Funciones = Database["public"]["Functions"];

/** Una fila de comercios_de_comunidad. */
export type ComercioLeido = Funciones["comercios_de_comunidad"]["Returns"][number];

/** Una fila de productos_de_comercios. */
export type ProductoLeido = Funciones["productos_de_comercios"]["Returns"][number] & { unidad_precio?: string | null };

/** La fila de estado_directorio_comunidad. */
export type EstadoDirectorio = Funciones["estado_directorio_comunidad"]["Returns"][number];

/** Lo que pinta la tarjeta de una publicacion en la vista previa. */
export interface ProductoVistaPrevia {
  id: string;
  titulo: string;
  precio: number | null;
  modoPrecio: string | null;
  unidadPrecio?: string | null;
  imagen: string | null;
  /** null sin slug: la tarjeta se pinta sin enlace en vez de ir a /categoria/null. */
  href: string | null;
}

/** Un comercio del directorio con sus ultimas publicaciones visibles. */
export interface ComercioDelDirectorio {
  userId: string;
  nombre: string;
  foto: string | null;
  categoria: string | null;
  productos: ProductoVistaPrevia[];
}

/** Cursor del directorio: la ultima fila de la pagina, tal cual la devolvio la base. */
export interface CursorDirectorio {
  nombreOrden: string;
  userId: string;
}

/** Comercios por pagina (la base acota de 1 a 50; 30 por omision). */
export const PAGINA_COMERCIOS = 30;

/** Publicaciones por comercio en la vista previa (la base acota de 1 a 6). */
export const PRODUCTOS_POR_COMERCIO = 3;

/**
 * El cursor de la pagina siguiente, o null si la pagina no vino llena: con
 * una pagina a medias "Ver mas" solo repetiria lo que ya esta en pantalla.
 */
export function siguienteCursorDirectorio(
  filas: Pick<ComercioLeido, "nombre_orden" | "user_id">[],
  pagina: number = PAGINA_COMERCIOS,
): CursorDirectorio | null {
  if (filas.length < pagina) return null;
  const ultima = filas[filas.length - 1];
  if (!ultima || typeof ultima.nombre_orden !== "string" || typeof ultima.user_id !== "string") return null;
  return { nombreOrden: ultima.nombre_orden, userId: ultima.user_id };
}

/** La ruta de la ficha: /<categoria principal o categoria>/<slug>, como la tienda. */
export function hrefProducto(p: Pick<ProductoLeido, "categoria" | "categoria_slug" | "slug">): string | null {
  if (!p.slug) return null;
  const categoria = p.categoria_slug || p.categoria || null;
  if (!categoria) return null;
  return `/${encodeURIComponent(categoria)}/${encodeURIComponent(p.slug)}`;
}

function aVistaPrevia(p: ProductoLeido): ProductoVistaPrevia {
  const precio = p.precio === null || p.precio === undefined ? null : Number(p.precio);
  return {
    id: p.id,
    titulo: p.titulo,
    precio: precio !== null && Number.isFinite(precio) ? precio : null,
    modoPrecio: p.modo_precio ?? null,
    unidadPrecio: p.unidad_precio ?? null,
    imagen: p.imagen_principal ?? null,
    href: hrefProducto(p),
  };
}

/**
 * Junta cada comercio con sus publicaciones, en el orden de la pagina. Un
 * producto de alguien que no esta en la pagina se ignora, y cada comercio
 * lleva a lo mas `porComercio` (la base ya los manda de la mas nueva a la
 * mas vieja).
 */
export function juntarComercios(
  comercios: ComercioLeido[],
  productos: ProductoLeido[],
  porComercio: number = PRODUCTOS_POR_COMERCIO,
): ComercioDelDirectorio[] {
  const porCreador = new Map<string, ProductoVistaPrevia[]>();
  for (const p of productos) {
    const lista = porCreador.get(p.creador_id) ?? [];
    if (lista.length < porComercio) lista.push(aVistaPrevia(p));
    porCreador.set(p.creador_id, lista);
  }
  return comercios.map((c) => ({
    userId: c.user_id,
    nombre: c.nombre,
    foto: c.foto ?? null,
    categoria: c.categoria_negocio ?? null,
    productos: porCreador.get(c.user_id) ?? [],
  }));
}

/** Suma una pagina nueva sin repetir a nadie que ya este en pantalla. */
export function unirComercios(
  actuales: ComercioDelDirectorio[],
  nuevos: ComercioDelDirectorio[],
): ComercioDelDirectorio[] {
  const vistos = new Set(actuales.map((c) => c.userId));
  return [...actuales, ...nuevos.filter((c) => !vistos.has(c.userId))];
}

/** "1 comercio", "12 comercios". */
export function textoTotalComercios(total: number): string {
  return total === 1 ? "1 comercio" : `${total} comercios`;
}
