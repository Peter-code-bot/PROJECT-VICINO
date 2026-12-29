"use server";

import * as Sentry from "@sentry/nextjs";
import { CAMPOS_TEXTO_ENLACES_NEGOCIO, cleanDisplayName, redesNegocioSchema, updateProfileFieldsSchema } from "@vicino/shared";
import { esDeOtraCuenta, OTRA_CUENTA } from "@/lib/cuentas/otra-cuenta";
import { traducirError } from "@/lib/errores/traducir";
import { enforce, profileEditWriteRateLimit } from "@/lib/rate-limit";
import { resolveFacebookShare } from "@/lib/perfil/facebook-share";
import { saveAvatar } from "@/lib/perfil/save-avatar.server";
import { revalidatePath } from "@/lib/revalidate-session";
import { createClient } from "@/lib/supabase/server";
import { setUsername } from "../actions";
import { personalFields, sellerFields, type EditField, type EditValues, type ProfileEditResult, type ProfileField } from "./profile-edits";

const saveError = "No pudimos guardar este cambio. Intenta de nuevo.";

function parseProfileField(formData: FormData, field: ProfileField) {
  const raw = formData.get(field);
  let value: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (field === "es_vendedor") value = text === "true" ? true : text === "false" ? false : null;
    else if (field === "nombre") value = text ? cleanDisplayName(text) : "";
    else if (field !== "seller_type") value = text || null;
  }
  return updateProfileFieldsSchema.shape[field].safeParse(value);
}

export async function saveProfileEdits(formData: FormData): Promise<ProfileEditResult> {
  const result: ProfileEditResult = { saved: {}, fieldErrors: {} };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ...result, error: "Tu sesión terminó. Vuelve a iniciar sesión para guardar." };
  if (esDeOtraCuenta(formData, user.id)) return { ...result, error: OTRA_CUENTA };

  async function saveProfileGroup(fields: readonly ProfileField[]) {
    const patch: EditValues = {};
    const present = fields.filter((field) => field !== "foto" && formData.has(field));
    for (const field of present) {
      const parsed = parseProfileField(formData, field);
      if (parsed.success && parsed.data !== undefined) patch[field] = parsed.data;
      else result.fieldErrors[field] = parsed.error?.issues[0]?.message ?? "Revisa el valor de este campo.";
    }
    // El cambio de modo y sus opciones forman una sola operación.
    if (fields === sellerFields && present.some((field) => result.fieldErrors[field])) return;
    const changed = Object.keys(patch) as ProfileField[];
    if (!changed.length) return;

    const { error } = await supabase.rpc("guardar_edicion_perfil", { p_cambios: patch });
    if (error) {
      const message = traducirError(error, saveError, (clean) => Sentry.captureException(clean, { tags: { action: "saveProfileEdits", step: "profile" } }));
      if (error.details === "nombre_negocio") result.fieldErrors.nombre_negocio = message;
      for (const field of changed) result.fieldErrors[field] ??= message;
      return;
    }
    Object.assign(result.saved, patch);
    if (patch.es_vendedor === false) {
      result.saved.seller_type = "casual";
      result.saved.facebook_messenger = false;
      for (const field of CAMPOS_TEXTO_ENLACES_NEGOCIO) result.saved[field] = null;
    }
  }

  async function saveContacts(patch: EditValues) {
    const fields = Object.keys(patch) as EditField[];
    if (!fields.length) return;
    const { data, error } = await supabase.rpc("guardar_enlaces_negocio", { p_enlaces: patch });
    if (error) {
      const message = traducirError(error, saveError, (clean) => Sentry.captureException(clean, { tags: { action: "saveProfileEdits", step: "links" } }));
      for (const field of fields) result.fieldErrors[field] = message;
      return;
    }
    Object.assign(result.saved, patch);
    if (patch.facebook_ruta !== undefined && data && typeof data === "object" && !Array.isArray(data)
      && typeof data.facebook_messenger === "boolean") {
      result.saved.facebook_messenger = data.facebook_messenger;
    }
  }

  const hasProfileOrContacts = [...personalFields, ...sellerFields, ...CAMPOS_TEXTO_ENLACES_NEGOCIO, "facebook_messenger"]
    .some((field) => formData.has(field));
  if (hasProfileOrContacts) {
    const rate = await enforce(profileEditWriteRateLimit, `write:${user.id}`);
    if (!rate.ok) return { ...result, error: rate.error };

    await saveProfileGroup(personalFields);
    if (formData.has("foto")) {
      const avatar = await saveAvatar(supabase, user.id, formData.get("foto"));
      if (avatar.url) result.saved.foto = avatar.url;
      else result.fieldErrors.foto = avatar.error;
    }
    await saveProfileGroup(sellerFields);
    const contacts: EditValues = {};
    for (const field of CAMPOS_TEXTO_ENLACES_NEGOCIO) {
      if (!formData.has(field)) continue;
      let value = formData.get(field);
      if (field === "facebook_ruta" && typeof value === "string" && result.saved.es_vendedor !== false) {
        const resolved = await resolveFacebookShare(value);
        if (resolved && "error" in resolved) {
          result.fieldErrors[field] = resolved.error;
          continue;
        }
        if (resolved) value = resolved.value;
      }
      const parsed = redesNegocioSchema.safeParse({ [field]: value });
      if (!parsed.success) {
        result.fieldErrors[field] = parsed.error.issues[0]?.message ?? "Revisa este enlace.";
        continue;
      }
      contacts[field] = parsed.data[field] ?? null;
    }
    if (result.saved.es_vendedor !== false) await saveContacts(contacts);
    else for (const field of Object.keys(contacts) as EditField[]) {
      result.fieldErrors[field] = "Activa Modo Vendedor para agregar este enlace.";
    }

    if (formData.has("facebook_messenger") && result.saved.es_vendedor !== false) {
      const messenger = formData.get("facebook_messenger");
      if (messenger === "true" && result.fieldErrors.facebook_ruta) {
        result.fieldErrors.facebook_messenger = "Guarda primero un usuario válido de Facebook.";
      } else if (messenger === "true" || messenger === "false") {
        await saveContacts({ facebook_messenger: messenger === "true" });
      } else result.fieldErrors.facebook_messenger = "Revisa la opción de Messenger.";
    }
  }

  if (formData.has("username")) {
    const username = await setUsername(formData);
    if (username.error) result.fieldErrors.username = username.error;
    else if (username.username) result.saved.username = username.username;
  }

  if (hasProfileOrContacts && Object.keys(result.saved).some((field) => field !== "username")) {
    await revalidatePath("/", "layout");
  }
  return result;
}
