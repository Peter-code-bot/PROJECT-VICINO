"use server";

/**
 * Eventos de una comunidad: "Asistire", la lista que se pide bajo demanda y,
 * para el mando, crear, editar, cancelar y ver quien asiste.
 *
 * SOLO se exportan funciones async: en un archivo "use server" cualquier otra
 * exportacion es un endpoint publico, y un export de tipo da 500.
 *
 * Mismo orden que actions.ts: sesion -> freno -> validador -> RPC ->
 * revalidatePath. Devuelve `{ data }` o `{ error }`; los errores de la base
 * pasan por traducirErrorComunidad y solo lo inesperado va a Sentry.
 */

import { headers } from "next/headers";
import * as Sentry from "@sentry/nextjs";
import {
  asistenciaSchema,
  crearEventoSchema,
  editarEventoSchema,
  type CrearEventoInput,
  type EditarEventoInput,
} from "@vicino/shared";
import { z } from "zod";
import { revalidatePath } from "@/lib/revalidate-session";
import { createClient } from "@/lib/supabase/server";
import { enforce, getClientIp, readHeavyRateLimit, writeRateLimit } from "@/lib/rate-limit";
import {
  traducirErrorComunidad,
  CODIGO_CUOTA,
  CODIGO_PERMISO,
  CODIGO_NO_EXISTE,
  CODIGO_ARGUMENTO,
  CODIGO_CAMBIO,
  CODIGO_DUPLICADO,
} from "@/lib/comunidades/errores";
import { leerBooleano, leerNumero, leerTexto } from "@/lib/comunidades/tipos";
import { esRutaDeAutor } from "@/lib/comunidades/media";
import { argumentosDeCursor, siguienteCursorPersona, type CursorPersona } from "@/lib/comunidades/cursor-persona";
import { conFotosFirmadas, leerEventosConFoto } from "@/lib/comunidades/eventos/leer-eventos";
import { porQueNoHayUsuario } from "@/lib/comunidades/sin-usuario";
import type { AsistenteLeido, EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";

/**
 * Sin lugares (23514), no miembro o cuenta suspendida (42501), evento que no
 * se ve (P0002), cancelado o ya paso (22023), cambiado por alguien mas mientras
 * se editaba (PT409): el sistema funcionando, no un incidente.
 */
const CODIGOS_ESPERADOS = new Set([
  CODIGO_CUOTA,
  CODIGO_PERMISO,
  CODIGO_NO_EXISTE,
  CODIGO_ARGUMENTO,
  CODIGO_DUPLICADO,
  CODIGO_CAMBIO,
]);

const TAGS_ASISTENCIA = { action: "alternar_asistencia_evento", area: "comunidades" } as const;
const TAGS_LISTA = { action: "eventos_de_comunidad", area: "comunidades" } as const;
const TAGS_CREAR = { action: "crear_evento_comunidad", area: "comunidades" } as const;
const TAGS_EDITAR = { action: "editar_evento_comunidad", area: "comunidades" } as const;
const TAGS_COMO_QUEDO = { action: "detalle_evento@editar", area: "comunidades" } as const;
const TAGS_CANCELAR = { action: "cancelar_evento_comunidad", area: "comunidades" } as const;
const TAGS_ASISTENTES = { action: "asistentes_de_evento", area: "comunidades" } as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Asistentes por pagina (asistentes_de_evento acota de 1 a 100). */
const PAGINA_ASISTENTES = 50;

const listaSchema = z.object({ communityId: z.string().uuid(), pasados: z.boolean() });
const eventoIdSchema = z.string().uuid();
const asistentesSchema = z.object({
  eventId: z.string().uuid(),
  // El par de la ultima fila. Se valida pero no se transforma: viaja a la base tal cual llego.
  desde: z.object({ desde: z.iso.datetime({ offset: true }), user_id: z.string().uuid() }).optional(),
});

type ClienteServidor = Awaited<ReturnType<typeof createClient>>;

async function sesionYFrenoDeEscritura(): Promise<
  { ok: true; supabase: ClienteServidor; userId: string } | { ok: false; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Inicia sesión para continuar." };
  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  if (!freno.ok) return { ok: false, error: freno.error };
  return { ok: true, supabase, userId: user.id };
}

/** A Sentry solo lo que no es un rechazo esperado; va antes del return para no perder `details`. */
function reportarSiInesperado(error: { code?: string }, tags: Record<string, string>): void {
  if (!error.code || !CODIGOS_ESPERADOS.has(error.code)) Sentry.captureException(error, { tags });
}

/**
 * Las paginas de la comunidad con sus eventos: el muro, la lista, cada
 * evento y administrar. Editar y cancelar solo conocen el id del evento, asi
 * que se revalida el patron: lleva el grupo de rutas porque las etiquetas
 * implicitas salen de la ruta del archivo (next/dist/server/lib/implicit-tags.js),
 * y "layout" alcanza todas las paginas debajo de [id].
 */
async function revalidarComunidad(): Promise<void> {
  await revalidatePath("/(marketplace)/comunidades/[id]", "layout");
}

/**
 * "Asistire" con el estado deseado (no un alternar): un doble toque no
 * desmarca. La base revisa cupo, cancelado, terminado y membresia.
 */
export async function marcarAsistencia(
  eventId: string,
  asistir: boolean,
): Promise<{ data: { asistire: boolean; asistentesCount: number } } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };

  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = asistenciaSchema.safeParse({ eventId, asistir });
  if (!parsed.success) return { error: "Evento inválido." };

  const { data, error } = await supabase.rpc("alternar_asistencia_evento", {
    p_event_id: parsed.data.eventId,
    p_asistir: parsed.data.asistir,
  });
  if (error) {
    if (!error.code || !CODIGOS_ESPERADOS.has(error.code)) Sentry.captureException(error, { tags: TAGS_ASISTENCIA });
    return { error: traducirErrorComunidad(error) };
  }

  // Solo llega el id del evento, no el de su comunidad: se revalida el patron.
  // Revalidar tambien vuelve a pintar la pagina abierta con el conteo nuevo.
  await revalidarComunidad();
  return {
    data: {
      asistire: leerBooleano(data, "asistire", parsed.data.asistir),
      asistentesCount: leerNumero(data, "asistentes_count", 0),
    },
  };
}

