"use client";

import { CACHE_INMUTABLE } from "@/lib/storage/cache";
import { startTransition, useState, useRef, useId, useSyncExternalStore, useEffect } from "react";
import {
  PRECISION_POR_DEFECTO_AL_CREAR,
  textoTamanoAproximado,
  type DecimalesRejilla,
  type PrecisionUbicacion,
} from "@/lib/geo/ubicacion-publica";
import { mismoPunto, type AccionUbicacion } from "@/lib/geo/escritura-ubicacion";
import dynamic from "next/dynamic";
import Image from "next/image";
import { bajarPestana } from "@/components/home/pestana-diferida";
import { buscarCategorias, CATEGORIES, DELIVERY_OPTIONS, ordenarCategoriasPorTitulo, textoDeEntrega, updateProductSchema } from "@vicino/shared";

const bajarMapa = bajarPestana(() => import("@/components/map/delivery-map").then((m) => m.default), {
  aviso: "No pudimos cargar el mapa. Revisa tu conexión e intenta de nuevo.",
  action: "publicar",
});
const DeliveryMap = dynamic(bajarMapa, { ssr: false });
const bajarRecortador = bajarPestana(() => import("@/components/product/product-media-cropper").then((m) => m.ProductMediaCropper), {
  aviso: "No pudimos cargar el editor de fotos. Revisa tu conexión e intenta de nuevo.",
  action: "publicar",
});
const ProductMediaCropper = dynamic(bajarRecortador, { ssr: false });
import { createProduct, updateProductFull } from "./actions";
import { citasAlDejarDeDarlas, citasFueraDelHorario, type CitasPorVenir } from "./citas-que-quedan";
import { DiasQueAtiende } from "./dias-que-atiende";
import type { DiasDeAtencion } from "@/lib/citas/dias-de-atencion";
import { idSesionParaPublicacion } from "@/components/metricas/interacciones-sesion-capture";
import { createClient } from "@/lib/supabase/client";
import { hapticMedium } from "@/lib/haptics";
import { Loader2, Store, PackageOpen, CheckCircle2, ImagePlus, X, Search, ChevronDown, Star, Play } from "lucide-react";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  resolverDestinoRetornoVender,
  obtenerOrigenVender,
  limpiarOrigenVender,
  esEntradaDirectaVender,
} from "@/lib/navigation/retorno-vender";
import { cn } from "@/lib/utils";
import "@/lib/respaldo-de-inert";
import { esAccionDeOtraVersion } from "@/lib/accion-de-otra-version";
import { esNavegacionDeNext } from "@/lib/next-navigation-error";
import { useRespaldo } from "./use-respaldo";
import { conInmuebles, esRentaOInmueble, IconoDeRenta, opcionDeRenta, sinInmuebles, TEXTOS_DE_RENTA } from "./renta-o-inmueble";
import { campoDeUnidad, unidadAlAbrir } from "./por-que-se-cobra";
import { generateVideoThumbnail } from "@/lib/video-thumbnail";
import { prepareProductImage } from "@/lib/media/prepare-product-image";
import { prepareProductVideo } from "@/lib/media/prepare-product-video";
import { readStoredMedia } from "@/lib/media/read-stored-media";
import { MAX_PRODUCT_MEDIA, IMAGE_OUTPUT_MAX_BYTES, VIDEO_MAX_SECONDS, VIDEO_OUTPUT_MAX_BYTES } from "@/lib/media/product-media-policy";
import { conTope, esTope } from "@/lib/auth/con-tope";
import { irAEntrar, seCerroLaSesion } from "@/lib/auth/sesion-cerrada";
import { useSalirSinGuardar } from "@/hooks/use-salir-sin-guardar";
import { Button } from "@/components/ui/button";
import { ConfirmacionCuenta } from "@/components/cuentas/confirmacion-cuenta";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { reportarError } from "@/lib/observability/reportar";
import { traducirError } from "@/lib/errores/traducir";
import { toast } from "sonner";
import type { CropResult } from "@/components/product/product-media-cropper";

import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  rectSortingStrategy,
  useSortable
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

type Mode = "create" | "edit";
const subscribeHydration = () => () => {};

export interface CategorySelection {
  slug: string;
  is_primary: boolean;
}

export interface ProductInitialValues {
  id: string;
  titulo: string;
  descripcion: string;
  precio: number | null;
  modo_precio?: string | null;
  /** null: no tiene. Sin ella, no se pudo saber. */
  unidad_precio?: string | null;
  tipo: "producto" | "servicio";
  // MP#08 #5c-2: editar page lee el pivote y envia el array de 1..3 categorias
  // con la primary marcada. Para productos pre-5c-1 sin filas en el pivote
  // (caso borde improbable post-29ccefe), editar/page.tsx hace fallback a
  // [{slug: product.categoria, is_primary: true}] desde el TEXT.
  categories: CategorySelection[];
  ubicacion?: string | null;
  /** Coordenadas guardadas, para hidratar el mapa al editar. */
  ubicacion_lat?: number | null;
  ubicacion_lng?: number | null;
  /** Modo guardado (GEO-PUB-EXACT). Las publicaciones anteriores son aproximadas. */
  ubicacion_precision?: PrecisionUbicacion;
  tipo_entrega: string;
  estado?: string | null;
  color?: string | null;
  precio_negociable: boolean;
  allow_appointments: boolean;
  appointment_start_time?: string | null;
  appointment_end_time?: string | null;
  appointment_duration_minutes?: number | null;
  /** Los días que atiende; null son todos. Sin valor, no se pudieron leer. */
  appointment_days?: DiasDeAtencion;
  imagen_principal?: string | null;
  galeria_imagenes: string[];
  /** Cómo estaba la publicación al abrir el formulario (versionDePublicacion). */
  version?: string;
}

export interface UbicacionAnterior { lat: number; lng: number; etiqueta: string }

interface ProductFormProps {
  userId: string;
  mode?: Mode;
  initialValues?: ProductInitialValues;
  sellerInactive?: boolean;
  /** Decimales de la rejilla aproximada que decide el servidor (VICINO_MAPA_RPC). */
  decimalesAproximada?: DecimalesRejilla;
  /** La de su última publicación: se propone al publicar otra. */
  ubicacionAnterior?: UbicacionAnterior;
  /** Al editar, las citas por venir; null si no se pudieron leer. */
  citasPorVenir?: CitasPorVenir;
}

/**
 * El interruptor del formulario: el mismo boton role=switch, las mismas clases
 * y los mismos estados que ya usaban "Permitir agendar citas" y "Precio
 * negociable", ahora en un solo sitio y con nombre accesible (antes el lector
 * de pantalla decia solo "interruptor, activado") y anillo de foco visible.
 */
function InterruptorFormulario({ activo, onCambio, etiquetaId, descripcionId, disabled = false }: {
  activo: boolean;
  onCambio: () => void;
  etiquetaId: string;
  descripcionId?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={activo}
      aria-labelledby={etiquetaId}
      aria-describedby={descripcionId}
      disabled={disabled}
      onClick={onCambio}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent p-0 transition-colors duration-200 ease-in-out focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--brand-tint-strong)] disabled:cursor-not-allowed disabled:opacity-40 ${
        activo
          ? "bg-[color:var(--brand)]"
          : "bg-neutral-300 dark:bg-neutral-700"
      }`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-md transform transition duration-200 ease-in-out ${
          activo ? "translate-x-5" : "translate-x-0"
        }`}
      />
    </button>
  );
}

const VIDEO_EXT_RE = /\.(mp4|webm|mov)$/i;
function isVideoUrl(url: string): boolean {
  return VIDEO_EXT_RE.test(url.split("?")[0] ?? "");
}

/** Postgres devuelve `time` como "HH:MM:SS"; el select usa "HH:MM". */
function toHHMM(t: string | null | undefined, fallback: string): string {
  if (!t) return fallback;
  return t.slice(0, 5);
}

/** "01:30" -> "la 1:30 a.m.", con la hora como se lee en los selectores. */
function laHora(hhmm: string): string {
  const h = Number(hhmm.slice(0, 2));
  const h12 = h % 12 || 12;
  return `${h12 === 1 ? "la" : "las"} ${h12}:${hhmm.slice(3)} ${h >= 12 ? "p.m." : "a.m."}`;
}

type ExistingMedia = { id: string; kind: "existing"; url: string; isVideo: boolean };
type PendingMedia = { id: string; kind: "pending"; file: File; preview: string; isVideo: boolean; coverPreview?: string; };
type MediaItem = ExistingMedia | PendingMedia;

// Holgados para el archivo más pesado que se admite en una red lenta. Nada de esto se cancela: solo se deja de esperar.
const TOPE_FOTO_MS = 90_000;
const TOPE_VIDEO_MS = 240_000;
const TOPE_GUARDAR_MS = 60_000;
const TOPE_LIMPIEZA_MS = 10_000;

/** Fotos y videos se cuentan aparte, y solo los que faltan por subir. */
function avisoDeSubida(item: PendingMedia, porSubir: PendingMedia[]): string {
  const nombre = item.isVideo ? "video" : "foto";
  const iguales = porSubir.filter((otro) => otro.isVideo === item.isVideo);
  return iguales.length > 1 ? `Subiendo ${nombre} ${iguales.indexOf(item) + 1} de ${iguales.length}` : `Subiendo ${nombre}`;
}

/** Item queued for cropping before being added to media[] */
type CropQueueItem = { file: File; src: string; isVideo: boolean };

