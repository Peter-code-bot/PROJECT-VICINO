import { slugify } from "../utils/slugify";

/**
 * `ejemplos` es la palabra del vendedor, no la del catalogo.
 *
 * Existe por un caso real: alguien que vende dulces no encontro donde
 * publicar y acabo en "Comida y Bebidas", con "Postres y Reposteria" al
 * lado. El problema no era que faltara un cajon sino que
 * el cajon correcto no decia su palabra. Por eso esa categoria pasa a llamarse "Dulces y Postres" y cada
 * opcion del selector muestra debajo de que se trata.
 *
 * El slug NO cambia al renombrar: es lo que casa con la tabla categories,
 * con el pivote product_categories y con las URLs /[categoria]/[slug] ya
 * compartidas. Cambiarlo romperia enlaces existentes.
 *
 * De esta lista depende tambien que /<slug>/<publicacion> abra la ficha
 * (apps/web/lib/navigation/ruta-de-ficha.ts): una categoria que entre en la
 * tabla categories tiene que entrar aqui en el mismo cambio, o sus fichas
 * daran 404.
 *
 * Una nueva entra primero con `hidden_in_form: true` (la web ya abre sus fichas
 * y todavia no la ofrece) y pasa a `false` en una publicacion posterior: una
 * pestana abierta sigue navegando con la web que cargo, durante horas.
 */
