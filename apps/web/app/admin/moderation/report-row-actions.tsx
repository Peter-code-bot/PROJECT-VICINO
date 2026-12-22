"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import {
  resolveReport,
  dismissReport,
  suspendUser,
  unsuspendUser,
  unhideListing,
  unhideReview,
  unhideMessage,
  unhideCommunityPost,
  unhideCommunityEvent,
} from "./actions";
import { sinLanzar } from "@/lib/sin-lanzar";
import type { ReportTargetType } from "@vicino/shared";

interface ReportRowActionsProps {
  reportId: string;
  targetType: ReportTargetType;
  targetId: string;
  /** Si el target ya está oculto, se muestra "Restaurar" en lugar de "Ocultar" */
  targetHidden?: boolean;
  /** Solo se muestra cuando targetType === 'user' y el actor es admin */
  isAdmin?: boolean;
  /** Ese contenido tiene un reporte de seguridad infantil: oculto, solo lo restaura un admin */
  seguridadInfantil?: boolean;
}

type AccionSeguridad = "suspend" | "unsuspend" | null;
type ResultadoAccion = { error?: string; success?: boolean };

interface Restaurable {
  boton: string;
  aviso: string;
  restaurar: (id: string) => Promise<ResultadoAccion>;
}

/**
 * Como se devuelve cada contenido que un reporte puede ocultar. Las cuentas no
 * estan: restaurarlas es de admin y pide la clave («Restaurar autor»). Un tipo
 * nuevo sin su linea no compila.
 */
export const RESTAURAR: Record<Exclude<ReportTargetType, "user">, Restaurable> = {
  listing: { boton: "Restaurar producto", aviso: "Producto restaurado", restaurar: unhideListing },
  review: { boton: "Restaurar reseña", aviso: "Reseña restaurada", restaurar: unhideReview },
  message: { boton: "Restaurar mensaje", aviso: "Mensaje restaurado", restaurar: unhideMessage },
  community_post: {
    boton: "Restaurar publicación",
    aviso: "Publicación restaurada",
    restaurar: unhideCommunityPost,
  },
  community_event: { boton: "Restaurar evento", aviso: "Evento restaurado", restaurar: unhideCommunityEvent },
};

