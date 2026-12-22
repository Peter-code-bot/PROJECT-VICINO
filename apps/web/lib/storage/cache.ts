/**
 * Cabecera de cache para los objetos de Storage cuya ruta es unica.
 *
 * Supabase pone max-age=3600 por defecto. Con eso, cada visitante vuelve a
 * descargar la misma foto de producto una vez por hora: el 91% del egress del
 * proyecto sale de ahi, y el egress es lo que decide si el plan aguanta.
 *
 * Un ano es seguro AQUI y solo aqui porque estas rutas llevan timestamp
 * (y en un caso ademas un sufijo aleatorio), asi que cada subida aterriza en
 * una ruta nueva y NINGUN objeto se sobrescribe jamas. Editar una foto no
 * reemplaza el archivo: crea otro y cambia la URL guardada en la fila.
 *
 * NO usar en verification-documents: son documentos privados que se borran al
 * resolverse la solicitud, y no deben quedarse un ano en la cache de nadie.
 */
export const CACHE_INMUTABLE = "31536000"; // 1 ano, en segundos
