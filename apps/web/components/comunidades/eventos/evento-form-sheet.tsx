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
import {
  borradorPorOfrecer,
  huellaDelEvento,
  mismosValores,
  recordarBorradorEvento,
  type BorradorEvento,
  type DondeBorrador,
} from "@/lib/comunidades/borrador-evento";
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
  /** Mi id: lo que queda a medio escribir es de esta cuenta. */
  miUserId: string;
  /** El evento a editar; sin el, el formulario crea uno nuevo. */
  evento?: EventoConFoto | null;
  open: boolean;
  onClose: () => void;
  /** Despues de guardar, si no se pudo confirmar que se guardo o si alguien mas lo cambio: para volver a pedir la lista. */
  onGuardado?: () => void;
}

type Fase = "libre" | "subiendo" | "guardando";

interface FotoNueva {
  file: File;
  /** object URL de la vista previa; se revoca al cambiarla y al cerrar. */
  url: string;
}

interface FotoSubida {
  file: File;
  ruta: string;
  userId: string;
}

/** Lo escrito sobre un evento que cambio, para volver a ponerlo si se pide. */
interface LoEscrito extends BorradorEvento {
  /** La foto elegida. En el borrador no cabe; sin recargar la pagina no hay que elegirla otra vez. */
  foto?: File;
}

/** El formulario empieza otra vez, con el evento como lo dejo alguien mas. */
interface Recarga {
  evento: EventoConFoto;
  /** null si no se habia cambiado nada. */
  escrito: LoEscrito | null;
}

const AVISO_LUGAR = "El lugar debe ser público: quien vea el evento verá el punto exacto.";
const NO_SE_SABE_SI_SE_GUARDO =
  "No se pudo confirmar si se guardó. Revisa la lista de eventos antes de volver a intentarlo.";

const RECUPERADO = "Recuperamos lo que estabas escribiendo.";
const EVENTO_CAMBIO = "Este evento cambió después de que empezaste a editarlo. Abajo está como quedó.";
const REEMPLAZA_LO_NUEVO = "Si lo guardas, reemplaza los cambios más recientes del evento.";
const FOTO_PERDIDA = "La foto no se recupera: elígela de nuevo.";

const CLASE_ETIQUETA = "text-xs font-semibold text-[color:var(--fg-muted)]";
const CLASE_AYUDA = "text-xs text-[color:var(--fg-dim)]";
const CLASE_CAMPO =
  "h-10 w-full min-w-0 rounded-xl bg-[color:var(--card-2)] px-3 text-sm text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] outline-none placeholder:text-[color:var(--fg-dim)] focus:shadow-[inset_0_0_0_1px_var(--brand-hi)] disabled:opacity-60";
const CLASE_NOTA =
  "space-y-2 rounded-xl bg-[color:var(--card-2)] px-3 py-2.5 text-sm text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)]";
const CLASE_ENLACE =
  "inline-flex items-center gap-1 text-xs font-semibold text-brand-texto hover:underline";
const CLASE_PRINCIPAL =
  "inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full bg-[color:var(--fg)] px-4 text-[13px] font-semibold text-[color:var(--bg)] transition-opacity disabled:opacity-40";
const CLASE_SECUNDARIO =
  "inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full bg-[color:var(--card-2)] px-4 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-opacity disabled:opacity-50";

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
 * tocaron con la cadena original de la base. Lo escrito sobrevive a que la
 * pagina se recargue (borrador-evento.ts); guardar o cerrar la hoja lo borra,
 * salvo que no se sepa si se guardo. Si alguien mas cambio el evento mientras
 * tanto no se guarda nada: se elige entre ver los cambios o guardar lo propio.
 */
export function EventoFormSheet({ communityId, miUserId, evento, open, onClose, onGuardado }: EventoFormSheetProps) {
  const [ocupado, setOcupado] = useState(false);
  // Cada apertura empieza de cero: la hoja sigue montada 220 ms despues de
  // cerrarse, y reabrirla en ese lapso conservaria lo escrito antes.
  const [apertura, setApertura] = useState(0);
  // Ver los cambios de alguien mas es empezar de cero con el evento como quedo.
  const [recarga, setRecarga] = useState<Recarga | null>(null);
  const [abiertaAntes, setAbiertaAntes] = useState(open);
  function empezar(con: Recarga | null) {
    setRecarga(con);
    setApertura((n) => n + 1);
  }
  if (open !== abiertaAntes) {
    setAbiertaAntes(open);
    if (open) empezar(null);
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
        miUserId={miUserId}
        evento={recarga?.evento ?? evento ?? null}
        recarga={recarga}
        abierto={open}
        onOcupado={setOcupado}
        onGuardado={() => onGuardado?.()}
        onRecargar={empezar}
        onCerrar={onClose}
      />
    </BottomSheet>
  );
}

