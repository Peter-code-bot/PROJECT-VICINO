import type { Metadata } from "next";
import * as Sentry from "@sentry/nextjs";
import { communityCategoryName } from "@vicino/shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database.types";
import { withCommunityPhotos } from "@/lib/comunidades/group-photo";
import { normalizarTokenInvitacion } from "@/lib/comunidades/invitaciones";
import { copyDeEstado, YA_ERES_PARTE, type EstadoPaginaInvitacion } from "@/lib/comunidades/copy-invitacion";
import { traducirErrorComunidad } from "@/lib/comunidades/errores";
import type { EstadoVista } from "@/lib/comunidades/tipos";
import { formatoFechaHoraPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { loginPara } from "@/lib/auth/acceso-invitado";
import {
  VistaInvitacion,
  type AccesoInvitacion,
  type ComunidadInvitada,
  type EventoInvitacion,
} from "@/components/comunidades/invitacion/vista-invitacion";

/**
 * /comunidades/unirse/[token]: la pagina de un enlace de invitacion, tambien
 * sin sesion (lib/auth/acceso-invitado.ts la deja publica).
 *
 * Solo LEE: vista_invitacion_comunidad e invitacion_pide_aprobacion son solo de
 * service_role y no escriben nada. Canjear es una escritura y corre unicamente
 * con el toque de "Unirme" (BotonUnirme), nunca al abrir la pagina: un abridor
 * de vistas previas (WhatsApp, un antivirus de correo) no debe gastar un uso
 * del enlace.
 *
 * El cliente de service_role vive solo aqui (archivo de servidor, con
 * server-only en lib/supabase/admin.ts). Al navegador cruzan el token, que ya
 * esta en su barra de direcciones, la foto firmada y, solo a quien ya es
 * parte, el id de su comunidad.
 */
export const dynamic = "force-dynamic";

/**
 * Ni indice, ni Referer, ni canonical: la URL lleva el token, y el token abre
 * la comunidad a quien lo tenga. El titulo tampoco la nombra, para que la
 * vista previa de un chat no diga a donde lleva el enlace.
 */
export const metadata: Metadata = {
  title: "Invitación a una comunidad",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  alternates: { canonical: null },
};

interface Props {
  params: Promise<{ token: string }>;
}

type ClienteDelServidor = ReturnType<typeof createAdminClient>;
type ClienteDeLaSesion = Awaited<ReturnType<typeof createClient>>;
type FilaVista = Database["public"]["Functions"]["vista_invitacion_comunidad"]["Returns"][number];
/** Con un estado que no es vigente la RPC manda NULL en el resto, aunque el tipo generado no lo diga. */
type FilaLeida = { [K in keyof FilaVista]: FilaVista[K] | null };

const ESTADOS: ReadonlySet<string> = new Set<EstadoVista>([
  "vigente",
  "caducada",
  "revocada",
  "agotada",
  "no_disponible",
]);

const TAGS = { action: "vista_invitacion_comunidad", area: "comunidades" } as const;
const TAGS_APROBACION = { action: "invitacion_pide_aprobacion", area: "comunidades" } as const;
const TAGS_YA_ES_PARTE = { action: "invitacion_ya_es_parte", area: "comunidades" } as const;
const SIN_ACCESO: AccesoInvitacion = { tipo: "ninguno" };
/** No hay a donde entrar: el enlace no existe, o la comunidad esta cerrada u oculta. */
const SIN_COMUNIDAD: ReadonlySet<EstadoPaginaInvitacion> = new Set(["no_existe", "no_disponible"]);
/** Con cuantos de sus 64 caracteres se busca un enlace. Con ellos no se abre nada. */
const INICIO_DEL_TOKEN = 8;

export default async function UnirseComunidadPage({ params }: Props) {
  const token = normalizarTokenInvitacion((await params).token);
  // Un token con otra forma no toca la base: mismo aviso que uno que no existe.
  if (!token) return <VistaInvitacion aviso={copyDeEstado("no_existe")} comunidad={null} acceso={SIN_ACCESO} />;

  const admin = createAdminClient();
  const supabase = await createClient();
  const [vista, sesion] = await Promise.all([
    admin.rpc("vista_invitacion_comunidad", { p_token: token }),
    supabase.auth.getUser(),
  ]);

  if (vista.error) {
    // El error de PostgREST no lleva el token: viaja en el cuerpo, y el cuerpo
    // que adjunta la integracion de Supabase lo redacta saneo-supabase.ts.
    Sentry.captureException(vista.error, { tags: TAGS });
    return (
      <VistaInvitacion
        aviso={{ titulo: traducirErrorComunidad(vista.error), texto: "Vuelve a abrir el enlace en un momento." }}
        comunidad={null}
        acceso={SIN_ACCESO}
      />
    );
  }

  // Cero filas: el token no existe.
  const fila: FilaLeida | undefined = vista.data?.[0];
  if (fila && !esEstadoVista(fila.estado)) {
    Sentry.captureException(new Error("vista_invitacion_comunidad devolvio un estado desconocido"), { tags: TAGS });
  }
  const estado: EstadoPaginaInvitacion = fila && esEstadoVista(fila.estado) ? fila.estado : "no_existe";
  const conSesion = sesion.data.user !== null;
  const vigente = estado === "vigente" ? fila : undefined;
  const [comunidad, conAprobacion, suComunidad] = await Promise.all([
    vigente ? comunidadInvitada(admin, vigente) : null,
    vigente?.es_privada ? pideAprobacion(admin, token) : false,
    conSesion && !SIN_COMUNIDAD.has(estado) ? comunidadSiYaEsParte(admin, supabase, token) : null,
  ]);

  return (
    <VistaInvitacion
      aviso={suComunidad ? YA_ERES_PARTE : copyDeEstado(estado, conAprobacion)}
      comunidad={comunidad}
      acceso={suComunidad ? { tipo: "entrar", communityId: suComunidad } : accesoPara(estado, token, conSesion, conAprobacion)}
    />
  );
}

/**
 * La comunidad del enlace, si quien mira ya es parte de ella. Si no lo es, o no se pudo leer, null: la pagina se ve
 * como para cualquiera y al tocar decide la base.
 *
 * La vista previa no lo dice, asi que son dos lecturas: de que comunidad es el enlace, y si quien mira es miembro, que
 * se pregunta con su propia sesion. Un filtro viaja en la direccion de la peticion, y ahi no va el token entero: se
 * busca por como empieza y aqui se compara completo.
 */
async function comunidadSiYaEsParte(
  admin: ClienteDelServidor,
  supabase: ClienteDeLaSesion,
  token: string,
): Promise<string | null> {
  const enlaces = await admin
    .from("community_invites")
    .select("community_id, token")
    .like("token", `${token.slice(0, INICIO_DEL_TOKEN)}%`);
  if (enlaces.error) Sentry.captureException(enlaces.error, { tags: TAGS_YA_ES_PARTE });
  const communityId = enlaces.data?.find((enlace) => enlace.token === token)?.community_id;
  if (!communityId) return null;
  const { data, error } = await supabase.rpc("es_miembro_de_comunidad", { p_community_id: communityId });
  if (error) Sentry.captureException(error, { tags: TAGS_YA_ES_PARTE });
  return data === true ? communityId : null;
}

/**
 * Si el enlace manda una solicitud en vez de dar la entrada. Solo se pregunta de una privada: a una publica se entra
 * directo. Sin respuesta (PGRST202: la base todavia no tiene la funcion) la pagina dice lo de siempre, y al tocar
 * decide la base.
 */
async function pideAprobacion(admin: ClienteDelServidor, token: string): Promise<boolean> {
  const { data, error } = await admin.rpc("invitacion_pide_aprobacion", { p_token: token });
  if (error && error.code !== "PGRST202") Sentry.captureException(error, { tags: TAGS_APROBACION });
  return data === true;
}

function esEstadoVista(valor: string | null): valor is EstadoVista {
  return valor !== null && ESTADOS.has(valor);
}

/**
 * Para quien no es parte, o no se supo. Con sesion, el boton sale en todo
 * estado que tenga comunidad detras (tambien caducada, revocada y agotada):
 * canjear es quien decide, y deja pasar a quien ya era miembro o ya habia
 * canjeado ese enlace.
 *
 * Sin sesion, "Crear cuenta" solo con el enlace vigente: con uno cerrado, una
 * cuenta recien creada no podria pasar. "Ya tengo cuenta" si, por si quien lo
 * abre ya estaba dentro.
 */
function accesoPara(
  estado: EstadoPaginaInvitacion,
  token: string,
  conSesion: boolean,
  pideAprobacion: boolean,
): AccesoInvitacion {
  if (SIN_COMUNIDAD.has(estado)) return SIN_ACCESO;
  if (conSesion) return { tipo: "unirme", token, pideAprobacion };
  const ruta = `/comunidades/unirse/${token}`;
  return {
    tipo: "cuenta",
    registro: estado === "vigente" ? `/register?next=${encodeURIComponent(destinoAutenticadoSeguro(ruta))}` : null,
    login: loginPara(ruta),
  };
}

async function comunidadInvitada(admin: ClienteDelServidor, fila: FilaLeida): Promise<ComunidadInvitada> {
  // La vista no devuelve el id de la comunidad. La ruta de la foto empieza por
  // el (<comunidad>/<usuario>/<archivo>.webp) y withCommunityPhotos la valida
  // entera antes de firmar. Firma service_role: la foto de una privada tambien
  // sale, porque quien tiene el enlace ya fue invitado (comentario de la RPC).
  const fotoPath = fila.foto_path;
  const [conFoto] = await withCommunityPhotos(admin, [{ id: fotoPath?.split("/")[0] ?? "", foto_path: fotoPath }]);
  return {
    nombre: fila.nombre?.trim() || "Comunidad",
    fotoUrl: conFoto?.foto_url ?? null,
    categoria: communityCategoryName(fila.categoria_id),
    esPrivada: fila.es_privada,
    miembros: fila.miembros_count,
    organizador: fila.organizador_nombre?.trim() || null,
    evento: eventoDeFila(fila),
  };
}

/** Sin titulo o con una fecha que no se lee, no hay evento: mejor nada que una fecha falsa. */
function eventoDeFila(fila: FilaLeida): EventoInvitacion | null {
  const titulo = fila.evento_titulo?.trim();
  const iniciaAt = fila.evento_inicia_at;
  if (!titulo || !iniciaAt) return null;
  const cuando = fechaPuebla(iniciaAt);
  if (!cuando) return null;
  return { titulo, iniciaAt, cuando, lugar: fila.evento_lugar?.trim() || null };
}

function fechaPuebla(iso: string): string | null {
  try {
    return formatoFechaHoraPuebla(iso);
  } catch {
    return null;
  }
}
