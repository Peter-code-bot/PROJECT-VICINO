"use server";

import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "@/lib/revalidate-session";
import { createClient } from "@/lib/supabase/server";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { traducirError } from "@/lib/errores/traducir";

export async function toggleFollowStore(storeId: string, currentFollowingState: boolean) {
  if (!storeId || typeof storeId !== "string") {
    return { error: "ID de tienda inválido" };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: "No autenticado" };
  }

  const rate = await enforce(writeRateLimit, `follow:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  if (currentFollowingState) {
    // Unfollow
    const { error } = await supabase
      .from("store_follows")
      .delete()
      .match({ follower_id: user.id, store_id: storeId });
    if (error) return { error: traducirError(error, "No se pudo dejar de seguir a la tienda. Intenta de nuevo.", (e) => Sentry.captureException(e, { tags: { action: "toggleFollowStore", step: "unfollow" } })) };
  } else {
    // Follow
    const { error } = await supabase
      .from("store_follows")
      .insert({ follower_id: user.id, store_id: storeId });
    // 23505: ya la seguía, que es lo que pidió.
    if (error && error.code !== "23505") return { error: traducirError(error, "No se pudo seguir a la tienda. Intenta de nuevo.", (e) => Sentry.captureException(e, { tags: { action: "toggleFollowStore", step: "follow" } })) };
  }

  await revalidatePath(`/vendedor/${storeId}`);
  await revalidatePath("/");
  
  return { success: true };
}
