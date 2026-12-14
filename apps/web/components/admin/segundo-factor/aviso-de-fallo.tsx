import { AlertCircle } from "lucide-react";
import { loginPara } from "@/lib/auth/acceso-invitado";
import type { Fallo } from "@/lib/admin/segundo-factor";

/** Donde vive la pantalla: a donde se vuelve después de iniciar sesión. */
export const RUTA_SEGUNDO_FACTOR = "/admin/segundo-factor";

/**
 * Un fallo, para la persona: el mensaje ya viene en español y sin detalles
 * internos (lib/admin/segundo-factor.ts). Si la sesión se perdió, el único
 * camino es volver a entrar, así que se ofrece el enlace.
 *
 * El texto va en el color de siempre sobre el fondo rojizo: el rojo de marca
 * sobre blanco no llega al contraste mínimo para texto pequeño.
 */
export function AvisoDeFallo({ id, fallo }: { id?: string; fallo: Fallo }) {
  return (
    <div
      id={id}
      role="alert"
      className="flex gap-2 rounded-xl bg-[rgba(255,59,48,0.08)] p-3 text-sm text-foreground shadow-[inset_0_0_0_1px_rgba(255,59,48,0.35)]"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--danger)]" aria-hidden="true" />
      <div className="min-w-0 space-y-1">
        <p>{fallo.mensaje}</p>
        {fallo.motivo === "sesion" ? (
          <a href={loginPara(RUTA_SEGUNDO_FACTOR)} className="inline-block min-h-11 py-2 font-semibold underline underline-offset-4">
            Iniciar sesión
          </a>
        ) : null}
      </div>
    </div>
  );
}
