/**
 * Lo escrito en el formulario de un evento sobrevive a que la pagina se
 * recargue, y se va al guardarlo o al cerrar la hoja. Se monta la hoja con su
 * formulario y el almacen de una pestaña de mentira, que dura entre un montaje
 * y otro como el de verdad entre dos cargas.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import {
  ACCIONES_EVENTOS,
  COMUNIDAD,
  cortada,
  pantalla,
  pestana,
  reposo,
} from "../../../lib/pruebas/pantalla-de-comunidad";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

interface Elemento {
  type: { name?: string } | string;
  key: string | null;
  props: Record<string, unknown> & { children?: unknown };
}

function elementos(nodo: unknown): Elemento[] {
  if (Array.isArray(nodo)) return nodo.flatMap(elementos);
  if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return [];
  const elemento = nodo as Elemento;
  return [elemento, ...elementos(elemento.props.children)];
}

const llamado = (nombre: string) => (e: Elemento) => typeof e.type === "function" && e.type.name === nombre;

/** Un pintor con useEffect como el de React: al montar y al cambiar lo que mira. */
function pintorConEfectos() {
  const pintor = pintorDeCliente();
  const useEffect = (efecto: () => unknown, deps: unknown[]) => {
    const previo = (pintor.react.useRef as (v: null) => { current: { deps: unknown[]; limpiar: unknown } | null })(null);
    if (previo.current && deps.every((d, i) => Object.is(d, previo.current?.deps[i]))) return;
    if (typeof previo.current?.limpiar === "function") previo.current.limpiar();
    previo.current = { deps, limpiar: efecto() };
  };
  return {
    react: { ...pintor.react, useEffect } as Record<string, (...args: unknown[]) => unknown>,
    pintar: (componente: (p: unknown) => unknown, props: unknown) => pintor.montar(componente, props).arbol(),
  };
}

const EVENTO = {
  id: "00000000-0000-4000-8000-0000000000e1",
  community_id: COMUNIDAD,
  titulo: "Bazar de diciembre",
  descripcion: "",
  inicia_at: "2099-12-25T01:30:00.123456+00:00",
  termina_at: null,
  lugar_nombre: "Parque Juárez",
  lugar_direccion: "Av. Juárez 1, Puebla",
  lugar_lat: 19.04,
  lugar_lng: -98.2,
  foto_path: null as string | null,
  cupo: null,
  asistentes_count: 0,
  yo_asisto: false,
  cancelado_at: null,
  post_id: null,
};

interface Opciones {
  sessionStorage?: object;
  miUserId?: string;
  communityId?: string;
  evento?: typeof EVENTO | null;
  guardar?: (datos: unknown) => Promise<unknown>;
}

