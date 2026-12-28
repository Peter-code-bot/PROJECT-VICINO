/**
 * Un diciembre inventado de siete personas que venden comida, para probar Rankings, Mis ventas, Mis reseñas y
 * Estadísticas con contenido.
 *
 * Son filas como las guarda la base. Las usan dos pruebas, y por eso dicen lo mismo:
 *  - vendedores-con-historia.test.ts pinta las cuatro pantallas de LA_TIENDA con ellas (`tablas`);
 *  - scripts/test-ranking-de-punta-a-punta-sql.ts las mete en una base, calcula el ranking con las funciones de verdad y
 *    comprueba que sale PODIO, que es lo que pinta la pantalla.
 *
 * Trae a propósito lo que suele salir mal: nombres largos, un precio de centavos, un empate exacto, una publicación
 * eliminada, ventas sin chat, y ventas al filo del mes en hora de Puebla.
 */
import type { Fila } from "./supabase-falso";

const id = (grupo: string, n: number) => `00000000-0000-4000-8000-${grupo}${String(n).padStart(12 - grupo.length, "0")}`;

/** El 21 de diciembre a las 20:00 en Puebla; en UTC ya es 22. */
export const AHORA = "2026-12-22T02:00:00Z";
export const PERIODO = "2026-12";
/** Desde dónde se mira el ranking, y a qué distancia. */
export const AQUI = { lat: 19.0414, lng: -98.2063, radio: 5000 };

export const COMIDA = { id: id("ca", 1), nombre: "Comida", slug: "comida", activo: true, orden: 1 };
export const ROPA = { id: id("ca", 2), nombre: "Ropa", slug: "ropa", activo: true, orden: 2 };

export interface Persona {
  id: string; nombre: string; es_vendedor: boolean; seller_type: "casual" | "business"; nombre_negocio: string | null;
  foto: null; trust_points: number; trust_level: "nuevo" | "confiable"; is_hidden: boolean;
}
const persona = (n: number, nombre: string, cambios: Partial<Persona> = {}): Persona => ({
  id: id("aa", n), nombre, es_vendedor: false, seller_type: "casual", nombre_negocio: null,
  foto: null, trust_points: 0, trust_level: "nuevo", is_hidden: false, ...cambios,
});
const vende = { es_vendedor: true };

/** Un nombre de negocio de 100 letras, el más largo que se puede guardar. */
export const NOMBRE_LARGO = "Panadería y Repostería Artesanal de la Abuela Conchita y sus Siete Hijas de San Andrés Cholula, Pue.";
/** Un título de 120 letras, el más largo que se puede guardar. */
export const TITULO_LARGO = "Rosca de Reyes grande rellena de nata, cajeta y zarzamora, para veinte personas, con doce muñecos y chocolate de metate.";

export const LA_TIENDA = persona(1, "Concepción", { ...vende, seller_type: "business", nombre_negocio: NOMBRE_LARGO, trust_points: 1500, trust_level: "confiable" });
export const EMPATA_A = persona(2, "Ana", vende);
export const EMPATA_B = persona(3, "Beto", vende);
export const ULTIMA = persona(4, "Doña Chelo", { ...vende, trust_points: 100 });
/** Vendió más que nadie, pero su cuenta está oculta: no sale, y no deja el hueco. */
export const OCULTA = persona(5, "Oculta", { ...vende, is_hidden: true });
/** A unos 20 km. */
export const LEJOS = persona(6, "Lejos", vende);
/** Vendió lo único que tenía publicado. */
export const SIN_PUBLICACIONES = persona(7, "Sin publicaciones", vende);
/** Del equipo: ni lo que vende ni lo que compra cuenta. */
export const INTERNA = persona(8, "Interna", vende);
const LUPE = persona(11, "Lupe");
const NOMBRE_DE_CIEN = persona(12, "María de los Ángeles Guadalupe Fernández de la Concha y Rodríguez-Santillana de Todos los Santos");
const SIN_NOMBRE = persona(13, " ");
const NEGOCIO_SIN_NOMBRE = persona(14, "Raúl", { ...vende, seller_type: "business" });

export const PERSONAS = [
  LA_TIENDA, EMPATA_A, EMPATA_B, ULTIMA, OCULTA, LEJOS, SIN_PUBLICACIONES, INTERNA, LUPE, NOMBRE_DE_CIEN, SIN_NOMBRE, NEGOCIO_SIN_NOMBRE,
];

