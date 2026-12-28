import { z } from "zod";

/**
 * Esquemas Zod de comunidades para organizadores: enlaces de invitacion,
 * eventos, publicaciones fijadas, sacar y vetar miembros y verificar al
 * organizador.
 *
 * LOS LIMITES REALES VIVEN EN LA BASE, no aqui. Estos esquemas son un espejo
 * para dar un error legible antes de gastar una peticion: si alguien los
 * salta, la RPC rechaza igual con 22023 o 23514. Cada numero copia la RPC de
 * supabase/migrations/20261214120000_comunidades_organizadores.sql
 * (crear_invitacion_comunidad, crear_evento_comunidad, editar_evento_comunidad).
 *
 * Fechas del evento: `inicio` y `fin` son instantes ISO 8601 (con `Z` o con
 * desplazamiento explicito), no horas de pared. Aqui solo se comparan entre
 * si (fin > inicio y a lo mas 14 dias). "Empieza en el futuro" y "a lo mas un
 * ano" dependen del reloj y se dejan a la base, que es la autoridad: sus
 * mensajes llegan a la persona por traducirErrorComunidad.
 */

// --- Invitaciones -----------------------------------------------------------

export const INVITACION_DIAS = [7, 30, 90, 365] as const;
export const INVITACION_MAX_USOS = 5000;
/** El token del enlace: 32 bytes en hexadecimal minuscula. */
export const TOKEN_INVITACION_RE = /^[0-9a-f]{64}$/;

// --- Eventos ----------------------------------------------------------------

export const EVENTO_TITULO_MIN = 3;
export const EVENTO_TITULO_MAX = 120;
export const EVENTO_DESCRIPCION_MAX = 2000;
export const EVENTO_LUGAR_MIN = 3;
export const EVENTO_LUGAR_MAX = 120;
export const EVENTO_DIRECCION_MAX = 200;
export const EVENTO_CUPO_MAX = 100000;
export const EVENTO_DURACION_MAX_DIAS = 14;
/** Tope de la ruta de la foto (comunidades_limite('ruta_imagen_caracteres')). */
const EVENTO_FOTO_PATH_MAX = 512;

const MS_POR_DIA = 24 * 60 * 60 * 1000;

const uuid = z.string().uuid();

// --- Invitaciones: esquemas -------------------------------------------------

/** crear_invitacion_comunidad(p_community_id, p_dias, p_max_usos, p_entra_directo). */
export const crearInvitacionSchema = z.object({
  communityId: uuid,
  dias: z
    .literal([...INVITACION_DIAS], { error: "Elige 7, 30, 90 o 365 días" })
    .default(30),
  maxUsos: z
    .number({ error: `El tope de usos va de 1 a ${INVITACION_MAX_USOS}` })
    .int(`El tope de usos va de 1 a ${INVITACION_MAX_USOS}`)
    .min(1, `El tope de usos va de 1 a ${INVITACION_MAX_USOS}`)
    .max(INVITACION_MAX_USOS, `El tope de usos va de 1 a ${INVITACION_MAX_USOS}`)
    .nullable()
    .default(null),
  entraDirecto: z.boolean().default(true),
});

/** revocar_invitacion_comunidad(p_invite_id). */
export const revocarInvitacionSchema = z.object({
  inviteId: uuid,
});

/** canjear_invitacion_comunidad(p_token) y vista_invitacion_comunidad(p_token). */
export const tokenInvitacionSchema = z
  .string({ error: "Enlace inválido" })
  .trim()
  .toLowerCase()
  .regex(TOKEN_INVITACION_RE, "Enlace inválido");

// --- Eventos: esquemas ------------------------------------------------------

const latitud = z
  .number({ error: "Ubicación inválida" })
  .finite("Ubicación inválida")
  .min(-90, "Ubicación inválida")
  .max(90, "Ubicación inválida");

