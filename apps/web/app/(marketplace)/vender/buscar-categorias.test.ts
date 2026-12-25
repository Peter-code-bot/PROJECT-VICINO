/**
 * Lo que la gente escribe al publicar, y la categoría donde lo espera. Aquí va la palabra que
 * alguien buscó y no encontró: se añade el renglón y luego la palabra en `TAMBIEN`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarCategorias } from "@vicino/shared";

const buscar = (texto: string) => buscarCategorias(texto).map(({ slug }) => slug as string);

const ESPERADAS: Record<string, string> = {
  comida: "tamales, cemitas, mole, carne, tortillas, miel, agua".replace("miel, ", ""),
  postres: "brownies, galletas, pan de dulce, pasteles, gelatina",
  abarrotes: "abarrotes, despensa, verduras, frutas, huevo, miel, frijol, arroz",
  ropa: "pantalones, sudadera, uniformes, ropa usada, vestido, disfraces, lentes",
  calzado: "zapatos, zapato, tenis, botas, sandalias",
  joyeria: "relojes, aretes, joyeria",
  tecnologia: "computadora, laptop, bocina, pantalla, tele, cámara, fundas para celular",
  "videojuegos-consolas": "videojuegos, consolas, playstation, xbox, nintendo",
  hogar: "cobijas, colchas, trastes, loza, talavera, velas, plantas, macetas",
  electrodomesticos: "estufa, ventilador, refrigerador",
  herramientas: "taladro, llaves, ferretería, tornillería",
  "materiales-construccion-menudeo": "cemento, varilla, madera, pisos",
  "productos-limpieza": "detergente, cloro, escobas, desinfectante",
  belleza: "uña acrílica, perfumes, jabones",
  "bicicletas-movilidad": "bicicletas, scooters, e-bike, cascos",
  mascotas: "croquetas para perro, gatos, correa",
  vehiculos: "coche, carro, moto",
  "autopartes-accesorios": "refacciones, llantas, batería, rines",
  libros: "libros usados, novelas, revistas",
  papeleria: "útiles escolares, libretas, cuadernos, plumas, mochilas",
  arte: "artesanias, bordados, cuadros",
  "instrumentos-musicales": "guitarra, teclado, pianos",
  coleccionables: "monedas, sellos, cartas pokemon, antigüedades",
  flores: "flor, flores, florería, floristería, ramos, bouquets, arreglos florales",
  regalos: "tazas personalizadas, sublimación, piñatas, globos",
  "empaques-desechables": "cajas, envases, vasos, bolsas",
  muebles: "sala, colchón, cama, comedor, ropero",
  "servicios-hogar": "plomero, fontanero, electricista, pintor, cerrajero, niñera, cuidado de niños",
  "servicios-limpieza": "limpieza de casas, limpieza de oficinas, alfombras",
  "jardineria-paisajismo": "jardinero, poda, áreas verdes",
  "construccion-remodelacion": "albañil, carpintero, herrero, impermeabilización, remodelación",
  "lavanderia-tintoreria": "lavandería, tintorería, planchado",
  "costura-confeccion": "costura, sastre, modista",
  "servicios-belleza": "barbero, barbería, peluquera, estilista, estética, salón de belleza, corte de pelo, corte de cabello, uñas acrílicas, pestañas, maquillaje, tatuajes, depilación",
  "servicios-automotriz": "mecánico, taller mecánico, hojalatería, lavado de autos, afinación, cambio de aceite, vulcanizadora, arreglo coches",
  "servicios-mascotas": "paseo de perros, paseador de perros, estética canina, baño para perros, veterinaria, cuidado de mascotas",
  profesionistas: "contador, contadora, abogado, arquitecto, traductora, asesor fiscal, trámites, gestoría, seguros",
  educacion: "clases de musica, clases de idiomas, clases de inglés, clases de baile, tareas, cursos",
  "deportes-aventura": "yoga, entrenador, entrenador personal, gimnasio",
  eventos: "fiestas, antro, antros, pedas, conciertos, bazares, eventos universitarios",
  "servicios-eventos": "salon de eventos, renta de sillas, inflables, dj, taquizas, banquetes, meseros",
  entretenimiento: "mariachi, payasos",
  transporte: "chofer, mudanzas, fletes",
  "paqueteria-mensajeria": "paquetería, mensajería, envíos, reparto local",
  "diseno-tech": "diseño gráfico, página web, software",
  "reparacion-tecnologia": "reparación de celulares, reparación de computadoras, reparación de consolas",
  "marketing-publicidad": "marketing, publicidad, gestión de redes sociales",
  "impresion-rotulacion": "impresiones, imprentas, lonas, tarjetas de presentación, serigrafía",
  "salud-terapias": "psicólogo, nutriólogo, enfermera, masajes, spa, cuidado de adultos mayores",
  fotografia: "fotógrafo, xv años",
  inmuebles: "renta de un cuarto, casa en venta, local comercial, departamento, oficinas",
  "turismo-hospedaje": "hospedaje, hoteles, tours, agencia de viajes",
};

for (const [slug, escritos] of Object.entries(ESPERADAS)) {
  test(`${slug}: se llega con las palabras de quien vende`, () => {
    const perdidas = escritos.split(", ").filter((escrito) => !buscar(escrito).includes(slug));
    assert.deepEqual(perdidas, []);
  });
}

test("un oficio lleva a su categoría de servicio, no a donde se venden cosas de eso", () => {
  for (const [escrito, slug] of [
    ["barbero", "servicios-belleza"], ["corte de cabello", "servicios-belleza"], ["tatuajes", "servicios-belleza"],
    ["mecánico", "servicios-automotriz"], ["hojalatería", "servicios-automotriz"], ["lavado de autos", "servicios-automotriz"],
    ["paseo de perros", "servicios-mascotas"], ["estética canina", "servicios-mascotas"], ["veterinario", "servicios-mascotas"],
    ["contador", "profesionistas"], ["abogada", "profesionistas"], ["trámites", "profesionistas"],
    ["florería", "flores"], ["banquetes", "servicios-eventos"], ["antro", "eventos"],
  ] as const) assert.deepEqual(buscar(escrito), [slug], escrito);
});

test("lo que también se vende sigue saliendo donde estaba", () => {
  assert.deepEqual(buscar("uñas acrílicas"), ["belleza", "servicios-belleza"]);
  assert.deepEqual(buscar("maquillaje"), ["belleza", "servicios-belleza"]);
  assert.deepEqual(buscar("perros"), ["mascotas", "servicios-mascotas"]);
  assert.ok(buscar("coche").includes("vehiculos"));
  assert.deepEqual(buscar("croquetas"), ["mascotas"]);
  assert.deepEqual(buscar("llantas"), ["autopartes-accesorios"]);
});

test("una palabra que comparten dos oficios no esconde al de antes", () => {
  for (const [escrito, slug] of [
    ["entrenador personal", "deportes-aventura"], ["taller", "educacion"], ["taller de pintura", "arte"], ["pintura", "arte"], ["pintor", "servicios-hogar"],
    ["reparación", "servicios-hogar"], ["reparación", "reparacion-tecnologia"], ["asesorías", "educacion"], ["cuidado de niños", "servicios-hogar"],
    ["cuidado de adultos mayores", "salud-terapias"], ["spa", "salud-terapias"], ["aceite", "salud"],
  ] as const) assert.ok(buscar(escrito).includes(slug), `${escrito}: ${buscar(escrito).join(", ")}`);
});

test("cuidado-personas sigue oculta en Fase 2 sin perder búsquedas", () => {
  assert.equal(buscar("  ").includes("cuidado-personas"), false);
  for (const palabra of ["niñera", "cuidado de niños", "cuidado de adultos mayores"]) {
    assert.equal(buscar(palabra).includes("cuidado-personas"), false, palabra);
  }
  assert.ok(buscar("niñera").includes("servicios-hogar"));
  assert.ok(buscar("cuidado de adultos mayores").includes("salud-terapias"));
});

test("en Profesionistas no hay nada de salud", () => {
  for (const escrito of ["psicólogo", "nutriólogo", "médico", "dentista", "enfermera", "fisioterapia"]) {
    assert.deepEqual(buscar(escrito), ["salud-terapias"], escrito);
  }
});

test("lo que coincide entero gana a lo que solo empieza igual", () => {
  // «pan» también empieza «pantalones», «pañales» y «pantallas».
  assert.deepEqual(buscar("pan"), ["comida", "postres"]);
});

test("mientras se escribe va encontrando", () => {
  assert.ok(buscar("zapa").includes("calzado"));
  assert.ok(buscar("a").length > 0);
});

test("una palabra de más no esconde la categoría", () => {
  assert.deepEqual(buscar("zapatos rojos"), ["calzado"]);
  assert.deepEqual(buscar("vendo zapatos"), ["calzado"]);
});

test("lo que no se vende aquí, o solo signos, no encuentra nada; sin escribir salen 60", () => {
  assert.deepEqual(buscar("zzzz"), []);
  assert.deepEqual(buscar("???"), []);
  assert.equal(buscar("  ").length, 60);
});
