/**
 * Quien sale de Publicar a medias encuentra al volver lo que había escrito: título, descripción, precio
 * y lo que eligió, menos las fotos y la ubicación. Se guarda en el teléfono, por cuenta, y dura un día. Se borra al publicar
 * y al empezar de nuevo. Si se cerró con el envío en camino, al volver se pregunta si quedó: si sí, el formulario
 * sale en blanco y lo dice; si no, se sigue con la misma publicación.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { CATEGORIES, UNIDADES_PRECIO } from "@vicino/shared";
import { crearAlmacenFalso } from "../../../lib/cuentas/pruebas-entorno";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { SIN_DETALLES } from "../../../lib/publicaciones/respaldo-de-publicar";

type Gancho = typeof import("./use-respaldo");
type Respaldo = typeof import("../../../lib/publicaciones/respaldo-de-publicar");
type Vuelta = ReturnType<Gancho["useRespaldo"]>;
type Categorias = { slug: string; is_primary: boolean }[];
type Elegido = Pick<Parameters<Gancho["useRespaldo"]>[0], "categories" | "tipo" | "modoPrecio" | "unidad" | "detalles">;

const HORA = 60 * 60 * 1000;
const COMIDA: Categorias = [{ slug: "comida", is_primary: true }];

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date("2026-12-22T18:00:00Z") }));
afterEach(() => mock.timers.reset());

/** El pintor no corre efectos: aquí corren después de pintar, y `salir` los limpia como al desmontar. */
function conEfectos() {
  const pintor = pintorDeCliente();
  const pendientes: (() => void)[] = [];
  const limpiezas: (() => void)[] = [];
  return {
    pintor,
    react: {
      ...pintor.react,
      useEffect: (efecto: () => void | (() => void), mira: unknown[]) => {
        const antes = (pintor.react.useRef as (inicial: unknown) => { current: unknown[] | null })(null);
        if (antes.current?.every((valor, i) => valor === mira[i])) return;
        antes.current = mira;
        pendientes.push(() => { const limpiar = efecto(); if (limpiar) limpiezas.push(limpiar); });
      },
    },
    correr: () => pendientes.splice(0).forEach((correr) => correr()),
    salir: () => limpiezas.splice(0).forEach((limpiar) => limpiar()),
  };
}

/** Lo que contesta la base cuando se pregunta por un envío: el renglón con su estatus, ninguno, o un error. */
type Consulta = { data: { estatus: string } | null; error: object | null };
const NO_SE_SABE: Consulta = { data: null, error: { message: "TypeError: Failed to fetch" } };
const NO_QUEDO: Consulta = { data: null, error: null };
const QUEDO = (estatus = "disponible"): Consulta => ({ data: { estatus }, error: null });
/** Deja llegar lo que ya contestó, sin mover el reloj. */
const llegar = async () => { for (let i = 0; i < 5; i++) await new Promise((listo) => setImmediate(listo)); };

/** El formulario abierto en un teléfono: el gancho de verdad con los tres campos y el almacén de mentira. */
async function abrir(telefono = crearAlmacenFalso(), { userId = "ana", activo = true, yaEscrito = "", laMismaPagina = undefined as Respaldo | undefined } = {}) {
  const campos: Record<string, { value: string; focus: () => void }> = {};
  for (const nombre of ["titulo", "descripcion", "precio"]) campos[nombre] = { value: "", focus: () => {} };
  campos.titulo!.value = yaEscrito;
  const documento = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const ventana = new EventTarget();
  const { pintor, react, correr, salir } = conEfectos();
  let guardados = 0;
  let pintadas = 0;
  const globales = {
    window: ventana, document: documento,
    localStorage: Object.assign(Object.create(telefono), { setItem: (clave: string, valor: string) => { guardados += 1; telefono.setItem(clave, valor); } }),
  };
  const respaldo = laMismaPagina ?? await cargarReal<Respaldo>("lib/publicaciones/respaldo-de-publicar.ts", { globales });
  const { useRespaldo } = await cargarReal<Gancho>("app/(marketplace)/vender/use-respaldo.ts", {
    stubs: { react, "@/lib/publicaciones/respaldo-de-publicar": respaldo },
    globales,
  });
  let elegido: Elegido = { categories: [], tipo: "producto", modoPrecio: "precio", unidad: null, detalles: SIN_DETALLES };
  const vista = pintor.montar(() => {
    pintadas += 1;
    return useRespaldo({
      formRef: { current: { elements: { namedItem: (nombre: string) => campos[nombre] } } as unknown as HTMLFormElement },
      userId, activo, ...elegido,
      poner: ({ categories, tipo, modoPrecio, unidad, detalles }) => { elegido = { categories, tipo: tipo ?? "producto", modoPrecio: modoPrecio ?? "precio", unidad, detalles }; },
    });
  }, {});
  const pintar = () => { const vuelta = vista.arbol() as Vuelta; correr(); return vuelta; };
  pintar();
  return {
    telefono,
    respaldo,
    vuelta: pintar,
    escribir(nombre: string, value: string) {
      campos[nombre]!.value = value;
      (vista.arbol() as Vuelta).alEscribir({ target: { name: nombre, value } } as never);
    },
    elegir(categories: Categorias, resto: Partial<Elegido> = {}) { elegido = { ...elegido, ...resto, categories }; pintar(); pintar(); },
    textos: () => Object.values(campos).map(({ value }) => value),
    categorias: () => elegido.categories,
    elegido: () => elegido,
    guardados: () => guardados,
    pintadas: () => pintadas,
    esconder() { documento.visibilityState = "hidden"; documento.dispatchEvent(new Event("visibilitychange")); },
    salir,
  };
}

/** Escribe algo en cada campo y sale tocando atrás. */
async function dejarAMedias(telefono = crearAlmacenFalso(), userId = "ana") {
  const formulario = await abrir(telefono, { userId });
  formulario.escribir("titulo", "Pan de muerto");
  formulario.escribir("descripcion", "Recién horneado");
  formulario.escribir("precio", "45.50");
  formulario.elegir(COMIDA);
  formulario.salir();
  return telefono;
}

