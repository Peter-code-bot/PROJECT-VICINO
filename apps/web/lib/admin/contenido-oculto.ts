import * as Sentry from "@sentry/nextjs";
import { publicProfileName, type ReportReason, type ReportTargetType } from "@vicino/shared";
import { fotosNuestras } from "@/components/shared/fotos-de-resena";
import { leerCuentasInternas } from "@/lib/admin/cuentas-internas";
import { publicacionesConservadas } from "@/lib/admin/publicaciones-conservadas";
import { otrasMitades, reportadosPorSeguridadInfantil, type MarcaInfantil } from "@/lib/admin/seguridad-infantil";
import { firmarAdjuntos, leerAdjuntos } from "@/lib/chat/attachments";
import { textoHorario } from "@/lib/comunidades/eventos/vista-evento";
import { COMMUNITY_PHOTO_BUCKET, readCommunityPhotoPath } from "@/lib/comunidades/group-photo";
import { firmarImagenesComunidad, leerImagenes } from "@/lib/comunidades/media";
import { createAdminClient } from "@/lib/supabase/admin";
import type { createClient } from "@/lib/supabase/server";

type Sesion = Awaited<ReturnType<typeof createClient>>;

/** Una solicitud reportada no se oculta: se cierra, y no hay nada que restaurar. */
export type TipoQueSeOculta = Exclude<ReportTargetType, "purchase_request">;

/** Cuantos se miran de cada tipo: sus ids tienen que caber en la direccion de una consulta. */
export const ULTIMOS_REPORTES = 100;

interface Leido {
  id: string;
  dueno: string | null;
  titulo: string | null;
  texto: string | null;
  /** De quien es y lo que ayude a reconocerlo. */
  detalle: string;
  /** Tal como estan en la base. */
  fotos: string[];
  /** Ya se elimino y se conserva: no se restaura. */
  conservada?: boolean;
}

export interface Oculto extends Omit<Leido, "dueno" | "fotos"> {
  /** null: hay una foto, pero no se pudo firmar. */
  fotos: Array<string | null>;
  motivos: ReportReason[];
  /** Cuando se cerro su ultimo reporte. */
  cerradoAt: string | null;
  seguridadInfantil: boolean;
}

export type LecturaDeOcultos =
  | { fallo: true }
  | {
      fallo: false;
      ocultos: Oculto[];
      /** Cuantos mas hay que solo ve y decide un admin. De esos no sale nada de aqui. */
      reservados: number;
      alTope: boolean;
    };

interface Lector {
  /** De esos, los que estan ocultos. */
  leer: (sesion: Sesion, ids: string[]) => Promise<{ leidos: Leido[]; error: unknown }>;
  /** Solo si sus fotos viven en un bucket privado. */
  firmar?: (sesion: Sesion, rutas: string[], alFallar: (error: unknown) => void) => Promise<Map<string, string>>;
}

/** Con el cliente de servidor: a quien modera, la sesion no le firma lo de una comunidad privada. */
const firmarDeComunidad: Lector["firmar"] = (_sesion, rutas, alFallar) =>
  firmarImagenesComunidad(createAdminClient(), rutas, alFallar);

const juntar = (...partes: Array<string | null | undefined>) => partes.filter(Boolean).join(" · ");

