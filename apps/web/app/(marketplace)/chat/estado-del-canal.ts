import type { EstadoCanal } from "./whatsapp/hilo-whatsapp";

/** Si por esa cuenta se puede contestar. Null es que no se pudo leer, y eso no es una pausa. */
export function estadoDelCanal(canal: { estado: string; conexion?: string } | null): EstadoCanal {
  if (!canal) return "desconocido";
  // Soltada va antes que en pausa: aunque el equipo quite la pausa, por ahi ya no se contesta.
  if (canal.conexion === "desconectada") return "desconectado";
  return canal.estado === "activo" ? "activo" : "pausado";
}
