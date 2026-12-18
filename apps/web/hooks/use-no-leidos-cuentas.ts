"use client";

/**
 * Los no leidos de las cuentas dormidas del telefono, en vivo (D13 y D14 de
 * openspec/changes/chat-multicuentas/design.md). Lo monta ChatUnreadProvider
 * y lo reparte con NoLeidosCuentasContext: el globo de Chat suma estos
 * conteos al de la activa y la hoja «Cuentas» pinta el de cada dormida.
 *
 * Por cada dormida: su cliente (clienteDeCuenta), su controlador de canales y
 * abrirVivoDeCuenta (lib/chat/vivo-de-cuenta.ts). En la app nativa el
 * controlador se engancha a la pausa nativa, como el de la activa; en el
 * navegador, visibilitychange lo apaga y lo enciende. Al volver a estar
 * visible, alVolver recrea los canales con un token nuevo y relee.
 *
 * Cuando cambian las dormidas solo se abren y cierran las cuentas que cambian
 * (lib/chat/diferencia-de-cuentas.ts), y solo se suelta el cliente de la que
 * sale: el de una cuenta que sigue dormida tambien lo usa su chat abierto.
 *
 * Con el interruptor apagado no crea clientes ni canales: mapas vacios.
 *
 * El contexto vive aqui y no en chat-unread-provider.tsx a proposito: la hoja
 * «Cuentas» lo lee, y ese archivo arrastra las acciones de servidor del chat.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Capacitor } from "@capacitor/core";
import type { SupabaseClient } from "@supabase/supabase-js";
import { bandejaUnificadaActiva } from "@/lib/chat/bandeja-unificada";
import { diferenciaDeCuentas } from "@/lib/chat/diferencia-de-cuentas";
import { contarNoLeidos } from "@/lib/chat/nucleos/no-leidos";
import { abrirVivoDeCuenta, cuentasParaVivo } from "@/lib/chat/vivo-de-cuenta";
import { clienteDeCuenta, reportarCuentas, soltarClienteDeCuenta } from "@/lib/cuentas/puertos";
import { useCuentas } from "@/lib/cuentas/use-cuentas";
import { canalesGestionados } from "@/lib/realtime/canales-gestionados";
import { iniciarPausaNativa } from "@/lib/realtime/pausa-en-segundo-plano";
import type { Database } from "@/types/database.types";

export interface NoLeidosCuentas {
  /** Los no leidos de cada dormida que ya tuvo un conteo bueno. */
  porCuenta: ReadonlyMap<string, number>;
  /** Sube con cada cambio de la base de esa cuenta y al volver: su lista se relee. */
  revision: ReadonlyMap<string, number>;
}

const SIN_DORMIDAS: NoLeidosCuentas = { porCuenta: new Map(), revision: new Map() };

export const NoLeidosCuentasContext = createContext<NoLeidosCuentas>(SIN_DORMIDAS);

/** Lo que reparte ChatUnreadProvider. Fuera de el, mapas vacios. */
export function useNoLeidosPorCuenta(): NoLeidosCuentas {
  return useContext(NoLeidosCuentasContext);
}

export function useNoLeidosCuentas(activa: string): NoLeidosCuentas {
  const activo = bandejaUnificadaActiva();
  const cuentas = useCuentas();
  // Ordenada: el orden de la boveda cambia en cada cambio de cuenta, y eso no
  // debe cerrar y reabrir los canales de nadie.
  const clave = cuentasParaVivo(cuentas, activa, activo).map((cuenta) => cuenta.userId).sort().join(",");
  const [estado, setEstado] = useState<NoLeidosCuentas>(SIN_DORMIDAS);
  // La cuenta que deja de ser dormida suelta su conteo en este mismo render:
  // si vuelve a dormir no trae el de antes. Patron "estado derivado de una
  // prop" de React, como en la hoja «Cuentas»; no en un efecto.
  const [claveAntes, setClaveAntes] = useState(clave);
  if (clave !== claveAntes) {
    setClaveAntes(clave);
    setEstado((previo) => soloDe(previo, clave));
  }

  // Como cerrar el vivo de cada dormida abierta. Es el mismo Map toda la vida
  // del hook: el efecto de desmontaje lo captura y al final ve los de ahora.
  const abiertas = useRef(new Map<string, () => void>());

  useEffect(() => {
    const vivos = abiertas.current;
    const ids = activo && clave !== "" ? clave.split(",") : [];
    const { entran, salen } = diferenciaDeCuentas(vivos.keys(), ids);
    for (const userId of salen) {
      vivos.get(userId)?.();
      vivos.delete(userId);
      soltarClienteDeCuenta(userId);
    }
    for (const userId of entran) vivos.set(userId, conectarCuenta(userId, setEstado));
  }, [activo, clave]);

  // Al desmontar se cierran todos. Los clientes no se sueltan: sin canales no
  // tienen socket, y si la cuenta sigue dormida al volver se reusan.
  useEffect(() => {
    const vivos = abiertas.current;
    return () => {
      for (const cerrar of vivos.values()) cerrar();
      vivos.clear();
    };
  }, []);

  // Y se filtra al leer: un conteo que llega justo antes de cerrar el vivo de
  // la cuenta que acaba de entrar no se suma dos veces al globo.
  return useMemo(() => soloDe(estado, clave), [estado, clave]);
}

