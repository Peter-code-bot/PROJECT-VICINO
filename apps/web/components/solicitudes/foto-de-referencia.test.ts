/**
 * La foto de referencia de una solicitud se sube con la misma forma que las
 * fotos de una publicacion (JPG, lado mayor de hasta 1200 px, hasta 2 MB) y el
 * servidor la revisa igual antes de crear la solicitud.
 *
 * Tres sitios, cada uno en su lugar de llamada:
 *   - el formulario: lo que manda a guardar es la foto preparada, no el archivo
 *     que eligio la persona;
 *   - el preparador: los dos pasos del formulario de vender, con la foto entera;
 *   - la accion del servidor: una foto que no llega con esa forma no crea nada.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "@vicino/shared";
import { buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";
import type { BorradorDeSolicitud } from "./create-request-drawer";

const USUARIO = "30000000-0000-4000-8000-000000000001";
const OPERACION = "30000000-0000-4000-8000-000000000010";
const SUPABASE = "https://supabase-falso.invalid";

interface Elemento {
  type: unknown;
  props: Record<string, unknown>;
}
const esElemento = (nodo: unknown): nodo is Elemento => typeof nodo === "object" && nodo !== null && "type" in nodo && "props" in nodo;
function elementos(nodo: unknown): Elemento[] {
  if (Array.isArray(nodo)) return nodo.flatMap(elementos);
  if (!esElemento(nodo)) return [];
  return [nodo, ...elementos(nodo.props.children)];
}

const turno = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Un JPG minimo y completo de ese tamano: cabecera, un escaneo y su cierre. */
function jpg(ancho: number, alto: number): Blob {
  const bytes = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08, alto >> 8, alto & 0xff, ancho >> 8, ancho & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00,
    0x12, 0x34, 0x56, 0x78,
    0xff, 0xd9,
  ]);
  return new Blob([bytes], { type: "image/jpeg" });
}

// --- El formulario -----------------------------------------------------------

