import * as Sentry from "@sentry/nextjs";
import { BadgeCheck } from "lucide-react";
import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { traducirErrorComunidad } from "@/lib/comunidades/errores";
import { VerificarBoton } from "./verificar-boton";

export const metadata = { title: "Admin — Comunidades" };

const MAX_TEXTO = 100;

interface Props {
  searchParams: Promise<{ q?: string | string[] }>;
}

export default async function AdminComunidadesPage({ searchParams }: Props) {
  const { supabase } = await requireAdminPage();
  const { q } = await searchParams;
  const crudo = Array.isArray(q) ? (q[0] ?? "") : (q ?? "");
  const texto = crudo.trim().slice(0, MAX_TEXTO);

  const { data, error } = await supabase.rpc("buscar_comunidades_admin", { p_texto: texto });
  if (error) {
    Sentry.captureException(error, { tags: { action: "buscar_comunidades_admin" } });
  }
  const filas = data ?? [];

  return (
    <div className="flex h-full flex-1 flex-col space-y-4">
      <h1 className="text-xl font-bold">Comunidades</h1>

      <form method="get" className="flex gap-2">
        <input
          type="search"
          name="q"
          defaultValue={texto}
          maxLength={MAX_TEXTO}
          placeholder="Buscar por nombre de comunidad o dueño"
          aria-label="Buscar comunidades"
          className="min-w-0 flex-1 rounded-md border bg-background px-3 py-2 text-sm"
        />
        <button type="submit" className="shrink-0 rounded-md border px-3 py-2 text-sm font-medium">
          Buscar
        </button>
      </form>

      {error ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {traducirErrorComunidad(error)}
        </p>
      ) : filas.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">No hay comunidades que mostrar.</p>
      ) : (
        <ul className="space-y-3">
          {filas.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 rounded-lg border p-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <p className="truncate text-sm font-medium">{c.nombre}</p>
                  {c.verificada && (
                    <BadgeCheck className="h-4 w-4 shrink-0 text-[color:var(--brand)]" aria-label="Verificada" />
                  )}
                </div>
                <p className="truncate text-xs text-muted-foreground">Dueño: {c.dueno_nombre}</p>
                <p className="text-xs text-muted-foreground">
                  {c.miembros_count} {c.miembros_count === 1 ? "miembro" : "miembros"}
                  {c.es_privada ? " · Privada" : " · Pública"}
                  {c.archivada ? " · Archivada" : ""}
                  {c.oculta ? " · Oculta" : ""}
                </p>
              </div>
              <VerificarBoton communityId={c.id} verificada={c.verificada} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
