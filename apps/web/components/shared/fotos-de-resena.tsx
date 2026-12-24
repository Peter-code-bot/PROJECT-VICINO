/** Las fotos que alguien subió con su reseña. Solo las de nuestro almacén, que es a donde se suben. */
export function FotosDeResena({ fotos }: { fotos: string[] | null | undefined }) {
  const nuestras = (fotos ?? []).filter((foto) =>
    foto.startsWith(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/review-media/`));
  if (nuestras.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {nuestras.map((foto, i) => (
        // eslint-disable-next-line @next/next/no-img-element -- next/image tira la pagina si la URL es de otro dominio
        <img key={foto} src={foto} alt={`Foto ${i + 1} de la reseña`} loading="lazy" className="h-24 w-24 rounded-xl object-cover" />
      ))}
    </div>
  );
}