async function abrirFormulario(preparar: (archivo: File) => Promise<Blob>, borrador?: BorradorDeSolicitud) {
  const pintor = pintorDeCliente();
  const enMarcha: Promise<unknown>[] = [];
  const subidas = espia<[string, unknown, Record<string, unknown>]>();
  const creadas = espia<[Record<string, unknown>]>();
  const Mapa = () => null;
  interface Efecto { deps: unknown[]; limpiar: unknown }
  const efectos = new Set<{ current: Efecto | null }>();
  const limpiar = (efecto: Efecto | null) => { if (typeof efecto?.limpiar === "function") efecto.limpiar(); };
  /** Las copias en memoria de la foto: cuántas se hicieron y cuáles siguen sin soltarse. */
  const copias = { hechas: 0, vivas: new Set<string>() };
  const react = {
    ...pintor.react,
    // Como en React, corren al montar y al cambiar lo que miran: el formulario no pinta nada hasta entonces.
    useEffect: (efecto: () => unknown, deps: unknown[]) => {
      const previo = (pintor.react.useRef as (inicial: null) => { current: Efecto | null })(null);
      if (previo.current && deps.every((dep, i) => Object.is(dep, previo.current?.deps[i]))) return;
      limpiar(previo.current);
      previo.current = { deps, limpiar: efecto() };
      efectos.add(previo);
    },
    startTransition: (accion: () => unknown) => { enMarcha.push(Promise.resolve(accion())); },
  };
  const almacen = new Map<string, string>();
  const { CreateRequestDrawer } = await cargarReal<{ CreateRequestDrawer: (p: unknown) => unknown }>("components/solicitudes/create-request-drawer.tsx", {
    stubs: {
      react,
      "react-dom": { createPortal: (hijos: unknown) => hijos },
      "next/dynamic": { default: () => Mapa },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => undefined },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => undefined },
      "@/lib/supabase/client": {
        createClient: () => ({
          auth: { getUser: async () => ({ data: { user: { id: USUARIO } } }) },
          storage: {
            from: () => ({
              upload: async (ruta: string, cuerpo: unknown, opciones: Record<string, unknown>) => { subidas(ruta, cuerpo, opciones); return { error: null }; },
              remove: async () => ({ error: null }),
              getPublicUrl: (ruta: string) => ({ data: { publicUrl: `${SUPABASE}/storage/v1/object/public/product-media/${ruta}` } }),
            }),
          },
        }),
      },
      "@/app/actions/purchase-request": {
        createPurchaseRequest: async (entrada: Record<string, unknown>) => { creadas(entrada); return { status: "success", id: entrada.operation_id }; },
      },
      "@/lib/solicitudes/preparar-foto": { prepararFotoDeSolicitud: preparar },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/storage/cache"] },
    globales: {
      document: { body: {} },
      sessionStorage: {
        getItem: (clave: string) => almacen.get(clave) ?? null,
        setItem: (clave: string, valor: string) => { almacen.set(clave, valor); },
        removeItem: (clave: string) => { almacen.delete(clave); },
      },
      URL: {
        createObjectURL: () => { const url = `blob:foto-${++copias.hechas}`; copias.vivas.add(url); return url; },
        revokeObjectURL: (url: string) => { copias.vivas.delete(url); },
      },
    },
  });
  const creada = espia();
  const cerrada = espia<[BorradorDeSolicitud | null]>();
  const pantalla = pintor.montar((p: unknown) => CreateRequestDrawer(p), { onClose: cerrada, onCreated: creada, borrador });
  pantalla.arbol();
  await turno();

  const uno = (que: string, cual: (e: Elemento) => boolean): Elemento => {
    const hallado = elementos(pantalla.arbol()).find(cual);
    assert.ok(hallado, `el formulario ya no pinta ${que}`);
    return hallado;
  };

  const elegirFoto = (archivo: File) =>
    (uno("el campo de la foto", (e) => e.type === "input" && e.props.type === "file").props.onChange as (e: unknown) => void)({ target: { files: [archivo] } });

  return {
    pantalla, subidas, creadas, creada, cerrada, copias, elegirFoto,
    /** Lo que se ve en la vista previa; dos pintadas, porque la pone un efecto. */
    vistaPrevia: () => { pantalla.arbol(); return elementos(pantalla.arbol()).find((e) => e.props.alt === "Foto de referencia")?.props.src; },
    alerta: () => buscarPorProp(pantalla.arbol(), "role", "alert").map(({ children }) => textoDe(children)).join(),
    cerrar: () => efectos.forEach(({ current }) => limpiar(current)),
    async llenar(archivo: File) {
      (uno("el título", (e) => e.type === "input" && e.props.type === "text").props.onChange as (e: unknown) => void)({ target: { value: "Busco una silla" } });
      await pantalla.tocar("Selecciona una categoría");
      const categoria = CATEGORIES.find((c) => !c.hidden_in_form)!;
      await pantalla.tocar(pantalla.botones().find((nombre) => nombre.startsWith(categoria.name))!);
      (uno("el mapa", (e) => e.type === Mapa).props.onLocationChange as (lat: number, lng: number, zona: string) => void)(19.04, -98.2, "Centro, Puebla");
      elegirFoto(archivo);
    },
    async publicar() {
      await pantalla.tocar("Publicar solicitud");
      await Promise.all(enMarcha);
      await turno();
    },
  };
}

