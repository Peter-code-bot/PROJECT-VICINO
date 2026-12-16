/**
 * Que columnas de ubicacion escribe el formulario de vender (GEO-PUB-EXACT).
 *
 * El formulario manda, junto con el punto, tres campos:
 *   - ubicacion_accion: "conservar" (no toco el mapa), "fijar" (elegi o movi el
 *     punto, o cambie el modo) o "quitar". Antes no existia: editar el precio
 *     reenviaba el punto cargado al abrir y el servidor no podia distinguir "no
 *     lo toque" de "lo puse igual".
 *   - ubicacion_precision: "exacta" o "aproximada".
 * El formulario puede conservar una ubicación exacta ya aprobada o volver a
 * aproximada. La activación de exacta se reserva a la revisión de locales.
 * Un formulario abierto antes del despliegue no manda ubicacion_accion: si
 * movio el pin, la publicacion queda aproximada. El modo, el punto y la
 * etiqueta van en la MISMA escritura; la base deriva el punto publico y la
 * revision (trigger zz_ubicacion_publica_derivada). Toda escritura del vendedor
 * es aproximada, asi que la etiqueta pasa por etiquetaPublicaAproximada, que
 * la comprueba por su forma.
 *
 * Funciones puras: reciben FormData o valores, no tocan la red.
 */
import { PUBLIC_LOCATION_FALLBACK, containsCoordinatePair } from "@vicino/shared";
import type { PrecisionUbicacion } from "./ubicacion-publica";

export type AccionUbicacion = "conservar" | "fijar" | "quitar";

export interface EntradaUbicacion {
  /** null = formulario anterior a este cambio. */
  accion: AccionUbicacion | null;
  /** null = no vino (o vino vacio). */
  precision: PrecisionUbicacion | null;
  punto: { lat: number; lng: number } | null;
  /** remove_location="true" del formulario anterior. */
  quitarHeredado: boolean;
  etiqueta: string | null;
  radioKm: number | null;
}

export type Resultado<T> = { ok: true; valor: T } | { ok: false; error: string };

const MENSAJE_COORDENADAS = "Las coordenadas de la ubicación son inválidas";
export const MENSAJE_LOCAL_REVISADO = "La ubicación exacta se activa después de revisar el local.";

function texto(formData: FormData, nombre: string): string | null {
  const valor = formData.get(nombre);
  return typeof valor === "string" ? valor : null;
}

/** Lee y valida los campos de ubicacion. No decide que se escribe. */
export function leerEntradaUbicacion(formData: FormData): Resultado<EntradaUbicacion> {
  const accionCruda = texto(formData, "ubicacion_accion");
  let accion: AccionUbicacion | null = null;
  if (accionCruda !== null && accionCruda !== "") {
    if (accionCruda !== "conservar" && accionCruda !== "fijar" && accionCruda !== "quitar") {
      return { ok: false, error: "Selección de ubicación inválida" };
    }
    accion = accionCruda;
  }

  const precisionCruda = texto(formData, "ubicacion_precision");
  let precision: PrecisionUbicacion | null = null;
  if (precisionCruda !== null && precisionCruda !== "") {
    if (precisionCruda !== "exacta" && precisionCruda !== "aproximada") {
      return { ok: false, error: "Elige si la ubicación es exacta o aproximada" };
    }
    precision = precisionCruda;
  }

  const quitar = texto(formData, "remove_location") ?? "false";
  if (quitar !== "true" && quitar !== "false") return { ok: false, error: "Selección de ubicación inválida" };

  const latCruda = texto(formData, "ubicacion_lat");
  const lngCruda = texto(formData, "ubicacion_lng");
  let punto: { lat: number; lng: number } | null = null;
  if (latCruda && lngCruda) {
    const lat = Number(latCruda);
    const lng = Number(lngCruda);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return { ok: false, error: MENSAJE_COORDENADAS };
    }
    // (0, 0) es el "sin seleccion" del formulario, no un punto en el Atlantico.
    if (lat !== 0 || lng !== 0) punto = { lat, lng };
  }

  const radioCrudo = texto(formData, "delivery_radius_km");
  const radio = radioCrudo ? Number(radioCrudo) : null;
  const etiqueta = texto(formData, "ubicacion");

  return {
    ok: true,
    valor: {
      accion,
      precision,
      punto,
      quitarHeredado: quitar === "true",
      etiqueta: etiqueta !== null && etiqueta.length > 0 ? etiqueta : null,
      radioKm: radio !== null && Number.isFinite(radio) ? radio : null,
    },
  };
}

const ewkt = (p: { lat: number; lng: number }) => `SRID=4326;POINT(${p.lng} ${p.lat})`;

/** Un tramo que solo es el codigo postal: "CP 72000", "C.P. 72000" o "72000". */
const TRAMO_CODIGO_POSTAL = /^(c\.?\s*p\.?\s*)?\d{5}$/i;
/** Un tramo que solo es un numero exterior: "2915", "12B". */
const TRAMO_NUMERO_EXTERIOR = /^\d+[a-z]?$/i;

