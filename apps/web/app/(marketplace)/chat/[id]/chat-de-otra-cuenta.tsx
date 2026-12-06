"use client";

/**
 * El chat de una cuenta dormida en la misma URL /chat/<id> (D9 y D10 de
 * openspec/changes/chat-multicuentas/design.md). page.tsx lo pinta, con el
 * interruptor encendido, cuando la cuenta activa no participa en el chat.
 *
 * Que cuenta lo abre lo decide abrirChatDeOtraCuenta (lib/chat/sondear-cuenta):
 * la pista de la bandeja y, si no sirve, el sondeo de las dormidas. Esa misma
 * funcion hace el paso de Realtime (R30): solo devuelve "abierto" con el token
 * de la cuenta en Realtime, asi que el proveedor y ChatWindow nunca montan con
 * un Realtime anonimo.
 *
 * - Hidratacion: en el servidor y en la pasada de hidratacion useCuentas da la
 *   boveda vacia. Hasta tener la de verdad se pinta el esqueleto de loading.tsx
 *   y no se sondea: con la vacia saldria «no encontrado».
 * - Rondas: se vuelve a intentar con «Reintentar» y cuando cambian las dormidas,
 *   solo mientras el chat no esta abierto. Asi una cuenta que el llavero saca de
 *   la boveda a media carga cae del sondeo en vez de dejar «Reintentar» para
 *   siempre. Con el chat abierto, que entre o salga otra cuenta no lo recarga.
 * - Salida: si la cuenta del chat sale de la boveda con el chat abierto, en ese
 *   mismo render se deja de pintar ChatWindow (sus canales se quitan en ese
 *   commit) y despues, en un efecto, se suelta su cliente y se pregunta de quien
 *   es la sesion principal. Si es de esa cuenta, router.refresh() carga la
 *   pagina normal; si no, «Esa cuenta ya no está en este teléfono.».
 * - El cliente de la cuenta NO se suelta al salir del chat: lo sigue usando el
 *   vivo de sus no leidos (hooks/use-no-leidos-cuentas.ts), que lo suelta cuando
 *   la cuenta deja de estar dormida.
 *
 * El valor del proveedor se arma con useMemo sobre la cuenta, el nombre, la
 * foto, el cliente y las acciones, que se fijan al abrir: mientras el chat esta
 * abierto su identidad no cambia y ChatWindow no rehace su cliente ni sus
 * canales. No mide la navegacion (D15): medirNavegacion={false}.
 *
 * Hasta la tarea 16 el chat de otra cuenta sigue llamando con la cookie de la
 * activa a las operaciones, al selector de producto y al formulario de venta, y
 * pedirCambio no abre todavia la hoja «Cambia a <cuenta> para hacer esto».
 */
import { useEffect, useMemo, useState, useSyncExternalStore, type JSX } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import NotFound from "@/app/not-found";
import { CuentaDelChatProvider, type CuentaDelChat } from "@/components/chat/cuenta-del-chat";
import { Button } from "@/components/ui/button";
import { conTope } from "@/lib/auth/con-tope";
import { accionesDeOtraCuenta } from "@/lib/chat/acciones-de-otra-cuenta";
import { cargarChat, type DatosChat } from "@/lib/chat/cargar-chat";
import { borrarPista, leerPista } from "@/lib/chat/pista-de-cuenta";
import { abrirChatDeOtraCuenta, rondaDelCascaron } from "@/lib/chat/sondear-cuenta";
import { CUENTA_YA_NO_ESTA } from "@/lib/chat/textos-de-cuenta";
import { cuentasDormidas } from "@/lib/cuentas/boveda";
import { nombreVisible } from "@/lib/cuentas/cambio";
import { clienteDeCuenta, llaveroDelTelefono, reportarCuentas, soltarClienteDeCuenta } from "@/lib/cuentas/puertos";
import { useCuentas } from "@/lib/cuentas/use-cuentas";
import { createClient } from "@/lib/supabase/client";
import type { Database } from "@/types/database.types";
import { ChatWindow } from "./chat-window";
import Loading from "./loading";

