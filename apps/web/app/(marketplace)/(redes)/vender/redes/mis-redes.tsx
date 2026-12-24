"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { escucharComprobantes } from "@/lib/redes/comprobante";
import { todaviaNoSePuede, type AccionesDeRedes, type ConexionDeRed, type RedConectable, type RespuestaDeRed } from "@/lib/redes/estados-de-conexion";
import { alCerrarElNavegador, irAlViaje } from "@/lib/redes/ir-al-viaje";
import { empezarConexion } from "./actions";
import { ConfirmarConexion } from "./confirmar-conexion";
import { FilaDeRed } from "./fila-de-red";

/** El permiso se da en la página de esa red: aquí solo se abre. */
async function conectar(red: RedConectable): Promise<RespuestaDeRed> {
  const viaje = await empezarConexion(red);
  if ("error" in viaje) return viaje;
  await irAlViaje(viaje.irA);
  return { abierta: true };
}

const todaviaNo = async (red: RedConectable) => ({ error: todaviaNoSePuede(red) });

/** Comprobar y desconectar aún no tienen servidor detrás, y se dice debajo de la red que se tocó. */
const ACCIONES_DE_HOY: AccionesDeRedes = { conectar, comprobar: todaviaNo, desconectar: todaviaNo };

export function MisRedes({ redes, tienda, acciones = ACCIONES_DE_HOY }: {
  redes: readonly ConexionDeRed[];
  tienda: string;
  acciones?: AccionesDeRedes;
}) {
  const router = useRouter();
  const [comprobante, setComprobante] = useState<string | null>(null);
  const [confirmada, setConfirmada] = useState<{ conexion: ConexionDeRed; sobre: readonly ConexionDeRed[] } | null>(null);
  const listaRef = useRef<HTMLUListElement>(null);

  useEffect(() => escucharComprobantes(setComprobante), []);
  // En la app el permiso se da encima de esta pantalla: al cerrarse, pregunta cómo quedó.
  useEffect(() => alCerrarElNavegador(() => router.refresh()), [router]);
  // El botón que se tocó se fue con la pregunta.
  useEffect(() => { if (confirmada) listaRef.current?.focus(); }, [confirmada]);

  /** Lo recién confirmado vale hasta que el servidor mande las redes otra vez. */
  const alDia = (conexion: ConexionDeRed) =>
    confirmada?.sobre === redes && confirmada.conexion.red === conexion.red ? confirmada.conexion : conexion;

  return (
    <div className="space-y-4">
      {comprobante && (
        <ConfirmarConexion key={comprobante} comprobante={comprobante} tienda={tienda}
          alConfirmar={(conexion) => { setComprobante(null); setConfirmada({ conexion, sobre: redes }); }} />
      )}
      <ul ref={listaRef} tabIndex={-1} className="divide-y divide-[color:var(--border)] overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)] text-[color:var(--fg)]">
        {redes.map((conexion) => <FilaDeRed key={conexion.red} conexion={alDia(conexion)} acciones={acciones} />)}
      </ul>
    </div>
  );
}
