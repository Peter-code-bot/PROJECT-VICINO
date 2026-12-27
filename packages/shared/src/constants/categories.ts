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
  { id: "abarrotes", name: "Abarrotes y Despensa", slug: "abarrotes", icon: "ShoppingBasket", type: "producto", hidden_in_form: false, ejemplos: "despensa, frutas, verduras, ingredientes, conservas, víveres" },
  { id: "ropa", name: "Ropa y Accesorios", slug: "ropa", icon: "Shirt", type: "producto", hidden_in_form: false, ejemplos: "playeras, vestidos, bolsas, cinturones, gorras, ropa de segunda mano" },
  { id: "calzado", name: "Calzado", slug: "calzado", icon: "Footprints", type: "producto", hidden_in_form: false, ejemplos: "zapatos, tenis, botas, sandalias, plantillas" },
  { id: "joyeria", name: "Joyería", slug: "joyeria", icon: "Gem", type: "producto", hidden_in_form: false, ejemplos: "aretes, pulseras, anillos, plata, bisutería" },
  { id: "tecnologia", name: "Tecnología", slug: "tecnologia", icon: "Smartphone", type: "producto", hidden_in_form: false, ejemplos: "celulares, laptops, audífonos, tablets, electrónica, accesorios" },
  { id: "videojuegos-consolas", name: "Videojuegos y Consolas", slug: "videojuegos-consolas", icon: "Gamepad2", type: "producto", hidden_in_form: false, ejemplos: "consolas, videojuegos, controles, accesorios gamer" },
  { id: "hogar", name: "Hogar y Jardín", slug: "hogar", icon: "Home", type: "producto", hidden_in_form: false, ejemplos: "decoración, plantas, macetas, cortinas, blancos" },
  { id: "muebles", name: "Muebles", slug: "muebles", icon: "Armchair", type: "producto", hidden_in_form: false, ejemplos: "sillas, mesas, sillones, closets, muebles a medida" },
  { id: "electrodomesticos", name: "Electrodomésticos", slug: "electrodomesticos", icon: "Refrigerator", type: "producto", hidden_in_form: false, ejemplos: "licuadoras, microondas, refrigeradores, lavadoras" },
  { id: "herramientas", name: "Ferretería y Herramientas", slug: "herramientas", icon: "Hammer", type: "producto", hidden_in_form: false, ejemplos: "taladros, llaves, escaleras, tornillería, cerraduras, fijaciones" },
  { id: "materiales-construccion-menudeo", name: "Materiales de Construcción", slug: "materiales-construccion-menudeo", icon: "BrickWall", type: "producto", hidden_in_form: false, ejemplos: "cemento, varilla, madera, pisos, bloques, pintura y acabados al menudeo" },
  { id: "productos-limpieza", name: "Productos de Limpieza", slug: "productos-limpieza", icon: "SprayCan", type: "producto", hidden_in_form: false, ejemplos: "detergentes, limpiadores, escobas, desinfectantes, suministros de aseo" },
  { id: "belleza", name: "Belleza", slug: "belleza", icon: "Sparkles", type: "producto", hidden_in_form: false, ejemplos: "maquillaje, cremas, perfumes, esmaltes, uñas, cuidado del cabello" },
  { id: "salud", name: "Salud y Bienestar", slug: "salud", icon: "HeartPulse", type: "producto", hidden_in_form: false, ejemplos: "suplementos, vitaminas, productos naturistas, ortopedia" },
  { id: "deportes", name: "Artículos Deportivos", slug: "deportes", icon: "Dumbbell", type: "producto", hidden_in_form: false, ejemplos: "pesas, balones, raquetas, ropa deportiva, equipo deportivo" },
  { id: "bicicletas-movilidad", name: "Bicicletas y Movilidad Personal", slug: "bicicletas-movilidad", icon: "Bike", type: "producto", hidden_in_form: false, ejemplos: "bicicletas, scooters, e-bikes, cascos, refacciones de bicicletas" },
  { id: "mascotas", name: "Mascotas", slug: "mascotas", icon: "PawPrint", type: "producto", hidden_in_form: false, ejemplos: "croquetas, juguetes, camas, collares, accesorios" },
  { id: "bebes", name: "Bebés y Niños", slug: "bebes", icon: "Baby", type: "producto", hidden_in_form: false, ejemplos: "carriolas, ropa de bebé, pañales, cunas, juguetes" },
  { id: "vehiculos", name: "Vehículos", slug: "vehiculos", icon: "Car", type: "producto", hidden_in_form: false, ejemplos: "autos, motos, camionetas, vehículos completos" },
  { id: "autopartes-accesorios", name: "Autopartes y Accesorios", slug: "autopartes-accesorios", icon: "Cog", type: "producto", hidden_in_form: false, ejemplos: "refacciones, llantas, baterías, filtros, accesorios para autos y motos" },
  { id: "libros", name: "Libros", slug: "libros", icon: "BookOpen", type: "producto", hidden_in_form: false, ejemplos: "libros, novelas, textos escolares, revistas, cómics" },
  { id: "papeleria", name: "Papelería", slug: "papeleria", icon: "NotebookPen", type: "producto", hidden_in_form: false, ejemplos: "cuadernos, plumas, mochilas, útiles escolares, artículos de oficina" },
  { id: "juguetes", name: "Juguetes y Juegos", slug: "juguetes", icon: "Gamepad2", type: "producto", hidden_in_form: false, ejemplos: "juguetes, juegos de mesa, peluches, figuras, videojuegos" },
  { id: "arte", name: "Arte y Manualidades", slug: "arte", icon: "Palette", type: "producto", hidden_in_form: false, ejemplos: "cuadros, artesanías, resina, material para manualidades" },
  { id: "instrumentos-musicales", name: "Instrumentos Musicales", slug: "instrumentos-musicales", icon: "Music2", type: "producto", hidden_in_form: false, ejemplos: "guitarras, teclados, baterías musicales, instrumentos de viento, accesorios" },
  { id: "coleccionables", name: "Coleccionables", slug: "coleccionables", icon: "Coins", type: "producto", hidden_in_form: false, ejemplos: "monedas, sellos, cartas coleccionables, antigüedades, piezas de colección" },
  { id: "flores", name: "Flores", slug: "flores", icon: "Flower2", type: "producto", hidden_in_form: false, ejemplos: "florerías, floristerías, ramos, bouquets, arreglos florales" },
  { id: "regalos", name: "Regalos y Detalles", slug: "regalos", icon: "Gift", type: "producto", hidden_in_form: false, ejemplos: "globos, canastas, souvenirs, detalles personalizados, cajas de regalo" },
  { id: "empaques-desechables", name: "Empaques y Desechables", slug: "empaques-desechables", icon: "Package", type: "producto", hidden_in_form: false, ejemplos: "cajas, envases, vasos, bolsas, empaques al menudeo" },
  // Servicios (26) — incluye las cuatro de 20261228000100 tal como están en producción.
  { id: "servicios-hogar", name: "Servicios del Hogar", slug: "servicios-hogar", icon: "Wrench", type: "servicio", hidden_in_form: false, ejemplos: "plomería, electricidad, pintura, cerrajería, mantenimiento e instalaciones" },
  { id: "servicios-limpieza", name: "Servicios de Limpieza", slug: "servicios-limpieza", icon: "SprayCan", type: "servicio", hidden_in_form: false, ejemplos: "limpieza de casas, oficinas, alfombras, limpieza profunda" },
  { id: "jardineria-paisajismo", name: "Jardinería y Paisajismo", slug: "jardineria-paisajismo", icon: "Shovel", type: "servicio", hidden_in_form: false, ejemplos: "jardineros, poda, mantenimiento de jardines, diseño de áreas verdes" },
  { id: "construccion-remodelacion", name: "Construcción y Remodelación", slug: "construccion-remodelacion", icon: "HardHat", type: "servicio", hidden_in_form: false, ejemplos: "albañilería, obra, pisos, carpintería, impermeabilización, remodelaciones" },
  { id: "lavanderia-tintoreria", name: "Lavandería y Tintorería", slug: "lavanderia-tintoreria", icon: "WashingMachine", type: "servicio", hidden_in_form: false, ejemplos: "lavandería, planchado, tintorería, lavado de prendas" },
  { id: "costura-confeccion", name: "Costura y Confección", slug: "costura-confeccion", icon: "Scissors", type: "servicio", hidden_in_form: false, ejemplos: "sastrería, modistas, ajustes de ropa, confección a medida" },
  { id: "servicios-belleza", name: "Belleza y Cuidado Personal", slug: "servicios-belleza", icon: "Scissors", type: "servicio", hidden_in_form: false, ejemplos: "corte de cabello, barbería, uñas, maquillaje, tatuajes" },
  { id: "servicios-automotriz", name: "Servicio Automotriz", slug: "servicios-automotriz", icon: "CarFront", type: "servicio", hidden_in_form: false, ejemplos: "mecánica, hojalatería, lavado de autos, afinación, frenos" },
  { id: "servicios-mascotas", name: "Servicios para Mascotas", slug: "servicios-mascotas", icon: "Dog", type: "servicio", hidden_in_form: false, ejemplos: "paseo de perros, estética canina, veterinaria, adiestramiento" },
  { id: "profesionistas", name: "Profesionistas", slug: "profesionistas", icon: "Scale", type: "servicio", hidden_in_form: false, ejemplos: "contadores, abogados, arquitectos, traductores, asesores" },
  { id: "educacion", name: "Educación y Clases", slug: "educacion", icon: "GraduationCap", type: "servicio", hidden_in_form: false, ejemplos: "clases particulares, regularización, idiomas, música, tutorías" },
  { id: "deportes-aventura", name: "Deportes y Aventura", slug: "deportes-aventura", icon: "Mountain", type: "servicio", hidden_in_form: false, ejemplos: "entrenamiento deportivo, senderismo, escalada, ciclismo, campamentos" },
  { id: "eventos", name: "Eventos", slug: "eventos", icon: "PartyPopper", type: "servicio", hidden_in_form: false, ejemplos: "fiestas, antros, conciertos, festivales, bazares, eventos universitarios" },
  { id: "servicios-eventos", name: "Servicios para Eventos", slug: "servicios-eventos", icon: "CalendarCheck", type: "servicio", hidden_in_form: false, ejemplos: "banquetes, DJ, decoración, mobiliario, salones, meseros, coordinación de eventos" },
  { id: "entretenimiento", name: "Entretenimiento", slug: "entretenimiento", icon: "Ticket", type: "servicio", hidden_in_form: false, ejemplos: "shows, música en vivo, animación, botargas, karaoke, cine, experiencias recreativas" },
  { id: "transporte", name: "Transporte y Mudanzas", slug: "transporte", icon: "Truck", type: "servicio", hidden_in_form: false, ejemplos: "mudanzas, fletes, traslado de personas, cargas completas, grúas" },
  { id: "paqueteria-mensajeria", name: "Paquetería y Mensajería", slug: "paqueteria-mensajeria", icon: "PackageCheck", type: "servicio", hidden_in_form: false, ejemplos: "paquetes, envíos, mensajería, reparto local, documentos" },
  { id: "diseno-tech", name: "Diseño y Tecnología", slug: "diseno-tech", icon: "Code", type: "servicio", hidden_in_form: false, ejemplos: "diseño gráfico, páginas web, logotipos, desarrollo de software" },
  { id: "reparacion-tecnologia", name: "Reparación de Tecnología", slug: "reparacion-tecnologia", icon: "MonitorCog", type: "servicio", hidden_in_form: false, ejemplos: "reparación de celulares, computadoras, consolas, electrónica" },
  { id: "marketing-publicidad", name: "Marketing y Publicidad", slug: "marketing-publicidad", icon: "Megaphone", type: "servicio", hidden_in_form: false, ejemplos: "campañas, gestión de redes sociales, estrategia comercial, promoción" },
  { id: "impresion-rotulacion", name: "Impresión y Rotulación", slug: "impresion-rotulacion", icon: "Printer", type: "servicio", hidden_in_form: false, ejemplos: "imprentas, copias, lonas, rotulación, tarjetas, serigrafía" },
  { id: "salud-terapias", name: "Salud y Terapias", slug: "salud-terapias", icon: "Stethoscope", type: "servicio", hidden_in_form: false, ejemplos: "masajes, fisioterapia, nutrición, psicología, dentista" },
  { id: "cuidado-personas", name: "Cuidado de Personas", slug: "cuidado-personas", icon: "HandHeart", type: "servicio", hidden_in_form: true, ejemplos: "cuidado infantil, acompañamiento de adultos mayores, asistencia cotidiana no clínica" },
  { id: "fotografia", name: "Fotografía y Video", slug: "fotografia", icon: "Camera", type: "servicio", hidden_in_form: false, ejemplos: "sesiones, bodas, XV años, video, edición" },
  { id: "inmuebles", name: "Inmuebles", slug: "inmuebles", icon: "Building", type: "servicio", hidden_in_form: false, ejemplos: "venta y renta de casas, departamentos, cuartos, locales, terrenos, oficinas" },
  { id: "turismo-hospedaje", name: "Turismo y Hospedaje", slug: "turismo-hospedaje", icon: "Hotel", type: "servicio", hidden_in_form: false, ejemplos: "hoteles, alojamiento de corta estancia, agencias de viajes, guías turísticos" },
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
  { id: "otros", name: "Otros Productos", slug: "otros", icon: "MoreHorizontal", type: "otro", hidden_in_form: false, ejemplos: "productos que no encajan en ninguna otra categoría" },
  { id: "otros-servicios", name: "Otros Servicios", slug: "otros-servicios", icon: "MoreHorizontal", type: "servicio", hidden_in_form: false, ejemplos: "servicios que no encajan en ninguna otra categoría" },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]["id"];
