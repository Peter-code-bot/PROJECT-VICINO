"use client";

import { useMemo, useRef, useState } from "react";
import { ImagePlus, Loader2 } from "lucide-react";
import { MessagePhotos } from "@/app/(marketplace)/chat/[id]/message-photos";
import { useFirmasAdjuntos } from "@/hooks/use-firmas-adjuntos";
import { conTope, esTope } from "@/lib/auth/con-tope";
import { hayConexion } from "@/lib/hay-conexion";
import { reportarError } from "@/lib/observability/reportar";
import { createClient } from "@/lib/supabase/client";
import { CHAT_BUCKET, subirAdjuntos } from "@/lib/chat/attachments";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { mensajePagos, pudoHacerse, SIN_CONEXION } from "@/lib/pagos/errores";
import { fechaAlFinal } from "@/lib/pagos/fechas";
import { formatearCentavos } from "@/lib/pagos/montos";
import { MOTIVOS_RECLAMO, type MotivoReclamo, type ReclamoVista } from "@/lib/pagos/tipos";
import { cn } from "@/lib/utils";

const control =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

const MAX_FOTOS = 3;
/** Tope de entrada, antes de comprimir; el mismo que las fotos del chat. */
const MAX_BYTES = 15 * 1024 * 1024;
/**
 * Con mala señal una foto tarda en subir, pero avanza: no lleva los 20 segundos
 * de las demas llamadas. Este plazo solo suelta el boton si nunca termina.
 */
const TOPE_POR_FOTO_MS = 5 * 60_000;

const MOTIVOS: Readonly<Record<MotivoReclamo, string>> = {
  no_recibido: "No lo recibí",
  no_coincide: "No coincide con lo acordado",
  danado: "Llegó dañado",
  otro: "Otro",
};

/** Lo que se decidio. El dinero se mueve despues, y eso lo dice la tarjeta de la orden. */
const RESULTADOS: Readonly<Record<string, string>> = {
  anular: "Decisión: se libera el monto apartado.",
  capturar: "Decisión: se cobra el pago.",
  reembolso_total: "Decisión: reembolso completo.",
  reembolso_parcial: "Decisión: reembolso parcial.",
  sin_efecto: "Decisión: el pago queda como estaba.",
};

const SE_ESTA_COBRANDO = "Se está cobrando el pago. Podrás enviar tu reclamo en cuanto termine.";
/** Se mando justo cuando empezaba el cobro. Al terminar se puede mandar otra vez, asi que no dice que ya no se pueda. */
const ESTABA_CAMBIANDO = "Tu reclamo no se envió: el pago estaba cambiando.";

function largoValido(texto: string): boolean {
  const largo = texto.trim().length;
  return largo >= 10 && largo <= 1000;
}

/**
 * Las fotos suben antes que el reclamo: si fallan, no se mando nada. Solo se les echa la culpa si una no se pudo abrir,
 * que llega sin causa, o si pesa de mas (413, suelto o dentro de un 400). Storage llama StorageUnknownError a no tener
 * respuesta: pasa sin red y tambien si el no contesta. Si VICINO contesta, no fue la red.
 */
async function porQueNoSubieron(error: unknown): Promise<string> {
  if (esTope(error)) return "error_interno";
  const causa = error instanceof Error ? (error.cause as { name?: string; status?: number; statusCode?: string } | undefined) : undefined;
  if (!causa || causa.status === 413 || causa.statusCode === "413") return "evidencia_invalida";
  if (causa.name !== "StorageUnknownError") return "error_interno";
  if (!(await hayConexion())) return SIN_CONEXION;
  reportarError(causa, { tags: { action: "fotosDelReclamo" } });
  return "error_interno";
}

/**
 * El reclamo de una orden: lo que se reclamo, la respuesta y, si aplica, el formulario. `enPausa` es mientras se cobra:
 * no se puede empezar otro, y el que ya se estaba escribiendo espera con todo lo que lleva.
 */
export function ReclamoOrden(i: {
  ordenId: string;
  reclamo: ReclamoVista | null;
  /** Lo que lleva devuelto la orden, solo si no es lo que se decidio. */
  regresaron: number | null;
  chatId: string;
  userId: string;
  puedeAbrir: boolean;
  enPausa: boolean;
  puedeResponder: boolean;
  onCambio: (rechazo?: string) => void;
}) {
  const { reclamo } = i;
  // Sin caja propia: en pausa y sin nada escrito no pinta nada, y una caja vacia abriria un hueco en la tarjeta.
  return (
    <>
      {reclamo && <DetalleReclamo reclamo={reclamo} regresaron={i.regresaron} />}
      {(i.puedeAbrir || i.enPausa) && <AbrirReclamo ordenId={i.ordenId} chatId={i.chatId} userId={i.userId} enPausa={i.enPausa} onCambio={i.onCambio} />}
      {i.puedeResponder && reclamo && <ResponderReclamo reclamoId={reclamo.id} onCambio={i.onCambio} />}
    </>
  );
}

