"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import { CreditCard, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { abrirAlta } from "@/lib/pagos/alta";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { mensajePagos } from "@/lib/pagos/errores";
import type { DatosEstadoAlta } from "@/lib/pagos/tipos";
import { cn } from "@/lib/utils";

const boton =
  "inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

/** Lo que la pagina de Stripe le pide a una persona en Mexico: a quien le falta algo se le queda a medias. */
const LO_QUE_PIDE_STRIPE = [
  "Tu RFC.",
  "La CLABE de la cuenta donde quieres recibir tu dinero.",
  "Una foto de tu identificación oficial vigente.",
  "A qué te dedicas y qué vendes.",
  "Un teléfono que verán tus clientes: puede ser el de tu negocio.",
  // Las mismas palabras que la ayuda (lib/ayuda/pago-con-tarjeta.ts, «pagina-web-para-stripe»).
  "Una página donde se vea lo que vendes. Si no tienes, pon el enlace de tu página pública de VICINO: abre tu perfil, toca los tres puntos y elige «Compartir perfil». Revisa que tengas al menos una publicación activa. También puedes poner el enlace completo de tu página de Facebook o Instagram, si se ve sin contraseña.",
] as const;

function textoDeEstado(estado: DatosEstadoAlta): string {
  if (estado.estado === "activa" && estado.puedeCobrar) return "Listo: ya puedes recibir Pago al recibir en tus ventas.";
  switch (estado.estado) {
    case null:
      return "Aún no activas tus cobros con tarjeta.";
    case "pendiente":
      return "Falta completar tus datos con el procesador de pagos.";
    case "activa":
    case "restringida":
      return "El procesador de pagos pide más datos para activar tus cobros.";
    case "suspendida":
      return estado.pausaGeneral
        ? "Los cobros con tarjeta están en pausa en todo VICINO. Por ahora no tienes que hacer nada."
        : "Tus cobros con tarjeta están pausados. Si no sabes por qué, escríbenos.";
    case "desconectada":
      return "Tu cuenta de cobro se desvinculó. Escríbenos para revisarlo.";
  }
}

/** Si tiene sentido mandar al vendedor a las paginas del proveedor. */
function puedeContinuarAlta(estado: DatosEstadoAlta): boolean {
  if (!estado.habilitado) return false;
  if (estado.estado === "suspendida" || estado.estado === "desconectada") return false;
  return !(estado.estado === "activa" && estado.puedeCobrar);
}