const LECTORES: Record<TipoQueSeOculta, Lector> = {
  listing: {
    leer: async (sesion, ids) => {
      const { data, error } = await sesion
        .from("products_services")
        .select(`
          id, creador_id, titulo, descripcion, estatus, imagen_principal,
          creador:profiles!creador_id(nombre, es_vendedor, seller_type, nombre_negocio)
        `)
        .in("id", ids)
        .eq("is_hidden", true)
        .neq("estatus", "eliminado");
      const leidos = (data ?? []).map(({ id, creador_id, titulo, descripcion, estatus, imagen_principal, creador }) => ({
        id,
        dueno: creador_id,
        titulo,
        texto: descripcion,
        detalle: juntar(`Vendedor: ${publicProfileName(creador, "?")}`, estatus),
        fotos: imagen_principal ? [imagen_principal] : [],
      }));
      return { leidos, error };
    },
  },
  user: {
    leer: async (sesion, ids) => {
      const { data, error } = await sesion
        .from("profiles")
        .select("id, username, nombre, es_vendedor, seller_type, nombre_negocio")
        .in("id", ids)
        .eq("is_hidden", true);
      const leidos = (data ?? []).map((perfil) => ({
        id: perfil.id,
        dueno: perfil.id,
        titulo: publicProfileName(perfil),
        texto: null,
        detalle: perfil.username ? `@${perfil.username}` : "",
        fotos: [],
      }));
      return { leidos, error };
    },
  },
  message: {
    leer: async (sesion, ids) => {
      const { data, error } = await sesion
        .from("messages")
        .select("id, autor_id, texto, attachments, autor:profiles!autor_id(nombre, es_vendedor, seller_type, nombre_negocio)")
        .in("id", ids)
        .eq("is_hidden", true);
      const leidos = (data ?? []).map(({ id, autor_id, texto, attachments, autor }) => ({
        id,
        dueno: autor_id,
        titulo: null,
        texto,
        detalle: `De ${publicProfileName(autor, "?")}`,
        fotos: leerAdjuntos(attachments).map(({ path }) => path),
      }));
      return { leidos, error };
    },
    firmar: firmarAdjuntos,
  },
  review: {
    leer: async (sesion, ids) => {
      const { data, error } = await sesion
        .from("reviews")
        .select(`
          id, reviewer_id, rating, comentario, fotos,
          reviewer:profiles!reviewer_id(nombre, es_vendedor, seller_type, nombre_negocio),
          reviewed:profiles!reviewed_id(nombre, es_vendedor, seller_type, nombre_negocio)
        `)
        .in("id", ids)
        .eq("is_hidden", true);
      const leidos = (data ?? []).map(({ id, reviewer_id, rating, comentario, fotos, reviewer, reviewed }) => ({
        id,
        dueno: reviewer_id,
        titulo: null,
        texto: comentario,
        detalle: juntar(
          `De ${publicProfileName(reviewer, "?")} sobre ${publicProfileName(reviewed, "?")}`,
          `${rating} de 5`,
        ),
        fotos: fotosNuestras(fotos),
      }));
      return { leidos, error };
    },
  },
  community_post: {
    leer: async (sesion, ids) => {
      const { data, error } = await sesion
        .from("community_posts")
        .select(`
          id, author_id, cuerpo, imagenes, parent_post_id,
          autor:profiles!author_id(nombre, es_vendedor, seller_type, nombre_negocio),
          comunidad:communities!community_id(nombre)
        `)
        .in("id", ids)
        .eq("is_hidden", true);
      const { conservadas, error: errorConservadas } = await publicacionesConservadas(sesion, ids);
      const leidos = (data ?? []).map(({ id, author_id, cuerpo, imagenes, parent_post_id, autor, comunidad }) => ({
        id,
        dueno: author_id,
        titulo: null,
        texto: cuerpo,
        detalle: juntar(
          `${parent_post_id ? "Comentario" : "Publicación"} de ${publicProfileName(autor, "?")}`,
          `Comunidad: ${comunidad?.nombre ?? "?"}`,
        ),
        fotos: leerImagenes(imagenes),
        conservada: conservadas.has(id),
      }));
      return { leidos, error: error ?? errorConservadas };
    },
    firmar: firmarDeComunidad,
  },
  community_event: {
    // community_events no se puede leer con ninguna sesion.
    leer: async (_sesion, ids) => {
      const { data, error } = await createAdminClient()
        .from("community_events")
        .select(`
          id, creado_por, titulo, descripcion, inicia_at, termina_at, foto_path,
          creador:profiles!creado_por(nombre, es_vendedor, seller_type, nombre_negocio),
          comunidad:communities!community_id(nombre)
        `)
        .in("id", ids)
        .eq("oculto_por_moderacion", true);
      const leidos = (data ?? []).map((evento) => ({
        id: evento.id,
        dueno: evento.creado_por,
        titulo: evento.titulo,
        texto: evento.descripcion,
        detalle: juntar(
          `Evento de ${publicProfileName(evento.creador, "?")}`,
          `Comunidad: ${evento.comunidad?.nombre ?? "?"}`,
          textoHorario(evento.inicia_at, evento.termina_at),
        ),
        fotos: evento.foto_path ? [evento.foto_path] : [],
      }));
      return { leidos, error };
    },
    firmar: firmarDeComunidad,
  },
  community: {
    // La sesion de quien modera no lee una comunidad oculta ni una privada ajena.
    leer: async (_sesion, ids) => {
      const { data, error } = await createAdminClient()
        .from("communities")
        .select(`
          id, owner_id, nombre, descripcion, foto_path,
          administra:profiles!owner_id(nombre, es_vendedor, seller_type, nombre_negocio)
        `)
        .in("id", ids)
        .eq("is_hidden", true)
        .is("archived_at", null);
      const leidos = (data ?? []).map(({ id, owner_id, nombre, descripcion, foto_path, administra }) => {
        const foto = readCommunityPhotoPath(foto_path, id);
        return {
          id,
          dueno: owner_id,
          titulo: nombre,
          texto: descripcion,
          detalle: `Administra: ${publicProfileName(administra, "nadie")}`,
          fotos: foto ? [foto] : [],
        };
      });
      return { leidos, error };
    },
    firmar: (_sesion, rutas, alFallar) =>
      firmarImagenesComunidad(createAdminClient(), rutas, alFallar, COMMUNITY_PHOTO_BUCKET),
  },
};