test("al volver está lo que había escrito, y el aviso", async () => {
  const formulario = await abrir(await dejarAMedias());
  assert.deepEqual(formulario.textos(), ["Pan de muerto", "Recién horneado", "45.50"]);
  assert.deepEqual(formulario.categorias(), COMIDA);
  assert.equal(formulario.vuelta().recuperado, "repuesto");
});

test("dura 24 horas", async () => {
  const telefono = await dejarAMedias();
  mock.timers.setTime(Date.now() + 24 * HORA - 1);
  assert.equal((await abrir(telefono)).textos()[0], "Pan de muerto");
  mock.timers.setTime(Date.now() + 1);
  const tarde = await abrir(telefono);
  assert.deepEqual([tarde.textos(), tarde.vuelta().recuperado, telefono.datos.size], [["", "", ""], null, 0]);
});

test("cada cuenta recupera lo suyo", async () => {
  const telefono = await dejarAMedias();
  assert.deepEqual((await abrir(telefono, { userId: "beto" })).textos(), ["", "", ""]);
  await dejarAMedias(telefono, "beto");
  assert.equal(telefono.datos.size, 2);
});

test("vuelven el tipo y la forma de precio, y un valor que no se conoce se ignora", async () => {
  const formulario = await abrir();
  formulario.escribir("titulo", "Busco ayudante");
  formulario.elegir([{ slug: "otros", is_primary: true }], { tipo: "servicio", modoPrecio: "cotizacion" });
  formulario.salir();
  const { tipo, modoPrecio } = (await abrir(formulario.telefono)).elegido();
  assert.deepEqual([tipo, modoPrecio], ["servicio", "cotizacion"]);

  for (const unidad of UNIDADES_PRECIO) {
    formulario.elegir([], { unidad });
    mock.timers.tick(800);
    assert.equal((await abrir(formulario.telefono)).elegido().unidad, unidad);
  }

  const guardado = JSON.parse(formulario.telefono.getItem("vicino:publicar:ana") ?? "{}");
  formulario.telefono.setItem("vicino:publicar:ana", JSON.stringify({ ...guardado, tipo: "renta", modoPrecio: 7, unidad: "semana" }));
  const raro = (await abrir(formulario.telefono)).elegido();
  assert.deepEqual([raro.tipo, raro.modoPrecio, raro.unidad], ["producto", "precio", null]);
});

test("al abrir se borran los vencidos de cualquier cuenta, y nada más", async () => {
  const telefono = await dejarAMedias(await dejarAMedias(), "beto");
  mock.timers.setTime(Date.now() + 23 * HORA);
  await dejarAMedias(telefono, "caro");
  telefono.setItem("vicino:cuentas", "de la app");
  mock.timers.setTime(Date.now() + HORA);
  await abrir(telefono, { userId: "dani" });
  assert.deepEqual([...telefono.datos.keys()], ["vicino:publicar:caro", "vicino:cuentas"]);
});

test("escribir no pinta el formulario ni guarda en cada tecla", async () => {
  const formulario = await abrir();
  const antes = formulario.pintadas();
  for (let i = 1; i <= 200; i++) formulario.escribir("descripcion", "a".repeat(i));
  // `escribir` pinta una vez por llamada para tomar el manejador; el gancho no pide ninguna más.
  assert.equal(formulario.pintadas() - antes, 200);
  assert.equal(formulario.guardados(), 0);
  mock.timers.tick(800);
  assert.equal(formulario.guardados(), 1);
  assert.match([...formulario.telefono.datos.values()][0] ?? "", /"descripcion":"a{200}"/);
});

test("si el teléfono cierra la app, ya estaba guardado al esconderla", async () => {
  const formulario = await abrir();
  formulario.escribir("titulo", "Pan");
  formulario.esconder();
  assert.equal((await abrir(formulario.telefono)).textos()[0], "Pan");
});

test("al publicar se borra, y salir no lo vuelve a guardar", async () => {
  const formulario = await abrir();
  formulario.escribir("titulo", "Pan");
  formulario.vuelta().terminar();
  formulario.salir();
  mock.timers.tick(5_000);
  assert.equal(formulario.telefono.datos.size, 0);
});

test("después de salir de la cuenta ya no se guarda nada de lo que estaba abierto", async () => {
  const formulario = await abrir();
  const { apuntarEnvio, olvidarEnvio } = formulario.vuelta();
  formulario.escribir("titulo", "Pan de muerto");
  apuntarEnvio("00000000-0000-4000-8000-0000000000aa");
  formulario.escribir("precio", "45.50");
  formulario.respaldo.olvidarRespaldos();
  assert.equal(formulario.telefono.datos.size, 0);
  // La respuesta del envío y lo que faltaba por guardar llegan cuando ya salió.
  olvidarEnvio();
  formulario.salir();
  assert.equal(formulario.telefono.datos.size, 0);
  // Quien entra después en la misma página sí tiene su respaldo.
  const siguiente = await abrir(formulario.telefono, { userId: "beto", laMismaPagina: formulario.respaldo });
  siguiente.escribir("titulo", "Tamales");
  siguiente.salir();
  assert.deepEqual([...formulario.telefono.datos.keys()], ["vicino:publicar:beto"]);
});

test("«Empezar de nuevo» deja todo vacío y olvida lo guardado", async () => {
  const formulario = await abrir(await dejarAMedias());
  formulario.vuelta().empezarDeNuevo();
  formulario.vuelta();
  mock.timers.tick(5_000);
  formulario.salir();
  assert.deepEqual([formulario.textos(), formulario.categorias(), formulario.vuelta().recuperado, formulario.telefono.datos.size], [["", "", ""], [], null, 0]);
});

