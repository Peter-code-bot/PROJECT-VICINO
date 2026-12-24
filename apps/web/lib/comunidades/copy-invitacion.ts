import type { EstadoVista, ResultadoCanje } from "./tipos";

/**
 * Lo que dice la pagina de una invitacion (/comunidades/unirse/[token]).
 *
 * Modulo puro, sin nada de servidor: lo leen la pagina y el boton de unirme,
 * que es de cliente. Los textos del plan van en ASCII; aqui llevan sus tildes.
 */

/** Los estados de vista_invitacion_comunidad, mas el enlace que no existe. */
export type EstadoPaginaInvitacion = EstadoVista | "no_existe";

/** Los dos resultados del canje que se quedan en la pagina (no navegan). */
export type ResultadoEnEspera = Extract<ResultadoCanje, "solicitud" | "ya_habias_solicitado">;

export interface CopyInvitacion {
  titulo: string;
  texto: string;
}

const PIDE_OTRO = "Pide uno nuevo a quien te lo compartió.";

const COPY_POR_ESTADO: Readonly<Record<EstadoPaginaInvitacion, CopyInvitacion>> = {
  vigente: {
    titulo: "Te invitaron a una comunidad",
    texto: "Únete para ver lo que comparten sus vecinos.",
  },
  no_existe: {
    titulo: "Este enlace no funciona",
    texto: "Revisa que esté completo o pide uno nuevo a quien te lo compartió.",
  },
  caducada: { titulo: "Este enlace ya caducó", texto: PIDE_OTRO },
  revocada: { titulo: "Este enlace ya no está activo", texto: PIDE_OTRO },
  agotada: { titulo: "Este enlace ya se usó todas las veces", texto: PIDE_OTRO },
  no_disponible: {
    titulo: "Esta comunidad no está disponible",
    texto: "Puede que la hayan cerrado.",
  },
};

/** El enlace vigente que manda una solicitud en vez de dar la entrada. */
const VIGENTE_CON_APROBACION: CopyInvitacion = {
  titulo: COPY_POR_ESTADO.vigente.titulo,
  texto: "Para entrar, alguien de la comunidad revisa tu solicitud. Te avisaremos cuando te acepten.",
};

/** Para quien ya está dentro, sin importar cómo esté el enlace: ya no lo necesita. */
export const YA_ERES_PARTE: CopyInvitacion = {
  titulo: "Ya eres parte de esta comunidad",
  texto: "Entra para ver lo que comparten sus vecinos.",
};

const COPY_POR_RESULTADO: Readonly<Record<ResultadoEnEspera, string>> = {
  solicitud: "Listo: enviamos tu solicitud. Te avisaremos cuando te acepten.",
  ya_habias_solicitado: "Ya habías pedido unirte. Te avisaremos cuando te acepten.",
};

export function copyDeEstado(estado: EstadoPaginaInvitacion, pideAprobacion = false): CopyInvitacion {
  return estado === "vigente" && pideAprobacion ? VIGENTE_CON_APROBACION : COPY_POR_ESTADO[estado];
}

export function copyDeResultado(r: ResultadoEnEspera): string {
  return COPY_POR_RESULTADO[r];
}