function SortableMediaItem({
  item,
  index,
  onRemove,
}: {
  item: MediaItem;
  index: number;
  onRemove: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 10 : 1,
  };

  const previewSrc = item.kind === "pending" ? item.preview : item.url;
  const hasCoverPreview = item.kind === "pending" && item.coverPreview;

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={cn(
        "relative w-20 h-20 rounded-xl overflow-hidden border group select-none touch-none bg-background",
        isDragging ? "border-primary/50 shadow-lg scale-105" : "border-border/50",
      )}
    >
      {item.isVideo && !hasCoverPreview ? (
        <video src={previewSrc} className="w-full h-full object-cover pointer-events-none" />
      ) : (
        <Image src={hasCoverPreview ? item.coverPreview! : previewSrc} alt={`Preview ${index + 1}`} fill className="object-cover pointer-events-none" />
      )}
      <button
        type="button"
        onPointerDown={(e) => {
          // Evita que el drag and drop se inicie al presionar el botón de eliminar
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        // Con teclado, Enter y Espacio son de este botón: en la miniatura empiezan a moverla.
        onKeyDown={(e) => e.stopPropagation()}
        aria-label={item.isVideo ? "Quitar video" : "Quitar foto"}
        // No se le agranda la zona de toque: la miniatura mide 80 px y taparía el centro, de donde se arrastra la foto.
        className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 flex items-center justify-center opacity-100 transition-opacity z-20 hover:bg-black/80 shadow-sm backdrop-blur-md cursor-pointer"
      >
        <X className="w-3.5 h-3.5 text-white" />
      </button>
      {index === 0 && (
        <span className="absolute bottom-1 left-1 rounded bg-[color:var(--brand)] px-1.5 py-0.5 text-[9px] font-medium text-white z-10 pointer-events-none">
          Portada
        </span>
      )}
      {item.isVideo && (
        <div className="absolute bottom-1 right-1 rounded-sm bg-black/60 p-0.5 pointer-events-none z-10 backdrop-blur-md">
          <Play className="w-3 h-3 text-white fill-white" />
        </div>
      )}
    </div>
  );
}

const OTROS_PRODUCTOS = CATEGORIES.find((c) => c.slug === "otros")!;
const OTROS_SERVICIOS = CATEGORIES.find((c) => c.slug === "otros-servicios")!;
const OTROS_SERVICIOS_VISIBLE = !OTROS_SERVICIOS.hidden_in_form;

// El schema exige exactamente una primaria. Cuando desaparece la que lo era
// —al quitarla a mano o al descartarla por cambio de tipo— hay que promover
// otra. Recibe la lista YA filtrada; con lista vacia no hay nada que
// promover y el usuario tendra que elegir.
function ensureOnePrimary(list: CategorySelection[]): CategorySelection[] {
  if (list.length === 0) return list;
  const found = list.findIndex((c) => c.is_primary);
  const primaryIdx = found === -1 ? 0 : found;
  return list.map((c, i) =>
    c.is_primary === (i === primaryIdx) ? c : { ...c, is_primary: i === primaryIdx },
  );
}

// Al cambiar el tipo de publicacion, las categorias del tipo contrario dejan
// de tener sentido. Se descartan esas y se conservan las compatibles: perder
// selecciones validas por un toggle es peor que el bug. Un slug sin meta en
// CATEGORIES tambien cae — el zod del servidor lo rechazaria igual y en los
// chips ni se pinta, asi que arrastrarlo solo produce un error invisible.
function filterCategoriesByTipo(
  list: CategorySelection[],
  tipo: "producto" | "servicio",
): CategorySelection[] {
  return ensureOnePrimary(
    list.filter((sel) => {
      const meta = CATEGORIES.find((c) => c.slug === sel.slug);
      return !!meta && (meta.type === tipo || (meta.type === "otro" && (tipo === "producto" || !OTROS_SERVICIOS_VISIBLE || meta.slug !== "otros")));
    }),
  );
}

/** Lo que falta o no pasa, y el id de su sitio en el formulario. */
type Rechazo = { aviso: string; campo: string };
const SITIO_DEL_CAMPO: Record<string, string> = {
  titulo: "titulo", descripcion: "descripcion", categories: "categorias", ubicacion: "aviso-ubicacion", color: "color",
};

/**
 * Lo que la accion rechazaria por lo escrito en los campos, con su mismo esquema y su mismo
 * aviso. Se revisa antes de subir las fotos: si no, el aviso llega despues de subirlas, se
 * quitan del almacen y el siguiente intento las sube otra vez.
 *
 * Lee cada campo como lo lee la accion en ese modo, y ninguno mas. Al editar, la accion no
 * mira un titulo vacio ni cruza el tipo con las categorias: aqui tampoco, para no frenar
 * un guardado que el servidor si acepta. Un campo que no viene en el envio no se revisa.
 */
function rechazoDeLosCampos(formData: FormData, mode: Mode): Rechazo | null {
  const texto = (nombre: string) => {
    const valor = formData.get(nombre);
    return typeof valor === "string" ? valor : undefined;
  };
  const alCrear = mode === "create";
  const campos: Record<string, unknown> = {};

  const titulo = texto("titulo");
  if (titulo !== undefined && (alCrear || titulo)) campos.titulo = titulo;
  campos.descripcion = texto("descripcion");
  if (alCrear) campos.tipo = texto("tipo");

  const categorias = texto("categories");
  if (categorias !== undefined && (alCrear || categorias)) {
    try {
      campos.categories = categorias ? JSON.parse(categorias) : [];
    } catch {
      campos.categories = [];
    }
  }

  const ubicacion = texto("ubicacion");
  if (ubicacion) campos.ubicacion = ubicacion;
  const color = texto("color");
  if (color !== undefined) campos.color = color.trim() === "" ? null : color;

  const revision = updateProductSchema.safeParse(campos);
  if (revision.success) return null;
  const [primero] = revision.error.issues;
  return { aviso: primero?.message ?? "Datos inválidos", campo: SITIO_DEL_CAMPO[String(primero?.path[0])] ?? "titulo" };
}

/** El servidor es de una version nueva y ya no conoce la accion de este formulario: repetir el envio no sirve. */
const OTRA_VERSION = {
  crear: "VICINO se actualizó mientras llenabas el formulario y ya no se puede enviar. Copia lo que escribiste, actualiza la página y vuelve a llenarlo.",
  crearConDuda:
    "VICINO se actualizó y este formulario ya no se puede enviar. Copia lo que escribiste, actualiza la página y revisa en tu perfil si ya salió antes de volver a llenarlo.",
  editar: "VICINO se actualizó mientras editabas y estos cambios ya no se pueden guardar. Copia lo que escribiste, actualiza la página y vuelve a hacerlos.",
} as const;

/** Para quien ya salió del formulario y no ve su aviso. */
const NO_QUEDO_IGUAL = {
  create: "Tu publicación no salió. Entra a «Vender» para intentarlo otra vez.",
  edit: "Tus cambios no se guardaron. Vuelve a editar tu publicación para hacerlos otra vez.",
  aMedias: "Tu publicación se guardó, pero faltó algo. Vuelve a editarla para revisarla.",
  conDuda: "No sabemos si tu publicación se guardó. Búscala en tu perfil.",
} as const;

const SE_PIERDEN_LOS_CAMBIOS = "Se perderán los cambios que hiciste en esta publicación.";

/** Sin sesión el almacén no recibe las fotos, y volver a tocar el botón no sirve. */
const SESION_CERRADA = {
  create: "Tu sesión se cerró. Entra otra vez para publicar. Lo que escribiste se queda guardado; las fotos y la ubicación se vuelven a poner.",
  edit: "Tu sesión se cerró. Entra otra vez para guardar y vuelve a hacer estos cambios.",
} as const;

const AVISO_DEL_RESPALDO = {
  buscando: "Un momento: vemos si lo último que mandaste se publicó.",
  publicada: "Lo último que mandaste sí se publicó. Aquí puedes hacer otra publicación.",
  repuesto: "Recuperamos lo que habías escrito. Vuelve a poner las fotos y la ubicación.",
  "con duda": "Recuperamos lo que habías escrito, pero no pudimos ver si ya se publicó. Revisa tus publicaciones: si ya está, toca «Empezar de nuevo». Si no, vuelve a poner las fotos y la ubicación.",
} as const;

/** Publicada: la accion redirige a su ficha. A /login tambien redirige, y ahi no se guardo nada. */
function yaSePublico(redireccion: unknown): boolean {
  const { digest } = redireccion as { digest?: unknown };
  return typeof digest === "string" && digest.includes("from=publication");
}

export function ProductForm({ userId, mode = "create", initialValues, sellerInactive = false, decimalesAproximada = 2, ubicacionAnterior, citasPorVenir }: ProductFormProps) {
  const navigationId = useId();
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const submittingRef = useRef(false);
  // Se cumple cuando la persona sale del formulario.
  const salidaRef = useRef<AbortController | null>(null);
  const enCaminoRef = useRef<Promise<unknown> | null>(null);
  /** Con qué se compara al guardar, para no escribir encima de otro cambio. null: ya no se compara. */
  const versionRef = useRef(initialValues?.version ?? null);
  const idPublicacionRef = useRef<string | null>(null);
  const [error, setError] = useState("");
  const [avisoDeCambio, setAvisoDeCambio] = useState("");
  // Un objeto nuevo en cada toque: el mismo rechazo vuelve a llevar a su campo.
  const [rechazo, setRechazo] = useState<Rechazo | null>(null);
  const [loading, setLoading] = useState(false);
  const [progreso, setProgreso] = useState("");
  const [preguntaSinFoto, setPreguntaSinFoto] = useState(false);
  const sinFotoRespondidaRef = useRef(false);
  const [tipoSeleccionado, setTipoSeleccionado] = useState<"producto" | "servicio">(
    initialValues?.tipo ?? "producto",
  );
  // MP#08 #5c-2: state multi-select (max 3, exactly 1 primary). El validator
  // del servidor enforza la regla via zod; aqui mantenemos las invariantes
  // como UX (bloqueo de submit + ocultar opciones invalidas del dropdown).
  const [categories, setCategories] = useState<CategorySelection[]>(
    // Las que ya no existen no se pintan ni se pueden quitar, y la accion las rechaza.
    () => ensureOnePrimary((initialValues?.categories ?? []).filter(({ slug }) => CATEGORIES.some((c) => c.slug === slug))),
  );
  const [estado, setEstado] = useState<string>(initialValues?.estado ?? "");
  const [color, setColor] = useState<string>(initialValues?.color ?? "");
  // null: nadie la ha elegido y sale la que toca a esa opcion.
  const [entrega, setEntrega] = useState<string | null>(null);
  const [categorySearch, setCategorySearch] = useState("");
  const [categoryOpen, setCategoryOpen] = useState(false);
  const tituloRef = useRef(initialValues?.titulo ?? "");
  const [tituloParaCategorias, setTituloParaCategorias] = useState(initialValues?.titulo ?? "");
  function leerTituloActual(): string {
    const campoTitulo = formRef.current?.elements.namedItem("titulo") as { value?: unknown } | null | undefined;
    if (campoTitulo && typeof campoTitulo.value === "string") {
      tituloRef.current = campoTitulo.value;
    }
    return tituloRef.current;
  }
  // lat/lng nacen de lo guardado cuando se edita. Antes arrancaban en 0,0
   // siempre, y por eso el mapa salia en blanco al editar.
  const [locationCleared, setLocationCleared] = useState(false);
  const [locationData, setLocationData] = useState({
    lat: initialValues?.ubicacion_lat ?? 0,
    lng: initialValues?.ubicacion_lng ?? 0,
    address: initialValues?.ubicacion ?? "",
  });
  // Los anuncios nuevos empiezan en aproximada. Al editar, se conserva el
  // punto exacto autorizado mientras el vendedor mantenga esa ubicación.
  const precisionGuardada: PrecisionUbicacion = initialValues?.ubicacion_precision ?? "aproximada";
  const [precision, setPrecision] = useState<PrecisionUbicacion>(
    mode === "edit" ? precisionGuardada : PRECISION_POR_DEFECTO_AL_CREAR,
  );
  // Solo una accion del vendedor sobre el mapa o el modo la enciende: abrir la
  // edicion y guardar el precio o las fotos deja la ubicacion como estaba.
  const [ubicacionTocada, setUbicacionTocada] = useState(false);
  // Cuántas veces puso la anterior: el mapa solo lee su punto inicial al montarse.
  const [vecesAnterior, setVecesAnterior] = useState(0);
  const avisoUbicacionRef = useRef<HTMLParagraphElement>(null);
  const [precioNegociable, setPrecioNegociable] = useState(initialValues?.precio_negociable ?? false);
  const [modoPrecio, setModoPrecio] = useState(initialValues?.modo_precio ?? "precio");
  const [unidad, setUnidad] = useState(unidadAlAbrir(initialValues?.unidad_precio, mode === "edit"));
  const [allowAppointments, setAllowAppointments] = useState(initialValues?.allow_appointments ?? false);
  const horarioGuardado = {
    empieza: toHHMM(initialValues?.appointment_start_time, "09:00"),
    termina: toHHMM(initialValues?.appointment_end_time, "18:00"),
  };
  const [apptStart, setApptStart] = useState(horarioGuardado.empieza);
  const [apptEnd, setApptEnd] = useState(horarioGuardado.termina);
  const fueraDelHorario = citasFueraDelHorario(
    citasPorVenir, { empieza: apptStart, termina: apptEnd }, apptStart !== horarioGuardado.empieza || apptEnd !== horarioGuardado.termina,
  );
  // Solo si las daba al abrir: es lo que está por cambiar.
  const sinDarCitas = initialValues?.allow_appointments && !allowAppointments ? citasAlDejarDeDarlas(citasPorVenir) : null;
  const [apptDuration, setApptDuration] = useState(
    initialValues?.appointment_duration_minutes != null
      ? String(initialValues.appointment_duration_minutes)
      : "60",
  );
  // Al editar, undefined mientras no se toquen: una pestaña abierta desde hace rato no pisa los de ahora.
  const [diasElegidos, setDiasElegidos] = useState<DiasDeAtencion | undefined>(mode === "edit" ? undefined : null);
  const [media, setMedia] = useState<MediaItem[]>(
    (initialValues?.galeria_imagenes ?? []).map((url) => ({
      id: url,
      kind: "existing" as const,
      url,
      isVideo: isVideoUrl(url),
    })),
  );
  const [mediaLimitExceeded, setMediaLimitExceeded] = useState(false);
  const availableMediaSlots = Math.max(0, MAX_PRODUCT_MEDIA - media.length);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const preparationRef = useRef<AbortController | null>(null);
  const objectUrlsRef = useRef(new Set<string>());
  const uploadPathsRef = useRef(new Map<File, string>());
  const uploadedRef = useRef(new Map<File, string>());
  /** Por ruta: subidas que vencieron su tope y siguen vivas. Se cumplen solo si terminan bien. */
  const subidasTardiasRef = useRef(new Map<string, Promise<{ error: null }>>());
  const newPathsRef = useRef(new Set<string>());
  const uncertainSavePathsRef = useRef(new Set<string>());
  // Un envio sin respuesta pudo quedar guardado, y el tipo no cambia despues de publicar.
  const [respuestaPerdida, setRespuestaPerdida] = useState(false);
  // La accion contesto que la publicacion ya quedo y que falta algo para terminarla.
  const [yaSalio, setYaSalio] = useState(false);
  // Se vuelve a mandar una que ya se habia mandado, y aqui faltan las fotos y otras cosas de aquel envio.
  const recuperadaRef = useRef(false);
  const respaldo = useRespaldo({
    formRef, userId, activo: mode === "create", categories, tipo: tipoSeleccionado, modoPrecio, unidad: unidad || null,
    detalles: {
      estado, color, negociable: precioNegociable, entrega, citas: allowAppointments,
      empiezan: apptStart, terminan: apptEnd, duran: apptDuration, dias: diasElegidos ?? null,
    },
    poner: (guardado, conDuda) => {
      // Sin tipo guardado lo dicen las categorias: las de un servicio se descartarian.
      const deServicio = guardado.categories.some(({ slug }) => CATEGORIES.find((c) => c.slug === slug)?.type === "servicio");
      const tipo = guardado.tipo ?? (deServicio ? "servicio" : "producto");
      const conReservacion = tipo === "servicio" && guardado.modoPrecio === "reservacion";
      setTipoSeleccionado(tipo);
      setCategories(filterCategoriesByTipo(guardado.categories, tipo).slice(0, 3));
      setModoPrecio(guardado.modoPrecio === "reservacion" && !conReservacion ? "precio" : guardado.modoPrecio ?? "precio");
      setUnidad(guardado.unidad ?? "");
      setEstado(guardado.detalles.estado);
      setColor(guardado.detalles.color);
      setPrecioNegociable(guardado.detalles.negociable);
      setEntrega(guardado.detalles.entrega);
      setAllowAppointments(guardado.detalles.citas);
      setApptStart(guardado.detalles.empiezan);
      setApptEnd(guardado.detalles.terminan);
      setApptDuration(guardado.detalles.duran);
      setDiasElegidos(guardado.detalles.dias);
      idPublicacionRef.current = guardado.enDuda;
      recuperadaRef.current = guardado.enDuda !== null;
      setRespuestaPerdida(conDuda);
      setYaSalio(false);
      setTituloParaCategorias(leerTituloActual());
    },
  });
  useEffect(() => {
    const campo = rechazo && formRef.current?.querySelector<HTMLElement>(`#${rechazo.campo}`);
    if (!campo) return;
    campo.scrollIntoView({ block: "center", behavior: "instant" });
    campo.focus({ preventScroll: true });
  }, [rechazo]);
  useEffect(() => {
    const salida = salidaRef.current = new AbortController();
    return () => salida.abort();
  }, []);
  useEffect(() => () => {
    preparationRef.current?.abort();
    objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
    objectUrlsRef.current.clear();
  }, []);
  function previewUrl(blob: Blob) {
    const url = URL.createObjectURL(blob);
    objectUrlsRef.current.add(url);
    return url;
  }
  function releasePreview(url: string) {
    URL.revokeObjectURL(url);
    objectUrlsRef.current.delete(url);
  }

  // In-flight thumbnail generations, keyed by source File. The upload path
  // awaits the matching promise before deciding whether to upload a thumb,
  // so a fast submit during background generation no longer silently drops
  // the thumbnail. Resolved promises also stay cached so this is a no-op
  // wait when the work has already finished.
  const pendingThumbsRef = useRef<Map<File, Promise<Blob | null>>>(new Map());

  // Crop queue — files waiting to pass through the cropper modal
  const [cropQueue, setCropQueue] = useState<CropQueueItem[]>([]);
  const [cropIndex, setCropIndex] = useState(0);
  const cropperOpen = cropQueue.length > 0 && cropIndex < cropQueue.length;
  const currentCropItem = cropperOpen ? cropQueue[cropIndex]! : null;

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  function handleDragEnd(event: DragEndEvent) {
    // Mientras se envia, la galeria que sale es la del momento de tocar el boton.
    if (submittingRef.current) return;
    const { active, over } = event;

    if (over && active.id !== over.id) {
      setMedia((items) => {
        const oldIndex = items.findIndex((i) => i.id === active.id);
        const newIndex = items.findIndex((i) => i.id === over.id);
        return arrayMove(items, oldIndex, newIndex);
      });
    }
  }

  function openMediaPicker() {
    if (availableMediaSlots === 0) {
      setMediaLimitExceeded(true);
      return;
    }
    fileInputRef.current?.click();
  }

  async function handleImageSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0 || preparationRef.current || cropperOpen || submittingRef.current) return;
    setMediaLimitExceeded(files.length > availableMediaSlots);
    if (availableMediaSlots === 0) return;

    const controller = new AbortController();
    preparationRef.current = controller;
    const queueItems: CropQueueItem[] = [];
    let lastPrepError = "";
    try {
      for (const original of files.slice(0, availableMediaSlots)) {
        setPreparing(`Preparando ${original.name}`);
        try {
          const isVid = original.type.startsWith("video/") || /\.(mp4|mov|webm)$/i.test(original.name);
          const file = isVid ? await prepareProductVideo(original, {
            signal: controller.signal,
            onProgress: progress => setPreparing(`Preparando ${original.name}: ${Math.round(progress * 100)}%`),
          }) : original;
          const preview = isVid ? file : await prepareProductImage(file, { signal: controller.signal });
          if (controller.signal.aborted) break;
          queueItems.push({ file, src: previewUrl(preview), isVideo: isVid });
        } catch (error) {
          if (controller.signal.aborted) break;
          lastPrepError = `${original.name}: ${traducirError(error, "No pudimos preparar el archivo.")}`;
          toast.error(lastPrepError, { duration: 5000 });
        }
      }
      if (controller.signal.aborted) queueItems.forEach(item => releasePreview(item.src));
      else {
        setError(queueItems.length === 0 && lastPrepError ? lastPrepError : "");
        setCropQueue(queueItems);
        setCropIndex(0);
      }
    } finally {
      if (!controller.signal.aborted) setPreparing(null);
      preparationRef.current = null;
    }
  }

  /** Called when the user confirms crop on one item in the queue */
  function handleCropResult(result: CropResult) {
    if (result.type === "image") {
      const preview = previewUrl(result.blob);
      // El discriminante sale del propio object URL, que ya lleva un uuid
      // dentro, en vez de Date.now(). Da lo mismo para la unicidad y ademas
      // quita la llamada impura que el compilador de React marcaba aqui: esta
      // funcion vive en el cuerpo del componente y el compilador no puede
      // demostrar que solo se llama desde un manejador de eventos.
      // Del nombre solo se lee la extension (el split(".").pop() de mas abajo).
      const file = new File([result.blob], `cropped-${preview.slice(-12)}.jpg`, { type: "image/jpeg" });
      setMedia((prev) => [...prev, { id: preview, kind: "pending", file, preview, isVideo: false }]);
    } else {
      // Video: keep the original file, store crop area for thumbnail generation
      const preview = previewUrl(result.file);
      const coverPreview = result.portada ? previewUrl(result.portada) : undefined;
      setMedia((prev) => [
        ...prev,
        {
          id: preview,
          kind: "pending",
          file: result.file,
          preview,
          coverPreview,
          isVideo: true,
        },
      ]);
      // Si el vendedor encuadro la portada en el modal, esa es la buena: ya
      // viene recortada 1:1. El generateVideoThumbnail solo queda de respaldo
      // para el camino que no pasa por el encuadre.
      const thumbPromise: Promise<Blob | null> = result.portada
        ? Promise.resolve(result.portada)
        : generateVideoThumbnail(result.file, result.segundoPortada).catch((err) => {
            console.warn("video thumbnail generation failed", result.file.name, err);
            return null;
          });
      pendingThumbsRef.current.set(result.file, thumbPromise);
    }
    advanceCropQueue();
  }

  /**
   * Descartar el archivo actual sin anadirlo a media[]. Es la salida del
   * recortador para imagen, ahora que el recorte 1:1 es obligatorio.
   */
  function handleCropCancel() {
    advanceCropQueue();
  }

  function advanceCropQueue() {
    const current = cropQueue[cropIndex];
    if (current) releasePreview(current.src);
    const nextIndex = cropIndex + 1;
    if (nextIndex >= cropQueue.length) {
      // Queue exhausted — clean up
      setCropQueue([]);
      setCropIndex(0);
    } else {
      setCropIndex(nextIndex);
    }
  }

  function removeMedia(index: number) {
    // Quitarla ahora la borraria de la pantalla y saldria publicada igual.
    if (submittingRef.current) return;
    setMediaLimitExceeded(false);
    setMedia((prev) => {
      const item = prev[index];
      if (item && item.kind === "pending") {
        releasePreview(item.preview);
        if (item.coverPreview) releasePreview(item.coverPreview);
        pendingThumbsRef.current.delete(item.file);
      }
      // Existing items: the actual Storage cleanup happens server-side AFTER
      // the UPDATE confirms (see updateProductFull). Removing from state here
      // only marks the URL for diff calculation.
      return prev.filter((_, i) => i !== index);
    });
  }

  // Only paths created by this form are eligible for cleanup. Existing gallery URLs never enter this set.
  async function cleanupNewUploads() {
    const paths = [...newPathsRef.current].filter(path => !uncertainSavePathsRef.current.has(path));
    if (!paths.length) return;
    let confirmada = false;
    try {
      const { error } = await conTope(createClient().storage.from("product-media").remove(paths), TOPE_LIMPIEZA_MS);
      if (error) console.warn("Could not clean new media uploads", error.message);
      else confirmada = true;
    } catch (error) { console.warn("Could not clean new media uploads", error); }
    if (confirmada) paths.forEach(path => newPathsRef.current.delete(path));
    paths.forEach(path => subidasTardiasRef.current.delete(path));
    for (const [file, path] of [...uploadPathsRef.current]) {
      if (!paths.includes(path)) continue;
      uploadedRef.current.delete(file);
      // Un borrado sin confirmar puede llegar tarde: el siguiente intento sube a otra ruta,
      // para que no se lleve la foto ya publicada.
      if (!confirmada) uploadPathsRef.current.delete(file);
    }
  }

  /** Sin portada también se publica: un fallo aquí no detiene el envío. */
  async function subirPortada(video: File) {
    const path = uploadPathsRef.current.get(video);
    if (!path) return;
    const thumbPath = path.replace(/\.[^.]+$/, "_thumb.jpg");
    if (newPathsRef.current.has(thumbPath)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const thumb = await Promise.race([
        pendingThumbsRef.current.get(video) ?? Promise.resolve(null),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 8000); }),
      ]);
      if (thumb) {
        const bucket = createClient().storage.from("product-media");
        const { error: thumbError } = await conTope(bucket.upload(thumbPath, thumb, { contentType: "image/jpeg", cacheControl: CACHE_INMUTABLE }));
        if (!thumbError) newPathsRef.current.add(thumbPath);
        else console.warn("Video thumbnail upload failed", thumbError.message);
      }
    } catch (error) {
      reportarError(error, { tags: { action: "productForm", step: "video_thumbnail" }, level: "warning" });
    } finally { clearTimeout(timer); }
  }

  async function uploadMediaAndBuildGallery(): Promise<string[]> {
    setUploading(true);
    const bucket = createClient().storage.from("product-media");
    const finalUrls: string[] = [];
    const porSubir = media.filter((item): item is PendingMedia => item.kind === "pending" && !uploadedRef.current.has(item.file));
    let vencioUnaSubida = false;
    try {
      // Sequential upload bounds memory/network pressure and lets cleanup wait for every completed write.
      for (const item of media) {
        if (item.kind === "existing") { finalUrls.push(item.url); continue; }
        const cached = uploadedRef.current.get(item.file);
        if (cached) {
          // Si terminó después del tope, su portada quedó pendiente.
          if (item.isVideo) await subirPortada(item.file);
          finalUrls.push(cached);
          continue;
        }
        const limit = item.isVideo ? VIDEO_OUTPUT_MAX_BYTES : IMAGE_OUTPUT_MAX_BYTES;
        if (item.file.size > limit) throw new Error("El archivo preparado supera el límite de publicación. Vuelve a seleccionarlo.");
        let path = uploadPathsRef.current.get(item.file);
        if (!path) {
          const extension = item.isVideo ? (item.file.type === "video/webm" ? "webm" : item.file.type === "video/quicktime" ? "mov" : "mp4") : "jpg";
          path = `${userId}/${crypto.randomUUID()}.${extension}`;
          uploadPathsRef.current.set(item.file, path);
        }
        setProgreso(avisoDeSubida(item, porSubir));
        const tope = item.isVideo ? TOPE_VIDEO_MS : TOPE_FOTO_MS;
        const { data } = bucket.getPublicUrl(path);
        const anotar = () => {
          // Tras «Empezar de nuevo» ya no es de esta publicacion.
          if (uploadPathsRef.current.get(item.file) !== path) return;
          newPathsRef.current.add(path);
          uploadedRef.current.set(item.file, data.publicUrl);
        };
        // Storage deliberately grants no UPDATE. Recover a lost response by
        // comparing bytes at this File's UUID; never overwrite an existing object.
        const subida = bucket.upload(path, item.file, { cacheControl: CACHE_INMUTABLE, contentType: item.file.type });
        const tardia = subidasTardiasRef.current.get(path);
        const { error: uploadError } = await conTope(tardia ? Promise.race([subida, tardia]) : subida, tope).catch((err: unknown) => {
          if (!esTope(err)) throw err;
          vencioUnaSubida = true;
          // La petición no se puede cancelar. Si termina bien después, el reintento no la sube otra vez.
          const termina = new Promise<{ error: null }>((bien) => {
            void subida.then(({ error }) => { if (!error) { anotar(); bien({ error: null }); } }, () => {});
          });
          subidasTardiasRef.current.set(path, tardia ? Promise.race([tardia, termina]) : termina);
          throw new Error(`${item.isVideo ? "Un video" : "Una foto"} tardó demasiado en subir. Revisa tu conexión y vuelve a tocar «${mode === "edit" ? "Guardar" : "Publicar"}»: lo que escribiste y tus fotos siguen aquí.`);
        });
        if (uploadError) {
          const duplicate = uploadError.statusCode === "409" || uploadError.statusCode === "400" && /already exists/i.test(uploadError.message);
          if (!duplicate) throw new Error("No pudimos subir uno de los archivos. Inténtalo de nuevo.");
          const stored = await readStoredMedia(data.publicUrl, limit, fetch, tope).catch((err: unknown) => {
            // Ya está en el almacén y no se pudo comparar: es la red, no el archivo.
            vencioUnaSubida = true;
            throw err;
          });
          const [expected, actual] = await Promise.all([
            crypto.subtle.digest("SHA-256", await item.file.arrayBuffer()),
            crypto.subtle.digest("SHA-256", await stored.arrayBuffer()),
          ]);
          if (stored.size !== item.file.size || !new Uint8Array(expected).every((value, index) => value === new Uint8Array(actual)[index])) {
            throw new Error("El archivo guardado no coincide. Vuelve a seleccionar la foto o video.");
          }
        }
        anotar();
        finalUrls.push(data.publicUrl);
        if (item.isVideo) await subirPortada(item.file);
      }
      return finalUrls;
    } catch (error) {
      setProgreso("");
      // Con una subida lenta, lo que ya llegó se queda: el reintento sigue desde ahí.
      if (!vencioUnaSubida) await cleanupNewUploads();
      throw error;
    } finally { setUploading(false); }
  }

  const hayPunto = !(locationData.lat === 0 && locationData.lng === 0);
  const puntoActual = { lat: locationData.lat, lng: locationData.lng };
  const puntoGuardado = initialValues?.ubicacion_lat != null && initialValues?.ubicacion_lng != null
    ? { lat: initialValues.ubicacion_lat, lng: initialValues.ubicacion_lng }
    : null;
  const esPuntoGuardado = mismoPunto(puntoActual, puntoGuardado);
  const puedeConservarExacta = mode === "edit" && precisionGuardada === "exacta" && esPuntoGuardado;
  const huboCambioDeUbicacion = !esPuntoGuardado || precision !== precisionGuardada
    || (precision === "aproximada" && locationData.address !== (initialValues?.ubicacion ?? ""));
  const accionUbicacion: AccionUbicacion =
    mode !== "edit" ? "fijar" : locationCleared ? "quitar" : ubicacionTocada && huboCambioDeUbicacion ? "fijar" : "conservar";
  function cambiarPrecision() {
    setPrecision((actual) => (actual === "exacta" ? "aproximada" : "exacta"));
    if (hayPunto) setUbicacionTocada(true);
  }

  function rechazar(motivo: Rechazo) {
    setError(motivo.aviso);
    setRechazo({ ...motivo });
    setLoading(false);
  }

  function validarAntesDeEnviar(): Rechazo | null {
    if (mode === "create" && locationData.lat === 0 && locationData.lng === 0) {
      return { aviso: "Selecciona una ubicación en el mapa para tu publicación", campo: "aviso-ubicacion" };
    }
    // MP#08 #5c-2: validacion cliente del array de categorias. El zod del
    // servidor enforza la misma regla; este check ahorra un round-trip y
    // muestra el error en linea sin tocar la red.
    if (categories.length === 0) {
      return { aviso: "Selecciona al menos una categoría", campo: "categorias" };
    }
    if (categories.filter((c) => c.is_primary).length !== 1) {
      return { aviso: "Marca exactamente una categoría como principal", campo: "categorias" };
    }
    // La ventana de disponibilidad tiene que dar para al menos una cita.
    // Sin esto se guarda un rango invalido (ej. 12:00 a.m. a 12:00 a.m.) y
    // el calendario resultante no ofrece ni un horario, sin avisar nada.
    if (tipoSeleccionado === "servicio" && allowAppointments) {
      const [startH = 0, startM = 0] = apptStart.split(":").map(Number);
      const [endH = 0, endM = 0] = apptEnd.split(":").map(Number);
      const startMinutes = startH * 60 + startM;
      const endMinutes = endH * 60 + endM;
      // De 20:00 a 02:00 termina al dia siguiente. Iguales se queda en cero:
      // es un horario sin llenar, no 24 horas.
      const ventana = endMinutes - startMinutes + (endMinutes < startMinutes ? 24 * 60 : 0);
      if (ventana < Number(apptDuration)) {
        return {
          aviso: "Tu horario de citas no alcanza para una sola cita. Revisa la hora de inicio, la de fin y la duración.",
          campo: "appointment_start_time",
        };
      }
    }
    return null;
  }

  /** Este no quedo. Si uno anterior quedo, o se quedo sin respuesta, sigue apuntado. */
  function olvidarEsteEnvio() {
    if (!respuestaPerdida) respaldo.olvidarEnvio();
  }

  /** La publicacion quedo, o pudo quedar: lo que se subio es suyo y ningun intento posterior lo quita. */
  function conservarLoSubido() {
    newPathsRef.current.forEach(path => uncertainSavePathsRef.current.add(path));
    setRespuestaPerdida(true);
    // El siguiente intento no puede chocar con este.
    versionRef.current = null;
  }

  /** La accion contesto con un aviso: el formulario se queda abierto, con todo en su sitio. */
  async function atenderAviso(aviso: string, guardada = false, cambio = false) {
    // Ya se le avisó: si vuelve a guardar, se queda con lo que ve.
    if (cambio) {
      versionRef.current = null;
      setAvisoDeCambio(aviso);
    }
    if (guardada) {
      conservarLoSubido();
      setYaSalio(true);
    } else {
      olvidarEsteEnvio();
      await cleanupNewUploads();
    }
    setError(aviso);
    liberarEnvio();
    if (yaSalioDeAqui()) avisarQueNoQuedo(guardada);
  }

  /** Otra publicacion. Del almacen no se borra nada: lo subido puede ser de una que si salio. */
  function empezarDeNuevo() {
    if (submittingRef.current) return;
    media.forEach((item) => {
      if (item.kind !== "pending") return;
      releasePreview(item.preview);
      if (item.coverPreview) releasePreview(item.coverPreview);
    });
    setMedia([]);
    setMediaLimitExceeded(false);
    setError("");
    sinFotoRespondidaRef.current = false;
    for (const ref of [pendingThumbsRef, uploadPathsRef, uploadedRef, subidasTardiasRef, newPathsRef, uncertainSavePathsRef]) ref.current.clear();
    tituloRef.current = "";
    respaldo.empezarDeNuevo();
  }

  function liberarEnvio() {
    setLoading(false);
    setProgreso("");
    submittingRef.current = false;
  }

  const yaSalioDeAqui = () => salidaRef.current?.signal.aborted === true;

  /**
   * Next manda las acciones de una en una y abre la ficha en cuanto contestan, siga aquí la persona o no. La que tendría
   * que hacer fila espera en este lado: así, al mandarla, se sabe si ya salió, y entonces pide que no se abra nada.
   */
  function mandar<T>(accion: (formData: FormData) => Promise<T>, formData: FormData): Promise<T> {
    const ahora = () => {
      if (yaSalioDeAqui()) formData.set("sin_abrir", "1");
      return accion(formData);
    };
    const anterior = enCaminoRef.current;
    const envio = anterior && !yaSalioDeAqui()
      ? Promise.race([
          anterior.catch(() => undefined),
          new Promise<void>((salio) => salidaRef.current?.signal.addEventListener("abort", () => salio(), { once: true })),
        ]).then(ahora)
      : ahora();
    enCaminoRef.current = envio;
    const libre = () => { if (enCaminoRef.current === envio) enCaminoRef.current = null; };
    envio.then(libre, libre);
    return envio;
  }

  /** En vez de abrirle la ficha a quien ya está en otra pantalla. */
  function avisarQueQuedo() {
    toast.success(mode === "edit" ? "Tus cambios ya se guardaron." : "Tu publicación ya salió.");
  }

  /** Si un intento anterior se quedó sin respuesta, ese pudo guardarse. */
  function avisarQueNoQuedo(guardada = false) {
    toast.error(NO_QUEDO_IGUAL[guardada ? "aMedias" : respuestaPerdida ? "conDuda" : mode]);
  }

  /** Deja reintentar. Si fue porque la sesión se cerró, repetir no sirve: se dice y se deja entrar. */
  async function avisarFallo(aviso: string) {
    setError(aviso);
    liberarEnvio();
    // Se pregunta después para no retrasar el aviso, y no pisa el de otro intento.
    if (await seCerroLaSesion()) setError((actual) => (actual === aviso ? SESION_CERRADA[mode] : actual));
  }

  async function handleSubmit(formData: FormData) {
    if (submittingRef.current || preparationRef.current || cropperOpen) return;
    const validationError = validarAntesDeEnviar() ?? rechazoDeLosCampos(formData, mode);
    if (validationError) {
      rechazar(validationError);
      return;
    }
    if (mode === "create" && media.length === 0 && !sinFotoRespondidaRef.current) {
      setPreguntaSinFoto(true);
      setLoading(false);
      return;
    }

    // A4 sub-fase 4.1 (codex follow-up): haptic Medium DESPUES de validar
    // ambos checks (count + primary). Asi no suena en envio fallido.
    void hapticMedium();
    submittingRef.current = true;
    setLoading(true);
    setError("");
    let saveStarted = false;
    try {
      const finalUrls = await uploadMediaAndBuildGallery();
      setProgreso("Guardando…");
      formData.set("imagen_principal", finalUrls[0] ?? "");
      formData.set("galeria_imagenes", JSON.stringify(finalUrls));
      // Si la publicacion queda y falta algo, este formulario se queda abierto y otro toque la termina.
      formData.set("termina_lo_que_falte", "1");

      if (mode === "edit" && initialValues) {
        // Compute removed URLs = initial gallery minus surviving existing URLs.
        // Pending uploads don't count (they had no DB presence).
        const originalUrls = initialValues.galeria_imagenes ?? [];
        const survivingExistingUrls = media
          .filter((m): m is ExistingMedia => m.kind === "existing")
          .map((m) => m.url);
        const removedUrls = originalUrls.filter((u) => !survivingExistingUrls.includes(u));
        formData.set("removed_urls", JSON.stringify(removedUrls));

        if (versionRef.current) formData.set("version", versionRef.current);
        saveStarted = true;
        const result = await conTope(mandar((datos) => updateProductFull(initialValues.id, datos), formData), TOPE_GUARDAR_MS);
        if (result?.error) await atenderAviso(result.error, result.guardada, result.cambio);
        else if (result?.guardada) avisarQueQuedo();
        // El guardado confirmado vuelve al perfil con la cuadricula visible.
      } else {
        const sesionInteracciones = idSesionParaPublicacion();
        if (sesionInteracciones) formData.set("sesion_interacciones", sesionInteracciones);
        // El mismo id en cada intento: si el anterior si se guardo, la accion
        // encuentra esa publicacion en vez de crear otra igual.
        const id = idPublicacionRef.current ??= crypto.randomUUID();
        formData.set("publicacion_id", id);
        formData.set("expectedUserId", userId);
        // Lo que falta no es que se haya quitado: la accion conserva lo que ya estaba.
        if (recuperadaRef.current) formData.set("recuperado", "1");
        saveStarted = true;
        respaldo.apuntarEnvio(id);
        const envio = mandar(createProduct, formData);
        const terminar = () => { if (idPublicacionRef.current === id) respaldo.terminar(); };
        // Aparte del tope: la respuesta puede llegar despues.
        envio.then(
          (contesto) => { if (contesto?.guardada && !contesto.error) terminar(); },
          (err: unknown) => { if (yaSePublico(err)) terminar(); },
        );
        const result = await conTope(envio, TOPE_GUARDAR_MS);
        if (result?.error) await atenderAviso(result.error, result.guardada);
        else if (result?.guardada) avisarQueQuedo();
      }
    } catch (err) {
      if (esNavegacionDeNext(err)) {
        if (!yaSePublico(err)) olvidarEsteEnvio();
        // Relanzarla abriria la pantalla aunque la persona ya este en otra.
        if (!yaSalioDeAqui()) throw err;
        if (yaSePublico(err)) avisarQueQuedo();
        else avisarQueNoQuedo();
        return;
      }
      if (esAccionDeOtraVersion(err)) {
        // La accion no llego a correr: lo que se subio en este intento no lo usa nadie.
        olvidarEsteEnvio();
        await cleanupNewUploads().catch(() => undefined);
        setError(mode === "edit"
          ? OTRA_VERSION.editar
          : respuestaPerdida ? OTRA_VERSION.crearConDuda : OTRA_VERSION.crear);
      } else if (saveStarted) {
        // A lost or late action response may hide a committed row. Preserve its files across later retries too.
        conservarLoSubido();
        if (yaSalioDeAqui()) toast.error(NO_QUEDO_IGUAL.conDuda);
        await avisarFallo(mode === "edit"
          ? "No pudimos confirmar si se guardó. Vuelve a tocar «Guardar»."
          : "No pudimos confirmar si se publicó. Vuelve a tocar «Publicar»: no saldrá repetida.");
        return;
      } else {
        await avisarFallo(traducirError(err, "No se pudo guardar la publicación. Revisa tu conexión e intenta de nuevo.", (e) => reportarError(e, { tags: { action: "productForm", step: "submit" } })));
        return;
      }
      liberarEnvio();
    }
  }

  /**
   * Lee los campos y los manda. Lo llaman el boton de la cabecera y el envio del propio
   * formulario. El boton no pasa por form.requestSubmit(): el Safari de iOS 15, que la app
   * admite, no lo tiene, y ahi el toque lanzaba un error con el boton ya en «Publicando…».
   *
   * React reinicia los inputs no controlados si una form action resuelve con error. El envio
   * manual conserva el borrador; la transicion mantiene el tratamiento de redirects de Next.
   */
  function enviarFormulario(form: HTMLFormElement) {
    const formData = new FormData(form);
    startTransition(async () => {
      // Lo que cambia antes del primer await no se pinta hasta que termina la transición entera.
      await null;
      await handleSubmit(formData);
    });
  }

  function responderSinFoto(publicar: boolean) {
    if (publicar) sinFotoRespondidaRef.current = true;
    setPreguntaSinFoto(false);
    if (!publicar) {
      openMediaPicker();
    } else if (formRef.current) {
      setLoading(true);
      enviarFormulario(formRef.current);
    }
  }

  const isEdit = mode === "edit";
  const esRenta = esRentaOInmueble(tipoSeleccionado, categories);
  // El aviso pide actualizar la pagina y dentro de la app no hay con que.
  const pideActualizar = [...Object.values<string>(OTRA_VERSION), avisoDeCambio].includes(error);
  const opcionesDeEntrega = DELIVERY_OPTIONS.filter((o) => (o.for as readonly string[]).includes(tipoSeleccionado));
  // Una entrega que ya no se ofrece se queda como esta mientras no se elija
  // otra: su opcion va sin valor y la accion no toca la columna. Sin ella el
  // navegador elige la primera y guardar otro cambio la reescribe.
  const entregaGuardada = initialValues?.tipo_entrega ?? (esRenta ? "acordar_chat" : "punto_encuentro");
  const conservarEntrega = isEdit && !opcionesDeEntrega.some((o) => o.value === entregaGuardada);
  const entregaALaVista = opcionesDeEntrega.find((o) => o.value === entrega)?.value ?? (conservarEntrega ? "" : entregaGuardada);

  function cambiarTipo(tipo: "producto" | "servicio") {
    setTipoSeleccionado(tipo);
    // "Reservación" solo existe para servicios; al cambiar a
    // producto la opcion desaparece del select y el estado
    // quedaria apuntando a un value inexistente.
    if (tipo === "producto" && modoPrecio === "reservacion") setModoPrecio("precio");
    setCategories((prev) => filterCategoriesByTipo(prev, tipo));
  }

  function elegirServicio() {
    cambiarTipo("servicio");
    // Con Inmuebles de principal seguiria marcada «Renta o inmueble».
    if (esRenta) setCategories((prev) => ensureOnePrimary(sinInmuebles(prev)));
  }

  function elegirRenta() {
    cambiarTipo("servicio");
    setCategories(conInmuebles);
  }

  const esServicio = tipoSeleccionado === "servicio" && !esRenta;
  const tipoFijo = isEdit || respuestaPerdida;
  const ocupado = loading || uploading || !!preparing || cropperOpen;
  const otroTipo = tipoSeleccionado === "producto" ? "servicio" : "producto";
  // Con algo escrito se busca en los dos tipos: quien renta un cuarto no sabe que cuenta como servicio.
  const gruposDeCategorias = categorySearch.trim() && !tipoFijo
    ? [tipoSeleccionado, otroTipo, "otro"]
    : [tipoSeleccionado, "otro"];
  const categoriaOtros = tipoSeleccionado === "servicio" && OTROS_SERVICIOS_VISIBLE ? OTROS_SERVICIOS : OTROS_PRODUCTOS;
  const categoriasBase = categorySearch.trim()
    ? buscarCategorias(categorySearch)
    : ordenarCategoriasPorTitulo(tituloParaCategorias);
  const categoriasEncontradas = categoriasBase.filter(
    (c) => gruposDeCategorias.includes(c.type) && (tipoSeleccionado === "producto" || !OTROS_SERVICIOS_VISIBLE || c.slug !== "otros"),
  );
  const yaElegida = (slug: string) => categories.some((sel) => sel.slug === slug);

  function agregarCategoria({ slug, type }: (typeof CATEGORIES)[number]) {
    if (type !== "otro" && type !== tipoSeleccionado) cambiarTipo(type);
    // La primera categoria seleccionada se marca como principal.
    setCategories((prev) => ensureOnePrimary([...prev, { slug, is_primary: false }]));
    setCategoryOpen(false);
    setCategorySearch("");
  }

  /** Al editar no hay respaldo: lo que no se guarda se pierde al salir. */
  const elegidoAhora = JSON.stringify([
    categories, estado, color, entregaALaVista, precioNegociable, modoPrecio, unidad, allowAppointments, apptStart, apptEnd, apptDuration,
    diasElegidos === undefined ? "sin tocar" : diasElegidos, accionUbicacion, media.map(({ id }) => id),
  ]);
  const [elegidoAlAbrir] = useState(elegidoAhora);
  const [preguntaSalir, setPreguntaSalir] = useState(false);
  function hayCambios() {
    if (elegidoAhora !== elegidoAlAbrir) return true;
    const enUnaLinea = (texto: string) => texto.replace(/\r\n?/g, "\n");
    return ["titulo", "descripcion", "precio"].some((nombre) => {
      const campo = formRef.current?.elements.namedItem(nombre) as HTMLInputElement | HTMLTextAreaElement | null | undefined;
      return !!campo && enUnaLinea(campo.value) !== enUnaLinea(campo.defaultValue);
    });
  }

  // «Volver» pregunta aquí mismo; lo demás que saca de la pantalla, el «atrás» de Android incluido, con esto.
  const preguntaAlSalir = useSalirSinGuardar(
    () => isEdit && !submittingRef.current && hayCambios(),
    SE_PIERDEN_LOS_CAMBIOS,
  );

  const focoAlVolver = useRef<Element | null>(null);
  function handleVolver() {
    if (!isEdit || !hayCambios()) return salir();
    focoAlVolver.current = document.activeElement;
    setPreguntaSalir(true);
  }

  function salir() {
    const fromParam =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("from")
        : null;
    const isDirectHardNav = esEntradaDirectaVender();
    if (isDirectHardNav && !fromParam) {
      limpiarOrigenVender();
    }
    const origenGuardado = isDirectHardNav ? null : obtenerOrigenVender();
    const referrer = typeof document !== "undefined" ? document.referrer : null;
    const windowOrigin =
      typeof window !== "undefined" ? window.location.origin : "";
    const historyLength =
      typeof window !== "undefined" ? window.history.length : 1;
    const historyStateIdx =
      typeof window !== "undefined"
        ? (window.history.state?.idx as number | undefined)
        : undefined;

    const { destino } = resolverDestinoRetornoVender({
      isEdit,
      fromParam,
      origenGuardado,
      referrer,
      windowOrigin,
      historyLength,
      historyStateIdx,
      isDirectHardNav,
    });

    router.push(destino);
  }

  return (
    <>
      <div
        data-testid="publicar-header"
        className="sticky top-(--cabecera-alto) z-30 -mx-4 mb-6 bg-[color:var(--bg)] px-4 py-3"
      >
        <div className="flex items-center gap-3">
          <BotonRegresar
            onClick={handleVolver}
            data-testid="volver-vender-btn"
            aria-label={isEdit ? "Volver a mis publicaciones" : "Volver"}
          />
          <h1 className="min-w-0 flex-1 font-heading text-xl font-bold text-[color:var(--fg)]">
            {isEdit ? "Editar publicación" : "Nueva publicación"}
          </h1>
          <button
            type="button"
            data-interaccion-control={isEdit ? "guardar" : "publicar"}
            onClick={() => {
              const form = formRef.current;
              if (!form) return;
              if (!form.reportValidity()) {
                // WebKit puede dejar el campo inválido detrás de la cabecera fija.
                requestAnimationFrame(() => {
                  form.querySelector<HTMLElement>(":invalid")?.scrollIntoView({ block: "center", behavior: "instant" });
                });
                return;
              }
              const err = validarAntesDeEnviar();
              if (err) {
                rechazar(err);
                return;
              }
              setError("");
              setLoading(true);
              enviarFormulario(form);
            }}
            disabled={ocupado}
            className="min-h-12 min-w-[8rem] justify-center shrink-0 inline-flex items-center gap-2 rounded-full bg-[color:var(--brand)] px-4 py-2 text-sm font-semibold text-white transition-all hover:bg-[color:var(--brand-dark)] active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-[color:var(--brand-tint-strong)]"
          >
            {loading || uploading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {isEdit ? "Guardando…" : "Publicando…"}
              </>
            ) : isEdit ? (
              "Guardar"
            ) : (
              "Publicar"
            )}
          </button>
        </div>
        {/* Al editar, el botón ya dice «Guardando…»: ahí solo se anuncia. */}
        <p role="status" className={progreso && (uploading || !isEdit) ? "mt-2 text-right text-sm text-[color:var(--fg-muted)]" : "sr-only"}>
          {progreso}
        </p>
        {error && (
          <div role="alert" className="mt-3 rounded-xl bg-[rgba(255,59,48,0.10)] p-4 text-sm text-[color:var(--danger)] shadow-[inset_0_0_0_1px_rgba(255,59,48,0.30)]">
            <p className="flex items-center gap-2 font-semibold">
              <span aria-hidden="true" className="text-lg">⚠️</span> {error}
            </p>
            {(pideActualizar || error === SESION_CERRADA[mode]) && (
              <button
                type="button"
                onClick={() => (pideActualizar ? window.location.reload() : irAEntrar())}
                className="mt-3 min-h-11 rounded-xl bg-primary px-4 py-2 font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                {pideActualizar ? "Actualizar" : "Entrar"}
              </button>
            )}
          </div>
        )}
      </div>

      {sellerInactive && (
        <div className="mb-8 animate-scale-in rounded-2xl bg-[rgba(212,168,83,0.18)] p-5 text-sm text-[color:var(--fg)] shadow-[inset_0_0_0_1px_rgba(212,168,83,0.30)]">
          <p className="mb-1 font-semibold text-[color:var(--trust-gold)]">
            Tu perfil de vendedor está inactivo
          </p>
          <p className="text-[color:var(--fg-muted)]">
            Para publicar, necesitas activar el modo vendedor en{" "}
            <Link
              href="/perfil"
              className="font-semibold text-brand-texto underline transition-colors hover:decoration-2"
            >
              tu perfil
            </Link>
            .
          </p>
        </div>
      )}

      {respaldo.recuperado && (
        <div role="status" className="mb-6 rounded-2xl bg-[color:var(--card-2)] p-4 text-sm text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)]">
          <p>{AVISO_DEL_RESPALDO[respaldo.recuperado]}</p>
          {/* El margen se come el relleno de los enlaces: así empiezan donde empieza el texto. */}
          <div className="-mx-3 -mb-2 mt-1 flex flex-wrap empty:hidden">
            {(respaldo.recuperado === "con duda" || respaldo.recuperado === "publicada") && (
              <Link href="/perfil?tab=products" className="inline-flex min-h-11 items-center rounded-full px-3 font-semibold underline underline-offset-4">
                Ver mis publicaciones
              </Link>
            )}
            {(respaldo.recuperado === "con duda" || respaldo.recuperado === "repuesto") && (
              <button type="button" onClick={empezarDeNuevo} disabled={ocupado} className="min-h-11 rounded-full px-3 font-semibold underline underline-offset-4 disabled:opacity-40">
                Empezar de nuevo
              </button>
            )}
          </div>
        </div>
      )}

      <form
        data-navigation-ready={hydrated && !isEdit ? navigationId : undefined}
        data-navigation-kind="sell"
        ref={formRef}
        // Lo que se manda se leyo al tocar el boton: un cambio hecho mientras sube no saldria.
        // El boton y el aviso van fuera del formulario y siguen vivos.
        inert={loading}
        onInput={(event) => {
          respaldo.alEscribir(event);
          const target = event.target as { name?: unknown; value?: unknown } | null;
          if (target?.name === "titulo" && typeof target.value === "string") {
            tituloRef.current = target.value;
            if (categoryOpen) setTituloParaCategorias(target.value);
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          enviarFormulario(event.currentTarget);
        }}
        className="rounded-3xl product-card-custom p-6 md:p-8 space-y-6 animate-scale-in"
      >
      {/* Tipo Toggle / Locked Display */}
      {tipoFijo ? (
        <div className="space-y-3 pb-4 border-b border-border/40">
          <label className="text-sm font-semibold tracking-wide uppercase text-muted-foreground">Tipo de publicación</label>
          <div className="flex items-center gap-3 rounded-2xl product-card-custom p-4">
            {tipoSeleccionado === "producto" ? (
              <PackageOpen className="h-5 w-5 text-[color:var(--fg)]" />
            ) : esRenta ? (
              <IconoDeRenta className="h-5 w-5 text-[color:var(--fg)]" />
            ) : (
              <Store className="h-5 w-5 text-[color:var(--fg)]" />
            )}
            <div className="flex-1">
              <p className="text-sm font-semibold text-[color:var(--fg)]">
                {tipoSeleccionado === "producto" ? "Producto físico" : esRenta ? TEXTOS_DE_RENTA.nombre : "Servicio local"}
              </p>
              <p className="text-xs text-[color:var(--fg-muted)] mt-0.5">
                {isEdit || yaSalio
                  ? "No se puede cambiar después de publicar."
                  : `Puede que ya se haya publicado así, y después no se puede cambiar. Para elegir otro, ${respaldo.recuperado
                    ? "toca «Empezar de nuevo»."
                    : "sal y vuelve a entrar a «Vender»; las fotos y la ubicación no se guardan."}`}
              </p>
            </div>
          </div>
          <input type="hidden" name="tipo" value={tipoSeleccionado} />
        </div>
      ) : (
        <div className="space-y-3 pb-4 border-b border-border/40">
          <label className="text-sm font-semibold tracking-wide uppercase text-muted-foreground">¿Qué tipo de publicación es?</label>
          <div className="grid grid-cols-2 gap-3">
            <label className="group relative cursor-pointer">
              <input
                type="radio"
                name="tipo"
                value="producto"
                checked={tipoSeleccionado === "producto"}
                onChange={() => cambiarTipo("producto")}
                className="peer sr-only"
              />
              <div className={cn(
                "flex flex-col items-center justify-center rounded-2xl p-4 transition-all duration-200 peer-focus-visible:ring-2 peer-focus-visible:ring-primary",
                tipoSeleccionado === "producto"
                  ? "bg-white text-black"
                  : "product-card-custom text-[color:var(--fg-muted)] hover:opacity-90"
              )}>
                <PackageOpen className={cn("mb-2 h-6 w-6 transition-colors", tipoSeleccionado === "producto" ? "text-black" : "text-[color:var(--fg-muted)]")} />
                <span className="text-sm font-semibold">Producto físico</span>
              </div>
              {tipoSeleccionado === "producto" && (
                <div className="absolute right-3 top-3 text-black">
                  <CheckCircle2 className="h-4 w-4" />
                </div>
              )}
            </label>

            <label className="group relative cursor-pointer">
              <input
                type="radio"
                name="tipo"
                value="servicio"
                checked={esServicio}
                onChange={elegirServicio}
                className="peer sr-only"
              />
              <div className={cn(
                "flex flex-col items-center justify-center rounded-2xl p-4 transition-all duration-200 peer-focus-visible:ring-2 peer-focus-visible:ring-primary",
                esServicio
                  ? "bg-white text-black"
                  : "product-card-custom text-[color:var(--fg-muted)] hover:opacity-90"
              )}>
                <Store className={cn("mb-2 h-6 w-6 transition-colors", esServicio ? "text-black" : "text-[color:var(--fg-muted)]")} />
                <span className="text-sm font-semibold">Servicio local</span>
              </div>
              {esServicio && (
                <div className="absolute right-3 top-3 text-black">
                  <CheckCircle2 className="h-4 w-4" />
                </div>
              )}
            </label>
            {opcionDeRenta(esRenta, elegirRenta)}
          </div>
        </div>
      )}

      {/* Appointment config — services only */}
      {tipoSeleccionado === "servicio" && (
        <div className="space-y-4 p-4 rounded-2xl product-card-custom">
          <div className="flex items-center justify-between">
            <div>
              <p id={`${navigationId}-citas`} className="text-sm font-medium text-foreground">Permitir agendar citas</p>
              <p id={`${navigationId}-citas-ayuda`} className="text-xs text-muted-foreground mt-0.5">{esRenta ? TEXTOS_DE_RENTA.citas : "Los compradores podrán reservar horarios"}</p>
              <div role="status">{sinDarCitas && <p className="mt-1 text-xs font-medium text-foreground">{sinDarCitas}</p>}</div>
            </div>
            <InterruptorFormulario
              activo={allowAppointments}
              onCambio={() => setAllowAppointments(!allowAppointments)}
              etiquetaId={`${navigationId}-citas`}
              descripcionId={`${navigationId}-citas-ayuda`}
            />
          </div>
          <input type="hidden" name="allow_appointments" value={allowAppointments ? "true" : "false"} />

          {allowAppointments && (
            <div className="space-y-3 pt-3 border-t border-border/30">
              <DiasQueAtiende guardados={initialValues?.appointment_days} elegidos={diasElegidos} onElegir={setDiasElegidos} citasPorVenir={citasPorVenir} />
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="appointment_start_time" className="text-xs text-muted-foreground">Mis citas empiezan a las:</label>
                  <select name="appointment_start_time" id="appointment_start_time" value={apptStart} onChange={(e) => setApptStart(e.target.value)}
                    className="w-full product-card-btn rounded-xl px-4 py-3 text-sm border-0 outline-none appearance-none">
                    {Array.from({ length: 48 }, (_, i) => {
                      const h = Math.floor(i / 2);
                      const m = i % 2 === 0 ? "00" : "30";
                      const v = `${String(h).padStart(2, "0")}:${m}`;
                      const p = h >= 12 ? "p.m." : "a.m.";
                      const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
                      return <option key={v} value={v}>{h12}:{m} {p}</option>;
                    })}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="appointment_end_time" className="text-xs text-muted-foreground">Termino de atender a las:</label>
                  <select name="appointment_end_time" id="appointment_end_time" value={apptEnd} onChange={(e) => setApptEnd(e.target.value)}
                    className="w-full product-card-btn rounded-xl px-4 py-3 text-sm border-0 outline-none appearance-none">
                    {Array.from({ length: 48 }, (_, i) => {
                      const h = Math.floor(i / 2);
                      const m = i % 2 === 0 ? "00" : "30";
                      const v = `${String(h).padStart(2, "0")}:${m}`;
                      const p = h >= 12 ? "p.m." : "a.m.";
                      const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
                      return <option key={v} value={v}>{h12}:{m} {p}</option>;
                    })}
                  </select>
                </div>
              </div>
              {/* Elegir a.m. por p.m. se nota aqui, antes de publicar. */}
              <div role="status" className="space-y-1 text-xs">
                <p className={apptEnd < apptStart ? "font-medium text-foreground" : "text-muted-foreground"}>
                  {apptEnd < apptStart
                    ? `Terminas al día siguiente, a ${laHora(apptEnd)}`
                    : "Si atiendes de noche, puedes terminar después de medianoche."}
                </p>
                {fueraDelHorario && <p className="font-medium text-foreground">{fueraDelHorario}</p>}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="appointment_duration_minutes" className="text-xs text-muted-foreground">Cada cita dura:</label>
                <select name="appointment_duration_minutes" id="appointment_duration_minutes" value={apptDuration} onChange={(e) => setApptDuration(e.target.value)}
                  className="w-full product-card-btn rounded-xl px-4 py-3 text-sm border-0 outline-none appearance-none">
                  <option value="5">5 minutos</option>
                  <option value="10">10 minutos</option>
                  <option value="15">15 minutos</option>
                  <option value="20">20 minutos</option>
                  <option value="30">30 minutos</option>
                  <option value="45">45 minutos</option>
                  <option value="60">1 hora</option>
                  <option value="90">1.5 horas</option>
                  <option value="120">2 horas</option>
                  <option value="240">4 horas</option>
                </select>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pb-2">
        {/* Titulo */}
        <div className="space-y-2 md:col-span-2">
          <label htmlFor="titulo" className="text-sm font-medium text-foreground/80">
            Título de la publicación
          </label>
          <input
            id="titulo"
            name="titulo"
            type="text"
            required
            minLength={3}
            maxLength={120}
            defaultValue={initialValues?.titulo ?? ""}
            onChange={(e) => {
              tituloRef.current = e.target.value;
              if (categoryOpen) setTituloParaCategorias(e.target.value);
            }}
            placeholder={esRenta ? TEXTOS_DE_RENTA.titulo : tipoSeleccionado === "producto" ? "Ej: iPhone 13 Pro Max - Como nuevo" : "Ej: Clases de regularización de matemáticas"}
            className="w-full rounded-xl product-card-btn px-4 py-3 text-sm outline-none transition-all focus:ring-2 focus:ring-primary/20 placeholder:text-muted-foreground/50"
          />
        </div>

        {/* Precio */}
        <div className="space-y-2">
          <label htmlFor="modo_precio" className="text-sm font-medium text-foreground/80">
            ¿Cómo manejas el precio?
          </label>
          <select
            id="modo_precio"
            value={modoPrecio}
            onChange={(e) => {
              const next = e.target.value;
              setModoPrecio(next);
              // Sin precio visible no hay nada que negociar.
              if (next !== "precio") setPrecioNegociable(false);
              // Reservación implica que el comprador aparta un horario.
              if (next === "reservacion") setAllowAppointments(true);
            }}
            className="w-full rounded-xl product-card-btn px-4 py-3 text-sm outline-none transition-all focus:ring-2 focus:ring-primary/20 appearance-none"
            style={{
              backgroundImage: `url("data:image/svg+xml;charset=US-ASCII,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8' fill='none'%3E%3Cpath d='M1 1.5L6 6.5L11 1.5' stroke='currentColor' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
              backgroundRepeat: "no-repeat",
              backgroundPosition: "right 1rem center",
              backgroundSize: "0.75em auto",
              paddingRight: "2.5rem",
            }}
          >
            <option value="precio">Precio fijo</option>
            <option value="cotizacion">Cotización</option>
            {tipoSeleccionado === "servicio" && (
              <option value="reservacion">Reservación</option>
            )}
          </select>
          <input type="hidden" name="modo_precio" value={modoPrecio} />

          {modoPrecio === "precio" ? (
            <>
              <label htmlFor="precio" className="text-sm font-medium text-foreground/80">
                Precio <span className="text-muted-foreground font-normal">(MXN)</span>
              </label>
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground font-medium">$</span>
                <input
                  id="precio"
                  name="precio"
                  type="number"
                  required
                  min={1}
                  max={99999999}
                  step="0.01"
                  defaultValue={initialValues?.precio ?? ""}
                  placeholder="0.00"
                  className="w-full rounded-xl product-card-btn pl-8 pr-4 py-3 text-sm outline-none transition-all focus:ring-2 focus:ring-primary/20 tabular-nums font-heading font-medium"
                />
              </div>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">{esRenta ? TEXTOS_DE_RENTA.sinPrecio : "No se mostrará precio. El comprador te contactará."}</p>
          )}
          {campoDeUnidad(unidad, modoPrecio === "precio", setUnidad)}
        </div>

        {/* Precio negociable */}
        {modoPrecio === "precio" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <p id={`${navigationId}-negociable`} className="text-sm font-medium text-foreground">Precio negociable</p>
              <p id={`${navigationId}-negociable-ayuda`} className="text-xs text-muted-foreground mt-0.5">{esRenta ? TEXTOS_DE_RENTA.negociable : "El comprador puede proponer otro precio"}</p>
            </div>
            <InterruptorFormulario
              activo={precioNegociable}
              onCambio={() => setPrecioNegociable(!precioNegociable)}
              etiquetaId={`${navigationId}-negociable`}
              descripcionId={`${navigationId}-negociable-ayuda`}
            />
          </div>
          <input type="hidden" name="precio_negociable" value={precioNegociable ? "true" : "false"} />
        </div>
        )}

        {/* Categorias — multi-select hasta 3, una marcada como principal (MP#08 #5c-2) */}
        <div id="categorias" role="group" aria-label="Categorías" tabIndex={-1} className="space-y-2 relative">
          <div className="flex items-baseline justify-between gap-2">
            <label className="text-sm font-medium text-foreground/80">
              Categorías
            </label>
            <span className="text-xs text-muted-foreground">{categories.length}/3</span>
          </div>
          <input
            type="hidden"
            name="categories"
            value={JSON.stringify(categories)}
            required
          />



          {/* Chips de las categorias seleccionadas */}
          {categories.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {categories.map((cat) => {
                const meta = CATEGORIES.find((c) => c.slug === cat.slug);
                if (!meta) return null;
                return (
                  <div
                    key={cat.slug}
                    className="category-chip"
                  >
                    <button
                      type="button"
                      aria-label={cat.is_primary ? `${meta.name} es la principal` : `Marcar ${meta.name} como principal`}
                      aria-pressed={cat.is_primary}
                      onClick={() =>
                        setCategories((prev) =>
                          prev.map((c) => ({ ...c, is_primary: c.slug === cat.slug }))
                        )
                      }
                      className="inline-flex h-10 w-6 -ml-2 items-center justify-center transition-opacity hover:opacity-75 focus:outline-none"
                    >
                      <Star
                        className={cn("category-chip__star", cat.is_primary && "is-primary")}
                        strokeWidth={2}
                      />
                    </button>
                    <span>{meta.name}</span>
                    <button
                      type="button"
                      aria-label={`Quitar ${meta.name}`}
                      onClick={() =>
                        setCategories((prev) =>
                          ensureOnePrimary(prev.filter((c) => c.slug !== cat.slug)),
                        )
                      }
                      className="inline-flex h-10 w-6 -mr-2 items-center justify-center transition-opacity hover:opacity-75 focus:outline-none"
                    >
                      <X className="category-chip__remove" strokeWidth={2.5} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Combobox para agregar (deshabilitado al llegar a 3) */}
          {categories.length < 3 && (
            <button
              type="button"
              onClick={() => {
                const siguiente = !categoryOpen;
                if (siguiente) setTituloParaCategorias(leerTituloActual());
                setCategoryOpen(siguiente);
              }}
              className={cn(
                "w-full flex items-center justify-between rounded-xl product-card-btn px-4 py-3 text-sm outline-none transition-all hover:opacity-90",
                categoryOpen && "ring-2 ring-primary/20",
                "text-muted-foreground"
              )}
            >
              {categories.length === 0 ? "Selecciona una categoría" : "Agregar otra categoría"}
              <ChevronDown className={cn("w-4 h-4 text-muted-foreground transition-transform", categoryOpen && "rotate-180")} />
            </button>
          )}

          {categoryOpen && categories.length < 3 && (
            <div className="absolute z-50 top-full left-0 right-0 mt-1 rounded-xl border border-border/50 bg-card shadow-lg max-h-64 overflow-hidden">
              <div className="p-2 border-b border-border/30">
                <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-1.5">
                  <Search className="w-3.5 h-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    value={categorySearch}
                    onChange={(e) => setCategorySearch(e.target.value)}
                    placeholder="Buscar categoría..."
                    className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/50"
                    autoFocus
                  />
                </div>
              </div>
              <div className="overflow-y-auto max-h-48 p-1">
                {gruposDeCategorias.map((type) => {
                  const label = type === "producto" ? "Productos" : type === "servicio" ? "Servicios" : "Otros";
                  const cats = categoriasEncontradas.filter((c) => c.type === type && !yaElegida(c.slug));
                  if (cats.length === 0) return null;
                  return (
                    <div key={type}>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground px-3 py-1.5">{label}</p>
                      {type === otroTipo && (
                        <p className="px-3 pb-1.5 text-xs text-muted-foreground">Tu publicación será un {otroTipo}.</p>
                      )}
                      {cats.map(cat => (
                        <button
                          key={cat.slug}
                          type="button"
                          onClick={() => agregarCategoria(cat)}
                          className="w-full text-left px-3 py-2 rounded-lg transition-colors hover:bg-[color:var(--bg-elev-2)]"
                        >
                          <span className="block text-sm">{cat.name}</span>
                          <span className="block text-[11px] text-muted-foreground truncate">
                            {cat.ejemplos}
                          </span>
                        </button>
                      ))}
                    </div>
                  );
                })}
                {categoriasEncontradas.every((c) => yaElegida(c.slug)) && (
                  <div className="px-3 py-2">
                    <p role="status" className="text-sm text-muted-foreground">
                      {categoriasEncontradas.length > 0 ? "Ya la elegiste." : "No la encontramos."}
                    </p>
                    {categoriasEncontradas.length === 0 && !yaElegida(categoriaOtros.slug) && (
                      <button
                        type="button"
                        onClick={() => agregarCategoria(categoriaOtros)}
                        className="mt-1 min-h-11 text-sm font-semibold text-brand-texto"
                      >
                        Elegir «{categoriaOtros.name}»
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Descripcion */}
      <div className="space-y-2">
        <label htmlFor="descripcion" className="text-sm font-medium text-foreground/80">
          Descripción detallada <span className="text-muted-foreground font-normal">(opcional)</span>
        </label>
        <textarea
          id="descripcion"
          name="descripcion"
          maxLength={5000}
          rows={5}
          defaultValue={initialValues?.descripcion ?? ""}
          placeholder={esRenta ? TEXTOS_DE_RENTA.descripcion : "Describe los detalles, condición, medidas, o lo que incluye tu servicio..."}
          className="w-full rounded-xl product-card-btn px-4 py-3 text-sm outline-none transition-all focus:ring-2 focus:ring-primary/20 resize-y placeholder:text-muted-foreground/50"
        />
      </div>

      {/* Estado / condicion fisica (solo productos) */}
      {tipoSeleccionado === "producto" && (
        <div className="space-y-2 pt-2">
          <label htmlFor="estado" className="text-sm font-medium text-foreground/80">
            Estado del producto <span className="text-muted-foreground font-normal">(opcional)</span>
          </label>
          <select
            id="estado"
            name="estado"
            value={estado}
            onChange={(e) => setEstado(e.target.value)}
            className="w-full rounded-xl product-card-btn px-4 py-3 text-sm outline-none transition-all focus:ring-2 focus:ring-primary/20 appearance-none"
            style={{
              backgroundImage: `url("data:image/svg+xml;charset=US-ASCII,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8' fill='none'%3E%3Cpath d='M1 1.5L6 6.5L11 1.5' stroke='currentColor' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
              backgroundRepeat: "no-repeat",
              backgroundPosition: "right 1rem center",
              backgroundSize: "0.75em auto",
              paddingRight: "2.5rem",
            }}
          >
            <option value="">
              Sin especificar
            </option>
            <option value="nuevo">Nuevo (sellado, sin abrir)</option>
            <option value="como_nuevo">Como nuevo (usado pocas veces)</option>
            <option value="bueno">Bueno (señales de uso normal)</option>
            <option value="aceptable">Aceptable (marcas visibles, funcional)</option>
            <option value="para_piezas">Para piezas (no funciona o partes faltantes)</option>
          </select>
        </div>
      )}

      {/* Color (solo productos) */}
      {tipoSeleccionado === "producto" && (
        <div className="space-y-2 pt-2">
          <label htmlFor="color" className="text-sm font-medium text-foreground/80">
            Color <span className="text-muted-foreground font-normal">(opcional)</span>
          </label>
          <input
            type="text"
            id="color"
            name="color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            maxLength={40}
            placeholder="Ej: Rojo, Negro, Azul marino"
            className="w-full rounded-xl product-card-btn px-4 py-3 text-sm outline-none transition-all focus:ring-2 focus:ring-primary/20"
          />
        </div>
      )}

      {/* Ubicación con mapa */}
      <div className="space-y-2 pt-2">
        <label className="text-sm font-medium text-foreground/80">
          Ubicación {!isEdit && <span className="text-brand-texto font-medium text-xs ml-1">* obligatorio</span>}
        </label>
        {isEdit && (
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {locationCleared
              ? "Sin ubicación, esta publicación deja de salir en el mapa y entre lo que está cerca."
              : "La ubicación guardada se conserva si no tocas el mapa. Mueve el marcador solo si quieres cambiarla."}
          </p>
        )}
        <input type="hidden" name="remove_location" value={String(locationCleared)} />
        <input type="hidden" name="ubicacion_accion" value={accionUbicacion} />
        <input type="hidden" name="ubicacion_precision" value={precision} />
        <input type="hidden" name="ubicacion" value={locationData.address} />
        <input type="hidden" name="ubicacion_lat" value={locationData.lat || ""} />
        <input type="hidden" name="ubicacion_lng" value={locationData.lng || ""} />
        {!isEdit && (
          <p id="aviso-ubicacion" ref={avisoUbicacionRef} tabIndex={-1} className="text-xs text-muted-foreground" aria-live="polite">
            {vecesAnterior > 0 && hayPunto && mismoPunto(puntoActual, ubicacionAnterior ?? null)
              ? "Pusimos la ubicación de tu última publicación. Si esta es en otro lugar, cámbiala aquí."
              : esRenta ? TEXTOS_DE_RENTA.ubicacion : "Elige en el mapa dónde realizarás la entrega."}
          </p>
        )}
        {/* Se ofrece en vez de ponerse sola: «Publicar» está siempre a la vista y el mapa no. */}
        {!isEdit && ubicacionAnterior && !hayPunto && (
          <button
            type="button"
            onClick={() => {
              setLocationCleared(false);
              setLocationData({ lat: ubicacionAnterior.lat, lng: ubicacionAnterior.lng, address: ubicacionAnterior.etiqueta });
              setVecesAnterior((veces) => veces + 1);
              // El botón se va al tocarlo: sin esto, el teclado volvía al principio de la página.
              avisoUbicacionRef.current?.focus();
            }}
            className="min-h-11 w-full rounded-xl product-card-btn px-4 py-2 text-left text-sm font-medium text-foreground"
          >
            Usar la ubicación de tu última publicación
            <span className="block text-xs font-normal text-muted-foreground"> {ubicacionAnterior.etiqueta}</span>
          </button>
        )}
        <DeliveryMap
          key={vecesAnterior}
          showMapInitially
          initialLat={(vecesAnterior > 0 ? ubicacionAnterior?.lat : initialValues?.ubicacion_lat) ?? undefined}
          initialLng={(vecesAnterior > 0 ? ubicacionAnterior?.lng : initialValues?.ubicacion_lng) ?? undefined}
          initialAddress={(vecesAnterior > 0 ? ubicacionAnterior?.etiqueta : initialValues?.ubicacion) ?? undefined}
          precision={precision}
          decimalesAproximada={decimalesAproximada}
          controlEntreBuscadorYMapa={puedeConservarExacta ? (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p id={`${navigationId}-ubicacion-exacta`} className="text-sm font-medium text-foreground">Ubicación exacta</p>
                <p id={`${navigationId}-ubicacion-exacta-ayuda`} className="text-xs text-muted-foreground mt-0.5">
                  {precision === "exacta"
                    ? "Los compradores ven el punto revisado de este local. Puedes volver a ubicación aproximada."
                    : `Los compradores verán un área de ${textoTamanoAproximado(decimalesAproximada)}.`}
                </p>
              </div>
              <InterruptorFormulario
                activo={precision === "exacta"}
                onCambio={cambiarPrecision}
                etiquetaId={`${navigationId}-ubicacion-exacta`}
                descripcionId={`${navigationId}-ubicacion-exacta-ayuda`}
                disabled={loading}
              />
            </div>
          ) : undefined}
          onLocationChange={(lat, lng, address) => {
            setLocationCleared(lat === 0 && lng === 0 && address === "");
            setLocationData((p) => ({ ...p, lat, lng, address }));
            if (!mismoPunto({ lat, lng }, puntoGuardado)) {
              setPrecision("aproximada");
            }
            setUbicacionTocada(true);
          }}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 pb-4">

        {/* Tipo de entrega */}
        <div className="space-y-2">
          <label htmlFor="tipo_entrega" className="text-sm font-medium text-foreground/80">{esRenta ? TEXTOS_DE_RENTA.entrega : "Opciones de entrega"}</label>
          <select
            name="tipo_entrega"
            id="tipo_entrega"
            value={entregaALaVista}
            onChange={(e) => setEntrega(e.target.value)}
            className="w-full rounded-xl product-card-btn px-4 py-3 text-sm outline-none transition-all focus:ring-2 focus:ring-primary/20 appearance-none"
            style={{ backgroundImage: `url('data:image/svg+xml;charset=US-ASCII,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22292.4%22%20height%3D%22292.4%22%3E%3Cpath%20fill%3D%22%23666666%22%20d%3D%22M287%2069.4a17.6%2017.6%200%200%200-13-5.4H18.4c-5%200-9.3%201.8-12.9%205.4A17.6%2017.6%200%200%200%200%2082.2c0%205%201.8%209.3%205.4%2012.9l128%20127.9c3.6%203.6%207.8%205.4%2012.8%205.4s9.2-1.8%2012.8-5.4L287%2095c3.5-3.5%205.4-7.8%205.4-12.8%200-5-1.9-9.2-5.5-12.8z%22%2F%3E%3C%2Fsvg%3E')`, backgroundRepeat: 'no-repeat', backgroundPosition: 'right .7em top 50%', backgroundSize: '.65em auto' }}
          >
            {conservarEntrega && <option value="">{textoDeEntrega(entregaGuardada) ?? "Sin cambiar"}</option>}
            {opcionesDeEntrega.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Media Upload */}
      <div className="space-y-3 pt-2">
        <label className="text-sm font-medium text-foreground/80">
          Fotos y videos
        </label>
        <p className="text-xs text-muted-foreground">
          {`Hasta ${MAX_PRODUCT_MEDIA} fotos y videos en total. Cada video, de máximo ${VIDEO_MAX_SECONDS} segundos.`}
        </p>
        <p role="status" className={mediaLimitExceeded ? "text-sm text-muted-foreground" : "sr-only"}>
          {mediaLimitExceeded && `Máximo ${MAX_PRODUCT_MEDIA} archivos entre fotos y videos`}
        </p>
        <DndContext 
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <div className="flex gap-2 flex-wrap">
            <SortableContext 
              items={media.map(m => m.id)}
              strategy={rectSortingStrategy}
            >
              {media.map((item, i) => (
                <SortableMediaItem
                  key={item.id}
                  item={item}
                  index={i}
                  onRemove={() => removeMedia(i)}
                />
              ))}
            </SortableContext>
            
            <button
              type="button"
              disabled={!!preparing || cropperOpen || loading || uploading}
              onClick={openMediaPicker}
              className="w-20 h-20 rounded-xl border-2 border-dashed border-border/50 flex flex-col items-center justify-center text-muted-foreground hover:border-primary/40 hover:text-brand-texto transition-colors"
            >
              <ImagePlus className="w-5 h-5" />
              <span className="text-[10px] mt-0.5">Agregar</span>
            </button>
          </div>
        </DndContext>
        {preparing && <p role="status" aria-live="polite" className="text-xs text-muted-foreground">{preparing}</p>}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
          multiple
          className="hidden"
          onChange={handleImageSelect}
        />
      </div>

      {/* Crop modal — auto-opens for each queued file */}
      <ProductMediaCropper
        open={cropperOpen}
        mediaSrc={currentCropItem?.src ?? null}
        mediaType={currentCropItem?.isVideo ? "video" : "image"}
        originalFile={currentCropItem?.file}
        onCancel={handleCropCancel}
        onCropComplete={handleCropResult}
      />
    </form>

      <Dialog open={preguntaSinFoto} onOpenChange={setPreguntaSinFoto}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm" showClose={false}>
          <DialogHeader>
            <DialogTitle>¿Publicar sin foto?</DialogTitle>
            <DialogDescription>También puedes agregarla después, al editar tu publicación.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="secondary" size="lg" onClick={() => responderSinFoto(true)}>Publicar así</Button>
            <Button type="button" size="lg" onClick={() => responderSinFoto(false)}>Agregar foto</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* La misma pregunta que hace el gancho por los demás caminos de salida. */}
      <ConfirmacionCuenta
        open={preguntaSalir}
        onClose={() => setPreguntaSalir(false)}
        titulo="¿Salir sin guardar?"
        descripcion={SE_PIERDEN_LOS_CAMBIOS}
        cancelar="Seguir editando"
        confirmar="Salir sin guardar"
        botones="lg"
        pendiente={false}
        onConfirmar={() => { setPreguntaSalir(false); salir(); }}
        restaurarFoco={() => {
          if (focoAlVolver.current instanceof HTMLElement) focoAlVolver.current.focus();
        }}
      />
      {preguntaAlSalir}
    </>
  );
}