export type CategorySlug = (typeof CATEGORIES)[number]["slug"];

/**
 * Lo que la gente escribe y no está en el nombre ni en los ejemplos que se ven. Solo sirve
 * para buscar.
 */
const TAMBIEN: Partial<Record<CategorySlug, string>> = {
  comida: "tamales, cemitas, tacos, quesadillas, chalupas, molotes, pizzas, hamburguesas, mole, salsas, carnes, pollo, pescado, quesos, tortillas, pan, aguas, refrescos, chelas, cervezas, botanas, desayunos, antojos, garnachas",
  postres: "pan de dulce, brownies, galletas, donas, cupcakes, helados, nieves, paletas, flanes, roscas, repostería, mesas de dulces, pastel, dulces, chocolate, chocolates, pastelito, pastelería, trufas, macarons, cheesecake, carlota, crepas, churros, bombones, alfajores, mazapán, obleas",
  abarrotes: "abarrotes, despensas, frutas, verduras, huevos, miel, semillas, frijol, arroz, leche, aceite de cocina, latas, cereales, especias, tiendita, verdulería, frutería",
  ropa: "pantalones, sudaderas, chamarras, suéteres, blusas, faldas, trajes típicos, uniformes, disfraces, gorras, cinturones, lentes, lencería, pijamas, calcetines, ropa usada, ropa de paca, hoodies, jeans, mezclilla, camisa, camisas, abrigo, pants, leggings, shorts, bermudas, zara, shein, levis, champion, coach, michael kors, kors, tommy, hilfiger, calvin klein, bershka, stradivarius, ray-ban, rayban, oakley, cartera, billetera, bufanda, sombrero, chaleco, blazer, saco, traje, gabardina",
  calzado: "zapatos, sandalias, botas, tenis, tacones, pantuflas, calzado deportivo, chanclas, huaraches, sneakers, nike, adidas, jordan, converse, vans, puma, reebok, crocs, skechers, mocasines, new balance, dr martens, martens, timberland, fila, under armour, asics, birkenstock, charly, panam, flexi, steve madden, tachones, alpargatas",
  joyeria: "relojes, collares, cadenas, dijes, oro, accesorios de plata, anillos, casio, g-shock, gshock, citizen, seiko, fossil, pandora, swarovski, tous, esclava, argollas, semanario, chapa de oro",
  tecnologia: "teléfonos, cel, celular, celulares, celu, fundas, micas, cargadores, computadoras, compu, pc, laptops, tabletas, pantallas, televisiones, teles, tv, bocinas, cámaras, impresoras, audífonos, iphone, iphones, ipad, ipads, airpods, earpods, earbuds, macbook, imac, smartwatch, samsung, galaxy, xiaomi, redmi, motorola, huawei, oppo, pixel, android, lenovo, thinkpad, dell, asus, acer, chromebook, kindle, monitor, monitores, mouse, router, modem, wifi, ssd, usb, hdmi, powerbank, alexa, roku, chromecast, gopro, apple, watch, hp, lg, sony, jbl, bose, canon, nikon, epson, brother, logitech, razer, corsair, hyperx, garmin, dji, dron, drones, airtag, mac, surface, teclado, teclados, webcam, micrófono, proyector, procesador, ram, disco duro, bocina bluetooth, audífonos inalámbricos",
  "videojuegos-consolas": "videojuegos, consolas, playstation, ps4, ps5, xbox, nintendo, switch, gamer, controles, juegos, ps3, dualsense, dualshock, joycon, gameboy, wii, ps2, oled, steamdeck, joycons, mario, zelda, halo, fifa, minecraft, fortnite, control inalámbrico, silla gamer",
  hogar: "velas, veladoras, lámparas, cobijas, colchas, sábanas, almohadas, toallas, tapetes, trastes, loza, vajillas, ollas, talavera, árboles, macetas",
  muebles: "salas, comedores, camas, colchones, libreros, escritorios, roperos, cocinas integrales, burós, repisas",
  electrodomesticos: "estufas, hornos, ventiladores, aspiradoras, planchas, batidoras, cafeteras, calentadores, refri, refrigerador, micro, lavadora, airfryer, freidora, tostadora, sandwichera, waflera, exprimidor, minisplit, boiler, secadora, lavasecadora, mabe, whirlpool, oster, nespresso, samsung, lg, ninja, dolce gusto, krups, hamilton beach, t-fal, tfal, daewoo, hisense, koblenz, dyson, roomba, parrilla, horno de microondas, dispensador, purificador, calefactor",
  herramientas: "pinzas, martillos, desarmadores, compresores, soldadoras, podadoras, ferretería, tlapalería, taladros, dewalt, makita, milwaukee, truper, pretul, urrea, stanley, bosch, dremel, stihl, esmeriladora, esmeril, rotomartillo, caladora, sierra, lijadora, cautín, multímetro, brocas",
  "materiales-construccion-menudeo": "cemento, arena, grava, varilla, block, tabique, loseta, pintura, impermeabilizante, madera, tablaroca",
  "productos-limpieza": "cloro, jabón, detergente, suavizante, escobas, trapeadores, cubetas, desinfectante, fabuloso, jarciería",
  belleza: "esmaltes, labiales, pestañas, shampoo, jabones, cosméticos, extensiones, pelucas, uñas acrílicas, skincare, perfumes, dior, chanel, carolina herrera, versace, lancome, mac, sephora, maybelline, loreal, revlon, nyx, cerave, eucerin, neutrogena, natura, mary kay, gelish, manicura, pedicura, bloqueador, protector solar, serum, loción, fragancia",
  salud: "medicinas, proteínas, hierbas, aceites esenciales, sillas de ruedas, vitaminas, suplementos",
  deportes: "patinetas, guantes, casas de campaña, aparatos de gimnasio, mancuernas, equipo fitness",
  "bicicletas-movilidad": "bicicletas, bici, bicis, scooters, patín eléctrico, e-bike, cascos, refacciones de bicicleta, bicicleta eléctrica, trek, specialized, giant, benotto, mercurio, alubike, shimano, bmx, mtb, rodada, bicicleta de montaña, bicicleta de ruta, hoverboard",
  mascotas: "perros, gatos, alimento, correas, jaulas, peceras, croquetas, arena para gato, royal canin, purina, pedigree, whiskas, nupec, pro plan, nexgard, bravecto, rascador, transportadora, arenero, pechera",
  bebes: "ropa de niño, biberones, andaderas, sillas para auto, pañales, carriola, cuna, pampers, huggies, kleenbebé, evenflo, chicco, graco, avent, portabebé, periquera, esterilizador, tiraleches, corralito, mamelucos, pañalera",
  vehiculos: "coches, carros, autos, camionetas, motocicletas, motos, seminuevos, nissan, chevrolet, volkswagen, vw, toyota, honda, mazda, kia, hyundai, ford, suzuki, seat, renault, italika, yamaha, vento, bajaj, cuatrimoto, pickup, suv, sedan, versa, sentra, march, tsuru, frontier, kicks, jetta, virtus, tiguan, saveiro, vocho, aveo, spark, beat, onix, cavalier, silverado, chevy, civic, crv, corolla, hilux, yaris, rav4, tacoma, camry, mazda3, cx5, sportage, rio, forte, tucson, ibiza, ranger, lobo, mustang, swift, kwid, duster, ft150, dm200, pulsar, ktm",
  "autopartes-accesorios": "refacciones, refa, refas, llantas, baterías, rines, cascos de moto, frenos, aceites para auto, filtros, autopartes, acumuladores, michelin, pirelli, bridgestone, goodyear, continental, firestone, lth, gonher, ngk, amortiguadores, balatas, faros, calaveras, facia, salpicadera, parabrisas",
  libros: "novelas, revistas, libros usados, enciclopedias, cómics, manga",
  papeleria: "útiles escolares, libretas, lápices, cuadernos, plumas, mochilas, material escolar, hojas, colores, oficina, papelería, prismacolor, sharpie, bic, scribe, norma, pelikan, crayola, marcadores, plumones, calculadora, carpetas, folders, engrapadora, cartulina, acuarelas, pinceles",
  juguetes: "muñecas, rompecabezas, carritos, legos, juegos de mesa, barbie, hot wheels, hotwheels, nerf, playmobil, hasbro, mattel, fisher price, pista, figuras de acción, triciclo, monopoly, jenga",
  arte: "pinturas, bordados, tejidos, barro, talavera, velas, taller de pintura, artesanías",
  "instrumentos-musicales": "instrumentos musicales, guitarras, bajos, teclados, pianos, baterías, ukelele, violín, amplificadores, yamaha, fender, stratocaster, telecaster, squier, gibson, epiphone, ibanez, roland, korg, shure, marshall, saxofón, trompeta, flauta, acordeón, pedalera, cuerdas, baquetas, afinador",
  coleccionables: "figuras de colección, cartas pokemon, monedas, billetes, sellos, antigüedades, vintage, funkos, hot wheels, hotwheels, funko pop, marvel, star wars, yugioh, colección",
  flores: "flor, flores, florería, floristería, florista, ramos, bouquets, arreglos florales, rosas, girasoles, tulipanes, arreglo floral, ramo, bouquet, orquídeas, lirios, gerberas, claveles, margaritas, peonías, hortensias, alcatraces",
  regalos: "tazas, sublimación, piñatas, recuerdos, invitaciones, llaveros, regalos personalizados, peluches, globos",
  "empaques-desechables": "cajas, bolsas, vasos, platos desechables, envases, contenedores, unicel, empaques, desechables",
  "servicios-hogar": "plomeros, fontaneros, electricistas, pintores, cerrajeros, fumigación, tapicería, reparación de lavadoras, reparación de refrigeradores, aire acondicionado, niñeras, cuidado de niños, cocineras, chambitas",
  "servicios-limpieza": "limpieza de casas, limpieza de oficinas, lavado de salas, lavado de alfombras, aseo, limpieza profunda, limpieza de depas",
  "jardineria-paisajismo": "jardineros, jardinería, poda, pasto, áreas verdes, paisajismo",
  "construccion-remodelacion": "albañiles, albañilería, carpinteros, carpintería, herreros, herrería, impermeabilización, remodelación, obra, yeso, tabla roca, pladur",
  "lavanderia-tintoreria": "lavandería, tintorería, planchado, lavado de ropa, lavado en seco, tintoreria y lavanderia",
  "costura-confeccion": "costura, costureras, sastres, sastrería, modistas, dobladillos, ajustes de ropa, confección, arreglos de ropa",
  "servicios-belleza": "barber, barberos, barberías, peluqueros, peluqueras, peluquerías, estilistas, estéticas, salón de belleza, corte de pelo, peinados, trenzas, tintes, alaciados, uñas acrílicas, manicure, pedicure, pestañas, cejas, depilación, faciales, maquillistas, cosmetólogas, perforaciones, spa, gelish, acrigel, polygel, manicura, pedicura, microblading, keratina, balayage, decoloración, fade",
  "servicios-automotriz": "mecánicos, hojalatería y pintura, autolavado, car wash, autoeléctrico, cambio de aceite, alineación, balanceo, suspensión, clutch, vulcanizadora, llantera, polarizado, reparación de coches, reparación de carros, reparación de camionetas, reparación de motos",
  "servicios-mascotas": "paseadores de perros, baño de perros, peluquería canina, cuidado de mascotas, entrenadores caninos, veterinarios, gatos, estética canina",
  profesionistas: "contadoras, abogadas, arquitectas, traductoras, asesoras, contabilidad, contaduría, impuestos, declaraciones, facturación, asesoría fiscal, asesoría legal, trámites, gestoría, gestores, seguros, notarios, ingenieros, peritos, consultores, planos, avalúos",
  educacion: "clases de inglés, clases de baile, clases de guitarra, clases de natación, clases de manejo, tareas, asesorías, cursos, taller, talleres, maestros, profe, profesor, matemáticas, regularización, física, química, biología, cálculo, álgebra, francés, alemán, toefl, tutoría, primaria, secundaria, preparatoria, prepa, excel, español, historia, estadística, programación, conversación, clases en línea, examen de admisión, ceneval, exani, asesoría académica",
  "deportes-aventura": "entrenadores personales, gimnasios, gym, yoga, zumba, natación, futbol, excursiones, coach",
  eventos: "antro, antros, pedas, fiesta, fiestas, vida nocturna, rp, conciertos, festivales, ferias, bazares, congresos, networking, eventos universitarios, beneficencia, voluntariado, tocadas, party",
  "servicios-eventos": "salón, salón de eventos, bodas, bautizos, renta de sillas, renta de mesas, inflables, brincolines, carpas, sonido, luces, taquizas, decoración con globos, invitaciones, organizador de eventos, decoración floral, banquetes",
  entretenimiento: "payasos, magos, mariachis, grupos musicales, cuentacuentos, shows, animación, banda, karaoke",
  transporte: "choferes, taxis, acarreos, traslados, mudanzas, fletes, grúas, viajes privados",
  "paqueteria-mensajeria": "paquetería, mensajería, envíos, reparto local, mandados, mandaditos, moto envíos, entregas",
  "diseno-tech": "diseño gráfico, diseñadores, programación, páginas web, sitios web, logotipos, desarrollo de software, apps, landing",
  "reparacion-tecnologia": "reparación de celulares, reparación de cel, arreglo de celulares, reparación de computadoras, reparación de compus, reparación de laptops, reparación de consolas, soporte técnico, pantallas rotas, cambio de pantalla, formateo, microsoldadura, desbloqueo, windows, office, bios, drivers, antivirus, liberación, centro de carga, cambio de batería, cambio de display, mantenimiento de pc, mantenimiento de laptops, mantenimiento de computadoras, limpieza interna, pasta térmica, recuperación de datos, instalación de windows, instalación de programas",
  "marketing-publicidad": "publicidad, marketing, redes sociales, community manager, campañas, promoción, pautas, contenido",
  "impresion-rotulacion": "impresiones, imprentas, lonas, tarjetas de presentación, serigrafía, copias, vinil, rotulación, bordado industrial, plotteo",
  "salud-terapias": "psicólogos, nutriólogos, médicos, doctores, enfermeras, cuidado de adultos mayores, acupuntura, spa, fisioterapia, dentista, consulta nutricional, nutricional, plan alimenticio, terapia psicológica, psicológica, psicoterapia, odontología, odontólogo, ortodoncia, brackets, limpieza dental, rehabilitación, quiropráctico, podólogo, podología",
  "cuidado-personas": "niñeras, cuidado de niños, cuidado de adultos mayores, acompañantes, asistencia domiciliaria",
  fotografia: "fotógrafos, camarógrafos, drones, retratos, video, bodas, xv años",
  inmuebles: "casas en venta, departamentos en renta, depa, depas, cuartos, cuartos en renta, locales comerciales, bodegas, habitaciones, traspasos, renta de cuartos",
  "turismo-hospedaje": "hospedaje, hoteles, cabañas, airbnb, tours, agencia de viajes, guías turísticos",
  empleos: "empleos, chamba, jale, busco trabajo, trabajo, vacantes, contratación",
  otros: "otros productos, producto diverso",
  "otros-servicios": "otros servicios, servicio diverso",
};

