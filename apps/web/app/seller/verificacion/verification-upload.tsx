"use client";

import { useEffect, useRef, useState } from "react";
import { reportarError } from "@/lib/observability/reportar";
import { registrarConsentimientoBiometrico } from "@/app/actions/consentimiento";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import type { Database } from "@/types/database.types";
import {
  Camera,
  ImagePlus,
  CheckCircle,
  Clock,
  XCircle,
  Bot,
  Trash2,
  AlertTriangle,
} from "lucide-react";
import { verifyDocument } from "@/app/actions/verify-document";
import { conTope, esTope } from "@/lib/auth/con-tope";
import { traducirError } from "@/lib/errores/traducir";
import { prepararDocumento } from "@/lib/verificacion/preparar-documento";
import { useBodyScrollLock } from "@/hooks/use-body-scroll-lock";
import { AvisoPrivacidadModal } from "@/components/legal/aviso-privacidad-modal";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { UNIVERSITY_COLORS, getContrastYIQ } from "@/lib/utils";

/**
 * Tipos que aceptamos como documento de identidad.
 *
 * La lista es EXACTAMENTE la del bucket (allowed_mime_types en
 * 20260320000017_storage_buckets.sql). Antes traia tambien heic, heif y jpg
 * "porque es lo que produce la camara de un iPhone", y era justo lo contrario:
 * el bucket los rechaza con un 415 y la persona acababa leyendo "mime type
 * image/heic is not supported" en ingles. Igualada la lista, el rechazo lo da la
 * validacion local, en espanol y diciendo que hay que elegir JPG o PNG.
 *
 * El resto —PDF, video, comprimidos— se rechaza por el mismo sitio: la IA que
 * revisa el documento solo entiende imagenes, y sin esta validacion un PDF
 * llegaba hasta el analisis para fallar alli, gastando la subida y sin decirle
 * nada util a la persona.
 */
const ALLOWED_DOCUMENT_TYPES = ["image/jpeg", "image/png", "image/webp"];

interface VerificationUploadProps {
  /** Si ya dejo constancia en una sesion anterior. El consentimiento no caduca al cerrar la pestana. */
  yaConsintio?: boolean;
  /** El Aviso que vale hoy. Se nombra, se abre y se registra el mismo. */
  avisoVersion: string;
  userId: string;
  verification: {
    selfie_url?: string | null;
    selfie_verified?: boolean;
    id_front_url?: string | null;
    id_back_url?: string | null;
    id_verified?: boolean;
    phone_verified?: boolean;
    current_level?: string;
  } | null;
  sellerVerification: {
    /**
     * La fila concreta que esta pantalla escribe.
     *
     * `user_id` NO es unico en seller_verification: el historial multi-fila es
     * el diseno y la pagina lee la mas reciente. Escribir con `.eq("user_id")`
     * tocaba TODAS las filas del vendedor, asi que subir una selfie resucitaba
     * en la cola del panel una solicitud vieja ya rechazada —con su
     * reviewer_note y su reviewed_at de entonces, que el admin ni puede limpiar
     * porque esas dos columnas no estan en su GRANT—.
     */
    id: string;
    status?: string;
    ine_front_url?: string | null;
    ine_back_url?: string | null;
    selfie_url?: string | null;
    document_type?: string | null;
    university_name?: string | null;
    /** Lo que escribio el equipo al rechazarla; null si no dejo motivo. */
    motivo_rechazo?: string | null;
  } | null;
}

const UNIVERSITIES = [
  "BUAP",
  "UDLAP",
  "UPAEP",
  "Tecnológico de Monterrey",
  "Universidad Iberoamericana",
  "Universidad Anáhuac",
  "UVM",
  "UMAD",
  "UVP",
];

type TipoDocumento = "INE" | "Credencial Universitaria";

/** Las tres ranuras de documento. El orden es el de la pantalla. */
type ClaveDocumento = "selfie" | "ine_front" | "ine_back";

const CLAVES_DOCUMENTO: readonly ClaveDocumento[] = ["selfie", "ine_front", "ine_back"];

/** Como se nombra el destino en la confirmacion de cambio. */
const NOMBRE_DEL_TIPO: Record<TipoDocumento, string> = {
  INE: "INE oficial",
  "Credencial Universitaria": "credencial universitaria",
};

interface RanuraDocumento {
  key: ClaveDocumento;
  label: string;
  accept: string;
}

/**
 * La ruta dentro del bucket, a partir de lo que guarda la columna.
 *
 * Las columnas de las dos tablas no guardan lo mismo: unas traen la ruta
 * limpia y otras una URL completa con el nombre del bucket y su query firmada.
 * Pasarle a Storage lo segundo no borra nada ni da error —simplemente no
 * encuentra el objeto— y el archivo se queda en el bucket para siempre.
 */
function rutaEnElBucket(valor: string): string {
  const partes = valor.split("verification-documents/");
  const cruda = partes.length > 1 && partes[1] ? partes[1] : valor;
  return cruda.split("?")[0] ?? cruda;
}

/**
 * Si ya estan todas las fotos que pide el tipo de documento elegido.
 *
 * Existe para que el analisis se dispare UNA vez, con el juego completo. El
 * codigo anterior lo lanzaba al subir la foto frontal, o sea con la selfie y el
 * reverso normalmente sin subir: la IA no podia cotejar nada y el veredicto
 * acababa degradado a revision manual despues de haber gastado la llamada.
 *
 * Solo decide CUANDO llamar. Las rutas ya no viajan al servidor —la accion las
 * lee de la fila— porque mandarlas desde el cliente permitia hacer que el
 * modelo analizara unas imagenes distintas de las que ve el moderador.
 */
function estanTodasLasFotos(
  rutas: Record<ClaveDocumento, string | null>,
  requeridas: readonly ClaveDocumento[],
): boolean {
  return requeridas.every((clave) => Boolean(rutas[clave]));
}

/** El mensaje que le toca a una excepcion de red o de tope. */
function mensajeDeExcepcion(err: unknown, trasTope: string): string {
  return esTope(err)
    ? trasTope
    : "No pudimos completar la solicitud. Revisa tu conexión e intenta de nuevo.";
}

const FILA_PERDIDA =
  "No encontramos tu verificación. Recarga la pantalla e intenta de nuevo.";

/** Sin saber el estado no se sabe si hay que preguntar, asi que no se toca nada. */
const ESTADO_SIN_COMPROBAR =
  "No pudimos comprobar cómo va tu verificación, así que no cambiamos nada. Intenta de nuevo. Si sigue igual, sal de esta pantalla y vuelve a entrar.";

/** La solicitud cambio de estado entre la lectura y el guardado, asi que no se escribio nada. */
const ESTADO_CAMBIADO =
  "Tu verificación cambió mientras guardábamos, así que no la tocamos. Arriba ves cómo quedó.";

/** Cada persona tiene una sola solicitud por decidir (20261231004300): la segunda contesta este código. */
const YA_HAY_SOLICITUD = "23505";

const YA_RECIBIDA =
  "Ya recibimos tu solicitud, quizá desde otro dispositivo, así que no abrimos otra. Revisa aquí si falta alguna foto.";

/** Lo que la pantalla lee de la solicitud justo antes de escribirla. */
type SolicitudLeida = Pick<
  Database["public"]["Tables"]["seller_verification"]["Row"],
  "status" | "selfie_url" | "ine_front_url" | "ine_back_url"
>;

/** Antes de la primera foto no hay fila: ni estado que pisar ni fotos que retirar. */
const SIN_SOLICITUD: SolicitudLeida = {
  status: null,
  selfie_url: null,
  ine_front_url: null,
  ine_back_url: null,
};

/**
 * El filtro para que una escritura solo pise el estado que leyo la pantalla.
 *
 * Las tres devuelven la fila a 'pending'. Sin el, una aprobacion que llegaba
 * justo antes de guardar se perdia sin preguntar. Hay filas antiguas sin estado,
 * y en SQL eso se pide con IS.
 */
function soloSiSigue({ status }: SolicitudLeida): ["status", "eq" | "is", string] {
  return status === null ? ["status", "is", "null"] : ["status", "eq", status];
}

/** Las rutas de esas fotos en el bucket, sin las ranuras vacias. */
function rutasDe(
  solicitud: Omit<SolicitudLeida, "status">,
  claves: readonly ClaveDocumento[],
): string[] {
  return claves
    .map((clave) => solicitud[`${clave}_url` as const])
    .filter((valor): valor is string => Boolean(valor))
    .map(rutaEnElBucket);
}

