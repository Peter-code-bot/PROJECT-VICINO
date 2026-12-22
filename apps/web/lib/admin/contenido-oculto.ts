import * as Sentry from "@sentry/nextjs";
import { publicProfileName, type ReportReason, type ReportTargetType } from "@vicino/shared";
import { otrasMitades, reportadosPorSeguridadInfantil } from "@/lib/admin/seguridad-infantil";
import { firmarAdjuntos, leerAdjuntos } from "@/lib/chat/attachments";
import { textoHorario } from "@/lib/comunidades/eventos/vista-evento";
import { firmarImagenesComunidad, leerImagenes } from "@/lib/comunidades/media";
import { createAdminClient } from "@/lib/supabase/admin";
import type { createClient } from "@/lib/supabase/server";

type Sesion = Awaited<ReturnType<typeof createClient>>;

/** Cuantos se miran de cada tipo: sus ids tienen que caber en la direccion de una consulta. */
export const ULTIMOS_REPORTES = 100;

interface Leido {
  id: string;
  titulo: string | null;
  texto: string | null;
  /** De quien es y lo que ayude a reconocerlo. */
  detalle: string;
  /** Tal como estan en la base. */
  fotos: string[];
}

export interface Oculto extends Omit<Leido, "fotos"> {
  /** null: hay una foto, pero no se pudo firmar. */
  fotos: Array<string | null>;
  motivos: ReportReason[];
  /** Cuando se cerro su ultimo reporte. */
  cerradoAt: string | null;
  seguridadInfantil: boolean;
}

export type LecturaDeOcultos = { fallo: true } | { fallo: false; ocultos: Oculto[]; alTope: boolean };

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

const LECTORES: Record<ReportTargetType, Lector> = {
  listing: {
    leer: async (sesion, ids) => {
      const { data, error } = await sesion
        .from("products_services")
        .select(`
          id, titulo, descripcion, estatus, imagen_principal,
          creador:profiles!creador_id(nombre, es_vendedor, seller_type, nombre_negocio)
        `)
        .in("id", ids)
        .eq("is_hidden", true)
        .neq("estatus", "eliminado");
      const leidos = (data ?? []).map(({ id, titulo, descripcion, estatus, imagen_principal, creador }) => ({
        id,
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
        .select("id, texto, attachments, autor:profiles!autor_id(nombre, es_vendedor, seller_type, nombre_negocio)")
        .in("id", ids)
        .eq("is_hidden", true);
      const leidos = (data ?? []).map(({ id, texto, attachments, autor }) => ({
        id,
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
          id, rating, comentario,
          reviewer:profiles!reviewer_id(nombre, es_vendedor, seller_type, nombre_negocio),
          reviewed:profiles!reviewed_id(nombre, es_vendedor, seller_type, nombre_negocio)
        `)
        .in("id", ids)
        .eq("is_hidden", true);
      const leidos = (data ?? []).map(({ id, rating, comentario, reviewer, reviewed }) => ({
        id,
        titulo: null,
        texto: comentario,
        detalle: juntar(
          `De ${publicProfileName(reviewer, "?")} sobre ${publicProfileName(reviewed, "?")}`,
          `${rating} de 5`,
        ),
        fotos: [],
      }));
      return { leidos, error };
    },
  },
  community_post: {
    leer: async (sesion, ids) => {
      const { data, error } = await sesion
        .from("community_posts")
        .select(`
          id, cuerpo, imagenes, parent_post_id,
          autor:profiles!author_id(nombre, es_vendedor, seller_type, nombre_negocio),
          comunidad:communities!community_id(nombre)
        `)
        .in("id", ids)
        .eq("is_hidden", true);
      const leidos = (data ?? []).map(({ id, cuerpo, imagenes, parent_post_id, autor, comunidad }) => ({
        id,
        titulo: null,
        texto: cuerpo,
        detalle: juntar(
          `${parent_post_id ? "Comentario" : "Publicación"} de ${publicProfileName(autor, "?")}`,
          `Comunidad: ${comunidad?.nombre ?? "?"}`,
        ),
        fotos: leerImagenes(imagenes),
      }));
      return { leidos, error };
    },
    firmar: firmarDeComunidad,
  },
  community_event: {
    // community_events no se puede leer con ninguna sesion.
    leer: async (_sesion, ids) => {
      const { data, error } = await createAdminClient()
        .from("community_events")
        .select(`
          id, titulo, descripcion, inicia_at, termina_at, foto_path,
          creador:profiles!creado_por(nombre, es_vendedor, seller_type, nombre_negocio),
          comunidad:communities!community_id(nombre)
        `)
        .in("id", ids)
        .eq("oculto_por_moderacion", true);
      const leidos = (data ?? []).map((evento) => ({
        id: evento.id,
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
};

const ABIERTOS: ReadonlySet<string> = new Set(["pending", "reviewed"]);

/**
 * De los ultimos reportes cerrados, lo que sigue oculto y no tiene otro abierto,
 * ni el ni su otra mitad: ese esta en su cola. Primero lo ultimo que se cerro.
 * Parte de los reportes y no de lo oculto porque tambien hay cosas ocultas que
 * nadie reporto (cuentas internas, siembras) y esas no se restauran aqui.
 *
 * Los eventos y las fotos de comunidades se leen con el cliente de servidor:
 * llamar SOLO despues de comprobar el rol.
 */
export async function leerOcultos(tipo: ReportTargetType, sesion: Sesion): Promise<LecturaDeOcultos> {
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
  if (ultimos.length === 0) return { fallo: false, ocultos: [], alTope };

  const { leer, firmar } = LECTORES[tipo];
  const { leidos, error } = await leer(sesion, [...new Set(ultimos.map(({ target_id }) => target_id))]);
  if (error) return noSePudo(error);
  if (leidos.length === 0) return { fallo: false, ocultos: [], alTope };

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
    tipo === "user" ? new Set<string>() : await reportadosPorSeguridadInfantil(tipo, cerrados.map(({ id }) => id));
  const firmas = await firmar?.(sesion, cerrados.flatMap(({ fotos }) => fotos), avisar);

  return {
    fallo: false,
    alTope,
    ocultos: cerrados.map((oculto) => ({
      ...oculto,
      fotos: oculto.fotos.map((foto) => (firmas ? (firmas.get(foto) ?? null) : foto)),
      seguridadInfantil: infantiles.has(oculto.id),
    })),
  };
}