/** Vocabulario indexable completo por categoría (nombre + ejemplos + sinónimos). */
export const CATEGORY_SEARCH_TERMS: Readonly<Record<CategorySlug, string>> = Object.fromEntries(
  CATEGORIES.map((c) => [c.slug, `${c.name} ${c.ejemplos} ${TAMBIEN[c.slug] ?? ""}`]),
) as Record<CategorySlug, string>;

/** «Vendo clases de música» es «clases» y «música»: lo demás no dice qué se vende. */
const SIN_PISTA = new Set(["a", "al", "con", "de", "del", "el", "en", "la", "las", "los", "para", "por", "se", "servicio", "un", "una", "vende", "vendo", "venta", "y"]);

/** Tokens sin acentos, mayúsculas ni signos (raw). */
function palabrasBase(texto: string): string[] {
  return slugify(texto).split("-").filter(Boolean);
}

/** Singular español básico para el buscador de categorías. */
function singularEs(palabra: string): string {
  if (palabra.length > 4 && palabra.endsWith("ces")) {
    return `${palabra.slice(0, -3)}z`;
  }
  if (palabra.length > 4 && /[aeiou][dlnrj]es$/.test(palabra)) {
    return palabra.slice(0, -2);
  }
  if (palabra.length > 3 && palabra.endsWith("s")) {
    return palabra.slice(0, -1);
  }
  return palabra;
}

