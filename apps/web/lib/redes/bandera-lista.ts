/**
 * La lista de quien puede conectar sus redes, y /admin/redes, que es donde vive.
 *
 * Hay lista si «Mis redes» esta encendida y hay alguna red que conectar en ella: cada una
 * pide su bandeja (CON_SU_BANDEJA, en lib/redes/config.ts), y con cualquiera basta. Lo demas
 * de esa pagina es de la bandeja de Instagram y Messenger, y sale solo con ella.
 *
 * Va aparte de ese archivo porque tambien la lee el menu del panel, que corre en el navegador.
 */
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

export const LISTA_DE_TIENDAS_ACTIVA = CONECTAR_REDES_ACTIVO && (BANDEJA_META_ACTIVA || BANDEJA_WHATSAPP_ACTIVA);

/** /admin/redes existe para una de las dos cosas, o para ambas. */
export const PANEL_DE_REDES_ACTIVO = BANDEJA_META_ACTIVA || LISTA_DE_TIENDAS_ACTIVA;