export const CATEGORIES = [
  // Productos (31)
  { id: "comida", name: "Comida y Bebidas", slug: "comida", icon: "UtensilsCrossed", type: "producto", hidden_in_form: false, ejemplos: "comida corrida, antojitos, tortas, jugos, café" },
  { id: "postres", name: "Dulces y Postres", slug: "postres", icon: "Cake", type: "producto", hidden_in_form: false, ejemplos: "gomitas, dulces típicos, pasteles, gelatinas, chocolates" },
  { id: "abarrotes", name: "Abarrotes y Despensa", slug: "abarrotes", icon: "ShoppingBasket", type: "producto", hidden_in_form: true, ejemplos: "despensa, frutas, verduras, ingredientes, conservas, víveres" },
  { id: "ropa", name: "Ropa y Accesorios", slug: "ropa", icon: "Shirt", type: "producto", hidden_in_form: false, ejemplos: "playeras, vestidos, tenis, bolsas, ropa de segunda mano" },
  { id: "calzado", name: "Calzado", slug: "calzado", icon: "Footprints", type: "producto", hidden_in_form: true, ejemplos: "zapatos, tenis, botas, sandalias, plantillas" },
  { id: "joyeria", name: "Joyería", slug: "joyeria", icon: "Gem", type: "producto", hidden_in_form: false, ejemplos: "aretes, pulseras, anillos, plata, bisutería" },
  { id: "tecnologia", name: "Tecnología", slug: "tecnologia", icon: "Smartphone", type: "producto", hidden_in_form: false, ejemplos: "celulares, laptops, audífonos, consolas, accesorios" },
  { id: "videojuegos-consolas", name: "Videojuegos y Consolas", slug: "videojuegos-consolas", icon: "Gamepad2", type: "producto", hidden_in_form: true, ejemplos: "consolas, videojuegos, controles, accesorios gamer" },
  { id: "hogar", name: "Hogar y Jardín", slug: "hogar", icon: "Home", type: "producto", hidden_in_form: false, ejemplos: "decoración, plantas, macetas, cortinas, blancos" },
  { id: "muebles", name: "Muebles", slug: "muebles", icon: "Armchair", type: "producto", hidden_in_form: false, ejemplos: "sillas, mesas, sillones, closets, muebles a medida" },
  { id: "electrodomesticos", name: "Electrodomésticos", slug: "electrodomesticos", icon: "Refrigerator", type: "producto", hidden_in_form: false, ejemplos: "licuadoras, microondas, refrigeradores, lavadoras" },
  { id: "herramientas", name: "Ferretería y Herramientas", slug: "herramientas", icon: "Hammer", type: "producto", hidden_in_form: false, ejemplos: "taladros, llaves, escaleras, tornillería, cerraduras, fijaciones" },
  { id: "materiales-construccion-menudeo", name: "Materiales de Construcción", slug: "materiales-construccion-menudeo", icon: "BrickWall", type: "producto", hidden_in_form: true, ejemplos: "cemento, varilla, madera, pisos, bloques, pintura y acabados al menudeo" },
  { id: "productos-limpieza", name: "Productos de Limpieza", slug: "productos-limpieza", icon: "SprayCan", type: "producto", hidden_in_form: true, ejemplos: "detergentes, limpiadores, escobas, desinfectantes, suministros de aseo" },
  { id: "belleza", name: "Belleza", slug: "belleza", icon: "Sparkles", type: "producto", hidden_in_form: false, ejemplos: "maquillaje, cremas, perfumes, uñas, cuidado del cabello" },
  { id: "salud", name: "Salud y Bienestar", slug: "salud", icon: "HeartPulse", type: "producto", hidden_in_form: false, ejemplos: "suplementos, vitaminas, productos naturistas, ortopedia" },
  { id: "deportes", name: "Artículos Deportivos", slug: "deportes", icon: "Dumbbell", type: "producto", hidden_in_form: false, ejemplos: "bicicletas, pesas, balones, ropa deportiva, patines" },
  { id: "bicicletas-movilidad", name: "Bicicletas y Movilidad Personal", slug: "bicicletas-movilidad", icon: "Bike", type: "producto", hidden_in_form: true, ejemplos: "bicicletas, scooters, e-bikes, cascos, refacciones de bicicletas" },
  { id: "mascotas", name: "Mascotas", slug: "mascotas", icon: "PawPrint", type: "producto", hidden_in_form: false, ejemplos: "croquetas, juguetes, camas, collares, accesorios" },
  { id: "bebes", name: "Bebés y Niños", slug: "bebes", icon: "Baby", type: "producto", hidden_in_form: false, ejemplos: "carriolas, ropa de bebé, pañales, cunas, juguetes" },
  { id: "vehiculos", name: "Vehículos", slug: "vehiculos", icon: "Car", type: "producto", hidden_in_form: false, ejemplos: "autos, motos, refacciones, llantas, accesorios" },
  { id: "autopartes-accesorios", name: "Autopartes y Accesorios", slug: "autopartes-accesorios", icon: "Cog", type: "producto", hidden_in_form: true, ejemplos: "refacciones, llantas, baterías, filtros, accesorios para autos y motos" },
  { id: "libros", name: "Libros", slug: "libros", icon: "BookOpen", type: "producto", hidden_in_form: false, ejemplos: "libros, cuadernos, plumas, mochilas, material escolar" },
  { id: "papeleria", name: "Papelería", slug: "papeleria", icon: "NotebookPen", type: "producto", hidden_in_form: true, ejemplos: "cuadernos, plumas, mochilas, útiles escolares, artículos de oficina" },
  { id: "juguetes", name: "Juguetes y Juegos", slug: "juguetes", icon: "Gamepad2", type: "producto", hidden_in_form: false, ejemplos: "juguetes, juegos de mesa, peluches, figuras, videojuegos" },
  { id: "arte", name: "Arte y Manualidades", slug: "arte", icon: "Palette", type: "producto", hidden_in_form: false, ejemplos: "cuadros, artesanías, resina, material para manualidades" },
  { id: "instrumentos-musicales", name: "Instrumentos Musicales", slug: "instrumentos-musicales", icon: "Music2", type: "producto", hidden_in_form: true, ejemplos: "guitarras, teclados, baterías musicales, instrumentos de viento, accesorios" },
  { id: "coleccionables", name: "Coleccionables", slug: "coleccionables", icon: "Coins", type: "producto", hidden_in_form: true, ejemplos: "monedas, sellos, cartas coleccionables, antigüedades, piezas de colección" },
  { id: "flores", name: "Flores", slug: "flores", icon: "Flower2", type: "producto", hidden_in_form: true, ejemplos: "florerías, floristerías, ramos, bouquets, arreglos florales" },
  { id: "regalos", name: "Regalos y Detalles", slug: "regalos", icon: "Gift", type: "producto", hidden_in_form: false, ejemplos: "arreglos, globos, canastas, souvenirs, detalles personalizados" },
  { id: "empaques-desechables", name: "Empaques y Desechables", slug: "empaques-desechables", icon: "Package", type: "producto", hidden_in_form: true, ejemplos: "cajas, envases, vasos, bolsas, empaques al menudeo" },
  // Servicios (26) — incluye las cuatro de 20261228000100 tal como están en producción.
  { id: "servicios-hogar", name: "Servicios del Hogar", slug: "servicios-hogar", icon: "Wrench", type: "servicio", hidden_in_form: false, ejemplos: "plomería, electricidad, limpieza, pintura, jardinería" },
  { id: "servicios-limpieza", name: "Servicios de Limpieza", slug: "servicios-limpieza", icon: "SprayCan", type: "servicio", hidden_in_form: true, ejemplos: "limpieza de casas, oficinas, alfombras, limpieza profunda" },
  { id: "jardineria-paisajismo", name: "Jardinería y Paisajismo", slug: "jardineria-paisajismo", icon: "Shovel", type: "servicio", hidden_in_form: true, ejemplos: "jardineros, poda, mantenimiento de jardines, diseño de áreas verdes" },
  { id: "construccion-remodelacion", name: "Construcción y Remodelación", slug: "construccion-remodelacion", icon: "HardHat", type: "servicio", hidden_in_form: true, ejemplos: "albañilería, obra, pisos, carpintería, impermeabilización, remodelaciones" },
  { id: "lavanderia-tintoreria", name: "Lavandería y Tintorería", slug: "lavanderia-tintoreria", icon: "WashingMachine", type: "servicio", hidden_in_form: true, ejemplos: "lavandería, planchado, tintorería, lavado de prendas" },
  { id: "costura-confeccion", name: "Costura y Confección", slug: "costura-confeccion", icon: "Scissors", type: "servicio", hidden_in_form: true, ejemplos: "sastrería, modistas, ajustes de ropa, confección a medida" },
  { id: "servicios-belleza", name: "Belleza y Cuidado Personal", slug: "servicios-belleza", icon: "Scissors", type: "servicio", hidden_in_form: false, ejemplos: "corte de cabello, barbería, uñas, maquillaje, tatuajes" },
  { id: "servicios-automotriz", name: "Servicio Automotriz", slug: "servicios-automotriz", icon: "CarFront", type: "servicio", hidden_in_form: false, ejemplos: "mecánica, hojalatería, lavado de autos, afinación, frenos" },
  { id: "servicios-mascotas", name: "Servicios para Mascotas", slug: "servicios-mascotas", icon: "Dog", type: "servicio", hidden_in_form: false, ejemplos: "paseo de perros, estética canina, veterinaria, adiestramiento" },
  { id: "profesionistas", name: "Profesionistas", slug: "profesionistas", icon: "Scale", type: "servicio", hidden_in_form: false, ejemplos: "contadores, abogados, arquitectos, traductores, asesores" },
  { id: "educacion", name: "Educación y Clases", slug: "educacion", icon: "GraduationCap", type: "servicio", hidden_in_form: false, ejemplos: "clases particulares, regularización, idiomas, música, tutorías" },
  { id: "deportes-aventura", name: "Deportes y Aventura", slug: "deportes-aventura", icon: "Mountain", type: "servicio", hidden_in_form: false, ejemplos: "entrenamiento deportivo, senderismo, escalada, ciclismo, tours, campamentos" },
  { id: "eventos", name: "Eventos", slug: "eventos", icon: "PartyPopper", type: "servicio", hidden_in_form: false, ejemplos: "banquetes, DJ, mobiliario, salones, meseros" },
  { id: "servicios-eventos", name: "Servicios para Eventos", slug: "servicios-eventos", icon: "CalendarCheck", type: "servicio", hidden_in_form: true, ejemplos: "banquetes, DJ, decoración, mobiliario, salones, meseros, coordinación de eventos" },
  { id: "entretenimiento", name: "Entretenimiento", slug: "entretenimiento", icon: "Ticket", type: "servicio", hidden_in_form: false, ejemplos: "shows, música en vivo, animación, botargas, karaoke, cine, experiencias recreativas" },
  { id: "transporte", name: "Transporte y Mudanzas", slug: "transporte", icon: "Truck", type: "servicio", hidden_in_form: false, ejemplos: "mudanzas, fletes, paquetería, viajes, grúas" },
  { id: "paqueteria-mensajeria", name: "Paquetería y Mensajería", slug: "paqueteria-mensajeria", icon: "PackageCheck", type: "servicio", hidden_in_form: true, ejemplos: "paquetes, envíos, mensajería, reparto local, documentos" },
  { id: "diseno-tech", name: "Diseño y Tecnología", slug: "diseno-tech", icon: "Code", type: "servicio", hidden_in_form: false, ejemplos: "páginas web, logotipos, redes sociales, reparación de equipos" },
  { id: "reparacion-tecnologia", name: "Reparación de Tecnología", slug: "reparacion-tecnologia", icon: "MonitorCog", type: "servicio", hidden_in_form: true, ejemplos: "reparación de celulares, computadoras, consolas, electrónica" },
  { id: "marketing-publicidad", name: "Marketing y Publicidad", slug: "marketing-publicidad", icon: "Megaphone", type: "servicio", hidden_in_form: true, ejemplos: "campañas, gestión de redes sociales, estrategia comercial, promoción" },
  { id: "impresion-rotulacion", name: "Impresión y Rotulación", slug: "impresion-rotulacion", icon: "Printer", type: "servicio", hidden_in_form: true, ejemplos: "imprentas, copias, lonas, rotulación, tarjetas, serigrafía" },
  { id: "salud-terapias", name: "Salud y Terapias", slug: "salud-terapias", icon: "Stethoscope", type: "servicio", hidden_in_form: false, ejemplos: "masajes, fisioterapia, nutrición, psicología, dentista" },
  { id: "cuidado-personas", name: "Cuidado de Personas", slug: "cuidado-personas", icon: "HandHeart", type: "servicio", hidden_in_form: true, ejemplos: "cuidado infantil, acompañamiento de adultos mayores, asistencia cotidiana no clínica" },
  { id: "fotografia", name: "Fotografía y Video", slug: "fotografia", icon: "Camera", type: "servicio", hidden_in_form: false, ejemplos: "sesiones, bodas, XV años, video, edición" },
  { id: "inmuebles", name: "Inmuebles", slug: "inmuebles", icon: "Building", type: "servicio", hidden_in_form: false, ejemplos: "venta y renta de casas, departamentos, cuartos, locales, terrenos, oficinas" },
  { id: "turismo-hospedaje", name: "Turismo y Hospedaje", slug: "turismo-hospedaje", icon: "Hotel", type: "servicio", hidden_in_form: true, ejemplos: "hoteles, alojamiento de corta estancia, agencias de viajes, guías turísticos" },
  // Mayoreo (1 principal + 10 hijas ocultas)
  { id: "proveedores-mayoreo", name: "Proveedores y Mayoreo", slug: "proveedores-mayoreo", icon: "Warehouse", type: "producto", hidden_in_form: false, ejemplos: "venta al mayoreo, medio mayoreo, insumos a granel" },
  // Subcategorias de Proveedores y Mayoreo (parent_id = proveedores-mayoreo en DB).
  // Existen en la tabla `categories` desde la migration 20260411000005 pero no se
  // ofrecen en el form de alta (hidden_in_form: true). Se incluyen aqui para que
  // el zod enum las acepte cuando lleguen por rutas alternativas (admin, RPC,
  // futuro flujo de mayoreo) sin que el server las rechace por desconocidas.
  { id: "alimentos-mayoreo", name: "Alimentos al mayoreo", slug: "alimentos-mayoreo", icon: "UtensilsCrossed", type: "producto", hidden_in_form: true, ejemplos: "abarrotes, granos, botanas por caja" },
  { id: "ropa-mayoreo", name: "Ropa y Textiles al mayoreo", slug: "ropa-mayoreo", icon: "Shirt", type: "producto", hidden_in_form: true, ejemplos: "playeras por docena, telas, uniformes" },
  { id: "tecnologia-mayoreo", name: "Tecnología al mayoreo", slug: "tecnologia-mayoreo", icon: "Smartphone", type: "producto", hidden_in_form: true, ejemplos: "accesorios por lote, refacciones" },
  { id: "materiales-construccion", name: "Materiales de Construcción al Mayoreo", slug: "materiales-construccion", icon: "Hammer", type: "producto", hidden_in_form: true, ejemplos: "cemento, varilla, blocks, pintura al mayoreo" },
  { id: "limpieza-mayoreo", name: "Limpieza al mayoreo", slug: "limpieza-mayoreo", icon: "Sparkles", type: "producto", hidden_in_form: true, ejemplos: "cloro, jabón, desechables" },
  { id: "papeleria-mayoreo", name: "Papelería al mayoreo", slug: "papeleria-mayoreo", icon: "BookOpen", type: "producto", hidden_in_form: true, ejemplos: "cuadernos por caja, hojas, plumas" },
  { id: "cosmeticos-mayoreo", name: "Cosméticos al mayoreo", slug: "cosmeticos-mayoreo", icon: "Palette", type: "producto", hidden_in_form: true, ejemplos: "maquillaje por lote, cremas, esmaltes" },
  { id: "insumos-restaurantes", name: "Insumos para restaurantes", slug: "insumos-restaurantes", icon: "UtensilsCrossed", type: "producto", hidden_in_form: true, ejemplos: "desechables, servilletas, aceite, especias" },
  { id: "materias-primas", name: "Materias primas", slug: "materias-primas", icon: "Package", type: "producto", hidden_in_form: true, ejemplos: "harinas, azúcar, resinas, pigmentos" },
  { id: "otros-mayoreo", name: "Otros mayoreo", slug: "otros-mayoreo", icon: "MoreHorizontal", type: "producto", hidden_in_form: true, ejemplos: "lo que no encaja en las anteriores" },
  // Otros (3)
  { id: "empleos", name: "Empleos", slug: "empleos", icon: "Briefcase", type: "otro", hidden_in_form: false, ejemplos: "vacantes, se solicita, trabajo por horas" },
  // Conserva type 'otro' para validar ediciones de servicios históricos que usaban ese slug.
  { id: "otros", name: "Otros Productos", slug: "otros", icon: "MoreHorizontal", type: "otro", hidden_in_form: false, ejemplos: "lo que no encaja en ninguna otra" },
  { id: "otros-servicios", name: "Otros Servicios", slug: "otros-servicios", icon: "MoreHorizontal", type: "servicio", hidden_in_form: true, ejemplos: "servicios que no encajan en ninguna otra categoría" },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]["id"];
