/**
 * Lo que encontro el recorrido por comunidades: cada boton manda lo que dice, lo
 * escrito no se pierde, los comentarios salen en su lugar, los eventos dicen
 * cuando y donde, y nada se sale de la pantalla.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { COMUNIDAD, cortada, pantalla, pestana, reposo, type Props } from "../../lib/pruebas/pantalla-de-comunidad";
import type { EnvioDeMuro } from "./post-composer";

const ACCIONES_MURO = "@/app/(marketplace)/comunidades/acciones-muro";
const SIN_FOTOS = { stubs: { "@/lib/comunidades/media": { leerImagenes: () => [] } } };
const YO = { id: "yo", nombre: "Yo", foto: null };
const HOY = "2026-12-22T08:00:00Z";
const POST = {
  id: "p1", community_id: COMUNIDAD, community_nombre: "Vecinos", community_es_privada: false, author_id: "ana", author_nombre: "Ana",
  author_foto: "", author_trust_level: "", cuerpo: "Tequio", imagenes: [], created_at: HOY, likes_count: 2, comentarios_count: 40, le_di_like: false,
};

// --- Entrar, salir y «Me gusta» ----------------------------------------------------

async function boton(estado: object, pedidos: unknown[][], esPrivada = false) {
  return pantalla(
    "join-button.tsx",
    "JoinButton",
    { communityId: COMUNIDAD, nombre: "Vecinos", esPrivada, estado: { soy_miembro: false, mi_rol: null, solicitud_pendiente: false, miembros_count: 3, ...estado } },
    {
      alternarMembresia: async (...pedido: unknown[]) => {
        pedidos.push(pedido);
        return { data: { soy_miembro: pedido[1], miembros_count: 4, archivada: false } };
      },
      solicitarUnion: async () => ({ data: { id: "", repetida: false, entrarDirecto: true } }),
    },
  );
}

test("«Únete» pide entrar y «Salir» pide salir", async () => {
  const pedidos: unknown[][] = [];
  const fuera = await boton({}, pedidos);
  fuera.uno("variant", "primary").onClick?.();
  await reposo();
  const dentro = await boton({ soy_miembro: true, mi_rol: "member" }, pedidos);
  (dentro.uno("confirmar", "Salir") as unknown as { onConfirmar: () => void }).onConfirmar();
  await reposo();
  assert.deepEqual(pedidos, [[COMUNIDAD, true], [COMUNIDAD, false]]);
});

test("si al solicitar resulta que se entra directo, pide entrar", async () => {
  const pedidos: unknown[][] = [];
  const privada = await boton({}, pedidos, true);
  buscarPorProp(privada.arbol(), "loading", false).forEach((b) => (b as Props).onClick?.());
  await reposo();
  await reposo();
  assert.deepEqual(pedidos, [[COMUNIDAD, true]]);
});

for (const leDi of [false, true]) {
  test(`el corazon pide ${leDi ? "quitarlo" : "ponerlo"}`, async () => {
    const pedidos: unknown[][] = [];
    const tarjeta = await pantalla("post-card.tsx", "PostCard", { post: { ...POST, le_di_like: leDi }, currentUserId: "yo" }, {
      alternarLike: async (...pedido: unknown[]) => {
        pedidos.push(pedido);
        return { data: { le_di_like: pedido[1], likes_count: 3 } };
      },
    }, SIN_FOTOS);
    await tarjeta.tocar(leDi ? "Quitar me gusta" : "Me gusta");
    assert.deepEqual(pedidos, [["p1", !leDi]]);
  });
}

// --- Lo escrito ----------------------------------------------------------------------

const publicado = async () => null;
function cuadro(sessionStorage: object, props: object = {}, onEnviar: (envio: EnvioDeMuro) => Promise<string | null> = publicado) {
  return pantalla(
    "post-composer.tsx",
    "PostComposer",
    { placeholder: "Escribe", communityId: COMUNIDAD, autorId: "yo", accionInteraccion: "publicar_post_comunidad", onEnviar, ...props },
    {},
    { primerEfecto: true, sessionStorage, stubs: { "@/lib/comunidades/media": { MAX_IMAGENES_POR_PUBLICACION: 4 } } },
  );
}
const escrito = (c: Awaited<ReturnType<typeof cuadro>>) => buscarElementos(c.arbol(), "textarea")[0]?.props?.value;

test("lo escrito en el muro sigue ahi al ir a Eventos y volver, y lo dice", async () => {
  const guardado = pestana();
  (await cuadro(guardado)).escribir("textarea", "Se perdió un perrito");
  const vuelta = await cuadro(guardado);
  assert.equal(escrito(vuelta), "Se perdió un perrito");
  assert.match(textoDe(vuelta.arbol()), /Recuperamos lo que estabas escribiendo\./);
  vuelta.escribir("textarea", "Se perdió un perrito café");
  assert.doesNotMatch(textoDe(vuelta.arbol()), /Recuperamos/);
});

test("el borrador es de esa comunidad, de esa persona y de ese hilo", async () => {
  const guardado = pestana();
  (await cuadro(guardado)).escribir("textarea", "Hola");
  for (const otro of [{ communityId: "otra" }, { autorId: "otra" }, { hiloId: "p1" }]) {
    assert.equal(escrito(await cuadro(guardado, otro)), "", JSON.stringify(otro));
  }
});

test("lo que ya se publico no vuelve a salir", async () => {
  const guardado = pestana();
  const c = await cuadro(guardado);
  c.escribir("textarea", "Hola");
  await c.tocar("Publicar");
  await reposo();
  assert.equal(guardado.guardado.size, 0);
  assert.equal(escrito(await cuadro(guardado)), "");
});

test("si no se supo si se publico, al volver se repite con la misma clave", async () => {
  const guardado = pestana();
  const envios: EnvioDeMuro[] = [];
  for (const respuesta of [cortada, publicado]) {
    const c = await cuadro(guardado, {}, (envio) => {
      envios.push(envio);
      return respuesta();
    });
    if (envios.length === 0) c.escribir("textarea", "Hola");
    await c.tocar("Publicar");
    await reposo();
  }
  assert.equal(envios.length, 2);
  assert.deepEqual(envios[1], envios[0]);
});

test("si el navegador no deja guardar, se escribe y se publica igual", async () => {
  const cerrado = () => {
    throw new Error("SecurityError");
  };
  const envios: EnvioDeMuro[] = [];
  const c = await cuadro({ getItem: cerrado, setItem: cerrado, removeItem: cerrado }, {}, async (envio) => {
    envios.push(envio);
    return null;
  });
  c.escribir("textarea", "Hola");
  await c.tocar("Publicar");
  assert.equal(envios[0]?.texto, "Hola");
});

// --- El muro ---------------------------------------------------------------------------

function muro(props: object, stubs: Record<string, object> = {}, acciones: Record<string, unknown> = {}) {
  return pantalla(
    "muro-comunidad.tsx",
    "MuroComunidad",
    { communityId: null, initialPosts: [POST], initialCursor: null, currentUser: YO, puedoPublicar: true, ...props },
    acciones,
    { primerEfecto: true, stubs },
  );
}

test("el muro de todas mis comunidades pide los eventos de lo que enseña", async () => {
  const evento = { id: "e1", post_id: "p1", community_id: COMUNIDAD, titulo: "Tequio" };
  const pedidos: unknown[] = [];
  const m = await muro({}, {
    [ACCIONES_MURO]: {
      cargarEventosDePublicaciones: async (ids: string[]) => {
        pedidos.push(ids);
        return { data: [evento] };
      },
    },
  });
  await reposo();
  assert.deepEqual(pedidos, [["p1"]]);
  assert.deepEqual(m.uno("post", POST).evento, evento);
});

test("si los eventos no llegan por la señal no se reporta un fallo de la app; si truena otra cosa, sí", async () => {
  for (const [lanza, cuantos] of [[cortada, 0], [async () => { throw new Error("truena"); }, 1]] as const) {
    const reportados: unknown[] = [];
    await muro({}, {
      [ACCIONES_MURO]: { cargarEventosDePublicaciones: lanza },
      "@/lib/observability/reportar": { reportarError: (fallo: unknown) => void reportados.push(fallo) },
    });
    await reposo();
    assert.equal(reportados.length, cuantos);
  }
});

test("sin señal, lo que sigue del muro no se vuelve a pedir hasta que se toca «Reintentar»", async () => {
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const useRef = pintor.react.useRef as (inicial: unknown) => unknown;
  let mirar = () => {};
  /** El final del muro sigue a la vista: el navegador avisa cada vez que se empieza a mirar. */
  class IntersectionObserver {
    constructor(avisar: (entradas: object[]) => void) { mirar = () => avisar([{ isIntersecting: true }]); }
    observe() { mirar(); }
    disconnect() {}
  }
  let pedidas = 0;
  const { MuroComunidad } = await cargarReal<{ MuroComunidad: (props: object) => unknown }>("components/comunidades/muro-comunidad.tsx", {
    aislarEntrada: { reales: ["@/hooks/use-infinite-cursor"] },
    globales: { IntersectionObserver },
    stubs: {
      react: { ...react, useMemo: (crear: () => unknown) => crear(), useRef: (inicial: unknown) => useRef(inicial ?? {}) },
      "@/lib/net/segundo-plano": { enSegundoPlano: () => () => { pedidas += 1; return cortada(); } },
      "@/lib/avisar-error": { pideActualizar: () => false },
    },
  });
  const m = pintor.montar(MuroComunidad, { communityId: COMUNIDAD, initialPosts: [POST], initialCursor: { time: HOY, id: "p1" }, currentUser: YO, puedoPublicar: false });
  /** Pinta, corre lo que haya cambiado y espera, varias veces, como React. */
  const asentar = async () => {
    for (let vuelta = 0; vuelta < 4; vuelta++) {
      m.arbol();
      correr();
      await reposo();
    }
  };
  await asentar();
  assert.equal(pedidas, 1);
  assert.deepEqual(m.botones(), ["Reintentar"]);
  await m.tocar("Reintentar");
  await asentar();
  assert.equal(pedidas, 2);
});