test("borrar a mano todo lo escrito tampoco deja un respaldo vacío", async () => {
  const formulario = await abrir(await dejarAMedias());
  for (const nombre of ["titulo", "descripcion", "precio"]) formulario.escribir(nombre, "");
  formulario.elegir([]);
  formulario.salir();
  assert.equal(formulario.telefono.datos.size, 0);
});

test("lo que alguien ya empezó a escribir no se pisa", async () => {
  const formulario = await abrir(await dejarAMedias(), { yaEscrito: "Otra cosa" });
  assert.deepEqual([formulario.textos(), formulario.vuelta().recuperado], [["Otra cosa", "", ""], null]);
  formulario.escribir("precio", "10");
  formulario.salir();
  assert.equal((await abrir(formulario.telefono)).textos().join("|"), "Otra cosa||10", "se guarda junto con lo que ya había en pantalla");
});

test("al recargar, si el navegador ya repuso el texto, vuelven también las categorías", async () => {
  const formulario = await abrir(await dejarAMedias(), { yaEscrito: "Pan de muerto" });
  assert.deepEqual([formulario.textos(), formulario.categorias()], [["Pan de muerto", "Recién horneado", "45.50"], COMIDA]);
});

test("al editar ni se lee ni se guarda", async () => {
  const telefono = await dejarAMedias();
  const formulario = await abrir(telefono, { activo: false });
  formulario.escribir("titulo", "Cambio");
  formulario.vuelta().terminar();
  formulario.salir();
  assert.equal(formulario.vuelta().recuperado, null);
  assert.match([...telefono.datos.values()][0] ?? "", /Pan de muerto/);
});

test("sin almacén, o con algo raro guardado, el formulario funciona igual", async () => {
  const bloqueado = Object.assign(crearAlmacenFalso(), { lanzar: true });
  const formulario = await abrir(bloqueado);
  formulario.escribir("titulo", "Pan");
  mock.timers.tick(800);
  formulario.vuelta().terminar();
  formulario.salir();
  for (const raro of ["no es json", "null", "7", '{"cuando":"ayer"}', `{"cuando":${Date.now()},"titulo":4,"categories":[null,{"slug":1}]}`]) {
    const telefono = crearAlmacenFalso();
    telefono.setItem("vicino:publicar:ana", raro);
    assert.deepEqual((await abrir(telefono)).textos(), ["", "", ""], raro);
  }
});

test("si ya no cabe la duda, no queda un respaldo que publicaría dos veces", async () => {
  const formulario = await abrir(await dejarAMedias());
  formulario.telefono.lleno = true;
  formulario.vuelta().apuntarEnvio("00000000-0000-4000-8000-0000000000aa");
  assert.equal(formulario.telefono.datos.size, 0);
});

// --- El formulario de verdad ------------------------------------------------

