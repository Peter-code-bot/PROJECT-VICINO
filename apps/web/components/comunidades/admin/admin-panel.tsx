"use client";

import { useCallback, useEffect, useState } from "react";
import { CommunityBackButton } from "../community-back-button";
import { ConfirmarDialog } from "../confirmar-dialog";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Lock, Globe, MapPin, Loader2, Save } from "lucide-react";
import { cn } from "@/lib/utils";
import { COMMUNITY_DESCRIPCION_MAX } from "@vicino/shared";
import { cargarSolicitudes, editarDescripcion, editarVisibilidad } from "@/app/(marketplace)/comunidades/actions";
import { avisarError } from "@/lib/avisar-error";
import { cortarTexto } from "@/lib/cortar-texto";
import { sinLanzar } from "@/lib/sin-lanzar";
import { leerDescripcionPendiente, recordarDescripcionPendiente } from "@/lib/comunidades/borrador-descripcion";
import { MENSAJE_GENERICO, MENSAJE_SE_PUEDE_REPETIR } from "@/lib/comunidades/errores";
import type { CursorPadron } from "@/lib/comunidades/miembros";
import type {
  DetalleComunidad,
  CentroComunidad,
  SolicitudEnCola,
  MiembroComunidad,
  CursorComunidad,
  InvitacionDeComunidad,
} from "@/lib/comunidades/tipos";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { EventosSeccion } from "./eventos-seccion";
import { InvitarSeccion } from "./invitar-seccion";
import { MiembrosSeccion } from "./miembros-seccion";
import { NumerosSeccion } from "./numeros-seccion";
import { usePadron } from "./use-padron";
import { MoverCentroSheet } from "./mover-centro-sheet";
import { ModeradoresPanel } from "./moderadores-panel";
import { SolicitudesCola } from "./solicitudes-cola";
import { CommunityIdentityEditor } from "./community-identity-editor";
import { EliminarComunidad } from "./eliminar-comunidad";
import { PasarComunidad } from "./pasar-comunidad";

interface AdminPanelProps {
  detalle: DetalleComunidad;
  /** null cuando no soy owner (la RPC devuelve cero filas) o fallo la lectura. */
  centro: CentroComunidad | null;
  solicitudes: { items: SolicitudEnCola[]; cursor: CursorComunidad | null; error?: string };
  /** Primera pagina del padron (50), para el mando. */
  miembros: { items: MiembroComunidad[]; cursor: CursorPadron | null; error?: string };
  /** Mi id: nadie se saca a si mismo, y lo que queda a medio escribir es de cada cuenta. */
  miUserId: string;
  topeModeradores: number;
  /** false si la base todavia no sabe pasar la comunidad: la seccion no sale. */
  puedePasarla: boolean;
  /** Enlaces de invitacion (owner y moderador). */
  invitaciones: { items: InvitacionDeComunidad[]; error?: string };
  /** Eventos proximos, cancelados incluidos (owner y moderador). */
  eventos: { items: EventoConFoto[]; error?: string };
}

function Seccion({
  titulo,
  texto,
  children,
}: {
  titulo: string;
  texto?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="px-1">
        <h2 className="font-heading text-[15px] font-bold text-[color:var(--fg)]">{titulo}</h2>
        {texto && <p className="text-xs text-[color:var(--fg-muted)]">{texto}</p>}
      </div>
      {children}
    </section>
  );
}

/** Lo que se dice al cambiar la visibilidad. `avisadas` = a cuantos que esperaban les dijo la base que ya pueden entrar. */
function avisoDeVisibilidad(esPrivada: boolean, avisadas: number): string {
  if (esPrivada) return "La comunidad ahora es privada";
  if (avisadas === 0) return "La comunidad ahora es pública";
  return `La comunidad ahora es pública. Avisamos a ${avisadas === 1 ? "1 persona que esperaba" : `${avisadas} personas que esperaban`}.`;
}

/**
 * Administracion de una comunidad. El owner ve todo, incluido "Eliminar
 * comunidad" al final; un moderador solo la cola de solicitudes (decision 5),
 * los enlaces de invitacion y los eventos.
 * El nombre no se edita: es inmutable (decision 1).
 */
