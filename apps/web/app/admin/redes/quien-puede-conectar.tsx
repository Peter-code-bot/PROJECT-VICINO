"use client";

import { useState } from "react";

import { CAMPO } from "../whatsapp/conectar-form";
import type { AbiertoATodas } from "./abierto-a-todas";
import { AbrirATodas } from "./abrir-a-todas";
import { deshabilitarTienda, habilitarTienda } from "./actions";
import { ConfirmarConClave } from "./confirmar-con-clave";
import type { TiendaHabilitada } from "./tiendas-habilitadas";

function AgregarTienda() {
  const [usuario, setUsuario] = useState("");
  return (
    <ConfirmarConClave
      boton="Agregar una tienda"
      titulo="Agregar una tienda"
      cuerpo="Podrá conectar sus propias cuentas desde «Mis redes»."
      confirmar="Agregar"
      alAbrir={() => setUsuario("")}
      hacer={(clave) => habilitarTienda(usuario, clave)}
    >
      <label className="block space-y-2 text-xs">
        <span className="block font-medium">Usuario de la tienda en VICINO</span>
        <input type="text" required maxLength={64} placeholder="@panaderia_ana" value={usuario} onChange={(evento) => setUsuario(evento.target.value)} autoComplete="off" className={`${CAMPO} min-h-11`} />
      </label>
    </ConfirmarConClave>
  );
}

/** `aTodas`: ahora mismo puede cualquiera, esté o no en la lista. */
export function QuitarTienda({ tienda, aTodas }: { tienda: TiendaHabilitada; aTodas: boolean }) {
  return (
    <ConfirmarConClave
      boton="Quitar"
      etiqueta={`Quitar a ${tienda.nombre}`}
      titulo={`¿Quitar a ${tienda.nombre}?`}
      cuerpo={aTodas
        ? "Mientras esté abierto a todas las tiendas podrá seguir conectando sus redes. Si lo cierras, ya no."
        : "Ya no podrá conectar ni volver a conectar sus redes. Las que ya tiene conectadas siguen igual, y las puede soltar cuando quiera."}
      confirmar="Quitar"
      hacer={(clave) => deshabilitarTienda(tienda.id, clave)}
    />
  );
}

function quienPuede(aTodas: AbiertoATodas | null): string {
  if (!aTodas) return "No se pudo saber si está abierto a todas las tiendas. Recarga la página.";
  return aTodas.abierto
    ? "Cualquier tienda puede conectar sus propias cuentas desde «Mis redes». Esta lista vuelve a contar si lo cierras."
    : "Solo estas tiendas pueden conectar sus propias cuentas desde «Mis redes».";
}

/** `tiendas` es null cuando no se pudo leer la lista: agregar funciona igual. `aTodas`, cuando no se supo. */
export function QuienPuedeConectar({ tiendas, aTodas }: { tiendas: TiendaHabilitada[] | null; aTodas: AbiertoATodas | null }) {
  return (
    <section aria-labelledby="quien-puede-conectar" className="space-y-3 rounded-lg border p-4">
      <h2 id="quien-puede-conectar" className="font-semibold text-sm">Quién puede conectar sus redes</h2>
      <p className="text-xs text-[color:var(--fg-muted)]">{quienPuede(aTodas)}</p>
      <div className="flex flex-wrap gap-3">
        <AgregarTienda />
        {aTodas?.sePuedeCambiar ? <AbrirATodas abierto={aTodas.abierto} /> : null}
      </div>
      {tiendas === null ? <p className="text-sm text-[color:var(--danger)]">No se pudo cargar la lista. Recarga la página.</p> : null}
      {tiendas?.length === 0 ? <p className="text-sm text-[color:var(--fg-muted)]">Todavía no hay ninguna.</p> : null}
      {tiendas && tiendas.length > 0 ? (
        <ul className="divide-y divide-[color:var(--border)]">
          {tiendas.map((tienda) => (
            <li key={tienda.id} className="flex items-center gap-3 py-2">
              <p className="min-w-0 flex-1 truncate text-sm">
                {tienda.nombre}
                <span className="text-xs text-[color:var(--fg-muted)]">
                  {tienda.usuario ? ` @${tienda.usuario}` : ""}
                  {tienda.vende ? "" : " · ya no vende"}
                </span>
              </p>
              <QuitarTienda tienda={tienda} aTodas={aTodas?.abierto === true} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