/** Normalización fonética española conservando la forma para variantes frecuentes (s/z/ce/ci, b/v, y/ll, h, g/j, c/k/qu). */
function foneticaEs(palabra: string): string {
  return palabra
    .replace(/qu([ei])/g, "k$1")
    .replace(/gu([ei])/g, "g$1")
    .replace(/c([ei])/g, "s$1")
    .replace(/g([ei])/g, "j$1")
    .replace(/c(?!h)/g, "k")
    .replace(/z/g, "s")
    .replace(/v/g, "b")
    .replace(/ll/g, "y")
    .replace(/(^|[^c])h/g, "$1");
}

/** Damerau-Levenshtein (OSA) acotada a distancia <= 1 para evitar falsos positivos y sobrecarga. */
function distanciaAcotada1(a: string, b: string): boolean {
  if (a.length < 4 || b.length < 4) return false;
  const diff = Math.abs(a.length - b.length);
  if (diff > 1) return false;
  if (a === b) return true;
  // Permite primera letra igual (o equivalente fonético) o transposición de las dos primeras.
  const mismoInicio = foneticaEs(a[0]!) === foneticaEs(b[0]!) || (a[0] === b[1] && a[1] === b[0]);
  if (!mismoInicio) return false;

  if (diff === 0) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (i === a.length) return true;
    // Transposición adyacente (ej. flroes <-> flores, antrso <-> antros).
    if (i + 1 < a.length && a[i] === b[i + 1] && a[i + 1] === b[i]) {
      return a.slice(i + 2) === b.slice(i + 2);
    }
    // Sustitución única.
    return a.slice(i + 1) === b.slice(i + 1);
  }

  // Inserción / borrado único.
  const [corta, larga] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < corta.length && corta[i] === larga[i]) i++;
  return corta.slice(i) === larga.slice(i + 1);
}