/** Abre el vivo de una dormida con sus cables reales; devuelve como cerrarlo. */
function conectarCuenta(userId: string, setEstado: Dispatch<SetStateAction<NoLeidosCuentas>>): () => void {
  let supabase: SupabaseClient<Database>;
  try {
    supabase = clienteDeCuenta(userId);
  } catch (error) {
    // Un globo no tumba el layout: sin cliente, esa cuenta no suma.
    reportarCuentas("vivo_no_leidos", error, "warning");
    return () => {};
  }
  const controlador = canalesGestionados(supabase);
  const nativa = Capacitor.isNativePlatform();
  let avisado = false;
  const vivo = abrirVivoDeCuenta({
    userId,
    supabase,
    controlador,
    contar: () => contarNoLeidos({ supabase, userId }),
    alConteo: (count) => setEstado((previo) => conConteo(previo, userId, count)),
    alCambio: () => setEstado((previo) => conRevision(previo, userId)),
    alFallar: (error) => {
      // Una vez por cuenta y montaje: sin red, cada reintento falla igual.
      if (avisado) return;
      avisado = true;
      reportarCuentas("vivo_no_leidos", error, "warning");
    },
  });
  const pausa = nativa ? iniciarPausaNativa(controlador) : null;
  if (!nativa) controlador.confirmarEstado(document.visibilityState === "visible");
  const alCambiarVisibilidad = (): void => {
    const visible = document.visibilityState === "visible";
    // alVolver antes que el controlador: quita los canales que se fueron con
    // el token de antes, para que no se recreen con el.
    if (visible) vivo.alVolver();
    if (!nativa) controlador.confirmarEstado(visible);
  };
  document.addEventListener("visibilitychange", alCambiarVisibilidad);
  return () => {
    document.removeEventListener("visibilitychange", alCambiarVisibilidad);
    vivo.cerrar();
    void pausa?.remove();
  };
}

function conConteo(previo: NoLeidosCuentas, userId: string, count: number): NoLeidosCuentas {
  if (previo.porCuenta.get(userId) === count) return previo;
  return { ...previo, porCuenta: new Map(previo.porCuenta).set(userId, count) };
}

function conRevision(previo: NoLeidosCuentas, userId: string): NoLeidosCuentas {
  return { ...previo, revision: new Map(previo.revision).set(userId, (previo.revision.get(userId) ?? 0) + 1) };
}

/** Solo las cuentas de `clave` (las dormidas de ahora). */
function soloDe(estado: NoLeidosCuentas, clave: string): NoLeidosCuentas {
  if (clave === "") return SIN_DORMIDAS;
  const ids = new Set(clave.split(","));
  const sobra = (mapa: ReadonlyMap<string, number>): boolean => [...mapa.keys()].some((id) => !ids.has(id));
  if (!sobra(estado.porCuenta) && !sobra(estado.revision)) return estado;
  const filtrar = (mapa: ReadonlyMap<string, number>): ReadonlyMap<string, number> =>
    new Map([...mapa].filter(([id]) => ids.has(id)));
  return { porCuenta: filtrar(estado.porCuenta), revision: filtrar(estado.revision) };
}