interface FormularioEventoProps {
  communityId: string;
  miUserId: string;
  evento: EventoConFoto | null;
  /** Si se llego aqui por ver los cambios de alguien mas: `evento` es el de `recarga`. */
  recarga: Recarga | null;
  /** false mientras la hoja baja: ya se cerro, y no queda nada pendiente. */
  abierto: boolean;
  onOcupado: (ocupado: boolean) => void;
  onGuardado: () => void;
  onRecargar: (recarga: Recarga) => void;
  onCerrar: () => void;
}

function FormularioEvento({
  communityId,
  miUserId,
  evento,
  recarga,
  abierto,
  onOcupado,
  onGuardado,
  onRecargar,
  onCerrar,
}: FormularioEventoProps) {
  const id = useId();
  // La fila con que se abrio, fija mientras el formulario vive: con ella se
  // sabe que se ha cambiado aqui.
  const [original] = useState(evento);
  const [inicial] = useState(() => valoresIniciales(evento ?? undefined));
  const [donde] = useState<DondeBorrador>({ communityId, userId: miUserId, eventId: evento?.id ?? null });
  // Se lee al pintar: la hoja solo se monta en el navegador, y el mapa toma su
  // punto al montarse.
  const [borrador] = useState(() => (recarga ? null : borradorPorOfrecer(donde, evento)));
  const recuperado = borrador?.alDia ? borrador : null;
  // El evento cambio mientras tanto: se ofrece, y no se pone solo.
  const [porElegir, setPorElegir] = useState<LoEscrito | null>(
    recarga?.escrito ?? (borrador && !borrador.alDia ? borrador : null),
  );
  // Como estaba el evento cuando se escribio lo que se eligio poner encima: el
  // borrador la conserva, y si se recarga sin guardar se vuelve a avisar.
  const [baseVieja, setBaseVieja] = useState<string | null>(null);
  const [valores, setValores] = useState<ValoresEvento>(recuperado?.valores ?? inicial);
  const [mapa, setMapa] = useState({ vez: 0, lat: valores.lat, lng: valores.lng });
  const [fotoNueva, setFotoNueva] = useState<FotoNueva | null>(null);
  const [faltaFoto, setFaltaFoto] = useState(recuperado?.conFoto ?? false);
  const [sinFotoActual, setSinFotoActual] = useState(recuperado?.sinFoto ?? false);
  const [enDuda, setEnDuda] = useState(recuperado?.enDuda ?? false);
  const [fase, setFase] = useState<Fase>("libre");
  // Lo que paso al guardar: se queda hasta el siguiente intento.
  const [error, setError] = useState<string | null>(null);
  // Al ultimo intento le falto algo: el aviso sigue a lo que falte ahora, y se quita al corregirlo.
  const [porCorregir, setPorCorregir] = useState(false);
  // Al guardar resulto que alguien mas lo cambio: como esta ahora, y como se dice.
  const [cambio, setCambio] = useState<{ evento: EventoConFoto; motivo: string } | null>(null);
  const enviandoRef = useRef(false);
  // La foto que subio un guardado que se corto: quiza el evento ya la tiene.
  const subidaRef = useRef<FotoSubida | null>(null);
  const arribaRef = useRef<HTMLDivElement>(null);
  // El ultimo punto que mando el mapa. El guardado con el evento no cuenta, y su
  // direccion vale como escrita a mano: no se sabe quien la puso, y el
  // formulario no la borra solo.
  const ultimoPuntoRef = useRef<UltimoPunto>(SIN_PUNTO);

  const ocupado = fase !== "libre";
  const urlNueva = fotoNueva?.url ?? null;
  // Lo ultimo que se sabe del evento, que es contra lo que se guarda: de aqui
  // salen las horas que vuelven sin tocar y la foto que se conserva.
  const actual = cambio?.evento ?? original;
  const rutaActual = actual?.foto_path ? actual.foto_path : null;
  // La ruta que el evento conserva si no se elige otra foto.
  const fotoQueQueda = sinFotoActual ? null : rutaActual;
  const vistaFoto: VistaFotoEvento = urlNueva
    ? { tipo: "nueva", url: urlNueva }
    : fotoQueQueda
      ? { tipo: "actual", url: actual?.foto_url ?? null }
      : { tipo: "ninguna" };
  const asistentes = actual && Number.isFinite(actual.asistentes_count) ? actual.asistentes_count : 0;
  const revision = porCorregir ? validarEvento(valores, actual, fotoQueQueda, communityId) : null;
  const aviso = revision && !revision.ok ? revision.error : error;

  // Cada object URL retiene el archivo en memoria hasta que se revoca.
  useEffect(() => {
    if (!urlNueva) return;
    return () => URL.revokeObjectURL(urlNueva);
  }, [urlNueva]);

  const conFoto = fotoNueva !== null || faltaFoto;
  const sinFoto = sinFotoActual && rutaActual !== null;
  const hayCambios = conFoto || sinFoto || !mismosValores(valores, inicial);
  const eligiendo = porElegir !== null;
  // El aviso del corte manda a revisar la lista, y para verla hay que cerrar la
  // hoja: esa vez lo escrito se queda, y se ofrece al volver a abrirla.
  const cortado = error === NO_SE_SABE_SI_SE_GUARDO;

  useEffect(() => {
    // Mientras se ofrece lo de antes, lo que se escriba no lo pisa.
    if (abierto && eligiendo) return;
    if ((abierto || cortado) && hayCambios) {
      const base = baseVieja ?? huellaDelEvento(original);
      recordarBorradorEvento(donde, { valores, sinFoto, conFoto, enDuda, base });
    } else {
      recordarBorradorEvento(donde, null);
    }
  }, [abierto, baseVieja, conFoto, cortado, donde, eligiendo, enDuda, hayCambios, original, sinFoto, valores]);

  // Lo nuevo se lee desde arriba; el boton que se toco estaba abajo y ya no esta.
  useEffect(() => {
    if (!recarga) return;
    arribaRef.current?.scrollIntoView({ block: "start" });
    arribaRef.current?.focus({ preventScroll: true });
  }, [recarga]);

  function verLosCambios() {
    if (!cambio) return;
    const base = baseVieja ?? huellaDelEvento(original);
    const escrito = hayCambios ? { valores, sinFoto, conFoto, enDuda, base, foto: fotoNueva?.file } : null;
    onRecargar({ evento: cambio.evento, escrito });
  }

  function elegirFoto(file: File) {
    setFotoNueva({ file, url: URL.createObjectURL(file) });
    setFaltaFoto(false);
  }

  /** Lo escrito antes de que el evento cambiara, puesto a proposito. */
  function usarLoEscrito() {
    if (!porElegir) return;
    ultimoPuntoRef.current = SIN_PUNTO;
    setValores(porElegir.valores);
    setMapa((m) => ({ vez: m.vez + 1, lat: porElegir.valores.lat, lng: porElegir.valores.lng }));
    setSinFotoActual(porElegir.sinFoto);
    // Si ya se eligio otra, esa se queda.
    if (fotoNueva === null) {
      if (porElegir.foto) elegirFoto(porElegir.foto);
      else setFaltaFoto(porElegir.conFoto);
    }
    setBaseVieja(porElegir.base);
    setPorElegir(null);
  }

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
    let foto = fotoNueva && subidaRef.current?.file === fotoNueva.file ? subidaRef.current : null;
    if (fotoNueva && !foto) {
      setFase("subiendo");
      const subida = await subirFotoEvento(supabase, communityId, fotoNueva.file);
      if (!subida.ok) {
        setError(subida.error);
        return;
      }
      foto = { file: fotoNueva.file, ruta: subida.ruta, userId: subida.userId };
    }

    setFase("guardando");
    const fotoPath = foto?.ruta ?? fotoQueQueda;
    let r: ResultadoEvento;
    // Desde aqui, si la pagina se va, no se sabe si se guardo.
    setEnDuda(true);
    // Guardar lo que esta en la pantalla es haberlo elegido.
    setPorElegir(null);
    try {
      r = await guardarEvento(envio, fotoPath);
    } catch (error) {
      if (!esAccionDeOtraVersion(error)) {
        // La peticion pudo llegar y guardarse: la foto subida no se borra
        // (quiza ya la usa el evento) y la lista se vuelve a pedir. Volver a
        // intentarlo manda la misma foto, y si ya se guardo no parece un cambio
        // de alguien mas. Al crear no: serian dos eventos con el mismo archivo.
        if (original) subidaRef.current = foto;
        setError(NO_SE_SABE_SI_SE_GUARDO);
        onGuardado();
        return;
      }
      // El servidor ya no tiene esa accion: no se guardo nada.
      r = { ok: false, error: MENSAJE_OTRA_VERSION };
    }
    if (!r.ok) {
      // Rechazo seguro: la foto recien subida no la usa nadie.
      if (foto && foto !== subidaRef.current) void borrarImagenesComunidad(supabase, [foto.ruta]);
      // Vuelve a lo de antes: este no, pero un intento anterior pudo guardarse.
      setEnDuda(enDuda);
      if (!r.comoQuedo) {
        setError(r.error);
        return;
      }
      setCambio({ evento: r.comoQuedo, motivo: r.error });
      onGuardado();
      return;
    }

    // Tambien aqui: si ya se salio de la pantalla, el efecto no corre.
    recordarBorradorEvento(donde, null);
    if (rutaActual && rutaActual !== fotoPath) {
      void limpiarFotoAnterior(supabase, communityId, rutaActual, foto?.userId ?? null);
    }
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
      const validado = validarEvento(valores, actual, fotoQueQueda, communityId);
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
        : cambio
          ? "Guardar lo mío de todos modos"
          : original
            ? "Guardar cambios"
            : "Crear evento";

  // Mientras se guarda, o si el error de abajo ya lo dice, la nota no lo repite.
  const comoQuedo =
    ocupado || cortado
      ? ""
      : enDuda && !original
        ? NO_SE_SABE_SI_SE_GUARDO
        : "Falta guardarlo.";
  const recuperacion = recuperado
    ? `${RECUPERADO} ${comoQuedo}`
    : baseVieja !== null
      ? `${RECUPERADO} ${REEMPLAZA_LO_NUEVO}`
      : null;

  return (
    <div ref={arribaRef} tabIndex={recarga ? -1 : undefined} className="space-y-5 outline-none">
      {recuperacion && (
        <div role="status" className={CLASE_NOTA}>
          <p>{recuperacion}</p>
          {faltaFoto && <p className="font-semibold">{FOTO_PERDIDA}</p>}
        </div>
      )}
      {porElegir && (
        <div role="status" className={CLASE_NOTA}>
          <p>{EVENTO_CAMBIO}</p>
          <button
            type="button"
            onClick={usarLoEscrito}
            disabled={ocupado}
            className="min-h-11 w-full rounded-full bg-[color:var(--card)] px-4 text-sm font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] disabled:opacity-50"
          >
            Usar lo que yo escribí
          </button>
        </div>
      )}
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
            key={mapa.vez}
            onChange={alCambiarLugar}
            placeholder="Busca el lugar del evento"
            allowGeolocation
            showRadiusControl={false}
            showRadiusPreview={false}
            initialLat={mapa.lat ?? undefined}
            initialLng={mapa.lng ?? undefined}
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
          onElegir={elegirFoto}
          onQuitar={() => {
            setFotoNueva(null);
            setFaltaFoto(false);
            // Si el evento no tenia, no hay nada que quitarle: la que le ponga alguien mas se queda.
            setSinFotoActual(rutaActual !== null);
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
        {cambio && !ocupado && (
          <p role="alert" className="text-xs text-[color:var(--danger,#dc2626)]">
            {cambio.motivo}
          </p>
        )}
        {aviso && (
          <p role="alert" className="text-xs text-[color:var(--danger,#dc2626)]">
            {aviso}
          </p>
        )}
        {aviso && <BotonActualizar mensaje={aviso} />}
        {/* Primero, y con el foco: es la que no quita nada. */}
        {cambio && (
          <button
            type="button"
            autoFocus
            onClick={verLosCambios}
            disabled={ocupado}
            className={`${CLASE_PRINCIPAL} min-h-11`}
          >
            Ver los cambios
          </button>
        )}
        <button
          type="button"
          onClick={() => void guardar()}
          disabled={ocupado}
          className={cambio ? CLASE_SECUNDARIO : CLASE_PRINCIPAL}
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
