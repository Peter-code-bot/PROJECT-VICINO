"use client";

import { todaviaNoSePuede, type AccionesDeRedes, type ConexionDeRed, type RedConectable } from "@/lib/redes/estados-de-conexion";
import { FilaDeRed } from "./fila-de-red";

const todaviaNo = async (red: RedConectable) => ({ error: todaviaNoSePuede(red) });

/** Las de hoy: aún no hay servidor detrás, y se dice debajo de la red que se tocó. */
const ACCIONES_DE_HOY: AccionesDeRedes = { conectar: todaviaNo, comprobar: todaviaNo, desconectar: todaviaNo };

export function MisRedes({ redes, acciones = ACCIONES_DE_HOY }: { redes: readonly ConexionDeRed[]; acciones?: AccionesDeRedes }) {
  return (
    <ul className="divide-y divide-[color:var(--border)] overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)] text-[color:var(--fg)]">
      {redes.map((conexion) => <FilaDeRed key={conexion.red} conexion={conexion} acciones={acciones} />)}
    </ul>
  );
}
