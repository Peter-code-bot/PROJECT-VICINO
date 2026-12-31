/**
 * Lo que la gente escribe al publicar, y la categoría donde lo espera. Aquí va la palabra que
 * alguien buscó y no encontró: se añade el renglón y luego la palabra en `TAMBIEN`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarCategorias, CATEGORIES, ordenarCategoriasPorTitulo } from "@vicino/shared";

const buscar = (texto: string) => buscarCategorias(texto).map(({ slug }) => slug as string);
const ordenarPorTitulo = (titulo: string) => ordenarCategoriasPorTitulo(titulo).map(({ slug }) => slug as string);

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
  assert.deepEqual(buscar("xxxx"), []);
  assert.deepEqual(buscar("qwerty"), []);
  assert.deepEqual(buscar("???"), []);
  assert.equal(buscar("  ").length, 60);
});

test("SEARCH-03: flores y eventos responden a términos requeridos", () => {
  for (const palabra of ["flor", "florería", "flores", "ramos", "bouquets"]) {
    assert.ok(buscar(palabra).includes("flores"), palabra);
    assert.equal(buscar(palabra)[0], "flores", `${palabra} debe ir primero`);
  }
  for (const palabra of ["antro", "pedas", "fiesta", "antros"]) {
    assert.ok(buscar(palabra).includes("eventos"), palabra);
    assert.equal(buscar(palabra)[0], "eventos", `${palabra} debe ir primero`);
  }
});

test("modismos mexicanos y abreviaturas encuentran su categoría", () => {
  const pares: Array<[string, string]> = [
    ["chelas", "comida"],
    ["depa", "inmuebles"],
    ["depas", "inmuebles"],
    ["chamba", "empleos"],
    ["compu", "tecnologia"],
    ["cel", "tecnologia"],
    ["refas", "autopartes-accesorios"],
    ["bici", "bicicletas-movilidad"],
    ["tenis", "calzado"],
    ["barber", "servicios-belleza"],
    ["autolavado", "servicios-automotriz"],
    ["mandaditos", "paqueteria-mensajeria"],
    ["profe", "educacion"],
    ["refri", "electrodomesticos"],
  ];
  for (const [escrito, esperado] of pares) {
    assert.ok(buscar(escrito).includes(esperado), `${escrito} -> ${buscar(escrito).join(", ")}`);
  }
});

test("variantes fonéticas y errores de tecleo acotados encuentran sin perder orden exacto", () => {
  const casos: Array<[string, string]> = [
    ["sapatos", "calzado"],
    ["selulares", "tecnologia"],
    ["beladoras", "hogar"],
    ["reparasion", "reparacion-tecnologia"],
    ["flors", "flores"],
    ["flroes", "flores"],
    ["zaptos", "calzado"],
    ["antrso", "eventos"],
    ["guitara", "instrumentos-musicales"],
    ["plomro", "servicios-hogar"],
    ["hamburgesa", "comida"],
  ];
  for (const [escrito, esperado] of casos) {
    assert.ok(buscar(escrito).includes(esperado), `${escrito} -> ${buscar(escrito).join(", ")}`);
  }
  assert.deepEqual(buscar("pan"), ["comida", "postres"]);
});

test("SEARCH-06: ordena los 5 títulos ejemplo con la categoría esperada en primer lugar", () => {
  const casos: Array<[string, string]> = [
    ["iPhone 13 Pro Max", "tecnologia"],
    ["Ramo de rosas", "flores"],
    ["Reparación de celulares", "reparacion-tecnologia"],
    ["Clases de matemáticas", "educacion"],
    ["Pastel de chocolate", "postres"],
  ];
  for (const [titulo, esperado] of casos) {
    const orden = ordenarPorTitulo(titulo);
    assert.equal(orden[0], esperado, `${titulo} -> ${orden.slice(0, 5).join(", ")}`);
  }
});

test("SEARCH-06: reconoce marcas, modelos, títulos con ruido y errores acotados", () => {
  assert.ok(buscar("iPhone").includes("tecnologia"));
  const casos: Array<[string, string]> = [
    ["iPhone 13 Pro Max 256GB Azul - Como nuevo", "tecnologia"],
    ["Samsung Galaxy S23 Ultra 128GB seminuevo", "tecnologia"],
    ["MacBook Air M2 16GB", "tecnologia"],
    ["AirPods Pro originales", "tecnologia"],
    ["Consola PlayStation 5 con 2 controles", "videojuegos-consolas"],
    ["Nintendo Switch OLED", "videojuegos-consolas"],
    ["Tenis Nike Jordan talla 27 rojos", "calzado"],
    ["Ramo de 24 rosas rojas naturales", "flores"],
    ["Sillón usado de segunda mano en buen estado", "muebles"],
    ["Cambio de pantalla de celular a domicilio", "reparacion-tecnologia"],
    ["Clases de regularización de física y química para prepa", "educacion"],
    ["Pastl de chocolte casero", "postres"],
    ["Reparasion de selulares", "reparacion-tecnologia"],
  ];
  for (const [titulo, esperado] of casos) {
    const orden = ordenarPorTitulo(titulo);
    assert.equal(orden[0], esperado, `${titulo} -> ${orden.slice(0, 5).join(", ")}`);
  }

  // Sin falsos positivos por calificativos o distancia difusa sobre palabras exactas.
  const base = CATEGORIES.filter((c) => !c.hidden_in_form).map((c) => c.slug as string);
  const rosasRojas = ordenarPorTitulo("Ramo de 24 rosas rojas naturales");
  assert.equal(rosasRojas[0], "flores");
  assert.deepEqual(rosasRojas.slice(1), base.filter((s) => s !== "flores"));

  const galaxy = ordenarPorTitulo("Samsung Galaxy S23 Ultra 128GB seminuevo");
  assert.equal(galaxy[0], "tecnologia");
  // Samsung también fabrica línea blanca; debe seguir detrás de Tecnología (Samsung + Galaxy).
  assert.equal(galaxy[1], "electrodomesticos");
  assert.deepEqual(galaxy.slice(2), base.filter((s) => s !== "tecnologia" && s !== "electrodomesticos"));

  const tenis = ordenarPorTitulo("Tenis Nike Jordan talla 27 rojos");
  assert.equal(tenis[0], "calzado");
  assert.deepEqual(tenis.slice(1), base.filter((s) => s !== "calzado"));

  const sillon = ordenarPorTitulo("Sillón usado de segunda mano en buen estado");
  assert.equal(sillon[0], "muebles");
  assert.deepEqual(sillon.slice(1), base.filter((s) => s !== "muebles"));

  assert.equal(ordenarPorTitulo("Repa de celulares")[0], "reparacion-tecnologia");
  assert.notEqual(ordenarPorTitulo("Repa")[0], "ropa");
});

test("SEARCH-06: conserva invariantes del catálogo, orden habitual en títulos vacíos/ambiguos y excluye ocultas", () => {
  const base = CATEGORIES.filter((c) => !c.hidden_in_form).map((c) => c.slug as string);
  assert.equal(base.length, 60);

  // Prefijos realmente ambiguos (nivel 4 en >= 4 categorías; «comp» cae en nivel 3 por «compu»).
  for (const titulo of ["", "   ", "12345", "Nuevo original en buen estado", "Prueba", "entr", "acce", "cons"]) {
    assert.deepEqual(ordenarPorTitulo(titulo), base, `orden habitual esperado para «${titulo}»`);
  }

  const ocultas = new Set<string>(CATEGORIES.filter((c) => c.hidden_in_form).map((c) => c.slug));
  assert.equal(ocultas.size, 11);
  for (const titulo of ["iPhone 13 Pro Max", "Ramo de rosas", "Reparación de celulares", "Clases de matemáticas", "Pastel de chocolate"]) {
    const orden = ordenarPorTitulo(titulo);
    assert.equal(orden.length, 60);
    assert.equal(new Set(orden).size, 60);
    assert.equal(orden.includes("cuidado-personas"), false);
    assert.equal(orden.some((s) => ocultas.has(s)), false);
    assert.ok(orden.includes("proveedores-mayoreo"));
    assert.notEqual(orden[0], "otros");
    assert.notEqual(orden[0], "otros-servicios");
  }

  // Comodines no se promueven aunque el título contenga «otros productos» o «otros servicios».
  assert.deepEqual(ordenarPorTitulo("Otros productos diversos"), base);
  assert.deepEqual(ordenarPorTitulo("Otros servicios diversos"), base);
});

test("SEARCH-06: reconoce marcas y modelos sin sustantivo genérico", () => {
  const casos: Array<[string, string]> = [
    ["Apple Watch Series 9", "tecnologia"],
    ["Sony WH-1000XM5", "tecnologia"],
    ["JBL Charge 5 original", "tecnologia"],
    ["Canon EOS Rebel T7", "tecnologia"],
    ["Epson EcoTank L3250", "tecnologia"],
    ["HP Pavilion 15", "tecnologia"],
    ["Drone DJI Mini 3", "tecnologia"],
    ["New Balance 550 talla 26", "calzado"],
    ["Dr Martens 1460", "calzado"],
    ["Ray-Ban Aviator originales", "ropa"],
    ["Casio G-Shock negro", "joyeria"],
    ["Versa 2020 estándar", "vehiculos"],
    ["Jetta 2019 automático", "vehiculos"],
    ["Aveo 2021 único dueño", "vehiculos"],
    ["Michelin 205/55 R16", "autopartes-accesorios"],
    ["Ninja Creami", "electrodomesticos"],
    ["DeWalt 20V Max", "herramientas"],
    ["Esmeriladora Bosch", "herramientas"],
    ["Fender Stratocaster mexicana", "instrumentos-musicales"],
    ["Huggies etapa 3", "bebes"],
    ["Barbie Dreamhouse", "juguetes"],
  ];
  for (const [titulo, esperado] of casos) {
    const orden = ordenarPorTitulo(titulo);
    assert.equal(orden[0], esperado, `${titulo} -> ${orden.slice(0, 5).join(", ")}`);
  }
});

test("SEARCH-06: desambigua títulos multi-palabra, preserva «uñas» y evita secuestros por ruido", () => {
  const base = CATEGORIES.filter((c) => !c.hidden_in_form).map((c) => c.slug as string);

  assert.equal(ordenarPorTitulo("Teclado mecánico Logitech")[0], "tecnologia");
  assert.equal(ordenarPorTitulo("Teclado Yamaha PSR")[0], "instrumentos-musicales");
  assert.equal(ordenarPorTitulo("Guitarra eléctrica Fender Stratocaster")[0], "instrumentos-musicales");
  assert.equal(ordenarPorTitulo("Refrigerador Samsung duplex")[0], "electrodomesticos");
  assert.equal(ordenarPorTitulo("Lavadora LG 18 kg")[0], "electrodomesticos");
  assert.equal(ordenarPorTitulo("Formateo e instalación de Windows")[0], "reparacion-tecnologia");
  assert.equal(ordenarPorTitulo("Mantenimiento de PC gamer")[0], "reparacion-tecnologia");
  assert.equal(ordenarPorTitulo("Cerrajero 24 horas")[0], "servicios-hogar");
  assert.equal(ordenarPorTitulo("Consulta nutricional y plan alimenticio")[0], "salud-terapias");
  assert.equal(ordenarPorTitulo("Caja de 24 colores Prismacolor")[0], "papeleria");

  // «uñas» no colisiona con SIN_PISTA («una»), y «una»/«unas» siguen siendo ruido.
  const unasTop2 = ordenarPorTitulo("Aplicación de uñas de gelish").slice(0, 2);
  assert.ok(unasTop2.includes("belleza") && unasTop2.includes("servicios-belleza"), unasTop2.join(", "));
  const unasServicio = ordenarCategoriasPorTitulo("Aplicación de uñas de gelish").filter((c) => c.type === "servicio");
  assert.equal(unasServicio[0]?.slug, "servicios-belleza");
  assert.deepEqual(ordenarPorTitulo("Vendo una prueba"), base);
  assert.deepEqual(ordenarPorTitulo("Unas pruebas"), base);

  // «edición» y «especial» no desvían «Hot Wheels edición especial».
  const hotWheelsTop2 = ordenarPorTitulo("Hot Wheels edición especial").slice(0, 2);
  assert.ok(hotWheelsTop2.includes("juguetes") && hotWheelsTop2.includes("coleccionables"), hotWheelsTop2.join(", "));

  // «color» singular no promueve papelería, mientras «colores» plural sí lo hace.
  const vestido = ordenarPorTitulo("Vestido color negro");
  assert.equal(vestido[0], "ropa");
  assert.deepEqual(vestido.slice(1), base.filter((s) => s !== "ropa"));
});
