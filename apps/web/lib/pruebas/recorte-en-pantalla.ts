/**
 * Cuentas para probar un recortador de fotos en un navegador: que parte del medio queda dentro del marco, una foto
 * inventada que se reconoce por sus colores, y si un archivo ya recortado ensena esa parte.
 *
 * No toca el navegador ni la libreria que recorta: recibe medidas del DOM y pixeles ya decodificados. Lo usa
 * tests/recortador-isolated.spec.ts. Vive aqui y no en tests/helpers para que su prueba de node:test quede fuera de
 * la carpeta que barre playwright.config.ts, que la tomaria por una prueba de navegador.
 */

/** Un rectangulo en pixeles de pantalla, como lo da getBoundingClientRect. */
export interface Caja {
  x: number;
  y: number;
  ancho: number;
  alto: number;
}

/** Un area en pixeles del medio original: lo que recibe la funcion que corta. */
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Tamano {
  ancho: number;
  alto: number;
}

/** El medio (foto o video) y el marco del recorte, tal como estan en la pantalla. */
export interface Medida {
  medio: Caja;
  marco: Caja;
  /** Las medidas del medio original. */
  natural: Tamano;
}

/**
 * Cuanto puede separarse, en pixeles del medio original, el area que se entrega de la que se ve.
 *
 * El recortador redondea a pixeles enteros (medio pixel) y, para que el corte salga cuadrado exacto, saca un lado
 * del otro (hasta otro medio). El navegador mide en 1/64 de pixel de pantalla, y cada pixel de pantalla vale unos 5
 * del original cuando la foto se ve encogida: menos de 0,2. Suma menos de 1,5; se deja 2.
 */
export const TOLERANCIA_PX = 2;

/** La parte del medio original que queda dentro del marco. */
export function areaVisible({ medio, marco, natural }: Medida): Area {
  const porPixelX = natural.ancho / medio.ancho;
  const porPixelY = natural.alto / medio.alto;
  return {
    x: (marco.x - medio.x) * porPixelX,
    y: (marco.y - medio.y) * porPixelY,
    width: marco.ancho * porPixelX,
    height: marco.alto * porPixelY,
  };
}

/** La mayor distancia entre dos areas, lado por lado. */
export function diferenciaDeArea(una: Area, otra: Area): number {
  return Math.max(
    Math.abs(una.x - otra.x),
    Math.abs(una.y - otra.y),
    Math.abs(una.width - otra.width),
    Math.abs(una.height - otra.height),
  );
}

/** Cuanto se sale el marco del medio por su peor lado, en pixeles de pantalla: lo que se veria de fondo. */
export function huecoEnElMarco({ medio, marco }: Medida): number {
  return Math.max(
    0,
    medio.x - marco.x,
    medio.y - marco.y,
    marco.x + marco.ancho - (medio.x + medio.ancho),
    marco.y + marco.alto - (medio.y + medio.alto),
  );
}

/**
 * A donde llega el medio cuando el dedo se mueve `dedo`: lo sigue, y en cada eje se detiene cuando su borde toca el
 * del marco.
 */
export function desplazamientoEsperado({ medio, marco }: Medida, dedo: { dx: number; dy: number }): { dx: number; dy: number } {
  // El "+ 0" deja en cero el cero negativo de un eje donde no sobra nada.
  const hasta = (pedido: number, haciaAtras: number, haciaDelante: number) =>
    Math.min(Math.max(pedido, -Math.max(0, haciaAtras)), Math.max(0, haciaDelante)) + 0;
  return {
    dx: hasta(dedo.dx, medio.x + medio.ancho - (marco.x + marco.ancho), marco.x - medio.x),
    dy: hasta(dedo.dy, medio.y + medio.alto - (marco.y + marco.alto), marco.y - medio.y),
  };
}

/* ------------------------------------------------------------------ */
/*  Una foto inventada que se reconoce por sus colores                 */
/* ------------------------------------------------------------------ */

/**
 * Los colores de la rejilla. Ni negro ni blanco: es lo que deja un fotograma sin pintar o un corte que se sale de la
 * foto, y asi no pasan por una celda.
 */
export const PALETA: ReadonlyArray<readonly [rojo: number, verde: number, azul: number]> = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0],
  [255, 0, 255],
  [0, 255, 255],
];

/** Una rejilla de celdas de color que cubre el medio entero. */
export interface Rejilla {
  columnas: number;
  filas: number;
  /** Por filas: el lugar en PALETA del color de cada celda. */
  colores: number[];
}

