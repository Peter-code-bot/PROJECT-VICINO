"use client";

/**
 * La bandeja de /chat con los chats de todas las cuentas del telefono (D11 a
 * D14 de openspec/changes/chat-multicuentas/design.md). ChatList la pinta con
 * el interruptor encendido y al menos una cuenta dormida en la boveda.
 *
 * - La activa: sus filas llegan por props, del mismo useSessionData que la
 *   lista de una cuenta (chat-list.tsx). Las de WhatsApp, Instagram y
 *   Messenger (las que tenga conectados) vienen de ahi tambien, y son solo
 *   suyas: su hilo se abre con la sesion de la cookie.
 * - Cada dormida: cargarListaDeCuenta con su cliente (clienteDeCuenta) y el
 *   llavero, al montar, con cada `revision` de useNoLeidosPorCuenta (un cambio
 *   en la base de esa cuenta, o la app que vuelve a primer plano) y en cada
 *   reintento. Una `revision` no reinicia la carga en vuelo ni el intento, y
 *   adelanta una espera larga a 30 s (lib/chat/ciclo-de-carga.ts). Mientras reintenta conserva su
 *   ultima lista buena y avisa.
 * - Cada lista llega por paginas (lib/chat/lista-core.ts). «Ver más» trae lo que
 *   sigue de todas las del filtro; a una dormida se le pide mas larga, y asi se
 *   relee despues. Lo que esta sin leer viene siempre: los conteos no cambian.
 * - unirBandeja ordena, deduplica (D12) y suma los no leidos de los filtros.
 * - Sin filas, mientras una dormida que le toca al filtro mostrado no contesta
 *   por primera vez, bajo los filtros va el esqueleto de la lista
 *   (contenidoDeBandeja, pendienteDelFiltro).
 *
 * El aviso de sesion vencida no se pinta aqui sino en ChatList (useVencidas):
 * si la vencida era la unica dormida, esta bandeja se desmonta y el aviso
 * tiene que quedarse.
 *
 * Los clientes de las dormidas se piden en efectos y al tocar, nunca al pintar
 * ni dentro de un onAuthStateChange.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanDisplayName, publicProfileName } from "@vicino/shared";
import { ChatItemCard } from "@/app/(marketplace)/chat/chat-item-card";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { SkeletonLista } from "@/components/shared/loading-skeletons";
import { useNoLeidosPorCuenta } from "@/hooks/use-no-leidos-cuentas";
import { pideActualizar } from "@/lib/avisar-error";
import { accionesDeOtraCuenta } from "@/lib/chat/acciones-de-otra-cuenta";
import {
  contenidoDeBandeja,
  filasDe,
  filtroVigente,
  pendienteDelFiltro,
  porTraerDe,
  unirBandeja,
  type CuentaDeBandeja,
  type FiltroBandeja,
  type ListaAMedias,
} from "@/lib/chat/bandeja";
import { cargarListaDeCuenta, type EstadoLista } from "@/lib/chat/cargar-lista-de-cuenta";
import { PRIMERA_CARGA, pasoDeCarga, type AccionDeCarga, type EventoDeCarga } from "@/lib/chat/ciclo-de-carga";
import type { FilaExterna } from "@/lib/chat/fila-externa";
import { CHATS_POR_PAGINA, MAX_CHATS_LEIDOS, type ChatDeLista, type CorteDeChats } from "@/lib/chat/lista-core";
import type { ResultadoOcultar } from "@/lib/chat/nucleos/ocultar";
import { guardarPista } from "@/lib/chat/pista-de-cuenta";
import { NO_LLEGARON_MAS_CHATS, noPudimosCargar } from "@/lib/chat/textos-de-cuenta";
import { cuentasParaVivo } from "@/lib/chat/vivo-de-cuenta";
import type { Cuenta } from "@/lib/cuentas/boveda";
import { nombreVisible } from "@/lib/cuentas/cambio";
import { clienteDeCuenta, llaveroDelTelefono, reportarCuentas } from "@/lib/cuentas/puertos";
import { useCuentas } from "@/lib/cuentas/use-cuentas";
import type { Database } from "@/types/database.types";
import { FiltrosCuentas, type OpcionDeFiltro } from "./filtros-cuentas";
import { VerMasChats } from "./ver-mas-chats";

/** Una cuenta en un aviso: su id y el nombre que tenia. */
export interface CuentaConNombre {
  userId: string;
  nombre: string;
}

/** Hasta donde se quiere la lista de una dormida. Cada toque de «Ver más» es otro objeto. */
interface Pedido {
  leidos: number;
}

