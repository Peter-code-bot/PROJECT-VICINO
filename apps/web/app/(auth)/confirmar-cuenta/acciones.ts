"use server";

import { revalidatePath } from "@/lib/revalidate-session";

/** Borra los desvíos que guardó el navegador; router.refresh() no los borra. */
export async function olvidarDesvios() {
  await revalidatePath("/confirmar-cuenta");
}
