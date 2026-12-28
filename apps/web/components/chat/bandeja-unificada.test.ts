/**
 * La bandeja de varias cuentas, por páginas: qué pide cada cuenta, cuándo sale cada fila
 * y qué hace «Ver más». La bandeja y la carga de cada cuenta dormida son las de verdad;
 * lo que contesta cada carga lo pone la prueba. Lo que se ve en el navegador, en
 * scripts/test-bandeja-unificada-browser.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import type { EstadoLista } from "../../lib/chat/cargar-lista-de-cuenta";
import { CHATS_POR_PAGINA, MAX_CHATS_LEIDOS, type ChatDeLista, type CorteDeChats } from "../../lib/chat/lista-core";
import { buscarElementos, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe, type ComponentePintado, type PintorDeCliente } from "../../lib/pruebas/pintar-cliente";

const A = "00000000-0000-4000-8000-00000000000a"; // la activa
const B = "00000000-0000-4000-8000-00000000000b"; // una dormida
const cuentaGuardada = (userId: string, nombre: string) => ({
  userId, nombre, email: null, username: null, foto: null, accessToken: "t", refreshToken: "r", ultimoUso: 1,
});

const AHORA = Date.parse("2026-12-20T18:00:00Z");
const hace = (horas: number) => new Date(AHORA - horas * 3_600_000).toISOString();
/** El chat `n` de una cuenta, con su último mensaje de hace `horas`. */
const chat = (de: string, n: number, horas: number, sinLeer = 0): ChatDeLista => ({
  id: `${de === A ? "a" : "b"}${n}`, updated_at: hace(horas), no_leidos_comprador: 0, no_leidos_vendedor: sinLeer,
  oculto_para_comprador: false, oculto_para_vendedor: false, ultimo_producto: null, ultimo_mensaje: null,
  comprador: { id: "x", nombre: "Ana", foto: null }, vendedor: { id: de, nombre: "Yo", foto: null },
}) as unknown as ChatDeLista;
/** Los chats `desde`..`hasta` de una cuenta, uno cada `cada` horas. */
const chats = (de: string, desde: number, hasta: number, cada: number) =>
  Array.from({ length: hasta - desde + 1 }, (_, i) => chat(de, desde + i, (desde + i) * cada));
const corte = (horas: number): CorteDeChats => ({ fecha: hace(horas), id: "c", desde: hace(0) });
const ok = (lista: ChatDeLista[], siguiente: CorteDeChats | null): EstadoLista => ({ estado: "ok", chats: lista, siguiente });
const CAIDA: EstadoLista = { estado: "reintentando", dentroDeMs: 30_000 };
const ids = (de: "a" | "b", desde: number, hasta: number) => Array.from({ length: hasta - desde + 1 }, (_, i) => `${de}${desde + i}`);

/**
 * La activa trae un chat cada hora; la dormida, uno cada media. Con treinta de cada una, la
 * dormida llega hasta hace 15 horas y la activa hasta hace 30.
 */
