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
 */
export const CATEGORIES = [
  // Productos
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
  { id: "belleza", name: "Belleza", slug: "belleza", icon: "Sparkles", type: "producto", hidden_in_form: false, ejemplos: "maquillaje, cremas, perfumes, esmaltes, productos para el cabello" },
  { id: "salud", name: "Salud y Bienestar", slug: "salud", icon: "HeartPulse", type: "producto", hidden_in_form: false, ejemplos: "suplementos, vitaminas, productos naturistas, ortopedia" },
  { id: "deportes", name: "Artículos Deportivos", slug: "deportes", icon: "Dumbbell", type: "producto", hidden_in_form: false, ejemplos: "pesas, balones, raquetas, ropa deportiva, equipo deportivo" },
  { id: "bicicletas-movilidad", name: "Bicicletas y Movilidad Personal", slug: "bicicletas-movilidad", icon: "Bike", type: "producto", hidden_in_form: false, ejemplos: "bicicletas, scooters, e-bikes, cascos, refacciones de bicicletas" },
  { id: "mascotas", name: "Mascotas", slug: "mascotas", icon: "PawPrint", type: "producto", hidden_in_form: false, ejemplos: "croquetas, juguetes, camas, collares, accesorios" },
  { id: "bebes", name: "Bebés y Niños", slug: "bebes", icon: "Baby", type: "producto", hidden_in_form: false, ejemplos: "carriolas, ropa de bebé, pañales, cunas, juguetes" },
  { id: "vehiculos", name: "Vehículos", slug: "vehiculos", icon: "Car", type: "producto", hidden_in_form: false, ejemplos: "autos, motos, camionetas, vehículos completos" },
  { id: "autopartes-accesorios", name: "Autopartes y Accesorios", slug: "autopartes-accesorios", icon: "Cog", type: "producto", hidden_in_form: false, ejemplos: "refacciones, llantas, baterías, filtros, accesorios para autos y motos" },
  { id: "libros", name: "Libros", slug: "libros", icon: "BookOpen", type: "producto", hidden_in_form: false, ejemplos: "libros, novelas, textos escolares, revistas, cómics" },
  { id: "papeleria", name: "Papelería", slug: "papeleria", icon: "NotebookPen", type: "producto", hidden_in_form: false, ejemplos: "cuadernos, plumas, mochilas, útiles escolares, artículos de oficina" },
  { id: "juguetes", name: "Juguetes y Juegos", slug: "juguetes", icon: "Gamepad2", type: "producto", hidden_in_form: false, ejemplos: "juguetes, juegos de mesa, peluches, muñecas, rompecabezas" },
  { id: "arte", name: "Arte y Manualidades", slug: "arte", icon: "Palette", type: "producto", hidden_in_form: false, ejemplos: "cuadros, artesanías, resina, material para manualidades" },
  { id: "instrumentos-musicales", name: "Instrumentos Musicales", slug: "instrumentos-musicales", icon: "Music2", type: "producto", hidden_in_form: false, ejemplos: "guitarras, teclados, baterías musicales, instrumentos de viento, accesorios" },
  { id: "coleccionables", name: "Coleccionables", slug: "coleccionables", icon: "Coins", type: "producto", hidden_in_form: false, ejemplos: "monedas, sellos, cartas coleccionables, antigüedades, piezas de colección" },
  { id: "flores", name: "Flores", slug: "flores", icon: "Flower2", type: "producto", hidden_in_form: false, ejemplos: "florerías, floristerías, ramos, bouquets, arreglos florales" },
  { id: "regalos", name: "Regalos y Detalles", slug: "regalos", icon: "Gift", type: "producto", hidden_in_form: false, ejemplos: "globos, canastas, souvenirs, detalles personalizados, cajas de regalo" },
  { id: "empaques-desechables", name: "Empaques y Desechables", slug: "empaques-desechables", icon: "Package", type: "producto", hidden_in_form: false, ejemplos: "cajas, envases, vasos, bolsas, empaques al menudeo" },
  // Servicios
  { id: "servicios-hogar", name: "Servicios del Hogar", slug: "servicios-hogar", icon: "Wrench", type: "servicio", hidden_in_form: false, ejemplos: "plomería, electricidad, pintura, cerrajería, mantenimiento e instalaciones" },
  { id: "servicios-limpieza", name: "Servicios de Limpieza", slug: "servicios-limpieza", icon: "SprayCan", type: "servicio", hidden_in_form: false, ejemplos: "limpieza de casas, oficinas, alfombras, limpieza profunda" },
  { id: "jardineria-paisajismo", name: "Jardinería y Paisajismo", slug: "jardineria-paisajismo", icon: "Shovel", type: "servicio", hidden_in_form: false, ejemplos: "jardineros, poda, mantenimiento de jardines, diseño de áreas verdes" },
  { id: "construccion-remodelacion", name: "Construcción y Remodelación", slug: "construccion-remodelacion", icon: "HardHat", type: "servicio", hidden_in_form: false, ejemplos: "albañilería, obra, pisos, carpintería, impermeabilización, remodelaciones" },
  { id: "lavanderia-tintoreria", name: "Lavandería y Tintorería", slug: "lavanderia-tintoreria", icon: "WashingMachine", type: "servicio", hidden_in_form: false, ejemplos: "lavandería, planchado, tintorería, lavado de prendas" },
  { id: "costura-confeccion", name: "Costura y Confección", slug: "costura-confeccion", icon: "Scissors", type: "servicio", hidden_in_form: false, ejemplos: "sastrería, modistas, ajustes de ropa, confección a medida" },
  { id: "educacion", name: "Educación y Clases", slug: "educacion", icon: "GraduationCap", type: "servicio", hidden_in_form: false, ejemplos: "clases particulares, regularización, idiomas, música, tutorías" },
  { id: "deportes-aventura", name: "Deportes y Aventura", slug: "deportes-aventura", icon: "Mountain", type: "servicio", hidden_in_form: false, ejemplos: "entrenamiento deportivo, senderismo, escalada, ciclismo, campamentos" },
  { id: "eventos", name: "Eventos", slug: "eventos", icon: "PartyPopper", type: "servicio", hidden_in_form: false, ejemplos: "fiestas, antros, conciertos, festivales, bazares, eventos universitarios" },
  { id: "servicios-eventos", name: "Servicios para Eventos", slug: "servicios-eventos", icon: "CalendarCheck", type: "servicio", hidden_in_form: false, ejemplos: "banquetes, DJ, decoración, mobiliario, salones, meseros, coordinación de eventos" },
  { id: "entretenimiento", name: "Entretenimiento", slug: "entretenimiento", icon: "Ticket", type: "servicio", hidden_in_form: false, ejemplos: "karaoke, cine, centros de juegos, experiencias recreativas" },
  { id: "transporte", name: "Transporte y Mudanzas", slug: "transporte", icon: "Truck", type: "servicio", hidden_in_form: false, ejemplos: "mudanzas, fletes, traslado de personas, cargas completas, grúas" },
  { id: "paqueteria-mensajeria", name: "Paquetería y Mensajería", slug: "paqueteria-mensajeria", icon: "PackageCheck", type: "servicio", hidden_in_form: false, ejemplos: "paquetes, envíos, mensajería, reparto local, documentos" },
  { id: "servicios-automotrices", name: "Servicios Automotrices", slug: "servicios-automotrices", icon: "CarFront", type: "servicio", hidden_in_form: false, ejemplos: "talleres, mecánica, lavado de autos, detallado, mantenimiento" },
  { id: "diseno-tech", name: "Diseño y Tecnología", slug: "diseno-tech", icon: "Code", type: "servicio", hidden_in_form: false, ejemplos: "diseño gráfico, páginas web, logotipos, desarrollo de software" },
  { id: "reparacion-tecnologia", name: "Reparación de Tecnología", slug: "reparacion-tecnologia", icon: "MonitorCog", type: "servicio", hidden_in_form: false, ejemplos: "reparación de celulares, computadoras, consolas, electrónica" },
  { id: "marketing-publicidad", name: "Marketing y Publicidad", slug: "marketing-publicidad", icon: "Megaphone", type: "servicio", hidden_in_form: false, ejemplos: "campañas, gestión de redes sociales, estrategia comercial, promoción" },
  { id: "impresion-rotulacion", name: "Impresión y Rotulación", slug: "impresion-rotulacion", icon: "Printer", type: "servicio", hidden_in_form: false, ejemplos: "imprentas, copias, lonas, rotulación, tarjetas, serigrafía" },
  { id: "servicios-profesionales", name: "Servicios Profesionales", slug: "servicios-profesionales", icon: "Briefcase", type: "servicio", hidden_in_form: false, ejemplos: "contabilidad, asesoría jurídica, consultoría, traducción, trámites" },
  { id: "salud-terapias", name: "Salud y Terapias", slug: "salud-terapias", icon: "Stethoscope", type: "servicio", hidden_in_form: false, ejemplos: "masajes, fisioterapia, nutrición, psicología, dentista" },
  { id: "servicios-belleza", name: "Servicios de Belleza", slug: "servicios-belleza", icon: "Scissors", type: "servicio", hidden_in_form: false, ejemplos: "barbería, peluquería, salón de belleza, uñas, pestañas, maquillaje" },
  { id: "servicios-mascotas", name: "Servicios para Mascotas", slug: "servicios-mascotas", icon: "PawPrint", type: "servicio", hidden_in_form: false, ejemplos: "veterinaria, estética canina, paseo, pensión, adiestramiento" },
  { id: "cuidado-personas", name: "Cuidado de Personas", slug: "cuidado-personas", icon: "HandHeart", type: "servicio", hidden_in_form: false, ejemplos: "cuidado infantil, acompañamiento de adultos mayores, asistencia cotidiana no clínica" },
  { id: "fotografia", name: "Fotografía y Video", slug: "fotografia", icon: "Camera", type: "servicio", hidden_in_form: false, ejemplos: "sesiones, bodas, XV años, video, edición" },
  { id: "inmuebles", name: "Inmuebles", slug: "inmuebles", icon: "Building", type: "servicio", hidden_in_form: false, ejemplos: "venta y renta de casas, departamentos, cuartos, locales, terrenos" },
  { id: "turismo-hospedaje", name: "Turismo y Hospedaje", slug: "turismo-hospedaje", icon: "Hotel", type: "servicio", hidden_in_form: false, ejemplos: "hoteles, alojamiento de corta estancia, agencias de viajes, guías turísticos" },
  // Mayoreo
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
  // Otros
  { id: "empleos", name: "Empleos", slug: "empleos", icon: "Briefcase", type: "otro", hidden_in_form: false, ejemplos: "vacantes, se solicita, trabajo por horas" },
  // Conserva type 'otro' para validar ediciones de servicios históricos que usaban ese slug.
  { id: "otros", name: "Otros Productos", slug: "otros", icon: "MoreHorizontal", type: "otro", hidden_in_form: false, ejemplos: "productos que no encajan en ninguna otra categoría" },
  { id: "otros-servicios", name: "Otros Servicios", slug: "otros-servicios", icon: "MoreHorizontal", type: "servicio", hidden_in_form: false, ejemplos: "servicios que no encajan en ninguna otra categoría" },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]["id"];
export type CategorySlug = (typeof CATEGORIES)[number]["slug"];
