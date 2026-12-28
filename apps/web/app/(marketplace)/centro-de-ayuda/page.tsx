import type { Metadata } from "next";
import { ChevronDown, Mail, ShieldCheck } from "lucide-react";
import AuthLink from "@/components/auth/auth-link";
import { BajarLaApp } from "@/components/shared/bajar-la-app";
import { AbrirRespuesta } from "./abrir-respuesta";
import { CONSEJOS_DE_SEGURIDAD, CORREO_DE_SOPORTE, TEMAS_DE_AYUDA, type Pregunta } from "@/lib/ayuda/preguntas";

export const metadata: Metadata = {
  title: "Centro de ayuda",
  description: "Cómo comprar, vender, usar las comunidades y cuidarte en VICINO.",
};

const TARJETA = "overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]";
const TITULO = "font-heading text-lg font-bold text-[color:var(--fg)]";

const INDICE = [
  { id: "seguridad", titulo: "Seguridad" },
  ...TEMAS_DE_AYUDA.map(({ id, titulo }) => ({ id, titulo })),
  { id: "contacto", titulo: "Escríbenos" },
];

function Respuesta({ pasos, texto, enlace, tiendas }: Pregunta) {
  // A otro tema de esta página va como los del índice: así el teclado y el lector siguen desde ahí.
  const Enlace = enlace?.href.startsWith("#") ? "a" : AuthLink;
  return (
    <div className="space-y-2 px-4 pb-4 text-sm leading-relaxed text-[color:var(--fg)]">
      {pasos && (
        <ol className="list-decimal space-y-1.5 pl-5">
          {pasos.map((paso) => <li key={paso}>{paso}</li>)}
        </ol>
      )}
      {texto && <p>{texto}</p>}
      {enlace && (
        <Enlace href={enlace.href} className="inline-flex min-h-11 items-center font-semibold text-brand-texto underline underline-offset-4">
          {enlace.texto}
        </Enlace>
      )}
      {tiendas && <BajarLaApp />}
    </div>
  );
}

/** Se lee sin sesión y sin JavaScript: cada respuesta es un <details> con su dirección. */
export default function CentroDeAyudaPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-8 px-4 py-8 md:py-12">
      <AbrirRespuesta />
      <header>
        <h1 className="mb-2 font-heading text-3xl font-bold">Centro de ayuda</h1>
        <p className="text-sm text-[color:var(--fg-muted)]">Elige un tema o toca una pregunta.</p>
        <nav aria-label="Temas" className="mt-4 flex flex-wrap gap-2">
          {INDICE.map(({ id, titulo }) => (
            <a key={id} href={`#${id}`} className="inline-flex min-h-11 items-center rounded-full border border-[color:var(--border)] px-4 text-sm font-medium text-[color:var(--fg)] hover:bg-[color:var(--sidebar-bg)]">
              {titulo}
            </a>
          ))}
        </nav>
      </header>

      <section id="seguridad" aria-labelledby="seguridad-titulo" className="scroll-mt-24 space-y-3">
        <h2 id="seguridad-titulo" className={TITULO}>Compra y vende con seguridad</h2>
        <ul className={`${TARJETA} space-y-2.5 p-4 text-sm leading-relaxed text-[color:var(--fg)]`}>
          {CONSEJOS_DE_SEGURIDAD.map((consejo) => (
            <li key={consejo} className="flex gap-3">
              <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-brand-texto" />
              <span>{consejo}</span>
            </li>
          ))}
        </ul>
      </section>

      {TEMAS_DE_AYUDA.map(({ id, titulo, preguntas }) => (
        <section key={id} id={id} aria-labelledby={`${id}-titulo`} className="scroll-mt-24 space-y-3">
          <h2 id={`${id}-titulo`} className={TITULO}>{titulo}</h2>
          <div className={`${TARJETA} divide-y divide-[color:var(--border)]`}>
            {preguntas.map((pregunta) => (
              <details key={pregunta.id} id={pregunta.id} className="group scroll-mt-24">
                <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-4 py-3 text-sm font-semibold text-[color:var(--fg)] [&::-webkit-details-marker]:hidden">
                  <span className="flex-1">{pregunta.pregunta}</span>
                  <ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
                </summary>
                <Respuesta {...pregunta} />
              </details>
            ))}
          </div>
        </section>
      ))}

      <section id="contacto" aria-labelledby="contacto-titulo" className="scroll-mt-24 space-y-3">
        <h2 id="contacto-titulo" className={TITULO}>¿No encontraste tu respuesta?</h2>
        <div className={`${TARJETA} p-4 text-sm leading-relaxed text-[color:var(--fg)]`}>
          <p>Escríbenos desde el correo de tu cuenta y cuéntanos qué pasó. Si puedes, agrega una captura de pantalla.</p>
          <a href={`mailto:${CORREO_DE_SOPORTE}`} className="mt-1 inline-flex min-h-11 items-center gap-2 font-semibold text-brand-texto underline underline-offset-4">
            <Mail aria-hidden="true" className="size-4 shrink-0" />
            {CORREO_DE_SOPORTE}
          </a>
        </div>
      </section>
    </div>
  );
}