const CLAVE = "vicino:publicar:v1";
const ZONA = { lat: 19.04, lng: -98.21, etiqueta: "Zona de prueba" };
const redireccion = (destino: string) => Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${destino};307;` });
const PUBLICADA = () => { throw redireccion("/comida/pan-a1b2?from=publication&nueva=1"); };
const SIN_SESION = () => { throw redireccion("/login"); };
const CORTADA = () => { throw new TypeError("Failed to fetch"); };
const DE_OTRA_VERSION = () => { throw Object.assign(new Error("no existe"), { name: "UnrecognizedActionError" }); };
const RECHAZADA = () => ({ error: "Aviso sintético de la acción" });
/** La publicación quedó y falta algo para terminarla. */
const INCOMPLETA = () => ({ error: "Faltó algo", guardada: true });
const NO_CONTESTA = () => new Promise<never>(() => {});

/** Las props de los elementos que traen esa prop: hay botones y diálogos que no se ejecutan. */
function conProp(nodo: unknown, prop: string): Array<Record<string, unknown>> {
  if (Array.isArray(nodo)) return nodo.flatMap((hijo) => conProp(hijo, prop));
  if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return [];
  const props = (nodo as { props?: Record<string, unknown> }).props ?? {};
  return [...(prop in props ? [props] : []), ...conProp(props.children, prop)];
}

/**
 * El formulario real con su respaldo real en ese teléfono. Cada envío contesta lo siguiente de `respuestas`;
 * `consulta` es lo que contesta la base si se pregunta por un envío anterior.
 */
async function abrirPublicar(telefono = crearAlmacenFalso(), respuestas: Array<() => unknown> = [], consulta: Consulta | Promise<never> = NO_SE_SABE, yaEscrito = "") {
  const { pintor, react, correr, salir } = conEfectos();
  const textos: Record<string, { value: string; focus: () => void }> = {};
  for (const nombre of ["titulo", "descripcion", "precio"]) textos[nombre] = { value: "", focus: () => {} };
  textos.titulo!.value = yaEscrito;
  /** Los ids por los que se preguntó. */
  const preguntados: unknown[] = [];
  const publicaciones = { select: () => publicaciones, eq: (_columna: string, id: unknown) => { preguntados.push(id); return publicaciones; }, maybeSingle: async () => consulta };
  const recibidos: FormData[] = [];
  /** Lo que hay en el teléfono en el momento de mandar: si la app se cierra ahí, es lo que queda. */
  const alMandar: string[] = [];
  const subidas: string[] = [];
  const quitadas: string[] = [];
  /** Los campos que se trajeron a la vista, y los que tomaron el foco. */
  const traidos: string[] = [];
  let subidaLenta: Promise<void> | undefined;
  let envio: Promise<unknown> | undefined;
  const almacen = {
    upload: async (ruta: string) => { subidas.push(ruta); await subidaLenta; return { error: null }; },
    getPublicUrl: (ruta: string) => ({ data: { publicUrl: `https://proyecto.invalid/${ruta}` } }),
    remove: async (rutas: string[]) => { quitadas.push(...rutas); return { error: null }; },
  };
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: {
        ...react,
        startTransition: (accion: () => Promise<unknown>) => { envio = accion(); },
        useId: () => "id", useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/dynamic": { default: () => () => null },
      "@/lib/supabase/client": { createClient: () => ({ storage: { from: () => almacen }, from: () => publicaciones }) },
      "./actions": {
        createProduct: async (formData: FormData) => {
          recibidos.push(formData);
          alMandar.push(telefono.datos.get(CLAVE) ?? "");
          return respuestas.shift()?.();
        },
      },
    },
    aislarEntrada: { reales: ["./por-que-se-cobra", "./renta-o-inmueble", "./use-respaldo", "@/lib/publicaciones/quedo-publicada", "@vicino/shared", "@/lib/accion-de-otra-version", "@/lib/auth/con-tope", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/next-navigation-error", "@/lib/utils"] },
    globales: {
      localStorage: telefono, document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
      window: Object.assign(new EventTarget(), { location: {} }),
      FormData: class {
        constructor() {
          const datos = new FormData();
          for (const { props } of buscarElementos(pintado.arbol(), "input")) {
            if (props?.name && (props.type !== "radio" || props.checked)) datos.set(String(props.name), String(props.value ?? ""));
          }
          for (const [nombre, { value }] of Object.entries(textos)) datos.set(nombre, value);
          return datos;
        }
      },
    },
  });
  const pintado = pintor.montar(ProductForm, { userId: "v1", mode: "create", decimalesAproximada: 2, ubicacionAnterior: ZONA });
  const formularioDelArbol = () => buscarElementos(pintado.arbol(), "form")[0];
  const pintar = () => {
    const ref = formularioDelArbol()?.props?.ref as { current: unknown };
    ref.current = {
      elements: { namedItem: (nombre: string) => textos[nombre] },
      querySelector: (cual: string) => ({ scrollIntoView: () => { traidos.push(cual); }, focus: () => { traidos.push(`foco ${cual}`); } }),
    };
    correr();
    return pintado.arbol();
  };
  pintar();
  pintar();
  await llegar();
  pintar();
  const boton = (texto: string) => conProp(pintado.arbol(), "onClick").find(({ children }) => textoDe(children) === texto);
  const esperar = () => envio?.catch(() => {});
  return {
    telefono, recibidos, alMandar, subidas, quitadas, traidos, textos, preguntados, pintar, salir, boton, esperar,
    guardado: () => JSON.parse(telefono.datos.get(CLAVE) ?? "null") as Record<string, unknown> | null,
    escribir(nombre: string, value: string) {
      textos[nombre]!.value = value;
      (formularioDelArbol()?.props?.onInput as (evento: object) => void)({ target: { name: nombre, value } });
    },
    cambiarPrecio: (value: string, cual = "modo_precio") => {
      const selector = buscarElementos(pintado.arbol(), "select").find(({ props }) => props?.id === cual);
      (selector?.props?.onChange as (evento: object) => void)({ target: { value } });
      pintar();
    },
    elegirTipo: (value: string) => {
      const opcion = buscarElementos(pintado.arbol(), "input").find(({ props }) => props?.name === "tipo" && props.value === value);
      (opcion?.props?.onChange as () => void)();
      pintar();
    },
    elegirCategoria: async (texto: string) => {
      await pintado.tocar(pintado.botones().find((nombre) => /una categoría|otra categoría/.test(nombre))!);
      await pintado.tocar(pintado.botones().find((nombre) => nombre.startsWith(texto))!);
      pintar();
    },
    ponerUbicacion: () => pintado.tocar(pintado.botones().find((nombre) => nombre.startsWith("Usar la ubicación de tu última publicación"))!),
    agregarFoto: () => {
      const [recortador] = conProp(pintado.arbol(), "onCropComplete");
      (recortador?.onCropComplete as (resultado: object) => void)({ type: "image", blob: new Blob(["foto"], { type: "image/jpeg" }) });
    },
    fotos: () => conProp(pintado.arbol(), "onRemove").length,
    dias: () => conProp(pintado.arbol(), "onElegir")[0] as { elegidos: number[] | null; onElegir(dias: number[] | null): void } | undefined,
    subirLento: () => { let soltar = () => {}; subidaLenta = new Promise((listo) => { soltar = listo; }); return () => { subidaLenta = undefined; soltar(); }; },
    campo: (nombre: string) => buscarElementos(pintado.arbol(), "input").filter(({ props }) => props?.name === nombre && (props.type !== "radio" || props.checked)).map(({ props }) => props?.value)[0],
    tipoFijo: () => buscarElementos(pintado.arbol(), "input").some(({ props }) => props?.name === "tipo" && props.type === "hidden"),
    aviso: () => textoDe(conProp(pintado.arbol(), "role").filter(({ role, className }) => role === "status" && /card-2/.test(String(className))).map(({ children }) => children)),
    error: () => textoDe(conProp(pintado.arbol(), "role").find(({ role }) => role === "alert")?.children),
    enlace: () => conProp(pintado.arbol(), "href").find(({ children }) => textoDe(children) === "Ver mis publicaciones")?.href,
    leer: () => textoDe(pintado.arbol()),
    empezarDeNuevo: async () => { await pintado.tocar("Empezar de nuevo"); pintar(); pintar(); },
    empezarAEnviar() { (formularioDelArbol()?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => {}, currentTarget: null }); },
    /** Toca Publicar y, si pregunta por la foto, responde que así. */
    async enviar() {
      this.empezarAEnviar();
      await esperar();
      if (conProp(pintado.arbol(), "onOpenChange").some(({ open }) => open === true)) {
        (boton("Publicar así")?.onClick as () => void)();
        await esperar();
      }
      pintar();
    },
  };
}

/** Un producto listo para mandarse, sin foto. */
async function listoParaPublicar(respuestas: Array<() => unknown>, telefono = crearAlmacenFalso()) {
  const formulario = await abrirPublicar(telefono, respuestas);
  formulario.escribir("titulo", "Pan de muerto");
  formulario.escribir("precio", "45.50");
  await formulario.elegirCategoria("Comida");
  await formulario.ponerUbicacion();
  return formulario;
}