test("repetir una publicacion que si se habia guardado no la pone dos veces", async () => {
  const m = await muro({ communityId: COMUNIDAD }, {}, { publicarEnComunidad: async () => ({ data: { id: "p1", created_at: HOY } }) });
  const { onEnviar } = m.uno("accionInteraccion", "publicar_post_comunidad") as unknown as { onEnviar: (e: EnvioDeMuro) => Promise<unknown> };
  await onEnviar({ texto: "Tequio", imagenes: [], clave: "k" });
  assert.equal(buscarPorProp(m.arbol(), "nombreComunidad", undefined).filter((p) => p.post).length, 1);
});

// --- El hilo -----------------------------------------------------------------------------

const comentario = (n: number) => ({ id: `c${n}`, author_id: "ana", author_nombre: "Ana", author_foto: "", cuerpo: `Comentario ${n}`, imagenes: [], created_at: HOY, puedo_borrar: false });
function hilo(props: object, acciones: Record<string, unknown> = {}) {
  return pantalla(
    "hilo-publicacion.tsx",
    "HiloPublicacion",
    { post: POST, comentarios: [comentario(1), comentario(2)], cursor: { time: HOY, id: "c2" }, currentUser: YO, puedoComentar: true, puedoModerar: false, ...props },
    acciones,
  );
}
/** Los comentarios y el boton de cargar, en el orden en que se leen. */
const orden = (h: Awaited<ReturnType<typeof hilo>>) => textoDe(h.arbol()).match(/Comentario \d+|Cargar más|Los más recientes/g);

