import Link from "next/link";
import { EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";

interface AvisoEnRevisionProps {
  /** De qué se habla, si no lo dice ya el sitio donde sale: la cuenta entera, o cuántas publicaciones. */
  de?: "cuenta" | number;
  /** En la ficha, donde se comparte: se dice por qué todavía no se puede. */
  dondeSeComparte?: boolean;
  className?: string;
}

const titulo = (de: AvisoEnRevisionProps["de"]) =>
  de === "cuenta" ? "Tu cuenta" : de === 1 ? "Una de tus publicaciones" : de && `${de} de tus publicaciones`;

/**
 * Lo que lee quien publica cuando algo suyo está en revisión y nadie más lo ve. El texto es
 * siempre el mismo: ni el motivo, ni quién lo pidió. La página decide en el servidor si sale,
 * y solo para su dueño.
 */
export function AvisoEnRevision({ de, dondeSeComparte, className }: AvisoEnRevisionProps) {
  const nombre = titulo(de);
  return (
    <div className={cn("flex items-start gap-2.5 rounded-xl border border-[color:var(--warning)]/40 bg-[color:var(--warning)]/15 px-4 py-3 text-sm leading-snug text-[color:var(--fg)]", className)}>
      <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--warning)]" aria-hidden />
      <p className="min-w-0">
        {nombre && <strong className="block font-semibold">{nombre}</strong>}
        {typeof de === "number" && de > 1 ? "Están en revisión y por ahora solo tú las ves." : "Está en revisión y por ahora solo tú la ves."}{" "}
        {dondeSeComparte && "Podrás compartir tu publicación cuando se publique. "}
        Si crees que es un error,{" "}
        {/* El relleno no mueve el renglón: solo hace el enlace tocable con el dedo. */}
        <Link href="/centro-de-ayuda#contacto" className="py-3.5 font-semibold underline underline-offset-2">escríbenos</Link>.
      </p>
    </div>
  );
}
