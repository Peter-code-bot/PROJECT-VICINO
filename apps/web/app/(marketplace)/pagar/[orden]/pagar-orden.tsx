"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import type { Stripe, StripeElements, StripeError } from "@stripe/stripe-js";
import { loadStripe } from "@stripe/stripe-js/pure";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { CheckCircle2, Loader2, Lock } from "lucide-react";
import { TOPE_ACCION_MS } from "@/lib/auth/con-tope";
import { reportarError } from "@/lib/observability/reportar";
import { createClient } from "@/lib/supabase/client";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { mensajePagos } from "@/lib/pagos/errores";
import { formatearCentavos } from "@/lib/pagos/montos";
import {
  TEXTO_APARTADO,
  TEXTO_DEBITO,
  TEXTO_ESTADO_DE_CUENTA,
  cargarStripeDeCuenta,
  siguientePaso,
  urlDeRegreso,
} from "@/lib/pagos/pantalla-pago";
import type { DatosPrepararPago, EstadoOrden } from "@/lib/pagos/tipos";
import { cn } from "@/lib/utils";

const boton =
  "inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

const REVISA_TU_TARJETA = "No pudimos completar el pago. Revisa los datos de tu tarjeta o intenta con otra.";
const SIN_AUTENTICAR = "Tu banco no pudo confirmar que eres tú. Intenta otra vez o usa otra tarjeta.";
const SIN_CONFIRMAR = "No pudimos confirmar tu pago. Revisa tu conexión e intenta otra vez, o usa otra tarjeta.";
const SIN_FORMULARIO = "No pudimos abrir el formulario de la tarjeta. Revisa tu conexión e intenta otra vez.";

type Fase =
  | { tipo: "cargando" }
  | { tipo: "formulario"; pago: DatosPrepararPago }
  | { tipo: "confirmando" }
  | { tipo: "apartado" }
  | { tipo: "procesando" }
  | { tipo: "cerrada"; mensaje: string }
  | { tipo: "error"; mensaje: string };

/**
 * El formulario de la tarjeta vive en el iframe de Stripe (Payment Element),
 * con 3D Secure dentro de la misma pagina cuando el banco lo permite. Lo unico
 * que decide si el monto quedo apartado es `sincronizar`: la funcion vuelve a
 * leer el PaymentIntent en Stripe (I1). Replay no graba esta pantalla (B15).
 */
