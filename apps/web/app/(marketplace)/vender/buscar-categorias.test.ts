/**
 * Lo que la gente escribe al publicar, y la categoría donde lo espera. Aquí va la palabra que
 * alguien buscó y no encontró: se añade el renglón y luego la palabra en `TAMBIEN`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CATEGORIES, buscarCategorias } from "@vicino/shared";

const buscar = (texto: string) => buscarCategorias(texto).map(({ slug }) => slug as string);

const ESPERADAS: Record<string, string> = {
  comida: "tamales, cemitas, mole, carne, verduras, huevo, tortillas, miel, abarrotes, despensa, agua",
  postres: "brownies, galletas, pan de dulce, pasteles, gelatina",
  ropa: "zapatos, zapato, pantalones, sudadera, uniformes, ropa usada, vestido, disfraces, lentes",
  joyeria: "relojes, aretes, joyeria",
  tecnologia: "computadora, laptop, bocina, pantalla, tele, cámara, fundas para celular",
  hogar: "cobijas, colchas, trastes, loza, talavera, velas, plantas",
  electrodomesticos: "estufa, ventilador, refrigerador",
  herramientas: "taladro, llaves, ferretería, tornillería",
  belleza: "uña acrílica, perfumes, jabones",
  mascotas: "croquetas para perro, gatos, correa",
  vehiculos: "coche, carro, moto, llantas, batería",
  libros: "útiles escolares, libros usados, libretas",
  arte: "guitarra, artesanias, bordados",
  regalos: "flores, arreglos florales, tazas personalizadas, sublimación, piñatas, globos",
  muebles: "sala, colchón, cama, comedor, ropero",
  "servicios-hogar": "plomero, fontanero, electricista, albañil, pintor, carpintero, herrero, jardinero, limpieza de casas, niñera, cuidado de niños, costura, sastre",
  "servicios-belleza": "barbero, barbería, peluquera, estilista, estética, salón de belleza, corte de pelo, corte de cabello, uñas acrílicas, pestañas, maquillaje, tatuajes, depilación",
  "servicios-automotriz": "mecánico, taller mecánico, hojalatería, lavado de autos, afinación, cambio de aceite, vulcanizadora, arreglo coches",
  "servicios-mascotas": "paseo de perros, paseador de perros, estética canina, baño para perros, veterinaria, cuidado de mascotas",
  profesionistas: "contador, contadora, abogado, arquitecto, traductora, asesor fiscal, trámites, gestoría, seguros",
  educacion: "clases de musica, clases de idiomas, clases de inglés, clases de baile, tareas, cursos",
  "deportes-aventura": "yoga, entrenador, entrenador personal, gimnasio",
  eventos: "salon de eventos, renta de sillas, inflables, dj, taquizas, antro, antros, pedas, fiesta, fiestas",
  entretenimiento: "mariachi, payasos",
  transporte: "chofer, mudanzas, fletes",
  "diseno-tech": "reparación de celulares, diseño gráfico, página web, impresiones",
  "salud-terapias": "psicólogo, nutriólogo, enfermera, masajes, spa",
  fotografia: "fotógrafo, xv años",
  inmuebles: "renta de un cuarto, casa en venta, local comercial, hospedaje, departamento",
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
    ["antro", "eventos"],
  ] as const) assert.deepEqual(buscar(escrito), [slug], escrito);
});

test("lo que también se vende sigue saliendo donde estaba", () => {
  assert.deepEqual(buscar("uñas acrílicas"), ["belleza", "servicios-belleza"]);
  assert.deepEqual(buscar("maquillaje"), ["belleza", "servicios-belleza"]);
  assert.deepEqual(buscar("perros"), ["mascotas", "servicios-mascotas"]);
  assert.ok(buscar("coche").includes("vehiculos"));
  assert.deepEqual(buscar("croquetas"), ["mascotas"]);
  assert.deepEqual(buscar("llantas"), ["vehiculos"]);
});

test("una palabra que comparten dos oficios no esconde al de antes", () => {
  for (const [escrito, slug] of [
    ["entrenador personal", "deportes-aventura"], ["taller", "educacion"], ["taller de pintura", "arte"], ["pintura", "arte"], ["pintor", "servicios-hogar"],
    ["reparación", "servicios-hogar"], ["reparación", "diseno-tech"], ["asesorías", "educacion"], ["cuidado de niños", "servicios-hogar"],
    ["cuidado de adultos mayores", "salud-terapias"], ["spa", "salud-terapias"], ["aceite", "salud"],
  ] as const) assert.ok(buscar(escrito).includes(slug), `${escrito}: ${buscar(escrito).join(", ")}`);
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
  assert.ok(buscar("zapa").includes("ropa"));
  assert.ok(buscar("a").length > 0);
});

test("una palabra de más no esconde la categoría", () => {
  assert.deepEqual(buscar("zapatos rojos"), ["ropa"]);
  assert.deepEqual(buscar("vendo zapatos"), ["ropa"]);
});

test("las 25 nuevas categorías ocultas en Fase 1 no aparecen en buscarCategorias", () => {
  const ocultas = CATEGORIES.filter((c) => c.hidden_in_form).map((c) => c.slug as string);
  assert.equal(ocultas.length, 35); // 10 Mayoreo + 25 nuevas
  const visibles = buscar("  ");
  assert.equal(visibles.length, 36);
  for (const slug of ocultas) {
    assert.equal(visibles.includes(slug), false, `no debe mostrar ${slug}`);
  }
  for (const palabra of ["flor", "florería", "calzado", "zapatos", "lonas", "niñera", "lavandería", "hospedaje"]) {
    const encontradas = buscar(palabra);
    assert.equal(encontradas.some((slug) => ocultas.includes(slug)), false, palabra);
  }
});

test("lo que no se vende aquí, o solo signos, no encuentra nada; sin escribir salen todas", () => {
  assert.deepEqual(buscar("zzzz"), []);
  assert.deepEqual(buscar("???"), []);
  assert.equal(buscar("  ").length, 36);
});