const longitud = z
  .number({ error: "Ubicación inválida" })
  .finite("Ubicación inválida")
  .min(-180, "Ubicación inválida")
  .max(180, "Ubicación inválida");

/** Instante ISO 8601 con `Z` o con desplazamiento explicito. */
const instante = (mensaje: string) => z.iso.datetime({ offset: true, error: mensaje });

/** Cadena vacia -> null, igual que NULLIF(btrim(...), '') en la RPC. */
const textoOpcional = (max: number, mensaje: string) =>
  z
    .string()
    .trim()
    .max(max, mensaje)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

const camposEvento = {
  titulo: z
    .string({ error: "Escribe un título" })
    .trim()
    .min(EVENTO_TITULO_MIN, `El título debe tener entre ${EVENTO_TITULO_MIN} y ${EVENTO_TITULO_MAX} caracteres`)
    .max(EVENTO_TITULO_MAX, `El título debe tener entre ${EVENTO_TITULO_MIN} y ${EVENTO_TITULO_MAX} caracteres`),
  descripcion: z
    .string()
    .trim()
    .max(EVENTO_DESCRIPCION_MAX, `La descripción no puede pasar de ${EVENTO_DESCRIPCION_MAX} caracteres`)
    .default(""),
  inicio: instante("Fecha de inicio inválida"),
  fin: instante("Fecha de fin inválida").nullable().optional(),
  lugarNombre: z
    .string({ error: "Escribe el lugar" })
    .trim()
    .min(EVENTO_LUGAR_MIN, `El lugar debe tener entre ${EVENTO_LUGAR_MIN} y ${EVENTO_LUGAR_MAX} caracteres`)
    .max(EVENTO_LUGAR_MAX, `El lugar debe tener entre ${EVENTO_LUGAR_MIN} y ${EVENTO_LUGAR_MAX} caracteres`),
  lugarDireccion: textoOpcional(
    EVENTO_DIRECCION_MAX,
    `La dirección no puede pasar de ${EVENTO_DIRECCION_MAX} caracteres`,
  ),
  lat: latitud.nullable().optional(),
  lng: longitud.nullable().optional(),
  fotoPath: textoOpcional(EVENTO_FOTO_PATH_MAX, "Foto inválida"),
  cupo: z
    .number({ error: `El cupo va de 1 a ${EVENTO_CUPO_MAX}` })
    .int(`El cupo va de 1 a ${EVENTO_CUPO_MAX}`)
    .min(1, `El cupo va de 1 a ${EVENTO_CUPO_MAX}`)
    .max(EVENTO_CUPO_MAX, `El cupo va de 1 a ${EVENTO_CUPO_MAX}`)
    .nullable()
    .optional(),
};

interface DatosEventoParaRefinar {
  inicio: string;
  fin?: string | null;
  lat?: number | null;
  lng?: number | null;
}

/**
 * Reglas que cruzan campos: fin despues del inicio y a lo mas 14 dias (se
 * comparan instantes, no textos) y coordenadas las dos o ninguna.
 */
function refinarEvento(v: DatosEventoParaRefinar, ctx: z.RefinementCtx): void {
  if (v.fin != null) {
    const diferencia = Date.parse(v.fin) - Date.parse(v.inicio);
    if (!(diferencia > 0 && diferencia <= EVENTO_DURACION_MAX_DIAS * MS_POR_DIA)) {
      ctx.addIssue({
        code: "custom",
        path: ["fin"],
        message: `El fin debe ser después del inicio y a lo más ${EVENTO_DURACION_MAX_DIAS} días después`,
      });
    }
  }
  if ((v.lat == null) !== (v.lng == null)) {
    ctx.addIssue({
      code: "custom",
      path: [v.lat == null ? "lat" : "lng"],
      message: "Ubicación inválida",
    });
  }
}

/** crear_evento_comunidad(p_community_id, ...). */
export const crearEventoSchema = z
  .object({ communityId: uuid, ...camposEvento })
  .superRefine(refinarEvento);