const PRIMER_PEDIDO: Pedido = { leidos: CHATS_POR_PAGINA };

/** Lo que la bandeja sabe de la lista de una dormida. */
interface ListaDeDormida {
  /** La ultima lista buena; se conserva mientras reintenta. Null si no hay ninguna. */
  chats: readonly ChatDeLista[] | null;
  /** Hasta donde llega esa lista, y desde donde sigue. */
  leidos: number;
  siguiente: CorteDeChats | null;
  /** Lo que se le pidio, y a que contesto por ultima vez. */
  pedido: Pedido;
  contestado: Pedido;
  reintentando: boolean;
}

type Listas = ReadonlyMap<string, ListaDeDormida>;

interface BandejaUnificadaProps {
  activa: string;
  chatsDeActiva: readonly ChatDeLista[];
  /** Lo que sigue de los chats de la activa; null si ya estan todos. */
  masDeActiva?: Omit<ListaAMedias, "cuenta"> | null;
  /** Las conversaciones de WhatsApp, Instagram y Messenger de la activa; vacia si no tiene ninguno conectado. */
  externasDeActiva: readonly FilaExterna[];
  alOcultarDeActiva(chatId: string): void;
  alVencida(cuenta: CuentaConNombre): void;
  /** Lo que se pinta cuando no hay filas que mostrar: el vacio de hoy. */
  vacio: ReactNode;
}

export function BandejaUnificada({
  activa,
  chatsDeActiva,
  masDeActiva = null,
  externasDeActiva,
  alOcultarDeActiva,
  alVencida,
  vacio,
}: BandejaUnificadaProps) {
  const cuentas = useCuentas();
  const { revision } = useNoLeidosPorCuenta();
  const dormidas = cuentasParaVivo(cuentas, activa, true);
  const [listas, setListas] = useState<Listas>(() => new Map());
  const [filtro, setFiltro] = useState<FiltroBandeja>("todas");

  // La cuenta que deja de ser dormida suelta su lista en este mismo render: si
  // vuelve, no trae la de antes. Mismo patron que use-no-leidos-cuentas.ts.
  const clave = dormidas.map((cuenta) => cuenta.userId).sort().join(",");
  const [claveAntes, setClaveAntes] = useState(clave);
  if (clave !== claveAntes) {
    setClaveAntes(clave);
    setListas((previo) => soloDe(previo, clave));
  }

  const alEstado = useCallback(
    (cuenta: CuentaConNombre, estado: EstadoLista, contestado: Pedido) => {
      if (estado.estado === "vencida") alVencida(cuenta);
      setListas((previo) => new Map(previo).set(cuenta.userId, siguienteLista(previo.get(cuenta.userId), estado, contestado)));
    },
    [alVencida],
  );

  const cuentasDeBandeja = [deActiva(activa, cuentas, chatsDeActiva), ...dormidas.map(deGuardada)];
  const bandeja = unirBandeja(
    listasPorCuenta(activa, chatsDeActiva, dormidas, listas),
    activa,
    cuentasDeBandeja,
    externasDeActiva,
  );
  // Si la cuenta del filtro ya no esta, vuelve a «Todas».
  const elegido = filtroVigente(
    filtro,
    cuentasDeBandeja.map((cuenta) => cuenta.userId),
  );
  const aMedias: ListaAMedias[] = [
    ...(masDeActiva ? [{ cuenta: activa, ...masDeActiva }] : []),
    ...dormidas.flatMap(({ userId }) => {
      const lista = listas.get(userId);
      return lista?.siguiente && lista.leidos < MAX_CHATS_LEIDOS ? [deDormida(userId, lista, lista.siguiente, setListas)] : [];
    }),
  ].filter(({ cuenta }) => elegido === "todas" || cuenta === elegido);
  const filas = filasDe(bandeja, elegido, aMedias);
  const porTraer = porTraerDe(aMedias);
  // Ahi pedirlos otra vez no sirve: hay que volver a cargar la pagina, como en ChatList.
  const hayQueActualizar = porTraer?.error && pideActualizar(porTraer.error) ? porTraer.error : null;
  // Las dormidas que aun no contestan por primera vez (ni ok, ni fallo); el
  // filtro mostrado solo espera a las que le tocan.
  const sinResponder = dormidas.filter((cuenta) => !listas.has(cuenta.userId)).map((cuenta) => cuenta.userId);
  const contenido = contenidoDeBandeja(filas.length, pendienteDelFiltro(elegido, sinResponder));
  const opciones: OpcionDeFiltro[] = [
    { filtro: "todas", nombre: "Todas", noLeidos: bandeja.total },
    ...cuentasDeBandeja.map((cuenta) => ({
      filtro: cuenta.userId,
      nombre: cuenta.nombre,
      noLeidos: bandeja.noLeidos.get(cuenta.userId) ?? 0,
    })),
  ];

  return (
    <>
      {dormidas.map((cuenta) => (
        <CargaDeDormida
          key={cuenta.userId}
          userId={cuenta.userId}
          nombre={nombreVisible(cuenta)}
          revision={revision.get(cuenta.userId) ?? 0}
          pedido={listas.get(cuenta.userId)?.pedido ?? PRIMER_PEDIDO}
          alEstado={alEstado}
        />
      ))}
      <FiltrosCuentas opciones={opciones} elegido={elegido} alElegir={setFiltro} />
      {dormidas
        .filter((cuenta) => listas.get(cuenta.userId)?.reintentando)
        .map((cuenta) => (
          <AvisoDeCuenta key={cuenta.userId} texto={noPudimosCargar(nombreVisible(cuenta))} />
        ))}
      {contenido === "filas" ? (
        <>
        <div className="space-y-3 stagger">
          {filas.map(({ llave, cuenta, esActiva, origen, fila }) => (
            <ChatItemCard
              key={llave}
              origen={origen}
              chat={fila}
              cuenta={{ nombre: cuenta.nombre, foto: cuenta.foto }}
              onHidden={() =>
                esActiva ? alOcultarDeActiva(fila.id) : setListas((previo) => sinChat(previo, cuenta.userId, fila.id))
              }
              ocultar={esActiva ? undefined : (chatId) => ocultarComo(cuenta, chatId)}
              alAbrir={esActiva ? undefined : () => guardarPista(fila.id, cuenta.userId)}
            />
          ))}
        </div>
        {hayQueActualizar ? (
          <div role="alert" className="mt-4 text-center text-sm text-[color:var(--fg-muted)]">
            <p className="mb-3">{hayQueActualizar}</p>
            <BotonActualizar mensaje={hayQueActualizar} />
          </div>
        ) : porTraer && <VerMasChats {...porTraer} />}
        </>
      ) : contenido === "esqueleto" ? (
        <SkeletonLista etiqueta="Cargando tus chats" sinRelleno />
      ) : (
        vacio
      )}
    </>
  );
}

