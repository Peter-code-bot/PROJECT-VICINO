/**
 * Los no leidos EN VIVO de una cuenta dormida (D13 y D14 de
 * openspec/changes/chat-multicuentas/design.md), con el cliente de Supabase
 * de esa cuenta y su propio controlador de canales.
 *
 * El orden importa, porque nunca debe abrirse un canal anonimo:
 *   1. Cuenta primero. Si falla, reintenta a los 30 s, 1, 2 y 5 min, y
 *      despues cada 5 min (RETRASOS_REINTENTO_MS, los del llavero).
 *   2. Tras el primer conteo bueno, `realtime.setAuth()` SIN argumentos: asi
 *      Realtime pide el token al callback `accessToken` de la cuenta (el
 *      llavero) ahora y en cada latido. Con un token fijo no lo renovaria.
 *   3. Solo con un token en `accessTokenValue` registra
 *      `chat-unread-buyer:<id>` y `chat-unread-seller:<id>`. Sin token no
 *      registra nada: avisa y reintenta.
 *
 * Un cambio de la base espera 300 ms, avisa a la bandeja (`alCambio`) y relee
 * una sola vez con refrescoCoalescido. `alVolver` (la app vuelve a estar
 * visible) quita los canales, avisa, relee y los vuelve a registrar despues
 * de otro `setAuth()`: el token con el que se fueron a segundo plano pudo
 * vencer, y Realtime no vuelve a suscribir solo un canal que cerro por eso.
 *
 * Sin React ni navegador, para probarlo con node:test. Los cables (que
 * cliente, que controlador, la pausa nativa) estan en
 * hooks/use-no-leidos-cuentas.ts.
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { Cuenta } from "@/lib/cuentas/boveda";
import { RETRASOS_REINTENTO_MS } from "@/lib/cuentas/llavero";
import { refrescoCoalescido, type CanalesGestionados, type Vigencia } from "@/lib/realtime/canales-gestionados";
import type { Database } from "@/types/database.types";
import type { ResultadoNoLeidos } from "./nucleos/no-leidos";

/** El mismo rebote que el contador de la cuenta activa (use-chat-unread-count.ts). */
const REBOTE_MS = 300;

export interface VivoDeCuenta {
  cerrar(): void;
  alVolver(): void;
}

export interface OpcionesVivo {
  userId: string;
  supabase: SupabaseClient<Database>;
  controlador: Pick<CanalesGestionados, "registrar">;
  contar(): Promise<ResultadoNoLeidos>;
  alConteo(count: number): void;
  alCambio(): void;
  alFallar(error: unknown): void;
}

/** Las cuentas que llevan vivo: las guardadas menos la activa. [] si esta apagado o no hay activa. */
export function cuentasParaVivo(cuentas: readonly Cuenta[], activa: string, activo: boolean): Cuenta[] {
  if (!activo || activa === "") return [];
  return cuentas.filter((cuenta) => cuenta.userId !== activa);
}

export function abrirVivoDeCuenta(opciones: OpcionesVivo): VivoDeCuenta {
  const { userId, supabase, controlador } = opciones;
  let cerrado = false;
  // Sube al cerrar y al volver: la vuelta que estaba en vuelo ya no cuenta.
  let generacion = 0;
  let quitarCanales: Array<() => void> = [];
  let paso = 0;
  let reintento: ReturnType<typeof setTimeout> | undefined;
  let rebote: ReturnType<typeof setTimeout> | undefined;
  let avisarAlReleer = false;

  const vigente = (mia: number): boolean => !cerrado && mia === generacion;

  function fallar(error: unknown): void {
    if (cerrado) return;
    const espera = RETRASOS_REINTENTO_MS[Math.min(paso, RETRASOS_REINTENTO_MS.length - 1)]!;
    paso++;
    clearTimeout(reintento);
    reintento = setTimeout(() => {
      reintento = undefined;
      ciclo.solicitar();
    }, espera);
    opciones.alFallar(error);
  }

  function logrado(): void {
    paso = 0;
    clearTimeout(reintento);
    reintento = undefined;
  }

  function soltarCanales(): void {
    const quitar = quitarCanales;
    quitarCanales = [];
    for (const quitarCanal of quitar) quitarCanal();
  }

  /** `avisar` solo si la base dijo que algo cambio; SUBSCRIBED relee sin avisar. */
  function releer(avisar: boolean): void {
    if (cerrado) return;
    avisarAlReleer ||= avisar;
    clearTimeout(rebote);
    rebote = setTimeout(() => {
      rebote = undefined;
      const avisarAhora = avisarAlReleer;
      avisarAlReleer = false;
      if (avisarAhora) opciones.alCambio();
      ciclo.solicitar();
    }, REBOTE_MS);
  }

  function registrarCanales(): void {
    const canal = (topic: string, filtro: string) =>
      controlador.registrar(topic, (vigencia) => canalDeNoLeidos(supabase, topic, filtro, vigencia, releer));
    quitarCanales = [
      canal(`chat-unread-buyer:${userId}`, `comprador_id=eq.${userId}`),
      canal(`chat-unread-seller:${userId}`, `vendedor_id=eq.${userId}`),
    ];
  }

  async function vuelta(): Promise<void> {
    if (cerrado) return;
    const mia = generacion;
    let resultado: ResultadoNoLeidos;
    try {
      resultado = await opciones.contar();
    } catch (error) {
      if (vigente(mia)) fallar(error);
      return;
    }
    if (!vigente(mia)) return;
    if (resultado.error !== null) {
      fallar(new Error(resultado.error));
      return;
    }
    opciones.alConteo(resultado.count);
    if (quitarCanales.length > 0) {
      logrado();
      return;
    }
    try {
      await supabase.realtime.setAuth();
    } catch (error) {
      if (vigente(mia)) fallar(error);
      return;
    }
    if (!vigente(mia)) return;
    if (!supabase.realtime.accessTokenValue) {
      fallar(new Error("Realtime sin token de la cuenta"));
      return;
    }
    registrarCanales();
    logrado();
  }

  // vuelta() atrapa sus errores; esto solo cubre un callback que lance.
  const ciclo = refrescoCoalescido(vuelta, () => fallar(new Error("No se pudo releer los no leidos")));
  ciclo.solicitar();

  return {
    cerrar() {
      if (cerrado) return;
      cerrado = true;
      generacion++;
      clearTimeout(rebote);
      clearTimeout(reintento);
      ciclo.cancelar();
      soltarCanales();
    },
    alVolver() {
      if (cerrado) return;
      generacion++;
      clearTimeout(rebote);
      rebote = undefined;
      avisarAlReleer = false;
      soltarCanales();
      opciones.alCambio();
      ciclo.solicitar();
    },
  };
}

/** Espejo de use-chat-unread-count.ts:53-76; cambiar ambos. Con el cliente y el id de la dormida. */
function canalDeNoLeidos(
  supabase: SupabaseClient<Database>,
  topic: string,
  filtro: string,
  { vigente }: Vigencia,
  releer: (avisar: boolean) => void,
): RealtimeChannel {
  return supabase
    .channel(topic)
    .on("postgres_changes", { event: "*", schema: "public", table: "chats", filter: filtro }, () => {
      if (vigente()) releer(true);
    })
    .subscribe((status) => {
      if (vigente() && status === "SUBSCRIBED") releer(false);
    });
}