/** La cuenta que abre el chat, como estaba en la boveda al abrirlo. */
interface CuentaQueAbre {
  userId: string;
  nombre: string;
  foto: string | null;
  supabase: SupabaseClient<Database>;
}

type Resultado = { estado: "abierto"; cuenta: CuentaQueAbre; datos: DatosChat } | { estado: "nadie" } | { estado: "error" };

/** El resultado de una ronda. Solo se pinta si contesta a la ronda de ahora. */
interface Vuelta {
  ronda: string;
  resultado: Resultado;
}

/** La cuenta del chat abierto salio de la boveda. */
interface Salida {
  userId: string;
  estado: "comprobando" | "ya_no_esta";
}

const AVISO = "mx-auto w-full max-w-lg px-4 pt-[calc(3rem+env(safe-area-inset-top))] pb-[calc(3rem+env(safe-area-inset-bottom))] text-fg";

const sinSuscripcion = (): (() => void) => () => {};
const enElNavegador = (): boolean => true;
const enElServidor = (): boolean => false;

/** Llavero.token con su `rechazado`, para el reintento tras un 401 de /api/chat/como. */
const pedirToken = (userId: string, rechazado?: string): Promise<string> => llaveroDelTelefono().token(userId, rechazado);

/** La hoja «Cambia a <cuenta> para hacer esto» llega con la tarea 16. */
const sinHojaTodavia = (): void => {};

export function ChatDeOtraCuenta({ chatId, activa }: { chatId: string; activa: string }): JSX.Element {
  // false en el servidor y en la pasada de hidratacion: ahi la boveda sale vacia.
  const montado = useSyncExternalStore(sinSuscripcion, enElNavegador, enElServidor);
  const router = useRouter();
  const cuentas = useCuentas();
  const dormidas = cuentas.filter((cuenta) => cuenta.userId !== activa);
  const [intento, setIntento] = useState(0);
  const [vuelta, setVuelta] = useState<Vuelta | null>(null);
  const [salida, setSalida] = useState<Salida | null>(null);

  // Con el chat abierto la ronda se queda quieta; la salida de su propia cuenta
  // va aparte, abajo.
  const abiertaEn = vuelta !== null && vuelta.resultado.estado === "abierto" ? vuelta.ronda : null;
  const ronda = rondaDelCascaron(
    abiertaEn,
    intento,
    dormidas.map((cuenta) => cuenta.userId),
  );
  const resultado = vuelta !== null && vuelta.ronda === ronda ? vuelta.resultado : null;

  // La cuenta del chat salio de la boveda: se deja de pintar ChatWindow en este
  // mismo render, antes de soltar su cliente en el efecto de abajo (c).
  if (resultado?.estado === "abierto" && salida === null && !dormidas.some((cuenta) => cuenta.userId === resultado.cuenta.userId)) {
    setSalida({ userId: resultado.cuenta.userId, estado: "comprobando" });
  }

  useEffect(() => {
    if (!montado) return;
    let vigente = true;
    const contestar = (nuevo: Resultado): void => {
      if (vigente) setVuelta({ ronda, resultado: nuevo });
    };
    abrirChatDeOtraCuenta({
      chatId,
      dormidas: () => cuentasDormidas(activa),
      pista: leerPista(chatId),
      borrarPista: () => borrarPista(chatId),
      cliente: clienteDeCuenta,
      cargar: (ctx) => cargarChat(ctx, { chatId }),
      token: (userId) => llaveroDelTelefono().token(userId),
      vigente: () => vigente,
    }).then(
      (abrir) => {
        if (abrir.estado === "cancelado") return;
        if (abrir.estado !== "abierto") {
          contestar(abrir);
          return;
        }
        const guardada = cuentasDormidas(activa).find((cuenta) => cuenta.userId === abrir.userId);
        if (!guardada) {
          // Salio de la boveda justo al abrir. La ronda de las dormidas nuevas
          // decide; si no llega ninguna, queda «Reintentar».
          contestar({ estado: "error" });
          return;
        }
        contestar({
          estado: "abierto",
          cuenta: { userId: abrir.userId, nombre: nombreVisible(guardada), foto: guardada.foto, supabase: abrir.supabase },
          datos: abrir.datos,
        });
      },
      (error: unknown) => {
        // abrirChatDeOtraCuenta atrapa sus fallos: esto seria un error de programa.
        reportarCuentas("chat_otra_cuenta", error, "warning");
        contestar({ estado: "error" });
      },
    );
    return () => {
      vigente = false;
    };
  }, [montado, ronda, chatId, activa]);

  const saliendo = salida?.estado === "comprobando" ? salida.userId : null;
  useEffect(() => {
    if (saliendo === null) return;
    let vigente = true;
    // ChatWindow ya se desmonto y quito sus canales en el commit que pinto la
    // salida: ahora se suelta el cliente de la cuenta.
    soltarClienteDeCuenta(saliendo);
    // Fuera de onAuthStateChange: getSession aqui no choca con el candado de auth-js.
    conTope(createClient().auth.getSession()).then(
      ({ data }) => {
        if (!vigente) return;
        // La sesion principal ya es esa cuenta: la pagina normal abre su chat.
        if (data.session?.user.id === saliendo) router.refresh();
        else setSalida({ userId: saliendo, estado: "ya_no_esta" });
      },
      () => {
        if (vigente) setSalida({ userId: saliendo, estado: "ya_no_esta" });
      },
    );
    return () => {
      vigente = false;
    };
  }, [saliendo, router]);

  if (!montado || salida?.estado === "comprobando") return <Loading />;
  if (salida?.estado === "ya_no_esta") {
    return (
      <section className={AVISO}>
        <p role="status" className="font-heading text-xl font-semibold">
          {CUENTA_YA_NO_ESTA}
        </p>
        <div className="mt-6">
          <VolverAChats />
        </div>
      </section>
    );
  }
  if (resultado === null) return <Loading />;
  // Next 16 documenta notFound() solo en el servidor: se pinta su pantalla.
  if (resultado.estado === "nadie") return <NotFound />;
  if (resultado.estado === "error") {
    return (
      <section className={AVISO}>
        <h1 className="font-heading text-xl font-semibold">No pudimos cargar esta página</h1>
        <p role="status" className="mt-3 text-muted-foreground">
          Comprueba tu conexión e intenta de nuevo.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Button type="button" size="lg" onClick={() => setIntento((previo) => previo + 1)}>
            Reintentar
          </Button>
          <VolverAChats />
        </div>
      </section>
    );
  }
  return <ChatComoCuenta key={resultado.cuenta.userId} cuenta={resultado.cuenta} datos={resultado.datos} />;
}

