/**
 * Boton secundario de la pagina del evento ("Descargar .ics", "Google
 * Calendar", "Cómo llegar"); 44 px de alto para el dedo.
 *
 * Vive en un modulo sin "use client" a proposito: un string exportado desde
 * un modulo cliente le llega a un Server Component como referencia de
 * cliente, no como texto, y la clase se perderia sin error de compilacion.
 */
export const CLASE_BOTON_EVENTO =
  "inline-flex h-11 items-center gap-1.5 rounded-full bg-[color:var(--card-2)] px-4 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]";
