import "server-only";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

/**
 * Guarda de rol para paginas de moderacion que pueden abrir tanto admin como moderator.
 *
 * Igual que requireAdminPage(), protege el segmento frente a navegaciones RSC
 * parciales (Next-Router-State-Tree) en las que app/admin/layout.tsx no se
 * re-ejecuta. Devuelve `isAdmin` para ocultar acciones y vistas reservadas a
 * administradores (suspensiones de cuentas, reportes legales criticos CSAM).
 */
export async function requireAdminOrModeratorPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) notFound();

  const { data: roles, error } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", user.id)
    .in("role", ["admin", "moderator"]);
  if (error || !roles || roles.length === 0) notFound();

  return {
    supabase,
    user,
    isAdmin: roles.some((r) => r.role === "admin"),
  };
}
