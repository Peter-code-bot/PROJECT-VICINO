"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, CreditCard, ExternalLink, Loader2 } from "lucide-react";
import { useVolverALeer } from "@/hooks/use-volver-a-leer";
import { createClient } from "@/lib/supabase/client";
import { PANEL_DE_STRIPE, accionesDeOrden, etiquetaDeEstado, reclamoEnPausa, rutaDePago } from "@/lib/pagos/acciones";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { ENTREGA_COMPRADOR, ENTREGA_VENDEDOR } from "@/lib/pagos/entrega";
import { mensajePagos } from "@/lib/pagos/errores";
import { fechaAlFinal } from "@/lib/pagos/fechas";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { avisoDeTarde, llegoTarde, trasLeer, type Intento, type LlegoTarde } from "@/lib/pagos/llego-tarde";
import { formatearCentavos } from "@/lib/pagos/montos";
import { regresoOtro } from "@/lib/pagos/reembolsos";
import { MOTIVOS_CANCELACION, type EstadoOrden, type MotivoCancelacion, type OrdenPagoVista, type ReclamoVista } from "@/lib/pagos/tipos";
import { traerALaVista } from "@/lib/traer-a-la-vista";
import { cn } from "@/lib/utils";
import { CodigoEntrega } from "./codigo-entrega";
import { ReclamoOrden } from "./reclamo-orden";
import { TeclearCodigo } from "./teclear-codigo";

const control =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

const MOTIVOS_CANCELAR: Readonly<Record<MotivoCancelacion, string>> = {
  cambio_de_planes: "Cambio de planes",
  no_se_presento: "La otra persona no se presentó",
  otro: "Otro",
};

function Plazo({ texto, valor }: { texto: string; valor: string | null }) {
  if (!valor) return null;
  return (
    <p className="text-xs text-fg-muted">
      {texto} <time dateTime={valor}>{fechaAlFinal(valor)}</time>
    </p>
  );
}

/** La disputa la abrio el banco de quien compro y se contesta en Stripe: la fecha limite y la tarifa estan alli. */
function DisputaDelBanco({ comprador }: { comprador: boolean }) {
  if (comprador) return <p className="text-sm text-fg-muted">Tu banco está revisando la disputa de este pago.</p>;
  return (
    <>
      <p className="text-sm text-fg-muted">
        El banco del comprador abrió una disputa por este pago. Contéstala en tu panel de Stripe antes de la fecha límite que marca ahí. Stripe cobra una tarifa por ella.
      </p>
      <a href={PANEL_DE_STRIPE} target="_blank" rel="noopener noreferrer" className={cn(control, "w-full border border-border bg-card-2")}>
        <ExternalLink size={16} aria-hidden />
        Abrir mi panel de Stripe
      </a>
    </>
  );
}

/** Lo que dice la tarjeta en cada estado, segun quien la mira. */
function Explicacion({ orden, rol, disputaDelBanco }: { orden: OrdenPagoVista; rol: "comprador" | "vendedor"; disputaDelBanco: boolean }) {
  const comprador = rol === "comprador";
  const reembolsado = <p className="text-sm text-fg-muted">Se reembolsaron {formatearCentavos(orden.monto_reembolsado)}.</p>;
  switch (orden.estado) {
    case "pendiente_pago":
      return (
        <>
          <p className="text-sm text-fg-muted">
            {comprador ? `Tu banco aparta el monto. ${ENTREGA_COMPRADOR}` : "El comprador aún no termina el pago. No entregues hasta ver Cobrado."}
          </p>
          {comprador && <p className="text-xs text-fg-muted">Si usas tarjeta de débito, tu banco puede mostrarlo como cargo; se libera si no hay entrega.</p>}
          <Plazo texto="Se cancela si no se paga antes del" valor={orden.pagar_antes_de} />
        </>
      );
    case "autorizada":
      return (
        <>
          <p className="text-sm text-fg-muted">
            El banco apartó el monto. {comprador ? ENTREGA_COMPRADOR : ENTREGA_VENDEDOR}
          </p>
          <Plazo texto="Si no hay entrega, se libera el" valor={orden.entregar_antes_de} />
        </>
      );
    case "captura_pendiente":
      return (
        <p className="text-sm text-fg-muted">
          {comprador ? "Estamos cobrando el pago. Llévate el producto cuando diga Cobrado." : "Cobrando… No entregues hasta ver Cobrado."}
        </p>
      );
    case "captura_fallida":
      return (
        <p className="text-sm text-danger">
          {comprador ? "No se pudo cobrar. Un admin lo revisa." : "No se pudo cobrar. No entregues hasta ver Cobrado; un admin lo revisa."}
        </p>
      );
    case "cobrada":
      return (
        <>
          {comprador ? (
            <Plazo texto="Si algo salió mal, puedes reportarlo hasta el" valor={orden.reclamo_hasta} />
          ) : (
            <p className="flex items-center gap-2 font-display text-lg font-semibold text-brand-texto">
              <CheckCircle2 size={20} aria-hidden />
              Cobrado
            </p>
          )}
          {orden.monto_reembolsado > 0 && reembolsado}
        </>
      );
    case "en_disputa":
      return (
        <>
          {disputaDelBanco ? <DisputaDelBanco comprador={comprador} /> : <p className="text-sm text-fg-muted">Este pago está en revisión.</p>}
          {orden.monto_reembolsado > 0 && reembolsado}
        </>
      );
    case "cancelada":
    case "expirada":
      if (orden.monto_capturado === 0) {
        return <p className="text-sm text-fg-muted">No se cobró nada.{comprador && " Si tu banco apartó el monto, lo libera."}</p>;
      }
      // Cobrada desde el panel del procesador cuando ya estaba cerrada: la base pide el reembolso sin cambiar el estado.
      if (orden.monto_reembolsado >= orden.monto_capturado) return reembolsado;
      return (
        <p className="text-sm text-fg-muted">
          Se cobraron {formatearCentavos(orden.monto_capturado)} con la orden ya cerrada. {comprador ? "Te los estamos reembolsando." : "Se le están reembolsando al comprador."}
        </p>
      );
    case "reembolsada":
      return reembolsado;
  }
}

