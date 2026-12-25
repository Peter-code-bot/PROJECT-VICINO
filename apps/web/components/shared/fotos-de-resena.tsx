import { FotoQueCrece } from "./foto-que-crece";

type Fotos = ReadonlyArray<string | null> | null | undefined;

/** Las que están en nuestro almacén, que es a donde se suben: la base acepta cualquier dirección, y también huecos. */
export function fotosNuestras(fotos: Fotos): string[] {
  const almacen = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/review-media/`;
  return (fotos ?? []).filter((foto): foto is string => typeof foto === "string" && foto.startsWith(almacen));
}

/** Las fotos que alguien subió con su reseña. */
export function FotosDeResena({ fotos }: { fotos: Fotos }) {
  const nuestras = fotosNuestras(fotos);
  if (nuestras.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {nuestras.map((foto, i) => <FotoQueCrece key={foto} src={foto} alt={`Foto ${i + 1} de la reseña`} />)}
    </div>
  );
}