const EVENTO_INVALIDO = "Evento inválido";
const textoDelEvento = z.string({ error: EVENTO_INVALIDO });

/**
 * Lo que se edita de un evento, tal como lo dio la base al abrir el formulario:
 * la RPC lo compara con lo guardado para saber si alguien lo cambio mientras
 * tanto. No se recorta ni se rehace nada; lo demas de la fila se quita.
 */
const eventoAlAbrir = z.object(
  {
    titulo: textoDelEvento,
    descripcion: textoDelEvento,
    inicia_at: instante(EVENTO_INVALIDO),
    termina_at: instante(EVENTO_INVALIDO).nullable(),
    lugar_nombre: textoDelEvento,
    lugar_direccion: textoDelEvento.nullable(),
    lugar_lat: latitud.nullable(),
    lugar_lng: longitud.nullable(),
    foto_path: textoDelEvento.nullable(),
    cupo: z.number({ error: EVENTO_INVALIDO }).int(EVENTO_INVALIDO).nullable(),
  },
  { error: EVENTO_INVALIDO },
);

/**
 * editar_evento_comunidad_v2(p_event_id, ..., p_abierto): los mismos campos, con
 * eventId y como estaba al abrirlo. Sin `abierto` guarda sin comparar.
 */
export const editarEventoSchema = z
  .object({ eventId: uuid, ...camposEvento, abierto: eventoAlAbrir.optional() })
  .superRefine(refinarEvento);

/** alternar_asistencia_evento(p_event_id, p_asistir): el estado deseado, no un alternar. */
export const asistenciaSchema = z.object({
  eventId: uuid,
  asistir: z.boolean(),
});

// --- Fijadas, miembros y organizador ---------------------------------------

/** fijar_publicacion_comunidad(p_post_id, p_fijar). */
export const fijarPublicacionSchema = z.object({
  postId: uuid,
  fijar: z.boolean(),
});

/** Estado deseado de una guardada personal de comunidad. */
export const guardarPublicacionSchema = z.object({
  postId: uuid,
  guardada: z.boolean(),
});

/** Cursor de guardado (el instante puede llevar offset de PostgreSQL). */
export const publicacionesGuardadasSchema = z.object({
  cursor: z.object({
    time: z.iso.datetime({ offset: true }),
    id: uuid,
  }).nullable(),
  limit: z.number().int().min(1).max(30).default(30),
});

/** expulsar_miembro_comunidad(p_community_id, p_user_id, p_vetar). */
export const expulsarMiembroSchema = z.object({
  communityId: uuid,
  userId: uuid,
  vetar: z.boolean().default(true),
});

/** quitar_veto_comunidad(p_community_id, p_user_id). */
export const vetoSchema = z.object({
  communityId: uuid,
  userId: uuid,
});

/** verificar_comunidad_organizador(p_community_id, p_verificar). */
export const verificarOrganizadorSchema = z.object({
  communityId: uuid,
  verificar: z.boolean(),
});

export type CrearInvitacionInput = z.infer<typeof crearInvitacionSchema>;
export type RevocarInvitacionInput = z.infer<typeof revocarInvitacionSchema>;
export type TokenInvitacion = z.infer<typeof tokenInvitacionSchema>;
export type CrearEventoInput = z.infer<typeof crearEventoSchema>;
export type EditarEventoInput = z.infer<typeof editarEventoSchema>;
export type AsistenciaInput = z.infer<typeof asistenciaSchema>;
export type FijarPublicacionInput = z.infer<typeof fijarPublicacionSchema>;
export type ExpulsarMiembroInput = z.infer<typeof expulsarMiembroSchema>;
export type VetoInput = z.infer<typeof vetoSchema>;
export type VerificarOrganizadorInput = z.infer<typeof verificarOrganizadorSchema>;
