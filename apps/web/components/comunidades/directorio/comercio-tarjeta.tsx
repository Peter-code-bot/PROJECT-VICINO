import Link from "next/link";
import { CATEGORIES } from "@vicino/shared";
import { ChevronRight, ImageOff } from "lucide-react";
import { FotoPublicacion } from "@/components/product/foto-publicacion";
import { UserAvatar } from "@/components/ui/user-avatar";
import { priceFallbackLabel } from "@/lib/price-mode";
import { precioConUnidad } from "@/lib/precio/unidad-del-precio";
import { posterUrl } from "@/lib/video-thumbnail";
import type { ComercioDelDirectorio, ProductoVistaPrevia } from "@/lib/comunidades/directorio";

/** categoria_negocio guarda el slug del alta; se pinta su etiqueta (como ChipCategoria). */
function etiquetaCategoria(slug: string | null): string | null {
  if (!slug) return null;
  return CATEGORIES.find((c) => c.slug === slug)?.name ?? slug;
}

/**
 * Un comercio del directorio: su tienda (foto, nombre visible y categoria),
 * que enlaza a /vendedor/<id>, y debajo hasta tres de sus publicaciones
 * visibles. La cabecera y cada publicacion son enlaces hermanos, nunca uno
 * dentro de otro.
 */
export function ComercioTarjeta({ comercio }: { comercio: ComercioDelDirectorio }) {
  const categoria = etiquetaCategoria(comercio.categoria);
  return (
    <article className="rounded-2xl bg-[color:var(--card-2)] p-3 shadow-[inset_0_0_0_1px_var(--border)]">
      <Link
        href={`/vendedor/${encodeURIComponent(comercio.userId)}`}
        className="flex min-h-11 items-center gap-3 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]"
      >
        <UserAvatar src={comercio.foto} name={comercio.nombre} size="md" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-heading text-[15px] font-bold text-[color:var(--fg)]">{comercio.nombre}</span>
          {categoria && <span className="truncate text-xs text-[color:var(--fg-muted)]">{categoria}</span>}
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-[13px] font-semibold text-brand-texto">
          Ver tienda
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </Link>

      {comercio.productos.length > 0 ? (
        <ul className="mt-3 grid grid-cols-3 gap-1.5" aria-label={`Publicaciones de ${comercio.nombre}`}>
          {comercio.productos.map((p) => (
            <li key={p.id}>
              <ProductoMiniatura producto={p} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-[color:var(--fg-muted)]">Todavía no tiene publicaciones disponibles.</p>
      )}
    </article>
  );
}

function ProductoMiniatura({ producto }: { producto: ProductoVistaPrevia }) {
  const precio = precioConUnidad(producto.precio, producto.unidadPrecio, "corta") ?? priceFallbackLabel(producto.modoPrecio);
  const contenido = (
    <span className="relative block aspect-square overflow-hidden rounded-lg bg-muted">
      <FotoPublicacion
        src={producto.imagen && posterUrl(producto.imagen)}
        alt={producto.titulo}
        fill
        sizes="(max-width: 512px) 30vw, 150px"
        className="object-cover"
        hueco={
          <span className="flex h-full w-full items-center justify-center text-[color:var(--fg-dim)]">
            <ImageOff className="h-5 w-5" aria-hidden="true" />
            <span className="sr-only">{producto.titulo}</span>
          </span>
        }
      />
      <span className="absolute inset-x-0 bottom-0 truncate bg-black/55 px-1.5 py-0.5 text-[11px] font-semibold text-white">
        {precio}
      </span>
    </span>
  );
  // Sin slug no hay ficha: se pinta igual, sin enlace (como la tienda).
  if (!producto.href) return contenido;
  return (
    <Link
      href={producto.href}
      className="block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]"
    >
      {contenido}
    </Link>
  );
}
