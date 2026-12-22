/**
 * Las cuentas de la prueba de navegador de los recortadores (tests/recortador-isolated.spec.ts), que aqui no corre:
 * si estas fallan, esa prueba compararia contra un area o unos colores equivocados.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PALETA,
  TOLERANCIA_PX,
  areaVisible,
  colorDe,
  compararConRejilla,
  desplazamientoEsperado,
  diferenciaDeArea,
  huecoEnElMarco,
  pintarRejilla,
  rejillaDeColores,
  type Area,
  type Caja,
  type Medida,
  type Pixeles,
  type Rejilla,
  type Tamano,
} from "./recorte-en-pantalla";

/** El cuadro del recortador en un telefono de 375 px, como en lib/recortador-contrato.test.ts. */
const CUADRO: Caja = { x: 16, y: 120, ancho: 343, alto: 343 };

/**
 * Lo que mediria el navegador: el medio encogido hasta caber en el cuadro y centrado, agrandado `zoom` veces desde
 * su centro y corrido `corrido`; el marco, el cuadrado mas grande que cabe en el medio sin agrandar, centrado.
 */
function enPantalla(natural: Tamano, zoom = 1, corrido = { x: 0, y: 0 }, cuadro = CUADRO): Medida {
  const encogido = Math.min(cuadro.ancho / natural.ancho, cuadro.alto / natural.alto);
  const ancho = natural.ancho * encogido;
  const alto = natural.alto * encogido;
  const lado = Math.min(ancho, alto);
  const centro = { x: cuadro.x + cuadro.ancho / 2, y: cuadro.y + cuadro.alto / 2 };
  return {
    natural,
    medio: {
      x: centro.x - (ancho * zoom) / 2 + corrido.x,
      y: centro.y - (alto * zoom) / 2 + corrido.y,
      ancho: ancho * zoom,
      alto: alto * zoom,
    },
    marco: { x: centro.x - lado / 2, y: centro.y - lado / 2, ancho: lado, alto: lado },
  };
}

const FOTO_APAISADA: Tamano = { ancho: 1600, alto: 1200 };
const VIDEO_VERTICAL: Tamano = { ancho: 1080, alto: 1920 };

/** Las cuentas van en decimales: se comparan con una millonesima de margen. */
function cerca(visto: Area, esperado: Area): void {
  assert.ok(diferenciaDeArea(visto, esperado) < 1e-6, `${JSON.stringify(visto)} no es ${JSON.stringify(esperado)}`);
}

test("el area que se ve es la que avisa el recortador en los casos de su prueba de contrato", () => {
  // Los mismos numeros que lib/recortador-contrato.test.ts le saca a la libreria, aqui desde lo que se ve.
  cerca(areaVisible(enPantalla(FOTO_APAISADA)), { x: 200, y: 0, width: 1200, height: 1200 });
  cerca(areaVisible(enPantalla(FOTO_APAISADA, 2)), { x: 500, y: 300, width: 600, height: 600 });
  cerca(areaVisible(enPantalla(FOTO_APAISADA, 1, { x: -42.875, y: 0 })), { x: 400, y: 0, width: 1200, height: 1200 });
  cerca(areaVisible(enPantalla(VIDEO_VERTICAL)), { x: 0, y: 420, width: 1080, height: 1080 });
  cerca(areaVisible(enPantalla(VIDEO_VERTICAL, 2)), { x: 270, y: 690, width: 540, height: 540 });
});

test("el area no depende del tamano del cuadro: girar el telefono no la cambia", () => {
  const girado: Caja = { x: 183, y: -36, ancho: 446, alto: 446 };
  const proporcion = girado.ancho / CUADRO.ancho;
  const antes = areaVisible(enPantalla(FOTO_APAISADA, 1.5, { x: 30, y: -20 }));
  const despues = areaVisible(enPantalla(FOTO_APAISADA, 1.5, { x: 30 * proporcion, y: -20 * proporcion }, girado));
  cerca(despues, antes);
});

test("la diferencia entre dos areas es la de su peor lado", () => {
  const area = { x: 10, y: 20, width: 300, height: 300 };
  assert.equal(diferenciaDeArea(area, area), 0);
  assert.equal(diferenciaDeArea(area, { x: 11, y: 20, width: 300, height: 297.5 }), 2.5);
  assert.equal(diferenciaDeArea(area, { x: 10, y: 17, width: 300.5, height: 300 }), 3);
  assert.equal(TOLERANCIA_PX, 2);
});