test("en un hilo largo, los ultimos y el recien escrito van despues de lo que falta por cargar", async () => {
  const h = await hilo({ recientes: [comentario(40)] }, {
    comentarPublicacion: async () => ({ data: { id: "c41", created_at: HOY } }),
    cargarComentarios: async () => ({ items: [comentario(3), comentario(40), comentario(41)], nextCursor: null }),
  });
  const { onEnviar } = h.uno("accionInteraccion", "comentar_comunidad") as unknown as { onEnviar: (e: EnvioDeMuro) => Promise<unknown> };
  await onEnviar({ texto: "Comentario 41", imagenes: [], clave: "k" });
  assert.deepEqual(orden(h), ["Comentario 1", "Comentario 2", "Cargar más", "Los más recientes", "Comentario 40", "Comentario 41"]);
  assert.ok(h.botones().includes("Ver los más recientes"), "arriba dice que hay más nuevos");

  await h.tocar("Cargar más comentarios");
  assert.deepEqual(orden(h), ["Comentario 1", "Comentario 2", "Comentario 3", "Comentario 40", "Comentario 41"]);
  assert.ok(!h.botones().includes("Ver los más recientes"));
});

test("si los comentarios no llegaron no se dice que nadie ha comentado, ni al escribir uno", async () => {
  const h = await hilo({ comentarios: [], cursor: null, falloComentarios: true }, { comentarPublicacion: async () => ({ data: { id: "c9", created_at: HOY } }) });
  assert.doesNotMatch(textoDe(h.arbol()), /Nadie ha comentado/);
  h.uno("error", "No pudimos cargar los comentarios.");
  const { onEnviar } = h.uno("accionInteraccion", "comentar_comunidad") as unknown as { onEnviar: (e: EnvioDeMuro) => Promise<unknown> };
  await onEnviar({ texto: "Comentario 9", imagenes: [], clave: "k" });
  assert.deepEqual(orden(h), ["Comentario 9"]);
  h.uno("error", "No pudimos cargar los comentarios.");
  assert.match(textoDe((await hilo({ comentarios: [], cursor: null })).arbol()), /Nadie ha comentado/);
});

