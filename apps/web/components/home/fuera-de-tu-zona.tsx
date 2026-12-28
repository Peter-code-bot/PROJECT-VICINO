"use client";

import { ProductCarousel } from "@/components/home/product-carousel";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { tarjetaCercana } from "@/components/shared/location-bar";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import type { ConsultaCercanosResult } from "@/lib/geo/consulta-cercanos";

/** La base ya la da redondeada a 100 m; de 10 km en adelante basta el kilómetro. */
function aUnos(metros: number): string {
  if (metros < 1000) return `A unos ${metros} m`;
  const km = metros / 1000;
  return `A unos ${km < 10 ? Number(km.toFixed(1)) : Math.round(km)} km`;
}

/** Va debajo del aviso de zona vacía: lo que sí se puede ver, de lo más cercano a lo más lejano. */
export function FueraDeTuZona({ resultado }: { resultado?: ConsultaCercanosResult }) {
  if (resultado?.error) return <section className="px-4 pb-8"><CatalogQueryState failure={catalogFailure(resultado)} section="lo más cercano fuera de tu zona" /></section>;
  if (!resultado?.products.length) return null;
  return (
    <section className="px-4 pb-8">
      <div className="mx-auto max-w-7xl">
        <h2 className="mb-3 font-heading text-xl font-bold text-fg">Lo más cercano fuera de tu zona</h2>
        <ProductCarousel metricSurface="inicio" products={resultado.products.map((p) => ({ ...tarjetaCercana(p), distancia: aUnos(p.distance_meters) }))} />
      </div>
    </section>
  );
}