test("el marco no ensena fondo mientras el medio lo cubre", () => {
  assert.equal(huecoEnElMarco(enPantalla(FOTO_APAISADA)), 0);
  assert.equal(huecoEnElMarco(enPantalla(FOTO_APAISADA, 3, { x: 100, y: -200 })), 0);
  // A la foto le sobran 42,875 px por lado: corrida 50, deja 7,125 de fondo, a la izquierda o a la derecha.
  assert.equal(huecoEnElMarco(enPantalla(FOTO_APAISADA, 1, { x: 50, y: 0 })), 7.125);
  assert.equal(huecoEnElMarco(enPantalla(FOTO_APAISADA, 1, { x: -50, y: 0 })), 7.125);
  // Arriba y abajo no le sobra nada: lo que se corra queda de fondo.
  assert.equal(huecoEnElMarco(enPantalla(FOTO_APAISADA, 1, { x: 0, y: -3 })), 3);
  assert.equal(huecoEnElMarco(enPantalla(FOTO_APAISADA, 1, { x: 0, y: 4 })), 4);
});

test("el medio sigue al dedo y se detiene cuando su borde toca el del marco", () => {
  // Apaisada sin zoom: le sobran 42,875 px a cada lado y nada arriba ni abajo.
  const sinZoom = enPantalla(FOTO_APAISADA);
  assert.deepEqual(desplazamientoEsperado(sinZoom, { dx: -30, dy: 30 }), { dx: -30, dy: 0 });
  assert.deepEqual(desplazamientoEsperado(sinZoom, { dx: -100, dy: -100 }), { dx: -42.875, dy: 0 });
  assert.deepEqual(desplazamientoEsperado(sinZoom, { dx: 100, dy: 0 }), { dx: 42.875, dy: 0 });
  // Ya corrida 40 a la izquierda: le quedan 2,875 hacia ese lado y 82,875 hacia el otro.
  const corrida = enPantalla(FOTO_APAISADA, 1, { x: -40, y: 0 });
  assert.deepEqual(desplazamientoEsperado(corrida, { dx: -10, dy: 0 }), { dx: -2.875, dy: 0 });
  assert.deepEqual(desplazamientoEsperado(corrida, { dx: 90, dy: 0 }), { dx: 82.875, dy: 0 });
  // Vertical, con el doble de zoom: sobra en los dos ejes.
  assert.deepEqual(desplazamientoEsperado(enPantalla(VIDEO_VERTICAL, 2), { dx: 30, dy: -30 }), { dx: 30, dy: -30 });
});

test("en la rejilla ninguna celda repite el color de una vecina, y no hay negro ni blanco", () => {
  for (const [columnas, filas] of [[9, 12], [12, 9], [4, 8]] as const) {
    const { colores } = rejillaDeColores(columnas, filas);
    assert.equal(colores.length, columnas * filas);
    for (let fila = 0; fila < filas; fila++) {
      for (let columna = 0; columna < columnas; columna++) {
        const color = colores[fila * columnas + columna]!;
        assert.ok(color >= 0 && color < PALETA.length);
        if (columna > 0) assert.notEqual(color, colores[fila * columnas + columna - 1], `${columna},${fila} y la de su izquierda`);
        if (fila > 0) assert.notEqual(color, colores[(fila - 1) * columnas + columna], `${columna},${fila} y la de arriba`);
      }
    }
  }
  PALETA.forEach((color, lugar) => assert.equal(colorDe(...color), lugar));
  // Lo que mueven el JPEG y el video no cambia de color; negro, blanco y gris no son de la rejilla.
  assert.equal(colorDe(228, 31, 40), 0);
  assert.equal(colorDe(20, 215, 236), 5);
  assert.deepEqual([colorDe(0, 0, 0), colorDe(255, 255, 255), colorDe(120, 120, 120), colorDe(16, 16, 16)], [-1, -1, -1, -1]);
});

/** Lo que entregaria un recorte exacto de esa area, a `lado` pixeles: cada pixel, el del original que le toca. */
function recortar(rejilla: Rejilla, natural: Tamano, area: Area, lado: number): Pixeles {
  const original = pintarRejilla(rejilla, natural);
  const pixeles = new Uint8Array(lado * lado * 3);
  for (let y = 0; y < lado; y++) {
    for (let x = 0; x < lado; x++) {
      const deX = Math.floor(area.x + ((x + 0.5) * area.width) / lado);
      const deY = Math.floor(area.y + ((y + 0.5) * area.height) / lado);
      const dentro = deX >= 0 && deX < natural.ancho && deY >= 0 && deY < natural.alto;
      // Fuera de la foto queda el blanco con que se rellena el lienzo antes de pintar.
      const color = dentro ? original.subarray((deY * natural.ancho + deX) * 3, (deY * natural.ancho + deX) * 3 + 3) : [255, 255, 255];
      pixeles.set(color, (y * lado + x) * 3);
    }
  }
  return { pixeles, ancho: lado, alto: lado, canales: 3 };
}

