import { SkeletonLista } from "@/components/shared/loading-skeletons";

export default function Loading() {
  return <SkeletonLista n={4} etiqueta="Cargando tus personas bloqueadas" />;
}
