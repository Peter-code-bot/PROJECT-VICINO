"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Loader2, Plus } from "lucide-react";
import { INVITACION_DIAS, INVITACION_MAX_USOS } from "@vicino/shared";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { avisarError } from "@/lib/avisar-error";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import { cn } from "@/lib/utils";
import {
  crearInvitacion,
  revocarInvitacion,
  cargarInvitaciones,
} from "@/app/(marketplace)/comunidades/acciones-invitaciones";
import {
  MENSAJE_ENLACE_SIN_CONFIRMAR,
  MENSAJE_LISTA_SIN_CONEXION,
  MENSAJE_SE_PUEDE_REPETIR,
} from "@/lib/comunidades/errores";
import type { InvitacionDeComunidad } from "@/lib/comunidades/tipos";
import { ConfirmarDialog } from "../confirmar-dialog";
import { InvitacionFilaItem, type InvitacionFila } from "./invitacion-fila";

interface InvitarSeccionProps {
  communityId: string;
  nombreComunidad: string;
  esPrivada: boolean;
  iniciales: { items: InvitacionDeComunidad[]; error?: string };
}

const DIAS_POR_DEFECTO = 30;

/** La base puede dar NULL en max_usos y revocada_at aunque los tipos aun no lo digan. */
function normalizar(lista: InvitacionDeComunidad[]): InvitacionFila[] {
  return lista.map((i) => ({
    invite_id: i.invite_id,
    token: i.token,
    expira_at: i.expira_at,
    max_usos: i.max_usos ?? null,
    usos: i.usos,
    entra_directo: i.entra_directo,
    revocada_at: i.revocada_at ?? null,
  }));
}

function etiquetaDias(dias: number): string {
  return dias === 365 ? "1 año" : `${dias} días`;
}

/**
 * Administrar > Invitar: crea enlaces (caducidad, tope de usos y, en una
 * privada, si entran directo), los lista con su estado y deja copiarlos,
 * mandarlos por WhatsApp, verlos como QR o revocarlos.
 *
 * El token es un secreto: solo se pinta para el mando y nunca va a un
 * console, un toast ni un mensaje de error.
 */