/** El teléfono tal como queda si la app se cierra con la petición en camino. */
async function cerradaAlMandar() {
  const formulario = await listoParaPublicar([PUBLICADA]);
  await formulario.enviar();
  const telefono = crearAlmacenFalso();
  telefono.setItem(CLAVE, formulario.alMandar[0]!);
  return { telefono, id: formulario.recibidos[0]!.get("publicacion_id") };
}

test("se borra cuando ya se publicó, no cuando la sesión se venció", async () => {
  const publicada = await listoParaPublicar([PUBLICADA]);
  await publicada.enviar();
  publicada.salir();
  assert.deepEqual([publicada.recibidos.length, publicada.guardado()], [1, null]);

  const sinSesion = await listoParaPublicar([SIN_SESION]);
  await sinSesion.enviar();
  sinSesion.salir();
  assert.deepEqual([sinSesion.recibidos.length, sinSesion.guardado()?.titulo, sinSesion.guardado()?.enDuda], [1, "Pan de muerto", null]);
});

test("si contesta después del tope, y ya salió, también se borra", async () => {
  let contestar = () => {};
  const formulario = await listoParaPublicar([() => new Promise((_, rechazar) => { contestar = () => rechazar(redireccion("/comida/pan-a1b2?from=publication")); })]);
  formulario.agregarFoto();
  formulario.empezarAEnviar();
  await new Promise(setImmediate);
  mock.timers.tick(60_000);
  await formulario.esperar();
  assert.match(formulario.error(), /No pudimos confirmar si se publicó/);
  assert.equal(typeof formulario.guardado()?.enDuda, "string");
  contestar();
  await new Promise(setImmediate);
  assert.equal(formulario.guardado(), null);
});

test("las categorías de un servicio vuelven con su tipo aunque el tipo no se haya guardado", async () => {
  const servicio = CATEGORIES.find(({ type }) => type === "servicio")!;
  const guardadas = [{ slug: servicio.slug, is_primary: true }];
  const telefono = crearAlmacenFalso();
  telefono.setItem(CLAVE, JSON.stringify({ titulo: "Clases", categories: guardadas, cuando: Date.now() }));
  const formulario = await abrirPublicar(telefono);
  assert.deepEqual([formulario.campo("tipo"), formulario.campo("categories")], ["servicio", JSON.stringify(guardadas)]);
});

test("un borrador de Inmuebles, también uno de antes, abre en «Renta o inmueble»; lo que se guarda no cambió", async () => {
  /** El texto de la opción marcada. */
  const marcada = (formulario: Awaited<ReturnType<typeof abrirPublicar>>) => buscarElementos(formulario.pintar(), "label")
    .filter((etiqueta) => buscarElementos(etiqueta, "input").some(({ props }) => props?.name === "tipo" && props.checked)).map(textoDe).join();
  const inmueble = [{ slug: "inmuebles", is_primary: true }];
  for (const tipo of ["servicio", undefined]) {
    const telefono = crearAlmacenFalso();
    telefono.setItem(CLAVE, JSON.stringify({ titulo: "Cuarto", categories: inmueble, tipo, cuando: Date.now() }));
    const formulario = await abrirPublicar(telefono);
    assert.match(marcada(formulario), /^Renta o inmueble/);
    assert.equal(formulario.textos.titulo?.value, "Cuarto");
  }

  // La web anterior tiene que poder abrir el que se guarda ahora.
  const formulario = await abrirPublicar();
  const opciones = buscarElementos(formulario.pintar(), "label").filter((etiqueta) => textoDe(etiqueta).startsWith("Renta o inmueble"));
  (buscarElementos(opciones, "input")[0]?.props?.onChange as () => void)();
  formulario.pintar();
  formulario.salir();
  const { cuando, ...guardado } = formulario.guardado()!;
  assert.equal(typeof cuando, "number");
  assert.deepEqual(guardado, { titulo: "", descripcion: "", precio: "", categories: inmueble, tipo: "servicio", modoPrecio: "precio", unidad: null, detalles: SIN_DETALLES, enDuda: null });
});

test("por qué se cobra vuelve con el borrador, y uno de antes abre sin elegir ninguna", async () => {
  const formulario = await listoParaPublicar([PUBLICADA]);
  formulario.cambiarPrecio("kilo", "unidad_precio");
  formulario.salir();
  const otraVez = await abrirPublicar(formulario.telefono, [PUBLICADA]);
  assert.equal(otraVez.campo("unidad_precio"), "kilo");
  await otraVez.ponerUbicacion();
  await otraVez.enviar();
  assert.deepEqual([otraVez.recibidos[0]?.get("precio"), otraVez.recibidos[0]?.get("unidad_precio")], ["45.50", "kilo"]);

  const telefono = crearAlmacenFalso();
  telefono.setItem(CLAVE, JSON.stringify({ titulo: "Pan", precio: "45.50", categories: [], tipo: "producto", modoPrecio: "precio", enDuda: null, cuando: Date.now() }));
  const deAntes = await abrirPublicar(telefono);
  assert.deepEqual([deAntes.textos.precio?.value, deAntes.campo("unidad_precio")], ["45.50", ""]);

  const vacio = await abrirPublicar(formulario.telefono);
  vacio.cambiarPrecio("kilo", "unidad_precio");
  vacio.escribir("titulo", "Fresas");
  mock.timers.tick(800);
  await (await abrirPublicar(vacio.telefono)).empezarDeNuevo();
  assert.equal(vacio.guardado(), null);
});

test("un servicio en «Otros» y una cotización vuelven como estaban, y el aviso dice qué falta", async () => {
  const formulario = await abrirPublicar();
  formulario.escribir("titulo", "Afino pianos");
  formulario.elegirTipo("servicio");
  await formulario.elegirCategoria("Otros");
  formulario.cambiarPrecio("cotizacion");
  formulario.salir();
  const otraVez = await abrirPublicar(formulario.telefono);
  assert.deepEqual([otraVez.campo("tipo"), otraVez.campo("modo_precio"), otraVez.tipoFijo()], ["servicio", "cotizacion", false]);
  assert.match(otraVez.aviso(), /^Recuperamos lo que habías escrito\. Vuelve a poner las fotos y la ubicación\.Empezar de nuevo$/);
});

