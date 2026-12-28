/**
 * Interruptor de las etiquetas y el recordatorio que quien vende guarda de un cliente.
 * Solo la cadena "1" los enciende.
 *
 * Apagado, el chat no dibuja el boton ni la hoja, la lista no filtra por etiqueta y
 * nadie consulta fichas_de_cliente. Nace apagado: son notas sobre otra persona, y el
 * Aviso de Privacidad tiene que decirlo antes de encenderlo.
 *
 * Es NEXT_PUBLIC porque lo leen componentes de cliente: cambiarlo pide un build.
 */
export const FICHAS_DE_CLIENTE_ACTIVAS = process.env.NEXT_PUBLIC_VICINO_FICHAS_DE_CLIENTE === "1";
