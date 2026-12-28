"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { conTope } from "@/lib/auth/con-tope";
import type { ConexionDeRed } from "@/lib/redes/estados-de-conexion";
import type { ConexionPorConfirmar } from "@/lib/redes/viaje";
import { sinLanzar } from "@/lib/sin-lanzar";
import { cn } from "@/lib/utils";
import { verConexion } from "./actions";
import { AvisoDeRed, BOTON, GIRANDO, LLENO } from "./fila-de-red";
import { PreguntaConectar } from "./pregunta-conectar";

const NO_SE_LEYO = "No pudimos leer tu conexión. Revisa tu internet e inténtalo de nuevo.";

/** De vuelta de Meta: lee con la sesión de la tienda lo que se compartió, y pregunta. */
export function ConfirmarConexion({ comprobante, tienda, alConfirmar }: {
  comprobante: string;
  tienda: string;
  alConfirmar: (conexion: ConexionDeRed) => void;
}) {
  const [vez, setVez] = useState(0);
  const [vista, setVista] = useState<ConexionPorConfirmar | null>(null);
  const [fallo, setFallo] = useState<{ error: string; vencida?: true } | null>(null);
  const reintentarRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let sigueAqui = true;
    void sinLanzar(conTope(verConexion(comprobante)), NO_SE_LEYO).then((respuesta) => {
      if (!sigueAqui) return;
      if ("error" in respuesta) setFallo(respuesta);
      else setVista(respuesta);
    });
    return () => { sigueAqui = false; };
  }, [comprobante, vez]);

  // El botón se quita mientras se vuelve a leer: si sale otra vez, el foco regresa a él.
  useEffect(() => { if (fallo) reintentarRef.current?.focus(); }, [fallo]);

  if (vista) return <PreguntaConectar comprobante={comprobante} vista={vista} tienda={tienda} alConfirmar={alConfirmar} />;
  return (
    <div className="space-y-3 rounded-2xl bg-[color:var(--sidebar-bg)] p-4 text-sm text-[color:var(--fg)] [overflow-wrap:anywhere]">
      <p role="status" className={fallo ? "sr-only" : "flex items-center gap-2"}>
        {!fallo && <><Loader2 className={cn("h-5 w-5", GIRANDO)} aria-hidden />Buscando lo que compartiste…</>}
      </p>
      {fallo && <AvisoDeRed texto={fallo.error} />}
      {fallo && !fallo.vencida && (
        <button ref={reintentarRef} type="button" onClick={() => { setFallo(null); setVez((n) => n + 1); }} className={cn(BOTON, LLENO)}>
          Reintentar
        </button>
      )}
    </div>
  );
}