test("formulario: la foto de referencia se sube ya preparada, en JPG", async () => {
  const elegida = new File([new Uint8Array(64)], "IMG_0042.png", { type: "image/png" });
  const preparada = jpg(1200, 900);
  const recibidas: File[] = [];
  const formulario = await abrirFormulario(async (archivo) => { recibidas.push(archivo); return preparada; });
  await formulario.llenar(elegida);
  await formulario.publicar();

  assert.equal(formulario.subidas.llamadas.length, 1, `se esperaba una subida: ${textoDe(formulario.pantalla.arbol())}`);
  const [ruta, cuerpo, opciones] = formulario.subidas.llamadas[0]!;
  assert.deepEqual(recibidas, [elegida], "la foto elegida no paso por el preparador");
  assert.equal(cuerpo, preparada, "se subio el archivo tal como se eligio, sin preparar");
  assert.match(ruta, new RegExp(`^${USUARIO}/solicitudes-[0-9a-f-]{36}\\.jpg$`), "la foto preparada es un JPG y su ruta tiene que decirlo");
  assert.equal(opciones.contentType, "image/jpeg");

  assert.equal(formulario.creadas.llamadas.length, 1, "la solicitud no se publico");
  const entrada = formulario.creadas.llamadas[0]![0];
  assert.equal(entrada.request_image_url, `${SUPABASE}/storage/v1/object/public/product-media/${ruta}`);
  assert.equal(formulario.creada.llamadas.length, 1);
});

test("formulario: una foto de más de 5 MB pasa, como en una publicación", async () => {
  const deCelular = new File([new Uint8Array(6 * 1024 * 1024)], "IMG_0043.jpg", { type: "image/jpeg" });
  const formulario = await abrirFormulario(async () => jpg(1200, 900));
  await formulario.llenar(deCelular);
  await formulario.publicar();
  assert.doesNotMatch(textoDe(formulario.pantalla.arbol()), /5 MB/);
  assert.equal(formulario.subidas.llamadas.length, 1);
  assert.equal(formulario.creadas.llamadas.length, 1);
});

test("formulario: si la foto no se puede preparar no se sube nada y se dice por que", async () => {
  const formulario = await abrirFormulario(async () => { throw new Error("No pudimos decodificar esta foto. Prueba con otro JPG, PNG o WebP."); });
  await formulario.llenar(new File([new Uint8Array(8)], "rota.jpg", { type: "image/jpeg" }));
  await formulario.publicar();

  assert.equal(formulario.subidas.llamadas.length, 0, "se subio una foto que no se pudo preparar");
  assert.equal(formulario.creadas.llamadas.length, 0, "se publico la solicitud sin avisar del fallo de la foto");
  assert.match(formulario.alerta(), /No pudimos decodificar esta foto/);
  // Se puede volver a intentar: el boton no se queda en «Publicando...».
  assert.ok(formulario.pantalla.botones().includes("Publicar solicitud"));
});

test("formulario: un fallo que no es del preparador se dice en espanol, sin el texto interno", async () => {
  const formulario = await abrirFormulario(async () => { throw Object.assign(new Error("Loading chunk 4821 failed."), { name: "ChunkLoadError" }); });
  await formulario.llenar(new File([new Uint8Array(8)], "foto.jpg", { type: "image/jpeg" }));
  await formulario.publicar();

  assert.equal(formulario.subidas.llamadas.length, 0);
  assert.equal(formulario.creadas.llamadas.length, 0);
  const texto = textoDe(formulario.pantalla.arbol());
  assert.match(texto, /No pudimos preparar la foto/);
  assert.doesNotMatch(texto, /Loading chunk/);
});

test("formulario: la vista previa no lee la foto entera, y su copia se suelta al quitarla, al cambiarla y al cerrar", async () => {
  const foto = (nombre: string) => new File([new Uint8Array(8)], nombre, { type: "image/jpeg" });
  const formulario = await abrirFormulario(async () => jpg(1200, 900));
  assert.equal(formulario.vistaPrevia(), undefined);

  formulario.elegirFoto(foto("una.jpg"));
  assert.equal(formulario.vistaPrevia(), "blob:foto-1");
  await formulario.pantalla.tocar("Quitar foto");
  assert.equal(formulario.vistaPrevia(), undefined);
  assert.deepEqual([...formulario.copias.vivas], [], "al quitarla");

  formulario.elegirFoto(foto("dos.jpg"));
  assert.equal(formulario.vistaPrevia(), "blob:foto-2");
  assert.equal(formulario.copias.hechas, 2, "volver a pintar no hace otra copia");
  formulario.cerrar();
  assert.deepEqual([...formulario.copias.vivas], [], "al cerrar");
});

