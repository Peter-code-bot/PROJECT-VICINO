"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Crown, Loader2, Shield, UserX } from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";
import { UserAvatar } from "@/components/ui/user-avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createClient } from "@/lib/supabase/client";
import { traducirErrorComunidad } from "@/lib/comunidades/errores";
import { leerPaginaPadron } from "@/lib/comunidades/leer-padron";
import { puedoSacar, unirPadron, type CursorPadron } from "@/lib/comunidades/miembros";
import type { MiembroComunidad, RolComunidad, VetadoDeComunidad } from "@/lib/comunidades/tipos";
import {
  cargarVetados,
  expulsarMiembro,
  quitarVeto,
} from "@/app/(marketplace)/comunidades/acciones-miembros";

interface MiembrosSeccionProps {
  communityId: string;
  miRol: RolComunidad;
  miUserId: string;
  iniciales: { items: MiembroComunidad[]; cursor: CursorPadron | null; error?: string };
}

type Vetados = { fase: "cargando" } | { fase: "listo"; items: VetadoDeComunidad[] } | { fase: "error"; mensaje: string };

function comoRol(rol: string): RolComunidad {
  return rol === "owner" || rol === "moderator" ? rol : "member";
}

const CLASE_BOTON =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-[color:var(--card)] px-3 text-[12px] font-semibold text-[color:var(--fg-muted)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:text-[color:var(--danger)] disabled:opacity-50";

/**
 * Administrar > Miembros: el padron de 50 en 50 con "Sacar" donde el rol lo
 * permite (espejo de la base, que vuelve a comprobarlo) y la lista de
 * vetados con "Quitar veto". Sacar deja a la persona fuera del padron y, si
 * quedo vetada, la pasa a la lista de vetados sin recargar.
 */
export function MiembrosSeccion({ communityId, miRol, miUserId, iniciales }: MiembrosSeccionProps) {
  const [miembros, setMiembros] = useState<MiembroComunidad[]>(iniciales.items);
  const [cursor, setCursor] = useState<CursorPadron | null>(iniciales.cursor);
  const [errorPadron, setErrorPadron] = useState<string | undefined>(iniciales.error);
  const [cargandoMas, setCargandoMas] = useState(false);
  const [vetados, setVetados] = useState<Vetados>({ fase: "cargando" });
  const [porSacar, setPorSacar] = useState<MiembroComunidad | null>(null);
  const [tambienVetar, setTambienVetar] = useState(true);
  const [sacando, setSacando] = useState(false);
  const [quitandoVeto, setQuitandoVeto] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    void (async () => {
      try {
        const r = await cargarVetados(communityId);
        if (!vivo) return;
        setVetados("error" in r ? { fase: "error", mensaje: r.error } : { fase: "listo", items: r.data });
      } catch {
        if (vivo) setVetados({ fase: "error", mensaje: "No se pudo cargar la lista. Revisa tu conexión." });
      }
    })();
    return () => {
      vivo = false;
    };
  }, [communityId]);

  async function cargarMas() {
    if (cargandoMas || !cursor) return;
    setCargandoMas(true);
    try {
      const r = await leerPaginaPadron(createClient(), communityId, cursor);
      if ("error" in r) {
        toast.error(traducirErrorComunidad(r.error));
        return;
      }
      setMiembros((actual) => unirPadron(actual, r.data.items));
      setCursor(r.data.cursor);
      setErrorPadron(undefined);
    } catch {
      toast.error("No se pudo cargar la lista. Revisa tu conexión.");
    } finally {
      setCargandoMas(false);
    }
  }

  function abrirSacar(m: MiembroComunidad) {
    setTambienVetar(true);
    setPorSacar(m);
  }

  async function sacar() {
    if (!porSacar || sacando) return;
    const objetivo = porSacar;
    setSacando(true);
    const r = await expulsarMiembro({ communityId, userId: objetivo.user_id, vetar: tambienVetar });
    setSacando(false);
    if ("error" in r) {
      toast.error(r.error);
      return;
    }
    setPorSacar(null);
    setMiembros((actual) => actual.filter((m) => m.user_id !== objetivo.user_id));
    if (r.data.vetado) {
      const nuevo: VetadoDeComunidad = {
        user_id: objetivo.user_id,
        nombre: objetivo.nombre,
        foto: objetivo.foto ?? "",
        vetado_at: new Date().toISOString(),
      };
      setVetados((v) =>
        v.fase === "listo" ? { fase: "listo", items: [nuevo, ...v.items.filter((x) => x.user_id !== nuevo.user_id)] } : v,
      );
    }
    toast.success(r.data.vetado ? `${objetivo.nombre} salió y quedó vetada` : `${objetivo.nombre} salió de la comunidad`);
  }

  async function levantarVeto(v: VetadoDeComunidad) {
    if (quitandoVeto) return;
    setQuitandoVeto(v.user_id);
    const r = await quitarVeto({ communityId, userId: v.user_id });
    setQuitandoVeto(null);
    if ("error" in r) {
      toast.error(r.error);
      return;
    }
    setVetados((actual) =>
      actual.fase === "listo" ? { fase: "listo", items: actual.items.filter((x) => x.user_id !== v.user_id) } : actual,
    );
    toast.success(`${v.nombre} ya puede volver a entrar`);
  }

  return (
    <div className="space-y-5">
      {errorPadron ? (
        <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">{errorPadron}</p>
      ) : (
        <div className="space-y-2">
          <ul className="divide-y divide-[color:var(--border)]/15 overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]">
            {miembros.map((m) => {
              const rol = comoRol(m.role);
              const sacable = puedoSacar(miRol, rol, m.user_id === miUserId);
              return (
                <li key={m.user_id} className="flex items-center gap-3 p-3.5">
                  <Link href={`/vendedor/${m.user_id}`} className="shrink-0">
                    <UserAvatar src={m.foto} name={m.nombre} size="md" />
                  </Link>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Link
                        href={`/vendedor/${m.user_id}`}
                        className="truncate text-sm font-semibold text-[color:var(--fg)]"
                      >
                        {m.nombre}
                      </Link>
                      {rol === "owner" && (
                        <Crown className="h-3.5 w-3.5 shrink-0 text-[color:var(--gold,#D4A853)]" aria-label="Administra" />
                      )}
                      {rol === "moderator" && (
                        <Shield className="h-3.5 w-3.5 shrink-0 text-[color:var(--brand-hi)]" aria-label="Modera" />
                      )}
                    </div>
                    <p className="text-[11px] text-[color:var(--fg-dim)]">Desde {formatRelativeTime(m.joined_at)}</p>
                  </div>
                  {sacable && (
                    <button
                      type="button"
                      onClick={() => abrirSacar(m)}
                      aria-label={`Sacar a ${m.nombre}`}
                      className={CLASE_BOTON}
                    >
                      <UserX className="h-3.5 w-3.5" aria-hidden="true" />
                      Sacar
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {cursor && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => void cargarMas()}
                disabled={cargandoMas}
                className="inline-flex h-9 items-center gap-2 rounded-full bg-[color:var(--card-2)] px-4 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] disabled:opacity-60"
              >
                {cargandoMas && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Cargar más
              </button>
            </div>
          )}
        </div>
      )}

      <div className="space-y-2">
        <h3 className="px-1 font-heading text-[13px] font-bold text-[color:var(--fg)]">Vetados</h3>
        {vetados.fase === "cargando" && (
          <div className="flex items-center gap-2 px-1 py-2 text-sm text-[color:var(--fg-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span role="status">Cargando vetados</span>
          </div>
        )}
        {vetados.fase === "error" && <p className="px-1 text-sm text-[color:var(--fg-muted)]">{vetados.mensaje}</p>}
        {vetados.fase === "listo" && vetados.items.length === 0 && (
          <p className="px-1 text-sm text-[color:var(--fg-muted)]">Nadie está vetado.</p>
        )}
        {vetados.fase === "listo" && vetados.items.length > 0 && (
          <ul className="divide-y divide-[color:var(--border)]/15 overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]">
            {vetados.items.map((v) => (
              <li key={v.user_id} className="flex items-center gap-3 p-3.5">
                <UserAvatar src={v.foto || null} name={v.nombre ?? ""} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[color:var(--fg)]">{v.nombre}</p>
                  {v.vetado_at && (
                    <p className="text-[11px] text-[color:var(--fg-dim)]">Vetado {formatRelativeTime(v.vetado_at)}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void levantarVeto(v)}
                  disabled={quitandoVeto !== null}
                  aria-label={`Quitar veto a ${v.nombre}`}
                  className={CLASE_BOTON}
                >
                  {quitandoVeto === v.user_id && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  Quitar veto
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Dialog open={porSacar !== null} onOpenChange={(abierto) => (!abierto && !sacando ? setPorSacar(null) : undefined)}>
        <DialogContent className="max-w-sm" showClose={!sacando}>
          <DialogHeader>
            <DialogTitle className="font-heading text-lg font-bold">
              ¿Sacar a {porSacar?.nombre ?? "esta persona"}?
            </DialogTitle>
            <DialogDescription className="text-sm leading-relaxed text-[color:var(--fg-muted)]">
              Dejará de ser parte de la comunidad y se cancelan los enlaces de invitación que haya creado. No le
              avisamos.
            </DialogDescription>
          </DialogHeader>
          <label className="mt-1 flex cursor-pointer items-start gap-3 rounded-2xl bg-[color:var(--card-2)] p-3 text-sm text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)]">
            <input
              type="checkbox"
              checked={tambienVetar}
              onChange={(e) => setTambienVetar(e.target.checked)}
              disabled={sacando}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[color:var(--brand)]"
            />
            <span>También vetar (no podrá volver a entrar)</span>
          </label>
          <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" onClick={() => setPorSacar(null)} disabled={sacando}>
              Cancelar
            </Button>
            <Button type="button" variant="danger" onClick={() => void sacar()} loading={sacando}>
              Sacar
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
