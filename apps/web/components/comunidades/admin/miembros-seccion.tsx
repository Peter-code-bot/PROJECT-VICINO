"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Crown, Loader2, Shield, UserX } from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";
import { UserAvatar } from "@/components/ui/user-avatar";
import { Button } from "@/components/ui/button";
import { BotonDeConfirmar } from "@/components/ui/boton-de-confirmar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { avisarError } from "@/lib/avisar-error";
import { alDia, cambiando } from "@/lib/comunidades/al-dia";
import { MENSAJE_LISTA_SIN_CONEXION, MENSAJE_SE_PUEDE_REPETIR, yaNoEsMiembro } from "@/lib/comunidades/errores";
import { puedoSacar } from "@/lib/comunidades/miembros";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import { unirPorPersona, type CursorPersona } from "@/lib/comunidades/cursor-persona";
import type { PadronCompartido } from "./use-padron";
import type { MiembroComunidad, RolComunidad, VetadoDeComunidad } from "@/lib/comunidades/tipos";
import { expulsarMiembro, quitarVeto } from "@/app/(marketplace)/comunidades/acciones-miembros";

const cargarVetados = enSegundoPlano("cargarVetados");

interface MiembrosSeccionProps {
  communityId: string;
  miRol: RolComunidad;
  miUserId: string;
  /** El padron compartido con Moderadores (vive en el panel). */
  padron: PadronCompartido;
  /** Alguien salio, o pudo salir: los numeros se vuelven a leer. */
  onCambio?: () => void;
}

/**
 * La lista de vetados, de 50 en 50 como el padron; cursor null = no hay mas
 * paginas. `motivo` = por que no se pudo leer; en "listo", la lista es la de antes.
 */
type Vetados =
  | { fase: "cargando" }
  | { fase: "listo"; items: VetadoDeComunidad[]; cursor: CursorPersona | null; motivo?: string }
  | { fase: "error"; motivo: string };

function comoRol(rol: string): RolComunidad {
  return rol === "owner" || rol === "moderator" ? rol : "member";
}