/** Un aviso sobre una cuenta, con el mismo recuadro que los avisos de hoy en la lista. */
export function AvisoDeCuenta({ texto }: { texto: string }) {
  return (
    <div
      role="status"
      className="mb-4 rounded-xl border border-[color:var(--warning)]/30 bg-[color:var(--warning)]/10 px-4 py-3 text-sm text-[color:var(--fg)]"
    >
      {texto}
    </div>
  );
}

/**
 * Las cuentas que vencieron con /chat abierta, para el aviso «La sesión de
 * <cuenta> venció. Vuelve a entrar.». La fuente real es el llavero
 * (suscribirVencidas): todo `vencida` que ve la carga de una dormida sale de
 * su `renovar`, que avisa antes de devolver. El `avisar` que se pasa a la
 * bandeja (`alVencida`) solo repite ese aviso; se queda como respaldo por si
 * el llavero dejara de avisar. La misma cuenta avisa una sola vez. Una cuenta
 * que vuelve a la boveda deja de avisar. Con el interruptor apagado no toca el
 * llavero.
 */
export function useVencidas(
  activo: boolean,
  cuentas: readonly Cuenta[],
): { vencidas: CuentaConNombre[]; avisar(cuenta: CuentaConNombre): void } {
  const [vencidas, setVencidas] = useState<ReadonlyMap<string, string>>(() => new Map());
  const avisar = useCallback((cuenta: CuentaConNombre) => {
    setVencidas((previo) =>
      previo.get(cuenta.userId) === cuenta.nombre ? previo : new Map(previo).set(cuenta.userId, cuenta.nombre),
    );
  }, []);

  useEffect(() => {
    if (!activo) return;
    return llaveroDelTelefono().suscribirVencidas(avisar);
  }, [activo, avisar]);

  const guardadas = new Set(cuentas.map((cuenta) => cuenta.userId));
  const visibles = [...vencidas]
    .filter(([userId]) => !guardadas.has(userId))
    .map(([userId, nombre]) => ({ userId, nombre }));
  return { vencidas: visibles, avisar };
}

