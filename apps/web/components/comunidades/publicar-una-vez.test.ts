/**
 * Repetir un envio del muro o de un hilo no deja dos publicaciones.
 *
 * Si se pierde la respuesta no se sabe si se publico. El cuadro repite el envio
 * con la misma clave y la base contesta con lo que ya guardo
 * (20261223180000_comunidades_publicar_una_vez.sql). Aqui se comprueba que la
 * clave llega desde el cuadro hasta la base, y que mientras no se sepa nada no
 * se borran las fotos de una publicacion que quiza ya se ve.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MENSAJE_GENERICO } from "../../lib/comunidades/errores";
import { MENSAJE_OTRA_VERSION } from "../../lib/sin-lanzar";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { crearAlmacenFalso } from "../../lib/cuentas/pruebas-entorno";
import type { EnvioDeMuro } from "./post-composer";

const COMUNIDAD = "00000000-0000-4000-8000-000000000001";
const YO = "00000000-0000-4000-8000-000000000002";
const MADRE = "00000000-0000-4000-8000-000000000003";
const PUBLICADA = "00000000-0000-4000-8000-000000000004";
const CLAVE = "00000000-0000-4000-8000-000000000005";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AHORA = "2026-12-22T18:00:00Z";
const ACCIONES = "@/app/(marketplace)/comunidades/actions";

type Respuesta = () => Promise<string | null>;
const publicado: Respuesta = async () => null;
const cortada: Respuesta = async () => {
  throw new TypeError("Failed to fetch");
};
const deOtraVersion: Respuesta = async () => {
  throw Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" });
};
const reposo = () => new Promise((listo) => setImmediate(listo));

// --- El cuadro de escribir ---------------------------------------------------------

/** El cuadro real, con el almacen de fotos fingido. Cada envio contesta lo que toque, en orden. */
async function cuadro(respuestas: Respuesta[], globales: Record<string, unknown> = {}) {
  const envios: EnvioDeMuro[] = [];
  const borradas: string[] = [];
  let subidas = 0;
  const pintor = pintorDeCliente();
  const { PostComposer } = await cargarReal<{ PostComposer: (props: Record<string, unknown>) => unknown }>(
    "components/comunidades/post-composer.tsx",
    {
      aislarEntrada: { reales: ["@/lib/comunidades/errores", "@/lib/cortar-texto", "@/lib/nuevo-uuid", "@/lib/sin-lanzar", "@vicino/shared"] },
      globales,
      stubs: {
        react: pintor.react,
        "@/lib/supabase/client": { createClient: () => ({}) },
        "@/lib/comunidades/media": {
          MAX_IMAGENES_POR_PUBLICACION: 4,
          admitirImagenes: (antes: File[], nuevas: File[]) => ({ imagenes: [...antes, ...nuevas], aviso: "" }),
          subirImagenesComunidad: async (_supabase: unknown, _comunidad: string, _autor: string, fotos: File[]) => {
            subidas += 1;
            return fotos.map((foto) => `subida-${subidas}/${foto.name}`);
          },
        },
        "@/lib/comunidades/descartar-fotos": {
          descartarFotosDeComunidad: async (rutas: string[]) => { borradas.push(...rutas); },
        },
      },
    },
  );
  const pintado = pintor.montar(PostComposer, {
    placeholder: "Escribe",
    communityId: COMUNIDAD,
    autorId: YO,
    accionInteraccion: "publicar_post_comunidad",
    onEnviar: (envio: EnvioDeMuro) => {
      envios.push(envio);
      return (respuestas[envios.length - 1] ?? publicado)();
    },
  });
  const cambiar = (valor: string | string[]) => {
    const target = Array.isArray(valor) ? { files: valor.map((nombre) => new File(["x"], nombre)), value: "" } : { value: valor };
    const [campo] = Array.isArray(valor)
      ? buscarPorProp(pintado.arbol(), "type", "file")
      : buscarElementos(pintado.arbol(), "textarea").map((elemento) => elemento.props ?? {});
    (campo?.onChange as (evento: unknown) => void)({ target });
  };
  return {
    ...pintado,
    envios,
    borradas,
    escribir: (texto: string) => cambiar(texto),
    elegir: (...fotos: string[]) => cambiar(fotos),
    enviar: async () => {
      await pintado.tocar("Publicar");
      await reposo();
    },
  };
}