/** Abre la pagina con el formulario abierto: cada llamada es una carga nueva. */
async function abrir({
  sessionStorage = pestana(),
  miUserId = "yo",
  communityId = COMUNIDAD,
  evento = null,
  guardar = async () => ({ data: {} }),
}: Opciones = {}) {
  const pintorHoja = pintorConEfectos();
  let pintorFormulario = pintorConEfectos();
  let enUso = pintorHoja;
  let llave: string | null = null;
  const hook = (nombre: string) => (...args: unknown[]) => enUso.react[nombre]!(...args);
  const { EventoFormSheet } = await cargarReal<{ EventoFormSheet: (p: unknown) => unknown }>(
    "components/comunidades/eventos/evento-form-sheet.tsx",
    {
      aislarEntrada: {
        reales: [
          "@vicino/shared",
          "@/lib/accion-de-otra-version",
          "@/lib/sin-lanzar",
          "@/lib/comunidades/borrador-evento",
          "@/lib/comunidades/errores",
          "@/lib/comunidades/eventos/formulario-evento",
          "./guardar-evento",
        ],
      },
      globales: { sessionStorage, URL: { createObjectURL: () => "blob:foto", revokeObjectURL() {} } },
      stubs: {
        react: {
          useState: hook("useState"),
          useRef: hook("useRef"),
          useEffect: hook("useEffect"),
          useCallback: (fn: unknown) => fn,
          useId: () => "id",
        },
        sonner: { toast: { success() {}, error() {} } },
        "@sentry/nextjs": { captureException() {} },
        "@/lib/supabase/client": { createClient: () => ({}) },
        "@/lib/comunidades/media": {},
        [ACCIONES_EVENTOS]: { crearEvento: guardar, editarEvento: guardar },
      },
    },
  );

  let open = true;
  const props = () => ({ communityId, miUserId, evento, open, onClose: () => { open = false; } });

  /** Dos veces: lo que cambia al pintar, o en un efecto, se ve en la segunda. */
  function pintarHoja(): unknown {
    enUso = pintorHoja;
    pintorHoja.pintar(EventoFormSheet, props());
    return pintorHoja.pintar(EventoFormSheet, props());
  }

  /** La hoja y su formulario; con otra llave, React lo montaria de nuevo. */
  function pintar(): unknown {
    const hoja = pintarHoja();
    const formulario = elementos(hoja).find(llamado("FormularioEvento"));
    assert.ok(formulario, "la hoja ya no pinta el formulario");
    if (llave !== null && formulario.key !== llave) pintorFormulario = pintorConEfectos();
    llave = formulario.key;
    enUso = pintorFormulario;
    const Formulario = formulario.type as unknown as (p: unknown) => unknown;
    pintorFormulario.pintar(Formulario, formulario.props);
    return pintorFormulario.pintar(Formulario, formulario.props);
  }
  pintar();

  const uno = (que: string, cual: (e: Elemento) => boolean): Elemento["props"] => {
    const hallado = elementos(pintar()).find(cual);
    assert.ok(hallado, `el formulario ya no pinta ${que}`);
    return hallado.props;
  };
  const campo = (etiqueta: string) =>
    uno(etiqueta, (e) => e.props.etiqueta === etiqueta) as { valor: string; onCambio: (v: string) => void };
  const inicio = () =>
    uno("Inicio", (e) => e.props.leyenda === "Inicio") as {
      fecha: string;
      hora: string;
      onFecha: (v: string) => void;
      onHora: (v: string) => void;
    };
  const mapa = () =>
    uno("el mapa", llamado("Vacio(default)")) as {
      initialLat?: number;
      initialLng?: number;
      onChange: (punto: { lat: number; lng: number; address: string } | null) => void;
    };
  const tocar = async (nombre: string) => {
    const boton = uno(`«${nombre}»`, (e) => e.type === "button" && textoDe(e).trim() === nombre);
    (boton.onClick as () => void)();
    await reposo();
    pintar();
  };

  return {
    campo,
    inicio,
    mapa,
    tocar,
    escribir: (etiqueta: string, texto: string) => {
      campo(etiqueta).onCambio(texto);
      pintar();
    },
    elegirFoto: () => {
      (uno("la foto", llamado("Vacio(EventoFotoCampo)")).onElegir as (f: File) => void)(new File(["x"], "foto.jpg"));
      pintar();
    },
    quitarFoto: () => {
      (uno("la foto", llamado("Vacio(EventoFotoCampo)")).onQuitar as () => void)();
      pintar();
    },
    /** La X, el fondo o Escape: la hoja los trata igual. */
    cerrar: () => {
      (elementos(pintarHoja())[0]!.props.onClose as () => void)();
      pintar();
    },
    reabrir: () => {
      open = true;
      pintar();
    },
    abierta: () => open,
    texto: () => textoDe(pintar()),
    llenar: () => {
      campo("Título").onCambio("Limpieza del parque");
      inicio().onFecha("2099-12-24");
      inicio().onHora("19:30");
      campo("Nombre del lugar").onCambio("Junto a la fuente");
      mapa().onChange({ lat: 19.05, lng: -98.21, address: "Av. Reforma 2, Puebla" });
      pintar();
    },
  };
}