function DetalleReclamo({ reclamo, regresaron }: { reclamo: ReclamoVista; regresaron: number | null }) {
  return (
    <div className="space-y-1 rounded-xl bg-card-2 p-3 text-sm break-words">
      <p className="font-semibold">{reclamo.estado === "abierto" ? "Reclamo en revisión" : "Reclamo resuelto"}</p>
      <p><strong>Motivo:</strong> {MOTIVOS[reclamo.motivo]}</p>
      {reclamo.descripcion && <p className="whitespace-pre-wrap">{reclamo.descripcion}</p>}
      {reclamo.evidencia && reclamo.evidencia.length > 0 && <FotosDelReclamo rutas={reclamo.evidencia} />}
      {reclamo.respuesta ? (
        <p className="whitespace-pre-wrap"><strong>Respuesta del vendedor:</strong> {reclamo.respuesta}</p>
      ) : (
        reclamo.estado === "abierto" && reclamo.responder_hasta && (
          <p className="text-fg-muted">El vendedor puede responder hasta el <time dateTime={reclamo.responder_hasta}>{fechaAlFinal(reclamo.responder_hasta)}</time></p>
        )
      )}
      {reclamo.estado !== "abierto" && reclamo.resultado && (
        <p>
          {RESULTADOS[reclamo.resultado] ?? "Un admin resolvió el reclamo."}
          {reclamo.resultado === "reembolso_parcial" && reclamo.monto_reembolso !== null && ` Monto: ${formatearCentavos(reclamo.monto_reembolso)}.`}
          {regresaron !== null && ` En total regresaron ${formatearCentavos(regresaron)}.`}
        </p>
      )}
    </div>
  );
}

/** Las dos partes ven las fotos: viven en la carpeta privada de su chat, como las que se mandan en un mensaje. */
function FotosDelReclamo({ rutas }: { rutas: string[] }) {
  const supabase = useMemo(() => createClient(), []);
  const firmas = useFirmasAdjuntos(supabase, rutas);
  return <MessagePhotos adjuntos={rutas.map((path) => ({ path, tipo: "image" as const }))} firmas={firmas} esPropio={false} />;
}