test("si se pierde la respuesta, repetir manda la misma clave", async () => {
  const c = await cuadro([cortada, publicado]);
  c.escribir("Se vende pan");
  c.elegir("pan.png");
  await c.enviar();
  await c.enviar();
  assert.equal(c.envios.length, 2);
  assert.match(String(c.envios[0]?.clave), UUID);
  assert.deepEqual(c.envios[1], c.envios[0]);
});

test("un motivo del servidor tampoco cambia la clave: quiza lo que fallo fue contestar", async () => {
  const c = await cuadro([async () => MENSAJE_GENERICO, publicado]);
  c.escribir("Hola");
  await c.enviar();
  await c.enviar();
  assert.match(String(c.envios[0]?.clave), UUID);
  assert.deepEqual(c.envios[1], c.envios[0]);
});

test("cada cambio de texto o de fotos es otro envio", async () => {
  const c = await cuadro([cortada, cortada, cortada]);
  c.escribir("Se vende pan");
  await c.enviar();
  c.escribir("Se vende pan dulce");
  await c.enviar();
  c.elegir("pan.png");
  await c.enviar();
  assert.equal(new Set(c.envios.map((envio) => envio.clave)).size, 3);
});

test("lo que ya se publico se puede volver a publicar igual", async () => {
  const c = await cuadro([publicado, publicado]);
  for (let i = 0; i < 2; i += 1) {
    c.escribir("Hoy hay pan");
    await c.enviar();
  }
  assert.equal(c.envios[1]?.texto, "Hoy hay pan");
  assert.notEqual(c.envios[1]?.clave, c.envios[0]?.clave);
});

test("un iPhone que no trae randomUUID tambien manda su clave", async () => {
  const c = await cuadro([cortada, publicado], { crypto: { getRandomValues: (bytes: Uint8Array) => crypto.getRandomValues(bytes) } });
  c.escribir("Hola");
  await c.enviar();
  await c.enviar();
  assert.match(String(c.envios[0]?.clave), UUID);
  assert.deepEqual(c.envios[1], c.envios[0]);
});

test("desde una pagina de la version anterior, el aviso trae el boton para actualizarla", async () => {
  const c = await cuadro([deOtraVersion]);
  c.escribir("Hola");
  await c.enviar();
  assert.equal(buscarPorProp(c.arbol(), "mensaje", MENSAJE_OTRA_VERSION).length, 1);
  assert.match(textoDe(c.arbol()), /VICINO se actualizó/);
});

for (const [caso, respuesta] of [
  ["se corto la llamada", cortada],
  ["el servidor no supo que paso", async () => MENSAJE_GENERICO],
] as Array<[string, Respuesta]>) {
  test(`si ${caso}, quitar una foto no borra las que quiza ya se ven`, async () => {
    const c = await cuadro([respuesta, publicado]);
    c.elegir("a.png", "b.png");
    await c.enviar();
    await c.tocar("Quitar la imagen 2");
    await c.enviar();
    assert.deepEqual(c.borradas, []);
    assert.deepEqual(c.envios.map((envio) => envio.imagenes), [["subida-1/a.png", "subida-1/b.png"], ["subida-2/a.png"]]);
  });
}

test("si el servidor dijo que no, quitar una foto si borra las que nadie va a usar", async () => {
  const c = await cuadro([async () => "Llegaste al límite de 10 publicaciones en 24 horas."]);
  c.elegir("a.png", "b.png");
  await c.enviar();
  await c.tocar("Quitar la imagen 2");
  assert.deepEqual(c.borradas, ["subida-1/a.png", "subida-1/b.png"]);
});

// --- Salir de la pantalla con el envio en camino y regresar ------------------------------