const RECUPERADO = /Recuperamos lo que estabas escribiendo\./;
const POR_GUARDAR = /Falta guardarlo\./;
const FOTO_PERDIDA = /La foto no se recupera: elígela de nuevo\./;
const EVENTO_CAMBIO = /Este evento cambió después de que empezaste a editarlo\./;
const USAR = "Usar lo que yo escribí";

test("evento: titulo, fecha y lugar vuelven al recargar la pagina, y dice que falta guardarlo", async () => {
  const sessionStorage = pestana();
  const antes = await abrir({ sessionStorage });
  assert.doesNotMatch(antes.texto(), RECUPERADO);
  antes.llenar();

  const despues = await abrir({ sessionStorage });
  assert.equal(despues.campo("Título").valor, "Limpieza del parque");
  assert.deepEqual([despues.inicio().fecha, despues.inicio().hora], ["2099-12-24", "19:30"]);
  assert.equal(despues.campo("Nombre del lugar").valor, "Junto a la fuente");
  assert.equal(despues.campo("Dirección (opcional)").valor, "Av. Reforma 2, Puebla");
  assert.deepEqual([despues.mapa().initialLat, despues.mapa().initialLng], [19.05, -98.21], "el punto vuelve al mapa");
  assert.match(despues.texto(), RECUPERADO);
  assert.match(despues.texto(), POR_GUARDAR);
  assert.doesNotMatch(despues.texto(), FOTO_PERDIDA);
});

test("evento: al guardarlo no queda borrador", async () => {
  const sessionStorage = pestana();
  const hoja = await abrir({ sessionStorage });
  hoja.llenar();
  assert.equal(sessionStorage.guardado.size, 1);
  await hoja.tocar("Crear evento");
  assert.equal(hoja.abierta(), false);
  assert.equal(sessionStorage.guardado.size, 0);
});

test("evento: si se sale de la pantalla mientras se guarda, al guardarse tampoco queda borrador", async () => {
  const sessionStorage = pestana();
  let contestar: (r: unknown) => void = () => {};
  const hoja = await abrir({ sessionStorage, guardar: () => new Promise((listo) => (contestar = listo)) });
  hoja.llenar();
  await hoja.tocar("Crear evento");
  assert.equal(sessionStorage.guardado.size, 1, "mientras no se sabe, lo escrito sigue ahi");
  // Desde aqui nadie vuelve a pintar el formulario.
  contestar({ data: {} });
  await reposo();
  assert.equal(sessionStorage.guardado.size, 0);
});

test("evento: al cerrar la hoja no queda borrador, tampoco si el mapa contesta despues", async () => {
  const sessionStorage = pestana();
  const hoja = await abrir({ sessionStorage });
  hoja.llenar();
  assert.equal(sessionStorage.guardado.size, 1);
  const { onChange } = hoja.mapa();
  hoja.cerrar();
  assert.equal(sessionStorage.guardado.size, 0);
  // La hoja sigue montada un momento mientras baja.
  onChange({ lat: 19.05, lng: -98.21, address: "Calle 5 de Mayo 10, Puebla" });
  hoja.texto();
  assert.equal(sessionStorage.guardado.size, 0);

  hoja.reabrir();
  assert.equal(hoja.campo("Título").valor, "");
});

test("evento: si se vuelve a lo de antes, no queda nada pendiente", async () => {
  const sessionStorage = pestana();
  const hoja = await abrir({ sessionStorage, evento: EVENTO });
  hoja.escribir("Título", "Bazar de enero");
  assert.equal(sessionStorage.guardado.size, 1);
  hoja.escribir("Título", EVENTO.titulo);
  assert.equal(sessionStorage.guardado.size, 0);
});