/**
 * Cada celda con un color distinto al de sus cuatro vecinas, y sin repetirse a lo ancho antes de 18 columnas ni a lo
 * alto antes de 12 filas: un corte corrido una celda, o con los ejes cambiados, sale de otros colores.
 */
export function rejillaDeColores(columnas: number, filas: number): Rejilla {
  const colores: number[] = [];
  for (let fila = 0; fila < filas; fila++) {
    for (let columna = 0; columna < columnas; columna++) {
      colores.push((2 * columna + Math.floor(columna / 3) + 3 * fila + Math.floor(fila / 2)) % PALETA.length);
    }
  }
  return { columnas, filas, colores };
}

/** La rejilla pintada a ese tamano, tres bytes por pixel. */
export function pintarRejilla(rejilla: Rejilla, { ancho, alto }: Tamano): Uint8Array {
  const pixeles = new Uint8Array(ancho * alto * 3);
  for (let y = 0; y < alto; y++) {
    const fila = Math.floor((y * rejilla.filas) / alto);
    for (let x = 0; x < ancho; x++) {
      const columna = Math.floor((x * rejilla.columnas) / ancho);
      pixeles.set(PALETA[rejilla.colores[fila * rejilla.columnas + columna]!]!, (y * ancho + x) * 3);
    }
  }
  return pixeles;
}

/**
 * El lugar en PALETA del color mas parecido, o -1 si es negro o blanco. Cada canal cuenta como encendido o apagado:
 * aguanta lo que mueven el JPEG y el video, que no pasan de unas decenas de 255.
 */
export function colorDe(rojo: number, verde: number, azul: number): number {
  const encendidos = (rojo > 127 ? 4 : 0) + (verde > 127 ? 2 : 0) + (azul > 127 ? 1 : 0);
  return [-1, 2, 1, 5, 0, 4, 3, -1][encendidos]!;
}

/** Una imagen ya decodificada: `canales` bytes por pixel, los tres primeros rojo, verde y azul. */
export interface Pixeles {
  pixeles: Uint8Array;
  ancho: number;
  alto: number;
  canales: number;
}

export interface Comparacion {
  /** Pixeles que se compararon: los que caen lejos del borde de su celda. */
  revisados: number;
  /** De esos, los que no tienen el color de su celda. */
  distintos: number;
  /** Los primeros distintos, para leer el fallo. */
  ejemplos: string[];
}

/**
 * Compara una imagen recortada con la parte de la rejilla que deberia ensenar.
 *
 * `area` es la parte del medio original que la imagen dice contener, y `natural` las medidas de ese medio, que lleva
 * la rejilla de lado a lado. Los pixeles a menos de `margenPx` (del original) del borde de una celda no se comparan:
 * ahi el JPEG mezcla los dos colores y la tolerancia del area deja caer el pixel de un lado o del otro.
 */
export function compararConRejilla(imagen: Pixeles, area: Area, natural: Tamano, rejilla: Rejilla, margenPx: number): Comparacion {
  const anchoDeCelda = natural.ancho / rejilla.columnas;
  const altoDeCelda = natural.alto / rejilla.filas;
  const resultado: Comparacion = { revisados: 0, distintos: 0, ejemplos: [] };

  /** La celda de esa coordenada, o -1 si cae fuera del medio o cerca de un borde. */
  const celdaDe = (lugar: number, tamano: number, celdas: number) => {
    const celda = Math.floor(lugar / tamano);
    const dentro = lugar - celda * tamano;
    return celda < 0 || celda >= celdas || dentro < margenPx || dentro > tamano - margenPx ? -1 : celda;
  };

  for (let y = 0; y < imagen.alto; y++) {
    const fila = celdaDe(area.y + ((y + 0.5) * area.height) / imagen.alto, altoDeCelda, rejilla.filas);
    if (fila < 0) continue;
    for (let x = 0; x < imagen.ancho; x++) {
      const columna = celdaDe(area.x + ((x + 0.5) * area.width) / imagen.ancho, anchoDeCelda, rejilla.columnas);
      if (columna < 0) continue;
      const esperado = rejilla.colores[fila * rejilla.columnas + columna]!;
      const lugar = (y * imagen.ancho + x) * imagen.canales;
      const visto = colorDe(imagen.pixeles[lugar]!, imagen.pixeles[lugar + 1]!, imagen.pixeles[lugar + 2]!);
      resultado.revisados += 1;
      if (visto === esperado) continue;
      resultado.distintos += 1;
      if (resultado.ejemplos.length < 5) {
        resultado.ejemplos.push(`(${x}, ${y}): se esperaba el color ${esperado} de la celda ${columna},${fila} y hay ${visto}`);
      }
    }
  }
  return resultado;
}
