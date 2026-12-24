"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { escucharComprobantes } from "@/lib/redes/comprobante";
import type { AccionesDeRedes, ConexionDeRed, RedConectable, RespuestaDeRed } from "@/lib/redes/estados-de-conexion";
import { alCerrarElNavegador, irAlViaje } from "@/lib/redes/ir-al-viaje";
import { comprobarConexion, desconectarConexion, empezarConexion } from "./actions";
import { ConfirmarConexion } from "./confirmar-conexion";
import { FilaDeRed } from "./fila-de-red";

/** El permiso se da en la página de esa red: aquí solo se abre. */
async function conectar(red: RedConectable): Promise<RespuestaDeRed> {
  const viaje = await empezarConexion(red);
  if ("error" in viaje) return viaje;
  await irAlViaje(viaje.irA);
  return { abierta: true };
}

const ACCIONES: AccionesDeRedes = { conectar, comprobar: comprobarConexion, desconectar: desconectarConexion };

export function MisRedes({ redes, tienda, sePuedeConectar, acciones = ACCIONES }: {
  redes: readonly ConexionDeRed[];
  tienda: string;
  /** Si no, solo se ven, se comprueban y se sueltan las que ya conectó. */
  sePuedeConectar: boolean;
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
      {sePuedeConectar && comprobante && (
        <ConfirmarConexion key={comprobante} comprobante={comprobante} tienda={tienda}
          alConfirmar={(conexion) => { setComprobante(null); setConfirmada({ conexion, sobre: redes }); }} />
      )}
      <ul ref={listaRef} tabIndex={-1} className="divide-y divide-[color:var(--border)] overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)] text-[color:var(--fg)]">
        {redes.map((conexion) => <FilaDeRed key={conexion.red} conexion={alDia(conexion)} acciones={acciones} sePuedeConectar={sePuedeConectar} />)}
      </ul>
    </div>
  );
}
