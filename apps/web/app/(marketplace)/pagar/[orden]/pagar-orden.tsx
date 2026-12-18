"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { loadStripe } from "@stripe/stripe-js/pure";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { CheckCircle2, Loader2, Lock } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { crearClientePagos, type ClientePagos } from "@/lib/pagos/cliente";
import { mensajePagos } from "@/lib/pagos/errores";
import { formatearCentavos } from "@/lib/pagos/montos";
import {
  TEXTO_APARTADO,
  TEXTO_DEBITO,
  cargarStripeDeCuenta,
  siguientePaso,
  urlDeRegreso,
} from "@/lib/pagos/pantalla-pago";
import type { DatosPrepararPago } from "@/lib/pagos/tipos";
import { cn } from "@/lib/utils";

const boton =
  "inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

const MENSAJE_GENERICO = "No pudimos completar el pago. Revisa los datos de tu tarjeta o intenta con otra.";

type Fase =
  | { tipo: "cargando" }
  | { tipo: "formulario"; pago: DatosPrepararPago }
  | { tipo: "confirmando" }
  | { tipo: "apartado" }
  | { tipo: "procesando" }
  | { tipo: "error"; mensaje: string; reintentar: boolean };

/**
 * El formulario de la tarjeta vive en el iframe de Stripe (Payment Element),
 * con 3D Secure dentro de la misma pagina cuando el banco lo permite. Lo unico
 * que decide si el monto quedo apartado es `sincronizar`: la funcion vuelve a
 * leer el PaymentIntent en Stripe (I1). Replay no graba esta pantalla (B15).
 */
