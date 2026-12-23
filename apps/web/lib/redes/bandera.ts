/**
 * Interruptor de la bandeja de Instagram y Messenger. Solo la cadena "1" la enciende.
 *
 * Apagada no existe nada de ella: el webhook responde 404, sus pantallas no se
 * encuentran y la lista de /chat no consulta sus tablas. Por eso el codigo y la
 * migracion pueden entrar en cualquier orden. Encendida, nadie ve nada hasta que un
 * admin conecta una cuenta en /admin/redes.
 *
 * Es NEXT_PUBLIC porque la leen tambien componentes de cliente: cambiarla pide un
 * build. OJO: apagarla con cuentas conectadas deja a Meta sin respuesta, y a la hora
 * Meta da de baja la pagina. Para parar una cuenta esta «Pausar» en /admin/redes.
 */
export const BANDEJA_META_ACTIVA = process.env.NEXT_PUBLIC_VICINO_BANDEJA_META === "1";