async function abrir({ tope = MAX_CHATS_LEIDOS } = {}) {
  const cargas: Array<{ cuenta: string; leidos: number | undefined; contestar(estado: EstadoLista): void }> = [];
  const esperas: number[] = [];
  let revision = new Map<string, number>();
  const verMasDeActiva = espia<[]>();
  const [Fila, VerMas, Filtros, Actualizar] = [() => null, () => null, () => null, () => null];

  // Cada componente guarda su estado en su propio pintor, como en React.
  let enTurno: PintorDeCliente;
  const { react, correr } = conEfectos(Object.fromEntries(["useState", "useRef"].map((gancho) =>
    [gancho, (...valores: unknown[]) => (enTurno.react[gancho] as (...v: unknown[]) => unknown)(...valores)])));
  const { BandejaUnificada } = await cargarReal<{ BandejaUnificada: (props: object) => unknown }>("components/chat/bandeja-unificada.tsx", {
    stubs: {
      react: { ...React, ...react },
      "@/app/(marketplace)/chat/chat-item-card": { ChatItemCard: Fila },
      "./ver-mas-chats": { VerMasChats: VerMas },
      "./filtros-cuentas": { FiltrosCuentas: Filtros },
      "@/components/shared/boton-actualizar": { BotonActualizar: Actualizar },
      "@/lib/chat/lista-core": { CHATS_POR_PAGINA, MAX_CHATS_LEIDOS: tope },
      "@/hooks/use-no-leidos-cuentas": { useNoLeidosPorCuenta: () => ({ porCuenta: new Map(), revision }) },
      "@/lib/chat/cargar-lista-de-cuenta": {
        cargarListaDeCuenta: (cuenta: string, { leidos }: { leidos?: number }) => new Promise<EstadoLista>((contestar) => cargas.push({ cuenta, leidos, contestar })),
      },
      "@/lib/cuentas/puertos": { clienteDeCuenta: () => ({}), llaveroDelTelefono: () => ({}), reportarCuentas: () => {} },
      "@/lib/cuentas/use-cuentas": { useCuentas: () => [cuentaGuardada(A, "Pedro"), cuentaGuardada(B, "Tacos Lupe")] },
    },
    // El reintento de 30 s no se espera: solo se apunta.
    globales: { setTimeout: (_: unknown, ms: number) => { esperas.push(ms); return 0; }, clearTimeout: () => {} },
  });

  let props: Record<string, unknown> = {
    activa: A, chatsDeActiva: chats(A, 1, 30, 1), externasDeActiva: [], alOcultarDeActiva: () => {}, alVencida: () => {}, vacio: null,
    masDeActiva: { siguiente: corte(30), cargando: false, error: null, verMas: verMasDeActiva },
  };
  const bandeja = pintorDeCliente();
  const deDormida = new Map<string, { pintor: PintorDeCliente; pintado?: ComponentePintado }>();
  const cargadores = (nodo: unknown): Array<{ type: (props: object) => unknown; props: { userId: string } }> =>
    Array.isArray(nodo) ? nodo.flatMap(cargadores)
      : typeof nodo === "object" && nodo !== null && "props" in nodo
        ? [...("alEstado" in (nodo as { props: object }).props ? [nodo as never] : []), ...cargadores((nodo as { props: { children?: unknown } }).props.children)]
        : [];
  const pintar = () => {
    enTurno = bandeja;
    const arbol = bandeja.montar(BandejaUnificada, props).arbol();
    for (const { type, props: suyas } of cargadores(arbol)) {
      const { pintor } = deDormida.get(suyas.userId) ?? { pintor: pintorDeCliente() };
      deDormida.set(suyas.userId, { pintor });
      enTurno = pintor;
      pintor.montar(type, suyas).arbol();
    }
    correr();
    return arbol;
  };
  const calma = async () => { for (let i = 0; i < 4; i++) { pintar(); await new Promise((listo) => setTimeout(listo, 0)); } };
  const alFinal = () => buscarElementos(pintar(), VerMas)[0]?.props as { cargando: boolean; error: string | null; verMas(): void } | undefined;
  await calma();
  return {
    cargas, esperas, verMasDeActiva, alFinal,
    actualizar: () => buscarElementos(pintar(), Actualizar).map(({ props }) => props?.mensaje),
    avisos: () => buscarElementos(pintar(), "div").filter(({ props }) => props?.role === "alert").map(({ props }) => textoDe(props?.children)),
    pedidas: () => cargas.map(({ cuenta, leidos }) => [cuenta, leidos]),
    contesta: async (estado: EstadoLista) => { cargas.at(-1)!.contestar(estado); await calma(); },
    filas: () => buscarElementos(pintar(), Fila).map((fila) => (fila.props!.chat as { id: string }).id),
    noLeidos: () => (buscarElementos(pintar(), Filtros)[0]!.props!.opciones as Array<{ noLeidos: number }>).map((opcion) => opcion.noLeidos),
    filtrar: async (cuenta: string) => { (buscarElementos(pintar(), Filtros)[0]!.props!.alElegir as (f: string) => void)(cuenta); await calma(); },
    verMas: async () => { alFinal()!.verMas(); await calma(); },
    avisan: async () => { revision = new Map(revision).set(B, (revision.get(B) ?? 0) + 1); await calma(); },
    conProps: async (cambios: object) => { props = { ...props, ...cambios }; await calma(); },
  };
}

/** Mezcladas por hora: de la activa hasta `horas`, de la dormida hasta `horas`; a igual hora, la activa primero. */
const mezcla = (horas: number) => Array.from({ length: horas * 2 }, (_, i) => i + 1).flatMap((n) => (n % 2 === 0 ? [`a${n / 2}`, `b${n}`] : [`b${n}`]));

test("cada cuenta trae su primera página, y no sale una fila que pueda tener otra en medio", async () => {
  const bandeja = await abrir();
  assert.deepEqual(bandeja.pedidas(), [[B, 30]]);
  assert.deepEqual(bandeja.filas(), ids("a", 1, 30), "mientras la dormida no contesta, la activa entera");
  await bandeja.contesta(ok([...chats(B, 1, 30, 0.5), chat(B, 200, 200, 4)], corte(15)));
  assert.deepEqual(bandeja.filas(), [...mezcla(15), "b200"]);
  assert.deepEqual(bandeja.noLeidos(), [4, 0, 4]);
});

test("«Ver más» trae lo que sigue de las dos cuentas y espera a que lleguen", async () => {
  const bandeja = await abrir();
  await bandeja.contesta(ok(chats(B, 1, 30, 0.5), corte(15)));
  await bandeja.verMas();
  assert.equal(bandeja.verMasDeActiva.llamadas.length, 1);
  assert.deepEqual(bandeja.pedidas().slice(1), [[B, 60]]);
  assert.deepEqual([bandeja.alFinal()!.cargando, bandeja.filas()], [true, mezcla(15)]);

  await bandeja.contesta(ok(chats(B, 1, 50, 0.5), null));
  await bandeja.conProps({ chatsDeActiva: chats(A, 1, 40, 1), masDeActiva: null });
  assert.deepEqual([bandeja.filas(), bandeja.alFinal()], [[...mezcla(25), ...ids("a", 26, 40)], undefined]);

  // Un cambio en la base de la dormida relee hasta donde ya se ve.
  await bandeja.avisan();
  assert.deepEqual(bandeja.pedidas().at(-1), [B, 60]);
});