/**
 * El resultado de una escritura de esta pantalla.
 *
 * `aplicado` mira SOLO si la fila se escribio, porque la base es la que manda.
 * El comentario anterior decia que "si el descarte fallo, el tipo y la
 * universidad no se mueven" y era falso: el UPDATE ya habia escrito
 * document_type y university_name antes de que el borrado del bucket lanzara, y
 * la pantalla se quedaba con el tipo viejo sobre una fila que decia otro.
 *
 * Y el aviso de almacenamiento viaja APARTE del error a proposito: un fallo
 * parcial del bucket pintaba a la vez el recuadro rojo de "alguna no pudo
 * borrarse" y el aviso de "Eliminamos tus imágenes", que se contradicen en la
 * misma pantalla. Quien llama elige UN solo mensaje.
 */
interface ResultadoEscritura {
  /** true cuando el UPDATE se aplico. Es el punto de compromiso. */
  aplicado: boolean;
  /** Por que no se aplico. null cuando si se aplico. */
  error: string | null;
  /** El bucket se quedo con basura. Independiente de `aplicado`. */
  avisoAlmacenamiento: string | null;
}

export function VerificationUpload({
  userId,
  verification,
  sellerVerification,
  yaConsintio = false,
  avisoVersion,
}: VerificationUploadProps) {
  // Consentimiento expreso para datos biometricos (LFPDPPP art. 8).
  //
  // Nace DESMARCADA a proposito, y esa es la parte importante: el articulo 8
  // exige consentimiento expreso para datos sensibles, y una casilla marcada
  // por defecto no lo es. Si ya consintio antes, no se le vuelve a pedir.
  const [consiente, setConsiente] = useState(yaConsintio);
  const [guardandoConsentimiento, setGuardandoConsentimiento] = useState(false);
  /** La ranura cuya foto se esta preparando, antes de subirla. */
  const [preparando, setPreparando] = useState<ClaveDocumento | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const montadoRef = useRef(true);
  const preparacionRef = useRef<AbortController | null>(null);
  const uploadInFlightRef = useRef(false);

  /**
   * El id de la fila de seller_verification que esta pantalla escribe.
   *
   * Vive en un ref y no solo en la prop porque la prop unicamente cambia cuando
   * aterriza `router.refresh()`, y nadie lo espera: en movil, sin fila previa,
   * se subia la selfie (INSERT, fila A) y al subir el frente la prop seguia en
   * null, asi que salia un SEGUNDO INSERT (fila B). Quedaban dos filas con el
   * mismo prefijo de rutas, la pantalla las presentaba como completas y un
   * cambio de tipo posterior borraba del bucket objetos que la otra fila seguia
   * referenciando.
   */
  const filaIdRef = useRef<string | null>(sellerVerification?.id ?? null);

  /**
   * Los `blob:` que ha creado esta pantalla, por ranura.
   *
   * URL.createObjectURL retiene el archivo hasta que alguien lo revoca: sin
   * este registro, cada resubida dejaba una copia entera de la foto viva en
   * memoria durante el resto de la sesion.
   */
  const urlsDeObjetoRef = useRef<Record<string, string>>({});

  const [docType, setDocType] = useState<TipoDocumento>(
    sellerVerification?.document_type === "Credencial Universitaria"
      ? "Credencial Universitaria"
      : "INE"
  );
  const [university, setUniversity] = useState<string>(
    sellerVerification?.university_name || "BUAP"
  );

  /**
   * Lo que espera confirmacion, si hay algo.
   *
   * La variante "foto" existe porque la papelera degradaba una verificacion
   * APROBADA sin preguntar: quitar una foto devuelve la fila a 'pending' —la
   * policy del solicitante lo exige— y con ella se va el acceso al feed de la
   * universidad, pero el aviso de "tu verificación aprobada volverá a revisión"
   * solo aparecia al cambiar de tipo.
   */
  const [cambioPendiente, setCambioPendiente] = useState<
    | { destino: "tipo"; tipo: TipoDocumento }
    | { destino: "universidad"; universidad: string }
    | { destino: "foto"; clave: ClaveDocumento; leido: SolicitudLeida }
    | { destino: "subida"; clave: ClaveDocumento; file: Blob; leido: SolicitudLeida }
    | null
  >(null);
  const [descartando, setDescartando] = useState(false);
  const [avisoAbierto, setAvisoAbierto] = useState(false);

  /**
   * Lo que esta pantalla ya cambio y el servidor todavia no ha contado.
   *
   * Hace falta porque `router.refresh()` tarda: sin esta capa, al descartar las
   * fotos las props seguian trayendo las rutas viejas durante un par de
   * fotogramas y la pantalla decia "Subido correctamente" de imagenes que ya
   * estaban borradas, con el boton de eliminar incluido.
   */
  const [rutasLocales, setRutasLocales] = useState<Record<string, string | null>>({});

  /**
   * El estado que leyo `leerSolicitud`, y la prop que habia entonces. Vale hasta
   * que el servidor mande otra fila: desde ahi manda ella.
   */
  const [estadoLeido, setEstadoLeido] = useState<{
    fila: VerificationUploadProps["sellerVerification"];
    status: string;
  }>();

  const router = useRouter();
  const supabase = createClient();

  function rutaEfectiva(clave: ClaveDocumento, deLaFila: string | null | undefined): string | null {
    // `clave in rutasLocales` y no `?? `: el descarte guarda null a proposito, y
    // con `??` ese null se confundiria con "no hay nada local" y la imagen ya
    // borrada volveria a darse por subida.
    if (clave in rutasLocales) return rutasLocales[clave] ?? null;
    return deLaFila ?? null;
  }

  /**
   * Los documentos de ESTE tramite: la fila de seller_verification.
   *
   * Se distinguen de los de trust_level_verification porque son los unicos que
   * esta pantalla puede borrar del bucket y los unicos que la revision puede
   * analizar —la accion lee las tres columnas de ESTA fila—. Sin la distincion,
   * el cambio de tipo prometeria borrar fotos de otro tramite que no le
   * pertenecen.
   */
  const docsPropios: Record<ClaveDocumento, string | null> = {
    selfie: rutaEfectiva("selfie", sellerVerification?.selfie_url),
    ine_front: rutaEfectiva("ine_front", sellerVerification?.ine_front_url),
    ine_back: rutaEfectiva("ine_back", sellerVerification?.ine_back_url),
  };

  /**
   * El respaldo de trust_level_verification: SOLO para previsualizar.
   *
   * Antes entraba con un `??` en el mismo dato del que sale el estado de la
   * ranura, y ese `??` REACTIVABA el respaldo en cuanto el descarte ponia
   * docsPropios a null: las tarjetas volvian a decir "Subido correctamente",
   * aparecia la papelera y al tocarla contestaba "Este documento no se puede
   * eliminar desde aquí", mientras el aviso de al lado decia "Eliminamos tus
   * imágenes. Vuelve a subirlas". Ahora el estado "subido" sale SOLO de
   * docsPropios y el respaldo se anuncia en pantalla como lo que es.
   */
  const docsDeRespaldo: Record<ClaveDocumento, string | null> = {
    selfie: verification?.selfie_url ?? null,
    ine_front: verification?.id_front_url ?? null,
    ine_back: verification?.id_back_url ?? null,
  };

  /** Lo que se le manda firmar a Storage para pintar cada ranura. */
  const rutasParaPrevisualizar: Record<ClaveDocumento, string | null> = {
    selfie: docsPropios.selfie ?? docsDeRespaldo.selfie,
    ine_front: docsPropios.ine_front ?? docsDeRespaldo.ine_front,
    ine_back: docsPropios.ine_back ?? docsDeRespaldo.ine_back,
  };

  const haySubidasPropias = CLAVES_DOCUMENTO.some((clave) => Boolean(docsPropios[clave]));

  const [previews, setPreviews] = useState<Record<string, string | null>>({});

  useEffect(() => {
    async function loadPreviews() {
      const p: Record<string, string | null> = {};
      for (const [key, path] of Object.entries(rutasParaPrevisualizar)) {
        if (path) {
          const { data } = await supabase.storage
            .from("verification-documents")
            .createSignedUrl(rutaEnElBucket(path), 60 * 60);
          if (data) {
            p[key] = data.signedUrl;
          }
        }
      }
      setPreviews(prev => ({ ...prev, ...p }));
    }
    loadPreviews();
  }, [
    rutasParaPrevisualizar.selfie,
    rutasParaPrevisualizar.ine_front,
    rutasParaPrevisualizar.ine_back,
  ]);

  // El servidor manda en cuanto contesta: si el refresh trae una fila —la que
  // acabamos de crear, o una abierta desde otra pestana— su id sustituye al que
  // llevabamos, y asi la pantalla se autocorrige sin que nadie la toque.
  useEffect(() => {
    const idDeLaProp = sellerVerification?.id;
    if (idDeLaProp) filaIdRef.current = idDeLaProp;
  }, [sellerVerification?.id]);

  // Al desmontar se sueltan los blob: que queden. Sin esto, salir de la
  // pantalla se llevaba consigo las fotos retenidas en memoria.
  useEffect(() => {
    const registro = urlsDeObjetoRef;
    montadoRef.current = true;
    return () => {
      montadoRef.current = false;
      for (const url of Object.values(registro.current)) URL.revokeObjectURL(url);
    };
  }, []);

  /** Pinta al instante lo que se acaba de subir, soltando el blob anterior de esa ranura. */
  function mostrarVistaLocal(clave: ClaveDocumento, file: Blob) {
    // Fuera de la pantalla ya no hay quien suelte el blob.
    if (!montadoRef.current) return;
    const anterior = urlsDeObjetoRef.current[clave];
    if (anterior) URL.revokeObjectURL(anterior);
    const nueva = URL.createObjectURL(file);
    urlsDeObjetoRef.current = { ...urlsDeObjetoRef.current, [clave]: nueva };
    setPreviews((prev) => ({ ...prev, [clave]: nueva }));
  }

  /** Quita las vistas de esas ranuras y suelta sus blob: si los habia. */
  function olvidarVistaLocal(claves: readonly ClaveDocumento[]) {
    const aOlvidar = new Set<string>(claves);
    const registro = urlsDeObjetoRef.current;
    for (const [clave, url] of Object.entries(registro)) {
      if (aOlvidar.has(clave)) URL.revokeObjectURL(url);
    }
    urlsDeObjetoRef.current = Object.entries(registro).reduce<Record<string, string>>(
      (conservadas, [clave, url]) =>
        aOlvidar.has(clave) ? conservadas : { ...conservadas, [clave]: url },
      {},
    );
    setPreviews((prev) => ({
      ...prev,
      ...claves.reduce<Record<string, string | null>>(
        (vacias, clave) => ({ ...vacias, [clave]: null }),
        {},
      ),
    }));
  }

  const status =
    (estadoLeido?.fila === sellerVerification ? estadoLeido : sellerVerification)?.status ?? "none";

  /**
   * Lee la solicitud justo antes de un cambio que quita la insignia.
   *
   * La prop la trae como estaba al abrir la pantalla: a quien se la aprobaban con
   * ella abierta se le iba la insignia sin que nadie le preguntara. Las fotos se
   * leen por lo mismo: pudieron cambiar desde otro telefono. Null es que no se
   * pudo saber; sin fila todavia no hay nada que leer.
   */
  async function leerSolicitud(): Promise<SolicitudLeida | null> {
    const filaId = filaIdRef.current;
    if (!filaId) return SIN_SOLICITUD;
    try {
      const { data, error: dbError } = await conTope(
        (async () =>
          await supabase
            .from("seller_verification")
            .select("status, selfie_url, ine_front_url, ine_back_url")
            .eq("id", filaId)
            .maybeSingle())(),
      );
      if (dbError || !data) return null;
      setEstadoLeido({ fila: sellerVerification, status: data.status ?? "none" });
      return data;
    } catch {
      return null;
    }
  }

  /**
   * Que decir cuando el guardado toco 0 filas. Si el estado ya no es el leido, la
   * pantalla se pone al dia y lo dice; si es el mismo, vale `siNo`.
   */
  async function porQueNoSeGuardo(leido: SolicitudLeida, siNo: string): Promise<string> {
    const ahora = await leerSolicitud();
    if (!ahora || ahora.status === leido.status) return siNo;
    router.refresh();
    return ESTADO_CAMBIADO;
  }

  /**
   * Las fotos que nombran las solicitudes de la persona; null si no se pudo saber.
   *
   * Se miran todas y no solo la de esta pantalla: las rutas eran fijas, y dos
   * solicitudes pueden nombrar la misma foto.
   */
  async function fotosNombradas(): Promise<ReadonlySet<string> | null> {
    try {
      const { data, error: dbError } = await conTope(
        (async () =>
          await supabase
            .from("seller_verification")
            .select("selfie_url, ine_front_url, ine_back_url")
            .eq("user_id", userId))(),
      );
      if (dbError || !data) return null;
      return new Set(data.flatMap((solicitud) => rutasDe(solicitud, CLAVES_DOCUMENTO)));
    } catch {
      return null;
    }
  }

  const getDocsConfig = (): readonly RanuraDocumento[] => {
    if (docType === "Credencial Universitaria") {
      return [
        { key: "selfie", label: "Selfie", accept: "image/*" },
        { key: "ine_front", label: "Credencial (frente)", accept: "image/*" },
        { key: "ine_back", label: "Credencial (reverso)", accept: "image/*" },
      ];
    }
    return [
      { key: "selfie", label: "Selfie", accept: "image/*" },
      { key: "ine_front", label: "INE (frente)", accept: "image/*" },
      { key: "ine_back", label: "INE (reverso)", accept: "image/*" },
    ];
  };

  // BUG-VERIF-IA (27-sep): con cualquier `pending` el aviso decia "En revision
  // manual" aunque faltara una foto, y la IA solo corre con las 3. Quien
  // reenvio sin el reverso creyo que ya estaba en revision.
  const fotosQueFaltan = getDocsConfig()
    .filter((ranura) => !docsPropios[ranura.key])
    .map((ranura) => ranura.label.toLowerCase());

  /**
   * Nada de tipo ni de universidad se mueve mientras haya algo en vuelo.
   *
   * No es solo cosmetico: a mitad de una subida o de un analisis, cambiar el
   * tipo reescribe document_type de la misma fila que el servidor esta a punto
   * de actualizar, y el veredicto quedaria colgado del documento equivocado —
   * la base diciendo "credencial universitaria" sobre un INE ya analizado.
   *
   * Con la confirmacion abierta tampoco se mueve nada: sin `cambioPendiente`
   * aqui, el Tab desde "Sí, eliminar y cambiar" alcanzaba los botones de tipo
   * de detras —que seguian habilitados— y un Enter ahi llamaba a
   * pedirCambioDeTipo y cambiaba el DESTINO del dialogo que la persona tenia
   * abierto delante.
   */
  const bloqueado =
    preparando !== null ||
    uploading !== null ||
    isAnalyzing ||
    descartando ||
    cambioPendiente !== null;

  /**
   * Un solo mensaje por operacion.
   *
   * El fallo parcial del bucket pintaba su recuadro rojo a la vez que el aviso
   * de exito, y los dos textos se contradecian en la misma pantalla.
   */
  function pintarResultado(resultado: ResultadoEscritura, avisoDeExito: string) {
    if (resultado.error) {
      setNotice("");
      setError(resultado.error);
      return;
    }
    if (resultado.avisoAlmacenamiento) {
      setNotice("");
      setError(resultado.avisoAlmacenamiento);
      return;
    }
    setError("");
    setNotice(avisoDeExito);
  }

  /**
   * Sube la foto. Si falla o pasa el tope, la retira cuando termine: ya no la
   * seguiria ningun guardado, asi que no la nombraria nadie.
   */
  async function subirFoto(path: string, file: Blob) {
    const subiendo = supabase.storage
      .from("verification-documents")
      .upload(path, file, { contentType: file.type });
    let subida = false;
    try {
      const { error: uploadError } = await conTope(subiendo);
      subida = !uploadError;
      return uploadError;
    } finally {
      if (!subida) limpiarAlTerminar(subiendo, [path]);
    }
  }

  /**
   * Prepara la foto elegida y la sube. Al bucket nunca va el archivo original.
   *
   * Se prepara antes de leer el estado y de preguntar por la insignia: una foto
   * que no sirve se rechaza sin preguntar.
   */
  async function elegirFoto(key: ClaveDocumento, file: File) {
    if (uploadInFlightRef.current) return;
    // Manda la ultima que se elige: la que se estuviera preparando se deja.
    preparacionRef.current?.abort();
    setPreparando(null);
    setError("");
    setNotice("");

    // Sin consentimiento no se sube nada. La comprobacion tambien esta en el
    // servidor (app/actions/verify-document.ts): una casilla solo de cliente
    // se salta con la consola abierta, y aqui lo que se trata son datos
    // biometricos.
    if (!consiente) {
      setError(
        "Antes de subir tus documentos necesitas aceptar el tratamiento de tus datos biométricos.",
      );
      return;
    }

    // `accept="image/*"` es una sugerencia al selector de archivos del sistema,
    // no una validacion: se puede arrastrar un PDF, un video o un .zip y subirlo
    // igual. Aqui se rechaza antes de gastar la subida, y con un mensaje que
    // dice que hacer en vez de un error de Storage en ingles.
    //
    // El HEIC del iPhone cae por aqui, y es a proposito: el bucket no lo admite,
    // asi que dejarlo pasar solo cambiaba este texto por un 415 sin traducir.
    if (!ALLOWED_DOCUMENT_TYPES.includes(file.type)) {
      setError(
        "Ese archivo no tiene un formato que podamos revisar. Elige una foto en JPG o PNG (también aceptamos WEBP) — no un PDF ni un documento. Si tu iPhone la guardó en HEIC, ponlo en «Más compatible» en Ajustes › Cámara › Formatos y vuelve a tomarla."
      );
      return;
    }

    const turno = new AbortController();
    preparacionRef.current = turno;
    setPreparando(key);
    let foto: Blob | null = null;
    try {
      foto = await prepararDocumento(file, turno.signal);
    } catch (fallo) {
      // No se reporta: el error sale de la foto de la persona.
      if (!turno.signal.aborted) {
        setError(traducirError(fallo, "No pudimos preparar la foto. Intenta de nuevo o elige otra."));
      }
    }
    if (turno.signal.aborted) return;
    // Si se acabo el tiempo, que el telefono no siga abriendola.
    turno.abort();
    setPreparando(null);
    if (foto) await handleUpload(key, foto);
  }

  /**
   * Sube una foto ya preparada. `confirmado` es lo que se habia leido al
   * preguntar, si la persona ya dijo que si.
   */
  async function handleUpload(key: ClaveDocumento, file: Blob, confirmado?: SolicitudLeida) {
    if (uploadInFlightRef.current) return;
    uploadInFlightRef.current = true;
    setUploading(key);
    try {

    // Subir una foto devuelve la fila a 'pending', y con eso se va la insignia.
    // Se lee con el candado ya puesto: un segundo toque no sube otra vez, y el
    // finally lo suelta tambien si se pregunta o si no se pudo leer. Con la
    // pregunta ya confirmada, vale lo que ella decia.
    const leido = confirmado ?? (await leerSolicitud());
    if (!leido) {
      setError(ESTADO_SIN_COMPROBAR);
      return;
    }
    if (leido.status === "approved" && !confirmado) {
      setCambioPendiente({ destino: "subida", clave: key, file, leido });
      return;
    }

    // Una ruta NUEVA en cada subida: la foto que la solicitud ya tiene no se toca
    // hasta que la fila apunte a esta. Con una fija, subir la reemplazaba aunque
    // despues no se guardara nada.
    //
    // La anterior se retira al guardar; dejarlas fue lo que junto 23 archivos para
    // 3 verificaciones. Sin extension: el tipo real viaja en contentType.
    const path = `${userId}/${key}-${crypto.randomUUID()}`;
    const uploadError = await subirFoto(path, file);

    if (uploadError) {
      // Storage contesta en ingles y con jerga —"mime type image/heic is not
      // supported"—, y este era el unico setError del archivo que llegaba sin
      // traducir. El detalle no se pierde: va a Sentry, que es donde sirve.
      reportarError(uploadError, {
        tags: { action: "verification_upload" },
        extra: { ranura: key, tipoDeArchivo: file.type, tamanoBytes: file.size },
      });
      setError(
        "No pudimos subir la foto. Revisa tu conexión e inténtalo de nuevo con una imagen en JPG o PNG.",
      );
      return;
    }

    // Record<string, string> ensanchaba todo el payload —incluido status— a
    // string, y con el generic puesto eso ya no cuela. El tipo Update de la
    // tabla ademas comprueba los nombres de las tres columnas de URL.
    const updates: Database["public"]["Tables"]["seller_verification"]["Update"] = {};
    if (key === "selfie") updates.selfie_url = path;
    if (key === "ine_front") updates.ine_front_url = path;
    if (key === "ine_back") updates.ine_back_url = path;

    // Actualizamos DB inicialmente como pending
    const payload: Database["public"]["Tables"]["seller_verification"]["Update"] = {
      ...updates,
      status: "pending",
      document_type: docType,
      university_name: docType === "Credencial Universitaria" ? university : null,
      submitted_at: new Date().toISOString(),
    };

    // Se escribe por `id`, nunca por `user_id`: esa fila es la unica que este
    // tramite tiene, y un UPDATE por user_id tocaba tambien las solicitudes
    // viejas del historial y las devolvia a la cola del panel.
    //
    // El id sale del ref y no de la prop porque la prop no cambia hasta que
    // aterriza el refresh: leerla era lo que abria una segunda fila al subir la
    // segunda foto.
    const filaId = filaIdRef.current;
    const guardando = (async () => filaId
      ? await supabase
          .from("seller_verification")
          .update(payload)
          .eq("id", filaId)
          .filter(...soloSiSigue(leido))
          .select("id")
      : await supabase.from("seller_verification").insert({
          user_id: userId,
          ...payload,
        }).select("id"))();
    // Se guarde o no, una de las dos sobra: la anterior o la nueva. Lo dice la base
    // y no la respuesta, que se pudo perder con el guardado ya hecho.
    limpiarAlTerminar(guardando, [path, ...rutasDe(leido, [key])]);
    const { data: filas, error: dbError } = await conTope(guardando);

    // El refresh trae la solicitud que ya habia, y las fotos que falten van a esa.
    if (dbError?.code === YA_HAY_SOLICITUD) {
      setNotice(YA_RECIBIDA);
      router.refresh();
      return;
    }

    const filaAfectada = filas?.[0]?.id ?? null;

    // Un UPDATE de 0 filas NO es un error en PostgREST. Sin esta comprobacion se
    // seguia adelante igual: se llamaba a la IA y quedaba un objeto subido al
    // bucket sin ninguna fila que lo referenciara.
    if (dbError || !filaAfectada) {
      setError(
        dbError
          ? "No se pudo guardar el documento. Intenta de nuevo."
          : await porQueNoSeGuardo(leido, FILA_PERDIDA),
      );
      return;
    }

    // El id se guarda ANTES de cualquier otra cosa: es lo que impide que la
    // siguiente foto, con la prop todavia en null, abra una fila nueva.
    filaIdRef.current = filaAfectada;

    // El apunte local va ANTES del analisis: el disparo mira el juego completo
    // de fotos, y si esperara al `router.refresh()` la que se acaba de subir
    // todavia no contaria — con lo que la ultima que falta nunca completaria el
    // juego y el analisis no arrancaria jamas.
    setRutasLocales((prev) => ({ ...prev, [key]: path }));
    mostrarVistaLocal(key, file);

    const rutasTrasSubir: Record<ClaveDocumento, string | null> = {
      selfie: key === "selfie" ? path : docsPropios.selfie,
      ine_front: key === "ine_front" ? path : docsPropios.ine_front,
      ine_back: key === "ine_back" ? path : docsPropios.ine_back,
    };

    if (!estanTodasLasFotos(rutasTrasSubir, getDocsConfig().map((ranura) => ranura.key))) {
      setNotice("Documento guardado. Sube las fotos que faltan y revisaremos tu identidad.");
      router.refresh();
      return;
    }

    setIsAnalyzing(true);
    // Sin rutas: la accion las lee de la fila. Mandarlas desde el cliente
    // permitia hacer que el modelo analizara unas imagenes distintas de las que
    // acaba viendo el moderador. La fila esta al dia aunque la prop este vieja,
    // porque el UPDATE de arriba ya escribio la columna de esta foto.
    const result = await conTope(verifyDocument(
      docType,
      docType === "Credencial Universitaria" ? university : null,
    ));

    if (!result.success && result.error) {
      setError(result.error);
    } else if (result.documentosPendientes && result.documentosPendientes.length > 0) {
      // La fila no tenia las tres columnas aunque esta pantalla las diera por
      // puestas. No se anuncia revision manual: lo que toca es subir lo que
      // falta, porque el trigger de aprobacion exige las tres URLs.
      setNotice("Documento guardado. Sube las fotos que faltan y revisaremos tu identidad.");
    } else if (result.success && (result.fallback || result.status === "pending")) {
      setNotice("Recibimos tu identificación. Nuestro equipo la va a revisar.");
    } else if (result.success) {
      setNotice("Análisis terminado. Actualizando el estado de tu verificación.");
    }

    router.refresh();
    } catch (err) {
      setError(
        mensajeDeExcepcion(
          err,
          "La solicitud tardó demasiado. Comprueba el estado antes de volver a subir el documento.",
        ),
      );
      router.refresh();
    } finally {
      uploadInFlightRef.current = false;
      setUploading(null);
      setIsAnalyzing(false);
    }
  }

  /**
   * Borra del bucket y dice si ya no queda nada de lo que se pidio borrar.
   *
   * `.remove()` NO devuelve error cuando la RLS lo bloquea: contesta 200 con la
   * lista de lo que si borro, y un objeto que la policy no deja ver simplemente
   * no viene en esa lista. Comprobar solo `error` es lo que dejaba huerfanos en
   * el bucket sin que nadie se enterara.
   */
  async function borrarDelBucket(rutas: readonly string[]): Promise<boolean> {
    if (rutas.length === 0) return true;
    const { data, error: storageError } = await conTope(
      supabase.storage.from("verification-documents").remove([...rutas]),
    );
    if (storageError) return false;
    const borradas = new Set((data ?? []).map((objeto) => objeto.name));
    const faltantes = rutas.filter((ruta) => !borradas.has(ruta));
    if (faltantes.length === 0) return true;
    // Esa misma omision tampoco distingue "la policy lo bloqueo" de "ya no
    // estaba": la purga de documentos a los 90 dias (20260825000001) se lleva
    // los objetos, y borrar algo que la purga ya se habia llevado sacaba un
    // recuadro rojo alarmante sobre algo que estaba bien. Asi que se le
    // pregunta al bucket, y solo es fracaso si el objeto sigue ahi.
    return await ningunoSigueEnElBucket(faltantes);
  }

  /**
   * Borra del bucket, de esas fotos, las que ninguna solicitud nombra.
   *
   * Dice si ya no queda ninguna de las pedidas. Sin poder leer las solicitudes no
   * borra nada: una foto suelta la recoge la purga, y una borrada no vuelve.
   */
  async function retirarLasQueSobran(rutas: readonly string[]): Promise<boolean> {
    const nombradas = await fotosNombradas();
    const sobran = nombradas ? rutas.filter((ruta) => !nombradas.has(ruta)) : [];
    const limpio = await borrarDelBucket(sobran);
    return limpio && sobran.length === rutas.length;
  }

  /**
   * Cuando termine lo que va en camino, retira de esas fotos las que sobren.
   *
   * Se espera aunque la pantalla ya no lo haga: pasado el tope, la subida o el
   * guardado todavia pueden llegar. Va de fondo y no avisa si falla: la persona no
   * puede hacer nada con eso, y la purga vacia la carpeta entera cuando sus
   * solicitudes quedan resueltas.
   */
  function limpiarAlTerminar(enCamino: Promise<unknown>, rutas: readonly string[]) {
    const limpiar = () => retirarLasQueSobran(rutas);
    void enCamino.then(limpiar, limpiar).catch(() => false);
  }

  /**
   * true cuando ninguna de esas rutas existe ya en el bucket.
   *
   * Se pregunta por cada objeto con su propio `search` en vez de listar la
   * carpeta entera: una lista paginada que no llegara hasta el objeto lo daria
   * por ido sin haberlo mirado, que es el mismo fallo silencioso al que esta
   * comprobacion viene a responder.
   */
  async function ningunoSigueEnElBucket(rutas: readonly string[]): Promise<boolean> {
    for (const ruta of rutas) {
      const corte = ruta.lastIndexOf("/");
      const carpeta = corte < 0 ? "" : ruta.slice(0, corte);
      const nombre = ruta.slice(corte + 1);
      const { data, error: listError } = await conTope(
        supabase.storage
          .from("verification-documents")
          .list(carpeta, { limit: 100, search: nombre }),
      );
      // Sin respuesta no hay evidencia de que el objeto se haya ido, y dar por
      // limpio lo que no se pudo comprobar es justo lo que no queremos repetir.
      if (listError || !data) return false;
      // `search` filtra por parecido, asi que el nombre se compara exacto.
      if (data.some((objeto) => objeto.name === nombre)) return false;
    }
    return true;
  }

  /**
   * Pide quitar una foto, pasando por la confirmacion si el tramite esta aprobado.
   *
   * El guard de `bloqueado` vive aqui y no en el trabajo de verdad porque
   * `bloqueado` incluye tener la confirmacion abierta: si estuviera dentro,
   * confirmar el borrado no haria nada.
   */
  async function pedirBorradoDeFoto(clave: ClaveDocumento) {
    if (bloqueado) return;
    setError("");
    setNotice("");

    // Solo se puede borrar el archivo si quien lo referencia es la fila de
    // seller_verification: es la unica tabla que este componente escribe. El
    // boton no se pinta en los demas casos, asi que aqui solo queda callarse.
    if (!docsPropios[clave]) return;

    // Quitar una foto devuelve la fila a 'pending' —la policy del solicitante lo
    // exige—, o sea que una verificacion aprobada pierde su aprobacion. Eso se
    // pregunta, no se hace de callado al primer toque en la papelera.
    setUploading(clave); // Igual que borrarFoto: bloquea el UI mientras se lee
    const leido = await leerSolicitud();
    setUploading(null);
    if (!leido) {
      setError(ESTADO_SIN_COMPROBAR);
      return;
    }
    if (leido.status === "approved") {
      setCambioPendiente({ destino: "foto", clave, leido });
      return;
    }

    await borrarFotoYAvisar(clave, leido);
  }

  async function borrarFotoYAvisar(clave: ClaveDocumento, leido: SolicitudLeida) {
    const resultado = await borrarFoto(clave, leido);
    pintarResultado(resultado, "Eliminamos el documento. Vuelve a subirlo cuando quieras.");
  }

  /**
   * Quita una foto de la fila y luego del bucket.
   *
   * La foto es la que tiene la solicitud y no la que recuerda la pantalla: si otro
   * telefono la reemplazo, decir "eliminamos el documento" dejaria la otra guardada.
   *
   * No pinta mensajes: los devuelve, para que quien llama elija UNO.
   */
  async function borrarFoto(clave: ClaveDocumento, leido: SolicitudLeida): Promise<ResultadoEscritura> {
    const rutas = rutasDe(leido, [clave]);

    const filaId = filaIdRef.current;
    if (!filaId) return { aplicado: false, error: FILA_PERDIDA, avisoAlmacenamiento: null };

    setUploading(clave); // Reusamos el estado de uploading para bloquear el UI

    try {
      const soloEstaColumna: Database["public"]["Tables"]["seller_verification"]["Update"] =
        clave === "selfie"
          ? { selfie_url: null }
          : clave === "ine_front"
            ? { ine_front_url: null }
            : { ine_back_url: null };

      // Primero la referencia en la base. Si el borrado físico falla después,
      // solo queda un archivo huérfano en storage — nunca una URL rota en admin.
      //
      // El status vuelve a 'pending' porque la policy del solicitante exige que
      // la fila acabe asi: sin esa linea, quitar una foto de un tramite ya
      // resuelto lo rechazaba la RLS entera y la persona solo veia "no se pudo
      // eliminar", sin salida.
      //
      // El envoltorio async no es decoracion: el constructor de consultas de
      // Supabase es PromiseLike y no una Promise, asi que conTope no lo acepta
      // tal cual. Es el mismo patron que usa handleUpload.
      const { data: actualizada, error: dbError } = await conTope(
        (async () =>
          await supabase
            .from("seller_verification")
            .update({ ...soloEstaColumna, status: "pending" })
            .eq("id", filaId)
            .filter(...soloSiSigue(leido))
            .select("id"))(),
      );

      // Un UPDATE de 0 filas no es un error en PostgREST. Sin esta comprobacion
      // se borraria el archivo del bucket con la columna aun apuntandolo, que es
      // justo la URL rota en el panel de admin que el orden intenta evitar.
      if (dbError || !actualizada || actualizada.length === 0) {
        const noSePudo = "No se pudo eliminar el documento. Intenta de nuevo.";
        return {
          aplicado: false,
          error: dbError ? noSePudo : await porQueNoSeGuardo(leido, noSePudo),
          avisoAlmacenamiento: null,
        };
      }

      // La pantalla se pone al dia AQUI: con el UPDATE ya aplicado —que es el
      // punto de compromiso— y ANTES de tocar el bucket. Cuando estos reset
      // iban detras del .remove(), un borrado colgado en red movil saltaba al
      // catch sin ejecutarlos y, como `rutaEfectiva` da preferencia a la clave
      // local, la tarjeta se quedaba diciendo "Subido correctamente" para
      // siempre sobre una columna ya vacia: sin foto que analizar, sin IA y sin
      // que el admin pudiera aprobar nada, porque el trigger exige las tres URLs.
      setRutasLocales((prev) => ({ ...prev, [clave]: null }));
      olvidarVistaLocal([clave]);
      router.refresh();

      try {
        const limpio = await retirarLasQueSobran(rutas);
        return {
          aplicado: true,
          error: null,
          avisoAlmacenamiento: limpio
            ? null
            : "El documento se eliminó de tu perfil, pero el archivo no pudo borrarse del almacenamiento.",
        };
      } catch {
        // La base ya esta bien: esto es basura en el bucket, no un fracaso. El
        // texto no distingue tope de fallo de red porque para la persona lo
        // cierto es lo mismo, y decirle "no pudimos completar la solicitud"
        // sobre un borrado que SI se aplico seria falso.
        return {
          aplicado: true,
          error: null,
          avisoAlmacenamiento:
            "El documento se eliminó de tu perfil, pero no pudimos confirmar que el archivo se borrara del almacenamiento.",
        };
      }
    } catch (err) {
      // Aqui solo se llega si fallo el UPDATE: el borrado del bucket tiene su
      // propio catch justamente porque para entonces la base ya quedo bien.
      router.refresh();
      return {
        aplicado: false,
        error: mensajeDeExcepcion(
          err,
          "La solicitud tardó demasiado. Comprueba el estado antes de volver a intentarlo.",
        ),
        avisoAlmacenamiento: null,
      };
    } finally {
      setUploading(null);
    }
  }

  /**
   * Tira las tres fotos de este tramite, del bucket y de la base.
   *
   * Es el precio del cambio de tipo o de universidad: la revision coteja las
   * imagenes CONTRA el tipo declarado, asi que unas fotos de credencial
   * universitaria bajo un tramite que dice INE no las puede revisar nadie —ni
   * la IA ni el moderador—.
   */
  async function descartarDocumentos(
    tipoDestino: TipoDocumento,
    universidadDestino: string,
    leido: SolicitudLeida,
  ): Promise<ResultadoEscritura> {
    const rutas = rutasDe(leido, CLAVES_DOCUMENTO);

    const filaId = filaIdRef.current;
    if (!filaId) return { aplicado: false, error: FILA_PERDIDA, avisoAlmacenamiento: null };

    try {
      const { data: actualizada, error: dbError } = await conTope(
        (async () =>
          await supabase
            .from("seller_verification")
            .update({
              selfie_url: null,
              ine_front_url: null,
              ine_back_url: null,
              // Igual que al borrar una sola foto: sin el 'pending' la policy
              // rechaza el UPDATE completo en cuanto el tramite ya estaba
              // resuelto, y las fotos se quedarian donde estaban con el tipo ya
              // cambiado en pantalla.
              status: "pending",
              document_type: tipoDestino,
              university_name:
                tipoDestino === "Credencial Universitaria" ? universidadDestino : null,
            })
            .eq("id", filaId)
            .filter(...soloSiSigue(leido))
            .select("id"))(),
      );

      // Igual que al borrar una sola foto: 0 filas no es un error en PostgREST,
      // y seguir adelante borraria del bucket unos archivos que las columnas
      // siguen apuntando.
      if (dbError || !actualizada || actualizada.length === 0) {
        const noSePudo = "No pudimos eliminar tus imágenes. Intenta de nuevo.";
        return {
          aplicado: false,
          error: dbError ? noSePudo : await porQueNoSeGuardo(leido, noSePudo),
          avisoAlmacenamiento: null,
        };
      }

      // Igual que al borrar una sola foto: la pantalla se pone al dia con el
      // UPDATE ya aplicado y ANTES de tocar el bucket. Con los reset detras del
      // .remove(), un borrado colgado en red movil saltaba al catch sin
      // ejecutarlos y las tres tarjetas seguian diciendo "Subido correctamente"
      // sobre una fila vacia, con el tramite muerto: ni IA ni aprobacion posible.
      setRutasLocales({ selfie: null, ine_front: null, ine_back: null });
      olvidarVistaLocal(CLAVES_DOCUMENTO);
      router.refresh();

      try {
        const limpio = await retirarLasQueSobran(rutas);
        return {
          aplicado: true,
          error: null,
          avisoAlmacenamiento: limpio
            ? null
            : "Tus imágenes se quitaron de tu perfil, pero alguna no pudo borrarse del almacenamiento.",
        };
      } catch {
        // El UPDATE ya escribio el tipo, la universidad y las tres columnas en
        // null: la base manda, asi que esto es exito con basura en el bucket, no
        // el "no pudimos completar la solicitud" que se pintaba antes.
        return {
          aplicado: true,
          error: null,
          avisoAlmacenamiento:
            "Tus imágenes se quitaron de tu perfil, pero no pudimos confirmar que los archivos se borraran del almacenamiento.",
        };
      }
    } catch (err) {
      // Solo el fracaso del UPDATE llega hasta aqui, y es el unico caso en el
      // que el tipo en pantalla no se debe mover.
      router.refresh();
      return {
        aplicado: false,
        error: mensajeDeExcepcion(
          err,
          "La solicitud tardó demasiado. Recarga la pantalla antes de cambiar de documento.",
        ),
        avisoAlmacenamiento: null,
      };
    }
  }

  function pedirCambioDeTipo(nuevo: TipoDocumento) {
    if (bloqueado || nuevo === docType) return;
    setError("");
    setNotice("");
    // Sin fotos subidas no hay nada que destruir, asi que tampoco hay nada que
    // confirmar: una confirmacion que no cuesta nada solo ensena a ignorarlas.
    if (!haySubidasPropias) {
      setDocType(nuevo);
      return;
    }
    setCambioPendiente({ destino: "tipo", tipo: nuevo });
    // Aqui se pregunta siempre, asi que la pregunta sale sin esperar a la red. Si
    // ya la aprobaron, el aviso aparece al leerlo.
    void leerSolicitud();
  }

  function pedirCambioDeUniversidad(nueva: string) {
    if (bloqueado || nueva === university) return;
    setError("");
    setNotice("");
    if (!haySubidasPropias) {
      setUniversity(nueva);
      return;
    }
    setCambioPendiente({ destino: "universidad", universidad: nueva });
    void leerSolicitud();
  }

  async function confirmarCambio() {
    const cambio = cambioPendiente;
    if (!cambio || descartando) return;

    if (cambio.destino === "subida") {
      setCambioPendiente(null);
      await handleUpload(cambio.clave, cambio.file, cambio.leido);
      return;
    }

    setError("");
    setNotice("");
    setDescartando(true);

    // El borrado de UNA foto tambien pasa por aqui cuando el tramite esta
    // aprobado: lo que se confirma es la perdida de la aprobacion.
    if (cambio.destino === "foto") {
      const resultado = await borrarFoto(cambio.clave, cambio.leido);
      setDescartando(false);
      setCambioPendiente(null);
      pintarResultado(resultado, "Eliminamos el documento. Tu verificación volvió a revisión.");
      return;
    }

    // La aprobacion pudo llegar con la pregunta abierta. Si la pregunta no lo
    // decia, no se tira nada: se queda abierta, ahora con el aviso, y hay que
    // confirmarla otra vez.
    const ahora = await leerSolicitud();
    if (ahora?.status === "approved" && status !== "approved") {
      setDescartando(false);
      return;
    }
    if (!ahora) {
      setDescartando(false);
      setCambioPendiente(null);
      setError(ESTADO_SIN_COMPROBAR);
      return;
    }
    // Y al reves: si se confirmo perder la aprobacion, solo se guarda sobre ella.
    const leido: SolicitudLeida = status === "approved" ? { ...ahora, status } : ahora;

    const tipoDestino = cambio.destino === "tipo" ? cambio.tipo : docType;
    const universidadDestino =
      cambio.destino === "universidad" ? cambio.universidad : university;
    const resultado = await descartarDocumentos(tipoDestino, universidadDestino, leido);
    setDescartando(false);

    // La confirmacion se cierra pase lo que pase: el aviso de error se pinta
    // DETRAS de ella, y dejarla abierta lo esconde justo cuando hay que leerlo.
    setCambioPendiente(null);

    // El tipo en pantalla sigue a la base, no al reves: en cuanto el UPDATE se
    // aplico la fila YA dice el tipo nuevo, y dejar el viejo en pantalla seria
    // mentir sobre lo que hay guardado. Solo se queda quieto cuando el UPDATE
    // no llego a aplicarse — un fallo del bucket despues no lo mueve.
    if (!resultado.aplicado) {
      pintarResultado(resultado, "");
      return;
    }

    if (cambio.destino === "tipo") {
      setDocType(cambio.tipo);
    } else {
      setUniversity(cambio.universidad);
    }
    pintarResultado(
      resultado,
      "Eliminamos tus imágenes. Vuelve a subirlas para completar tu verificación.",
    );
  }

  const statusIcon =
    status === "approved" ? (
      <CheckCircle className="h-5 w-5 text-[color:var(--fg)]" />
    ) : status === "pending" ? (
      <Clock className="h-5 w-5 text-orange-500" />
    ) : status === "rejected" ? (
      <XCircle className="h-5 w-5 text-[color:var(--danger)]" />
    ) : null;

  return (
    <div className="space-y-6">
      {status !== "none" && !isAnalyzing && (
        <div className="flex items-start sm:items-center gap-2 rounded-[var(--r-lg)] bg-[color:var(--sidebar-bg)] p-2 sm:p-3">
          <div className="shrink-0 mt-0.5 sm:mt-0">{statusIcon}</div>
          <span className="min-w-0 text-xs sm:text-sm font-medium">
            {status === "approved" && "Verificación aprobada"}
            {status === "pending" &&
              (fotosQueFaltan.length > 0
                ? `Falta subir: ${fotosQueFaltan.join(", ")}. La revisión empieza cuando estén las 3 fotos.`
                : "Recibimos tu verificación. Nuestro equipo la está revisando.")}
            {status === "rejected" && (
              <>
                Verificación rechazada
                <span className="mt-1 block whitespace-pre-line break-words font-normal">
                  {sellerVerification?.motivo_rechazo
                    ? `Motivo: ${sellerVerification.motivo_rechazo}`
                    : "No pudimos comprobar tu identidad con las fotos que enviaste."}
                </span>
                <span className="mt-1 block font-normal">
                  Vuelve a subir las fotos que haya que corregir y la revisamos otra vez.
                </span>
              </>
            )}
          </span>
        </div>
      )}

      {isAnalyzing && (
        <div className="flex items-center gap-2 rounded-[var(--r-lg)] bg-indigo-500/10 border border-indigo-500/20 p-3">
          <Bot className="h-5 w-5 text-indigo-500 animate-pulse" />
          <span className="text-sm font-medium text-indigo-500">
            Analizando documento con Inteligencia Artificial...
          </span>
        </div>
      )}

      {/* Consentimiento expreso para datos biometricos.
          Va ARRIBA de las tarjetas de subida y no debajo: es la condicion para
          subir, no una nota al pie. */}
      {!yaConsintio && (
        <div className="rounded-[var(--r-lg)] border-0 bg-card p-4 shadow-sm">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={consiente}
              disabled={guardandoConsentimiento}
              onChange={async (e) => {
                if (!e.target.checked) {
                  setConsiente(false);
                  return;
                }
                setError("");
                setGuardandoConsentimiento(true);
                try {
                  const r = await conTope(registrarConsentimientoBiometrico(avisoVersion));
                  if (r.error) {
                    // No se marca la casilla si no quedo constancia: una casilla
                    // marcada sin fila en la base es justo lo que no acredita nada.
                    setError(r.error);
                    return;
                  }
                  setConsiente(true);
                } catch {
                  setError("No pudimos confirmar tu autorización. Revisa tu conexión y marca la casilla otra vez. Si sigue igual, sal de esta pantalla y vuelve a entrar.");
                } finally {
                  setGuardandoConsentimiento(false);
                }
              }}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[color:var(--brand)]"
            />
            <span className="text-sm text-[color:var(--fg-dim)]">
              Autorizo a VICINO a tratar mi <strong>selfie</strong> como dato
              biométrico con el único fin de verificar mi identidad, conforme al{" "}
              {/* El `stopPropagation` no es de adorno: este boton vive dentro
                  del <label> de la casilla, y sin el, el clic podia llegar al
                  control y registrar —o revocar— el consentimiento biometrico
                  de alguien que solo queria leer el aviso. */}
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setAvisoAbierto(true);
                }}
                className="underline text-brand-texto"
              >
                Aviso de Privacidad
              </button>{" "}
              (versión {avisoVersion}). Sé que puedo revocar este
              consentimiento y que los documentos se eliminan a los 90 días.
              {guardandoConsentimiento && (
                <span className="ml-2 text-xs opacity-70">Guardando…</span>
              )}
            </span>
          </label>
        </div>
      )}

      {/* Quien ya consintio no vuelve a ver la casilla, y con ella desaparecia
          el unico acceso al aviso desde esta pantalla. El texto legal tiene que
          seguir a mano mientras se suben los documentos, no solo el dia que se
          acepto. */}
      {yaConsintio && (
        <p className="text-xs text-[color:var(--fg-dim)]">
          Tus documentos se tratan conforme al{" "}
          <button
            type="button"
            onClick={() => setAvisoAbierto(true)}
            className="underline text-brand-texto"
          >
            Aviso de Privacidad
          </button>{" "}
          (versión {avisoVersion}) y se eliminan a los 90 días.
        </p>
      )}

      {error && (
        <div role="alert" className="rounded-[var(--r-lg)] bg-[color:var(--danger)]/10 p-3 text-sm text-[color:var(--danger)]">
          {error}
        </div>
      )}
      <BotonActualizar mensaje={error} />
      {notice && <p role="status" className="text-sm text-[color:var(--fg)]">{notice}</p>}

      <div className="space-y-4">
        <p className="text-sm font-medium">Tipo de documento</p>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => pedirCambioDeTipo("INE")}
            disabled={bloqueado}
            aria-pressed={docType === "INE"}
            // La clase viene del rediseno de la rama de diseno (sin borde, con
            // degradado); el manejador y el bloqueo son los de la guarda de
            // cambio, que es lo que evita descartar documentos sin preguntar.
            className={`flex flex-col items-center gap-2 rounded-[var(--r-xl)] p-4 transition-all ${
              docType === "INE"
                ? "bg-gradient-to-r from-[#EAF5EF] to-[#DDF0E6] dark:from-emerald-950/50 dark:to-emerald-900/30 shadow-[0_6px_20px_rgba(46,135,115,0.25)] text-foreground font-semibold border-0"
                : "bg-[color:var(--sidebar-bg)] hover:opacity-80 border-0 text-foreground"
            } disabled:opacity-50`}
          >
            <span className="text-3xl">🪪</span>
            <span className="text-sm font-semibold">INE Oficial</span>
          </button>
          <button
            type="button"
            onClick={() => pedirCambioDeTipo("Credencial Universitaria")}
            disabled={bloqueado}
            aria-pressed={docType === "Credencial Universitaria"}
            className={`flex flex-col items-center gap-2 rounded-[var(--r-xl)] border-2 p-4 transition-all disabled:opacity-50 ${
              docType !== "Credencial Universitaria"
                ? "border-transparent bg-[color:var(--sidebar-bg)] hover:opacity-80"
                : ""
            }`}
            style={docType === "Credencial Universitaria" ? {
              borderColor: UNIVERSITY_COLORS[university] || "#0ea5e9",
              backgroundColor: UNIVERSITY_COLORS[university] || "#0ea5e9",
              boxShadow: `0 4px 6px -1px ${UNIVERSITY_COLORS[university] || "#0ea5e9"}66`
            } : undefined}
          >
            <span className="text-3xl">🎓</span>
            <span className="text-sm font-semibold" style={docType === "Credencial Universitaria" ? { color: getContrastYIQ(UNIVERSITY_COLORS[university] || "#0ea5e9") } : undefined}>Credencial Universitaria</span>
          </button>
        </div>

        {docType === "Credencial Universitaria" && (
          <div className="rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4">
            <label className="block text-sm font-medium mb-2">Selecciona tu Universidad</label>
            {/* El valor lo manda `university`, no el DOM: si el cambio se
                cancela en la confirmacion, React repinta la universidad
                anterior y el desplegable no se queda mostrando un destino que
                nunca se aplico. */}
            <select
              value={university}
              onChange={(e) => pedirCambioDeUniversidad(e.target.value)}
              disabled={bloqueado}
              className="w-full rounded-xl border-0 bg-[color:var(--bg-elev-1)] px-3 py-2.5 text-sm outline-none focus:ring-0 shadow-sm"
            >
              {UNIVERSITIES.map(u => (
                <option key={u} value={u}>{u}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      <div className="space-y-4">
        {getDocsConfig().map(({ key, label, accept }) => {
          // El estado de la ranura sale SOLO de la fila de este tramite. El
          // respaldo de trust_level_verification se previsualiza, pero no cuenta
          // como subido ni saca papelera: cuando entraba por un `??`, descartar
          // las fotos lo reactivaba y la tarjeta volvia a decir "Subido
          // correctamente" de una imagen que esta pantalla no puede ni borrar.
          const subido = Boolean(docsPropios[key]);
          const soloRespaldo = !subido && Boolean(docsDeRespaldo[key]);
          return (
          <div key={key} className="rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 overflow-hidden">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-sm">{label}</p>
                {preparando === key ? (
                  <p className="text-xs text-indigo-400 animate-pulse">Preparando la foto…</p>
                ) : uploading === key ? (
                  <p className="text-xs text-indigo-400 animate-pulse">Procesando...</p>
                ) : subido ? (
                  <p className="text-xs text-[color:var(--fg)]">Subido correctamente</p>
                ) : status === "approved" ? (
                  <p className="text-xs text-[color:var(--fg-dim)]">Tu cuenta ya está verificada: no hace falta subirla</p>
                ) : (
                  <p className="text-xs text-[color:var(--danger)]">Documento requerido</p>
                )}
                {soloRespaldo && (
                  <p className="mt-1 text-xs text-[color:var(--fg-dim)]">
                    Esta foto es de una verificación anterior: no cuenta para
                    este trámite y no se puede eliminar desde aquí. Sube una
                    nueva para reemplazarla.
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {subido && (
                  <button
                    onClick={() => pedirBorradoDeFoto(key)}
                    disabled={bloqueado}
                    className="inline-flex items-center justify-center h-9 w-9 rounded-full bg-[color:var(--danger)] text-white hover:opacity-80 transition-opacity disabled:opacity-50"
                    title="Eliminar"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                {/* Botón Galería */}
                <label className="relative cursor-pointer rounded-full has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[color:var(--ring)]">
                  <input
                    type="file"
                    id={`file-upload-${key}`}
                    accept={accept}
                    aria-label={`Galería: ${label}`}
                    className="sr-only"
                    onChange={(e) => {
                      // El input se limpia ANTES de subir: si se queda con el
                      // valor puesto, reintentar con el MISMO archivo tras un
                      // error no dispara onChange en casi ningun navegador y la
                      // pantalla se queda con el error y sin responder.
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void elegirFoto(key, file);
                    }}
                    disabled={bloqueado}
                  />
                  <span className="inline-flex flex-col items-center justify-center h-9 w-9 rounded-full bg-[color:var(--fg)] text-[color:var(--bg)] hover:opacity-80 transition-colors cursor-pointer" title="Galería">
                    <ImagePlus className="h-4 w-4" />
                  </span>
                </label>
                {/* Botón Cámara */}
                <label className="relative cursor-pointer rounded-full has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[color:var(--ring)]">
                  <input
                    type="file"
                    id={`file-camera-${key}`}
                    accept="image/*"
                    capture={key === "selfie" ? "user" : "environment"}
                    aria-label={`Cámara: ${label}`}
                    className="sr-only"
                    onChange={(e) => {
                      // Igual que en el de galeria: el valor se limpia antes de
                      // subir para que repetir la misma foto vuelva a disparar.
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void elegirFoto(key, file);
                    }}
                    disabled={bloqueado}
                  />
                  <span className="inline-flex flex-col items-center justify-center h-9 w-9 rounded-full bg-[color:var(--fg)] text-[color:var(--bg)] hover:opacity-80 transition-colors cursor-pointer" title="Cámara">
                    <Camera className="h-4 w-4" />
                  </span>
                </label>
              </div>
            </div>

            {previews[key] && (
              <div className="mt-4 w-full h-40 rounded-lg overflow-hidden border border-[color:var(--border)] relative bg-[color:var(--bg-elev-1)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img 
                  src={previews[key]!} 
                  alt={`Preview ${label}`}
                  className="w-full h-full object-contain"
                />
              </div>
            )}
          </div>
          );
        })}
      </div>

      {cambioPendiente && (
        <ConfirmacionDeCambio
          titulo={
            cambioPendiente.destino === "subida"
              ? "¿Estás seguro que quieres subir una foto nueva?"
              : cambioPendiente.destino === "foto"
              ? "¿Estás seguro que quieres eliminar esta foto?"
              : `¿Estás seguro que quieres cambiar a ${
                  cambioPendiente.destino === "tipo"
                    ? NOMBRE_DEL_TIPO[cambioPendiente.tipo]
                    : cambioPendiente.universidad
                }?`
          }
          cuerpo={
            cambioPendiente.destino === "subida"
              ? "Perderás la insignia hasta que estén las tres fotos y las revisemos otra vez."
              : cambioPendiente.destino === "foto"
              ? "Tendrás que volver a subirla para completar tu verificación."
              : "Al hacerlo, eliminarás tus imágenes subidas y tendrás que volver a subirlas."
          }
          // Quien ya esta aprobado tiene derecho a saber que pierde eso tambien,
          // no solo las fotos: la fila vuelve a revision al quedarse sin
          // documentos —lo exige la policy del solicitante—, y con ella se va el
          // acceso al feed de su universidad. Vale igual para una sola foto, que
          // es justo lo que la papelera hacia sin preguntar.
          advertenciaExtra={
            status === "approved"
              ? "Tu verificación aprobada volverá a revisión."
              : null
          }
          textoConfirmar={
            cambioPendiente.destino === "subida"
              ? "Sí, subir la foto"
              : cambioPendiente.destino === "foto"
              ? "Sí, eliminar la foto"
              : "Sí, eliminar y cambiar"
          }
          procesando={descartando}
          onCancelar={() => setCambioPendiente(null)}
          onConfirmar={confirmarCambio}
        />
      )}

      <AvisoPrivacidadModal
        open={avisoAbierto}
        version={avisoVersion}
        onClose={() => setAvisoAbierto(false)}
      />
    </div>
  );
}

interface ConfirmacionDeCambioProps {
  /** La pregunta. Ya nombra el destino: "INE oficial", "Universidad Iberoamericana", una foto… */
  titulo: string;
  /** Que se pierde al aceptar. */
  cuerpo: string;
  advertenciaExtra: string | null;
  /** El texto del boton que destruye. */
  textoConfirmar: string;
  procesando: boolean;
  onCancelar: () => void;
  onConfirmar: () => void;
}

/** Lo enfocable de dentro del dialogo, en orden de tabulacion. */
const SELECTOR_ENFOCABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * La confirmacion antes de tirar fotos ya subidas: las tres al cambiar de tipo
 * o de universidad, o una sola cuando quitarla degrada una verificacion
 * aprobada.
 *
 * Solo se monta cuando hay algo pendiente, y de ahi que el foco y el bloqueo de
 * desplazamiento vivan en el montaje: asi el teclado entra en "Cancelar" —la
 * salida segura— y no en el boton que destruye. El texto viaja por props porque
 * lo que se pierde no es lo mismo en los dos casos.
 */
function ConfirmacionDeCambio({
  titulo,
  cuerpo,
  advertenciaExtra,
  textoConfirmar,
  procesando,
  onCancelar,
  onConfirmar,
}: ConfirmacionDeCambioProps) {
  const cancelarRef = useRef<HTMLButtonElement>(null);
  const dialogoRef = useRef<HTMLDivElement>(null);

  useBodyScrollLock(true);

  useEffect(() => {
    // Sin desplazar: con la letra grande, la ventana se abriria por los botones y no por la pregunta.
    cancelarRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    function alPulsarTecla(evento: KeyboardEvent) {
      // Ni Escape ni el boton atras del APK cierran a mitad del borrado: las
      // imagenes y la fila se estan quedando descoordinadas en ese instante, y
      // devolver la pantalla ahi deja el tipo viejo con las fotos ya borradas.
      if (evento.key === "Escape" && !procesando) {
        onCancelar();
        return;
      }

      // El foco no sale del dialogo. Sin esto, el Tab desde "Sí, eliminar y
      // cambiar" llegaba a los botones de tipo de detras y un Enter ahi
      // cambiaba el DESTINO del dialogo que la persona tenia abierto delante.
      if (evento.key !== "Tab") return;
      const dialogo = dialogoRef.current;
      if (!dialogo) return;
      const enfocables = Array.from(dialogo.querySelectorAll<HTMLElement>(SELECTOR_ENFOCABLE));
      const primero = enfocables[0];
      const ultimo = enfocables[enfocables.length - 1];
      // Mientras se borra, los dos botones estan deshabilitados y no queda nada
      // enfocable: el Tab no tiene a donde ir dentro, asi que se queda quieto.
      if (!primero || !ultimo) {
        evento.preventDefault();
        return;
      }
      const activo = document.activeElement;
      const dentro = dialogo.contains(activo);
      if (evento.shiftKey) {
        if (!dentro || activo === primero) {
          evento.preventDefault();
          ultimo.focus();
        }
        return;
      }
      if (!dentro || activo === ultimo) {
        evento.preventDefault();
        primero.focus();
      }
    }
    document.addEventListener("keydown", alPulsarTecla);
    return () => document.removeEventListener("keydown", alPulsarTecla);
  }, [onCancelar, procesando]);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      data-modal-open="true"
    >
      <button
        type="button"
        aria-label="Cancelar el cambio"
        tabIndex={-1}
        onClick={() => {
          if (!procesando) onCancelar();
        }}
        className="absolute inset-0 cursor-default bg-black/60"
      />
      <div
        ref={dialogoRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="titulo-cambio-documento"
        className="relative max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-sm overflow-y-auto rounded-[var(--r-lg)] border border-border bg-card p-5 shadow-[var(--shadow-lg)]"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[color:var(--danger)]" />
          <div className="min-w-0">
            <h2
              id="titulo-cambio-documento"
              className="text-sm font-semibold text-fg"
            >
              {titulo}
            </h2>
            <p className="mt-2 text-sm text-[color:var(--fg-dim)]">{cuerpo}</p>
            {advertenciaExtra && (
              <p className="mt-2 text-sm text-[color:var(--fg-dim)]">
                {advertenciaExtra}
              </p>
            )}
          </div>
        </div>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            ref={cancelarRef}
            type="button"
            onClick={onCancelar}
            disabled={procesando}
            className="rounded-[var(--r-lg)] border border-border px-4 py-2 text-sm font-medium text-fg hover:bg-card-2 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirmar}
            disabled={procesando}
            className="rounded-[var(--r-lg)] bg-[color:var(--danger)] px-4 py-2 text-sm font-semibold text-white hover:opacity-80 disabled:opacity-50"
          >
            {procesando ? "Eliminando…" : textoConfirmar}
          </button>
        </div>
      </div>
    </div>
  );
}
