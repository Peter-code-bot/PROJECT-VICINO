/**
 * La lista de /chat por páginas, en la pantalla: «Ver más», lo que llega en vivo, las
 * conversaciones de otras redes y el filtro por etiqueta. La memoria de sesión, los
 * ganchos y las consultas son los de verdad; la base es una lista en memoria que
 * contesta como mis_chats (la de verdad, en scripts/test-chats-por-paginas-sql.ts).
 */
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RedChatItem } from "../../../lib/chat-list-data";
import { listaDeChats } from "../../../lib/chat/lista-core";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso, type Peticion, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";
import { SessionCache } from "../../../lib/session-cache";

const YO = "00000000-0000-4000-8000-000000000001";
const AHORA = Date.parse("2026-12-20T18:00:00Z");
/** `horas` antes de ahora, como lo manda la base. */
const hace = (horas: number) => new Date(AHORA - horas * 3_600_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const cliente = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
/** Del chat `desde` al `hasta`, como los enseña la pantalla. */
const del = (desde: number, hasta: number) => Array.from({ length: hasta - desde + 1 }, (_, i) => String(desde + i));

type Pedido = { p_limite?: number; p_antes_de?: string; p_desde?: string; p_clientes?: string[] };

/** `cuantos` clientes le escribieron a YO: el chat 1 es de hace una hora, el 2 de hace dos. `sinLeer`: cuántos mensajes le faltan. */
function baseCon(cuantos: number, sinLeer: Record<number, number> = {}) {
  let chats = Array.from({ length: cuantos }, (_, i) => i + 1).map((n) => ({
    id: uuid(n), updated_at: hace(n), no_leidos_comprador: 0, no_leidos_vendedor: sinLeer[n] ?? 0, oculto_para_comprador: false, oculto_para_vendedor: false,
    comprador: { id: cliente(n), nombre: `Cliente ${n}`, foto: null, es_vendedor: false, seller_type: null, nombre_negocio: null },
    vendedor: { id: YO, nombre: "Yo", foto: null, es_vendedor: true, seller_type: null, nombre_negocio: null },
    ultimo_producto: null, messages: [],
  }));
  let mensajes = 0;
  const cambiar = (n: number, cambio: Partial<(typeof chats)[number]>) => { chats = chats.map((c) => (c.id === uuid(n) ? { ...c, ...cambio } : c)); };
  return {
    /** El cliente `n` escribe: su chat pasa a ser el más nuevo y queda sin leer. */
    escribe: (n: number) => { mensajes += 1; cambiar(n, { updated_at: hace(-mensajes / 60), no_leidos_vendedor: 1 }); },
    ocultar: (n: number) => cambiar(n, { oculto_para_vendedor: true }),
    misChats({ p_limite = 30, p_antes_de, p_desde, p_clientes }: Pedido): RespuestaFalsa {
      const mios = chats.filter((c) => !c.oculto_para_vendedor && (!p_clientes || p_clientes.includes(c.comprador.id)))
        .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
      const leidos = mios.filter((c) => c.no_leidos_vendedor === 0 && (!p_antes_de || c.updated_at < p_antes_de));
      const ademas = mios.filter((c) => (p_antes_de ? c.updated_at > p_desde! && c.updated_at > p_antes_de : c.no_leidos_vendedor > 0));
      const pagina = new Set([...ademas, ...leidos.slice(0, p_limite)]);
      const salen = mios.filter((c) => pagina.has(c));
      const ultimo = leidos[p_limite - 1];
      return { status: 200, body: { de: YO, chats: salen, siguiente: leidos.length > p_limite ? { fecha: ultimo!.updated_at, id: ultimo!.id, desde: salen[0]!.updated_at } : null } };
    },
  };
}

const CAIDA: RespuestaFalsa = { status: 500, body: { code: "XX000", details: null, hint: null, message: "fallo sintetico" } };
const deRed = (id: string, horas: number, no_leidos = 0): RedChatItem => ({
  id, plataforma: "instagram", nombre_perfil: "Ana", usuario_perfil: null, perfil_consultado_at: hace(1), ultimo_mensaje_texto: "Hola", ultimo_mensaje_at: hace(horas), no_leidos,
});

const FICHAS = "NEXT_PUBLIC_VICINO_FICHAS_DE_CLIENTE";
const bandera = process.env[FICHAS];
const poner = (valor: string | undefined) => { if (valor === undefined) delete process.env[FICHAS]; else process.env[FICHAS] = valor; };
afterEach(() => poner(bandera));

interface Opciones {
  redes?: RedChatItem[];
  /** Cliente → sus etiquetas. Con esto se enciende la bandera. */
  etiquetas?: Record<number, string[]>;
}

type Contesta = (peticion: Peticion) => RespuestaFalsa | Promise<RespuestaFalsa>;

/** Entra a /chat con la primera página ya dibujada por el servidor. */
async function entrar(base: ReturnType<typeof baseCon>, { redes, etiquetas }: Opciones = {}) {
  poner(etiquetas && "1");
  const contestar = (cuerpo: unknown) => base.misChats(cuerpo as Pedido);
  const enElServidor = crearSupabaseFalso({ usuario: { id: YO }, rpc: { mis_chats: contestar } }).cliente;
  const alPedir: Contesta[] = [];
  const navegador = crearSupabaseFalso({
    usuario: { id: YO }, rpc: { mis_chats: contestar },
    tablas: { fichas_de_cliente: Object.entries(etiquetas ?? {}).map(([n, lasSuyas]) => ({ cliente_id: cliente(Number(n)), etiquetas: lasSuyas, recordar_el: null, recordar_que: null })) },
    alPedir: (peticion) => (peticion.recurso === "rpc/mis_chats" ? alPedir.shift()?.(peticion) : undefined),
  });
  const leer = async (leidos: number) => {
    const { value } = await listaDeChats({ supabase: enElServidor as never, userId: YO }, leidos);
    return { ...value, whatsapp: null, redes: redes ? { conversaciones: redes, error: false } : null };
  };
  const releidas: string[] = [];
  const memoria = new SessionCache(YO, (async (url: string) => {
    releidas.push(url);
    return Response.json({ userId: YO, value: await leer(Number(new URL(url, "https://vicino.test").searchParams.get("leidos"))) });
  }) as unknown as typeof fetch);

  const pintor = pintorDeCliente();
  const efectos = conEfectos(pintor.react);
  const Fila = () => null;
  const VerMas = () => null;
  const BotonActualizar = () => null;
  const sentry = sentryEspia();
  const { ChatList } = await cargarReal<{ ChatList: (props: object) => unknown }>("app/(marketplace)/chat/chat-list.tsx", {
    stubs: {
      react: { ...React, ...efectos.react },
      "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams(), usePathname: () => "/chat" },
      "@sentry/nextjs": { ...sentry, getClient: () => ({}) },
      "@/components/layout/session-data-provider": {
        SessionScroll: () => null,
        DataRetry: () => null,
        useSessionData: (clave: string, semilla?: { value: unknown; renderId: string }) => {
          if (semilla && memoria.seed(clave, semilla.value, semilla.renderId)) memoria.subscribe(clave, () => {});
          return {
            ...memoria.snapshot<object>(clave), userId: YO, retry: () => memoria.load(clave, true),
            mutate: (cambio: (data: object) => object) => memoria.mutate(clave, cambio),
            extend: (de: object, valor: object, url: string) => memoria.extend(clave, de, valor, url),
          };
        },
      },
      "@/lib/supabase/client": { createClient: () => navegador.cliente },
      "@/lib/cuentas/use-cuentas": { useCuentas: () => [] },
      "./chat-item-card": { ChatItemCard: Fila },
      "@/app/(marketplace)/chat/chat-item-card": { ChatItemCard: Fila },
      "@/components/chat/ver-mas-chats": { VerMasChats: VerMas },
      "@/components/shared/boton-actualizar": { BotonActualizar },
      "./whatsapp/whatsapp-en-vivo": { WhatsAppEnVivo: () => null },
    },
  });

  const vista = pintor.montar(ChatList, { seed: { value: await leer(30), renderId: "render-1" } });
  const pintar = () => { const arbol = vista.arbol(); efectos.correr(); return arbol; };
  const calma = async () => { for (let i = 0; i < 6; i++) { pintar(); await new Promise((listo) => setTimeout(listo, 0)); } };
  const alFinal = () => buscarElementos(pintar(), VerMas)[0]?.props as { cargando: boolean; error: string | null; verMas(): Promise<void> } | undefined;
  const filas = () => buscarElementos(pintar(), Fila).map(({ props }) => props as { chat: { id: string }; onHidden?: () => void });
  await calma();
  return {
    releidas, sentry, alPedir, calma, alFinal,
    /** Lo que se le pasa al botón «Actualizar». */
    actualizar: () => buscarElementos(pintar(), BotonActualizar).map(({ props }) => props?.mensaje),
    pedidas: () => navegador.peticiones.filter(({ recurso }) => recurso === "rpc/mis_chats").map(({ cuerpo }) => cuerpo as Pedido),
    fichasPedidas: () => navegador.peticiones.some(({ recurso }) => recurso === "fichas_de_cliente"),
    /** Lo que se ve: el número de cada chat, o el id de la conversación de otra red. */
    chats: () => filas().map(({ chat }) => (chat.id.includes("-9000-") ? String(Number(chat.id.slice(-12))) : chat.id)),
    ocultar: (n: number) => { base.ocultar(n); filas().find(({ chat }) => chat.id === uuid(n))!.onHidden!(); },
    texto: () => textoDe(pintar()),
    filtros: () => vista.botones(),
    filtrar: async (nombre: string) => { await vista.tocar(nombre); await calma(); },
    verMas: async () => { await alFinal()!.verMas(); await calma(); },
    /** Llegó algo en vivo: es lo que hace invalidateSessionData. */
    avisan: async () => { memoria.invalidate("/api/session/chats"); await calma(); },
  };
}

/** Deja la próxima página en camino, ya contestada por la base, hasta que se suelte. */
function retener(base: ReturnType<typeof baseCon>, { alPedir }: { alPedir: Contesta[] }) {
  let soltar = () => {};
  alPedir.push(async ({ cuerpo }) => {
    const respuesta = base.misChats(cuerpo as Pedido);
    await new Promise<void>((listo) => { soltar = listo; });
    return respuesta;
  });
  return () => soltar();
}

test("se abre con los treinta más recientes, sin volver a pedirlos, y «Ver más» trae los que siguen hasta que ya no hay", async () => {
  const pantalla = await entrar(baseCon(70));
  assert.deepEqual(pantalla.chats(), del(1, 30));
  assert.deepEqual([pantalla.releidas, pantalla.pedidas()], [[], []]);

  await pantalla.verMas();
  assert.deepEqual(pantalla.chats(), del(1, 60));
  await pantalla.verMas();
  assert.deepEqual(pantalla.chats(), del(1, 70));

  assert.equal(pantalla.alFinal(), undefined);
  assert.deepEqual([pantalla.releidas, pantalla.pedidas().map((p) => p.p_limite)], [[], [30, 30]], "cada página se pide una vez");
});

test("con pocos chats no hay nada que pedir", async () => {
  const pantalla = await entrar(baseCon(30));
  assert.deepEqual([pantalla.chats(), pantalla.alFinal()], [del(1, 30), undefined]);
});

test("lo que está sin leer se ve desde el principio, por viejo que sea", async () => {
  const pantalla = await entrar(baseCon(100, { 40: 2, 99: 1 }));
  assert.deepEqual(pantalla.chats(), [...del(1, 30), "40", "99"]);
  await pantalla.verMas();
  assert.deepEqual(pantalla.chats(), [...del(1, 61), "99"]);
});

test("un mensaje que llega sube su chat arriba aunque no estuviera cargado, y no quita lo que ya se veía", async () => {
  const base = baseCon(100);
  const pantalla = await entrar(base);
  await pantalla.verMas();
  base.escribe(90);
  await pantalla.avisan();
  assert.deepEqual(pantalla.chats(), ["90", ...del(1, 60)]);
  assert.deepEqual(pantalla.releidas, ["/api/session/chats?leidos=60"]);
  await pantalla.verMas();
  assert.deepEqual(pantalla.chats(), ["90", ...del(1, 89), "91"], "y «Ver más» sigue donde iba");
});

test("si una página falla se dice, lo cargado se queda, y al reintentar llega", async () => {
  const pantalla = await entrar(baseCon(70));
  pantalla.alPedir.push(() => CAIDA);
  await pantalla.verMas();
  assert.deepEqual(pantalla.chats(), del(1, 30));
  const { cargando, error } = pantalla.alFinal()!;
  assert.deepEqual([cargando, error], [false, "No pudimos cargar más chats. Inténtalo de nuevo."]);
  assert.deepEqual(pantalla.sentry.captureException.llamadas.map(([, contexto]) => contexto), [{ tags: { feature: "chat", op: "ver_mas_chats" } }]);

  await pantalla.verMas();
  assert.deepEqual([pantalla.chats(), pantalla.alFinal()!.error], [del(1, 60), null]);
});

test("si en este navegador ya entró otra cuenta lo dice con «Actualizar»: pedir la página otra vez no serviría", async () => {
  const OTRA_CUENTA = "Tu sesión cambió a otra cuenta. Recarga la página para ver con cuál estás.";
  const pantalla = await entrar(baseCon(70));
  pantalla.alPedir.push(() => ({ status: 200, body: { de: cliente(1), chats: [], siguiente: null } }));
  await pantalla.verMas();
  assert.deepEqual([pantalla.alFinal(), pantalla.actualizar()], [undefined, [OTRA_CUENTA]]);
  assert.ok(pantalla.texto().includes(OTRA_CUENTA));
  assert.deepEqual(pantalla.chats(), del(1, 30), "lo cargado se queda");
});

test("mientras viene una página lo dice, y otro toque no la pide dos veces", async () => {
  const base = baseCon(70);
  const pantalla = await entrar(base);
  const soltar = retener(base, pantalla);
  const { verMas } = pantalla.alFinal()!;
  const toques = [verMas(), verMas()];
  await pantalla.calma();
  assert.deepEqual([pantalla.alFinal()!.cargando, pantalla.chats()], [true, del(1, 30)]);
  soltar();
  await Promise.all(toques);
  assert.deepEqual([pantalla.alFinal()!.cargando, pantalla.chats(), pantalla.pedidas().length], [false, del(1, 60), 1]);
});

test("si la lista se releyó mientras venía la página, no queda un hueco entre las dos", async () => {
  const base = baseCon(100);
  const pantalla = await entrar(base);
  const soltar = retener(base, pantalla);
  const toque = pantalla.alFinal()!.verMas();
  await pantalla.calma();
  for (const n of [45, 90, 91, 92]) base.escribe(n);
  await pantalla.avisan();
  assert.deepEqual(pantalla.chats(), ["92", "91", "90", "45", ...del(1, 30)]);
  soltar();
  await toque;
  assert.deepEqual(pantalla.releidas, ["/api/session/chats?leidos=30", "/api/session/chats?leidos=60"]);
  assert.deepEqual(pantalla.chats(), ["92", "91", "90", "45", ...del(1, 44), ...del(46, 61)]);
});

test("las conversaciones de otras redes salen en su lugar: una vieja espera a los chats que faltan; si está sin leer, no", async () => {
  const redes = [deRed("ayer", 10.5), deRed("vieja", 45.5), deRed("vieja sin leer", 80.5, 1), deRed("la mas vieja", 90.5)];
  const pantalla = await entrar(baseCon(70), { redes });
  assert.deepEqual(pantalla.chats(), [...del(1, 10), "ayer", ...del(11, 30), "vieja sin leer"]);
  await pantalla.verMas();
  assert.deepEqual(pantalla.chats(), [...del(1, 10), "ayer", ...del(11, 45), "vieja", ...del(46, 60), "vieja sin leer"]);
  await pantalla.verMas();
  assert.deepEqual(pantalla.chats(), [...del(1, 10), "ayer", ...del(11, 45), "vieja", ...del(46, 70), "vieja sin leer", "la mas vieja"]);
});

const ETIQUETAS = { 3: ["Mayoreo"], 50: ["Paga tarde"], 80: ["Mayoreo", "Paga tarde"], 81: ["Mayoreo"] };

test("el filtro por etiqueta encuentra también los chats que la lista todavía no ha traído", async () => {
  const pantalla = await entrar(baseCon(100), { etiquetas: ETIQUETAS });
  assert.deepEqual(pantalla.filtros(), ["Todos", "Mayoreo", "Paga tarde"]);

  await pantalla.filtrar("Paga tarde");
  assert.deepEqual([pantalla.chats(), pantalla.alFinal()], [["50", "80"], undefined]);
  await pantalla.filtrar("Mayoreo");
  assert.deepEqual(pantalla.chats(), ["3", "80", "81"]);
  assert.deepEqual(pantalla.pedidas().map((p) => p.p_clientes), [[cliente(50), cliente(80)], [cliente(3), cliente(80), cliente(81)]]);

  await pantalla.filtrar("Todos");
  assert.deepEqual([pantalla.chats(), pantalla.alFinal()?.cargando], [del(1, 30), false], "y la lista sigue donde iba");
});

test("con la lista entera el filtro usa lo que ya trajo", async () => {
  const pantalla = await entrar(baseCon(30), { etiquetas: { 3: ["Mayoreo"], 50: ["Ya no me escribe"] } });
  assert.deepEqual(pantalla.filtros(), ["Todos", "Mayoreo"]);
  await pantalla.filtrar("Mayoreo");
  assert.deepEqual([pantalla.chats(), pantalla.pedidas(), pantalla.alFinal()], [["3"], [], undefined]);
});

test("cuando la lista ya se trajo entera, el filtro no se queda con lo que buscó antes", async () => {
  const base = baseCon(60);
  const pantalla = await entrar(base, { etiquetas: { 3: ["Mayoreo"], 50: ["Mayoreo"] } });
  await pantalla.filtrar("Mayoreo");
  assert.deepEqual(pantalla.chats(), ["3", "50"]);
  await pantalla.filtrar("Todos");
  await pantalla.verMas();
  // El 50 se eliminó desde otro lado.
  base.ocultar(50);
  await pantalla.avisan();
  await pantalla.filtrar("Mayoreo");
  assert.deepEqual(pantalla.chats(), ["3"]);
});

test("si no se pudieron buscar los de una etiqueta se dice, se ven los que ya estaban y se puede reintentar", async () => {
  const pantalla = await entrar(baseCon(100), { etiquetas: ETIQUETAS });
  pantalla.alPedir.push(() => CAIDA);
  await pantalla.filtrar("Mayoreo");
  assert.deepEqual([pantalla.chats(), pantalla.alFinal()?.error], [["3"], "No pudimos cargar más chats. Inténtalo de nuevo."]);
  await pantalla.verMas();
  assert.deepEqual([pantalla.chats(), pantalla.alFinal()], [["3", "80", "81"], undefined]);
});

test("con un filtro puesto, lo que llega en vivo y lo que se elimina se ven al momento", async () => {
  const base = baseCon(100);
  const pantalla = await entrar(base, { etiquetas: ETIQUETAS });
  await pantalla.filtrar("Mayoreo");
  pantalla.ocultar(80);
  assert.deepEqual(pantalla.chats(), ["3", "81"], "sin esperar a que la base conteste");
  base.escribe(81);
  await pantalla.avisan();
  assert.deepEqual(pantalla.chats(), ["81", "3"]);
});

test("si ya no hay chats con esa etiqueta, lo dice", async () => {
  const base = baseCon(100);
  const pantalla = await entrar(base, { etiquetas: ETIQUETAS });
  await pantalla.filtrar("Paga tarde");
  for (const n of [50, 80]) pantalla.ocultar(n);
  await pantalla.calma();
  assert.deepEqual(pantalla.chats(), []);
  assert.match(pantalla.texto(), /No tienes chats con esta etiqueta/);
});

test("con las etiquetas apagadas ni se piden ni se ofrecen, y las páginas funcionan igual", async () => {
  const pantalla = await entrar(baseCon(70));
  await pantalla.verMas();
  assert.deepEqual([pantalla.fichasPedidas(), pantalla.filtros(), pantalla.chats()], [false, [], del(1, 60)]);
});

test("el botón se puede tocar, dice cuándo está ocupado y anuncia el error", async () => {
  const { VerMasChats } = await cargarReal<typeof import("../../../components/chat/ver-mas-chats")>("components/chat/ver-mas-chats.tsx");
  const pintado = (props: { cargando?: boolean; error?: string }) => renderToStaticMarkup(React.createElement(VerMasChats, { cargando: false, error: null, verMas: () => {}, ...props }));
  assert.match(pintado({}), /^<div[^>]*><button type="button" class="[^"]*\bh-11\b[^"]*">Ver más<\/button><\/div>$/);
  assert.match(pintado({ cargando: true }), /<button[^>]* disabled=""[^>]*>.*Ver más/);
  assert.match(pintado({ error: "No se pudo." }), /<p role="alert"[^>]*>No se pudo\.<\/p>.*<button(?![^>]* disabled="")[^>]*>Reintentar/);
});