interface IndiceCategoria {
  categoria: (typeof CATEGORIES)[number];
  dondeExacto: string;
  dondeFonetico: string;
  tokensCercania: string[];
}

const INDICE_CATEGORIAS_VISIBLES: IndiceCategoria[] = CATEGORIES.filter((c) => !c.hidden_in_form).map((categoria) => {
  const fuente = CATEGORY_SEARCH_TERMS[categoria.slug];
  const base = palabrasBase(fuente);
  const singulares = base.map(singularEs);
  const unicos = Array.from(new Set([...base, ...singulares]));
  const foneticos = Array.from(new Set(unicos.map(foneticaEs)));
  return {
    categoria,
    dondeExacto: `-${unicos.join("-")}-`,
    dondeFonetico: `-${foneticos.join("-")}-`,
    tokensCercania: unicos.filter((t) => t.length >= 4),
  };
});

/**
 * Las categorías del formulario donde va lo escrito: quien vende no busca el nombre del
 * cajón, busca su producto. Orden estricto de relevancia:
 *   1. Todas las palabras enteras (exactas).
 *   2. Todas las palabras empezadas (mientras se escribe).
 *   3. Todas las palabras por fonética española (exacta o prefijo).
 *   4. Todas las palabras con tolerancia a 1 error de tecleo (largo >= 4).
 *   5. Alguna palabra (> 2 letras) por exacto, prefijo o fonética.
 *   6. Alguna palabra (>= 4 letras) con tolerancia a 1 error de tecleo.
 * Sin nada escrito, todas las visibles.
 */