test("formulario: elegir otra foto sin quitar la anterior suelta la primera", async () => {
  const formulario = await abrirFormulario(async () => jpg(1200, 900));
  const [campo] = elementos(formulario.pantalla.arbol()).filter((e) => e.type === "input" && e.props.type === "file");
  for (const [nombre, copia] of [["una.jpg", "blob:foto-1"], ["dos.jpg", "blob:foto-2"]] as const) {
    (campo?.props.onChange as (e: unknown) => void)({ target: { files: [new File([new Uint8Array(8)], nombre)] } });
    assert.equal(formulario.vistaPrevia(), copia);
    assert.deepEqual([...formulario.copias.vivas], [copia]);
  }
});

test("formulario: al cerrarlo sin publicar entrega lo escrito, con su foto, y con eso se puede seguir y publicar", async () => {
  const sinTocar = await abrirFormulario(async () => jpg(1200, 900));
  await sinTocar.pantalla.tocar("Cerrar");
  assert.deepEqual(sinTocar.cerrada.llamadas, [[null]], "si no se tocó nada, no hay qué guardar");

  const foto = new File([new Uint8Array(8)], "IMG_0044.jpg", { type: "image/jpeg" });
  const primero = await abrirFormulario(async () => jpg(1200, 900));
  await primero.llenar(foto);
  await primero.pantalla.tocar("Cerrar");
  const escrito = primero.cerrada.llamadas[0]?.[0];
  assert.ok(escrito);
  assert.deepEqual([escrito.title, escrito.imageFile], ["Busco una silla", foto]);

  const segundo = await abrirFormulario(async () => jpg(1200, 900), escrito);
  assert.ok(segundo.vistaPrevia(), "la foto se vuelve a ver");
  await segundo.publicar();
  const entrada = segundo.creadas.llamadas[0]?.[0];
  assert.deepEqual([entrada?.request_title, entrada?.request_lat, entrada?.request_lng], ["Busco una silla", 19.04, -98.2]);
  assert.equal(segundo.subidas.llamadas.length, 1);
});

// --- El preparador -----------------------------------------------------------

test("preparador: prepara la foto y la deja al tamano de una publicacion, entera", async () => {
  const original = new File([new Uint8Array(64)], "IMG_0042.jpg", { type: "image/jpeg" });
  const previa = jpg(2400, 1800);
  const lista = jpg(1200, 900);
  const recortes = espia<[string, { x: number; y: number; width: number; height: number }]>();
  const liberadas: string[] = [];
  let falla = "";
  const { prepararFotoDeSolicitud } = await cargarReal<{ prepararFotoDeSolicitud: (f: File) => Promise<Blob> }>("lib/solicitudes/preparar-foto.ts", {
    stubs: {
      "@/lib/media/prepare-product-image": {
        prepareProductImage: async (archivo: File) => { assert.equal(archivo, original); return previa; },
        readProductImageMetadata: async (blob: Blob) => { assert.equal(blob, previa); return { type: "image/jpeg", width: 2400, height: 1800 }; },
      },
      "@/lib/crop-image": {
        getCroppedProductBlob: async (url: string, area: { x: number; y: number; width: number; height: number }) => {
          recortes(url, area);
          if (falla) throw new Error(falla);
          return lista;
        },
      },
    },
    globales: { URL: { createObjectURL: (blob: Blob) => { assert.equal(blob, previa); return "blob:previa"; }, revokeObjectURL: (url: string) => { liberadas.push(url); } } },
  });

  assert.equal(await prepararFotoDeSolicitud(original), lista);
  assert.deepEqual(recortes.llamadas, [["blob:previa", { x: 0, y: 0, width: 2400, height: 1800 }]], "el recorte tiene que ser la foto entera");
  assert.deepEqual(liberadas, ["blob:previa"]);

  falla = "No pudimos abrir la imagen.";
  await assert.rejects(prepararFotoDeSolicitud(original), /No pudimos abrir la imagen/);
  assert.deepEqual(liberadas, ["blob:previa", "blob:previa"], "si falla, la copia en memoria tambien se libera");

  // El formulario ensena el mensaje del preparador tal cual: los avisos internos
  // del recorte no pueden llegar a la persona.
  for (const interno of ["No canvas context", "toBlob failed"]) {
    falla = interno;
    await assert.rejects(prepararFotoDeSolicitud(original), (fallo: unknown) => {
      assert.ok(fallo instanceof Error);
      assert.equal(fallo.name, "Error", "el formulario solo ensena los fallos de nombre Error");
      assert.equal(fallo.message, "No pudimos preparar la foto. Prueba con otra imagen.", `el aviso interno «${interno}» llego tal cual`);
      return true;
    });
  }
  assert.equal(liberadas.length, 4, "la copia en memoria se libera en cada intento");
});