export function PagarOrden(i: { ordenId: string; rutaChat: string; montoCentavos: number }) {
  const cliente = useMemo(() => crearClientePagos(createClient()), []);
  const [fase, setFase] = useState<Fase>({ tipo: "cargando" });

  useEffect(() => {
    // Si Replay venia cargado de otra ruta, se detiene aqui (rutaSinReplay solo evita que arranque).
    void Sentry.getReplay()?.stop();
  }, []);

  /** Pinta como quedo la orden; si sigue sin pagarse no toca la pantalla y contesta `true`. */
  const mostrar = useCallback((estado: EstadoOrden): boolean => {
    const paso = siguientePaso(estado);
    if (paso.tipo === "pagar") return true;
    setFase(paso);
    return false;
  }, []);

  const sincronizar = useCallback(async (): Promise<boolean> => {
    const resultado = await cliente.sincronizar(i.ordenId);
    if (resultado.ok) return mostrar(resultado.datos.estado);
    setFase({ tipo: "error", mensaje: mensajePagos(resultado.error) });
    return false;
  }, [cliente, i.ordenId, mostrar]);

  /** Como `sincronizar`, pero no saberlo cuenta como que sigue sin pagarse: la pantalla ya tiene algo mejor que decir que un fallo de conexion. */
  const sigueSinPagar = useCallback(async (): Promise<boolean> => {
    const resultado = await cliente.sincronizar(i.ordenId);
    return !resultado.ok || mostrar(resultado.datos.estado);
  }, [cliente, i.ordenId, mostrar]);

  /** Stripe acepto: se pregunta como quedo la orden y, mientras no cambie, se ofrece volver a preguntar, no pagar otra vez. */
  const confirmar = useCallback(async () => {
    setFase({ tipo: "confirmando" });
    if (await sigueSinPagar()) setFase({ tipo: "procesando" });
  }, [sigueSinPagar]);

  /**
   * Sin Stripe.js, o sin el recuadro que pone, no hay donde escribir la tarjeta. El recuadro tampoco abre un pago que
   * ya se aparto en otra pestaña: se pregunta antes de culpar a la conexion.
   */
  const sinFormulario = useCallback(async (causa: unknown) => {
    reportarError(causa, { tags: { action: "pagarOrden", paso: "formulario" } });
    setFase({ tipo: "cargando" });
    if (await sigueSinPagar()) setFase({ tipo: "error", mensaje: SIN_FORMULARIO });
  }, [sigueSinPagar]);

  const preparar = useCallback(async () => {
    const resultado = await cliente.prepararPago(i.ordenId);
    if (!resultado.ok) return setFase({ tipo: "error", mensaje: mensajePagos(resultado.error) });
    const { llavePublicable, cuentaConectada } = resultado.datos;
    try {
      await cargarStripeDeCuenta(llavePublicable, cuentaConectada, loadStripe);
    } catch (error: unknown) {
      // Sin conexion, un bloqueador, la CSP o una descarga que no termina. <Elements> no avisa: dejaria el formulario vacio y su boton apagado.
      return sinFormulario(error);
    }
    setFase({ tipo: "formulario", pago: resultado.datos });
  }, [cliente, i.ordenId, sinFormulario]);

  /**
   * Antes de pedir la tarjeta siempre se pregunta como va el pago. El banco pudo apartar el monto y su aviso venir en
   * camino (una recarga, el regreso del banco o de iniciar sesion, otra pestaña, un bloqueo, los cobros en pausa), y
   * la base todavia diria «pendiente».
   */
  const empezar = useCallback(async (vigente: () => boolean = () => true) => {
    if ((await sincronizar()) && vigente()) await preparar();
  }, [preparar, sincronizar]);

  useEffect(() => {
    let vigente = true;
    void (async () => {
      await empezar(() => vigente);
    })();
    return () => {
      vigente = false;
    };
  }, [empezar]);

  return (
    <div className="space-y-4">
      {fase.tipo !== "cerrada" && (
        <section className="space-y-2 rounded-2xl border border-border bg-card p-4">
          <p className="text-sm text-[color:var(--fg-muted)]">Monto a apartar</p>
          <p className="font-display text-2xl font-semibold text-brand-texto">{formatearCentavos(i.montoCentavos)} MXN</p>
          <p className="text-sm text-[color:var(--fg)]">{TEXTO_APARTADO}</p>
          <p className="text-sm text-[color:var(--fg-muted)]">{TEXTO_DEBITO}</p>
          <p className="text-sm text-[color:var(--fg-muted)]">{TEXTO_ESTADO_DE_CUENTA}</p>
        </section>
      )}

      {fase.tipo === "cargando" && (
        <p className="inline-flex items-center gap-2 text-sm text-[color:var(--fg-muted)]" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Preparando el pago…
        </p>
      )}

      {fase.tipo === "formulario" && (
        <FormularioConStripe pago={fase.pago} ordenId={i.ordenId} sigueSinPagar={sigueSinPagar} alAceptar={confirmar} alNoCargar={sinFormulario} />
      )}

      {fase.tipo === "confirmando" && (
        <p className="inline-flex items-center gap-2 text-sm text-[color:var(--fg-muted)]" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Confirmando con tu banco…
        </p>
      )}

      {fase.tipo === "procesando" && (
        <div className="space-y-3" role="status">
          <p className="text-sm text-[color:var(--fg)]">Todavía no tenemos la respuesta de tu banco. Revisa en unos momentos.</p>
          <button type="button" className={cn(boton, "border border-border bg-card")} onClick={() => void confirmar()}>
            Revisar otra vez
          </button>
        </div>
      )}

      {fase.tipo === "apartado" && (
        <div className="space-y-3" role="status">
          <p className="inline-flex items-center gap-2 font-semibold text-[color:var(--fg)]">
            <CheckCircle2 className="h-5 w-5 text-brand-texto" aria-hidden />
            Listo: el monto quedó apartado.
          </p>
          <p className="text-sm text-[color:var(--fg-muted)]">
            Cuando estés con el vendedor, revisa el producto y toca &quot;Ya estoy con el vendedor&quot; en el chat para ver tu código.
            Llévatelo cuando diga Cobrado.
          </p>
          <Link href={i.rutaChat} className={cn(boton, "bg-brand text-white")}>
            Volver al chat
          </Link>
        </div>
      )}

      {fase.tipo === "cerrada" && (
        <div className="space-y-3">
          <p className="text-sm text-[color:var(--fg)]" role="alert">
            {fase.mensaje}
          </p>
          <Link href={i.rutaChat} className={cn(boton, "border border-border bg-card")}>
            Volver al chat
          </Link>
        </div>
      )}

      {fase.tipo === "error" && (
        <div className="space-y-3">
          <p className="text-sm text-danger" role="alert">
            {fase.mensaje}
          </p>
          <button
            type="button"
            className={cn(boton, "bg-brand text-white")}
            onClick={() => {
              setFase({ tipo: "cargando" });
              void empezar();
            }}
          >
            Reintentar
          </button>
        </div>
      )}
    </div>
  );
}

