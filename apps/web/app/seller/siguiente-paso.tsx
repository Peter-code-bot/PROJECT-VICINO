import Link from "next/link";
import { urlPerfilVendedor } from "@/lib/navigation/url-perfil-vendedor";
import { BotonCompartirTienda } from "./boton-compartir-tienda";

interface SiguientePasoProps {
  vendedorId: string;
  /** Publicaciones disponibles, las que ve cualquiera. */
  activas: number;
  /** En pausa, agotadas, en borrador o en revisión. Solo cuentan cuando no hay ninguna activa. */
  sinVerse: number;
}

const PUBLICAR = "/vender?from=%2Fseller";

/** Qué proponer según lo que la tienda ya tiene. */
function propuesta({ activas, sinVerse }: Pick<SiguientePasoProps, "activas" | "sinVerse">) {
  if (activas > 1) {
    return { titulo: "Comparte tu tienda", texto: "Manda el enlace por WhatsApp o ponlo en tus redes: ahí están tus publicaciones activas." };
  }
  if (activas === 1) {
    return {
      titulo: "Haz crecer tu tienda",
      texto: "Tienes una publicación activa. Agrega otra o comparte tu tienda con tus clientes.",
      enlace: { href: PUBLICAR, texto: "Publicar otra" },
    };
  }
  if (sinVerse > 0) {
    return {
      titulo: "Ninguna de tus publicaciones está activa",
      texto: "Mientras sigan así, tus clientes no las encuentran.",
      enlace: { href: "/seller/listings", texto: "Ver mis publicaciones" },
    };
  }
  return {
    titulo: "Publica lo que vendes",
    texto: "Tu tienda no tiene publicaciones. Agrega una para que puedan comprarte.",
    enlace: { href: PUBLICAR, texto: "Publicar" },
  };
}

/** Lo primero del resumen: qué hacer ahora. Sin esto, quien empezaba solo veía ceros. */
export function SiguientePaso({ vendedorId, activas, sinVerse }: SiguientePasoProps) {
  const { titulo, texto, enlace } = propuesta({ activas, sinVerse });
  return (
    <section
      aria-labelledby="siguiente-paso"
      className="flex flex-col gap-4 rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
    >
      <div className="min-w-0 space-y-1">
        <h2 id="siguiente-paso" className="font-heading text-base font-bold text-[color:var(--fg)] sm:text-lg">{titulo}</h2>
        <p className="text-sm text-[color:var(--fg-muted)]">{texto}</p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {enlace && (
          <Link
            href={enlace.href}
            className="inline-flex min-h-11 items-center justify-center rounded-[var(--r-pill)] bg-[color:var(--fg)] px-4 text-sm font-semibold text-[color:var(--bg)] transition-opacity hover:opacity-90"
          >
            {enlace.texto}
          </Link>
        )}
        {activas > 0 && <BotonCompartirTienda url={urlPerfilVendedor(vendedorId)} />}
      </div>
    </section>
  );
}
