"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Loader2, MapPin, Plus } from "lucide-react";
import { reportarError } from "@/lib/observability/reportar";
import {
  EVENTO_DESCRIPCION_MAX,
  EVENTO_DIRECCION_MAX,
  EVENTO_LUGAR_MAX,
  EVENTO_TITULO_MAX,
} from "@vicino/shared";
import LocationPicker, { type LocationSelection } from "@/components/map/location-picker";
import { BottomSheet } from "@/components/product/bottom-sheet";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { esAccionDeOtraVersion } from "@/lib/accion-de-otra-version";
import { MENSAJE_OTRA_VERSION } from "@/lib/sin-lanzar";
import { createClient } from "@/lib/supabase/client";
import { MENSAJE_GENERICO } from "@/lib/comunidades/errores";
import { borrarImagenesComunidad } from "@/lib/comunidades/media";
import {
  direccionDelBuscador,
  direccionTrasMoverElPunto,
  recordarPunto,
  SIN_PUNTO,
  valoresIniciales,
  type PuntoDelMapa,
  type UltimoPunto,
  type ValoresEvento,
} from "@/lib/comunidades/eventos/formulario-evento";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { EventoFotoCampo, type VistaFotoEvento } from "./evento-foto-campo";
import {
  guardarEvento,
  limpiarFotoAnterior,
  subirFotoEvento,
  TAGS_FORMULARIO_EVENTO,
  validarEvento,
  type EnvioEvento,
  type ResultadoEvento,
} from "./guardar-evento";

interface EventoFormSheetProps {
  communityId: string;
  /** El evento a editar; sin el, el formulario crea uno nuevo. */
  evento?: EventoConFoto | null;
  open: boolean;
  onClose: () => void;
  /** Despues de guardar, o si no se pudo confirmar que se guardo: para volver a pedir la lista. */
  onGuardado?: () => void;
}

type Fase = "libre" | "subiendo" | "guardando";

interface FotoNueva {
  file: File;
  /** object URL de la vista previa; se revoca al cambiarla y al cerrar. */
  url: string;
}

const AVISO_LUGAR = "El lugar debe ser público: quien vea el evento verá el punto exacto.";
const NO_SE_SABE_SI_SE_GUARDO =
  "No se pudo confirmar si se guardó. Revisa la lista de eventos antes de volver a intentarlo.";

const CLASE_ETIQUETA = "text-xs font-semibold text-[color:var(--fg-muted)]";
const CLASE_AYUDA = "text-xs text-[color:var(--fg-dim)]";
const CLASE_CAMPO =
  "h-10 w-full min-w-0 rounded-xl bg-[color:var(--card-2)] px-3 text-sm text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] outline-none placeholder:text-[color:var(--fg-dim)] focus:shadow-[inset_0_0_0_1px_var(--brand-hi)] disabled:opacity-60";
const CLASE_ENLACE =
  "inline-flex items-center gap-1 text-xs font-semibold text-[color:var(--brand-hi)] hover:underline";

function textoYaVan(asistentes: number): string {
  return asistentes === 1
    ? "Ya va 1 persona: el cupo no puede ser menor."
    : `Ya van ${asistentes} personas: el cupo no puede ser menor.`;
}

interface CampoTextoProps {
  id: string;
  etiqueta: string;
  valor: string;
  onCambio: (valor: string) => void;
  maxLength?: number;
  placeholder?: string;
  inputMode?: "numeric";
  children?: ReactNode;
}

function CampoTexto({ id, etiqueta, valor, onCambio, maxLength, placeholder, inputMode, children }: CampoTextoProps) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className={CLASE_ETIQUETA}>
        {etiqueta}
      </label>
      <input
        id={id}
        value={valor}
        onChange={(e) => onCambio(e.target.value)}
        maxLength={maxLength}
        placeholder={placeholder}
        inputMode={inputMode}
        className={CLASE_CAMPO}
      />
      {children}
    </div>
  );
}

interface CamposFechaHoraProps {
  leyenda: "Inicio" | "Fin";
  fecha: string;
  hora: string;
  onFecha: (fecha: string) => void;
  onHora: (hora: string) => void;
  children?: ReactNode;
}

/** Fecha y hora de Puebla tal cual las escribe la persona ("YYYY-MM-DD", "HH:MM"). */
function CamposFechaHora({ leyenda, fecha, hora, onFecha, onHora, children }: CamposFechaHoraProps) {
  const de = leyenda === "Inicio" ? "inicio" : "fin";
  return (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className={CLASE_ETIQUETA}>{leyenda}</legend>
      <div className="grid grid-cols-[minmax(0,1fr)_7.5rem] gap-2">
        <input
          type="date"
          aria-label={`Fecha de ${de}`}
          value={fecha}
          onChange={(e) => onFecha(e.target.value)}
          className={CLASE_CAMPO}
        />
        <input
          type="time"
          aria-label={`Hora de ${de}`}
          value={hora}
          // Sin segundos: la hora viaja como "HH:MM".
          onChange={(e) => onHora(e.target.value.slice(0, 5))}
          className={CLASE_CAMPO}
        />
      </div>
      {children}
    </fieldset>
  );
}