interface CargaDeDormidaProps {
  userId: string;
  nombre: string;
  /** Sube con cada cambio en la base de esta cuenta y al volver a primer plano. */
  revision: number;
  pedido: Pedido;
  alEstado(cuenta: CuentaConNombre, estado: EstadoLista, contestado: Pedido): void;
}

/**
 * Carga la lista de una dormida al montar, con cada `revision`, con cada
 * `pedido` y en cada reintento. Una `revision` no reinicia la carga en vuelo ni el intento, y
 * durante una espera larga adelanta el reintento al primer paso del retroceso:
 * lo decide pasoDeCarga (lib/chat/ciclo-de-carga.ts). No pinta nada.
 */
function CargaDeDormida({ userId, nombre, revision, pedido, alEstado }: CargaDeDormidaProps): null {
  // Un aviso a Sentry por cuenta con la bandeja abierta: sin arreglo, cada
  // reintento falla igual.
  const avisado = useRef(false);
  // La revision que ya conoce el ciclo de carga, y como avisarle de otra.
  const revisionVista = useRef(revision);
  const avisarRevision = useRef<(() => void) | null>(null);
  // Hasta donde se quiere la lista: cada carga lee el de ese momento.
  const pedidoActual = useRef(pedido);
  const avisarPedido = useRef<(() => void) | null>(null);
  // El nombre de hoy: un cambio de nombre no reinicia el ciclo de carga, pero
  // alEstado (el aviso de «venció») lo recibe siempre al dia.
  const nombreActual = useRef(nombre);
  useEffect(() => {
    nombreActual.current = nombre;
  }, [nombre]);

  useEffect(() => {
    let vigente = true;
    let reintento: ReturnType<typeof setTimeout> | undefined;
    // Cuando vence el reintento programado, para decirle al ciclo cuanto falta.
    let venceEn = 0;
    let ciclo = PRIMERA_CARGA.ciclo;
    const reportar = (paso: string, error: unknown): void => {
      if (avisado.current) return;
      avisado.current = true;
      reportarCuentas(paso, error, "warning");
    };

    function seguir(evento: EventoDeCarga): void {
      if (!vigente) return;
      const paso = pasoDeCarga(ciclo, evento);
      ciclo = paso.ciclo;
      hacer(paso.accion);
    }

    function hacer(accion: AccionDeCarga): void {
      if (accion.tipo === "cargar") void cargar(accion.intento);
      else if (accion.tipo === "esperar") {
        // Nunca mas de un temporizador de reintento: el viejo se limpia antes.
        clearTimeout(reintento);
        venceEn = performance.now() + accion.ms;
        reintento = setTimeout(() => seguir({ tipo: "reintento" }), accion.ms);
      }
    }

    async function cargar(intento: number): Promise<void> {
      const { current: aEste } = pedidoActual;
      const estado = await leerLista(intento, aEste.leidos);
      if (!vigente) return;
      alEstado({ userId, nombre: nombreActual.current }, estado, aEste);
      seguir({ tipo: "terminada", estado });
    }

    async function leerLista(intento: number, leidos: number): Promise<EstadoLista> {
      let supabase: SupabaseClient<Database>;
      try {
        supabase = clienteDeCuenta(userId);
      } catch (error) {
        // Sin cliente (interruptor o configuracion) reintentar no arregla
        // nada: la cuenta no aporta filas, como si no estuviera.
        reportar("bandeja_cliente", error);
        return { estado: "fuera" };
      }
      return cargarListaDeCuenta(userId, {
        supabase,
        token: (id, rechazado) => llaveroDelTelefono().token(id, rechazado),
        intento,
        leidos,
        reportar: (error) => reportar("bandeja_lista", error),
      });
    }

    avisarRevision.current = () => seguir({ tipo: "revision", restanteMs: venceEn - performance.now() });
    avisarPedido.current = () => seguir({ tipo: "pedido" });
    hacer(PRIMERA_CARGA.accion);
    return () => {
      vigente = false;
      clearTimeout(reintento);
      avisarRevision.current = null;
      avisarPedido.current = null;
    };
  }, [userId, alEstado]);

  useEffect(() => {
    if (revision === revisionVista.current) return;
    revisionVista.current = revision;
    avisarRevision.current?.();
  }, [revision]);

  useEffect(() => {
    if (pedido === pedidoActual.current) return;
    pedidoActual.current = pedido;
    avisarPedido.current?.();
  }, [pedido]);

  return null;
}