for (const [caso, otra] of [
  ["otra cuenta", { miUserId: "otra" }],
  ["otra comunidad", { communityId: "00000000-0000-4000-8000-000000000002" }],
  ["otro evento", { evento: { ...EVENTO, id: "00000000-0000-4000-8000-0000000000e2" } }],
  ["un evento nuevo", { evento: null }],
] satisfies Array<[string, Opciones]>) {
  test(`evento: el borrador no aparece en ${caso}`, async () => {
    const sessionStorage = pestana();
    (await abrir({ sessionStorage, evento: EVENTO })).escribir("Título", "Bazar de enero");
    assert.equal((await abrir({ sessionStorage, evento: EVENTO })).campo("Título").valor, "Bazar de enero");

    const hoja = await abrir({ sessionStorage, evento: EVENTO, ...otra });
    assert.equal(hoja.campo("Título").valor, caso === "un evento nuevo" ? "" : EVENTO.titulo);
    assert.doesNotMatch(hoja.texto(), RECUPERADO);
  });
}

const falla = (nombre: string) => () => {
  throw new DOMException("No se puede", nombre);
};
for (const [caso, almacen] of [
  ["bloqueado", { getItem: falla("SecurityError"), setItem: falla("SecurityError"), removeItem: falla("SecurityError") }],
  ["lleno", { ...pestana(), setItem: falla("QuotaExceededError") }],
] as const) {
  test(`evento: con el almacenamiento ${caso}, se escribe y se guarda igual`, async () => {
    const enviados: unknown[] = [];
    const hoja = await abrir({ sessionStorage: almacen, guardar: async (datos) => (enviados.push(datos), { data: {} }) });
    hoja.llenar();
    assert.equal(hoja.campo("Título").valor, "Limpieza del parque");
    await hoja.tocar("Crear evento");
    assert.equal(enviados.length, 1);
    assert.equal(hoja.abierta(), false);
  });
}

test("evento: la foto no se guarda en el borrador, y se dice hasta que se pone de nuevo", async () => {
  const sessionStorage = pestana();
  const antes = await abrir({ sessionStorage });
  antes.llenar();
  antes.elegirFoto();

  await abrir({ sessionStorage });
  // Tambien si se recarga dos veces.
  const despues = await abrir({ sessionStorage });
  assert.match(despues.texto(), FOTO_PERDIDA);
  despues.elegirFoto();
  assert.doesNotMatch(despues.texto(), FOTO_PERDIDA);
  assert.match(despues.texto(), RECUPERADO);
});

test("evento: si se quito la foto del evento, sigue quitada al recargar", async () => {
  const sessionStorage = pestana();
  const conFoto = { ...EVENTO, foto_path: `${COMUNIDAD}/${COMUNIDAD}/foto.jpg` };
  const enviados: Array<{ fotoPath: unknown }> = [];
  const antes = await abrir({ sessionStorage, evento: conFoto });
  antes.escribir("Título", "Bazar de enero");
  antes.quitarFoto();
  const despues = await abrir({
    sessionStorage,
    evento: conFoto,
    guardar: async (datos) => (enviados.push(datos as { fotoPath: unknown }), { error: "No por ahora." }),
  });
  await despues.tocar("Guardar cambios");
  assert.deepEqual(enviados.map((d) => d.fotoPath), [null]);
});

test("evento: si otra persona ya lo cambio, se ve como quedo y lo escrito solo vuelve si se pide", async () => {
  const sessionStorage = pestana();
  (await abrir({ sessionStorage, evento: EVENTO })).escribir("Título", "Bazar de enero");
  const cambiado = { ...EVENTO, lugar_nombre: "Mercado", lugar_lat: 19.06, lugar_lng: -98.22 };

  // Mientras no se elija, recargar otra vez no lo pierde.
  await abrir({ sessionStorage, evento: cambiado });
  const hoja = await abrir({ sessionStorage, evento: cambiado });
  assert.equal(hoja.campo("Título").valor, EVENTO.titulo);
  assert.equal(hoja.campo("Nombre del lugar").valor, "Mercado");
  assert.match(hoja.texto(), EVENTO_CAMBIO);
  assert.doesNotMatch(hoja.texto(), RECUPERADO);

  await hoja.tocar(USAR);
  assert.equal(hoja.campo("Título").valor, "Bazar de enero");
  assert.equal(hoja.campo("Nombre del lugar").valor, "Parque Juárez");
  assert.equal(hoja.mapa().initialLat, 19.04);
  assert.match(hoja.texto(), /Si lo guardas, reemplaza los cambios más recientes del evento\./);
  assert.doesNotMatch(hoja.texto(), EVENTO_CAMBIO);

  // Haberlo elegido no lo pone al dia: si se recarga sin guardar, se vuelve a avisar.
  const otraVez = await abrir({ sessionStorage, evento: cambiado });
  assert.match(otraVez.texto(), EVENTO_CAMBIO);
  assert.equal(otraVez.campo("Nombre del lugar").valor, "Mercado");
  await otraVez.tocar(USAR);
  assert.equal(otraVez.campo("Título").valor, "Bazar de enero");
});