const ABIERTOS: ReadonlySet<string> = new Set(["pending", "reviewed"]);

/**
 * De los ultimos reportes cerrados, lo que sigue oculto y no tiene otro abierto,
 * ni el ni su otra mitad: ese esta en su cola. Primero lo ultimo que se cerro.
 * Parte de los reportes y no de lo oculto porque tambien hay cosas ocultas que
 * nadie reporto (siembras) y esas no se restauran aqui. Lo de las cuentas internas
 * se oculto a proposito (20261102120000): no sale aunque alguien lo reportara.
 *
 * Lo reportado por seguridad infantil lo restaura un admin: a quien no lo es solo
 * se le dice cuantos hay, sin firmar sus fotos.
 *
 * Las comunidades, sus eventos y sus fotos se leen con el cliente de servidor:
 * llamar SOLO despues de comprobar el rol.
 */
export async function leerOcultos(
  tipo: TipoQueSeOculta,
  sesion: Sesion,
  isAdmin: boolean,
): Promise<LecturaDeOcultos> {
  const avisar = (error: unknown) => {
    Sentry.captureException(error, { tags: { action: `ocultos_${tipo}@moderation` } });
  };
  const noSePudo = (error: unknown): LecturaDeOcultos => {
    avisar(error);
    return { fallo: true };
  };

  const { data: ultimos, error: errorUltimos } = await sesion
    .from("reports")
    .select("target_id")
    .eq("target_type", tipo)
    .in("status", ["resolved", "dismissed"])
    .order("reviewed_at", { ascending: false, nullsFirst: false })
    .limit(ULTIMOS_REPORTES);
  if (errorUltimos) return noSePudo(errorUltimos);
  const alTope = ultimos.length === ULTIMOS_REPORTES;
  if (ultimos.length === 0) return { fallo: false, ocultos: [], reservados: 0, alTope };

  const { leer, firmar } = LECTORES[tipo];
  const { leidos: todos, error } = await leer(sesion, [...new Set(ultimos.map(({ target_id }) => target_id))]);
  if (error) return noSePudo(error);
  if (todos.length === 0) return { fallo: false, ocultos: [], reservados: 0, alTope };
  const internas = await leerCuentasInternas(createAdminClient());
  if (!internas.ok) return { fallo: true }; // El aviso ya lo dejo ella.
  const leidos = todos.filter(({ dueno }) => !dueno || !internas.tipos.has(dueno));
  if (leidos.length === 0) return { fallo: false, ocultos: [], reservados: 0, alTope };

  const ids = leidos.map(({ id }) => id);
  const { mitades, error: errorMitades } = await otrasMitades(tipo, ids);
  if (errorMitades) return noSePudo(errorMitades);
  const { data: reportes, error: errorReportes } = await sesion
    .from("reports")
    .select("target_id, reason, status, reviewed_at")
    .in("target_id", [...ids, ...mitades.keys()]);
  if (errorReportes) return noSePudo(errorReportes);

  const cerrados = leidos
    .flatMap((leido) => {
      const suyos = reportes.filter(({ target_id }) => (mitades.get(target_id) ?? target_id) === leido.id);
      if (suyos.some(({ status }) => ABIERTOS.has(status))) return [];
      const fechas = suyos.flatMap(({ reviewed_at }) => reviewed_at ?? []).sort();
      return [{ ...leido, motivos: [...new Set(suyos.map(({ reason }) => reason))], cerradoAt: fechas.at(-1) ?? null }];
    })
    .sort((a, b) => (b.cerradoAt ?? "").localeCompare(a.cerradoAt ?? ""));

  const infantiles =
    tipo === "user" ? new Map<string, MarcaInfantil>() : await reportadosPorSeguridadInfantil(tipo, cerrados.map(({ id }) => id));
  // Sin poder comprobarlo no se dice que sean de ese motivo. El aviso ya lo dejo ella.
  if (!isAdmin && [...infantiles.values()].includes("sin_comprobar")) return { fallo: true };
  const suyos = isAdmin ? cerrados : cerrados.filter(({ id }) => !infantiles.has(id));
  const firmas = await firmar?.(sesion, suyos.flatMap(({ fotos }) => fotos), avisar);

  return {
    fallo: false,
    alTope,
    reservados: cerrados.length - suyos.length,
    ocultos: suyos.map(({ id, titulo, texto, detalle, fotos, conservada, motivos, cerradoAt }) => ({
      id,
      titulo,
      texto,
      detalle,
      fotos: fotos.map((foto) => (firmas ? (firmas.get(foto) ?? null) : foto)),
      conservada,
      motivos,
      cerradoAt,
      seguridadInfantil: infantiles.has(id),
    })),
  };
}