const CLASE_BOTON =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-[color:var(--card)] px-3 text-[12px] font-semibold text-[color:var(--fg-muted)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:text-[color:var(--danger)] disabled:opacity-50";

/** "Cargar más" del padron y de los vetados: el mismo boton en las dos listas. */
const CLASE_CARGAR_MAS =
  "inline-flex h-9 items-center gap-2 rounded-full bg-[color:var(--card-2)] px-4 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] disabled:opacity-60";

/**
 * Administrar > Miembros: el padron de 50 en 50 con "Sacar" donde el rol lo
 * permite (espejo de la base, que vuelve a comprobarlo) y la lista de
 * vetados, tambien de 50 en 50, con "Quitar veto". Sacar deja a la persona
 * fuera del padron y, si quedo vetada, la pasa a la lista de vetados sin
 * recargar.
 */
export function MiembrosSeccion({ communityId, miRol, miUserId, padron, onCambio }: MiembrosSeccionProps) {
  const { miembros, hayMas, cargandoMas, error: errorPadron, cargarMas, quitar } = padron;
  const [vetados, setVetados] = useState<Vetados>({ fase: "cargando" });
  const [cargandoMasVetados, setCargandoMasVetados] = useState(false);
  const [reintentando, setReintentando] = useState(false);
  const [porSacar, setPorSacar] = useState<MiembroComunidad | null>(null);
  const [tambienVetar, setTambienVetar] = useState(true);
  const [sacando, setSacando] = useState(false);
  const [quitandoVeto, setQuitandoVeto] = useState<string | null>(null);
  // Solo vale la respuesta del ultimo pedido de la primera pagina (ver EventosSeccion).
  const pedidoRef = useRef(0);

  // La primera pagina de vetados: al abrir, y otra vez si una llamada se rompe
  // y no se sabe que quedo hecho. No lanza ni avisa: si falla, se ve el motivo,
  // y la lista que ya habia se queda debajo con sus botones.
  const cargarPrimeraPagina = useCallback(async (): Promise<string | undefined> => {
    const pedido = ++pedidoRef.current;
    let r: Awaited<ReturnType<typeof cargarVetados>>;
    try {
      r = await alDia(() => cargarVetados(communityId));
    } catch (error) {
      r = { error: avisoDeCorte(error, MENSAJE_LISTA_SIN_CONEXION) };
    }
    if (pedido !== pedidoRef.current) return undefined;
    const nueva: Vetados =
      "error" in r
        ? { fase: "error", motivo: r.error }
        : { fase: "listo", items: r.data.items, cursor: r.data.cursor };
    setVetados((v) => (nueva.fase === "error" && v.fase === "listo" ? { ...v, motivo: nueva.motivo } : nueva));
    return nueva.fase === "error" ? nueva.motivo : undefined;
  }, [communityId]);

  useEffect(() => {
    void cargarPrimeraPagina();
    return () => {
      // Lo que llegue despues de salir, o de cambiar de comunidad, ya no vale.
      pedidoRef.current += 1;
    };
  }, [cargarPrimeraPagina]);

  async function reintentarVetados() {
    setReintentando(true);
    const fallo = await cargarPrimeraPagina();
    setReintentando(false);
    if (fallo) avisarError(fallo);
  }

  // Como el "Cargar más" del padron (use-padron): la siguiente pagina desde la
  // ultima fila, sin repetir a nadie; si falla, un aviso y la lista se queda.
  // Si mientras tanto la lista se volvio a pedir y ahora termina en otra fila,
  // esta pagina ya no va detras y pegarla dejaria un hueco: no se aplica.
  async function cargarMasVetados() {
    if (cargandoMasVetados || vetados.fase !== "listo" || !vetados.cursor) return;
    const desde = vetados.cursor;
    setCargandoMasVetados(true);
    try {
      const r = await cargarVetados(communityId, desde);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      setVetados((v) =>
        v.fase === "listo" && v.cursor?.desde === desde.desde && v.cursor.user_id === desde.user_id
          ? { ...v, items: unirPorPersona(v.items, r.data.items), cursor: r.data.cursor }
          : v,
      );
    } catch (error) {
      avisarError(avisoDeCorte(error, MENSAJE_LISTA_SIN_CONEXION));
    } finally {
      setCargandoMasVetados(false);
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
    try {
      const r = await cambiando(expulsarMiembro({ communityId, userId: objetivo.user_id, vetar: tambienVetar }));
      if ("error" in r && yaNoEsMiembro(r.error)) {
        // Ya estaba hecho. El veto no se da por hecho: solo se veta a quien es miembro.
        setPorSacar(null);
        quitar(objetivo.user_id);
        onCambio?.();
        toast.info(
          `${objetivo.nombre} ya no estaba en la comunidad.${tambienVetar ? " Mira en Vetados si el veto quedó puesto." : ""}`,
        );
        void cargarPrimeraPagina();
        return;
      }
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      setPorSacar(null);
      quitar(objetivo.user_id);
      onCambio?.();
      if (r.data.vetado) {
        const nuevo: VetadoDeComunidad = {
          user_id: objetivo.user_id,
          nombre: objetivo.nombre,
          foto: objetivo.foto ?? "",
          vetado_at: new Date().toISOString(),
        };
        // El cursor no cambia: apunta a la ultima fila que dio la base, y el
        // veto nuevo es mas reciente que todas.
        setVetados((v) =>
          v.fase === "listo"
            ? { ...v, items: [nuevo, ...v.items.filter((x) => x.user_id !== nuevo.user_id)] }
            : v,
        );
      }
      toast.success(r.data.vetado ? `${objetivo.nombre} salió y no podrá volver a entrar` : `${objetivo.nombre} salió de la comunidad`);
    } catch (error) {
      // No se sabe si salio: los vetados y los numeros se vuelven a pedir, y
      // sacar otra vez da la respuesta del servidor.
      avisarError(avisoDeCorte(error, MENSAJE_SE_PUEDE_REPETIR));
      void cargarPrimeraPagina();
      onCambio?.();
    } finally {
      setSacando(false);
    }
  }

  async function levantarVeto(v: VetadoDeComunidad) {
    if (quitandoVeto) return;
    setQuitandoVeto(v.user_id);
    try {
      const r = await cambiando(quitarVeto({ communityId, userId: v.user_id }));
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      setVetados((actual) =>
        actual.fase === "listo" ? { ...actual, items: actual.items.filter((x) => x.user_id !== v.user_id) } : actual,
      );
      toast.success(`${v.nombre} ya puede volver a entrar`);
    } catch (error) {
      // No se sabe si se quito: la lista dira la verdad, y quitarlo otra vez no falla.
      avisarError(avisoDeCorte(error, MENSAJE_SE_PUEDE_REPETIR));
      void cargarPrimeraPagina();
    } finally {
      setQuitandoVeto(null);
    }
  }

  const motivoVetados = vetados.fase === "cargando" ? undefined : vetados.motivo;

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
                        <Shield className="h-3.5 w-3.5 shrink-0 text-brand-texto" aria-label="Modera" />
                      )}
                    </div>
                    <p suppressHydrationWarning className="text-[11px] text-[color:var(--fg-dim)]">Desde {formatRelativeTime(m.joined_at)}</p>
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
          {hayMas && (
            <div className="flex justify-center">
              <button type="button" onClick={() => void cargarMas()} disabled={cargandoMas} className={CLASE_CARGAR_MAS}>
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
        {motivoVetados && (
          <>
            <p className="px-1 text-sm text-[color:var(--fg-muted)]">
              {motivoVetados}{" "}
              <button
                type="button"
                onClick={() => void reintentarVetados()}
                disabled={reintentando}
                className="font-semibold text-brand-texto hover:underline disabled:opacity-50"
              >
                Reintentar
              </button>
            </p>
            <BotonActualizar mensaje={motivoVetados} />
          </>
        )}
        {vetados.fase === "listo" && vetados.items.length === 0 && vetados.cursor === null && !motivoVetados && (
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
                    <p suppressHydrationWarning className="text-[11px] text-[color:var(--fg-dim)]">Vetado {formatRelativeTime(v.vetado_at)}</p>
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
        {vetados.fase === "listo" && vetados.cursor !== null && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => void cargarMasVetados()}
              disabled={cargandoMasVetados}
              aria-label="Cargar más vetados"
              className={CLASE_CARGAR_MAS}
            >
              {cargandoMasVetados && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Cargar más
            </button>
          </div>
        )}
      </div>

      <Dialog open={porSacar !== null} onOpenChange={(abierto) => (!abierto && !sacando ? setPorSacar(null) : undefined)}>
        <DialogContent className="max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-w-sm overflow-y-auto" showClose={!sacando}>
          <DialogHeader className="min-w-0">
            <DialogTitle className="break-words font-heading text-lg font-bold">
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
            <BotonDeConfirmar onClick={() => void sacar()} loading={sacando}>
              Sacar
            </BotonDeConfirmar>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