test("evento: si otra persona ya lo cambio, seguir escribiendo no pierde lo de antes hasta que se guarda", async () => {
  const sessionStorage = pestana();
  (await abrir({ sessionStorage, evento: EVENTO })).escribir("Título", "Bazar de enero");
  const cambiado = { ...EVENTO, lugar_nombre: "Mercado" };
  (await abrir({ sessionStorage, evento: cambiado })).escribir("Título", "B");

  const hoja = await abrir({ sessionStorage, evento: cambiado, guardar: cortada });
  assert.match(hoja.texto(), EVENTO_CAMBIO);
  await hoja.tocar(USAR);
  assert.equal(hoja.campo("Título").valor, "Bazar de enero");

  // Guardar sin tocar «Usar…» es quedarse con lo que esta en la pantalla.
  const otra = await abrir({ sessionStorage, evento: cambiado, guardar: cortada });
  otra.escribir("Título", "Bazar de febrero");
  await otra.tocar("Guardar cambios");
  assert.doesNotMatch(otra.texto(), EVENTO_CAMBIO);
  const despues = await abrir({ sessionStorage, evento: cambiado });
  assert.equal(despues.campo("Título").valor, "Bazar de febrero");
  assert.match(despues.texto(), RECUPERADO);
});

test("evento: que alguien mas marque Asistire no cuenta como un cambio del evento", async () => {
  const sessionStorage = pestana();
  (await abrir({ sessionStorage, evento: EVENTO })).escribir("Título", "Bazar de enero");
  const hoja = await abrir({ sessionStorage, evento: { ...EVENTO, asistentes_count: 3 } });
  assert.equal(hoja.campo("Título").valor, "Bazar de enero");
});

test("evento: si se corta al crearlo y la pagina se recarga, el borrador avisa que quiza ya se creo", async () => {
  const sessionStorage = pestana();
  const antes = await abrir({ sessionStorage, guardar: cortada });
  antes.llenar();
  await antes.tocar("Crear evento");

  const despues = await abrir({ sessionStorage, guardar: async () => ({ error: "Vas muy rápido." }) });
  const quizaSeCreo = /No se pudo confirmar si se guardó\. Revisa la lista de eventos/;
  assert.match(despues.texto(), quizaSeCreo);
  assert.doesNotMatch(despues.texto(), POR_GUARDAR);
  // Que el segundo intento no pase no aclara el primero.
  await despues.tocar("Crear evento");
  assert.match((await abrir({ sessionStorage })).texto(), quizaSeCreo);
});

test("evento: si el servidor dice que no, el borrador sigue y solo falta guardarlo", async () => {
  const sessionStorage = pestana();
  const antes = await abrir({ sessionStorage, guardar: async () => ({ error: "Vas muy rápido." }) });
  antes.llenar();
  await antes.tocar("Crear evento");
  assert.match((await abrir({ sessionStorage })).texto(), POR_GUARDAR);
});

test("evento: si se corto al editarlo pero si se guardo, al volver no hay nada que recuperar", async () => {
  const sessionStorage = pestana();
  const antes = await abrir({ sessionStorage, evento: EVENTO, guardar: cortada });
  antes.escribir("Título", "Bazar de enero ");
  await antes.tocar("Guardar cambios");

  const hoja = await abrir({ sessionStorage, evento: { ...EVENTO, titulo: "Bazar de enero" } });
  assert.doesNotMatch(hoja.texto(), RECUPERADO);
  assert.doesNotMatch(hoja.texto(), EVENTO_CAMBIO);
  assert.equal(sessionStorage.guardado.size, 0);
});

