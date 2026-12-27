import "server-only";

import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import sharp from "sharp";
import { CACHE_INMUTABLE } from "@/lib/storage/cache";
import type { createClient } from "@/lib/supabase/server";
import { AVATAR_MAX_BYTES, AVATAR_MAX_SIDE } from "./avatar-limits";

type Supabase = Awaited<ReturnType<typeof createClient>>;
const invalidPhoto = "No pudimos validar la foto. Elige una imagen e inténtalo de nuevo.";
const saveError = "No pudimos confirmar el guardado de la foto. Intenta de nuevo.";

async function prepareAvatar(input: FormDataEntryValue | null) {
  if (!(input instanceof File) || input.type !== "image/jpeg" || !input.size || input.size > AVATAR_MAX_BYTES) {
    return null;
  }
  try {
    const bytes = Buffer.from(await input.arrayBuffer());
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
    const image = sharp(bytes, { failOn: "warning", limitInputPixels: AVATAR_MAX_SIDE ** 2 });
    const { format, width, height } = await image.metadata();
    if (format !== "jpeg" || !width || !height || width > AVATAR_MAX_SIDE || height > AVATAR_MAX_SIDE) return null;
    // Sharp decodifica la imagen y omite los metadatos al volver a codificarla.
    return await image.jpeg({ quality: 85 }).toBuffer();
  } catch {
    return null;
  }
}

export async function saveAvatar(supabase: Supabase, userId: string, input: FormDataEntryValue | null) {
  const bytes = await prepareAvatar(input);
  if (!bytes) return { error: invalidPhoto };

  const storage = supabase.storage.from("avatars");
  const path = `${userId}/avatar-${randomUUID()}.jpg`;
  const { data: { publicUrl } } = storage.getPublicUrl(path);

  async function cleanUp() {
    try {
      const { error } = await storage.remove([path]);
      if (error) throw error;
    } catch (error) {
      Sentry.captureException(error, { tags: { action: "saveAvatar", step: "cleanup" } });
    }
  }

  try {
    const { error } = await storage.upload(path, bytes, {
      cacheControl: CACHE_INMUTABLE, contentType: "image/jpeg", upsert: false,
    });
    if (error) throw error;
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "saveAvatar", step: "upload" } });
    // Todavía no se intentó vincular el archivo. Una carga puede perder su respuesta.
    await cleanUp();
    return { error: saveError };
  }

  try {
    const { error } = await supabase.rpc("guardar_edicion_perfil", { p_cambios: { foto: publicUrl } });
    if (!error) return { url: publicUrl };
    if (/^[\dA-Z]{5}$/.test(error.code)) {
      // Un SQLSTATE confirma que PostgreSQL rechazó el guardado.
      await cleanUp();
      if (error.code !== "22023" && error.code !== "42501") {
        Sentry.captureException(error, { tags: { action: "saveAvatar", step: "profile" } });
      }
      return { error: saveError };
    }
    throw error;
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "saveAvatar", step: "confirmation" } });
    // El RPC puede haber tomado efecto aunque se haya perdido la respuesta.
    // Conserva el archivo si no podemos confirmarlo, por si la escritura sigue en curso.
    try {
      const { data } = await supabase.from("profiles").select("foto").eq("id", userId).maybeSingle();
      if (data?.foto === publicUrl) return { url: publicUrl };
    } catch (readError) {
      Sentry.captureException(readError, { tags: { action: "saveAvatar", step: "readback" } });
    }
    return { error: saveError };
  }
}