function CancelarOrden({ ordenId, estado, onCambio }: { ordenId: string; estado: OrdenPagoVista["estado"]; onCambio: (rechazo?: string) => void }) {
  const cliente = useMemo(() => crearClientePagos(createClient()), []);
  const [abierto, setAbierto] = useState(false);
  const [motivo, setMotivo] = useState<MotivoCancelacion | "">("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enCurso = useRef(false);

  async function cancelar() {
    if (enCurso.current) return;
    enCurso.current = true;
    setEnviando(true);
    setError(null);
    const resultado = await cliente.cancelar(ordenId, motivo === "" ? undefined : motivo);
    enCurso.current = false;
    setEnviando(false);
    onCambio(resultado.ok ? undefined : resultado.error);
    if (!resultado.ok) setError(mensajePagos(resultado.error));
    else setAbierto(false);
  }

  if (!abierto) {
    return (
      <button type="button" onClick={() => setAbierto(true)} className={cn(control, "w-full border border-border bg-card-2")}>
        Cancelar pago
      </button>
    );
  }

  return (
    <div className="space-y-2 rounded-xl bg-card-2 p-3">
      <p className="text-sm font-semibold">
        {estado === "autorizada" ? "¿Cancelar? Se libera el monto apartado y la venta se cancela." : "¿Cancelar? La venta se cancela."}
      </p>
      <fieldset className="space-y-1">
        <legend className="text-sm">Motivo (opcional)</legend>
        {MOTIVOS_CANCELACION.map((valor) => (
          <label key={valor} className="flex min-h-12 items-center gap-2 text-sm">
            <input type="radio" name={`cancelar-${ordenId}`} value={valor} checked={motivo === valor} onChange={() => setMotivo(valor)} disabled={enviando} />
            {MOTIVOS_CANCELAR[valor]}
          </label>
        ))}
      </fieldset>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void cancelar()} disabled={enviando} className={cn(control, "flex-1 border border-border bg-card text-danger")}>
          {enviando && <Loader2 size={16} aria-hidden className="animate-spin" />}
          Sí, cancelar
        </button>
        <button type="button" onClick={() => setAbierto(false)} disabled={enviando} className={cn(control, "flex-1 border border-border bg-card")}>
          No
        </button>
      </div>
    </div>
  );
}

/**
 * La tarjeta de una orden de Pago al recibir dentro de la tarjeta de la venta.
 * Los botones salen de `accionesDeOrden`; cada accion la vuelve a comprobar la
 * base o la funcion, y despues de cada una se pide refrescar.
 */
