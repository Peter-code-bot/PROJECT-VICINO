import { SkeletonTexto } from "@/components/shared/loading-skeletons";

export default function Loading() {
  return <SkeletonTexto tituloLargo fecha="h-10 sm:h-5" etiqueta="Cargando los términos y condiciones" />;
}