export interface Publicacion {
  id: string; creador_id: string; titulo: string; categoria_id: string; estatus: "disponible" | "agotado" | "eliminado";
  slug: string; lat: number; lng: number;
}
const publicacion = (n: number, creador: Persona, titulo: string, cambios: Partial<Publicacion> = {}): Publicacion => ({
  id: id("bb", n), creador_id: creador.id, titulo, categoria_id: COMIDA.id, estatus: "disponible", slug: `publicacion-${n}`, lat: 19.04, lng: -98.21, ...cambios,
});
const ROSCA = publicacion(1, LA_TIENDA, TITULO_LARGO);
/** Se vendió como «Concha de ayer», luego se llamó de otra forma y al final se eliminó. */
const CONCHA = publicacion(2, LA_TIENDA, "Concha", { estatus: "eliminado" });
const MANDIL = publicacion(3, LA_TIENDA, "Mandil", { categoria_id: ROPA.id });
const TAMAL_DE_ANA = publicacion(4, EMPATA_A, "Tamal");
const TAMAL_DE_BETO = publicacion(5, EMPATA_B, "Tamal");
const MOLE = publicacion(6, ULTIMA, "Mole");
const DE_LA_OCULTA = publicacion(7, OCULTA, "Pozole");
const DE_LEJOS = publicacion(8, LEJOS, "Cemita", { lat: 19.22 });
const LO_UNICO = publicacion(9, SIN_PUBLICACIONES, "Pastel", { estatus: "agotado" });
const DE_LA_INTERNA = publicacion(10, INTERNA, "Prueba");
export const PUBLICACIONES = [ROSCA, CONCHA, MANDIL, TAMAL_DE_ANA, TAMAL_DE_BETO, MOLE, DE_LA_OCULTA, DE_LEJOS, LO_UNICO, DE_LA_INTERNA];

export interface Venta {
  id: string; product_id: string; seller_id: string; buyer_id: string; chat_id: string | null; precio_acordado: number; cantidad: number;
  status: "completed" | "pending_confirmation" | "cancelled" | "expired"; seller_confirmed: boolean; modo_cobro: "directo";
  created_at: string; completed_at: string | null; terms_snapshot: { title: string } | null;
}
const venta = (n: number, que: Publicacion, compra: Persona, precio: number, cuando: string, cambios: Partial<Venta> = {}): Venta => ({
  id: id("cc", n), product_id: que.id, seller_id: que.creador_id, buyer_id: compra.id, chat_id: id("dd", n), precio_acordado: precio, cantidad: 1,
  status: "completed", seller_confirmed: true, modo_cobro: "directo", created_at: cuando, completed_at: cuando, terms_snapshot: { title: que.titulo }, ...cambios,
});
const sinCerrar = (status: Venta["status"], cambios: Partial<Venta> = {}): Partial<Venta> => ({ status, completed_at: null, ...cambios });

export const VENTAS = [
  // La tienda, en comida y en diciembre: 3 ventas, $1,551.
  venta(1, ROSCA, LUPE, 300, "2026-12-10T18:00:00Z", { cantidad: 2 }),
  venta(2, CONCHA, SIN_NOMBRE, 0.5, "2026-12-09T18:00:00Z", { chat_id: null, terms_snapshot: { title: "Concha de ayer" } }),
  venta(3, ROSCA, NOMBRE_DE_CIEN, 1250.5, "2026-12-11T03:00:00Z"), // 10-dic, 21:00 en Puebla
  // Lo que no cuenta para ese ranking.
  venta(4, MANDIL, LUPE, 5000, "2026-12-12T18:00:00Z"), // es ropa
  venta(5, ROSCA, LUPE, 5000, "2026-12-20T18:00:00Z", sinCerrar("pending_confirmation", { seller_confirmed: false })),
  venta(6, ROSCA, LUPE, 5000, "2026-12-19T18:00:00Z", sinCerrar("cancelled")),
  venta(7, ROSCA, LUPE, 5000, "2026-12-18T18:00:00Z", sinCerrar("expired")),
  venta(8, ROSCA, NEGOCIO_SIN_NOMBRE, 5000, "2026-12-01T05:30:00Z", { terms_snapshot: null }), // 30-nov, 23:30 en Puebla
  venta(9, ROSCA, INTERNA, 5000, "2026-12-13T18:00:00Z"),
  // Ana y Beto: 2 ventas y $200 cada quien, sin reseñas ni mensajes.
  venta(11, TAMAL_DE_ANA, LUPE, 100, "2026-12-02T18:00:00Z"),
  venta(12, TAMAL_DE_ANA, LUPE, 100, "2026-12-03T18:00:00Z"),
  venta(13, TAMAL_DE_BETO, LUPE, 150, "2026-12-04T18:00:00Z"),
  venta(14, TAMAL_DE_BETO, LUPE, 50, "2027-01-01T05:59:00Z"), // 31-dic, 23:59 en Puebla
  venta(15, TAMAL_DE_BETO, LUPE, 50, "2027-01-01T06:00:00Z"), // ya es enero
  venta(16, MOLE, LUPE, 900, "2026-12-05T18:00:00Z"),
  ...[17, 18, 19, 20].map((n) => venta(n, DE_LA_OCULTA, LUPE, 500, "2026-12-06T18:00:00Z")),
  venta(21, DE_LEJOS, LUPE, 50, "2026-12-07T18:00:00Z"),
  venta(22, LO_UNICO, LUPE, 20, "2026-12-08T18:00:00Z"),
  venta(23, DE_LA_INTERNA, LUPE, 9000, "2026-12-08T18:00:00Z"),
] as const;
const [ROSCA_DE_LUPE, , ROSCA_DE_MARIA] = VENTAS;