function AbrirReclamo({ ordenId, chatId, userId, enPausa, onCambio }: {
  ordenId: string;
  chatId: string;
  userId: string;
  enPausa: boolean;
  onCambio: (rechazo?: string) => void;
}) {
  const supabase = useMemo(() => createClient(), []);
  const cliente = useMemo(() => crearClientePagos(supabase), [supabase]);
  const [abierto, setAbierto] = useState(false);
  const [motivo, setMotivo] = useState<MotivoReclamo | "">("");
  const [descripcion, setDescripcion] = useState("");
  const [fotos, setFotos] = useState<File[]>([]);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enCurso = useRef(false);
  const inputFotos = useRef<HTMLInputElement>(null);

  function elegirFotos(lista: FileList | null) {
    const nuevas = [...(lista ?? [])];
    if (inputFotos.current) inputFotos.current.value = "";
    const validas = nuevas.filter((f) => f.type.startsWith("image/") && f.size <= MAX_BYTES);
    const juntas = [...fotos, ...validas];
    setError(validas.length < nuevas.length || juntas.length > MAX_FOTOS ? mensajePagos("evidencia_invalida") : null);
    setFotos(juntas.slice(0, MAX_FOTOS));
  }

  /** Fotos que ya no van a ningun reclamo. No se espera: si la limpieza falla no hay mas que hacer desde aqui. */
  function borrarFotos(rutas: string[]) {
    void supabase.storage.from(CHAT_BUCKET).remove(rutas).catch(() => {});
  }

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();
    if (enCurso.current || enPausa) return;
    if (motivo === "") return setError(mensajePagos("motivo_invalido"));
    if (!largoValido(descripcion)) return setError(mensajePagos("descripcion_invalida"));
    if (fotos.length > MAX_FOTOS) return setError(mensajePagos("evidencia_invalida"));

    enCurso.current = true;
    setEnviando(true);
    setError(null);
    let rutas: string[] = [];
    const subida = subirAdjuntos(supabase, chatId, userId, fotos).then((adjuntos) => adjuntos.map((adjunto) => adjunto.path));
    try {
      rutas = await conTope(subida, TOPE_POR_FOTO_MS * Math.max(1, fotos.length));
    } catch (error: unknown) {
      // Vencido el plazo la subida sigue; al terminar se borra.
      if (esTope(error)) void subida.then(borrarFotos, () => {});
      const porque = await porQueNoSubieron(error);
      enCurso.current = false;
      setEnviando(false);
      setError(mensajePagos(porque));
      return;
    }
    const resultado = await cliente.abrirReclamo({ ordenId, motivo, descripcion: descripcion.trim(), evidencia: rutas });
    // Con error_interno, sin respuesta o con un corte no se sabe si el reclamo
    // se guardo (la respuesta pudo perderse despues del COMMIT): borrar ahi
    // podria dejar un reclamo sin su evidencia, asi que las fotos se dejan.
    const noSeGuardo = !resultado.ok && resultado.error !== "error_interno" && !pudoHacerse(resultado.error);
    if (noSeGuardo && rutas.length > 0) borrarFotos(rutas);
    enCurso.current = false;
    setEnviando(false);
    if (!resultado.ok) {
      onCambio(resultado.error);
      setError(resultado.error === "estado_no_permite" ? ESTABA_CAMBIANDO : mensajePagos(resultado.error));
      return;
    }
    onCambio();
    setAbierto(false);
    setMotivo("");
    setDescripcion("");
    setFotos([]);
  }

  if (!abierto) {
    if (enPausa) return null;
    return (
      <button type="button" onClick={() => setAbierto(true)} className={cn(control, "w-full border border-border bg-card-2")}>
        Reportar un problema
      </button>
    );
  }

  // Uno que ya va en camino no espera: la base contesta si lo recibio.
  const espera = enPausa && !enviando;
  const idEspera = `reclamo-espera-${ordenId}`;

  return (
    <form onSubmit={enviar} className="relative space-y-2 rounded-xl bg-card-2 p-3">
      <fieldset className="space-y-1">
        <legend className="text-sm font-semibold">¿Qué pasó?</legend>
        {MOTIVOS_RECLAMO.map((valor) => (
          <label key={valor} className="flex min-h-12 items-center gap-2 text-sm">
            <input type="radio" name={`motivo-${ordenId}`} value={valor} checked={motivo === valor} onChange={() => setMotivo(valor)} disabled={enviando} />
            {MOTIVOS[valor]}
          </label>
        ))}
      </fieldset>
      <label className="block text-sm">
        Describe el problema
        <textarea
          value={descripcion}
          onChange={(e) => setDescripcion(e.target.value)}
          maxLength={1000}
          required
          disabled={enviando}
          className="mt-1 min-h-24 w-full rounded-lg border border-border bg-card px-3 py-2"
        />
        <span className="block text-right text-xs text-fg-muted">{descripcion.trim().length}/1000</span>
      </label>
      <div className="relative space-y-1 text-sm">
        <p>Fotos (opcional)</p>
        <button
          type="button"
          disabled={enviando || fotos.length >= MAX_FOTOS}
          onClick={() => inputFotos.current?.click()}
          className={cn(control, "w-full border border-border bg-card")}
        >
          <ImagePlus size={16} aria-hidden />
          Elegir fotos ({fotos.length} de {MAX_FOTOS})
        </button>
        {/* El control es el boton de arriba; este campo solo abre las fotos del telefono. */}
        <input
          ref={inputFotos}
          type="file"
          accept="image/*"
          multiple
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => elegirFotos(e.target.files)}
          className="sr-only"
        />
        {fotos.length > 0 && (
          <ul className="space-y-1">
            {fotos.map((foto, indice) => (
              <li key={`${foto.name}-${indice}`} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">{foto.name}</span>
                <button type="button" disabled={enviando} onClick={() => setFotos((actuales) => actuales.filter((_, j) => j !== indice))} className={cn(control, "text-brand-texto")}>
                  Quitar
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {/* Puesta desde antes: un lector de pantalla solo dice lo que cambia en una zona que ya estaba. */}
      <p id={idEspera} role="status" className={espera ? "text-sm text-fg-muted" : "sr-only"}>{espera && SE_ESTA_COBRANDO}</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={enviando || espera} aria-describedby={espera ? idEspera : undefined} className={cn(control, "flex-1 bg-brand text-white")}>
          {enviando && <Loader2 size={16} aria-hidden className="animate-spin" />}
          Enviar reclamo
        </button>
        <button type="button" disabled={enviando} onClick={() => setAbierto(false)} className={cn(control, "border border-border bg-card")}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

function ResponderReclamo({ reclamoId, onCambio }: { reclamoId: string; onCambio: () => void }) {
  const cliente = useMemo(() => crearClientePagos(createClient()), []);
  const [respuesta, setRespuesta] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enCurso = useRef(false);

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();
    if (enCurso.current) return;
    if (!largoValido(respuesta)) return setError(mensajePagos("respuesta_invalida"));
    enCurso.current = true;
    setEnviando(true);
    setError(null);
    const resultado = await cliente.responderReclamo(reclamoId, respuesta.trim());
    enCurso.current = false;
    setEnviando(false);
    onCambio();
    if (!resultado.ok) setError(mensajePagos(resultado.error));
    else setRespuesta("");
  }

  return (
    <form onSubmit={enviar} className="space-y-2 rounded-xl bg-card-2 p-3">
      <label className="block text-sm">
        Tu respuesta al reclamo
        <textarea
          value={respuesta}
          onChange={(e) => setRespuesta(e.target.value)}
          maxLength={1000}
          required
          disabled={enviando}
          className="mt-1 min-h-24 w-full rounded-lg border border-border bg-card px-3 py-2"
        />
        <span className="block text-right text-xs text-fg-muted">{respuesta.trim().length}/1000</span>
      </label>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <button type="submit" disabled={enviando} className={cn(control, "w-full bg-brand text-white")}>
        {enviando && <Loader2 size={16} aria-hidden className="animate-spin" />}
        Enviar respuesta
      </button>
    </form>
  );
}
