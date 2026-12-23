import { SkeletonLista } from "@/components/shared/loading-skeletons";

export default function Loading() {
  return <SkeletonLista n={3} etiqueta="Cargando tus redes" />;
}