export function OrdenPagoCard(i: {
  orden: OrdenPagoVista;
  reclamo: ReclamoVista | null;
  /** La revision la abrio el banco de quien compro, no un reclamo. */
  disputaDelBanco: boolean;
  rol: "comprador" | "vendedor";
  chatId: string;
  userId: string;
  /** La conversacion esta cerrada (un bloqueo): ya no hay donde acordar una entrega. */
  chatCerrado?: boolean;
  onCambio: () => void;
}) {
  const { reclamo, rol, onCambio } = i;
  const [ahora, setAhora] = useState(() => Date.now());
  // Lo que respondio el cobro vale desde ya, sin esperar a leer otra vez la orden. Una lectura que salio antes
  // la trae todavia autorizada, y a ese estado nunca se regresa: cualquier otro que se lea es mas nuevo.
  const [cobro, setCobro] = useState<EstadoOrden | null>(null);
  const orden = cobro && i.orden.estado === "autorizada" ? { ...i.orden, estado: cobro } : i.orden;
  // Hasta cuando le pueden cobrar con el codigo que pidio aqui, aunque ya lo haya ocultado.
  const [codigoHasta, setCodigoHasta] = useState(0);
  const [tardeAntes, setTarde] = useState<LlegoTarde | null>(null);
  const tarde = tardeAntes && trasLeer(tardeAntes, orden.estado);
  if (tarde !== tardeAntes) setTarde(tarde);
  const aviso = tarde && avisoDeTarde(tarde);

  // Los plazos (reclamar, responder) cambian lo que se ofrece sin que cambie la orden.
  useEffect(() => {
    const intervalo = setInterval(() => setAhora(Date.now()), 30_000);
    return () => clearInterval(intervalo);
  }, []);

  // Al chat solo le llega el aviso de un cobro que sale bien: ni el de que empezo ni el de que fallo. Por eso se vuelve
  // a leer mientras se cobra y, a quien compra, desde que pide su codigo: antes nadie le puede cobrar.
  const leEsperaUnCobro = orden.estado === "autorizada" && codigoHasta > ahora;
  useVolverALeer(orden.estado === "captura_pendiente" ? "cobro" : leEsperaUnCobro ? `codigo:${codigoHasta}` : null, i.orden, onCambio);

  /**
   * Despues de cada accion se vuelve a leer. Un rechazo porque la otra parte llego antes se recuerda; con cualquier otra
   * respuesta se quita el aviso que hubiera.
   */
  const alTerminar = (intento?: Intento) => (rechazo?: string) => {
    setTarde(intento && rechazo ? llegoTarde(intento, orden.estado, rechazo) : null);
    onCambio();
  };
  /** Con su codigo en la mano ya no quiere cancelar: que despues le cobren no es noticia. */
  const alPedirCodigo = (hasta: number) => {
    setCodigoHasta(hasta);
    setTarde(null);
  };

  // "Pagar" lleva a /pagar, que es una entrada: con la bandera apagada o el chat
  // cerrado no se ofrece (la tarjeta se sigue viendo para terminar lo que ya esta
  // en curso).
  const acciones = accionesDeOrden({ orden, rol, reclamo, ahora: new Date(ahora) }).filter(
    (accion) => accion !== "pagar" || (pagosHabilitado() && !i.chatCerrado),
  );
  const tiene = (accion: (typeof acciones)[number]) => acciones.includes(accion);
  const enPausa = reclamoEnPausa({ orden, rol, reclamo });

  return (
    <section aria-label="Pago al recibir" className="space-y-2 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="inline-flex items-center gap-1.5 text-sm font-semibold">
          <CreditCard size={16} aria-hidden />
          Pago al recibir
        </h4>
        <span className={cn("rounded-full bg-card-2 px-2 py-1 text-xs font-medium", orden.estado === "cobrada" && "bg-brand-tint text-brand-texto")}>
          {etiquetaDeEstado(orden.estado)}
        </span>
      </div>
      <p className="font-display font-semibold text-brand-texto">{formatearCentavos(orden.monto_autorizado)} MXN</p>
      <div aria-live="polite" className="space-y-2">
        <Explicacion orden={orden} rol={rol} disputaDelBanco={i.disputaDelBanco} />
      </div>
      {aviso && <p ref={traerALaVista} role="alert" className="text-sm text-danger">{aviso}</p>}
      {tiene("pagar") && (
        <Link href={rutaDePago(orden.id)} className={cn(control, "w-full bg-brand text-white")}>
          Pagar ahora
        </Link>
      )}
      {tiene("revelar_codigo") && <CodigoEntrega ordenId={orden.id} alPedirlo={alPedirCodigo} onCambio={alTerminar()} />}
      {tiene("teclear_codigo") && <TeclearCodigo ordenId={orden.id} alContestar={setCobro} onCambio={alTerminar("cobrar")} />}
      {(reclamo || tiene("abrir_reclamo") || tiene("responder_reclamo") || enPausa) && (
        <ReclamoOrden
          ordenId={orden.id}
          reclamo={reclamo}
          regresaron={regresoOtro(orden, reclamo)}
          chatId={i.chatId}
          userId={i.userId}
          puedeAbrir={tiene("abrir_reclamo")}
          enPausa={enPausa}
          puedeResponder={tiene("responder_reclamo")}
          onCambio={alTerminar("reclamar")}
        />
      )}
      {tiene("cancelar") && <CancelarOrden ordenId={orden.id} estado={orden.estado} onCambio={alTerminar("cancelar")} />}
    </section>
  );
}
