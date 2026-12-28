"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { conTope } from "@/lib/auth/con-tope";
import type { ConexionDeRed, RedConectable } from "@/lib/redes/estados-de-conexion";
import { finalSinConectar } from "@/lib/redes/finales-del-viaje";
import type { ConexionPorConfirmar } from "@/lib/redes/viaje";
import { sinLanzar } from "@/lib/sin-lanzar";
import { cn } from "@/lib/utils";
import { confirmarConexion } from "./actions";
import { AvisoDeRed, BOTON, DE_CONTORNO, GIRANDO, LLENO } from "./fila-de-red";

/** Va después de «tu» y de «¿Qué». */
const LO_QUE_SE_CONECTA: Record<RedConectable, string> = {
  instagram: "cuenta de Instagram",
  messenger: "página de Facebook",
  whatsapp: "número de WhatsApp",
};

/** La conexión pudo hacerse y perderse solo la respuesta. */
const SIN_RESPUESTA = "No sabemos si se conectó. Revisa tu internet y toca Confirmar otra vez.";
/** La misma duda cuando ya se descartó: lleva el botón «Actualizar». */
const DESCARTADA_EN_DUDA = "No sabemos si se conectó. Recarga la página para verlo.";

type Cuenta = ConexionPorConfirmar["cuentas"][number];

/** La que no tiene nombre, o se llama igual que otra, se reconoce por cómo acaba su id. */
function comoSeReconoce({ id, nombre }: Cuenta, todas: readonly Cuenta[]): string {
  const final = `(id que termina en ${id.slice(-4)})`;
  if (nombre === null) return final;
  return todas.some((otra) => otra.id !== id && otra.nombre === nombre) ? `${nombre} ${final}` : nombre;
}

/** Qué cuenta se conecta a qué tienda. Hasta que la persona contesta que sí, no hay nada conectado. */
export function PreguntaConectar({ comprobante, vista: { red, cuentas }, tienda, alConfirmar }: {
  comprobante: string;
  vista: ConexionPorConfirmar;
  tienda: string;
  alConfirmar: (conexion: ConexionDeRed) => void;
}) {
  const unica = cuentas.length === 1 ? cuentas[0] : undefined;
  const [elegida, setElegida] = useState(unica?.id);
  const [confirmando, setConfirmando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [enDuda, setEnDuda] = useState(false);
  const [descartada, setDescartada] = useState(false);
  const [, empezar] = useTransition();
  const ocupadaRef = useRef(false);
  const tituloRef = useRef<HTMLHeadingElement>(null);
  const idTitulo = useId();

  // Al salir la pregunta, y al quitarse los botones: quien no ve la pantalla oye qué cambió.
  useEffect(() => tituloRef.current?.focus(), [descartada]);

  function confirmar() {
    if (ocupadaRef.current) return;
    if (elegida === undefined) {
      setError("Elige una para continuar.");
      return;
    }
    ocupadaRef.current = true;
    setConfirmando(true);
    setError(null);
    empezar(async () => {
      try {
        const respuesta = await sinLanzar(conTope(confirmarConexion(comprobante, elegida)), SIN_RESPUESTA);
        if ("conexion" in respuesta) {
          alConfirmar(respuesta.conexion);
          return;
        }
        setError(respuesta.error);
        if (respuesta.error === SIN_RESPUESTA || "enDuda" in respuesta) setEnDuda(true);
      } finally {
        ocupadaRef.current = false;
        setConfirmando(false);
      }
    });
  }

  function titulo() {
    if (descartada) {
      if (enDuda) return DESCARTADA_EN_DUDA;
      const final = finalSinConectar("cancelada", red);
      return `${final.titulo}. ${final.texto}`;
    }
    const aTuTienda = <>a tu tienda <bdi className="font-bold">{tienda}</bdi></>;
    return unica
      ? <>Vas a conectar tu {LO_QUE_SE_CONECTA[red]} <bdi className="font-bold">{comoSeReconoce(unica, cuentas)}</bdi> {aTuTienda}</>
      : <>¿Qué {LO_QUE_SE_CONECTA[red]} conectas {aTuTienda}?</>;
  }

  return (
    <section aria-labelledby={idTitulo} className="rounded-2xl bg-[color:var(--sidebar-bg)] p-4 text-sm text-[color:var(--fg)] [overflow-wrap:anywhere]">
      <h2 id={idTitulo} ref={tituloRef} tabIndex={-1} className="font-heading text-base font-medium outline-none!">
        {titulo()}
      </h2>
      {descartada && enDuda && <div className="mt-3"><BotonActualizar mensaje={DESCARTADA_EN_DUDA} /></div>}
      {!descartada && (
        <>
          {!unica && (
            <fieldset aria-labelledby={idTitulo} disabled={confirmando} className="mt-3">
              {cuentas.map((cuenta) => (
                <label key={cuenta.id} className="flex min-h-12 cursor-pointer items-center gap-3 py-2">
                  <input type="radio" name={idTitulo} checked={cuenta.id === elegida}
                    onChange={() => { setElegida(cuenta.id); setError(null); }} className="h-5 w-5 shrink-0 accent-brand" />
                  <bdi className="min-w-0">{comoSeReconoce(cuenta, cuentas)}</bdi>
                </label>
              ))}
            </fieldset>
          )}
          {error && <AvisoDeRed texto={error} className="mt-3" />}
          <div className="mt-4 space-y-3">
            <button type="button" aria-disabled={confirmando} onClick={confirmar} className={cn(BOTON, LLENO)}>
              {confirmando && <Loader2 className={cn("h-4 w-4", GIRANDO)} aria-hidden />}
              {confirmando ? "Confirmando…" : "Confirmar"}
            </button>
            <button type="button" aria-disabled={confirmando} onClick={() => { if (!ocupadaRef.current) setDescartada(true); }}
              className={cn(BOTON, DE_CONTORNO)}>
              No conectar
            </button>
          </div>
        </>
      )}
    </section>
  );
}