test("evento: si solo se quito la foto y se corto, al volver se ofrece solo si no se guardo", async () => {
  const sessionStorage = pestana();
  const conFoto = { ...EVENTO, foto_path: `${COMUNIDAD}/${COMUNIDAD}/foto.jpg` };
  const antes = await abrir({ sessionStorage, evento: conFoto, guardar: cortada });
  antes.quitarFoto();
  await antes.tocar("Guardar cambios");

  const sigueIgual = await abrir({ sessionStorage, evento: conFoto });
  assert.match(sigueIgual.texto(), RECUPERADO);
  assert.match(sigueIgual.texto(), POR_GUARDAR);

  const seGuardo = await abrir({ sessionStorage, evento: EVENTO });
  assert.doesNotMatch(seGuardo.texto(), RECUPERADO);
  assert.doesNotMatch(seGuardo.texto(), EVENTO_CAMBIO);
});

test("evento: si se corta al crear uno recuperado, la nota deja de decir que falta guardarlo", async () => {
  const sessionStorage = pestana();
  (await abrir({ sessionStorage })).llenar();
  const respuestas = [cortada, async () => ({ error: "Vas muy rápido." })];
  const hoja = await abrir({ sessionStorage, guardar: () => respuestas.shift()!() });
  assert.match(hoja.texto(), POR_GUARDAR);

  const quizaSeCreo = /No se pudo confirmar si se guardó\./g;
  await hoja.tocar("Crear evento");
  assert.doesNotMatch(hoja.texto(), POR_GUARDAR);
  assert.equal(hoja.texto().match(quizaSeCreo)?.length, 1, "se dice una sola vez");
  // El segundo intento no pasa, y el primero sigue en duda.
  await hoja.tocar("Crear evento");
  assert.doesNotMatch(hoja.texto(), POR_GUARDAR);
  assert.equal(hoja.texto().match(quizaSeCreo)?.length, 1);
});

test("evento: tras un corte, cerrar la hoja para revisar la lista no borra lo escrito; cerrarla otra vez, si", async () => {
  const sessionStorage = pestana();
  const hoja = await abrir({ sessionStorage, guardar: cortada });
  hoja.llenar();
  await hoja.tocar("Crear evento");
  assert.match(hoja.texto(), /Revisa la lista de eventos antes de volver a intentarlo\./);
  hoja.cerrar();

  hoja.reabrir();
  assert.equal(hoja.campo("Título").valor, "Limpieza del parque");
  assert.match(hoja.texto(), RECUPERADO);
  assert.match(hoja.texto(), /No se pudo confirmar si se guardó\./);
  hoja.cerrar();
  assert.equal(sessionStorage.guardado.size, 0);
});

test("evento: la cuenta llega al formulario desde el panel de Administrar", async () => {
  const props = {
    detalle: { id: COMUNIDAD, nombre: "Vecinos", descripcion: "", mi_rol: "owner", es_privada: false },
    centro: null,
    solicitudes: { items: [], cursor: null },
    miembros: { items: [], cursor: null },
    miUserId: "yo",
    topeModeradores: 5,
    invitaciones: { items: [] },
    eventos: { items: [] },
  };
  const panel = await pantalla("admin/admin-panel.tsx", "AdminPanel", props, {}, {
    stubs: { "./use-padron": { usePadron: () => ({}) } },
  });
  const seccion = elementos(panel.arbol()).find(llamado("Vacio(EventosSeccion)"));
  const eventos = await pantalla("admin/eventos-seccion.tsx", "EventosSeccion", seccion?.props, {}, {
    stubs: { [ACCIONES_EVENTOS]: {} },
  });
  const hoja = elementos(eventos.arbol()).find(llamado("Vacio(EventoFormSheet)"));
  assert.equal(hoja?.props.miUserId, "yo");
});
