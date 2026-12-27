"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { BottomSheet } from "@/components/product/bottom-sheet";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { UserAvatar } from "@/components/ui/user-avatar";
import { avisarError } from "@/lib/avisar-error";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import { MENSAJE_LISTA_SIN_CONEXION } from "@/lib/comunidades/errores";
import { unirPorPersona, type CursorPersona } from "@/lib/comunidades/cursor-persona";
import { textoCupo, type AsistenteLeido, type EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";

const cargarAsistentes = enSegundoPlano("cargarAsistentes");

interface AsistentesSheetProps {
  /** El evento cuya lista se ve; se conserva al cerrar para que la hoja salga con su contenido. */
  evento: EventoConFoto | null;
  open: boolean;
  onClose: () => void;
}

type Pagina = { ok: true; items: AsistenteLeido[]; cursor: CursorPersona | null } | { ok: false; error: string };

const CLASE_BOTON =
  "inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-[color:var(--card-2)] px-3.5 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)] disabled:opacity-50";

/** Una pagina de asistentes; nunca lanza. `desde` (fecha y user_id) viaja tal cual lo dio la base. */
async function pedirPagina(eventId: string, desde?: CursorPersona): Promise<Pagina> {
  try {
    const r = await cargarAsistentes(eventId, desde);
    return "error" in r ? { ok: false, error: r.error } : { ok: true, items: r.data.items, cursor: r.data.cursor };
  } catch (error) {
    return { ok: false, error: avisoDeCorte(error, MENSAJE_LISTA_SIN_CONEXION) };
  }
}

/** Quienes marcaron "Asistiré", para el mando: nombre y foto, de 50 en 50. */
export function AsistentesSheet({ evento, open, onClose }: AsistentesSheetProps) {
  // Cada apertura vuelve a pedir la lista (ver EventoFormSheet).
  const [apertura, setApertura] = useState(0);
  const [abiertaAntes, setAbiertaAntes] = useState(open);
  if (open !== abiertaAntes) {
    setAbiertaAntes(open);
    if (open) setApertura((n) => n + 1);
  }

  const asistentes = evento && Number.isFinite(evento.asistentes_count) ? evento.asistentes_count : 0;
  const cupo = evento && typeof evento.cupo === "number" ? evento.cupo : null;

  return (
    <BottomSheet open={open} onClose={onClose} title="Asistentes" className="md:mx-auto md:max-w-lg">
      {evento && (
        <div className="space-y-3">
          <div className="px-1">
            <p className="break-words font-heading text-[15px] font-bold text-[color:var(--fg)]">{evento.titulo}</p>
            <p className="text-xs text-[color:var(--fg-muted)]">{textoCupo(asistentes, cupo)}</p>
          </div>
          <ListaAsistentes key={`${evento.id}-${apertura}`} eventId={evento.id} />
        </div>
      )}
    </BottomSheet>
  );
}

function ListaAsistentes({ eventId }: { eventId: string }) {
  const [items, setItems] = useState<AsistenteLeido[]>([]);
  const [cursor, setCursor] = useState<CursorPersona | null>(null);
  const [estado, setEstado] = useState<"cargando" | "listo" | "error">("cargando");
  const [error, setError] = useState<string | null>(null);
  const [cargandoMas, setCargandoMas] = useState(false);
  const cargandoMasRef = useRef(false);

  // La primera pagina al abrir. `vigente` descarta la respuesta si la hoja se
  // cerro antes de que llegara.
  useEffect(() => {
    let vigente = true;
    void pedirPagina(eventId).then((p) => {
      if (!vigente) return;
      if (!p.ok) {
        setError(p.error);
        setEstado("error");
        return;
      }
      setItems(p.items);
      setCursor(p.cursor);
      setEstado("listo");
    });
    return () => {
      vigente = false;
    };
  }, [eventId]);

  async function reintentar() {
    setEstado("cargando");
    setError(null);
    const p = await pedirPagina(eventId);
    if (!p.ok) {
      setError(p.error);
      setEstado("error");
      return;
    }
    setItems(p.items);
    setCursor(p.cursor);
    setEstado("listo");
  }

  async function cargarMas() {
    if (!cursor || cargandoMasRef.current) return;
    cargandoMasRef.current = true;
    setCargandoMas(true);
    const p = await pedirPagina(eventId, cursor);
    setCargandoMas(false);
    cargandoMasRef.current = false;
    if (!p.ok) {
      avisarError(p.error);
      return;
    }
    // Sin repetir a nadie si una fila llega en dos paginas.
    setItems((actuales) => unirPorPersona(actuales, p.items));
    setCursor(p.cursor);
  }

  if (estado === "cargando") {
    return (
      <div role="status" className="flex justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-[color:var(--fg-muted)]" aria-hidden="true" />
        <span className="sr-only">Cargando asistentes</span>
      </div>
    );
  }

  if (estado === "error") {
    return (
      <>
        <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">
          {error}{" "}
          <button
            type="button"
            onClick={() => void reintentar()}
            className="font-semibold text-brand-texto hover:underline"
          >
            Reintentar
          </button>
        </p>
        {error && <BotonActualizar mensaje={error} />}
      </>
    );
  }

  if (items.length === 0) {
    return <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">Aún nadie marcó Asistiré.</p>;
  }

  return (
    <div className="space-y-3">
      <ul className="divide-y divide-[color:var(--border)]/15 overflow-hidden rounded-2xl bg-[color:var(--card)] shadow-[inset_0_0_0_1px_var(--border)]">
        {items.map((a) => (
          <li key={a.user_id} className="flex items-center gap-3 p-3">
            <UserAvatar src={a.foto} name={a.nombre} size="sm" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-[color:var(--fg)]">{a.nombre}</span>
          </li>
        ))}
      </ul>
      {cursor && (
        <button type="button" onClick={() => void cargarMas()} disabled={cargandoMas} className={CLASE_BOTON}>
          {cargandoMas && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          Cargar más
        </button>
      )}
    </div>
  );
}