export function ReportRowActions({
  reportId,
  targetType,
  targetId,
  targetHidden = false,
  isAdmin = false,
  seguridadInfantil = false,
}: ReportRowActionsProps) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [modalAccion, setModalAccion] = useState<AccionSeguridad>(null);
  const [clave, setClave] = useState("");
  const [claveError, setClaveError] = useState<string | null>(null);
  const [claveLoading, setClaveLoading] = useState(false);
  /** El diálogo viene de «Resolver y ocultar»: además de suspender, cierra el reporte. */
  const [cierraReporte, setCierraReporte] = useState(false);
  const claveRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!modalAccion) return;
    claveRef.current?.focus();
    const alTeclear = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !claveLoading) cerrarModal();
    };
    document.addEventListener("keydown", alTeclear);
    return () => document.removeEventListener("keydown", alTeclear);
  }, [modalAccion, claveLoading]);

  function cerrarModal() {
    setModalAccion(null);
    setClave("");
    setClaveError(null);
    setCierraReporte(false);
  }

  function handle(fn: () => Promise<ResultadoAccion>, successMsg: string) {
    if (busy || pending) return;
    setBusy(true);
    startTransition(async () => {
      const res = await sinLanzar(fn());
      setBusy(false);
      if (res.error) toast.error(res.error);
      else {
        toast.success(successMsg);
        router.refresh();
      }
    });
  }

  async function confirmarSuspension() {
    if (!modalAccion || claveLoading) return;
    setClaveLoading(true);
    setClaveError(null);
    const accion = modalAccion;
    const guardar = (): Promise<ResultadoAccion> => {
      if (accion === "unsuspend") return unsuspendUser(targetId, clave);
      if (cierraReporte) return resolveReport(reportId, { hideTarget: true, claveDeSeguridad: clave });
      return suspendUser(targetId, clave);
    };
    const res = await sinLanzar(guardar());
    setClaveLoading(false);
    if (res.error) {
      setClaveError(res.error);
      return;
    }
    cerrarModal();
    if (accion === "unsuspend") toast.success("Usuario restaurado");
    else toast.success(cierraReporte ? "Resuelto y ocultado" : "Usuario suspendido");
    router.refresh();
  }

  // Para targetType === 'user', suspender perfiles exige admin (D-SEC-ADM-02);
  // un moderador puede marcar el reporte como resuelto sin intentar ocultar el perfil.
  // Y lo que ya está oculto no se oculta otra vez: solo queda cerrar el reporte.
  const puedeOcultarAlResolver = !targetHidden && !(targetType === "user" && !isAdmin);

  const oculto = targetType !== "user" && targetHidden ? RESTAURAR[targetType] : null;
  // Un moderador no lo restaura: la base no se lo permite. Tampoco lo cierra,
  // ni resuelto ni desestimado: quedaria oculto algo que ya nadie va a revisar.
  const loDecideUnAdmin = oculto !== null && seguridadInfantil && !isAdmin;

  // Primero el contenido: si no se pudo restaurar, el reporte sigue abierto y
  // no se queda oculto algo que ya nadie va a revisar.
  async function desestimarYRestaurar({ aviso, restaurar }: Restaurable): Promise<ResultadoAccion> {
    const restaurado = await restaurar(targetId);
    if (restaurado.error) return restaurado;
    const cerrado = await dismissReport(reportId);
    if (!cerrado.error) return cerrado;
    router.refresh();
    return { error: `${aviso}, pero el reporte sigue abierto. ${cerrado.error}` };
  }

  return (
    <div className="flex flex-wrap gap-2 text-xs">
      <button
        onClick={() => {
          // Ocultar a una persona es suspenderla: pide lo mismo que «Suspender autor».
          if (targetType === "user" && puedeOcultarAlResolver) {
            setCierraReporte(true);
            setModalAccion("suspend");
            return;
          }
          handle(
            () => resolveReport(reportId, { hideTarget: puedeOcultarAlResolver }),
            puedeOcultarAlResolver ? "Resuelto y ocultado" : "Reporte marcado como resuelto",
          );
        }}
        disabled={busy || pending || loDecideUnAdmin}
        className="px-2 py-1 rounded-md text-red-600 hover:bg-red-500/10 disabled:opacity-50"
      >
        {puedeOcultarAlResolver ? "Resolver y ocultar" : "Marcar resuelto"}
      </button>

      {/* Los reportes ocultan contenido solos (a los 3, o al primero de
          seguridad infantil); sin estos botones no se podria deshacer. */}
      {oculto && !loDecideUnAdmin && (
        <>
          <button
            onClick={() => handle(() => oculto.restaurar(targetId), oculto.aviso)}
            disabled={busy || pending}
            className="px-2 py-1 rounded-md text-green-600 hover:bg-green-500/10 disabled:opacity-50"
          >
            {oculto.boton}
          </button>
          <button
            onClick={() =>
              handle(() => desestimarYRestaurar(oculto), `Reporte desestimado. ${oculto.aviso}`)
            }
            disabled={busy || pending}
            className="px-2 py-1 rounded-md text-green-600 hover:bg-green-500/10 disabled:opacity-50"
          >
            Desestimar y restaurar
          </button>
        </>
      )}

      {loDecideUnAdmin ? (
        <span className="px-2 py-1 text-muted-foreground">
          Reportado por seguridad infantil: lo decide un admin.
        </span>
      ) : (
        <button
          onClick={() => handle(() => dismissReport(reportId), "Reporte desestimado")}
          disabled={busy || pending}
          className="px-2 py-1 rounded-md text-muted-foreground hover:bg-muted disabled:opacity-50"
        >
          Desestimar
        </button>
      )}

      {targetType === "user" && isAdmin && (
        <>
          {targetHidden ? (
            <button
              onClick={() => setModalAccion("unsuspend")}
              disabled={busy || pending || claveLoading}
              className="px-2 py-1 rounded-md text-green-600 hover:bg-green-500/10 disabled:opacity-50"
            >
              Restaurar autor
            </button>
          ) : (
            <button
              onClick={() => setModalAccion("suspend")}
              disabled={busy || pending || claveLoading}
              className="px-2 py-1 rounded-md text-red-600 font-semibold hover:bg-red-500/10 disabled:opacity-50"
            >
              Suspender autor
            </button>
          )}
        </>
      )}

      {modalAccion &&
        createPortal(
          <div
            data-modal-open="true"
            role="dialog"
            aria-modal="true"
            aria-label="Confirmar acción de seguridad"
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
            onClick={() => {
              if (!claveLoading) cerrarModal();
            }}
          >
            <div
              className="w-full max-w-sm rounded-2xl bg-card p-5 shadow-[0_8px_40px_rgba(0,0,0,0.35)]"
              onClick={(event) => event.stopPropagation()}
            >
              <h2 className="font-heading text-lg font-bold text-foreground">
                Confirmar acción de seguridad
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {modalAccion === "unsuspend"
                  ? "Restaurar cuenta de usuario."
                  : cierraReporte
                    ? "Resolver el reporte y suspender la cuenta."
                    : "Suspender cuenta de usuario."}{" "}
                Escribe la clave de seguridad del panel para continuar.
              </p>
              <form
                className="mt-4 space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void confirmarSuspension();
                }}
              >
                <input
                  ref={claveRef}
                  type="password"
                  value={clave}
                  onChange={(event) => setClave(event.target.value)}
                  autoComplete="off"
                  aria-label="Clave de seguridad del panel"
                  placeholder="Clave de seguridad"
                  className="w-full rounded-xl bg-[color:var(--card-2)] px-3 py-2.5 text-sm text-foreground shadow-[inset_0_0_0_1px_var(--border)] outline-none focus:shadow-[inset_0_0_0_1px_var(--brand-hi)]"
                />
                {claveError && (
                  <p role="alert" className="text-sm text-[color:var(--danger)]">
                    {claveError}
                  </p>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={cerrarModal}
                    disabled={claveLoading}
                    className="flex-1 rounded-xl bg-[color:var(--card-2)] px-4 py-2.5 text-sm font-semibold text-foreground shadow-[inset_0_0_0_1px_var(--border)] disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={claveLoading || clave.length === 0}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[color:var(--brand)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    {claveLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                    {claveLoading ? "Aplicando…" : "Confirmar"}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
