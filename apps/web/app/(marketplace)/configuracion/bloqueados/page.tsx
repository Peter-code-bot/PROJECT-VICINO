import { redirect } from "next/navigation";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { leerPersonasBloqueadas } from "@/lib/moderation/personas-bloqueadas";
import { ListaDeBloqueados } from "./lista-de-bloqueados";

export const metadata = { title: "Personas bloqueadas" };

export default async function BloqueadosPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login?next=/configuracion/bloqueados");

  const personas = await leerPersonasBloqueadas(supabase, user.id);

  return (
    <div className="mx-auto max-w-lg space-y-6 px-4 py-8 animate-fade-in-up">
      <div>
        <Link
          href="/configuracion"
          className="-mt-3 inline-flex min-h-11 items-center gap-1 text-sm text-[color:var(--fg-muted)] hover:text-[color:var(--fg)]"
        >
          <ChevronLeft className="h-4 w-4" />
          Configuración
        </Link>
        <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-[color:var(--fg)]">
          Tu cuenta
        </div>
        <h1 id="bloqueados-titulo" tabIndex={-1} className="font-heading text-2xl font-bold text-[color:var(--fg)]">
          Personas bloqueadas
        </h1>
        <p className="mt-2 text-sm text-[color:var(--fg-muted)]">
          Tú y quien bloqueas no pueden escribirse, y ninguno ve el perfil ni las publicaciones del otro.
        </p>
      </div>

      {personas ? (
        <ListaDeBloqueados personas={personas} />
      ) : (
        <div className="py-12 text-center">
          <h2 className="mb-2 font-heading text-lg font-bold text-[color:var(--fg)]">No pudimos cargar tu lista</h2>
          <p className="mb-6 text-sm text-[color:var(--fg-muted)]">
            Fue un problema nuestro, no tuyo. Vuelve a intentarlo en un momento.
          </p>
          {/* prefetch={false}: precargar lo que acaba de fallar solo guardaría el fallo. */}
          <Link
            href="/configuracion/bloqueados"
            prefetch={false}
            className="inline-flex min-h-12 items-center rounded-2xl bg-[color:var(--brand)] px-6 font-semibold text-white"
          >
            Reintentar
          </Link>
        </div>
      )}
    </div>
  );
}