test("los comentarios que llegan al reintentar abren el hilo de nuevo, y los ya vistos se quedan aunque otra lectura falle", async () => {
  /** Con la misma clave React conserva lo que hay adentro; con otra, empieza de nuevo. */
  const claves = async (fallos: boolean[]) => {
    const pintor = pintorDeCliente();
    const { HiloConservado } = await cargarReal<{ HiloConservado: (props: { fallo: boolean; children: string }) => unknown }>("components/comunidades/hilo-conservado.tsx", { stubs: { react: pintor.react } });
    const props = { fallo: fallos[0]!, children: "hilo" };
    const h = pintor.montar(HiloConservado, props);
    return fallos.map((fallo) => {
      props.fallo = fallo;
      h.arbol();
      return (h.arbol() as { key: string }).key;
    });
  };
  const [sin, con, despues] = await claves([true, false, true]);
  assert.notEqual(sin, con);
  assert.equal(despues, con);
  assert.equal(new Set(await claves([false, true, false])).size, 1);

  const h = await hilo({ falloComentarios: true });
  assert.deepEqual(orden(h), ["Comentario 1", "Comentario 2", "Cargar más"]);
  assert.equal(buscarPorProp(h.arbol(), "error", "No pudimos cargar los comentarios.").length, 0);
});

test("el hilo de un evento enseña su tarjeta, y cada comentario se puede enlazar", async () => {
  const evento = { id: "e1" };
  const h = await hilo({ evento });
  assert.equal(h.uno("esCabeceraDeHilo", true).evento, evento);
  assert.equal(buscarPorProp(h.arbol(), "id", "comentario-c1").length, 1);
});

// --- Nada se sale de la pantalla ------------------------------------------------------------

test("un nombre sin espacios y un enlace largo se parten o se recortan", async () => {
  const nombre = "N".repeat(40);
  const cabecera = await pantalla("detalle-cabecera.tsx", "DetalleCabecera", {
    detalle: { id: COMUNIDAD, nombre, descripcion: "https://ejemplo.com/" + "a".repeat(90), mi_rol: "", disponible: true, soy_miembro: false, miembros_count: 1, publicaciones_count: 0 },
  }, {});
  const clases = (elemento: string, texto: string, arbol: unknown) =>
    String(buscarElementos(arbol, elemento).find((e) => textoDe(e).includes(texto))?.props?.className);
  assert.match(clases("h1", nombre, cabecera.arbol()), /break-words/);
  assert.match(clases("p", "https://", cabecera.arbol()), /break-words/);

  const tarjeta = await pantalla("post-card.tsx", "PostCard", { post: { ...POST, community_nombre: nombre }, currentUserId: "yo", conComunidad: true }, {}, SIN_FOTOS);
  assert.match(clases("span", nombre, tarjeta.arbol()), /truncate/);
});