/**
 * Los eventos de una comunidad con sus fotos firmadas. La lista de la
 * comunidad pide asi los pasados, solo cuando alguien los abre, y
 * administrar vuelve a pedir los proximos despues de crear o editar.
 */
export async function cargarEventos(
  communityId: string,
  pasados: boolean,
): Promise<{ data: EventoConFoto[] } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };

  const freno = await enforce(readHeavyRateLimit, `read:${getClientIp(await headers())}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = listaSchema.safeParse({ communityId, pasados });
  if (!parsed.success) return { error: "Comunidad inválida." };

  const r = await leerEventosConFoto(supabase, parsed.data.communityId, parsed.data.pasados);
  if ("error" in r) {
    if (!r.error.code || !CODIGOS_ESPERADOS.has(r.error.code)) Sentry.captureException(r.error, { tags: TAGS_LISTA });
    return { error: traducirErrorComunidad(r.error) };
  }
  return { data: r.data };
}

// --- Administrar > Eventos ---------------------------------------------------

/**
 * El mando crea un evento; la base abre su hilo en el muro y avisa a los
 * miembros. Si la base responde bien pero con otra forma, el evento YA se
 * creo: devuelve eventId null en vez de un error que invitaria a crearlo
 * otra vez (y a avisar dos veces).
 */
export async function crearEvento(
  input: CrearEventoInput,
): Promise<{ data: { eventId: string | null } } | { error: string }> {
  const s = await sesionYFrenoDeEscritura();
  if (!s.ok) return { error: s.error };

  const parsed = crearEventoSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  const v = parsed.data;

  // La foto de un evento nuevo solo puede venir de la carpeta de quien lo
  // crea, dentro de esta comunidad. La base lo vuelve a revisar; una ruta
  // ajena aqui es un cliente mandando lo que no deberia poder mandar.
  if (v.fotoPath != null && !esRutaDeAutor(v.fotoPath, v.communityId, s.userId)) {
    Sentry.captureException(new Error("ruta de foto rechazada al crear un evento"), { tags: TAGS_CREAR });
    return { error: "Foto inválida." };
  }

  const { data, error } = await s.supabase.rpc("crear_evento_comunidad", {
    p_community_id: v.communityId,
    p_titulo: v.titulo,
    p_inicia_at: v.inicio,
    p_lugar_nombre: v.lugarNombre,
    p_descripcion: v.descripcion,
    // undefined omite el argumento y la base aplica su DEFAULT NULL.
    p_termina_at: v.fin ?? undefined,
    p_lugar_direccion: v.lugarDireccion ?? undefined,
    p_lugar_lat: v.lat ?? undefined,
    p_lugar_lng: v.lng ?? undefined,
    p_foto_path: v.fotoPath ?? undefined,
    p_cupo: v.cupo ?? undefined,
  });
  if (error) {
    reportarSiInesperado(error, TAGS_CREAR);
    return { error: traducirErrorComunidad(error) };
  }

  const eventId = leerTexto(data, "event_id");
  const idValido = eventId !== null && UUID_RE.test(eventId);
  if (!idValido) {
    Sentry.captureException(new Error("crear_evento_comunidad devolvio una forma inesperada"), { tags: TAGS_CREAR });
  }

  await revalidarComunidad();
  return { data: { eventId: idValido ? eventId : null } };
}

/** El evento como esta ahora, con su foto firmada; null si no se pudo leer o ya no se ve. */
async function leerComoQuedo(supabase: ClienteServidor, eventId: string): Promise<EventoConFoto | null> {
  const { data, error } = await supabase.rpc("detalle_evento", { p_event_id: eventId });
  if (error) reportarSiInesperado(error, TAGS_COMO_QUEDO);
  const [evento] = await conFotosFirmadas(supabase, data ?? []);
  return evento ?? null;
}

/**
 * El mando corrige un evento. La base REEMPLAZA todo: el formulario manda cada
 * campo con su valor actual y lo que llega vacio se borra. Las fechas que no
 * cambiaron llegan con la cadena original de la base, y el validador no las
 * transforma. La foto no se revisa aqui: la que subio otro moderador se queda,
 * y la base solo valida la foto si cambia.
 *
 * `abierto` es como estaba el evento al abrir el formulario. Si alguien mas lo
 * cambio desde entonces no se guarda nada, y `comoQuedo` es el evento de ahora.
 */
export async function editarEvento(
  input: EditarEventoInput,
): Promise<{ data: { avisoCambio: boolean } } | { error: string; comoQuedo?: EventoConFoto }> {
  const s = await sesionYFrenoDeEscritura();
  if (!s.ok) return { error: s.error };

  const parsed = editarEventoSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  const v = parsed.data;

  const campos = {
    p_event_id: v.eventId,
    p_titulo: v.titulo,
    p_inicia_at: v.inicio,
    p_lugar_nombre: v.lugarNombre,
    p_descripcion: v.descripcion,
    // undefined omite el argumento: su DEFAULT NULL es justo "quitarlo".
    p_termina_at: v.fin ?? undefined,
    p_lugar_direccion: v.lugarDireccion ?? undefined,
    p_lugar_lat: v.lat ?? undefined,
    p_lugar_lng: v.lng ?? undefined,
    p_foto_path: v.fotoPath ?? undefined,
    p_cupo: v.cupo ?? undefined,
  };
  let r = await s.supabase.rpc("editar_evento_comunidad_v2", { ...campos, p_abierto: v.abierto });
  // PGRST202: la base todavia no tiene la que compara. Se guarda con la de siempre.
  if (r.error?.code === "PGRST202") r = await s.supabase.rpc("editar_evento_comunidad", campos);
  const { data, error } = r;
  if (error) {
    reportarSiInesperado(error, TAGS_EDITAR);
    const motivo = traducirErrorComunidad(error);
    if (error.code !== CODIGO_CAMBIO) return { error: motivo };
    const comoQuedo = await leerComoQuedo(s.supabase, v.eventId);
    return comoQuedo ? { error: motivo, comoQuedo } : { error: motivo };
  }

  await revalidarComunidad();
  return { data: { avisoCambio: leerBooleano(data, "aviso_cambio", false) } };
}

/** El mando cancela un evento. Cancelar dos veces no falla ni vuelve a avisar. */
export async function cancelarEvento(
  eventId: string,
): Promise<{ data: { cancelado: true } } | { error: string }> {
  const s = await sesionYFrenoDeEscritura();
  if (!s.ok) return { error: s.error };

  const parsed = eventoIdSchema.safeParse(eventId);
  if (!parsed.success) return { error: "Evento inválido." };

  const { error } = await s.supabase.rpc("cancelar_evento_comunidad", { p_event_id: parsed.data });
  if (error) {
    reportarSiInesperado(error, TAGS_CANCELAR);
    return { error: traducirErrorComunidad(error) };
  }

  await revalidarComunidad();
  return { data: { cancelado: true } };
}

/**
 * Quienes marcaron "Asistire", solo para el mando, de 50 en 50. `desde` es el
 * par (created_at, user_id) de la ultima fila de la pagina anterior, con el
 * created_at TAL CUAL lo dio la base, y el cursor que vuelve tambien: pasarlo
 * por Date perderia los microsegundos y repetiria filas en la pagina
 * siguiente. El user_id desempata dos asistencias del mismo instante en el
 * borde de una pagina. cursor null = no hay mas.
 */
export async function cargarAsistentes(
  eventId: string,
  desde?: CursorPersona,
): Promise<{ data: { items: AsistenteLeido[]; cursor: CursorPersona | null } } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (!user) return { error: porQueNoHayUsuario(authError) };

  const freno = await enforce(readHeavyRateLimit, `read:${getClientIp(await headers())}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = asistentesSchema.safeParse({ eventId, desde });
  if (!parsed.success) return { error: "Evento inválido." };

  const { data, error } = await supabase.rpc("asistentes_de_evento", {
    p_event_id: parsed.data.eventId,
    p_limite: PAGINA_ASISTENTES,
    ...argumentosDeCursor(parsed.data.desde),
  });
  if (error) {
    reportarSiInesperado(error, TAGS_ASISTENTES);
    return { error: traducirErrorComunidad(error) };
  }

  const filas = data ?? [];
  // El nombre nunca llega NULL (profile_public_name pone "Usuario" o
  // "Tienda"); la foto del perfil si.
  const items: AsistenteLeido[] = filas.map((f) => ({
    user_id: f.user_id,
    nombre: f.nombre,
    foto: typeof f.foto === "string" && f.foto.length > 0 ? f.foto : null,
    created_at: f.created_at,
  }));
  return {
    data: { items, cursor: siguienteCursorPersona(filas, PAGINA_ASISTENTES, (f) => f.created_at) },
  };
}