interface ChatComoCuentaProps {
  cuenta: CuentaQueAbre;
  datos: DatosChat;
}

/** El proveedor con la cuenta y ChatWindow. Sus props no cambian mientras el chat esta abierto. */
function ChatComoCuenta({ cuenta, datos }: ChatComoCuentaProps): JSX.Element {
  const { userId, nombre, foto, supabase } = cuenta;
  // Una vez por cuenta: sin envolver, ChatWindow ya convierte sus rechazos en el aviso generico.
  const acciones = useMemo(() => accionesDeOtraCuenta({ userId, nombre, token: pedirToken, supabase }), [userId, nombre, supabase]);
  const valor = useMemo<CuentaDelChat>(
    () => ({
      userId,
      nombre,
      foto,
      esOtraCuenta: true,
      supabase,
      acciones,
      leer: acciones.leer,
      pedirCambio: sinHojaTodavia,
    }),
    [userId, nombre, foto, supabase, acciones],
  );
  return (
    <CuentaDelChatProvider value={valor}>
      <ChatWindow
        key={userId}
        {...datos}
        currentUserId={userId}
        initialSaleConfirmations={[]}
        readinessToken={undefined}
        medirNavegacion={false}
      />
    </CuentaDelChatProvider>
  );
}

/** En la conversacion no hay cabecera ni barra en el movil: sin esto no habria por donde volver. */
function VolverAChats(): JSX.Element {
  return (
    <Link
      href="/chat"
      className="inline-flex h-12 items-center justify-center rounded-xl bg-card-2 px-6 text-base font-semibold text-fg shadow-[inset_0_0_0_1px_var(--border)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      Volver a Chats
    </Link>
  );
}