test("con el filtro en una cuenta, «Ver más» es solo de esa", async () => {
  const bandeja = await abrir();
  await bandeja.contesta(ok(chats(B, 1, 30, 0.5), corte(15)));
  await bandeja.filtrar(A);
  assert.deepEqual(bandeja.filas(), ids("a", 1, 30));
  await bandeja.verMas();
  assert.deepEqual([bandeja.verMasDeActiva.llamadas.length, bandeja.cargas.length], [1, 1]);
  await bandeja.filtrar(B);
  assert.deepEqual(bandeja.filas(), ids("b", 1, 30));
  await bandeja.verMas();
  assert.deepEqual([bandeja.verMasDeActiva.llamadas.length, bandeja.pedidas().at(-1)], [1, [B, 60]]);
});

test("si la página de una dormida falla se dice, no detiene a las demás, y «Reintentar» la pide ya", async () => {
  const bandeja = await abrir();
  await bandeja.contesta(ok(chats(B, 1, 30, 0.5), corte(15)));
  await bandeja.verMas();
  await bandeja.contesta(CAIDA);
  assert.deepEqual([bandeja.alFinal()!.cargando, bandeja.alFinal()!.error], [false, "No pudimos cargar más chats. Inténtalo de nuevo."]);
  assert.deepEqual(bandeja.filas(), [...mezcla(15), ...ids("a", 16, 30)], "lo cargado se queda y salen los de la activa");

  await bandeja.verMas();
  assert.deepEqual([bandeja.verMasDeActiva.llamadas.length, bandeja.pedidas().slice(1)], [1, [[B, 60], [B, 60]]]);
  assert.equal(bandeja.alFinal()!.cargando, true);
  await bandeja.contesta(ok(chats(B, 1, 60, 0.5), corte(30)));
  assert.deepEqual([bandeja.filas(), bandeja.alFinal()!.error], [mezcla(30), null]);
});

test("si en este navegador ya entró otra cuenta lo dice con «Actualizar»: pedir la página otra vez no serviría", async () => {
  const OTRA_CUENTA = "Tu sesión cambió a otra cuenta. Recarga la página para ver con cuál estás.";
  const bandeja = await abrir();
  await bandeja.contesta(ok(chats(B, 1, 30, 0.5), corte(15)));
  assert.deepEqual(bandeja.actualizar(), []);
  const masDeActiva = { siguiente: corte(30), cargando: false, error: OTRA_CUENTA, verMas: bandeja.verMasDeActiva };
  await bandeja.conProps({ masDeActiva });
  assert.deepEqual([bandeja.alFinal(), bandeja.actualizar(), bandeja.avisos()], [undefined, [OTRA_CUENTA], [OTRA_CUENTA]]);
  assert.deepEqual(bandeja.filas(), mezcla(15), "lo cargado se queda");

  // Con otro fallo, «Reintentar» como siempre.
  await bandeja.conProps({ masDeActiva: { ...masDeActiva, error: "No pudimos cargar más chats. Inténtalo de nuevo." } });
  assert.deepEqual([bandeja.alFinal()?.error, bandeja.actualizar()], ["No pudimos cargar más chats. Inténtalo de nuevo.", []]);
});

test("si lo que falla es una relectura, la bandeja avisa arriba como siempre y «Ver más» sigue disponible", async () => {
  const bandeja = await abrir();
  await bandeja.contesta(ok(chats(B, 1, 30, 0.5), corte(15)));
  await bandeja.avisan();
  await bandeja.contesta(CAIDA);
  assert.deepEqual([bandeja.esperas, bandeja.alFinal()!.cargando, bandeja.alFinal()!.error, bandeja.filas()], [[30_000], false, null, mezcla(15)]);
  await bandeja.verMas();
  assert.deepEqual(bandeja.pedidas().at(-1), [B, 60], "sin esperar al reintento");
});

test("a una dormida no se le pide más de lo que la base da de una vez", async () => {
  const bandeja = await abrir({ tope: 60 });
  await bandeja.filtrar(B);
  await bandeja.contesta(ok(chats(B, 1, 30, 0.5), corte(15)));
  await bandeja.verMas();
  await bandeja.contesta(ok(chats(B, 1, 60, 0.5), corte(30)));
  assert.deepEqual([bandeja.filas(), bandeja.alFinal()], [ids("b", 1, 60), undefined]);
});

test("con la lista entera de cada cuenta no hay nada que pedir", async () => {
  const bandeja = await abrir();
  await bandeja.conProps({ masDeActiva: null });
  await bandeja.contesta(ok(chats(B, 1, 5, 0.5), null));
  assert.equal(bandeja.alFinal(), undefined);
});