// --- «Mis comunidades» y Descubrir ------------------------------------------------------------

const textoDeProps = (props: Record<string, unknown>) => textoDe(props.children);
async function inicio(props: object, acciones: Record<string, unknown>, stubs: Record<string, object> = {}) {
  return pantalla("comunidades-feed.tsx", "ComunidadesFeed", {
    user: YO, userLat: 19, userLng: -98, initialTab: "mias", muro: { posts: [], cursor: null }, mias: [], misSolicitudes: [], cercanas: null,
    cuota: { puede_fundar: true, siguiente_en: null, motivo: null }, ...props,
  }, acciones, { primerEfecto: true, stubs: { "@/hooks/useGeolocation": { useGeolocation: () => ({ state: { status: "idle" }, request() {} }) }, ...stubs } });
}

test("lo que la pestaña no pudo leer se dice en cada parte, y «Reintentar» lo vuelve a pedir", async () => {
  const sinLeer = async (initialTab: string, errores: object, props: object = {}) => {
    const pedidos: unknown[] = [];
    const m = await inicio({ initialTab, errores, ...props }, {}, { "@/lib/session-events": { invalidateSessionData: (ruta: string) => void pedidos.push(ruta) } });
    return { m, pedidos };
  };
  const NO_HAY = ["Aún no perteneces a ninguna comunidad", "Todavía no estás en ninguna comunidad", "Nadie ha fundado una comunidad por aquí"];
  const casos: Array<[string, object, string, object?]> = [
    ["muro", { mias: "No llegaron las mías." }, "No llegaron las mías."],
    ["muro", { mias: "No llegaron las mías.", muro: "No llegó el muro." }, "No llegaron las mías."],
    ["muro", { muro: "No llegó el muro." }, "No llegó el muro.", { mias: [{ id: "c1", disponible: true }] }],
    ["mias", { mias: "No llegaron las mías." }, "No llegaron las mías."],
    ["mias", { solicitudes: "No llegaron las solicitudes." }, "No llegaron las solicitudes.", { mias: [{ id: "c1", disponible: true }] }],
    ["descubrir", { mias: "No llegaron las mías." }, "No llegaron las mías.", { cercanas: [] }],
  ];
  for (const [tab, errores, dice, props] of casos) {
    const { m, pedidos } = await sinLeer(tab, errores, props);
    for (const titulo of NO_HAY) assert.equal(buscarPorProp(m.arbol(), "titulo", titulo).length, 0, `${tab}: ${titulo}`);
    (m.uno("error", dice) as unknown as { onReintentar: () => void }).onReintentar();
    assert.deepEqual(pedidos, ["/api/session/home"]);
  }
});

test("mientras se vuelve a pedir, «Reintentar» dice «Reintentando…» y no se puede tocar otra vez", async () => {
  const mias = [{ id: "c1", disponible: true }];
  const casos: Array<[string, object, object?]> = [
    ["muro", { mias: "Falló." }], ["muro", { muro: "Falló." }, { mias }], ["mias", { mias: "Falló." }],
    ["mias", { solicitudes: "Falló." }, { mias }], ["descubrir", { mias: "Falló." }, { cercanas: [] }],
  ];
  for (const pidiendo of [true, false]) {
    let pedidos = 0;
    for (const [initialTab, errores, props] of casos) {
      const m = await inicio({ initialTab, errores, pidiendo, ...props }, {}, { "@/lib/session-events": { invalidateSessionData: () => { pedidos += 1; } } });
      const aviso = await pantalla("buscar-comunidades.tsx", "Fallo", m.uno("error", "Falló."), {});
      const boton = buscarElementos(aviso.arbol(), "button")[0]!.props as Props;
      assert.deepEqual([textoDe(boton.children), boton["aria-disabled"]], pidiendo ? ["Reintentando…", true] : ["Reintentar", false], initialTab);
      assert.equal(boton.disabled, undefined, "un botón desactivado suelta el foco");
      boton.onClick?.();
    }
    assert.equal(pedidos, pidiendo ? 0 : casos.length);
  }
});