export function InvitarSeccion({ communityId, nombreComunidad, esPrivada, iniciales }: InvitarSeccionProps) {
  const [lista, setLista] = useState<InvitacionFila[]>(() => normalizar(iniciales.items));
  const [errorLista, setErrorLista] = useState<string | undefined>(iniciales.error);
  const [recargando, setRecargando] = useState(false);
  const [ahora, setAhora] = useState(() => new Date());
  const [dias, setDias] = useState<number>(DIAS_POR_DEFECTO);
  const [topeTexto, setTopeTexto] = useState("");
  const [entraDirecto, setEntraDirecto] = useState(true);
  const [creando, setCreando] = useState(false);
  const [porRevocar, setPorRevocar] = useState<InvitacionFila | null>(null);
  const [revocando, setRevocando] = useState(false);
  // Solo vale la respuesta del ultimo pedido de la lista (ver EventosSeccion).
  const pedidoRef = useRef(0);
  // Si hay un motivo encima de la lista. En una ref porque revocar lo mira
  // despues de esperar, y el estado que ve es el de cuando se pulso el boton.
  const hayMotivoRef = useRef(Boolean(iniciales.error));

  const topeInvalido =
    topeTexto !== "" &&
    (!/^\d+$/.test(topeTexto) || Number(topeTexto) < 1 || Number(topeTexto) > INVITACION_MAX_USOS);

  /**
   * Vuelve a pedir la lista. No lanza: si falla, la que habia se queda con el
   * motivo encima. Tambien lo devuelve, para que avise quien llama y un solo
   * fallo no de dos avisos.
   */
  async function recargar(): Promise<string | undefined> {
    const pedido = ++pedidoRef.current;
    setRecargando(true);
    let r: Awaited<ReturnType<typeof cargarInvitaciones>>;
    try {
      r = await cargarInvitaciones(communityId);
    } catch (error) {
      r = { error: avisoDeCorte(error, MENSAJE_LISTA_SIN_CONEXION) };
    }
    if (pedido !== pedidoRef.current) return undefined;
    setRecargando(false);
    hayMotivoRef.current = "error" in r;
    if ("error" in r) {
      setErrorLista(r.error);
      return r.error;
    }
    setErrorLista(undefined);
    setLista(normalizar(r.data));
    setAhora(new Date());
    return undefined;
  }

  /** Recarga y avisa si falla. Despues de una accion que fallo se usa recargar: de ese fallo ya se aviso. */
  async function recargarYAvisar(): Promise<void> {
    const fallo = await recargar();
    if (fallo) avisarError(fallo);
  }

  async function crear() {
    if (creando || topeInvalido) return;
    setCreando(true);
    try {
      const r = await crearInvitacion({
        communityId,
        dias: dias as (typeof INVITACION_DIAS)[number],
        maxUsos: topeTexto === "" ? null : Number(topeTexto),
        // En una publica no se ofrece y la base guarda false.
        entraDirecto: esPrivada ? entraDirecto : true,
      });
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      await recargarYAvisar();
      setTopeTexto("");
      toast.success("Enlace creado");
    } catch (error) {
      // No se sabe si se creo: la lista dira la verdad.
      avisarError(avisoDeCorte(error, MENSAJE_ENLACE_SIN_CONFIRMAR));
      void recargar();
    } finally {
      setCreando(false);
    }
  }

  async function revocar() {
    if (!porRevocar || revocando) return;
    const objetivo = porRevocar;
    setRevocando(true);
    try {
      const r = await revocarInvitacion(objetivo.invite_id);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      setPorRevocar(null);
      // Se actualiza en local: no hace falta volver a pedir los 50, salvo que
      // hubiera un motivo encima de la lista, que se quedaria ahi.
      const ahoraIso = new Date().toISOString();
      setLista((actual) =>
        actual.map((i) => (i.invite_id === objetivo.invite_id ? { ...i, revocada_at: i.revocada_at ?? ahoraIso } : i)),
      );
      setAhora(new Date());
      toast.success("Enlace revocado");
      if (hayMotivoRef.current) void recargarYAvisar();
    } catch (error) {
      // No se sabe si se revoco: la lista dira la verdad, y revocar otra vez no falla.
      avisarError(avisoDeCorte(error, MENSAJE_SE_PUEDE_REPETIR));
      void recargar();
    } finally {
      setRevocando(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-2xl bg-[color:var(--card)] p-3.5 shadow-[inset_0_0_0_1px_var(--border)]">
        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-[color:var(--fg-muted)]">Caduca en</legend>
          <div className="flex flex-wrap gap-2">
            {INVITACION_DIAS.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={dias === d}
                onClick={() => setDias(d)}
                className={cn(
                  "inline-flex h-9 items-center rounded-full px-3.5 text-[13px] font-semibold transition-colors",
                  dias === d
                    ? "bg-[color:var(--fg)] text-[color:var(--bg)]"
                    : "bg-[color:var(--card-2)] text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)]",
                )}
              >
                {etiquetaDias(d)}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="space-y-1.5">
          <label htmlFor="invitacion-tope" className="text-xs font-semibold text-[color:var(--fg-muted)]">
            Tope de usos (opcional)
          </label>
          <input
            id="invitacion-tope"
            inputMode="numeric"
            value={topeTexto}
            onChange={(e) => setTopeTexto(e.target.value.trim())}
            placeholder="Sin tope"
            aria-invalid={topeInvalido}
            className="h-10 w-full rounded-xl bg-[color:var(--card-2)] px-3 text-sm text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] outline-none placeholder:text-[color:var(--fg-dim)] focus:shadow-[inset_0_0_0_1px_var(--brand-hi)]"
          />
          {topeInvalido && (
            <p className="text-xs text-[color:var(--danger,#dc2626)]">
              El tope de usos va de 1 a {INVITACION_MAX_USOS}.
            </p>
          )}
        </div>

        {esPrivada && (
          <button
            type="button"
            role="switch"
            aria-checked={entraDirecto}
            onClick={() => setEntraDirecto((v) => !v)}
            className="flex w-full items-center gap-3 rounded-2xl bg-[color:var(--card-2)] px-3.5 py-2.5 text-left shadow-[inset_0_0_0_1px_var(--border)]"
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-semibold text-[color:var(--fg)]">Entran directo</span>
              <span className="text-xs text-[color:var(--fg-muted)]">
                {entraDirecto
                  ? "Quien abra el enlace entra sin esperar aprobación."
                  : "Quien abra el enlace pide entrar y tú o un moderador lo aprueban."}
              </span>
            </span>
            <span
              className={cn(
                "relative h-6 w-11 shrink-0 rounded-full transition-colors",
                entraDirecto ? "bg-[color:var(--brand)]" : "bg-[color:var(--fg-dim)]/40",
              )}
            >
              <span
                className={cn(
                  "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform",
                  entraDirecto ? "translate-x-5" : "translate-x-0.5",
                )}
              />
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={() => void crear()}
          disabled={creando || topeInvalido}
          data-interaccion-control="crear_invitacion"
          className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full bg-[color:var(--fg)] px-4 text-[13px] font-semibold text-[color:var(--bg)] transition-opacity disabled:opacity-40"
        >
          {creando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          Crear enlace
        </button>
      </div>

      {errorLista && (
        <p className="rounded-2xl bg-[color:var(--card-2)] px-4 py-3 text-xs text-[color:var(--fg-muted)] shadow-[inset_0_0_0_1px_var(--border)]">
          {errorLista}{" "}
          <button
            type="button"
            onClick={() => void recargarYAvisar()}
            disabled={recargando}
            className="font-semibold text-[color:var(--brand-hi)] hover:underline disabled:opacity-50"
          >
            Reintentar
          </button>
        </p>
      )}
      {errorLista && <BotonActualizar mensaje={errorLista} />}

      {lista.length === 0 && !errorLista ? (
        <p className="px-1 text-xs text-[color:var(--fg-muted)]">Aún no hay enlaces. Crea el primero arriba.</p>
      ) : (
        <ul className="space-y-3">
          {lista.map((i) => (
            <InvitacionFilaItem
              key={i.invite_id}
              invitacion={i}
              nombreComunidad={nombreComunidad}
              esPrivada={esPrivada}
              ahora={ahora}
              onRevocar={setPorRevocar}
            />
          ))}
        </ul>
      )}

      <ConfirmarDialog
        open={porRevocar !== null}
        onOpenChange={(abierto) => {
          if (!abierto) setPorRevocar(null);
        }}
        titulo="Revocar enlace"
        cuerpo="Quien tenga este enlace ya no podrá usarlo."
        confirmar="Revocar"
        peligroso
        pendiente={revocando}
        onConfirmar={() => void revocar()}
      />
    </div>
  );
}