/** El muro abierto las veces que haga falta sin recargar la pagina: `subida` la suelta la prueba. */
async function pagina(respuestas: Respuesta[] = [], subida: () => Promise<void> = async () => {}) {
  const envios: Array<{ pantalla: number; envio: EnvioDeMuro }> = [];
  let ganchos: Record<string, unknown> = {};
  const deAhora = (nombre: string) => (...datos: unknown[]) => (ganchos[nombre] as (...datos: unknown[]) => unknown)(...datos);
  const { PostComposer } = await cargarReal<{ PostComposer: (props: Record<string, unknown>) => unknown }>(
    "components/comunidades/post-composer.tsx",
    {
      aislarEntrada: {
        reales: ["@/lib/comunidades/borrador-muro", "@/lib/comunidades/errores", "@/lib/cortar-texto", "@/lib/nuevo-uuid", "@/lib/sin-lanzar", "@vicino/shared"],
      },
      globales: { sessionStorage: crearAlmacenFalso() },
      stubs: {
        react: { useState: deAhora("useState"), useRef: deAhora("useRef"), useEffect: deAhora("useEffect") },
        "@/lib/supabase/client": { createClient: () => ({}) },
        "@/lib/comunidades/media": {
          MAX_IMAGENES_POR_PUBLICACION: 4,
          admitirImagenes: (_antes: File[], nuevas: File[]) => ({ imagenes: nuevas, aviso: "" }),
          subirImagenesComunidad: async (_supabase: unknown, _comunidad: string, _autor: string, fotos: File[]) => {
            await subida();
            return fotos.map((foto) => `subida/${foto.name}`);
          },
        },
      },
    },
  );
  let pantallas = 0;
  return {
    envios,
    abrir: (hiloId?: string) => {
      const pantalla = ++pantallas;
      const pintor = pintorDeCliente();
      const conSusEfectos = conEfectos(pintor.react);
      const pintado = pintor.montar((props: Record<string, unknown>) => { ganchos = conSusEfectos.react; return PostComposer(props); }, {
        placeholder: "Escribe", communityId: COMUNIDAD, autorId: YO, hiloId, accionInteraccion: "publicar_post_comunidad",
        onEnviar: (envio: EnvioDeMuro) => {
          envios.push({ pantalla, envio });
          return (respuestas[envios.length - 1] ?? publicado)();
        },
      });
      const caja = () => buscarElementos(pintado.arbol(), "textarea")[0]!.props!;
      caja();
      conSusEfectos.correr();
      return {
        escribir: (value: string) => (caja().onChange as (evento: unknown) => void)({ target: { value } }),
        elegir: (foto: string) => (buscarPorProp(pintado.arbol(), "type", "file")[0]!.onChange as (evento: unknown) => void)({ target: { files: [new File(["x"], foto)], value: "" } }),
        enviar: () => pintado.tocar("Publicar"),
        ver: () => ({ texto: caja().value, ocupado: caja().disabled, dice: buscarPorProp(pintado.arbol(), "role", "status").map((aviso) => textoDe(aviso.children)) }),
      };
    },
  };
}

test("si se sale mientras suben las fotos y se regresa, no se ofrece otra vez: al terminar se ve en el muro", async () => {
  let subio = () => {};
  const { abrir, envios } = await pagina([], () => new Promise((listo) => { subio = listo; }));
  const antes = abrir();
  antes.escribir("Se vende pan");
  antes.elegir("pan.png");
  void antes.enviar();
  await reposo();

  const ahora = abrir();
  assert.deepEqual(ahora.ver(), { texto: "Se vende pan", ocupado: true, dice: ["Publicando…"] });
  assert.equal(abrir(MADRE).ver().ocupado, false, "el hilo es otro cuadro");
  subio();
  await reposo();
  await reposo();
  assert.deepEqual(ahora.ver(), { texto: "", ocupado: false, dice: [] });
  assert.deepEqual(envios.map(({ pantalla }) => pantalla), [1, 2]);
  assert.deepEqual(envios[1]!.envio, envios[0]!.envio, "la misma clave: la base contesta con la que ya guardó");
  assert.deepEqual(abrir().ver(), { texto: "", ocupado: false, dice: [] }, "y ya no queda borrador");
});

