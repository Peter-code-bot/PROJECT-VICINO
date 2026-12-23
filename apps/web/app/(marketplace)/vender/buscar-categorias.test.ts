/**
 * Lo que la gente escribe al publicar, y la categoría donde lo espera. Aquí va la palabra que
 * alguien buscó y no encontró: se añade el renglón y luego la palabra en `TAMBIEN`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarCategorias } from "@vicino/shared";

const buscar = (texto: string) => buscarCategorias(texto).map(({ slug }) => slug as string);

const ESPERADAS: Record<string, string> = {
  comida: "tamales, cemitas, mole, carne, verduras, huevo, tortillas, miel, abarrotes, despensa, agua",
  postres: "brownies, galletas, pan de dulce, pasteles, gelatina",
  ropa: "zapatos, zapato, pantalones, sudadera, uniformes, ropa usada, vestido, disfraces, lentes",
  joyeria: "relojes, aretes, joyeria",
  tecnologia: "computadora, laptop, bocina, pantalla, tele, cámara, fundas para celular",
  hogar: "cobijas, colchas, trastes, loza, talavera, velas, plantas",
  electrodomesticos: "estufa, ventilador, refrigerador",
  belleza: "uña acrílica, perfumes, jabones",
  mascotas: "croquetas para perro, gatos, estética canina",
  vehiculos: "coche, carro, moto, llantas, mecánico",
  libros: "útiles escolares, libros usados, libretas",
  arte: "guitarra, artesanias, bordados",
  regalos: "flores, arreglos florales, tazas personalizadas, sublimación, piñatas, globos",
  muebles: "sala, colchón, cama, comedor, ropero",
  "servicios-hogar": "plomero, fontanero, electricista, albañil, pintor, carpintero, herrero, jardinero, limpieza de casas, niñera, cuidado de niños, costura, sastre",
  educacion: "clases de musica, clases de idiomas, clases de inglés, clases de baile, tareas, cursos",
  "deportes-aventura": "yoga, entrenador, gimnasio",
  eventos: "salon de eventos, renta de sillas, inflables, dj, taquizas",
  entretenimiento: "mariachi, payasos",
  transporte: "chofer, mudanzas, fletes",
  "diseno-tech": "reparación de celulares, diseño gráfico, página web, impresiones",
  "salud-terapias": "psicólogo, nutriólogo, enfermera, corte de pelo, barbero, uñas acrílicas, pestañas, tatuajes, spa",
  fotografia: "fotógrafo, xv años",
  inmuebles: "renta de un cuarto, casa en venta, local comercial, hospedaje, departamento",
  otros: "contador, abogado",
};

for (const [slug, escritos] of Object.entries(ESPERADAS)) {
  test(`${slug}: se llega con las palabras de quien vende`, () => {
    const perdidas = escritos.split(", ").filter((escrito) => !buscar(escrito).includes(slug));
    assert.deepEqual(perdidas, []);
  });
}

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

test("lo que no se vende aquí, o solo signos, no encuentra nada; sin escribir salen todas", () => {
  assert.deepEqual(buscar("zzzz"), []);
  assert.deepEqual(buscar("???"), []);
  assert.ok(buscar("  ").length > 20);
});