// --- La accion del servidor --------------------------------------------------

type Resultado = { status: string; message?: string; id?: string };

async function accion(guardada: () => Promise<Blob>) {
  const falso = crearSupabaseFalso({
    usuario: { id: USUARIO },
    rpc: { create_purchase_request_v2: () => ({ status: 200, body: OPERACION }) },
  });
  const leidas = espia<[string, number]>();
  const anterior = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE;
  const { createPurchaseRequest } = await cargarReal<{ createPurchaseRequest: (entrada: unknown) => Promise<Resultado> }>("app/actions/purchase-request.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => falso.cliente },
      "@/lib/rate-limit": { writeRateLimit: {}, enforce: async () => ({ ok: true }) },
      "@/lib/media/read-stored-media": { readStoredMedia: async (url: string, tope: number) => { leidas(url, tope); return guardada(); } },
    },
  });
  const foto = `${SUPABASE}/storage/v1/object/public/product-media/${USUARIO}/solicitudes-${OPERACION}.jpg`;
  const entrada = {
    operation_id: OPERACION, request_title: "Busco una silla", request_lat: 19.04, request_lng: -98.2,
    category_slugs: [CATEGORIES[0]!.slug], expiry_hours: 72, request_image_url: foto,
  };
  return {
    foto, leidas,
    crear: async (cambios: Record<string, unknown> = {}) => {
      try { return await createPurchaseRequest({ ...entrada, ...cambios }); }
      finally { if (anterior === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = anterior; }
    },
    creadas: () => falso.peticiones.filter((p) => p.recurso === "rpc/create_purchase_request_v2"),
  };
}

test("servidor: una foto con la forma de las de una publicacion crea la solicitud", async () => {
  const caso = await accion(async () => jpg(1200, 900));
  assert.deepEqual(await caso.crear(), { status: "success", id: OPERACION });
  assert.deepEqual(caso.leidas.llamadas, [[caso.foto, 2 * 1024 * 1024]], "se revisa la foto guardada, con el tope de las fotos de una publicacion");
  const [creada] = caso.creadas();
  assert.equal((creada?.cuerpo as { request_image_url?: string }).request_image_url, caso.foto);
});

test("servidor: una foto que no llega preparada no crea la solicitud", async () => {
  const caso = await accion(async () => jpg(3000, 2000));
  const resultado = await caso.crear();
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.message, "La imagen de referencia no es válida");
  assert.equal(caso.creadas().length, 0, "la solicitud se creo con una foto sin preparar");
});

test("servidor: si la foto guardada no se puede leer tampoco se crea nada", async () => {
  const caso = await accion(async () => { throw new Error("No se encontró uno de los archivos. Intenta subirlo otra vez."); });
  assert.equal((await caso.crear()).status, "rejected");
  assert.equal(caso.creadas().length, 0);
});

test("servidor: sin foto no se lee nada y la solicitud se crea como siempre", async () => {
  const caso = await accion(async () => { throw new Error("no deberia leerse"); });
  assert.deepEqual(await caso.crear({ request_image_url: undefined }), { status: "success", id: OPERACION });
  assert.equal(caso.leidas.llamadas.length, 0);
});