/**
 * Crear o editar un evento, en una hoja. Al editar manda cada campo con su
 * valor actual (editar_evento_comunidad reemplaza todo) y las horas que no se
 * tocaron con la cadena original de la base.
 */
export function EventoFormSheet({ communityId, evento, open, onClose, onGuardado }: EventoFormSheetProps) {
  const [ocupado, setOcupado] = useState(false);
  // Cada apertura empieza de cero: la hoja sigue montada 220 ms despues de
  // cerrarse, y reabrirla en ese lapso conservaria lo escrito antes.
  const [apertura, setApertura] = useState(0);
  const [abiertaAntes, setAbiertaAntes] = useState(open);
  if (open !== abiertaAntes) {
    setAbiertaAntes(open);
    if (open) setApertura((n) => n + 1);
  }

  // Mientras sube o guarda, la hoja no se cierra: cerrarla no detiene la
  // peticion, y reabrirla invitaria a crear el mismo evento dos veces.
  const cerrar = useCallback(() => {
    if (!ocupado) onClose();
  }, [ocupado, onClose]);

  return (
    <BottomSheet
      open={open}
      onClose={cerrar}
      title={evento ? "Editar evento" : "Crear evento"}
      className="md:mx-auto md:max-w-lg"
    >
      <FormularioEvento
        key={apertura}
        communityId={communityId}
        evento={evento ?? null}
        onOcupado={setOcupado}
        onGuardado={() => onGuardado?.()}
        onCerrar={onClose}
      />
    </BottomSheet>
  );
}

interface FormularioEventoProps {
  communityId: string;
  evento: EventoConFoto | null;
  onOcupado: (ocupado: boolean) => void;
  onGuardado: () => void;
  onCerrar: () => void;
}

