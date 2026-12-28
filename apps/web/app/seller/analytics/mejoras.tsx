import Link from "next/link";
import { VIDEO_EXT_RE } from "@/lib/video-thumbnail";

export interface PublicacionPorMejorar {
  id: string;
  titulo: string;
  tipo: string;
  descripcion: string;
  precio: number | null;
  imagen_principal: string | null;
  galeria_imagenes: string[] | null;
  updated_at: string | null;
}

const VISIBLES = 5;
const DIAS_SIN_CAMBIOS = 90;
const DIA_MS = 24 * 60 * 60 * 1000;

/** Lo que le falta, lo que más ayuda primero. `peso` es el lugar de lo primero que falta. */
function loQueFalta(publicacion: PublicacionPorMejorar, ahora: number) {
  const { tipo, descripcion, precio, imagen_principal, galeria_imagenes, updated_at } = publicacion;
  const galeria = galeria_imagenes?.length ? galeria_imagenes : imagen_principal ? [imagen_principal] : [];
  const dias = updated_at ? Math.floor((ahora - Date.parse(updated_at)) / DIA_MS) : 0;
  const faltas = [
    galeria.length === 0 && "No tiene fotos.",
    !descripcion.trim() && "No tiene descripción.",
    // Un servicio sin precio suele ser por cotización, y así está bien.
    precio === null && tipo === "producto" && "No dice el precio.",
    galeria.length === 1 && (VIDEO_EXT_RE.test(galeria[0]!) ? "Solo tiene un video." : "Solo tiene una foto."),
    dias >= DIAS_SIN_CAMBIOS && `Lleva ${dias} días sin cambios: revisa que siga al día.`,
  ];
  return { peso: faltas.findIndex(Boolean), textos: faltas.filter((falta) => falta !== false) };
}

/** Qué mejorar en cada publicación, con el botón para arreglarlo. Si todo está bien, no ocupa lugar. */
export function MejorasDeMisPublicaciones(
  { publicaciones, ahora, recarga }: { publicaciones: PublicacionPorMejorar[] | null; ahora: Date; recarga: string },
) {
  const porMejorar = (publicaciones ?? [])
    .map(({ id, titulo, ...resto }) => ({ id, titulo, ...loQueFalta({ id, titulo, ...resto }, ahora.getTime()) }))
    .filter(({ textos }) => textos.length > 0)
    .sort((a, b) => a.peso - b.peso || b.textos.length - a.textos.length);
  if (publicaciones && porMejorar.length === 0) return null;
  const demas = porMejorar.length - VISIBLES;

  return (
    <section className="space-y-3" aria-labelledby="mejoras-de-publicaciones">
      <h2 id="mejoras-de-publicaciones" className="text-sm font-medium">Qué mejorar en tus publicaciones</h2>
      {!publicaciones ? (
        <p className="text-xs text-destructive" role="status">No pudimos revisar tus publicaciones ahora. {recarga}.</p>
      ) : (
        <ul className="space-y-2">
          {porMejorar.slice(0, VISIBLES).map(({ id, titulo, textos }) => (
            <li key={id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-card p-4 shadow-sm">
              <div className="min-w-0 flex-1 basis-40">
                <p className="break-words text-sm font-semibold">{titulo}</p>
                <p className="text-sm text-muted-foreground">{textos.join(" ")}</p>
              </div>
              <Link
                href={`/vender/${id}/editar`}
                aria-label={`Mejorar ${titulo}`}
                className="inline-flex min-h-11 items-center justify-center rounded-[var(--r-pill)] bg-[color:var(--fg)] px-4 text-sm font-semibold text-[color:var(--bg)] transition-opacity hover:opacity-90"
              >
                Mejorar
              </Link>
            </li>
          ))}
        </ul>
      )}
      {demas > 0 ? (
        <Link href="/seller/listings" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
          {demas === 1 ? "Hay otra por mejorar" : `Hay otras ${demas} por mejorar`} en Mis publicaciones
        </Link>
      ) : null}
    </section>
  );
}
