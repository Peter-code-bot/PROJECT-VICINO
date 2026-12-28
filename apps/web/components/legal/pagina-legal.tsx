import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { TEXTOS_LEGALES, textoLegal, type DocumentoLegal, type TextoLegal } from "@vicino/shared";
import { diaDelCambio, DOCUMENTOS_LEGALES } from "@/lib/legal/documentos";
import { leerTextoVigente, textoAnunciado } from "@/lib/legal/vigentes";
import { createClient } from "@/lib/supabase/server";
import { cargarTextoLegal } from "./cargar-texto";

export interface PropsDePaginaLegal {
  searchParams: Promise<{ version?: string | string[] }>;
}

const TITULO: Record<DocumentoLegal, { texto: string; margen: string }> = {
  terminos: { texto: "Términos y Condiciones de Uso", margen: "mb-2" },
  aviso: { texto: "Aviso de Privacidad Integral", margen: "mb-1" },
};

/** Lo que hay que saber antes de leer: si este texto todavía no vale, o si ya no. */
function Nota({ children, href, enlace }: { children: ReactNode; href: string; enlace: string }) {
  return (
    <div className="mb-6 rounded-2xl bg-card-2 px-4 pb-1 pt-3 text-sm shadow-[inset_0_0_0_1px_var(--border)]">
      {children}
      <p>
        <Link href={href} className="inline-flex min-h-11 items-center font-semibold text-brand-texto underline">{enlace}</Link>
      </p>
    </div>
  );
}

async function pintar(documento: DocumentoLegal, texto: TextoLegal, nota: ReactNode) {
  const Texto = await cargarTextoLegal(documento, texto.version);
  const titulo = TITULO[documento];
  return (
    <div className="max-w-3xl mx-auto px-4 py-8 md:py-12">
      {nota}
      <h1 className={`text-3xl font-heading font-bold ${titulo.margen}`}>{titulo.texto}</h1>
      <Texto {...texto} />
    </div>
  );
}

/**
 * El texto que vale hoy según la base. Con `?version=` sale ese texto exacto: así enlaza
 * la confirmación, para que se lea lo mismo que se acepta.
 */
export async function paginaDelVigente(documento: DocumentoLegal, { searchParams }: PropsDePaginaLegal) {
  const { version } = await searchParams;
  const pedido = typeof version === "string" ? textoLegal(documento, version) : undefined;
  const supabase = await createClient();
  const [vigente, anunciado] = await Promise.all([leerTextoVigente(supabase, documento), textoAnunciado(supabase, documento)]);
  const texto = pedido ?? vigente ?? TEXTOS_LEGALES[documento][0];
  const rutas = DOCUMENTOS_LEGALES[documento];
  if (vigente && texto.version !== vigente.version) {
    return pintar(documento, texto, <Nota href={rutas.vigente} enlace="Leer el actual"><p className="font-semibold">Este texto no es el que vale hoy.</p></Nota>);
  }
  return pintar(documento, texto, anunciado && (
    <Nota href={rutas.proximo} enlace="Leer el que viene">
      <p className="font-semibold">El {diaDelCambio(anunciado.vigenteDesde)} empieza a valer un texto nuevo.</p>
    </Nota>
  ));
}

/** El texto que se está anunciando. Si no hay cambio anunciado, o esta web no lo tiene, lleva al que vale. */
export async function paginaDelProximo(documento: DocumentoLegal, { searchParams }: PropsDePaginaLegal) {
  const { version } = await searchParams;
  const anunciado = await textoAnunciado(await createClient(), documento, typeof version === "string" ? version : undefined);
  const { vigente } = DOCUMENTOS_LEGALES[documento];
  if (!anunciado) redirect(vigente);
  return pintar(documento, anunciado.texto, (
    <Nota href={vigente} enlace="Leer el actual">
      <p className="font-semibold">Este texto empieza a valer el {diaDelCambio(anunciado.vigenteDesde)}.</p>
      <p className="text-fg-muted">Hasta ese día vale el actual.</p>
    </Nota>
  ));
}