export type CategorySlug = (typeof CATEGORIES)[number]["slug"];

/**
 * Lo que la gente escribe y no está en el nombre ni en los ejemplos que se ven. Solo sirve
 * para buscar.
 */
const TAMBIEN: Partial<Record<CategorySlug, string>> = {
  comida: "tamales, cemitas, tacos, quesadillas, chalupas, molotes, pizzas, hamburguesas, mole, salsas, carnes, pollo, pescado, quesos, verduras, frutas, huevos, tortillas, pan, aguas, refrescos, miel, botanas, semillas, abarrotes, despensas, desayunos",
  postres: "pan de dulce, brownies, galletas, donas, cupcakes, helados, nieves, paletas, flanes, roscas, repostería, mesas de dulces",
  abarrotes: "abarrotes, despensas, frutas, verduras, huevos, miel, semillas, frijol, arroz, leche, aceite de cocina, latas, cereales, especias",
  ropa: "zapatos, sandalias, botas, pantalones, sudaderas, chamarras, suéteres, blusas, faldas, trajes típicos, uniformes, disfraces, gorras, cinturones, lentes, lencería, pijamas, calcetines, ropa usada",
  calzado: "zapatos, sandalias, botas, tenis, tacones, pantuflas, calzado deportivo",
  joyeria: "relojes, collares, cadenas, dijes, oro",
  tecnologia: "teléfonos, fundas, micas, cargadores, computadoras, tabletas, pantallas, televisiones, teles, bocinas, cámaras, impresoras, videojuegos",
  "videojuegos-consolas": "videojuegos, consolas, playstation, xbox, nintendo, switch, gamer, controles",
  hogar: "flores, velas, lámparas, cobijas, colchas, sábanas, almohadas, toallas, tapetes, trastes, loza, vajillas, ollas, talavera, árboles",
  muebles: "salas, comedores, camas, colchones, libreros, escritorios, roperos, cocinas integrales",
  electrodomesticos: "estufas, hornos, ventiladores, aspiradoras, planchas, batidoras, cafeteras, calentadores",
  herramientas: "pinzas, martillos, desarmadores, compresores, soldadoras, podadoras, ferretería",
  "materiales-construccion-menudeo": "cemento, arena, grava, varilla, block, tabique, loseta, pintura, impermeabilizante, madera",
  "productos-limpieza": "cloro, jabón, detergente, suavizante, escobas, trapeadores, cubetas, desinfectante",
  belleza: "esmaltes, labiales, pestañas, shampoo, jabones, cosméticos, extensiones, pelucas, uñas acrílicas",
  salud: "medicinas, proteínas, hierbas, aceites esenciales, sillas de ruedas",
  deportes: "patinetas, guantes, casas de campaña, aparatos de gimnasio",
  "bicicletas-movilidad": "bicicletas, bicis, scooters, patín eléctrico, e-bike, cascos, refacciones de bicicleta",
  mascotas: "perros, gatos, alimento, correas, jaulas, peceras",
  bebes: "ropa de niño, biberones, andaderas, sillas para auto",
  vehiculos: "coches, carros, camionetas, motocicletas, cascos, rines, baterías",
  "autopartes-accesorios": "refacciones, llantas, baterías, rines, cascos de moto, frenos, aceites para auto, filtros, autopartes",
  libros: "útiles escolares, libretas, novelas, revistas, lápices",
  papeleria: "útiles escolares, libretas, lápices, cuadernos, plumas, mochilas, material escolar, hojas, colores, oficina",
  juguetes: "muñecas, rompecabezas, carritos",
  arte: "pinturas, bordados, tejidos, barro, talavera, velas, instrumentos musicales, guitarras",
  "instrumentos-musicales": "instrumentos musicales, guitarras, bajos, teclados, pianos, baterías, ukelele, violín",
  coleccionables: "figuras de colección, cartas pokemon, monedas, billetes, sellos, antigüedades, vintage",
  flores: "flor, flores, florería, floristería, florista, ramos, bouquets, arreglos florales, rosas, girasoles, tulipanes",
  regalos: "flores, ramos, arreglos florales, tazas, sublimación, piñatas, recuerdos, invitaciones, llaveros",
  "empaques-desechables": "cajas, bolsas, vasos, platos desechables, envases, contenedores, unicel, empaques",
  "servicios-hogar": "plomeros, fontaneros, electricistas, albañiles, albañilería, pintores, carpinteros, carpintería, herreros, herrería, jardineros, cerrajeros, impermeabilización, fumigación, remodelación, tapicería, limpieza de casas, lavandería, costura, costureras, sastres, reparación de lavadoras, reparación de refrigeradores, aire acondicionado, niñeras, cuidado de niños, cocineras",
  "servicios-limpieza": "limpieza de casas, limpieza de oficinas, lavado de salas, lavado de alfombras, aseo, limpieza profunda",
  "jardineria-paisajismo": "jardineros, jardinería, poda, pasto, áreas verdes, paisajismo",
  "construccion-remodelacion": "albañiles, albañilería, carpinteros, carpintería, herreros, herrería, impermeabilización, remodelación, obra, yeso, tabla roca",
  "lavanderia-tintoreria": "lavandería, tintorería, planchado, lavado de ropa, lavado en seco",
  "costura-confeccion": "costura, costureras, sastres, sastrería, modistas, dobladillos, ajustes de ropa, confección",
  "servicios-belleza": "barberos, barberías, peluqueros, peluqueras, peluquerías, estilistas, estéticas, salón de belleza, corte de pelo, peinados, trenzas, tintes, alaciados, uñas acrílicas, manicure, pedicure, pestañas, cejas, depilación, faciales, maquillistas, cosmetólogas, perforaciones, spa",
  "servicios-automotriz": "mecánicos, hojalatería y pintura, autoeléctrico, cambio de aceite, alineación, balanceo, suspensión, clutch, vulcanizadora, llantera, polarizado, reparación de coches, reparación de carros, reparación de camionetas, reparación de motos",
  "servicios-mascotas": "paseadores de perros, baño de perros, peluquería canina, cuidado de mascotas, entrenadores caninos, veterinarios, gatos",
  profesionistas: "contadoras, abogadas, arquitectas, traductoras, asesoras, contabilidad, contaduría, impuestos, declaraciones, facturación, asesoría fiscal, asesoría legal, trámites, gestoría, gestores, seguros, notarios, ingenieros, peritos, consultores, planos, avalúos",
  educacion: "clases de inglés, clases de baile, clases de guitarra, clases de natación, clases de manejo, tareas, asesorías, cursos, taller, talleres, maestros, matemáticas",
  "deportes-aventura": "entrenadores personales, gimnasios, yoga, zumba, natación, futbol, excursiones",
  eventos: "salón, bodas, bautizos, renta de sillas, renta de mesas, inflables, brincolines, carpas, lonas, sonido, luces, taquizas, decoración con globos, invitaciones, fiestas, antro, antros, pedas, conciertos, festivales, bazares, eventos universitarios",
  "servicios-eventos": "salón, salón de eventos, bodas, bautizos, renta de sillas, renta de mesas, inflables, brincolines, carpas, sonido, luces, taquizas, decoración con globos, invitaciones, organizador de eventos, decoración floral",
  entretenimiento: "payasos, magos, mariachis, grupos musicales, cuentacuentos",
  transporte: "choferes, taxis, acarreos, mensajería, envíos, traslados",
  "paqueteria-mensajeria": "paquetería, mensajería, envíos, reparto local, mandados, moto envíos",
  "diseno-tech": "diseño gráfico, diseñadores, reparación de celulares, reparación de computadoras, programación, impresiones, lonas, tarjetas de presentación, publicidad",
  "reparacion-tecnologia": "reparación de celulares, reparación de computadoras, reparación de laptops, reparación de consolas, soporte técnico, pantallas rotas",
  "marketing-publicidad": "publicidad, marketing, redes sociales, community manager, campañas, promoción, pautas",
  "impresion-rotulacion": "impresiones, imprentas, lonas, tarjetas de presentación, serigrafía, copias, vinil, rotulación, bordado industrial",
  "salud-terapias": "psicólogos, nutriólogos, médicos, doctores, enfermeras, cuidado de adultos mayores, acupuntura, spa",
  "cuidado-personas": "niñeras, cuidado de niños, cuidado de adultos mayores, acompañantes, asistencia domiciliaria",
  fotografia: "fotógrafos, camarógrafos, drones, retratos",
  inmuebles: "casas en venta, departamentos en renta, locales comerciales, bodegas, habitaciones, hospedaje, traspasos",
  "turismo-hospedaje": "hospedaje, hoteles, cabañas, airbnb, tours, agencia de viajes, guías turísticos",
  empleos: "empleos, busco trabajo, contratación",
  otros: "otros productos, producto diverso",
  "otros-servicios": "otros servicios, servicio diverso",
};