export function buscarCategorias(texto: string) {
  const visibles = CATEGORIES.filter((c) => !c.hidden_in_form);
  if (!texto.trim()) return visibles;
  const crudas = palabrasBase(texto);
  if (crudas.length === 0) return [];
  const pares = crudas.map((raw) => {
    const sing = singularEs(raw);
    return { raw, sing, fonRaw: foneticaEs(raw), fonSing: foneticaEs(sing) };
  });
  const conPista = pares.filter((p) => !SIN_PISTA.has(p.sing) && !SIN_PISTA.has(p.raw));
  const buscadas = conPista.length > 0 ? conPista : pares;

  const filtrar = (cumple: (idx: IndiceCategoria) => boolean) =>
    INDICE_CATEGORIAS_VISIBLES.filter(cumple).map(({ categoria }) => categoria);

  const esExacta = (idx: IndiceCategoria, p: (typeof buscadas)[number]) =>
    idx.dondeExacto.includes(`-${p.sing}-`) || idx.dondeExacto.includes(`-${p.raw}-`);
  const esPrefijo = (idx: IndiceCategoria, p: (typeof buscadas)[number]) =>
    idx.dondeExacto.includes(`-${p.sing}`) || idx.dondeExacto.includes(`-${p.raw}`);
  const esFonetica = (idx: IndiceCategoria, p: (typeof buscadas)[number]) =>
    esPrefijo(idx, p) ||
    idx.dondeFonetico.includes(`-${p.fonSing}`) ||
    idx.dondeFonetico.includes(`-${p.fonRaw}`);
  const esCercana = (idx: IndiceCategoria, p: (typeof buscadas)[number]) =>
    esFonetica(idx, p) ||
    (p.raw.length >= 4 &&
      idx.tokensCercania.some((t) => distanciaAcotada1(p.raw, t) || distanciaAcotada1(p.sing, t)));

  // 1. Todas exactas
  const enteras = filtrar((idx) => buscadas.every((p) => esExacta(idx, p)));
  if (enteras.length > 0) return enteras;

  // 2. Todas empezadas (prefijo literal)
  const empezadas = filtrar((idx) => buscadas.every((p) => esPrefijo(idx, p)));
  if (empezadas.length > 0) return empezadas;

  // 3. Todas por fonética española
  const foneticas = filtrar((idx) => buscadas.every((p) => esFonetica(idx, p)));
  if (foneticas.length > 0) return foneticas;

  // 4. Todas con tolerancia acotada (1 edición en largo >= 4)
  if (buscadas.every((p) => p.raw.length >= 4)) {
    const cercanasTodas = filtrar((idx) => buscadas.every((p) => esCercana(idx, p)));
    if (cercanasTodas.length > 0) return cercanasTodas;
  }

  // 5. Alguna palabra (> 2 letras) por exacto, prefijo o fonética
  const algunas = filtrar((idx) => buscadas.some((p) => p.sing.length > 2 && esFonetica(idx, p)));
  if (algunas.length > 0) return algunas;

  // 6. Alguna palabra (>= 4 letras) con tolerancia acotada
  return filtrar((idx) =>
    buscadas.some(
      (p) =>
        p.raw.length >= 4 &&
        idx.tokensCercania.some((t) => distanciaAcotada1(p.raw, t) || distanciaAcotada1(p.sing, t)),
    ),
  );
}