/** Oculta un chat como una dormida, por /api/chat/como con su token. Su cliente se pide al tocar. */
async function ocultarComo(cuenta: CuentaDeBandeja, chatId: string): Promise<ResultadoOcultar> {
  const acciones = accionesDeOtraCuenta({
    userId: cuenta.userId,
    nombre: cuenta.nombre,
    token: (userId, rechazado) => llaveroDelTelefono().token(userId, rechazado),
    supabase: clienteDeCuenta(cuenta.userId),
  });
  return acciones.ocultar(chatId);
}

function deGuardada(cuenta: Cuenta): CuentaDeBandeja {
  return { userId: cuenta.userId, nombre: nombreVisible(cuenta), foto: cuenta.foto, ultimoUso: cuenta.ultimoUso };
}

/** La activa: su entrada de la boveda o, si no cupo en ella, su perfil publico de sus propios chats. */
function deActiva(activa: string, cuentas: readonly Cuenta[], chats: readonly ChatDeLista[]): CuentaDeBandeja {
  const guardada = cuentas.find((cuenta) => cuenta.userId === activa);
  if (guardada) return deGuardada(guardada);
  const perfil = perfilPropio(chats, activa);
  return { userId: activa, nombre: perfil?.nombre ?? "Tu cuenta", foto: perfil?.foto ?? null, ultimoUso: 0 };
}

function perfilPropio(chats: readonly ChatDeLista[], userId: string): { nombre: string; foto: string | null } | null {
  for (const chat of chats) {
    for (const lado of [chat.comprador, chat.vendedor]) {
      const perfil = Array.isArray(lado) ? lado[0] : lado;
      if (perfil?.id === userId) return { nombre: cleanDisplayName(publicProfileName(perfil)), foto: perfil.foto };
    }
  }
  return null;
}

/** Las listas que se unen: la de la activa y la ultima buena de cada dormida. */
function listasPorCuenta(
  activa: string,
  chatsDeActiva: readonly ChatDeLista[],
  dormidas: readonly Cuenta[],
  listas: Listas,
): ReadonlyMap<string, readonly ChatDeLista[]> {
  const deDormidas = dormidas.flatMap((cuenta) => {
    const chats = listas.get(cuenta.userId)?.chats;
    return chats ? [[cuenta.userId, chats] as const] : [];
  });
  return new Map<string, readonly ChatDeLista[]>([[activa, chatsDeActiva], ...deDormidas]);
}

function siguienteLista(previa: ListaDeDormida | undefined, estado: EstadoLista, contestado: Pedido): ListaDeDormida {
  const lista = { ...(previa ?? { ...SIN_LISTA, pedido: contestado }), contestado };
  if (estado.estado === "ok") {
    return { ...lista, chats: estado.chats, leidos: contestado.leidos, siguiente: estado.siguiente, reintentando: false };
  }
  if (estado.estado === "reintentando") return { ...lista, reintentando: true };
  // vencida o fuera: sin filas y sin aviso de reintento.
  return { ...lista, ...SIN_LISTA };
}

const SIN_LISTA = { chats: null, leidos: 0, siguiente: null, reintentando: false };

/** Lo que le falta a la lista de una dormida. «Ver más» la pide otra vez, treinta chats mas larga. */
function deDormida(
  cuenta: string,
  lista: ListaDeDormida,
  siguiente: CorteDeChats,
  setListas: (cambio: (previo: Listas) => Listas) => void,
): ListaAMedias {
  const pedido: Pedido = { leidos: lista.leidos + CHATS_POR_PAGINA };
  return {
    cuenta,
    siguiente,
    cargando: lista.pedido !== lista.contestado,
    // Si lo que fallo fue releer lo que ya se ve, lo dice el aviso de arriba.
    error: lista.reintentando && lista.contestado.leidos > lista.leidos ? NO_LLEGARON_MAS_CHATS : null,
    verMas: () => setListas((previo) => {
      const actual = previo.get(cuenta);
      return actual ? new Map(previo).set(cuenta, { ...actual, pedido }) : previo;
    }),
  };
}

function sinChat(listas: Listas, userId: string, chatId: string): Listas {
  const lista = listas.get(userId);
  if (!lista?.chats) return listas;
  return new Map(listas).set(userId, { ...lista, chats: lista.chats.filter((chat) => chat.id !== chatId) });
}

/** Solo las listas de las cuentas de `clave` (las dormidas de ahora). */
function soloDe(listas: Listas, clave: string): Listas {
  const ids = new Set(clave === "" ? [] : clave.split(","));
  if ([...listas.keys()].every((userId) => ids.has(userId))) return listas;
  return new Map([...listas].filter(([userId]) => ids.has(userId)));
}