test("si lo que iba en camino no salió, al regresar vuelve con su motivo y repetirlo lleva la misma clave", async () => {
  let cortar = () => {};
  const { abrir, envios } = await pagina([() => new Promise((_, falla) => { cortar = () => falla(new TypeError("Failed to fetch")); })]);
  const antes = abrir();
  antes.escribir("Se vende pan");
  void antes.enviar();
  await reposo();
  const ahora = abrir();
  cortar();
  await reposo();
  const { texto, ocupado, dice } = ahora.ver();
  assert.deepEqual([texto, ocupado, dice.length], ["Se vende pan", false, 2]);
  assert.match(dice[0]!, /^Recuperamos lo que estabas escribiendo/);
  assert.match(dice[1]!, /^No sabemos si se envió/);
  await ahora.enviar();
  assert.equal(envios[1]!.envio.clave, envios[0]!.envio.clave);
});

test("si se publicó pero no se pudo traer al muro, lo dice en vez de dejar el cuadro vacío sin más", async () => {
  let contestar = () => {};
  const { abrir } = await pagina([() => new Promise((listo) => { contestar = () => listo(null); }), async () => MENSAJE_GENERICO]);
  const antes = abrir();
  antes.escribir("Se vende pan");
  void antes.enviar();
  await reposo();
  const ahora = abrir();
  contestar();
  await reposo();
  await reposo();
  assert.deepEqual(ahora.ver(), { texto: "", ocupado: false, dice: ["Ya se publicó. Actualiza la página para verlo."] });
});

// --- El muro y el hilo ----------------------------------------------------------------

/** Una pantalla real con su lista de verdad y las acciones cambiadas. */
async function pantalla(archivo: string, componente: string, props: Record<string, unknown>, acciones: Record<string, unknown>) {
  const pintor = pintorDeCliente();
  const modulo = await cargarReal<Record<string, (props: Record<string, unknown>) => unknown>>(`components/comunidades/${archivo}`, {
    aislarEntrada: { reales: ["@/hooks/use-infinite-cursor", "@vicino/shared"] },
    stubs: {
      react: { ...pintor.react, useCallback: (fn: unknown) => fn, useMemo: (crear: () => unknown) => crear() },
      "next/navigation": { useRouter: () => ({}) },
      [ACCIONES]: acciones,
    },
  });
  const abierta = modulo[componente];
  assert.ok(abierta, `${archivo} exporta ${componente}`);
  const pintada = pintor.montar(abierta, props);
  return {
    ...pintada,
    enviar: (accion: string, envio: EnvioDeMuro) => {
      const [caja] = buscarPorProp(pintada.arbol(), "accionInteraccion", accion);
      return (caja?.onEnviar as (envio: EnvioDeMuro) => Promise<string | null>)(envio);
    },
  };
}
const PERSONA = { id: YO, nombre: "Ana", foto: null };
const ENVIO: EnvioDeMuro = { texto: "Yo", imagenes: [], clave: CLAVE };

test("el muro pasa la clave a la accion", async () => {
  const pedidas: unknown[] = [];
  const muro = await pantalla("muro-comunidad.tsx", "MuroComunidad", {
    communityId: COMUNIDAD, initialPosts: [], initialCursor: null, currentUser: PERSONA, puedoPublicar: true,
  }, {
    publicarEnComunidad: async (pedida: unknown) => {
      pedidas.push(pedida);
      return { data: { id: PUBLICADA, created_at: AHORA } };
    },
  });
  assert.equal(await muro.enviar("publicar_post_comunidad", ENVIO), null);
  assert.deepEqual(pedidas, [{ community_id: COMUNIDAD, texto: "Yo", imagenes: [], clave: CLAVE }]);
});

/** El hilo abierto con un comentario por cargar: el que se guardo sin que llegara la respuesta. */
async function hilo(yaVenia = false) {
  const pedidas: unknown[] = [];
  const guardado = { id: PUBLICADA, author_id: YO, author_nombre: "Ana", author_foto: "", cuerpo: "Yo", imagenes: [], created_at: AHORA, puedo_borrar: true };
  const abierto = await pantalla("hilo-publicacion.tsx", "HiloPublicacion", {
    post: { id: MADRE, community_id: COMUNIDAD, comentarios_count: yaVenia ? 1 : 0 }, comentarios: yaVenia ? [guardado] : [],
    cursor: { created_at: AHORA, id: MADRE },
    currentUser: PERSONA, puedoComentar: true, puedoModerar: false,
  }, {
    cargarComentarios: async () => ({ items: [guardado], nextCursor: null }),
    comentarPublicacion: async (pedida: unknown) => {
      pedidas.push(pedida);
      return { data: { id: PUBLICADA, created_at: AHORA } };
    },
  });
  return {
    ...abierto,
    pedidas,
    comentarios: () => buscarElementos(abierto.arbol(), "li").map((fila) => fila.key),
    cuantosDice: () => (buscarPorProp(abierto.arbol(), "esCabeceraDeHilo", true)[0]?.post as { comentarios_count: number }).comentarios_count,
  };
}