export interface Resena {
  id: string; sale_confirmation_id: string; product_id: string; reviewer_id: string; reviewed_id: string;
  review_type: "buyer_to_seller" | "seller_to_buyer"; rating: number; comentario: string | null; fotos: null;
  respuesta: string | null; respuesta_fecha: string | null; visible: boolean; created_at: string;
}
const resena = (n: number, de: Venta, rating: number, created_at: string, cambios: Partial<Resena> = {}): Resena => ({
  id: id("ee", n), sale_confirmation_id: de.id, product_id: de.product_id, reviewer_id: de.buyer_id, reviewed_id: de.seller_id,
  review_type: "buyer_to_seller", rating, comentario: null, fotos: null, respuesta: null, respuesta_fecha: null, visible: true, created_at, ...cambios,
});
const deLa = (n: number): Venta => VENTAS.find((una) => una.id === id("cc", n))!;

export const RESENAS = [
  resena(1, ROSCA_DE_LUPE, 5, "2026-12-10T20:00:00Z", { comentario: "Riquísima", respuesta: "¡Gracias, Lupe!", respuesta_fecha: "2026-12-10T21:00:00Z" }),
  resena(2, ROSCA_DE_MARIA, 4, "2026-12-11T04:00:00Z"),
  // Ninguna de estas tres cuenta: la quitó moderación, la escribió el equipo, y es de noviembre.
  resena(3, deLa(2), 1, "2026-12-12T18:00:00Z", { visible: false, comentario: "No debe verse" }),
  resena(4, deLa(9), 1, "2026-12-13T19:00:00Z", { comentario: "Del equipo" }),
  resena(5, deLa(8), 1, "2026-12-01T05:45:00Z", { comentario: "De noviembre" }),
  // La que dejó la tienda. No cuenta para nadie que venda.
  resena(6, ROSCA_DE_LUPE, 3, "2026-12-10T22:00:00Z", { review_type: "seller_to_buyer", reviewer_id: LA_TIENDA.id, reviewed_id: LUPE.id, comentario: "Llegó tarde" }),
  resena(7, deLa(16), 1, "2026-12-06T18:00:00Z"),
];

/** Los chats de diciembre: cuánto tardó en contestar quien vende. */
export const CHATS = [
  { venta: ROSCA_DE_LUPE, minutos: 5 },
  { venta: deLa(16), minutos: 600 },
];

/**
 * El ranking de comida de diciembre, a mano. Venden siete (la interna no cuenta), y cada parte vale de 0 a 1:
 *   ventas 40 % · monto 25 % (el lugar entre los siete, de 0 el último a 1 el primero) · estrellas entre 5, 20 % (sin
 *   reseñas, 3) · qué tan pronto contesta 10 % (sin chats, 0.5) · confianza entre 1000, 5 %.
 *
 *   La tienda  5/6·400 + 5/6·250 + 4.5/5·200 + 1·100   + 1·50   = 871.67
 *   Ana, Beto  3/6·400 + 2/6·250 + 3/5·200   + 0.5·100 + 0      = 453.33
 *   Doña Chelo 0       + 4/6·250 + 1/5·200   + 0.4·100 + 0.1·50 = 251.67
 *   Lejos      0       + 1/6·250 + 3/5·200   + 0.5·100 + 0      = 211.67
 *
 * Ana y Beto empatan en todo: se ordenan por su id, para que no cambien de lugar entre una visita y otra.
 */