test("sin conexion, el aviso va con acentos", async () => {
  const mias = await inicio({ misSolicitudes: [{ id: "s1", community_id: COMUNIDAD, community_nombre: "Vecinos", status: "pendiente", created_at: HOY }] }, { cancelarSolicitud: cortada });
  await mias.tocar("Cancelar");
  await reposo();
  assert.deepEqual(mias.avisos, [["mal", "Sin conexión. No se canceló la solicitud."]]);
});

test("si las comunidades de cerca no llegan se dice por qué, y «Reintentar» las vuelve a pedir", async () => {
  // La segunda se corta por tardar: ahí el lento puede ser el servidor, y no se dice que falta la conexión.
  const cortes = [new TypeError("Failed to fetch"), new DOMException("signal is aborted without reason", "AbortError")];
  let pedidas = 0;
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const { ComunidadesFeed } = await cargarReal<{ ComunidadesFeed: (props: object) => unknown }>("components/comunidades/comunidades-feed.tsx", {
    aislarEntrada: { reales: ["@/lib/comunidades/al-dia", "@/lib/net/fallo-de-red"] },
    stubs: {
      react,
      "@/hooks/useGeolocation": { useGeolocation: () => ({ state: { status: "idle" }, request() {} }) },
      "@/lib/net/segundo-plano": { enSegundoPlano: () => async () => { throw cortes[pedidas++]; } },
    },
  });
  const descubrir = pintor.montar(ComunidadesFeed, {
    user: YO, userLat: 19, userLng: -98, initialTab: "descubrir", muro: { posts: [], cursor: null }, mias: [], misSolicitudes: [], cercanas: null,
    cuota: { puede_fundar: true, siguiente_en: null, motivo: null },
  });
  for (const dice of ["Sin conexión. Revisa tu red e inténtalo de nuevo.", "Está tardando más de lo normal. Inténtalo de nuevo."]) {
    descubrir.arbol();
    correr();
    await reposo();
    const [aviso] = buscarPorProp(descubrir.arbol(), "error", dice);
    assert.ok(aviso, dice);
    (aviso as { onReintentar: () => void }).onReintentar();
    assert.equal(buscarPorProp(descubrir.arbol(), "error", dice).length, 0);
  }
  assert.equal(pedidas, 2);
});

for (const [cuantas, dice] of [[30, /las 30 comunidades más cercanas/], [29, /a menos de 5 km de tu zona/]] as const) {
  test(`Descubrir con ${cuantas} comunidades no promete de más`, async () => {
    const cercanas = Array.from({ length: cuantas }, (_, i) => ({ id: `c${i}` }));
    assert.match(textoDe((await inicio({ initialTab: "descubrir", cercanas }, {})).arbol()), dice);
  });
}

test("con mas de 30 cerca, «Ver más» trae las que siguen sin repetir ninguna, y al acabar lo dice", async () => {
  const cercana = (i: number) => ({ id: `c${i}`, soy_miembro: false });
  const pedidas: unknown[] = [];
  const paginas: Array<() => object> = [
    () => { throw new TypeError("Failed to fetch"); },
    () => ({ items: [], error: "Vas muy rápido." }),
    () => ({ items: Array.from({ length: 30 }, (_, i) => cercana(i + 29)) }),
    () => ({ items: [cercana(90)] }),
  ];
  const m = await inicio({ initialTab: "descubrir", cercanas: Array.from({ length: 30 }, (_, i) => cercana(i)) }, {
    cargarDescubrir: async (pedido: unknown) => {
      pedidas.push(pedido);
      return paginas[pedidas.length - 1]!();
    },
  });
  const lista = () => (buscarPorProp(m.arbol(), "conBoton", true)[0]?.items as Array<{ id: string }>).map((c) => c.id);
  const aviso = () => buscarPorProp(m.arbol(), "role", "alert").map(textoDeProps);
  await m.tocar("Ver más");
  assert.deepEqual(aviso(), ["Sin conexión. Revisa tu red e inténtalo de nuevo."]);
  assert.equal(lista().length, 30);
  await m.tocar("Reintentar");
  assert.deepEqual(aviso(), ["Vas muy rápido."]);
  await m.tocar("Reintentar");
  assert.deepEqual(aviso(), []);
  assert.deepEqual(lista(), Array.from({ length: 59 }, (_, i) => `c${i}`), "la que venia en las dos sale una vez");
  assert.match(textoDe(m.arbol()), /las 59 comunidades más cercanas/);

  // En la que entre ya no la cuenta la base entre las que siguen.
  const { onEstado } = m.uno("conBoton", true) as unknown as { onEstado: (id: string, estado: object) => void };
  onEstado("c3", { soy_miembro: true, mi_rol: "member", solicitud_pendiente: false, miembros_count: 2 });
  await m.tocar("Ver más");
  assert.equal(lista().length, 60);
  assert.ok(!m.botones().includes("Ver más"));
  assert.match(textoDe(m.arbol()), /a menos de 5 km de tu zona/);
  assert.deepEqual(pedidas, [30, 30, 30, 58].map((desde) => ({ lat: 19, lng: -98, desde })));
});

