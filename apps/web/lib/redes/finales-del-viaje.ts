import { DESCONECTAR_EN_WHATSAPP_BUSINESS, type RedConectable } from "./estados-de-conexion";

/**
 * Cómo puede terminar un viaje a Meta sin conectar nada. Es una lista cerrada: la
 * base guarda uno de estos motivos y la página lo explica. Lo que diga Meta no se
 * guarda ni se enseña.
 */
export const MOTIVOS_DEL_VIAJE = [
  "cancelada",
  "vencida",
  "codigo_vencido",
  "meta_no_responde",
  "falta_permiso",
  "cuenta_personal",
  "sin_cuentas",
] as const;
export type MotivoDelViaje = (typeof MOTIVOS_DEL_VIAJE)[number];

/**
 * Lo que se comparte en cada red, para quien no administra ninguna. Un Instagram personal
 * tampoco aparece, ni un número que no esté ya en la app WhatsApp Business.
 */
const SIN_CUENTAS: Record<RedConectable, { titulo: string; texto: string }> = {
  instagram: {
    titulo: "No encontramos ninguna cuenta profesional",
    texto: "Si tu Instagram es personal, cámbialo a profesional en su app y vuelve a intentarlo. Si lo administra otra persona, pídele que lo conecte.",
  },
  messenger: { titulo: "No encontramos ninguna página que administres", texto: "Pídele a quien la administra que la conecte." },
  whatsapp: {
    titulo: "No encontramos ningún número para conectar",
    texto: "Tiene que ser el que ya usas en la app WhatsApp Business. Inténtalo con ese, o pídele a quien lo administra que lo conecte.",
  },
};

/** Quien termina un viaje puede conectar. Quien comprueba una que ya tenía, no siempre: ahí se dice con `sePuedeConectar`. */
export function finalSinConectar(motivo: MotivoDelViaje, red: RedConectable, sePuedeConectar = true): { titulo: string; texto: string } {
  switch (motivo) {
    case "cancelada": {
      const texto = "Puedes intentarlo cuando quieras.";
      // Quien cancela ya terminó en la ventana de Meta: su teléfono puede seguir conectado.
      const enElTelefono = `Para desconectar el número en WhatsApp Business: ${DESCONECTAR_EN_WHATSAPP_BUSINESS}.`;
      return { titulo: "No se conectó nada", texto: red === "whatsapp" ? `${texto} ${enElTelefono}` : texto };
    }
    case "vencida":
    case "codigo_vencido":
      return { titulo: "Esto se venció", texto: "No se conectó nada. Empieza de nuevo en «Mis redes»." };
    case "meta_no_responde":
      return { titulo: "Meta no contestó", texto: "No se conectó nada. Inténtalo de nuevo en unos minutos." };
    case "falta_permiso":
      return { titulo: "Falta un permiso", texto: "Es el de leer y contestar mensajes. Vuelve a conectar y déjalo prendido." };
    case "cuenta_personal":
      return {
        titulo: "Tu Instagram es personal",
        texto: `Cámbialo a cuenta profesional en la app de Instagram y ${sePuedeConectar ? "vuelve a intentarlo" : "escríbenos"}.`,
      };
    case "sin_cuentas":
      return SIN_CUENTAS[red];
  }
}