test("una foto recortada se reconoce por sus colores, y una corrida, cambiada de ejes o en blanco no pasa", () => {
  const natural: Tamano = { ancho: 900, alto: 1200 };
  const rejilla = rejillaDeColores(9, 12);
  const area: Area = { x: 137, y: 412, width: 450, height: 450 };
  const margen = 10;
  const parte = (comparacion: { revisados: number; distintos: number }) => comparacion.distintos / comparacion.revisados;

  const exacto = compararConRejilla(recortar(rejilla, natural, area, 450), area, natural, rejilla, margen);
  assert.equal(exacto.distintos, 0, exacto.ejemplos.join("; "));
  // Celdas de 100 px con 10 de margen por lado: se compara el 64 % de los pixeles.
  assert.ok(exacto.revisados > 0.6 * 450 * 450, `solo se revisaron ${exacto.revisados}`);

  // Encogido a 300 px, como cuando el corte supera el tope de la salida: los mismos colores.
  assert.equal(compararConRejilla(recortar(rejilla, natural, area, 300), area, natural, rejilla, margen).distintos, 0);

  // Dentro de la tolerancia del area no hay diferencia: para eso es el margen.
  const casi = { ...area, x: area.x + TOLERANCIA_PX, y: area.y - TOLERANCIA_PX };
  assert.equal(compararConRejilla(recortar(rejilla, natural, casi, 450), area, natural, rejilla, margen).distintos, 0);

  // Corrido 25 px, un cuarto de celda: ya se nota.
  const corrido = compararConRejilla(recortar(rejilla, natural, { ...area, x: area.x + 25 }, 450), area, natural, rejilla, margen);
  assert.ok(parte(corrido) > 0.1, `corrido 25 px solo cambia ${parte(corrido)}`);
  assert.equal(corrido.ejemplos.length, 5);

  // Una celda entera, los ejes cambiados y el doble de zoom: casi todo distinto.
  const unaCelda = recortar(rejilla, natural, { ...area, y: area.y + 100 }, 450);
  assert.ok(parte(compararConRejilla(unaCelda, area, natural, rejilla, margen)) > 0.9);
  const ejesCambiados = recortar(rejilla, natural, { ...area, x: area.y, y: area.x }, 450);
  assert.ok(parte(compararConRejilla(ejesCambiados, area, natural, rejilla, margen)) > 0.5);
  const masZoom = recortar(rejilla, natural, { x: area.x + 112, y: area.y + 112, width: 225, height: 225 }, 450);
  assert.ok(parte(compararConRejilla(masZoom, area, natural, rejilla, margen)) > 0.3);

  // Un lienzo en blanco o un fotograma en negro no tienen ningun color de la rejilla.
  for (const relleno of [255, 0]) {
    const liso: Pixeles = { pixeles: new Uint8Array(450 * 450 * 3).fill(relleno), ancho: 450, alto: 450, canales: 3 };
    assert.equal(parte(compararConRejilla(liso, area, natural, rejilla, margen)), 1);
  }

  // Lo que el area esperada deja fuera de la foto no es de ninguna celda y no se compara...
  const fuera = { x: -40, y: 300, width: 450, height: 450 };
  const conBlanco = compararConRejilla(recortar(rejilla, natural, fuera, 450), fuera, natural, rejilla, margen);
  assert.equal(conBlanco.distintos, 0);
  assert.ok(conBlanco.revisados < exacto.revisados);
  // ...pero un corte que se salio, frente a un area que estaba dentro, ensena su franja en blanco.
  const dentro = { ...fuera, x: 0 };
  assert.ok(parte(compararConRejilla(recortar(rejilla, natural, fuera, 450), dentro, natural, rejilla, margen)) > 0.1);
});

test("la comparacion lee imagenes con canal alfa", () => {
  const natural: Tamano = { ancho: 360, alto: 640 };
  const rejilla = rejillaDeColores(4, 8);
  const area: Area = { x: 0, y: 140, width: 360, height: 360 };
  const deTres = recortar(rejilla, natural, area, 360);
  const deCuatro = new Uint8Array(360 * 360 * 4).fill(255);
  for (let pixel = 0; pixel < 360 * 360; pixel++) deCuatro.set(deTres.pixeles.subarray(pixel * 3, pixel * 3 + 3), pixel * 4);
  const comparacion = compararConRejilla({ pixeles: deCuatro, ancho: 360, alto: 360, canales: 4 }, area, natural, rejilla, 14);
  assert.equal(comparacion.distintos, 0, comparacion.ejemplos.join("; "));
  assert.ok(comparacion.revisados > 0.3 * 360 * 360);
});
