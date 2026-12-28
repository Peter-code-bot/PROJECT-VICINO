"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { UserAvatar } from "@/components/ui/user-avatar";
import type { PersonaBloqueada } from "@/lib/moderation/personas-bloqueadas";
import { useUnblockUser } from "@/lib/moderation/use-block-user";

/**
 * La lista con la que se abrió la pantalla se queda hasta salir de ella: si la fila se
 * fuera al desbloquear, la de abajo subiría justo bajo el dedo.
 */
export function ListaDeBloqueados({ personas }: { personas: PersonaBloqueada[] }) {
  const router = useRouter();
  const unblockUser = useUnblockUser();
  const [alAbrir] = useState(personas);
  const [enCurso, setEnCurso] = useState<string[]>([]);
  const [desbloqueadas, setDesbloqueadas] = useState<string[]>([]);
  const botones = useRef(new Map<string, HTMLButtonElement>());
  const pedidas = useRef(new Set<string>());

  /** El botón se va con el bloqueo: a quien lo tocó con teclado o lector lo pasa al siguiente, o al título. */
  function pasarElFoco(id: string) {
    if (document.activeElement !== botones.current.get(id)) return;
    const siguiente = alAbrir.slice(alAbrir.findIndex((persona) => persona.id === id) + 1).find((persona) => botones.current.has(persona.id));
    if (siguiente) botones.current.get(siguiente.id)?.focus();
    else document.getElementById("bloqueados-titulo")?.focus({ preventScroll: true });
  }

  async function desbloquear(id: string) {
    if (pedidas.current.has(id)) return;
    pedidas.current.add(id);
    setEnCurso((ids) => [...ids, id]);
    const listo = await unblockUser(id);
    pedidas.current.delete(id);
    setEnCurso((ids) => ids.filter((otro) => otro !== id));
    if (!listo) return;
    pasarElFoco(id);
    setDesbloqueadas((ids) => [...ids, id]);
    // Las pantallas ya visitadas pueden estar guardadas sin lo de esta persona.
    router.refresh();
  }

  if (alAbrir.length === 0) {
    return (
      <div className="py-12 text-center">
        <h2 className="mb-2 font-heading text-lg font-bold text-[color:var(--fg)]">No has bloqueado a nadie</h2>
        <p className="text-sm text-[color:var(--fg-muted)]">Si bloqueas a alguien desde su perfil, aquí podrás deshacerlo.</p>
      </div>
    );
  }

  return (
    <ul className="overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]">
      {alAbrir.map(({ id, nombre, foto }) => (
        <li key={id} className="flex items-center gap-3 border-b border-border/15 px-4 py-3 last:border-b-0">
          <UserAvatar src={foto} name={nombre} />
          <p className="min-w-0 flex-1 text-sm font-semibold text-[color:var(--fg)] [overflow-wrap:anywhere]">{nombre}</p>
          {desbloqueadas.includes(id) ? (
            <span className="inline-flex min-h-11 shrink-0 items-center text-sm text-[color:var(--fg-muted)]">Desbloqueada</span>
          ) : (
            <button
              ref={(boton) => { if (boton) botones.current.set(id, boton); else botones.current.delete(id); }}
              type="button"
              // Sin `disabled`: le quitaría el foco a quien usa teclado o lector de pantalla.
              aria-disabled={enCurso.includes(id)}
              aria-label={`Desbloquear a ${nombre}`}
              onClick={() => desbloquear(id)}
              className="min-h-11 shrink-0 rounded-xl border border-border px-4 text-sm font-semibold text-[color:var(--fg)] transition-colors hover:bg-muted aria-disabled:opacity-60"
            >
              Desbloquear
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