/**
 * Etiqueta publica de una ubicacion APROXIMADA: colonia y ciudad, nada mas
 * fino. El formulario ya manda la zona (ReverseGeocodeResult.zona); esto lo
 * comprueba en el servidor ante un formulario viejo o una peticion a mano.
 * La comprobacion es por forma: no reconoce todos los formatos de una
 * direccion.
 * La etiqueta detallada del geocodificador suele ser "colonia, ciudad, CP":
 * se quitan los tramos que solo son el codigo postal. Si quedan mas de dos
 * tramos, un numero de cinco cifras, un tramo que es solo un numero exterior
 * (sin colonia, el geocodificador lo pone en su lugar) o unas coordenadas, se
 * publica la etiqueta generica.
 */
export function etiquetaPublicaAproximada(etiqueta: string | null): string | null {
  if (etiqueta === null) return null;
  if (containsCoordinatePair(etiqueta)) return PUBLIC_LOCATION_FALLBACK;
  const tramos = etiqueta.split(",").map((t) => t.trim()).filter((t) => t !== "" && !TRAMO_CODIGO_POSTAL.test(t));
  const masFina = tramos.some((t) => /\d{5}/.test(t) || TRAMO_NUMERO_EXTERIOR.test(t));
  if (tramos.length === 0 || tramos.length > 2 || masFina) return PUBLIC_LOCATION_FALLBACK;
  return tramos.join(", ");
}

export interface UbicacionAlCrear {
  ubicacion_geo: string;
  ubicacion_precision: PrecisionUbicacion;
  /** Etiqueta publica ya comprobada (etiquetaPublicaAproximada); null si no llego. */
  ubicacion: string | null;
}

/**
 * Al publicar. El mapa requiere un punto y lo publica como zona aproximada.
 */
export function ubicacionAlCrear(entrada: EntradaUbicacion): Resultado<UbicacionAlCrear> {
  if (!entrada.punto) return { ok: false, error: "Selecciona una ubicación en el mapa para tu publicación" };
  if (entrada.precision === "exacta") return { ok: false, error: MENSAJE_LOCAL_REVISADO };
  return {
    ok: true,
    valor: {
      ubicacion_geo: ewkt(entrada.punto),
      ubicacion_precision: "aproximada",
      ubicacion: etiquetaPublicaAproximada(entrada.etiqueta),
    },
  };
}

/** Lo que el dueno tiene guardado (ubicacion_de_mi_publicacion o get_product_location). */
export interface UbicacionGuardada {
  lat: number | null;
  lng: number | null;
}

/** Diferencia menor que esto (~0.1 mm) es el mismo punto tras ir y volver como texto. */
const MISMO_PUNTO = 1e-9;

export function mismoPunto(a: { lat: number; lng: number } | null, b: UbicacionGuardada | null): boolean {
  if (!a || !b || b.lat === null || b.lng === null) return false;
  return Math.abs(a.lat - b.lat) < MISMO_PUNTO && Math.abs(a.lng - b.lng) < MISMO_PUNTO;
}

/**
 * Al editar: columnas que hay que escribir (vacio = no tocar nada de la
 * ubicacion; ni el punto, ni la etiqueta, ni el radio, ni el modo).
 *
 * `guardada` solo hace falta para el formulario anterior (sin accion), para
 * saber si movio el pin; puede ser null si no se pudo leer, y entonces se
 * asume que lo movio (y queda aproximada).
 */
export function cambiosAlEditar(entrada: EntradaUbicacion, guardada: UbicacionGuardada | null): Resultado<Record<string, unknown>> {
  const quitar = { ubicacion_geo: null, ubicacion: null, delivery_radius_km: null, ubicacion_precision: "aproximada" };
  const conPunto = (punto: { lat: number; lng: number }) => ({
    ubicacion_geo: ewkt(punto),
    ubicacion_precision: "aproximada",
    ...(entrada.etiqueta !== null ? { ubicacion: etiquetaPublicaAproximada(entrada.etiqueta) } : {}),
    ...(entrada.radioKm !== null ? { delivery_radius_km: entrada.radioKm } : {}),
  });

  if (entrada.accion === "quitar" || (entrada.accion === null && entrada.quitarHeredado)) return { ok: true, valor: quitar };
  if (entrada.accion === "conservar") return { ok: true, valor: {} };

  if (entrada.accion === "fijar") {
    if (!entrada.punto) return { ok: false, error: "Selecciona una ubicación en el mapa para tu publicación" };
    if (entrada.precision === "exacta") return { ok: false, error: MENSAJE_LOCAL_REVISADO };
    return { ok: true, valor: conPunto(entrada.punto) };
  }

  // Formulario anterior: sin punto no toca nada; con el mismo punto, tampoco;
  // si lo movio, se guarda el punto nuevo como aproximado.
  if (!entrada.punto || mismoPunto(entrada.punto, guardada)) return { ok: true, valor: {} };
  return { ok: true, valor: conPunto(entrada.punto) };
}