export function AltaPagos({
  volviendoDelProveedor,
  enlaceVencido = false,
}: {
  volviendoDelProveedor: boolean;
  /** El proveedor nos mando aqui porque el enlace de alta vencio o ya se uso. */
  enlaceVencido?: boolean;
}) {
  const cliente = useMemo(() => crearClientePagos(createClient()), []);
  const [estado, setEstado] = useState<DatosEstadoAlta | null>(null);
  const [cargando, setCargando] = useState(true);
  const [abriendo, setAbriendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Deja de valer al abrir un enlace nuevo: en la app esta pantalla sigue montada debajo del navegador.
  const [avisarVencido, setAvisarVencido] = useState(enlaceVencido);

  const consultarEstado = useCallback(async () => {
    setCargando(true);
    const resultado = await cliente.estadoAlta();
    setCargando(false);
    if (resultado.ok) {
      setEstado(resultado.datos);
      setError(null);
    } else {
      setError(mensajePagos(resultado.error));
    }
  }, [cliente]);

  useEffect(() => {
    let vigente = true;
    void cliente.estadoAlta().then((resultado) => {
      if (!vigente) return;
      setCargando(false);
      if (resultado.ok) setEstado(resultado.datos);
      else setError(mensajePagos(resultado.error));
    });
    return () => {
      vigente = false;
    };
  }, [cliente]);

  async function activar() {
    if (abriendo) return;
    setAbriendo(true);
    setError(null);
    const resultado = await cliente.iniciarAlta();
    if (!resultado.ok) {
      setAbriendo(false);
      setError(mensajePagos(resultado.error));
      return;
    }
    const esNativo = Capacitor.isNativePlatform();
    try {
      await abrirAlta(resultado.datos.url, {
        esNativo,
        abrirNavegador: (url) => Browser.open({ url, presentationStyle: "popover" }),
        alCerrarNavegador: async (cb) => {
          const oyente = await Browser.addListener("browserFinished", cb);
          return () => void oyente.remove();
        },
        irA: (url) => window.location.assign(url),
        alVolver: () => void consultarEstado(),
      });
      // En la web la pagina se va; en Capacitor el navegador queda encima.
      if (esNativo) {
        setAbriendo(false);
        setAvisarVencido(false);
      }
    } catch {
      setAbriendo(false);
      setError(mensajePagos("error_interno"));
    }
  }

  return (
    <section className="space-y-4" aria-busy={cargando}>
      <div className="space-y-2 rounded-2xl bg-[color:var(--sidebar-bg)] p-4 text-sm text-[color:var(--fg)]">
        <h2 className="flex items-center gap-2 font-semibold">
          <CreditCard className="h-4 w-4" aria-hidden /> Pago al recibir
        </h2>
        <p>
          Tu comprador paga con tarjeta desde el chat y su banco aparta el monto. Al verse, tu comprador revisa el
          producto y te da su código: lo tecleas y se cobra.
        </p>
        <p>Acepta su compra en el chat antes de entregar: ahí le sale el botón para pagar.</p>
        <p className="font-semibold">No entregues hasta ver Cobrado.</p>
        <p className="text-[color:var(--fg-muted)]">El procesador cobra su tarifa por cada pago con tarjeta.</p>
      </div>

      {(volviendoDelProveedor || enlaceVencido) && cargando && (
        <p role="status" className="text-sm text-[color:var(--fg-muted)]">
          Revisando tus datos con el procesador de pagos…
        </p>
      )}
      {cargando && !volviendoDelProveedor && !enlaceVencido && (
        <p role="status" className="flex items-center gap-2 text-sm text-[color:var(--fg-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Consultando tu cuenta de cobro…
        </p>
      )}
      {!cargando && estado && (
        <p role="status" className="rounded-2xl bg-[color:var(--card-2)] p-4 text-sm text-[color:var(--fg)]">
          {textoDeEstado(estado)}
        </p>
      )}
      {!cargando && estado && avisarVencido && puedeContinuarAlta(estado) && (
        <p className="text-sm text-[color:var(--fg-muted)]">
          El enlace para completar tus datos venció. Toca «Continuar con el alta» para abrir uno nuevo.
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl bg-[color:var(--card-2)] p-3 text-sm text-[color:var(--danger)]">
          {error}
        </p>
      )}

      {!cargando && estado && puedeContinuarAlta(estado) && (
        <>
          <div className="space-y-2 rounded-2xl bg-[color:var(--sidebar-bg)] p-4 text-sm text-[color:var(--fg)]">
            <h2 className="font-semibold">Ten esto a la mano</h2>
            <p>Al continuar se abre la página de Stripe, el procesador de pagos. Se llena en unos minutos y suele pedir:</p>
            <ul className="list-disc space-y-1 pl-5">
              {LO_QUE_PIDE_STRIPE.map((dato) => <li key={dato}>{dato}</li>)}
            </ul>
          </div>
          <button type="button" onClick={() => void activar()} disabled={abriendo} className={cn(boton, "bg-brand text-white")}>
            {abriendo ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {estado.estado === null ? "Activar Pago al recibir" : "Continuar con el alta"}
          </button>
        </>
      )}
      {!cargando && (error || estado?.estado === "pendiente" || estado?.estado === "restringida") && (
        <button
          type="button"
          onClick={() => void consultarEstado()}
          className={cn(boton, "border border-[color:var(--border)] bg-[color:var(--card-2)] text-[color:var(--fg)]")}
        >
          Actualizar estado
        </button>
      )}
    </section>
  );
}