/** Calificativos, medidas y palabras de relleno frecuentes en títulos que no definen la categoría. */
const RUIDO_TITULO = new Set([
  "como", "que", "no", "sin", "mas", "muy", "todo", "toda", "todos", "todas",
  "otro", "otra", "otros", "otras", "ninguna", "ningun", "encajan", "categoria",
  "producto", "productos", "servicios", "articulo", "articulos", "diverso",
  "busco", "ofrezco", "hago", "doy",
  "nuevo", "nueva", "seminuevo", "seminueva", "usado", "usada", "segunda", "mano",
  "buen", "bueno", "buena", "excelente", "estado", "original", "sellado", "sellada",
  "completo", "completa", "barato", "barata", "economico", "economica", "oferta",
  "promo", "urgente", "urge", "negociable", "precio", "envio", "domicilio",
  "gratis", "garantia", "calidad", "profesional", "casero", "casera", "artesanal",
  "natural", "grande", "chico", "chica", "mediano", "mediana", "pequeno", "pequena",
  "pro", "max", "plus", "mini", "ultra", "lite", "fe", "xl", "xxl", "xs",
  "gb", "tb", "mb", "mhz", "ghz", "mah", "cm", "mm", "mts", "metro",
  "kg", "kilo", "gr", "gramo", "ml", "litro", "pulgada", "pz", "pzs", "pieza",
  "par", "kit", "set", "pack", "combo", "talla", "modelo", "marca", "version",
  "rojo", "roja", "azul", "negro", "negra", "blanco", "blanca",
  "amarillo", "amarilla", "gris", "morado", "morada", "beige",
  "hora", "horas", "dia", "dias", "semana", "mes",
  "edicion", "limitada", "limitado", "especial",
  "electrico", "electrica", "manual", "estandar", "automatico", "automatica",
  "unico", "unica", "dueno", "duena",
  "mega", "super", "express", "inmediata", "inmediato",
  "linea", "online", "presencial", "adulto", "medio", "media",
  "fines", "varios", "varias", "diferentes", "incluye",
  "generacion", "gen", "serie", "series", "slim",
  "prueba", "ejemplo", "test",
]);

/** Tokens ignorados solo en su forma exacta para no perder plurales significativos (ej. «colores» en papelería). */
const RUIDO_TITULO_EXACTO = new Set(["color"]);

/**
 * Conserva «uña» / «uñas» antes de quitar acentos: de otro modo slugify("uñas") -> "unas"
 * singulariza a "una" y queda descartado por SIN_PISTA.
 */
function palabrasTitulo(texto: string): string[] {
  return palabrasBase(texto.replace(/\buñas?\b/giu, "unya"));
}

function esRuidoTitulo(raw: string, sing: string): boolean {
  return (
    raw.length < 2 ||
    /^\d/.test(raw) ||
    SIN_PISTA.has(raw) ||
    SIN_PISTA.has(sing) ||
    RUIDO_TITULO.has(raw) ||
    RUIDO_TITULO.has(sing) ||
    RUIDO_TITULO_EXACTO.has(raw)
  );
}

function extraerTokensTituloSet(texto: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of palabrasTitulo(texto)) {
    const sing = singularEs(raw);
    if (esRuidoTitulo(raw, sing)) continue;
    tokens.add(raw);
    tokens.add(sing);
  }
  return tokens;
}

function extraerFrasesTitulo(segmentos: string[]): string[][] {
  const frases: string[][] = [];
  for (const segmento of segmentos) {
    const unicos: string[] = [];
    const vistos = new Set<string>();
    for (const raw of palabrasTitulo(segmento)) {
      const sing = singularEs(raw);
      if (esRuidoTitulo(raw, sing) || vistos.has(sing)) continue;
      vistos.add(sing);
      unicos.push(sing);
    }
    if (unicos.length >= 2) frases.push(unicos);
  }
  return frases;
}

interface IndiceTituloCategoria {
  categoria: (typeof CATEGORIES)[number];
  ordenOriginal: number;
  esComodin: boolean;
  tokensExactos: Set<string>;
  tokensNombre: Set<string>;
  tokensEjemplos: Set<string>;
  tokensFoneticos: Set<string>;
  listaExactos: string[];
  frases: string[][];
}

const INDICE_TITULO_CATEGORIAS: IndiceTituloCategoria[] = CATEGORIES.filter((c) => !c.hidden_in_form).map(
  (categoria, ordenOriginal) => {
    const esComodin = categoria.slug === "otros" || categoria.slug === "otros-servicios";
    if (esComodin) {
      return {
        categoria,
        ordenOriginal,
        esComodin: true,
        tokensExactos: new Set(),
        tokensNombre: new Set(),
        tokensEjemplos: new Set(),
        tokensFoneticos: new Set(),
        listaExactos: [],
        frases: [],
      };
    }
    const tokensExactos = extraerTokensTituloSet(CATEGORY_SEARCH_TERMS[categoria.slug]);
    const tokensNombre = extraerTokensTituloSet(categoria.name);
    const tokensEjemplos = extraerTokensTituloSet(categoria.ejemplos);
    const tokensFoneticos = new Set<string>();
    const listaExactos: string[] = [];
    for (const token of tokensExactos) {
      if (token.length >= 3) tokensFoneticos.add(foneticaEs(token));
      if (token.length >= 4) listaExactos.push(token);
    }
    const segmentos = [
      categoria.name,
      ...categoria.ejemplos.split(","),
      ...(TAMBIEN[categoria.slug]?.split(",") ?? []),
    ];
    return {
      categoria,
      ordenOriginal,
      esComodin: false,
      tokensExactos,
      tokensNombre,
      tokensEjemplos,
      tokensFoneticos,
      listaExactos,
      frases: extraerFrasesTitulo(segmentos),
    };
  },
);

const FRECUENCIA_TOKEN_TITULO = new Map<string, number>();
for (const idx of INDICE_TITULO_CATEGORIAS) {
  if (idx.esComodin) continue;
  for (const token of idx.tokensExactos) {
    FRECUENCIA_TOKEN_TITULO.set(token, (FRECUENCIA_TOKEN_TITULO.get(token) ?? 0) + 1);
  }
}