/** «Vendo clases de música» es «clases» y «música»: lo demás no dice qué se vende. */
const SIN_PISTA = new Set(["a", "al", "con", "de", "del", "el", "en", "la", "las", "los", "para", "por", "se", "servicio", "un", "una", "vende", "vendo", "venta", "y"]);

/** Sin acentos, mayúsculas ni signos, que en el teléfono casi nadie pone, y en singular. */
function enSingular(texto: string): string[] {
  return slugify(texto).split("-").filter(Boolean).map((palabra) => (palabra.length > 3 ? palabra.replace(/s$/, "") : palabra));
}

/**
 * Las categorías del formulario donde va lo escrito: quien vende no busca el nombre del
 * cajón, busca su producto. Primero las que tienen todas las palabras enteras; si no hay, las
 * que las tienen empezadas, porque se busca mientras se escribe; y si no, las que tienen
 * alguna. Sin nada escrito, todas.
 */
export function buscarCategorias(texto: string) {
  const visibles = CATEGORIES.filter((c) => !c.hidden_in_form);
  if (!texto.trim()) return visibles;
  const escritas = enSingular(texto);
  if (escritas.length === 0) return [];
  const conPista = escritas.filter((palabra) => !SIN_PISTA.has(palabra));
  const buscadas = conPista.length > 0 ? conPista : escritas;
  const conDonde = visibles.map((categoria) => ({
    categoria,
    donde: `-${enSingular(`${categoria.name} ${categoria.ejemplos} ${TAMBIEN[categoria.slug] ?? ""}`).join("-")}-`,
  }));
  const quienes = (cumple: (donde: string) => boolean) =>
    conDonde.filter(({ donde }) => cumple(donde)).map(({ categoria }) => categoria);
  const enteras = quienes((donde) => buscadas.every((palabra) => donde.includes(`-${palabra}-`)));
  if (enteras.length > 0) return enteras;
  const empezadas = quienes((donde) => buscadas.every((palabra) => donde.includes(`-${palabra}`)));
  if (empezadas.length > 0) return empezadas;
  return quienes((donde) => buscadas.some((palabra) => palabra.length > 2 && donde.includes(`-${palabra}`)));
}
