/**
 * Encontrar la categoría escribiendo como se escribe en el teléfono: sin acentos y sin
 * saber si lo suyo cuenta como producto o como servicio.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const VALORES = {
  id: "p1", titulo: "Prueba", descripcion: "", precio: 25, tipo_entrega: "acordar_chat", ubicacion: "Zona de prueba",
  ubicacion_lat: 19.04, ubicacion_lng: -98.21, galeria_imagenes: [], categories: [],
};

async function abrir(initialValues?: object, mode = "create") {
  const pintor = pintorDeCliente();
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id", useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer() },
      "next/dynamic": { default: () => () => null },
      "./actions": {},
    },
    aislarEntrada: {
      reales: ["./renta-o-inmueble", "./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
  });
  const pantalla = pintor.montar(ProductForm, { userId: "v1", mode, decimalesAproximada: 2, initialValues });
  const campo = (nombre: string) => buscarElementos(pantalla.arbol(), "input").find(({ props }) => props?.name === nombre);
  const opciones = () => pantalla.botones().filter((nombre) => !antes.includes(nombre));
  let antes: string[] = [];
  return {
    ...pantalla,
    opciones,
    texto: () => textoDe(pantalla.arbol()),
    tipo: () => buscarElementos(pantalla.arbol(), "input").find(({ props }) => props?.name === "tipo" && (props.checked || props.type === "hidden"))?.props?.value,
    elegidas: () => JSON.parse(String(campo("categories")?.props?.value)) as { slug: string; is_primary: boolean }[],
    modoPrecio: () => campo("modo_precio")?.props?.value,
    citas: () => campo("allow_appointments")?.props?.value,
    async buscar(texto: string) {
      antes = pantalla.botones();
      await pantalla.tocar(antes.find((nombre) => /categoría$/.test(nombre))!);
      const buscador = buscarElementos(pantalla.arbol(), "input").find(({ props }) => props?.placeholder === "Buscar categoría...");
      (buscador?.props?.onChange as (evento: object) => void)({ target: { value: texto } });
    },
    escribirTitulo(titulo: string) {
      const input = buscarElementos(pantalla.arbol(), "input").find(({ props }) => props?.id === "titulo");
      (input?.props?.onChange as (evento: object) => void)({ target: { value: titulo } });
    },
    cambiarTipo(tipo: "producto" | "servicio") {
      const radio = buscarElementos(pantalla.arbol(), "input").find(({ props }) => props?.name === "tipo" && props?.value === tipo);
      (radio?.props?.onChange as () => void)();
    },
    async abrirSelector() {
      const disparador = pantalla.botones().find((nombre) => /categoría$/.test(nombre))!;
      antes = pantalla.botones();
      await pantalla.tocar(disparador);
    },
    escribirBusqueda(texto: string) {
      const buscador = buscarElementos(pantalla.arbol(), "input").find(({ props }) => props?.placeholder === "Buscar categoría...");
      (buscador?.props?.onChange as (evento: object) => void)({ target: { value: texto } });
    },
  };
}

type Pantalla = Awaited<ReturnType<typeof abrir>>;
const elegir = (pantalla: Pantalla, nombre: string) => pantalla.tocar(pantalla.opciones().find((opcion) => opcion.startsWith(nombre)) ?? nombre);

for (const [escrito, nombre, slug, tipo] of [
  ["joyeria", "Joyería", "joyeria", "producto"],
  ["PLOMERIA", "Servicios del Hogar", "servicios-hogar", "servicio"],
  ["renta", "Inmuebles", "inmuebles", "servicio"],
  ["departamento", "Inmuebles", "inmuebles", "servicio"],
  ["renta de departamento", "Inmuebles", "inmuebles", "servicio"],
  ["barbero", "Belleza y Cuidado Personal", "servicios-belleza", "servicio"],
  ["mecanico", "Servicio Automotriz", "servicios-automotriz", "servicio"],
  ["paseo de perros", "Servicios para Mascotas", "servicios-mascotas", "servicio"],
  ["contador", "Profesionistas", "profesionistas", "servicio"],
  ["flores", "Flores", "flores", "producto"],
  ["banquetes", "Servicios para Eventos", "servicios-eventos", "servicio"],
  ["antro", "Eventos", "eventos", "servicio"],
] as const) {
  test(`«${escrito}» lleva a ${nombre} y deja la publicación como ${tipo}`, async () => {
    const pantalla = await abrir();
    await pantalla.buscar(escrito);
    await elegir(pantalla, nombre);
    assert.deepEqual(pantalla.elegidas(), [{ slug, is_primary: true }]);
    assert.equal(pantalla.tipo(), tipo);
  });
}

test("sin escribir nada, solo se ofrece lo del tipo elegido", async () => {
  const pantalla = await abrir();
  await pantalla.buscar("  ");
  assert.ok(pantalla.opciones().some((opcion) => opcion.startsWith("Joyería")));
  assert.ok(!pantalla.opciones().some((opcion) => opcion.startsWith("Inmuebles")));
});

test("pasar a servicio con el buscador quita las categorías de producto y conserva Empleos", async () => {
  const pantalla = await abrir({
    ...VALORES, tipo: "producto",
    categories: [{ slug: "joyeria", is_primary: true }, { slug: "empleos", is_primary: false }],
  });
  await pantalla.buscar("plomeria");
  assert.match(pantalla.texto(), /Tu publicación será un servicio/);
  await elegir(pantalla, "Servicios del Hogar");
  assert.deepEqual(pantalla.elegidas(), [{ slug: "empleos", is_primary: true }, { slug: "servicios-hogar", is_primary: false }]);
});

test("pasar a producto con el buscador suelta la reservación y el horario de citas", async () => {
  const pantalla = await abrir({
    ...VALORES, tipo: "servicio", modo_precio: "reservacion", allow_appointments: true,
    // Un horario sin llenar: en un producto no se ve, así que no puede frenar el envío.
    appointment_start_time: "09:00", appointment_end_time: "09:00",
  });
  await pantalla.buscar("joyeria");
  await elegir(pantalla, "Joyería");
  assert.equal(pantalla.tipo(), "producto");
  assert.equal(pantalla.modoPrecio(), "precio");
  assert.equal(pantalla.citas(), undefined);

  const publicar = buscarElementos(pantalla.arbol(), "button").find(({ props }) => props?.["data-interaccion-control"] === "publicar");
  const formulario = buscarElementos(pantalla.arbol(), "form")[0]?.props?.ref as { current: unknown };
  formulario.current = { reportValidity: () => true };
  // Pasada la revisión se lee el formulario, y este no es un formulario de verdad.
  assert.throws(() => (publicar?.props?.onClick as () => void)());
  assert.doesNotMatch(pantalla.texto(), /horario de citas/);
});

test("al editar solo busca en su tipo", async () => {
  const pantalla = await abrir({ ...VALORES, tipo: "servicio", categories: [{ slug: "eventos", is_primary: true }] }, "edit");
  await pantalla.buscar("joyeria");
  assert.deepEqual(pantalla.opciones(), ["Elegir «Otros Servicios»"]);
  await pantalla.tocar("Elegir «Otros Servicios»");
  assert.equal(pantalla.tipo(), "servicio");
  assert.deepEqual(pantalla.elegidas().map(({ slug }) => slug), ["eventos", "otros-servicios"]);
});

test("lo que no existe dice que no está y ofrece Otros Productos una sola vez", async () => {
  const pantalla = await abrir();
  await pantalla.buscar("zzzz");
  assert.match(pantalla.texto(), /No la encontramos/);
  await pantalla.tocar("Elegir «Otros Productos»");
  assert.deepEqual(pantalla.elegidas(), [{ slug: "otros", is_primary: true }]);

  await pantalla.buscar("zzzz");
  assert.match(pantalla.texto(), /No la encontramos/);
  assert.deepEqual(pantalla.opciones(), []);
});

test("al editar, una categoría que ya no existe se suelta y la que queda es la principal", async () => {
  const conOtra = await abrir({ ...VALORES, tipo: "producto", categories: [{ slug: "ya-no-existe", is_primary: true }, { slug: "joyeria", is_primary: false }] }, "edit");
  assert.deepEqual(conOtra.elegidas(), [{ slug: "joyeria", is_primary: true }]);
  // Sin ninguna, el campo pide elegir; antes contaba 1/3 con una que no se veía ni se podía quitar.
  const sola = await abrir({ ...VALORES, tipo: "producto", categories: [{ slug: "ya-no-existe", is_primary: true }] }, "edit");
  assert.deepEqual(sola.elegidas(), []);
  assert.match(sola.texto(), /0\/3.*Selecciona una categoría/);
});

test("la que ya está elegida no se da por perdida", async () => {
  const pantalla = await abrir({ ...VALORES, tipo: "producto", categories: [{ slug: "joyeria", is_primary: true }] });
  await pantalla.buscar("joyeria");
  assert.match(pantalla.texto(), /Ya la elegiste/);
  assert.doesNotMatch(pantalla.texto(), /No la encontramos/);
});

for (const [escrito, nombre, slug, tipo] of [
  ["ramos", "Flores", "flores", "producto"],
  ["pedas", "Eventos", "eventos", "servicio"],
  ["sapatos", "Calzado", "calzado", "producto"],
  ["flroes", "Flores", "flores", "producto"],
] as const) {
  test(`SEARCH-05: «${escrito}» sugiere ${nombre} (${tipo}) en el formulario`, async () => {
    const pantalla = await abrir();
    await pantalla.buscar(escrito);
    await elegir(pantalla, nombre);
    assert.deepEqual(pantalla.elegidas(), [{ slug, is_primary: true }]);
    assert.equal(pantalla.tipo(), tipo);
  });
}

test("SEARCH-05: permite 1 primaria y 2 secundarias combinando categorías antiguas y nuevas y oculta el combobox al llegar a 3", async () => {
  const pantalla = await abrir({
    ...VALORES,
    tipo: "producto",
    categories: [
      { slug: "ropa", is_primary: true },
      { slug: "calzado", is_primary: false },
    ],
  });
  await pantalla.buscar("ramos");
  await elegir(pantalla, "Flores");
  assert.deepEqual(pantalla.elegidas(), [
    { slug: "ropa", is_primary: true },
    { slug: "calzado", is_primary: false },
    { slug: "flores", is_primary: false },
  ]);
  assert.equal(pantalla.botones().some((nombre) => /categoría$/.test(nombre)), false);
});

test("SEARCH-06: en Producto físico ordena por título sin auto-seleccionar ni etiquetar Recomendado", async () => {
  for (const [titulo, esperado] of [
    ["iPhone 13 Pro Max", "Tecnología"],
    ["Ramo de rosas", "Flores"],
    ["Pastel de chocolate", "Dulces y Postres"],
  ] as const) {
    const pantalla = await abrir();
    pantalla.escribirTitulo(titulo);
    await pantalla.abrirSelector();
    const opciones = pantalla.opciones();
    assert.ok(opciones[0]?.startsWith(esperado), `${titulo} -> ${opciones[0]}`);
    assert.ok(opciones.some((o) => o.startsWith("Empleos")));
    assert.ok(opciones.some((o) => o.startsWith("Otros Productos")));
    assert.ok(!opciones.some((o) => o.startsWith("Servicios del Hogar")));
    assert.ok(!opciones.some((o) => o.startsWith("Cuidado de Personas")));
    assert.equal(opciones.length, 34, `producto debe conservar las 34 categorías visibles (31 producto + empleos + otros + proveedores-mayoreo)`);
    assert.deepEqual(pantalla.elegidas(), []);
    assert.doesNotMatch(pantalla.texto(), /Recomendad[oa]s?/i);
  }
});

test("SEARCH-06: en Servicio local ordena por título respetando reglas de servicio y ocultas", async () => {
  for (const [titulo, esperado] of [
    ["Reparación de celulares", "Reparación de Tecnología"],
    ["Clases de matemáticas", "Educación y Clases"],
  ] as const) {
    const pantalla = await abrir();
    pantalla.cambiarTipo("servicio");
    pantalla.escribirTitulo(titulo);
    await pantalla.abrirSelector();
    const opciones = pantalla.opciones();
    assert.ok(opciones[0]?.startsWith(esperado), `${titulo} -> ${opciones[0]}`);
    assert.ok(!opciones.some((o) => o.startsWith("Tecnología")));
    assert.ok(!opciones.some((o) => o.startsWith("Otros Productos")));
    assert.ok(!opciones.some((o) => o.startsWith("Cuidado de Personas")));
    assert.ok(opciones.some((o) => o.startsWith("Otros Servicios")));
    assert.equal(opciones.length, 27, "servicio debe conservar las 27 categorías visibles (25 servicio + empleos + otros-servicios)");
    assert.deepEqual(pantalla.elegidas(), []);
    assert.doesNotMatch(pantalla.texto(), /Recomendad[oa]s?/i);
  }
});

test("SEARCH-06: en modo edición respeta el tipo bloqueado, excluye ya elegidas y reordena al editar el título", async () => {
  const pantalla = await abrir({
    ...VALORES,
    tipo: "servicio",
    titulo: "Reparación de celulares",
    categories: [{ slug: "servicios-hogar", is_primary: true }],
  }, "edit");
  await pantalla.abrirSelector();
  let opciones = pantalla.opciones();
  assert.ok(opciones[0]?.startsWith("Reparación de Tecnología"), opciones[0]);
  assert.ok(!opciones.some((o) => o.startsWith("Servicios del Hogar")));
  assert.ok(!opciones.some((o) => o.startsWith("Tecnología")));
  assert.deepEqual(pantalla.elegidas(), [{ slug: "servicios-hogar", is_primary: true }]);

  // Con el selector abierto, editar el título reordena en vivo.
  pantalla.escribirTitulo("Clases de matemáticas");
  opciones = pantalla.opciones();
  assert.ok(opciones[0]?.startsWith("Educación y Clases"), opciones[0]);
  assert.deepEqual(pantalla.elegidas(), [{ slug: "servicios-hogar", is_primary: true }]);
});

test("SEARCH-06: la búsqueda manual «Buscar categoría...» tiene prioridad sobre el título y al limpiarla vuelve el orden por título", async () => {
  const pantalla = await abrir();
  pantalla.escribirTitulo("iPhone 13 Pro Max");
  await pantalla.abrirSelector();
  assert.ok(pantalla.opciones()[0]?.startsWith("Tecnología"));

  pantalla.escribirBusqueda("flores");
  assert.ok(pantalla.opciones()[0]?.startsWith("Flores"));

  pantalla.escribirBusqueda("");
  assert.ok(pantalla.opciones()[0]?.startsWith("Tecnología"));
});

test("SEARCH-06: con título vacío o ambiguo conserva el orden habitual", async () => {
  for (const titulo of ["", "Prueba"]) {
    const prod = await abrir();
    prod.escribirTitulo(titulo);
    await prod.abrirSelector();
    assert.ok(prod.opciones()[0]?.startsWith("Comida y Bebidas"), `${titulo} -> ${prod.opciones()[0]}`);

    const serv = await abrir();
    serv.cambiarTipo("servicio");
    serv.escribirTitulo(titulo);
    await serv.abrirSelector();
    assert.ok(serv.opciones()[0]?.startsWith("Servicios del Hogar"), `${titulo} -> ${serv.opciones()[0]}`);
  }
});

test("SEARCH-06: escribir el título antes de cambiar a Servicio local reordena correctamente sin etiquetas ni auto-selección", async () => {
  for (const [titulo, esperado] of [
    ["Clases de matemáticas", "Educación y Clases"],
    ["Aplicación de uñas", "Belleza y Cuidado Personal"],
  ] as const) {
    const pantalla = await abrir();
    pantalla.escribirTitulo(titulo);
    pantalla.cambiarTipo("servicio");
    await pantalla.abrirSelector();
    const opciones = pantalla.opciones();
    assert.ok(opciones[0]?.startsWith(esperado), `${titulo} -> ${opciones[0]}`);
    assert.equal(opciones.length, 27);
    assert.deepEqual(pantalla.elegidas(), []);
    assert.doesNotMatch(pantalla.texto(), /Recomendad[oa]s?/i);
  }
});

test("SEARCH-06: desambigua marcas transversales y calificativos en Producto físico", async () => {
  for (const [titulo, esperado] of [
    ["Refrigerador Samsung duplex", "Electrodomésticos"],
    ["Teclado mecánico Logitech", "Tecnología"],
    ["Guitarra eléctrica Fender", "Instrumentos Musicales"],
  ] as const) {
    const pantalla = await abrir();
    pantalla.escribirTitulo(titulo);
    await pantalla.abrirSelector();
    const opciones = pantalla.opciones();
    assert.ok(opciones[0]?.startsWith(esperado), `${titulo} -> ${opciones[0]}`);
    assert.equal(opciones.length, 34);
    assert.deepEqual(pantalla.elegidas(), []);
    assert.doesNotMatch(pantalla.texto(), /Recomendad[oa]s?/i);
  }
});