test("el hilo pasa la clave a la accion y pinta el comentario", async () => {
  const h = await hilo();
  assert.equal(await h.enviar("comentar_comunidad", ENVIO), null);
  assert.deepEqual(h.pedidas, [{ community_id: COMUNIDAD, parent_post_id: MADRE, texto: "Yo", imagenes: [], clave: CLAVE }]);
  assert.deepEqual(h.comentarios(), [PUBLICADA]);
  assert.equal(h.cuantosDice(), 1);
});

test("si el comentario ya habia llegado con «Cargar más», repetir no lo pinta dos veces", async () => {
  const h = await hilo();
  await h.tocar(String(h.botones().find((nombre) => /más/.test(nombre))));
  assert.deepEqual(h.comentarios(), [PUBLICADA]);
  await h.enviar("comentar_comunidad", ENVIO);
  assert.deepEqual(h.comentarios(), [PUBLICADA]);
  assert.equal(h.cuantosDice(), 1);
});

test("si el comentario ya venía con la página, repetir no lo cuenta dos veces", async () => {
  const h = await hilo(true);
  await h.enviar("comentar_comunidad", ENVIO);
  assert.deepEqual(h.comentarios(), [PUBLICADA]);
  assert.equal(h.cuantosDice(), 1);
});

// --- La accion ---------------------------------------------------------------------------

type Accion = (entrada: Record<string, unknown>) => Promise<{ error?: string; data?: unknown }>;

async function acciones() {
  const llamadas: unknown[][] = [];
  const supabase = {
    auth: { getUser: async () => ({ data: { user: { id: YO } }, error: null }) },
    rpc: async (...llamada: unknown[]) => {
      llamadas.push(llamada);
      return { data: { id: PUBLICADA, created_at: AHORA }, error: null };
    },
  };
  const libre = async () => ({ ok: true });
  const modulo = await cargarReal<Record<string, Accion>>("app/(marketplace)/comunidades/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => supabase },
      "@/lib/rate-limit": { enforce: libre, getClientIp: () => "192.0.2.1", readHeavyRateLimit: null, writeRateLimit: null },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
      "next/headers": { headers: async () => new Headers() },
    },
  });
  return { llamadas, publicar: modulo.publicarEnComunidad!, comentar: modulo.comentarPublicacion! };
}
const DE_LA_BASE = { p_community_id: COMUNIDAD, p_texto: "Hola", p_imagenes: [] };

test("la accion manda la clave a la base, y sin clave no la nombra", async () => {
  const { llamadas, publicar, comentar } = await acciones();
  const envio = { community_id: COMUNIDAD, texto: "Hola" };
  const bien = { data: { id: PUBLICADA, created_at: AHORA } };
  assert.deepEqual(await publicar({ ...envio, clave: CLAVE }), bien);
  assert.deepEqual(await comentar({ ...envio, parent_post_id: MADRE, clave: CLAVE }), bien);
  assert.deepEqual(await publicar(envio), bien);
  assert.deepEqual(llamadas, [
    ["publicar_en_comunidad", { ...DE_LA_BASE, p_clave: CLAVE }],
    ["publicar_en_comunidad", { ...DE_LA_BASE, p_parent_post_id: MADRE, p_clave: CLAVE }],
    ["publicar_en_comunidad", DE_LA_BASE],
  ]);
});

test("una clave que no es una clave no llega a la base", async () => {
  const { llamadas, publicar, comentar } = await acciones();
  const envio = { community_id: COMUNIDAD, texto: "Hola", clave: "la-que-sea" };
  assert.ok((await publicar(envio)).error);
  assert.ok((await comentar({ ...envio, parent_post_id: MADRE })).error);
  assert.deepEqual(llamadas, []);
});
