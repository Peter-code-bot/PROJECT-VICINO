"use client";

import type { ReactNode } from "react";
import type { FotosMostradas } from "@vicino/shared";
import { VisorDeImagenes, type DocumentoDeVerificacion } from "@/components/admin/visor-de-imagenes";
import { useCargaDeImagenes, type CargaDeImagenes, type EstadoDeImagen } from "@/hooks/use-carga-de-imagenes";
import { VerificationActions, type LoQueFalta } from "./verification-actions";

/** Qué falta para poder aprobar, o null si ya se vieron las tres imágenes. */
function loQueFalta(
  fotos: FotosMostradas,
  documentos: readonly DocumentoDeVerificacion[],
  carga: CargaDeImagenes,
): LoQueFalta | null {
  const guardadas = [fotos.selfie, fotos.frente, fotos.reverso];
  if (guardadas.some(({ ruta }) => !ruta)) {
    return { motivo: "A esta solicitud le faltan documentos, así que no se puede aprobar. Pide que se suban los tres." };
  }
  if (documentos.length < guardadas.length) {
    return { motivo: "Alguna de las imágenes no se pudo enseñar, así que no se puede aprobar. Recarga la página." };
  }

  const en = (estado: EstadoDeImagen) => documentos.filter(({ url }) => carga.estadoDe(url) === estado);
  const nombres = (cuales: readonly DocumentoDeVerificacion[]) => cuales.map(({ etiqueta }) => etiqueta).join(", ");
  const reintentar = (cuales: readonly DocumentoDeVerificacion[]) => () => carga.reintentar(cuales.map(({ url }) => url));

  const fallidas = en("fallida");
  if (fallidas.length > 0) {
    return {
      motivo: `No se pudo cargar: ${nombres(fallidas)}. Reintenta; si sigue igual, recarga la página.`,
      reintentar: reintentar(fallidas),
    };
  }
  const cargando = en("cargando");
  if (cargando.length > 0) {
    return { motivo: `Cargando: ${nombres(cargando)}. Si tarda mucho, reintenta.`, reintentar: reintentar(cargando) };
  }
  return null;
}

/** Las imágenes de una solicitud y los botones que la deciden: aprobar espera a que se vean. */
export function RevisarSolicitud({
  id,
  userId,
  fotos,
  documentos,
  children,
}: {
  id: string;
  userId: string;
  fotos: FotosMostradas;
  /** Las que se pudieron firmar. */
  documentos: readonly DocumentoDeVerificacion[];
  /** Lo que haya que decir junto a las imágenes. */
  children?: ReactNode;
}) {
  const carga = useCargaDeImagenes();
  return (
    <>
      <div className="space-y-2">
        <VisorDeImagenes documentos={documentos} carga={carga} />
        {children}
      </div>
      <VerificationActions id={id} userId={userId} fotos={fotos} falta={loQueFalta(fotos, documentos, carga)} />
    </>
  );
}