/**
 * Devuelve todas las categorías visibles ordenadas por afinidad con el título de la publicación.
 * Reutiliza el vocabulario de `CATEGORY_SEARCH_TERMS` y las utilidades de `buscarCategorias`.
 * Si el título está vacío, solo contiene ruido o es ambiguo, conserva el orden habitual.
 */
export function ordenarCategoriasPorTitulo(titulo: string) {
  const visibles = CATEGORIES.filter((c) => !c.hidden_in_form);
  if (!titulo.trim()) return visibles;

  const vistos = new Set<string>();
  const tokens: Array<{ raw: string; sing: string; fonRaw: string; fonSing: string }> = [];
  for (const raw of palabrasTitulo(titulo)) {
    const sing = singularEs(raw);
    if (esRuidoTitulo(raw, sing) || vistos.has(sing)) continue;
    vistos.add(sing);
    tokens.push({ raw, sing, fonRaw: foneticaEs(raw), fonSing: foneticaEs(sing) });
  }
  if (tokens.length === 0) return visibles;

  const puntajes = new Array<number>(INDICE_TITULO_CATEGORIAS.length).fill(0);
  const aciertosPorCat: Array<Set<string>> = INDICE_TITULO_CATEGORIAS.map(() => new Set<string>());

  for (const p of tokens) {
    // Nivel 1: exacto / singular (evita falsos positivos difusos cuando ya existe coincidencia literal).
    const exactas: number[] = [];
    for (let i = 0; i < INDICE_TITULO_CATEGORIAS.length; i++) {
      const idx = INDICE_TITULO_CATEGORIAS[i]!;
      if (idx.esComodin) continue;
      if (idx.tokensExactos.has(p.raw) || idx.tokensExactos.has(p.sing)) exactas.push(i);
    }
    if (exactas.length > 0) {
      const k = Math.min(
        FRECUENCIA_TOKEN_TITULO.get(p.raw) ?? 99,
        FRECUENCIA_TOKEN_TITULO.get(p.sing) ?? 99,
      );
      const bonoEspecificidad = k === 1 ? 6 : k === 2 ? 3 : k >= 4 ? -3 : 0;
      for (const i of exactas) {
        const idx = INDICE_TITULO_CATEGORIAS[i]!;
        let suma = 12 + bonoEspecificidad;
        if (idx.tokensNombre.has(p.raw) || idx.tokensNombre.has(p.sing)) suma += 8;
        if (idx.tokensEjemplos.has(p.raw) || idx.tokensEjemplos.has(p.sing)) suma += 5;
        puntajes[i] = puntajes[i]! + suma;
        aciertosPorCat[i]!.add(p.sing);
      }
      continue;
    }

    // Nivel 2: coincidencia fonética española (tokens >= 4).
    if (p.raw.length >= 4) {
      const foneticas: number[] = [];
      for (let i = 0; i < INDICE_TITULO_CATEGORIAS.length; i++) {
        const idx = INDICE_TITULO_CATEGORIAS[i]!;
        if (idx.esComodin) continue;
        if (idx.tokensFoneticos.has(p.fonRaw) || idx.tokensFoneticos.has(p.fonSing)) foneticas.push(i);
      }
      if (foneticas.length > 0) {
        const bonoUnico = foneticas.length === 1 ? 3 : 0;
        for (const i of foneticas) {
          puntajes[i] = puntajes[i]! + 10 + bonoUnico;
          aciertosPorCat[i]!.add(p.sing);
        }
        continue;
      }
    }

    // Nivel 3: prefijo mientras se escribe (tokens >= 4), antes de asumir error de tecleo.
    if (p.raw.length >= 4) {
      const prefijos: number[] = [];
      for (let i = 0; i < INDICE_TITULO_CATEGORIAS.length; i++) {
        const idx = INDICE_TITULO_CATEGORIAS[i]!;
        if (idx.esComodin) continue;
        if (idx.listaExactos.some((t) => t.startsWith(p.raw) || (p.sing.length >= 4 && t.startsWith(p.sing)))) {
          prefijos.push(i);
        }
      }
      if (prefijos.length > 0) {
        for (const i of prefijos) {
          puntajes[i] = puntajes[i]! + 5;
        }
        continue;
      }

      // Nivel 4: error de tecleo acotado Damerau-Levenshtein <= 1 (tokens >= 5 en paridad con SQL 20261230005000).
      if (p.raw.length >= 5) {
        const cercanas: number[] = [];
        for (let i = 0; i < INDICE_TITULO_CATEGORIAS.length; i++) {
          const idx = INDICE_TITULO_CATEGORIAS[i]!;
          if (idx.esComodin) continue;
          if (idx.listaExactos.some((t) => distanciaAcotada1(p.raw, t) || distanciaAcotada1(p.sing, t))) {
            cercanas.push(i);
          }
        }
        if (cercanas.length > 0) {
          for (const i of cercanas) {
            puntajes[i] = puntajes[i]! + 7;
            aciertosPorCat[i]!.add(p.sing);
          }
        }
      }
    }
  }

  let maxPuntaje = 0;
  let categoriasConPuntaje = 0;
  for (let i = 0; i < INDICE_TITULO_CATEGORIAS.length; i++) {
    const idx = INDICE_TITULO_CATEGORIAS[i]!;
    if (idx.esComodin) continue;
    const aciertos = aciertosPorCat[i]!;
    if (aciertos.size >= 2) {
      puntajes[i] = puntajes[i]! + (aciertos.size - 1) * 15;
    }
    if (idx.frases.some((frase) => frase.every((tok) => aciertos.has(tok)))) {
      puntajes[i] = puntajes[i]! + 12;
    }
    if (puntajes[i]! > 0) {
      categoriasConPuntaje += 1;
      if (puntajes[i]! > maxPuntaje) maxPuntaje = puntajes[i]!;
    }
  }

  if (maxPuntaje === 0 || (maxPuntaje <= 5 && categoriasConPuntaje >= 4)) {
    return visibles;
  }

  return [...INDICE_TITULO_CATEGORIAS]
    .sort((a, b) => {
      const pa = puntajes[a.ordenOriginal]!;
      const pb = puntajes[b.ordenOriginal]!;
      if (pa !== pb) return pb - pa;
      return a.ordenOriginal - b.ordenOriginal;
    })
    .map(({ categoria }) => categoria);
}
