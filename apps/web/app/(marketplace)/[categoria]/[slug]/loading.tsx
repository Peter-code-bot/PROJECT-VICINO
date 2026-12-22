import { FichaEnCamino } from "@/components/product/ficha-en-camino";
import { SkeletonFicha } from "@/components/shared/loading-skeletons";

export default function Loading() {
  return (
    <FichaEnCamino>
      <SkeletonFicha />
    </FichaEnCamino>
  );
}