export function PagarOrden(i: { ordenId: string; rutaChat: string; montoCentavos: number; volviendoDelBanco: boolean }) {
  const cliente = useMemo(() => crearClientePagos(createClient()), []);
  const [fase, setFase] = useState<Fase>({ tipo: "cargando" });

  useEffect(() => {
    // Si Replay venia cargado de otra ruta, se detiene aqui (rutaSinReplay solo evita cargarlo).
    void Sentry.getReplay()?.stop();
  }, []);

  const sincronizar = useCallback(async (): Promise<boolean> => {
    const resultado = await cliente.sincronizar(i.ordenId);
    if (!resultado.ok) {
      setFase({ tipo: "error", mensaje: mensajePagos(resultado.error), reintentar: true });
      return false;
    }
    const paso = siguientePaso(resultado.datos.estado);
    if (paso.tipo === "apartado") setFase({ tipo: "apartado" });
    else if (paso.tipo === "cerrada") setFase({ tipo: "error", mensaje: paso.mensaje, reintentar: false });
    return paso.tipo === "pagar";
  }, [cliente, i.ordenId]);

  const preparar = useCallback(async () => {
    setFase({ tipo: "cargando" });
    const resultado = await cliente.prepararPago(i.ordenId);
    if (resultado.ok) setFase({ tipo: "formulario", pago: resultado.datos });
    else setFase({ tipo: "error", mensaje: mensajePagos(resultado.error), reintentar: true });
  }, [cliente, i.ordenId]);

  useEffect(() => {
    let vigente = true;
    void (async () => {
      // Al volver del banco primero se lee el estado: el pago pudo quedar apartado fuera de esta pagina.
      if (i.volviendoDelBanco) {
        const sigueSinPagar = await sincronizar();
        if (!vigente || !sigueSinPagar) return;
      }
      if (vigente) await preparar();
    })();
    return () => {
      vigente = false;
    };
  }, [i.volviendoDelBanco, preparar, sincronizar]);

  return (
    <div className="space-y-4">
      <section className="space-y-2 rounded-2xl border border-border bg-card p-4">
        <p className="text-sm text-[color:var(--fg-muted)]">Monto a apartar</p>
        <p className="font-display text-2xl font-semibold text-brand-hi">{formatearCentavos(i.montoCentavos)} MXN</p>
        <p className="text-sm text-[color:var(--fg)]">{TEXTO_APARTADO}</p>
        <p className="text-sm text-[color:var(--fg-muted)]">{TEXTO_DEBITO}</p>
      </section>

      {fase.tipo === "cargando" && (
        <p className="inline-flex items-center gap-2 text-sm text-[color:var(--fg-muted)]" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Preparando el pago…
        </p>
      )}

      {fase.tipo === "formulario" && (
        <FormularioConStripe
          pago={fase.pago}
          ordenId={i.ordenId}
          cliente={cliente}
          alConfirmar={() => setFase({ tipo: "confirmando" })}
          alTerminar={async (exito) => {
            if (!exito) return;
            const sigueSinPagar = await sincronizar();
            // Stripe acepto pero la orden aun no cambia (banco procesando): se avisa en vez de pedir la tarjeta otra vez.
            if (sigueSinPagar) setFase({ tipo: "procesando" });
          }}
        />
      )}

      {fase.tipo === "confirmando" && (
        <p className="inline-flex items-center gap-2 text-sm text-[color:var(--fg-muted)]" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Confirmando con tu banco…
        </p>
      )}

      {fase.tipo === "procesando" && (
        <div className="space-y-3" role="status">
          <p className="text-sm text-[color:var(--fg)]">Tu banco sigue procesando el apartado. Revisa en unos momentos.</p>
          <button type="button" className={cn(boton, "border border-border bg-card")} onClick={() => void sincronizar().then((sigue) => sigue && setFase({ tipo: "procesando" }))}>
            Revisar otra vez
          </button>
        </div>
      )}

      {fase.tipo === "apartado" && (
        <div className="space-y-3" role="status">
          <p className="inline-flex items-center gap-2 font-semibold text-[color:var(--fg)]">
            <CheckCircle2 className="h-5 w-5 text-brand-hi" aria-hidden />
            Listo: el monto quedó apartado.
          </p>
          <p className="text-sm text-[color:var(--fg-muted)]">
            Cuando estés con el vendedor, toca &quot;Ya estoy con el vendedor&quot; en el chat para ver tu código.
          </p>
          <Link href={i.rutaChat} className={cn(boton, "bg-brand text-white")}>
            Volver al chat
          </Link>
        </div>
      )}

      {fase.tipo === "error" && (
        <div className="space-y-3">
          <p className="text-sm text-danger" role="alert">
            {fase.mensaje}
          </p>
          {fase.reintentar ? (
            <button type="button" className={cn(boton, "bg-brand text-white")} onClick={() => void preparar()}>
              Intentar de nuevo
            </button>
          ) : (
            <Link href={i.rutaChat} className={cn(boton, "border border-border bg-card")}>
              Volver al chat
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function FormularioConStripe(p: {
  pago: DatosPrepararPago;
  ordenId: string;
  cliente: ClientePagos;
  alConfirmar: () => void;
  alTerminar: (exito: boolean) => Promise<void>;
}) {
  // Misma promesa entre renders: <Elements> no acepta que cambie.
  const stripe = useMemo(
    () => cargarStripeDeCuenta(p.pago.llavePublicable, p.pago.cuentaConectada, loadStripe),
    [p.pago.llavePublicable, p.pago.cuentaConectada],
  );
  return (
    <Elements stripe={stripe} options={{ clientSecret: p.pago.clientSecret, locale: "es-419" }}>
      <Formulario ordenId={p.ordenId} alConfirmar={p.alConfirmar} alTerminar={p.alTerminar} />
    </Elements>
  );
}

function Formulario(p: {
  ordenId: string;
  alConfirmar: () => void;
  alTerminar: (exito: boolean) => Promise<void>;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Un doble toque no confirma dos veces: el estado de React llega tarde.
  const enCurso = useRef(false);

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!stripe || !elements || enCurso.current) return;
    enCurso.current = true;
    setEnviando(true);
    setError(null);
    const { error: fallo } = await stripe.confirmPayment({
      elements,
      redirect: "if_required",
      confirmParams: { return_url: urlDeRegreso(window.location.origin, p.ordenId) },
    });
    enCurso.current = false;
    setEnviando(false);
    if (fallo) {
      // Los errores de tarjeta y de validacion traen un texto pensado para el
      // comprador (tarjeta rechazada, CVC incorrecto); cualquier otro, generico.
      const paraElComprador = fallo.type === "card_error" || fallo.type === "validation_error";
      setError(paraElComprador && fallo.message ? fallo.message : MENSAJE_GENERICO);
      return;
    }
    p.alConfirmar();
    await p.alTerminar(true);
  }

  return (
    <form onSubmit={(e) => void enviar(e)} className="space-y-4">
      <PaymentElement options={{ layout: "tabs" }} />
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={!stripe || !elements || enviando} className={cn(boton, "bg-brand text-white")}>
        {enviando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Lock className="h-4 w-4" aria-hidden />}
        Apartar el pago
      </button>
      <p className="text-xs text-[color:var(--fg-muted)]">
        VICINO no ve ni guarda los datos de tu tarjeta: los recibe el procesador de pagos.
      </p>
    </form>
  );
}
