"use client";

import Link from "next/link";
import AuthLink from "@/components/auth/auth-link";
import { ElegirZona } from "@/components/home/hoja-de-zona";
import { clasesDeBoton } from "@/components/ui/button";
import { cortarTexto } from "@/lib/cortar-texto";
import { TITULO_DE_SOLICITUD_MAXIMO } from "@vicino/shared";

export interface SinResultadosProps {
  /** Lo que escribió la persona; vacío si solo filtró. */
  texto: string;
  /** Hasta dónde se buscó alrededor de su zona, en metros; null si no tiene zona. */
  radio: number | null;
  /** La misma búsqueda sin filtros; null si no puso ninguno. */
  sinFiltros: string | null;
  /** El principio de la lista, cuando se pidió una página que ya no existe. */
  primeraPagina: string | null;
  sePuedePedir: boolean;
  /** Donde suele estar lo que escribió. */
  categorias: Array<{ slug: string; nombre: string }>;
}

function titular(texto: string, sinFiltros: string | null): string {
  if (texto) return `No encontramos publicaciones de «${texto}»`;
  return sinFiltros ? "No hay publicaciones con estos filtros" : "Todavía no hay publicaciones";
}

export function SinResultados({ texto, radio, sinFiltros, primeraPagina, sePuedePedir, categorias }: SinResultadosProps) {
  const pedir = `/?${new URLSearchParams({ feed: "solicitudes", pedir: cortarTexto(texto, TITULO_DE_SOLICITUD_MAXIMO) })}`;

  return (
    <div className="mx-auto max-w-md px-2 py-14 text-center">
      <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[color:var(--brand-tint)] shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]">
        <span aria-hidden="true" className="text-3xl">🔍</span>
      </div>
      <div role="status">
        <p className="break-words font-heading text-lg font-semibold text-[color:var(--fg)]">
          {primeraPagina ? "Ya no hay más resultados" : titular(texto, sinFiltros)}
        </p>
        {!primeraPagina && radio !== null && (
          <p className="mt-1 text-sm text-[color:var(--fg-muted)]">Buscamos a menos de {Math.round(radio / 1000)} km de tu zona.</p>
        )}
      </div>

      {primeraPagina ? (
        <div className="mt-5">
          <Link href={primeraPagina} className={clasesDeBoton("secondary", "lg")}>Volver al principio</Link>
        </div>
      ) : (
        <>
          {sePuedePedir && (
            <div className="mt-5">
              <p className="mb-3 text-sm text-[color:var(--fg-muted)]">Pídelo: quienes venden cerca de ti podrán mandarte su oferta.</p>
              <AuthLink href={pedir} prefetch={false} className={clasesDeBoton("primary", "lg")}>Pedirlo</AuthLink>
            </div>
          )}
          {(radio !== null || sinFiltros) && (
            <div className="mt-3 flex flex-wrap justify-center gap-3">
              {radio !== null && <ElegirZona>Cambiar zona o distancia</ElegirZona>}
              {sinFiltros && <Link href={sinFiltros} className={clasesDeBoton("secondary", "lg")}>Quitar filtros</Link>}
            </div>
          )}
          {categorias.length > 0 && (
            <div className="mt-8">
              <p className="mb-3 text-sm text-[color:var(--fg-muted)]">También puedes ver</p>
              <div className="flex flex-wrap justify-center gap-3">
                {categorias.map(({ slug, nombre }) => (
                  <Link key={slug} href={`/buscar?category=${slug}`} className={clasesDeBoton("secondary", "lg")}>{nombre}</Link>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
