/**
 * Lo que hace el formulario de un evento al guardar, fuera de React: validar
 * con el esquema de la accion, subir la foto, llamar a crear o editar y
 * limpiar la foto que el evento dejo de usar. Solo lo importa el formulario
 * (cliente): sube al bucket con la sesion del navegador.
 */
import * as Sentry from "@sentry/nextjs";
import {
  crearEventoSchema,
  editarEventoSchema,
  type CrearEventoInput,
  type EditarEventoInput,
} from "@vicino/shared";
import type { createClient } from "@/lib/supabase/client";
import { borrarImagenesComunidad, esRutaDeAutor, subirImagenesComunidad } from "@/lib/comunidades/media";
import { camposParaEnviar, type ValoresEvento } from "@/lib/comunidades/eventos/formulario-evento";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { crearEvento, editarEvento } from "@/app/(marketplace)/comunidades/acciones-eventos";

export type ClienteNavegador = ReturnType<typeof createClient>;

export type EnvioEvento =
  | { tipo: "crear"; datos: CrearEventoInput }
  | { tipo: "editar"; datos: EditarEventoInput };

export type ResultadoEvento = { ok: true; avisoCambio: boolean } | { ok: false; error: string };

export const TAGS_FORMULARIO_EVENTO = { action: "formulario_evento", area: "comunidades" } as const;

const REVISA_LOS_DATOS = "Revisa los datos del evento.";

/**
 * Los campos validados con el esquema de la accion y la foto que ya hay (o
 * ninguna). Va ANTES de subir una foto nueva: un titulo corto no debe costar
 * una subida. `original` es null al crear.
 */
export function validarEvento(
  valores: ValoresEvento,
  original: EventoConFoto | null,
  fotoPath: string | null,
  communityId: string,
): { ok: true; envio: EnvioEvento } | { ok: false; error: string } {
  const r = camposParaEnviar(valores, original);
  if (!r.ok) return r;
  const base = { ...r.campos, fotoPath };
  if (original) {
    const p = editarEventoSchema.safeParse({ ...base, eventId: original.id });
    if (p.success) return { ok: true, envio: { tipo: "editar", datos: p.data } };
    return { ok: false, error: p.error.issues[0]?.message ?? REVISA_LOS_DATOS };
  }
  const p = crearEventoSchema.safeParse({ ...base, communityId });
  if (p.success) return { ok: true, envio: { tipo: "crear", datos: p.data } };
  return { ok: false, error: p.error.issues[0]?.message ?? REVISA_LOS_DATOS };
}

/** El fallo de la subida dicho como lo que hay que hacer (como el muro, en singular). */
function mensajeDeSubida(fallo: unknown): string {
  const crudo = fallo instanceof Error ? fallo.message : "";
  if (/could not be decoded|decode|source image/i.test(crudo)) {
    return "La foto no se pudo abrir. Puede estar dañada o no ser una imagen; elige otra.";
  }
  if (/network|fetch|timeout|aborted/i.test(crudo)) {
    return "No se pudo subir la foto: revisa tu conexión e inténtalo de nuevo.";
  }
  if (/exceeded the maximum allowed size|payload too large|413/i.test(crudo)) {
    return "La foto pesa demasiado para subirse. Elige otra más ligera.";
  }
  // Lo que no se reconoce va a Sentry y no a la pantalla: puede ser un
  // mensaje de la base (una policy de storage) que nadie debe leer crudo.
  Sentry.captureException(fallo, { tags: TAGS_FORMULARIO_EVENTO });
  return "No se pudo subir la foto. Vuelve a intentarlo.";
}

/** Sube la foto a la carpeta de quien guarda, dentro de la comunidad. */
export async function subirFotoEvento(
  supabase: ClienteNavegador,
  communityId: string,
  file: File,
): Promise<{ ok: true; ruta: string; userId: string } | { ok: false; error: string }> {
  const { data } = await supabase.auth.getUser();
  const userId = data.user?.id;
  if (!userId) {
    return { ok: false, error: "No se pudo confirmar tu sesión. Revisa tu conexión e inténtalo de nuevo." };
  }
  try {
    const [ruta] = await subirImagenesComunidad(supabase, communityId, userId, [file]);
    return ruta ? { ok: true, ruta, userId } : { ok: false, error: mensajeDeSubida(new Error("subida sin ruta")) };
  } catch (fallo) {
    return { ok: false, error: mensajeDeSubida(fallo) };
  }
}

/** Crear o editar. Lanza si la peticion no llego a contestar: entonces no se sabe si se guardo. */
export async function guardarEvento(envio: EnvioEvento, fotoPath: string | null): Promise<ResultadoEvento> {
  if (envio.tipo === "crear") {
    const r = await crearEvento({ ...envio.datos, fotoPath });
    return "error" in r ? { ok: false, error: r.error } : { ok: true, avisoCambio: false };
  }
  const r = await editarEvento({ ...envio.datos, fotoPath });
  return "error" in r ? { ok: false, error: r.error } : { ok: true, avisoCambio: r.data.avisoCambio };
}

/**
 * Borra la foto que el evento dejo de usar, solo si esta en la carpeta de
 * quien guarda: la de otro moderador no se puede borrar y se queda. No lanza:
 * es limpieza, y el evento ya quedo guardado.
 */
export async function limpiarFotoAnterior(
  supabase: ClienteNavegador,
  communityId: string,
  ruta: string,
  userIdConocido: string | null,
): Promise<void> {
  try {
    const userId = userIdConocido ?? (await supabase.auth.getUser()).data.user?.id ?? null;
    if (userId && esRutaDeAutor(ruta, communityId, userId)) await borrarImagenesComunidad(supabase, [ruta]);
  } catch {
    // Silencio deliberado, igual que borrarImagenesComunidad: si falla, la
    // foto se queda en el bucket y el evento sigue bien.
  }
}