test("lo demás que eligió también vuelve: estado, color, negociable, entrega y citas", async () => {
  const formulario = await abrirPublicar();
  formulario.escribir("titulo", "Bicicleta");
  formulario.cambiarPrecio("bueno", "estado");
  formulario.cambiarPrecio("entrega_domicilio", "tipo_entrega");
  const color = buscarElementos(formulario.pintar(), "input").find(({ props }) => props?.id === "color");
  (color?.props?.onChange as (evento: object) => void)({ target: { value: "Azul marino" } });
  formulario.pintar();
  formulario.salir();
  // Lo que solo se toca con otros controles, tal como queda guardado.
  const respaldo = formulario.guardado()!;
  assert.deepEqual(respaldo.detalles, { ...SIN_DETALLES, estado: "bueno", color: "Azul marino", entrega: "entrega_domicilio" });
  const detalles = { estado: "bueno", color: "Azul marino", negociable: true, entrega: "entrega_domicilio", citas: true, empiezan: "10:30", terminan: "14:00", duran: "30", dias: [1, 3] };
  formulario.telefono.setItem(CLAVE, JSON.stringify({ ...respaldo, detalles }));

  const lista = (vista: Awaited<ReturnType<typeof abrirPublicar>>, id: string) => buscarElementos(vista.pintar(), "select").find(({ props }) => props?.id === id)?.props?.value;
  const otraVez = await abrirPublicar(formulario.telefono);
  assert.deepEqual([lista(otraVez, "estado"), otraVez.campo("color"), otraVez.campo("precio_negociable"), lista(otraVez, "tipo_entrega")], ["bueno", "Azul marino", "true", "entrega_domicilio"]);

  formulario.telefono.setItem(CLAVE, JSON.stringify({ ...respaldo, tipo: "servicio", detalles }));
  const servicio = await abrirPublicar(formulario.telefono);
  assert.deepEqual(
    [servicio.campo("allow_appointments"), lista(servicio, "appointment_start_time"), lista(servicio, "appointment_end_time"), lista(servicio, "appointment_duration_minutes"), servicio.dias()?.elegidos],
    ["true", "10:30", "14:00", "30", [1, 3]],
  );

  await otraVez.empezarDeNuevo();
  assert.deepEqual([lista(otraVez, "estado"), otraVez.campo("color"), otraVez.campo("precio_negociable"), otraVez.guardado()], ["", "", "false", null]);
});

test("un detalle guardado que no se conoce vuelve como sin tocar", async () => {
  const telefono = crearAlmacenFalso();
  telefono.setItem("vicino:publicar:ana", JSON.stringify({ titulo: "Pan", cuando: Date.now(), detalles: { estado: "roto", color: 7, negociable: "si", entrega: 1, citas: "si", empiezan: "9", terminan: "25:00", duran: "7", dias: [0, 9] } }));
  assert.deepEqual((await abrir(telefono)).elegido().detalles, SIN_DETALLES);
});

test("lo que falta se dice y se trae a la vista", async () => {
  const formulario = await abrirPublicar();
  formulario.escribir("titulo", "   ");
  formulario.escribir("precio", "45");
  const tocarPublicar = async () => {
    formulario.traidos.length = 0;
    await formulario.enviar();
    return [formulario.error().replace("⚠️ ", ""), ...formulario.traidos];
  };
  assert.deepEqual(await tocarPublicar(), ["Selecciona una ubicación en el mapa para tu publicación", "#aviso-ubicacion", "foco #aviso-ubicacion"]);
  await formulario.ponerUbicacion();
  assert.deepEqual(await tocarPublicar(), ["Selecciona al menos una categoría", "#categorias", "foco #categorias"]);
  await formulario.elegirCategoria("Comida");
  const elTitulo = ["Escribe el título: mínimo 3 letras.", "#titulo", "foco #titulo"];
  assert.deepEqual(await tocarPublicar(), elTitulo);
  assert.deepEqual(await tocarPublicar(), elTitulo, "cada vez que se toca");
  assert.equal(formulario.recibidos.length, 0);
});

test("una reservación vuelve con sus citas encendidas", async () => {
  const formulario = await abrirPublicar();
  formulario.escribir("titulo", "Corte de pelo");
  formulario.elegirTipo("servicio");
  formulario.cambiarPrecio("reservacion");
  formulario.salir();
  const otraVez = await abrirPublicar(formulario.telefono);
  assert.deepEqual([otraVez.campo("modo_precio"), otraVez.campo("allow_appointments")], ["reservacion", "true"]);
});

test("si aquel envío sí quedó, el formulario sale en blanco y lo dice: lo que sigue es otra publicación", async () => {
  const { telefono, id } = await cerradaAlMandar();
  const otraVez = await abrirPublicar(telefono, [CORTADA], QUEDO());
  assert.deepEqual(otraVez.preguntados, [id]);
  assert.match(otraVez.aviso(), /^Lo último que mandaste sí se publicó\. Aquí puedes hacer otra publicación\.Ver mis publicaciones$/);
  assert.equal(otraVez.enlace(), "/perfil?tab=products");
  assert.deepEqual([otraVez.textos.titulo?.value, otraVez.textos.precio?.value, otraVez.campo("categories"), otraVez.guardado()], ["", "", "[]", null]);

  otraVez.escribir("titulo", "Atole");
  otraVez.escribir("precio", "20");
  await otraVez.elegirCategoria("Comida");
  await otraVez.ponerUbicacion();
  await otraVez.enviar();
  assert.notEqual(otraVez.recibidos[0]?.get("publicacion_id"), id);
  assert.equal(otraVez.recibidos[0]?.get("recuperado"), null);
  assert.equal(otraVez.aviso(), "", "lo último que mandó ya es otra cosa, y de esa no se sabe");
});