test("a quien va a fundar la primera se le dice quien la vera ahi, no que solo la veran de cerca", async () => {
  const vacio = await inicio({ initialTab: "descubrir", cercanas: [] }, {});
  const [aviso] = buscarPorProp(vacio.arbol(), "titulo", "Nadie ha fundado una comunidad por aquí");
  assert.match(String(aviso?.texto), /: aquí la verán las personas a menos de 5 km\.$/);
});

// --- Volver al muro ----------------------------------------------------------------------------

test("al volver con «atrás», el muro carga lo que falta y baja hasta donde se estaba", async () => {
  let ganchos: Record<string, (...a: unknown[]) => unknown> = {};
  let entrada = "e1";
  let oyentes: Record<string, () => void> = {};
  const ventana = {
    scrollY: 0, innerHeight: 800,
    addEventListener: (que: string, oye: () => void) => (oyentes[que] = oye),
    removeEventListener: (que: string) => delete oyentes[que],
    scrollTo: ({ top }: { top: number }) => {
      ventana.scrollY = top;
      oyentes.scroll?.();
    },
  };
  const documentElement = { scrollHeight: 0 };
  const { useVolverAlMuro } = await cargarReal<typeof import("./use-volver-al-muro")>("components/comunidades/use-volver-al-muro.ts", {
    stubs: {
      react: { useRef: (i: unknown) => ganchos.useRef!(i), useEffect: (f: unknown, d: unknown) => ganchos.useEffect!(f, d) },
      "@/lib/navigation/retorno-comunidad": { currentCommunityEntryId: () => entrada },
    },
    globales: { window: ventana, document: { documentElement } },
  });
  /** Un muro recien abierto, con sus propios ganchos. */
  const abrir = () => {
    oyentes = {};
    ventana.scrollY = 0;
    const puestos: Array<{ current: unknown }> = [];
    let turno = 0;
    let antes: unknown[][] = [];
    return (publicaciones: number, hayMas: boolean) => {
      documentElement.scrollHeight = publicaciones * 200;
      turno = 0;
      const ahora: unknown[][] = [];
      const efectos: Array<() => void> = [];
      ganchos = {
        useRef: (inicial) => (puestos[turno++] ??= { current: inicial }),
        useEffect: (efecto, mira) => {
          const deps = mira as unknown[];
          if (!antes[ahora.length]?.every((v, i) => Object.is(v, deps[i]))) efectos.push(efecto as () => void);
          ahora.push(deps);
        },
      };
      useVolverAlMuro(true, publicaciones, hayMas);
      antes = ahora;
      efectos.forEach((efecto) => efecto());
    };
  };

  const primero = abrir();
  primero(90, true);
  ventana.scrollTo({ top: 10_702 });

  const vuelta = abrir();
  vuelta(30, true);
  assert.equal(ventana.scrollY, 5200, "al final de lo que hay, para que cargue lo siguiente");
  vuelta(60, true);
  assert.equal(ventana.scrollY, 10_702);

  const conToque = abrir();
  conToque(30, true);
  oyentes.touchstart?.();
  conToque(60, true);
  assert.equal(ventana.scrollY, 5200, "si la persona ya toco la pantalla, no se mueve");

  entrada = "e2";
  const nueva = abrir();
  nueva(30, true);
  assert.equal(ventana.scrollY, 0, "al abrirla de nuevo desde un enlace empieza arriba");
});