export function AdminPanel({
  detalle,
  centro: centroInicial,
  solicitudes,
  miembros,
  miUserId,
  topeModeradores,
  puedePasarla,
  invitaciones,
  eventos,
}: AdminPanelProps) {
  const router = useRouter();
  const esOwner = detalle.mi_rol === "owner";

  const [descripcion, setDescripcion] = useState(detalle.descripcion ?? "");
  const [descRecuperada, setDescRecuperada] = useState(false);
  const [guardandoDesc, setGuardandoDesc] = useState(false);
  const [privada, setPrivada] = useState(detalle.es_privada);
  const [cambiandoVis, setCambiandoVis] = useState(false);
  const [preguntarVis, setPreguntarVis] = useState(false);
  /** Las solicitudes que se cancelarian al hacerla publica. */
  const [porResponder, setPorResponder] = useState({ cuantas: 0, hayMas: false });
  const [centro, setCentro] = useState<CentroComunidad | null>(centroInicial);
  const [moverAbierto, setMoverAbierto] = useState(false);
  const [verPasar, setVerPasar] = useState(puedePasarla);
  // Un solo padron para Miembros y Moderadores.
  const padron = usePadron(detalle.id, miembros);
  // Sube cuando una seccion cambia algo que Numeros cuenta.
  const [versionNumeros, setVersionNumeros] = useState(0);
  const releerNumeros = useCallback(() => setVersionNumeros((n) => n + 1), []);

  const descGuardada = (detalle.descripcion ?? "").trim();
  const descCambiada = descripcion.trim() !== descGuardada;

  useEffect(() => {
    const pendiente = leerDescripcionPendiente(detalle.id, miUserId);
    if (pendiente === null) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- el servidor no tiene sessionStorage: leerlo al pintar daria otro HTML
    setDescripcion(pendiente);
    setDescRecuperada(true);
  }, [detalle.id, miUserId]);

  // La respuesta se perdio, pero el cambio si se hizo: ya no hay nada pendiente.
  useEffect(() => {
    if (leerDescripcionPendiente(detalle.id, miUserId)?.trim() !== descGuardada) return;
    recordarDescripcionPendiente(detalle.id, miUserId, null);
  }, [detalle.id, descGuardada, miUserId]);

  function escribirDescripcion(texto: string) {
    setDescripcion(texto);
    setDescRecuperada(false);
    // Mientras se guarda otra, volver a la de antes tambien es un cambio por guardar.
    const nadaPorGuardar = !guardandoDesc && texto.trim() === descGuardada;
    recordarDescripcionPendiente(detalle.id, miUserId, nadaPorGuardar ? null : texto);
  }

  async function guardarDescripcion() {
    if (!descCambiada || guardandoDesc) return;
    setGuardandoDesc(true);
    const r = await sinLanzar(
      editarDescripcion({ community_id: detalle.id, descripcion: descripcion.trim() || null }),
      MENSAJE_GENERICO,
    );
    setGuardandoDesc(false);
    if ("error" in r) {
      avisarError(r.error);
      return;
    }
    setDescRecuperada(false);
    // Lo que se haya escrito mientras se guardaba sigue pendiente.
    if (leerDescripcionPendiente(detalle.id, miUserId) === descripcion) {
      recordarDescripcionPendiente(detalle.id, miUserId, null);
    }
    toast.success("Descripción guardada");
    router.refresh();
  }

  /**
   * Hacerla publica cancela lo que hay en la cola: si hay algo, se pregunta. Se
   * lee en el momento, porque pudo llegar otra solicitud con esta pagina
   * abierta.
   */
  async function pedirCambioDeVisibilidad() {
    if (cambiandoVis) return;
    if (!privada) return cambiarVisibilidad();
    setCambiandoVis(true);
    const cola = await sinLanzar(
      cargarSolicitudes({ community_id: detalle.id, cursor: null }),
      "No se pudieron revisar las solicitudes. La comunidad sigue privada; inténtalo de nuevo.",
    );
    setCambiandoVis(false);
    if (cola.error !== undefined || !("items" in cola)) {
      avisarError(cola.error ?? MENSAJE_GENERICO);
      return;
    }
    if (cola.items.length === 0) return cambiarVisibilidad();
    setPorResponder({ cuantas: cola.items.length, hayMas: cola.nextCursor !== null });
    setPreguntarVis(true);
  }

  async function cambiarVisibilidad() {
    const siguiente = !privada;
    setCambiandoVis(true);
    setPrivada(siguiente);
    // El aviso no afirma que fallo: si la respuesta se perdio, la comunidad ya
    // puede ser publica aunque aqui vuelva a verse privada. Repetir pide lo mismo.
    const r = await sinLanzar(
      editarVisibilidad({ community_id: detalle.id, es_privada: siguiente }),
      MENSAJE_SE_PUEDE_REPETIR,
    );
    setCambiandoVis(false);
    setPreguntarVis(false);
    if ("error" in r) {
      setPrivada(!siguiente);
      avisarError(r.error);
      return;
    }
    setPrivada(r.data.es_privada);
    toast.success(avisoDeVisibilidad(r.data.es_privada, r.data.avisadas));
    // Siendo publica, la pagina no pidio solicitudes: se recarga para que la
    // cola de una comunidad recien hecha privada no salga vacia.
    router.refresh();
  }

  return (
    <div className="mx-auto w-full max-w-lg space-y-7 px-4 pt-3 pb-28">
      <div className="flex items-center gap-3">
        <CommunityBackButton id={detalle.id} admin />
        <div className="min-w-0">
          <p className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-brand-texto">Administrar</p>
          <h1 className="truncate font-heading text-xl font-bold text-[color:var(--fg)]">{detalle.nombre}</h1>
        </div>
      </div>

      {privada && (
        <Seccion
          titulo="Solicitudes para unirse"
          texto="Quienes piden entrar. Tú y los moderadores pueden aceptar o rechazar."
        >
          <SolicitudesCola
            // Cambia cuando el servidor ya sabe que es privada (tras el
            // refresh) y la cola se vuelve a montar con sus solicitudes.
            key={detalle.es_privada ? "servidor" : "local"}
            communityId={detalle.id}
            iniciales={solicitudes.items}
            cursor={solicitudes.cursor}
            error={solicitudes.error}
            onCambio={releerNumeros}
          />
        </Seccion>
      )}

      <Seccion
        titulo="Invitar"
        texto="Enlaces para que la gente entre. Compártelos por WhatsApp o con un QR."
      >
        <InvitarSeccion
          communityId={detalle.id}
          nombreComunidad={detalle.nombre}
          esPrivada={privada}
          iniciales={invitaciones}
        />
      </Seccion>

      <Seccion
        titulo="Eventos"
        texto="Crea y corrige los eventos de la comunidad. Avisamos a los miembros de cada evento nuevo."
      >
        <EventosSeccion
          communityId={detalle.id}
          miUserId={miUserId}
          iniciales={eventos.items}
          error={eventos.error}
          onCambio={releerNumeros}
        />
      </Seccion>

      <Seccion titulo="Miembros" texto="Quién está en la comunidad. Puedes sacar a quien no deba estar y vetarlo.">
        <MiembrosSeccion
          communityId={detalle.id}
          miRol={esOwner ? "owner" : "moderator"}
          miUserId={miUserId}
          padron={padron}
          onCambio={releerNumeros}
        />
      </Seccion>

      <Seccion titulo="Números" texto="Cuánta gente entra y cuántos van a tus eventos. Solo conteos.">
        <NumerosSeccion communityId={detalle.id} version={versionNumeros} />
      </Seccion>

      {esOwner && (
        <>
          <Seccion titulo="Categoría y foto" texto="Una categoría para encontrar tu comunidad y una foto opcional.">
            <CommunityIdentityEditor detalle={detalle} />
          </Seccion>
          <Seccion titulo="Descripción" texto="El nombre no se puede cambiar; la descripción sí.">
            <div className="rounded-2xl bg-[color:var(--card)] p-3 shadow-[inset_0_0_0_1px_var(--border)] focus-within:shadow-[inset_0_0_0_1px_var(--brand-hi)]">
              <textarea
                value={descripcion}
                onChange={(e) => escribirDescripcion(cortarTexto(e.target.value, COMMUNITY_DESCRIPCION_MAX))}
                rows={3}
                maxLength={COMMUNITY_DESCRIPCION_MAX}
                placeholder="De qué va esta comunidad y para quién es"
                aria-label="Descripción de la comunidad"
                className="w-full resize-none bg-transparent text-sm text-[color:var(--fg)] outline-none placeholder:text-[color:var(--fg-dim)]"
              />
              <div className="mt-1 flex items-center justify-between">
                <span className="text-xs text-[color:var(--fg-dim)]">
                  {descripcion.length}/{COMMUNITY_DESCRIPCION_MAX}
                </span>
                <button
                  type="button"
                  onClick={() => void guardarDescripcion()}
                  disabled={!descCambiada || guardandoDesc}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[color:var(--fg)] px-4 text-[13px] font-semibold text-[color:var(--bg)] transition-all disabled:opacity-40"
                >
                  {guardandoDesc ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  Guardar
                </button>
              </div>
            </div>
            {descRecuperada && descCambiada && (
              <p className="px-1 text-xs text-[color:var(--fg-muted)]">
                Recuperamos lo que estabas escribiendo. Falta guardarlo.
              </p>
            )}
          </Seccion>

          <Seccion titulo="Visibilidad">
            <button
              type="button"
              role="switch"
              aria-checked={privada}
              onClick={() => void pedirCambioDeVisibilidad()}
              disabled={cambiandoVis}
              className="flex w-full items-center gap-3 rounded-2xl bg-[color:var(--card-2)] px-4 py-3 text-left shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)] disabled:opacity-70"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--brand-tint)] text-brand-texto">
                {privada ? <Lock className="h-4 w-4" /> : <Globe className="h-4 w-4" />}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-heading text-sm font-semibold text-[color:var(--fg)]">Comunidad privada</span>
                <span className="text-xs text-[color:var(--fg-muted)]">
                  {privada
                    ? "Solo entra quien tú o tus moderadores aprueben. El muro no se ve desde fuera."
                    : "Cualquiera puede encontrarla por su nombre, ver el muro y unirse sin pedir permiso."}
                </span>
              </span>
              <span className={cn("relative h-6 w-11 shrink-0 rounded-full transition-colors", privada ? "bg-[color:var(--brand)]" : "bg-[color:var(--fg-dim)]/40")}>
                <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform", privada ? "translate-x-5" : "translate-x-0.5")} />
              </span>
            </button>
            <ConfirmarDialog
              open={preguntarVis}
              onOpenChange={setPreguntarVis}
              titulo={
                porResponder.cuantas === 1
                  ? "Hay 1 solicitud por responder"
                  : `Hay ${porResponder.cuantas}${porResponder.hayMas ? " o más" : ""} solicitudes por responder`
              }
              cuerpo={
                porResponder.cuantas === 1
                  ? "Si haces pública la comunidad, esa solicitud se cancela. Quien la envió podrá entrar por su cuenta con «Únete»."
                  : "Si haces pública la comunidad, esas solicitudes se cancelan. Quienes las enviaron podrán entrar por su cuenta con «Únete»."
              }
              confirmar="Hacer pública"
              cancelar="Responder antes"
              pendiente={cambiandoVis}
              onConfirmar={() => void cambiarVisibilidad()}
            />
          </Seccion>

          <Seccion
            titulo="Centro de la comunidad"
            texto="Es una zona aproximada, no una dirección."
          >
            {centro ? (
              <div className="flex items-center gap-3 rounded-2xl bg-[color:var(--card-2)] px-4 py-3 shadow-[inset_0_0_0_1px_var(--border)]">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--brand-tint)] text-brand-texto">
                  <MapPin className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-[color:var(--fg)]">
                    {centro.lat.toFixed(2)}, {centro.lng.toFixed(2)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMoverAbierto(true)}
                  className="inline-flex h-9 shrink-0 items-center rounded-full bg-[color:var(--fg)] px-4 text-[13px] font-semibold text-[color:var(--bg)]"
                >
                  Mover
                </button>
              </div>
            ) : (
              <p className="rounded-2xl bg-[color:var(--card-2)] px-4 py-3 text-xs text-[color:var(--fg-muted)] shadow-[inset_0_0_0_1px_var(--border)]">
                No se pudo leer el centro ahora mismo.
              </p>
            )}
            {centro && (
              <MoverCentroSheet
                open={moverAbierto}
                onClose={() => setMoverAbierto(false)}
                communityId={detalle.id}
                centro={centro}
                onMovido={setCentro}
              />
            )}
          </Seccion>

          <Seccion titulo="Moderadores" texto="Nombra a personas de confianza. Solo tú puedes nombrar o quitar.">
            <ModeradoresPanel
              communityId={detalle.id}
              padron={padron}
              topeModeradores={topeModeradores}
              error={miembros.error}
            />
          </Seccion>

          {verPasar && (
            <Seccion titulo="Pasar la comunidad" texto="Si ya no puedes con ella, déjasela a otro miembro.">
              <PasarComunidad
                communityId={detalle.id}
                miUserId={miUserId}
                padron={padron}
                onQuitar={() => setVerPasar(false)}
              />
            </Seccion>
          )}

          <Seccion titulo="Eliminar comunidad" texto="Solo tú puedes hacerlo, porque administras la comunidad.">
            <EliminarComunidad communityId={detalle.id} nombre={detalle.nombre} />
          </Seccion>
        </>
      )}

      {!esOwner && !privada && (
        <p className="text-sm text-[color:var(--fg-muted)]">
          Esta comunidad es pública: entra quien quiera y no hay solicitudes que revisar.
        </p>
      )}
    </div>
  );
}