test("si no quedó, vuelve lo escrito sin mandarle a revisar nada, y sigue siendo la misma publicación", async () => {
  const { telefono, id } = await cerradaAlMandar();
  const otraVez = await abrirPublicar(telefono, [PUBLICADA], NO_QUEDO);
  assert.match(otraVez.aviso(), /^Recuperamos lo que habías escrito\. Vuelve a poner las fotos y la ubicación\.Empezar de nuevo$/);
  assert.deepEqual([otraVez.textos.titulo?.value, otraVez.tipoFijo()], ["Pan de muerto", false]);
  await otraVez.ponerUbicacion();
  await otraVez.enviar();
  // Con el mismo id: aquel envío todavía podía estar guardándose cuando se preguntó.
  assert.deepEqual([otraVez.recibidos[0]?.get("publicacion_id"), otraVez.recibidos[0]?.get("recuperado")], [id, "1"]);
});

test("si quedó pero la eliminó, lo escrito sirve para publicarla otra vez", async () => {
  const { telefono, id } = await cerradaAlMandar();
  const otraVez = await abrirPublicar(telefono, [PUBLICADA], QUEDO("eliminado"));
  assert.match(otraVez.aviso(), /^Recuperamos lo que habías escrito\. Vuelve a poner/);
  await otraVez.ponerUbicacion();
  await otraVez.enviar();
  assert.equal(otraVez.recibidos.length, 1);
  assert.notEqual(otraVez.recibidos[0]?.get("publicacion_id"), id);
});

test("mientras se pregunta lo dice, y si no contestan sigue con la duda", async () => {
  const { telefono } = await cerradaAlMandar();
  const otraVez = await abrirPublicar(telefono, [], new Promise<never>(() => {}));
  assert.equal(otraVez.aviso(), "Un momento: vemos si lo último que mandaste se publicó.");
  assert.equal(otraVez.textos.titulo?.value, "");
  mock.timers.tick(6_000);
  await llegar();
  otraVez.pintar();
  assert.match(otraVez.aviso(), /no pudimos ver si ya se publicó/);
  assert.equal(otraVez.textos.titulo?.value, "Pan de muerto");
});

test("quien ya empezó a escribir otra cosa no la pierde, y se entera de que la anterior salió", async () => {
  const { telefono } = await cerradaAlMandar();
  const otraVez = await abrirPublicar(telefono, [], QUEDO(), "Atole");
  assert.match(otraVez.aviso(), /^Lo último que mandaste sí se publicó\./);
  assert.deepEqual([otraVez.textos.titulo?.value, otraVez.guardado()?.titulo, otraVez.guardado()?.enDuda], ["Atole", "Atole", null]);
});

test("volver a entrar sin escribir nada no alarga las 24 horas", async () => {
  const formulario = await listoParaPublicar([]);
  formulario.salir();
  const cuando = formulario.guardado()?.cuando;
  mock.timers.setTime(Date.now() + 23 * HORA);
  const otraVez = await abrirPublicar(formulario.telefono);
  mock.timers.tick(5_000);
  otraVez.salir();
  assert.deepEqual([otraVez.textos.titulo?.value, otraVez.guardado()?.cuando], ["Pan de muerto", cuando]);
});

test("si el teléfono cierra la app con el envío en camino y no se sabe si quedó, al volver manda la misma publicación", async () => {
  const { telefono, id } = await cerradaAlMandar();
  const otraVez = await abrirPublicar(telefono, [CORTADA, PUBLICADA]);
  assert.match(otraVez.aviso(), /^Recuperamos lo que habías escrito, pero no pudimos ver si ya se publicó\. Revisa tus publicaciones: si ya está, toca «Empezar de nuevo»\. Si no, vuelve a poner las fotos y la ubicación\./);
  assert.equal(otraVez.enlace(), "/perfil?tab=products");
  assert.ok(otraVez.tipoFijo(), "el tipo no cambia después de publicar");
  assert.match(otraVez.leer(), /Para elegir otro, toca «Empezar de nuevo»\./);

  await otraVez.ponerUbicacion();
  await otraVez.enviar();
  await otraVez.enviar();
  assert.deepEqual(otraVez.recibidos.map((envio) => [envio.get("publicacion_id"), envio.get("recuperado")]), [[id, "1"], [id, "1"]]);
  assert.equal(otraVez.guardado(), null, "publicada, ya no queda nada");
});

test("si no llegó la respuesta se queda la duda, con el mismo id", async () => {
  const formulario = await listoParaPublicar([CORTADA]);
  await formulario.enviar();
  formulario.salir();
  assert.equal(formulario.guardado()?.enDuda, formulario.recibidos[0]?.get("publicacion_id"));
  assert.equal(formulario.recibidos[0]?.get("recuperado"), null, "aquí está todo lo que puso");
  assert.match((await abrirPublicar(formulario.telefono)).aviso(), /no pudimos ver si ya se publicó/);
});

test("si el servidor contestó que no, o ni corrió, no queda duda; la de un envío anterior sí", async () => {
  for (const respuesta of [RECHAZADA, DE_OTRA_VERSION]) {
    const sinDuda = await listoParaPublicar([respuesta]);
    await sinDuda.enviar();
    assert.match(sinDuda.alMandar[0] ?? "", /"enDuda":"[0-9a-f-]{36}"/);
    assert.deepEqual([sinDuda.guardado()?.titulo, sinDuda.guardado()?.enDuda], ["Pan de muerto", null]);

    const conDuda = await listoParaPublicar([CORTADA, respuesta]);
    await conDuda.enviar();
    await conDuda.enviar();
    assert.equal(conDuda.guardado()?.enDuda, conDuda.recibidos[0]?.get("publicacion_id"));
  }
});