const lugar = (rank: number, quien: Persona, nombre: string, composite_score: number, distancia_aprox: number) =>
  ({ rank, seller_id: quien.id, display_name: nombre, foto: null, composite_score, trust_points: quien.trust_points, is_confiable: quien.trust_level === "confiable", distancia_aprox });
export const PODIO = [
  lugar(1, LA_TIENDA, NOMBRE_LARGO, 871.67, 400),
  lugar(2, EMPATA_A, "Ana", 453.33, 400),
  lugar(3, EMPATA_B, "Beto", 453.33, 400),
  lugar(4, ULTIMA, "Doña Chelo", 251.67, 400),
];
/** Quien está más lejos solo sale si se mira más lejos. */
export const EL_DE_LEJOS = lugar(5, LEJOS, "Lejos", 211.67, 19800);

const porId = <T extends { id: string }>(filas: readonly T[], cual: string): T => filas.find((fila) => fila.id === cual)!;
const nombreDe = (cual: string) => {
  const { nombre, es_vendedor, seller_type, nombre_negocio } = porId(PERSONAS, cual);
  return { nombre, es_vendedor, seller_type, nombre_negocio };
};
const fichaDe = (cual: string) => {
  const { id: suyo, titulo, slug, categoria_id, estatus } = porId(PUBLICACIONES, cual);
  return { id: suyo, titulo, slug, estatus, categoria: "comida", imagen_principal: null, product_categories: [{ is_primary: true, categories: { slug: porId([COMIDA, ROPA], categoria_id).slug } }] };
};

/** Como PostgREST: los filtros `eq` y `gte`, el orden y solo lo que se pide. Otro filtro no se ignora: falla. */
function consultar(filas: readonly object[], { searchParams }: URL, embebidos: (fila: Fila, pedido: string) => Fila = () => ({})): Fila[] {
  const pedido = searchParams.get("select") ?? "";
  const cumple = (fila: Fila) => [...searchParams].every(([columna, condicion]) => {
    if (["select", "order", "limit", "offset"].includes(columna)) return true;
    const [, operador, valor] = /^(eq|gte)\.(.*)$/.exec(condicion) ?? [];
    if (!operador) throw new Error(`vendedores-con-historia no sabe filtrar ${columna}=${condicion}`);
    if (operador === "eq") return String(fila[columna]) === valor;
    return fila[columna] != null && Date.parse(String(fila[columna])) >= Date.parse(valor!);
  });
  const orden = (searchParams.get("order") ?? "").split(",").filter(Boolean).map((parte) => parte.split("."));
  return (filas as readonly Fila[])
    .filter(cumple)
    .sort((a, b) => {
      for (const [columna, sentido] of orden) {
        const [uno, otro] = [String(a[columna!]), String(b[columna!])];
        if (uno !== otro) return (uno < otro ? -1 : 1) * (sentido === "desc" ? -1 : 1);
      }
      return 0;
    })
    .map((fila) => Object.fromEntries(Object.entries({ ...fila, ...embebidos(fila, pedido) }).filter(([columna]) => pedido.includes(columna))));
}

/** Las mismas filas, para `crearSupabaseFalso`. */
export const tablas: Record<string, (url: URL) => Fila[]> = {
  sale_confirmations: (url) => consultar(VENTAS, url, (fila) => ({ products_services: fichaDe(String(fila.product_id)), buyer: nombreDe(String(fila.buyer_id)) })),
  reviews: (url) => consultar(RESENAS, url, (fila, pedido) => ({
    products_services: fichaDe(String(fila.product_id)),
    profiles: nombreDe(String(pedido.includes("profiles!reviewer_id") ? fila.reviewer_id : fila.reviewed_id)),
    sale_confirmations: { terms_snapshot: porId(VENTAS, String(fila.sale_confirmation_id)).terms_snapshot },
  })),
  categories: (url) => consultar([COMIDA, ROPA], url),
  seller_rankings: (url) => consultar(PODIO.map(() => ({ category_id: COMIDA.id, period: PERIODO })), url),
};
