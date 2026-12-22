import type { PostComunidad, PublicacionFijada } from "@/lib/comunidades/tipos";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { PostCard } from "./post-card";

interface FijadasProps {
  /** publicaciones_fijadas_de_comunidad: a lo mas 3, la mas reciente primero. */
  publicaciones: PublicacionFijada[];
  /** Eventos por publicacion: una fijada de evento pinta su tarjeta, igual que en el muro. */
  eventos: ReadonlyMap<string, EventoConFoto>;
  currentUserId: string | null;
  puedoModerar: boolean;
  puedoReaccionar: boolean;
  puedoFijar: boolean;
  nombreComunidad?: string;
  onFijada: (post: PostComunidad, fijada: boolean) => void;
  onBorrada: (postId: string) => void;
  onCambio: (postId: string, cambios: Partial<PostComunidad>) => void;
}

/**
 * Las fijadas, arriba del muro, con la etiqueta "Fijada". Cada una sigue
 * tambien en su lugar del muro: MuroComunidad tiene las dos listas y las
 * mantiene iguales (likes, borrar, quitar de fijadas). Quien fijo no se dice
 * en ningun lado: la base nunca lo devuelve.
 */
export function Fijadas({
  publicaciones,
  eventos,
  currentUserId,
  puedoModerar,
  puedoReaccionar,
  puedoFijar,
  nombreComunidad,
  onFijada,
  onBorrada,
  onCambio,
}: FijadasProps) {
  if (publicaciones.length === 0) return null;
  return (
    <section aria-label="Publicaciones fijadas" className="space-y-3">
      {publicaciones.map((publicacion) => (
        <PostCard
          key={publicacion.id}
          post={publicacion}
          currentUserId={currentUserId}
          puedoModerar={puedoModerar}
          puedoReaccionar={puedoReaccionar}
          nombreComunidad={nombreComunidad}
          evento={eventos.get(publicacion.id)}
          fijada
          puedoFijar={puedoFijar}
          onFijada={onFijada}
          onBorrada={onBorrada}
          onCambio={onCambio}
        />
      ))}
    </section>
  );
}