test("si quedó y falta algo, sigue apuntada: otro toque la termina, y si sale antes, al volver se entera de que salió", async () => {
  const formulario = await listoParaPublicar([INCOMPLETA, RECHAZADA, PUBLICADA]);
  await formulario.enviar();
  const id = formulario.recibidos[0]?.get("publicacion_id");
  assert.match(formulario.error(), /Faltó algo$/);
  assert.equal(formulario.guardado()?.enDuda, id);
  const telefono = crearAlmacenFalso();
  telefono.setItem(CLAVE, formulario.telefono.datos.get(CLAVE)!);
  assert.match((await abrirPublicar(telefono, [], QUEDO())).aviso(), /^Lo último que mandaste sí se publicó\./);

  // Un aviso posterior no la olvida: la publicación sigue ahí.
  await formulario.enviar();
  assert.equal(formulario.guardado()?.enDuda, id);
  await formulario.enviar();
  assert.deepEqual(formulario.recibidos.map((envio) => envio.get("publicacion_id")), [id, id, id]);
  assert.equal(formulario.guardado(), null, "terminada, ya no queda nada");
});

test("«Empezar de nuevo» es otra publicación: ni el id, ni las fotos, ni el aviso de la anterior", async () => {
  const { telefono, id } = await cerradaAlMandar();
  const formulario = await abrirPublicar(telefono, [CORTADA, RECHAZADA]);
  await formulario.ponerUbicacion();
  formulario.agregarFoto();
  await formulario.enviar();
  assert.deepEqual([formulario.fotos(), formulario.subidas.length], [1, 1]);
  assert.match(formulario.error(), /No pudimos confirmar/);

  await formulario.empezarDeNuevo();
  assert.deepEqual([formulario.fotos(), formulario.error(), formulario.aviso(), formulario.tipoFijo(), formulario.guardado()], [0, "", "", false, null]);

  formulario.escribir("titulo", "Atole");
  formulario.escribir("precio", "20");
  await formulario.elegirCategoria("Comida");
  formulario.agregarFoto();
  await formulario.enviar();
  const segundo = formulario.recibidos[1]!;
  assert.notEqual(segundo.get("publicacion_id"), id);
  assert.equal(segundo.get("recuperado"), null);
  assert.deepEqual(formulario.quitadas, [formulario.subidas[1]], "la foto de la anterior no se borra: puede estar publicada");
});

test("«Empezar de nuevo» también olvida que la anterior salió: de la nueva no se sabe hasta que contesten", async () => {
  const { telefono } = await cerradaAlMandar();
  const formulario = await abrirPublicar(telefono, [INCOMPLETA, CORTADA], NO_QUEDO);
  await formulario.ponerUbicacion();
  await formulario.enviar();
  assert.match(formulario.leer(), /No se puede cambiar después de publicar\./);

  await formulario.empezarDeNuevo();
  assert.equal(formulario.tipoFijo(), false);
  formulario.escribir("titulo", "Atole");
  formulario.escribir("precio", "20");
  await formulario.elegirCategoria("Comida");
  await formulario.enviar();
  assert.equal(new Set(formulario.recibidos.map((envio) => envio.get("publicacion_id"))).size, 2);
  assert.match(formulario.leer(), /Puede que ya se haya publicado así/);
});

test("«Empezar de nuevo» vuelve a encender los días que se habían apagado", async () => {
  const conCitas = (formulario: Awaited<ReturnType<typeof abrirPublicar>>) => {
    formulario.escribir("titulo", "Corte de pelo");
    formulario.elegirTipo("servicio");
    formulario.cambiarPrecio("reservacion");
  };
  const anterior = await abrirPublicar();
  conCitas(anterior);
  anterior.salir();
  const formulario = await abrirPublicar(anterior.telefono);
  formulario.dias()!.onElegir([1, 2, 3, 4, 5]);
  assert.deepEqual(formulario.dias()!.elegidos, [1, 2, 3, 4, 5]);
  await formulario.empezarDeNuevo();
  assert.equal(formulario.dias(), undefined, "sin citas no se preguntan");
  conCitas(formulario);
  assert.equal(formulario.dias()!.elegidos, null);
});

test("una foto que termina de subir después de «Empezar de nuevo» no cuenta para la nueva", async () => {
  const { telefono } = await cerradaAlMandar();
  const formulario = await abrirPublicar(telefono, [RECHAZADA]);
  const soltar = formulario.subirLento();
  await formulario.ponerUbicacion();
  formulario.agregarFoto();
  formulario.empezarAEnviar();
  await new Promise(setImmediate);
  mock.timers.tick(90_000);
  await formulario.esperar();
  await formulario.empezarDeNuevo();
  soltar();
  await new Promise(setImmediate);

  formulario.escribir("titulo", "Atole");
  formulario.escribir("precio", "20");
  await formulario.elegirCategoria("Comida");
  await formulario.enviar();
  assert.deepEqual([formulario.recibidos.length, formulario.quitadas], [1, []]);
});

test("mientras se envía, «Empezar de nuevo» está apagado", async () => {
  const { telefono } = await cerradaAlMandar();
  const formulario = await abrirPublicar(telefono, [NO_CONTESTA]);
  await formulario.ponerUbicacion();
  formulario.agregarFoto();
  assert.equal(formulario.boton("Empezar de nuevo")?.disabled, false);
  formulario.empezarAEnviar();
  await new Promise(setImmediate);
  assert.equal(formulario.boton("Empezar de nuevo")?.disabled, true);
});

test("sin almacén se publica igual que siempre", async () => {
  const telefono = Object.assign(crearAlmacenFalso(), { lanzar: true });
  const formulario = await listoParaPublicar([RECHAZADA, PUBLICADA], telefono);
  await formulario.enviar();
  assert.match(formulario.error(), /Aviso sintético/);
  await formulario.enviar();
  const [uno, dos] = formulario.recibidos.map((envio) => envio.get("publicacion_id"));
  assert.ok(uno && uno === dos);
});
