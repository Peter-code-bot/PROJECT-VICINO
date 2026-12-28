"use client";

import { useState } from "react";

import { CAMPO } from "../whatsapp/conectar-form";
import { buscarConversacion, cerrarSolicitud, vaciarConversacion, type ConversacionEncontrada } from "./acciones-de-borrado";
import { ConfirmarConClave } from "./confirmar-con-clave";
import type { QueFalta, SolicitudesDeBorrado } from "./solicitudes-de-borrado";

type Solicitud = SolicitudesDeBorrado["abiertas"][number];

function loQueFalta(falta: QueFalta, sinAnotar: number): string {
  switch (falta) {
    case "esperar":
      return "Sus cuentas ya se desconectaron. Lo que se guardó de ellas se borra solo, de madrugada.";
    case "tarde":
      return "Ya debió borrarse. Con miles de conversaciones puede tardar varias noches; si no es eso, revisa la tarea como dice la guía.";
    case "cerrar":
      return "Aquí no se encontró ninguna cuenta suya: no queda nada que borrar. Falta cerrarla.";
    case "revisar":
      return sinAnotar === 1
        ? "No se encontró su cuenta, pero hay 1 cuenta conectada sin anotar de quién es. Revísala antes, como dice la guía."
        : `No se encontró su cuenta, pero hay ${sinAnotar} cuentas conectadas sin anotar de quién son. Revísalas antes, como dice la guía.`;
    case "repetir":
      return "Ya se anotó una cuenta a su nombre. Repite la solicitud, como dice la guía, para que se borre.";
  }
}

const cuantoLleva = (dias: number): string => (dias === 0 ? "llegó hoy" : `lleva ${dias} ${dias === 1 ? "día" : "días"}`);

export function CerrarSolicitud({ solicitud }: { solicitud: Solicitud }) {
  return (
    <ConfirmarConClave
      boton="Cerrar"
      etiqueta={`Cerrar la solicitud que llegó el ${solicitud.llego}`}
      titulo="¿Cerrar esta solicitud?"
      cuerpo="Su página le dirá a esa persona que ya se terminó, porque no se encontró nada suyo. No se puede volver a abrir."
      confirmar="Cerrar solicitud"
      hacer={(clave) => cerrarSolicitud(solicitud.codigo, clave)}
    />
  );
}

export function VaciarConversacion({ conversacion, alVaciar }: { conversacion: ConversacionEncontrada; alVaciar: () => void }) {
  return (
    <ConfirmarConClave
      boton="Vaciar"
      etiqueta={`Vaciar la conversación de ${conversacion.quien}`}
      titulo={`¿Vaciar la conversación de ${conversacion.quien}?`}
      cuerpo={`${conversacion.detalle}. Se borran de VICINO su nombre y todos sus mensajes con esa tienda, también los que mandó la tienda. En la app de cada quien siguen. No se puede deshacer.`}
      confirmar="Vaciar conversación"
      peligroso
      hacer={async (clave) => {
        const resultado = await vaciarConversacion(conversacion.red, conversacion.id, clave);
        if (resultado.ok) alVaciar();
        return resultado;
      }}
    />
  );
}

export function BuscarYVaciar() {
  const [palabra, setPalabra] = useState("");
  const [encontradas, setEncontradas] = useState<ConversacionEncontrada[]>([]);

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium">Si nos piden borrar lo que le escribieron a una tienda</h3>
      <p className="text-xs text-[color:var(--fg-muted)]">
        Pídele que le mande a esa tienda, desde su cuenta, una palabra que inventes en ese momento. Con ella sale su
        conversación; lo que dicen los mensajes no se enseña.
      </p>
      <ConfirmarConClave
        boton="Buscar su conversación"
        titulo="Buscar su conversación"
        cuerpo="Escribe la palabra tal como se la pediste. Queda anotado que buscaste, no qué."
        confirmar="Buscar"
        alAbrir={() => {
          setPalabra("");
          // Lo de la palabra anterior es de otra persona: no se queda ahí, con su botón de vaciar.
          setEncontradas([]);
        }}
        hacer={async (clave) => {
          const { conversaciones, ...resultado } = await buscarConversacion(palabra, clave);
          if (conversaciones) setEncontradas(conversaciones);
          return resultado;
        }}
      >
        <label className="block space-y-2 text-xs">
          <span className="block font-medium">Palabra inventada, de 8 a 40 letras</span>
          <input type="text" required maxLength={64} value={palabra} onChange={(evento) => setPalabra(evento.target.value)} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} className={`${CAMPO} min-h-11`} />
        </label>
      </ConfirmarConClave>
      {encontradas.length > 0 ? (
        <ul className="divide-y divide-[color:var(--border)]">
          {encontradas.map((conversacion) => (
            <li key={conversacion.id} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1 basis-48">
                <p className="break-words text-sm">{conversacion.quien}</p>
                <p className="break-words text-xs text-[color:var(--fg-muted)]">{conversacion.detalle}</p>
              </div>
              <VaciarConversacion
                conversacion={conversacion}
                alVaciar={() => setEncontradas((antes) => antes.filter(({ id }) => id !== conversacion.id))}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** `solicitudes` es null cuando no se pudieron leer: buscar y vaciar funciona igual. */
export function AtenderBorrados({ solicitudes }: { solicitudes: SolicitudesDeBorrado | null }) {
  return (
    <section aria-labelledby="atender-borrados" className="space-y-4 rounded-lg border p-4">
      <div className="space-y-1">
        <h2 id="atender-borrados" className="text-sm font-semibold">Quien pide que se borre lo suyo</h2>
        <p className="break-words text-xs text-[color:var(--fg-muted)]">
          La guía, con todos los pasos: docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md
        </p>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-medium">Solicitudes que llegaron por Meta</h3>
        {solicitudes === null ? <p className="text-sm text-[color:var(--danger)]">No se pudieron cargar las solicitudes. Recarga la página.</p> : null}
        {solicitudes?.abiertas.length === 0 ? <p className="text-sm text-[color:var(--fg-muted)]">No hay ninguna solicitud abierta.</p> : null}
        {solicitudes && solicitudes.abiertas.length > 0 ? (
          <ul className="divide-y divide-[color:var(--border)]">
            {solicitudes.abiertas.map((solicitud) => (
              <li key={solicitud.codigo} className="flex flex-wrap items-center gap-3 py-2">
                <div className="min-w-0 flex-1 basis-48 space-y-1">
                  <p className="text-sm">
                    {solicitud.redes.length > 0 ? solicitud.redes.join(" y ") : "Sin cuenta conectada"}
                    <span className="text-xs text-[color:var(--fg-muted)]"> · {solicitud.llego} · {cuantoLleva(solicitud.dias)}</span>
                  </p>
                  <p className={`text-xs ${solicitud.falta === "tarde" ? "text-[color:var(--danger)]" : "text-[color:var(--fg-muted)]"}`}>
                    {loQueFalta(solicitud.falta, solicitudes.sinAnotar)}
                  </p>
                  <p className="break-all text-xs text-[color:var(--fg-muted)]">Código {solicitud.codigo}</p>
                </div>
                {solicitud.falta === "cerrar" ? <CerrarSolicitud solicitud={solicitud} /> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <BuscarYVaciar />
    </section>
  );
}
