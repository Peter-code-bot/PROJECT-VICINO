"use client";

import { ProductCarousel } from "@/components/home/product-carousel";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { tarjetaCercana } from "@/components/shared/location-bar";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import type { ConsultaCercanosResult } from "@/lib/geo/consulta-cercanos";

/** En kilómetros enteros: la base mide a la zona de la publicación, de cerca de 1 km, y un decimal diría más de lo que se sabe. */
function aUnos(metros: number): string {
  return `A unos ${Math.max(1, Math.round(metros / 1000))} km`;
}

/** Va debajo del aviso de zona vacía: lo que sí se puede ver, de lo más cercano a lo más lejano. */
export function FueraDeTuZona({ resultado }: { resultado?: ConsultaCercanosResult }) {
  if (resultado?.error) return <section className="px-4 pb-8"><CatalogQueryState failure={catalogFailure(resultado)} section="lo más cercano fuera de tu zona" /></section>;
  if (!resultado?.products.length) return null;
  return (
    <section className="px-4 pb-8">
      <div className="mx-auto max-w-7xl">
        <h2 className="mb-3 font-heading text-xl font-bold text-fg">Lo más cercano fuera de tu zona</h2>
        <ProductCarousel fila="fuera-de-tu-zona" metricSurface="inicio" products={resultado.products.map((p) => ({ ...tarjetaCercana(p), distancia: aUnos(p.distance_meters) }))} />
      </div>
    </section>
  );
}
