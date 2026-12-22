import type { Ref } from "react";
import { AlertCircle } from "lucide-react";
import { loginPara } from "@/lib/auth/acceso-invitado";
import type { Fallo } from "@/lib/admin/segundo-factor";

/** La pantalla del panel: a donde se vuelve después de iniciar sesión si no se dice otra. */
export const RUTA_SEGUNDO_FACTOR = "/admin/segundo-factor";

interface Props {
  id?: string;
  fallo: Fallo;
  ref?: Ref<HTMLDivElement>;
  volverA?: string;
}

/**
 * Un fallo, para la persona: el mensaje ya viene en español y sin detalles
 * internos (lib/admin/segundo-factor.ts). Si la sesión se perdió, el único
 * camino es volver a entrar, así que se ofrece el enlace.
 *
 * El texto va en el color de siempre sobre el fondo rojizo: el rojo de marca
 * sobre blanco no llega al contraste mínimo para texto pequeño.
 *
 * scroll-mb: si quien lo pinta lo lleva a la vista, no queda detrás de la
 * barra de abajo de /admin.
 */
export function AvisoDeFallo({ id, fallo, ref, volverA = RUTA_SEGUNDO_FACTOR }: Props) {
  return (
    <div
      ref={ref}
      id={id}
      role="alert"
      className="flex scroll-mb-(--bottom-nav-h) gap-2 rounded-xl bg-[rgba(255,59,48,0.08)] p-3 text-sm text-foreground shadow-[inset_0_0_0_1px_rgba(255,59,48,0.35)]"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--danger)]" aria-hidden="true" />
      <div className="min-w-0 space-y-1">
        <p>{fallo.mensaje}</p>
        {fallo.motivo === "sesion" ? (
          <a href={loginPara(volverA)} className="inline-block min-h-11 py-2 font-semibold underline underline-offset-4">
            Iniciar sesión
          </a>
        ) : null}
      </div>
    </div>
  );
}
