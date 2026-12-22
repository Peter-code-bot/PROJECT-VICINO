/**
 * Quien sale de Publicar a medias encuentra al volver lo que había escrito: título, descripción, precio y
 * categorías. Se guarda en el teléfono, por cuenta, y dura un día. Se borra al publicar y al empezar de nuevo.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { CATEGORIES } from "@vicino/shared";
import { crearAlmacenFalso } from "../../../lib/cuentas/pruebas-entorno";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

type Gancho = typeof import("./use-respaldo");
type Vuelta = ReturnType<Gancho["useRespaldo"]>;
type Categorias = { slug: string; is_primary: boolean }[];

const HORA = 60 * 60 * 1000;
const COMIDA: Categorias = [{ slug: "comida", is_primary: true }];

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date("2026-12-22T18:00:00Z") }));
afterEach(() => mock.timers.reset());

/** El formulario abierto en un teléfono: el gancho de verdad con los tres campos y el almacén de mentira. */
async function abrir(telefono = crearAlmacenFalso(), { userId = "ana", activo = true, yaEscrito = "" } = {}) {
  const campos: Record<string, { value: string; focus: () => void }> = {};
  for (const nombre of ["titulo", "descripcion", "precio"]) campos[nombre] = { value: "", focus: () => {} };
  campos.titulo!.value = yaEscrito;
  const documento = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const ventana = new EventTarget();
  const pintor = pintorDeCliente();
  const pendientes: (() => void)[] = [];
  const limpiezas: (() => void)[] = [];
  let guardados = 0;
  let pintadas = 0;
  const { useRespaldo } = await cargarReal<Gancho>("app/(marketplace)/vender/use-respaldo.ts", {
    stubs: {
      react: {
        ...pintor.react,
        useEffect: (efecto: () => void | (() => void), mira: unknown[]) => {
          const antes = (pintor.react.useRef as (inicial: unknown) => { current: unknown[] | null })(null);
          if (antes.current?.every((valor, i) => valor === mira[i])) return;
          antes.current = mira;
          pendientes.push(() => { const limpiar = efecto(); if (limpiar) limpiezas.push(limpiar); });
        },
      },
    },
    globales: {
      window: ventana, document: documento,
      localStorage: { ...telefono, setItem: (clave: string, valor: string) => { guardados += 1; telefono.setItem(clave, valor); } },
    },
  });
  let categories: Categorias = [];
  const vista = pintor.montar(() => {
    pintadas += 1;
    return useRespaldo({
      formRef: { current: { elements: { namedItem: (nombre: string) => campos[nombre] } } as unknown as HTMLFormElement },
      userId, activo, categories, ponerCategorias: (nuevas) => { categories = nuevas; },
    });
  }, {});
  const pintar = () => { const vuelta = vista.arbol() as Vuelta; pendientes.splice(0).forEach((correr) => correr()); return vuelta; };
  pintar();
  return {
    telefono,
    vuelta: pintar,
    escribir(nombre: string, value: string) {
      campos[nombre]!.value = value;
      (vista.arbol() as Vuelta).alEscribir({ target: { name: nombre, value } } as never);
    },
    elegir(nuevas: Categorias) { categories = nuevas; pintar(); pintar(); },
    textos: () => Object.values(campos).map(({ value }) => value),
    categorias: () => categories,
    guardados: () => guardados,
    pintadas: () => pintadas,
    esconder() { documento.visibilityState = "hidden"; documento.dispatchEvent(new Event("visibilitychange")); },
    salir() { limpiezas.splice(0).forEach((limpiar) => limpiar()); },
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
  assert.equal(formulario.vuelta().recuperado, "si");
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

// --- El formulario de verdad ------------------------------------------------

const VALORES = {
  id: "p1", titulo: "Pan de prueba", descripcion: "", precio: 25, tipo: "producto", tipo_entrega: "punto_encuentro",
  categories: COMIDA, ubicacion: "Zona de prueba", ubicacion_lat: 19.04, ubicacion_lng: -98.21, galeria_imagenes: [],
};
const redireccion = (destino: string) => Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${destino};307;` });

/** Manda el formulario real; `lanza` es lo que hace la acción. Devuelve lo que se le pidió al respaldo. */
async function publicar(lanza: Error, respaldadas?: Categorias) {
  const pedido: string[] = [];
  const pintor = pintorDeCliente();
  let envio: Promise<unknown> | undefined;
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: {
        ...pintor.react,
        startTransition: (accion: () => Promise<unknown>) => { envio = accion(); },
        useId: () => "id", useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/dynamic": { default: () => () => null },
      "@/lib/supabase/client": { createClient: () => ({ storage: { from: () => ({}) } }) },
      "./actions": { createProduct: async () => { throw lanza; } },
      "./use-respaldo": { useRespaldo: ({ ponerCategorias }: { ponerCategorias: (guardadas: Categorias) => void }) => ({ recuperado: "con duda", empezarDeNuevo: () => ponerCategorias(respaldadas ?? []), terminar: () => pedido.push("terminar"), quedoLaDuda: () => pedido.push("duda") }) },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/accion-de-otra-version", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/next-navigation-error", "@/lib/utils"] },
    globales: { FormData: class { constructor() { return new FormData(); } }, window: { location: {} } },
  });
  const pintado = pintor.montar(ProductForm, { userId: "v1", mode: "create", decimalesAproximada: 2, initialValues: VALORES });
  const aviso = textoDe(buscarElementos(pintado.arbol(), "div").find(({ props }) => props?.role === "status") as never);
  if (respaldadas) await pintado.tocar("Empezar de nuevo");
  const [formulario] = buscarElementos(pintado.arbol(), "form");
  const campos = buscarElementos(pintado.arbol(), "input");
  const tipo = campos.find(({ props }) => props?.name === "tipo" && props.checked)?.props?.value;
  const categories = campos.find(({ props }) => props?.name === "categories")?.props?.value;
  (formulario?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => {}, currentTarget: null });
  await envio?.catch(() => {});
  return { pedido, aviso, tipo, categories };
}

test("se borra cuando ya se publicó, no cuando la sesión se venció", async () => {
  assert.deepEqual((await publicar(redireccion("/comida/pan-a1b2?from=publication"))).pedido, ["terminar"]);
  assert.deepEqual((await publicar(redireccion("/login"))).pedido, []);
});

test("las categorías de un servicio vuelven con su tipo", async () => {
  const servicio = CATEGORIES.find(({ type }) => type === "servicio")!;
  const guardadas = [{ slug: servicio.slug, is_primary: true }];
  const { tipo, categories } = await publicar(redireccion("/login"), guardadas);
  assert.deepEqual([tipo, categories], ["servicio", JSON.stringify(guardadas)]);
});

test("si no llegó la respuesta se queda, y al volver avisa que quizá ya salió", async () => {
  const { pedido, aviso } = await publicar(new TypeError("Failed to fetch"));
  assert.deepEqual(pedido, ["duda"]);
  assert.match(aviso, /Recuperamos lo que habías escrito\. Puede que ya se haya publicado: revisa tu perfil.*Empezar de nuevo/);
});
