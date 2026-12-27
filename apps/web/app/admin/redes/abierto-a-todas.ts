import "server-only";

/**
 * Si cualquier tienda puede conectar sus redes, o solo las de la lista. Es un ajuste de la base que ella solo le dice
 * al servidor: con la sesión de una tienda no se puede averiguar.
 */
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";

export interface AbiertoATodas {
  abierto: boolean;
  /** No, en la base de antes de 20261231000700: ahí solo vale la lista. */
  sePuedeCambiar: boolean;
}

/** Null: no se supo. La pantalla lo dice, y no ofrece cambiar algo que no sabe cómo está. */
export async function abiertoATodas(): Promise<AbiertoATodas | null> {
  try {
    const { data, error } = await createAdminClient().rpc("redes_abiertas_a_todos");
    if (!error) return { abierto: data === true, sePuedeCambiar: true };
    if (error.code === "PGRST202") return { abierto: false, sePuedeCambiar: false };
    Sentry.captureException(error, { tags: { action: "abiertoATodas" } });
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "abiertoATodas" } });
  }
  return null;
}