interface FormularioProps {
  ordenId: string;
  sigueSinPagar: () => Promise<boolean>;
  alAceptar: () => Promise<void>;
  alNoCargar: (causa: unknown) => Promise<void>;
}

function FormularioConStripe(p: FormularioProps & { pago: DatosPrepararPago }) {
  // Misma promesa entre renders: <Elements> no acepta que cambie.
  const stripe = useMemo(
    () => cargarStripeDeCuenta(p.pago.llavePublicable, p.pago.cuentaConectada, loadStripe),
    [p.pago.llavePublicable, p.pago.cuentaConectada],
  );
  return (
    <Elements stripe={stripe} options={{ clientSecret: p.pago.clientSecret, locale: "es-419" }}>
      <Formulario ordenId={p.ordenId} sigueSinPagar={p.sigueSinPagar} alAceptar={p.alAceptar} alNoCargar={p.alNoCargar} />
    </Elements>
  );
}

type FalloDeStripe = Pick<StripeError, "type" | "code" | "message">;

/** Estos traen un texto pensado para el comprador (tarjeta rechazada, CVC incorrecto). */
const esDeLaTarjeta = (fallo: FalloDeStripe): boolean => fallo.type === "card_error" || fallo.type === "validation_error";

function textoDelFallo(fallo: FalloDeStripe): string {
  if (esDeLaTarjeta(fallo)) return fallo.message || REVISA_TU_TARJETA;
  // Fallar o cerrar el reto del banco (3D Secure) no llega como error de la tarjeta.
  return fallo.code === "payment_intent_authentication_failure" ? SIN_AUTENTICAR : SIN_CONFIRMAR;
}

/** El fallo que dio Stripe.js, o `null` si acepto. Nunca lanza: si revienta en vez de contestar, el boton no se queda girando. */
async function confirmarPago(stripe: Stripe, elements: StripeElements, ordenId: string): Promise<FalloDeStripe | null> {
  try {
    const { error } = await stripe.confirmPayment({
      elements,
      redirect: "if_required",
      confirmParams: { return_url: urlDeRegreso(window.location.origin, ordenId) },
    });
    return error ?? null;
  } catch (error: unknown) {
    reportarError(error, { tags: { action: "pagarOrden", paso: "confirmar" } });
    return { type: "api_error" };
  }
}

function Formulario(p: FormularioProps) {
  const stripe = useStripe();
  const elements = useElements();
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Un doble toque no confirma dos veces: el estado de React llega tarde.
  const enCurso = useRef(false);
  const [aparecio, setAparecio] = useState(false);
  const { alNoCargar } = p;

  // El recuadro puede no aparecer nunca sin decir por que: se espera lo mismo que a Stripe.js. Mientras, no se puede pagar:
  // asi este plazo nunca corre con un pago en camino.
  useEffect(() => {
    if (aparecio) return;
    const reloj = setTimeout(() => void alNoCargar(new Error("payment_element no_aparecio")), TOPE_ACCION_MS);
    return () => clearTimeout(reloj);
  }, [aparecio, alNoCargar]);

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!stripe || !elements || !aparecio || enCurso.current) return;
    enCurso.current = true;
    setEnviando(true);
    setError(null);
    const fallo = await confirmarPago(stripe, elements, p.ordenId);
    // Si no es de la tarjeta puede ser que la orden se cerro con el formulario
    // abierto (el quinto rechazo, el plazo, el vendedor): se pregunta como quedo
    // antes de pedirle que lo intente otra vez.
    if (fallo && !esDeLaTarjeta(fallo) && !(await p.sigueSinPagar())) return;
    enCurso.current = false;
    setEnviando(false);
    if (!fallo) return p.alAceptar();
    setError(textoDelFallo(fallo));
  }

  return (
    <form onSubmit={(e) => void enviar(e)} className="space-y-4">
      <PaymentElement
        // Solo la tarjeta: sin el bloque de Link, el boton de pagar queda a la vista en un telefono.
        options={{ layout: "tabs", wallets: { link: "never" } }}
        onReady={() => setAparecio(true)}
        // Solo el tipo y el codigo: el error completo puede traer el PaymentIntent con su secreto.
        onLoadError={({ error: causa }) => void p.alNoCargar(new Error(`payment_element ${causa.type} ${causa.code ?? "sin_codigo"}`))}
      />
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={!stripe || !elements || !aparecio || enviando} className={cn(boton, "bg-brand text-white")}>
        {enviando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Lock className="h-4 w-4" aria-hidden />}
        Apartar el pago
      </button>
      <p className="text-xs text-[color:var(--fg-muted)]">
        VICINO no ve ni guarda los datos de tu tarjeta: los recibe el procesador de pagos.
      </p>
    </form>
  );
}