function FormularioEvento({ communityId, evento, onOcupado, onGuardado, onCerrar }: FormularioEventoProps) {
  const id = useId();
  // La fila con que se abrio, fija mientras el formulario vive: de ella salen
  // las horas originales que vuelven sin tocar y la foto que se conserva.
  const [original] = useState(evento);
  const [inicial] = useState(() => valoresIniciales(evento ?? undefined));
  const [valores, setValores] = useState<ValoresEvento>(inicial);
  const [fotoNueva, setFotoNueva] = useState<FotoNueva | null>(null);
  const [sinFotoActual, setSinFotoActual] = useState(false);
  const [fase, setFase] = useState<Fase>("libre");
  // Lo que paso al guardar: se queda hasta el siguiente intento.
  const [error, setError] = useState<string | null>(null);
  // Al ultimo intento le falto algo: el aviso sigue a lo que falte ahora, y se quita al corregirlo.
  const [porCorregir, setPorCorregir] = useState(false);
  const enviandoRef = useRef(false);
  // El ultimo punto que mando el mapa. El guardado con el evento no cuenta, y su
  // direccion vale como escrita a mano: no se sabe quien la puso, y el
  // formulario no la borra solo.
  const ultimoPuntoRef = useRef<UltimoPunto>(SIN_PUNTO);

  const ocupado = fase !== "libre";
  const urlNueva = fotoNueva?.url ?? null;
  const rutaActual = original?.foto_path ? original.foto_path : null;
  // La ruta que el evento conserva si no se elige otra foto.
  const fotoQueQueda = sinFotoActual ? null : rutaActual;
  const vistaFoto: VistaFotoEvento = urlNueva
    ? { tipo: "nueva", url: urlNueva }
    : fotoQueQueda
      ? { tipo: "actual", url: original?.foto_url ?? null }
      : { tipo: "ninguna" };
  const asistentes = original && Number.isFinite(original.asistentes_count) ? original.asistentes_count : 0;
  const revision = porCorregir ? validarEvento(valores, original, fotoQueQueda, communityId) : null;
  const aviso = revision && !revision.ok ? revision.error : error;

  // Cada object URL retiene el archivo en memoria hasta que se revoca.
  useEffect(() => {
    if (!urlNueva) return;
    return () => URL.revokeObjectURL(urlNueva);
  }, [urlNueva]);

  function cambiar<K extends keyof ValoresEvento>(campo: K, valor: ValoresEvento[K]) {
    setValores((v) => ({ ...v, [campo]: valor }));
  }

  function escribirDireccion(texto: string) {
    ultimoPuntoRef.current = { ...ultimoPuntoRef.current, escritaDespues: true };
    cambiar("lugarDireccion", texto);
  }

  // Estable: LocationPicker la guarda en los callbacks del mapa.
  const alCambiarLugar = useCallback((sel: LocationSelection | null) => {
    // La ref se lee y se cambia aqui, no dentro de setValores: React puede
    // correr esa funcion dos veces.
    const antes = ultimoPuntoRef.current;
    // "Quitar ubicacion" quita el punto, tambien de lo recordado; la direccion
    // se queda.
    if (!sel) {
      ultimoPuntoRef.current = { ...antes, lat: null, lng: null };
      setValores((v) => ({ ...v, lat: null, lng: null }));
      return;
    }
    // Mientras el mapa busca la direccion de un punto manda una etiqueta
    // generica, y si la encuentra vuelve a llamar con el mismo punto.
    const punto: PuntoDelMapa = { lat: sel.lat, lng: sel.lng, direccion: direccionDelBuscador(sel.address) };
    ultimoPuntoRef.current = recordarPunto(antes, punto);
    setValores((v) => ({
      ...v,
      lat: sel.lat,
      lng: sel.lng,
      lugarDireccion: direccionTrasMoverElPunto(v.lugarDireccion, antes, punto),
    }));
  }, []);

  async function enviar(envio: EnvioEvento): Promise<void> {
    const supabase = createClient();
    let rutaNueva: string | null = null;
    let userId: string | null = null;
    if (fotoNueva) {
      setFase("subiendo");
      const subida = await subirFotoEvento(supabase, communityId, fotoNueva.file);
      if (!subida.ok) {
        setError(subida.error);
        return;
      }
      rutaNueva = subida.ruta;
      userId = subida.userId;
    }

    setFase("guardando");
    const fotoPath = rutaNueva ?? fotoQueQueda;
    let r: ResultadoEvento;
    try {
      r = await guardarEvento(envio, fotoPath);
    } catch (error) {
      if (!esAccionDeOtraVersion(error)) {
        // La peticion pudo llegar y guardarse: la foto subida no se borra
        // (quiza ya la usa el evento) y la lista se vuelve a pedir.
        setError(NO_SE_SABE_SI_SE_GUARDO);
        onGuardado();
        return;
      }
      // El servidor ya no tiene esa accion: no se guardo nada.
      r = { ok: false, error: MENSAJE_OTRA_VERSION };
    }
    if (!r.ok) {
      // Rechazo seguro: la foto recien subida no la usa nadie.
      if (rutaNueva) void borrarImagenesComunidad(supabase, [rutaNueva]);
      setError(r.error);
      return;
    }

    if (rutaActual && rutaActual !== fotoPath) void limpiarFotoAnterior(supabase, communityId, rutaActual, userId);
    if (!original) toast.success("Evento creado");
    else toast.success(r.avisoCambio ? "Cambios guardados. Avisamos a quienes marcaron Asistiré." : "Cambios guardados");
    onGuardado();
    onCerrar();
  }

  async function guardar() {
    // Cerrojo en una ref: dos toques en el mismo lote de React leerian el
    // mismo `fase` y serian dos eventos.
    if (enviandoRef.current) return;
    enviandoRef.current = true;
    setError(null);
    try {
      const validado = validarEvento(valores, original, fotoQueQueda, communityId);
      setPorCorregir(!validado.ok);
      if (!validado.ok) return;
      onOcupado(true);
      await enviar(validado.envio);
    } catch (fallo) {
      reportarError(fallo, { tags: TAGS_FORMULARIO_EVENTO });
      setError(MENSAJE_GENERICO);
    } finally {
      setFase("libre");
      onOcupado(false);
      enviandoRef.current = false;
    }
  }

  const textoBoton =
    fase === "subiendo"
      ? "Subiendo foto…"
      : fase === "guardando"
        ? "Guardando…"
        : original
          ? "Guardar cambios"
          : "Crear evento";

  return (
    <div className="space-y-5">
      {/* Sin <form>: Enter en el buscador de lugares lo enviaria. */}
      <fieldset disabled={ocupado} className="min-w-0 space-y-5">
        <CampoTexto
          id={`${id}-titulo`}
          etiqueta="Título"
          valor={valores.titulo}
          onCambio={(v) => cambiar("titulo", v)}
          maxLength={EVENTO_TITULO_MAX}
          placeholder="Ej. Limpieza del parque"
        />

        <div className="space-y-1.5">
          <label htmlFor={`${id}-descripcion`} className={CLASE_ETIQUETA}>
            Descripción (opcional)
          </label>
          <textarea
            id={`${id}-descripcion`}
            value={valores.descripcion}
            onChange={(e) => cambiar("descripcion", e.target.value)}
            maxLength={EVENTO_DESCRIPCION_MAX}
            rows={3}
            placeholder="Qué van a hacer y qué conviene llevar"
            className={`${CLASE_CAMPO} h-auto resize-none py-2`}
          />
          <p className={`${CLASE_AYUDA} text-right`}>
            {valores.descripcion.length}/{EVENTO_DESCRIPCION_MAX}
          </p>
        </div>

        <div className="space-y-3">
          <CamposFechaHora
            leyenda="Inicio"
            fecha={valores.fechaInicio}
            hora={valores.horaInicio}
            onFecha={(v) => cambiar("fechaInicio", v)}
            onHora={(v) => cambiar("horaInicio", v)}
          />
          {valores.conFin ? (
            <CamposFechaHora
              leyenda="Fin"
              fecha={valores.fechaFin}
              hora={valores.horaFin}
              onFecha={(v) => cambiar("fechaFin", v)}
              onHora={(v) => cambiar("horaFin", v)}
            >
              <button type="button" onClick={() => cambiar("conFin", false)} className={CLASE_ENLACE}>
                Quitar hora de fin
              </button>
            </CamposFechaHora>
          ) : (
            <button
              type="button"
              onClick={() => setValores((v) => ({ ...v, conFin: true, fechaFin: v.fechaFin || v.fechaInicio }))}
              className={CLASE_ENLACE}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Agregar hora de fin
            </button>
          )}
          <p className={CLASE_AYUDA}>
            Hora de Puebla. Sin hora de fin, el evento se da por terminado 4 horas después del inicio.
          </p>
        </div>

        <div className="space-y-3">
          <p className={CLASE_ETIQUETA}>Lugar</p>
          <p className="flex items-start gap-2 rounded-xl bg-[color:var(--warning)]/10 px-3 py-2.5 text-xs font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--warning)]">
            <MapPin className="mt-px h-4 w-4 shrink-0 text-[color:var(--warning)]" aria-hidden="true" />
            {AVISO_LUGAR}
          </p>
          <LocationPicker
            onChange={alCambiarLugar}
            placeholder="Busca el lugar del evento"
            allowGeolocation
            showRadiusControl={false}
            showRadiusPreview={false}
            initialLat={inicial.lat ?? undefined}
            initialLng={inicial.lng ?? undefined}
          />
          <CampoTexto
            id={`${id}-lugar`}
            etiqueta="Nombre del lugar"
            valor={valores.lugarNombre}
            onCambio={(v) => cambiar("lugarNombre", v)}
            maxLength={EVENTO_LUGAR_MAX}
            placeholder="Ej. Parque Juárez, junto a la fuente"
          />
          <CampoTexto
            id={`${id}-direccion`}
            etiqueta="Dirección (opcional)"
            valor={valores.lugarDireccion}
            onCambio={escribirDireccion}
            maxLength={EVENTO_DIRECCION_MAX}
            placeholder="Se llena al elegir el lugar en el buscador"
          />
        </div>

        <EventoFotoCampo
          vista={vistaFoto}
          deshabilitado={ocupado}
          onElegir={(file) => setFotoNueva({ file, url: URL.createObjectURL(file) })}
          onQuitar={() => {
            setFotoNueva(null);
            setSinFotoActual(true);
          }}
        />

        <CampoTexto
          id={`${id}-cupo`}
          etiqueta="Cupo (opcional)"
          valor={valores.cupo}
          onCambio={(v) => cambiar("cupo", v.replace(/\D/g, "").slice(0, 6))}
          placeholder="Sin cupo"
          inputMode="numeric"
        >
          {asistentes > 0 && <p className={CLASE_AYUDA}>{textoYaVan(asistentes)}</p>}
        </CampoTexto>
      </fieldset>

      <div className="space-y-2">
        {aviso && (
          <p role="alert" className="text-xs text-[color:var(--danger,#dc2626)]">
            {aviso}
          </p>
        )}
        {aviso && <BotonActualizar mensaje={aviso} />}
        <button
          type="button"
          onClick={() => void guardar()}
          disabled={ocupado}
          className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full bg-[color:var(--fg)] px-4 text-[13px] font-semibold text-[color:var(--bg)] transition-opacity disabled:opacity-40"
        >
          {ocupado && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {textoBoton}
        </button>
        <p className={CLASE_AYUDA}>
          {original
            ? "Si cambias la fecha, la hora o el lugar, avisaremos a quienes marcaron Asistiré."
            : "Al crearlo, avisaremos a los miembros de la comunidad."}
        </p>
      </div>
    </div>
  );
}
