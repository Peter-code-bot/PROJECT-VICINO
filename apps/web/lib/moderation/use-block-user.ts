"use client";

import { conTope } from "@/lib/auth/con-tope";
import { invalidateSessionData } from "@/lib/session-events";
import { useCallback } from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";

const TOPE_MS = 10_000;

/** Sin respuesta a tiempo queda como un corte de red: un error sin código, que no dice si se hizo. */
const sinRespuesta = () => ({ error: { code: "" } });

/** Quien tiene la sesión. Sin conexión tampoco llega, aunque siga abierta: el aviso no le pide entrar. */
async function comprobarSesion(supabase: ReturnType<typeof createClient>): Promise<string | null> {
  const user = await conTope(supabase.auth.getUser(), TOPE_MS).then(({ data }) => data.user, () => null);
  if (!user) toast.error("No pudimos comprobar tu sesión. Revisa tu conexión o vuelve a entrar.");
  return user?.id ?? null;
}

/**
 * Hook para bloquear/desbloquear a otro usuario.
 *
 * El bloqueo es bidireccional vía RLS: si A bloquea a B, ni A ve a B ni
 * B ve a A automáticamente en queries de profiles, products_services,
 * reviews y messages. No hace falta filtrar manualmente en el cliente.
 *
 * Ver supabase/migrations/20260429120001_moderation_rls.sql
 */
export function useBlockUser() {
  return useCallback(async (blockedId: string): Promise<boolean> => {
    const supabase = createClient();
    const userId = await comprobarSesion(supabase);
    if (!userId) return false;

    if (userId === blockedId) {
      toast.error("No puedes bloquearte a ti mismo.");
      return false;
    }

    const { error } = await conTope(
      Promise.resolve(supabase.from("user_blocks").insert({ blocker_id: userId, blocked_id: blockedId })),
      TOPE_MS,
    ).catch(sinRespuesta);

    if (error) {
      // 23505 = UNIQUE constraint → ya estaba bloqueado
      if (error.code === "23505") {
        invalidateSessionData();
        toast.info("Ya tenías bloqueado a este usuario.");
        return true;
      }
      toast.error(error.code
        ? "No pudimos bloquear al usuario. Intenta de nuevo."
        : "No sabemos si se bloqueó. Revisa tu conexión y vuelve a intentarlo.");
      return false;
    }

    invalidateSessionData();
    toast.success("Usuario bloqueado. Ya no verás su contenido.");
    return true;
  }, []);
}

export function useUnblockUser() {
  return useCallback(async (blockedId: string): Promise<boolean> => {
    const supabase = createClient();
    const userId = await comprobarSesion(supabase);
    if (!userId) return false;

    const { error, count } = await conTope(
      Promise.resolve(supabase.from("user_blocks").delete({ count: "exact" }).eq("blocker_id", userId).eq("blocked_id", blockedId)),
      TOPE_MS,
    ).catch(() => ({ ...sinRespuesta(), count: null }));

    if (error) {
      toast.error(error.code
        ? "No pudimos desbloquear a esta persona. Intenta de nuevo."
        : "No sabemos si se desbloqueó. Revisa tu conexión y vuelve a intentarlo.");
      return false;
    }

    invalidateSessionData();
    // Sin nada que quitar, ya se había desbloqueado: en otro dispositivo o en un intento anterior.
    if (count === 0) toast.info("Esta persona ya no estaba bloqueada.");
    else toast.success("Persona desbloqueada.");
    return true;
  }, []);
}
