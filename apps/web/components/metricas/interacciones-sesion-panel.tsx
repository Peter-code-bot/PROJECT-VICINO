"use client";

import { useActionState } from "react";
import { consultarSesiones } from "@/app/admin/estadisticas/consultar-sesiones";
import { etiquetaCorte } from "@/lib/admin/actividad-panel";
import { eventosDeSesion, type ConsultaSesiones, type ConteosDeInteraccion, type InteraccionesPanel } from "@/lib/metricas/interacciones-sesion";

const numeros = new Intl.NumberFormat("es-MX");
const dias = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeZone: "America/Mexico_City" });
const horas = new Intl.DateTimeFormat("es-MX", { timeStyle: "short", timeZone: "America/Mexico_City" });
const pantallas = { inicio: "Inicio", siguiendo: "Siguiendo", tienda: "Tienda" } as const;
const mensajeConsulta = {
  inicial: "",
  usuario_invalido: "Escribe un @usuario válido.",
  requiere_verificacion: "Verifica tu sesión con un segundo factor para consultar recorridos individuales.",
  sin_autorizacion: "No hay un recorrido autorizado para esa cuenta.",
  sin_medicion: "La consulta de sesiones aún no está habilitada.",
  error: "No se pudo consultar el recorrido.",
};
const mensajeCorte = {
  sin_medicion: "Sin medición",
  cobertura_parcial: "Cobertura parcial. El corte requiere siete días completos verificados.",
  error: "No disponible",
};

function Conteo({ dato, unidad = "pulsaciones" }: { dato: ConteosDeInteraccion; unidad?: "vistas" | "pulsaciones" }) {
  if (dato.personas === null || dato.sesiones === null || dato.pulsaciones === null) {
    return <p className="text-sm text-muted-foreground">Muestra insuficiente</p>;
  }
  return (
    <p className="flex flex-wrap gap-x-3 text-sm tabular-nums text-muted-foreground">
      <span>{numeros.format(dato.personas)} personas</span>
      <span>{numeros.format(dato.sesiones)} sesiones</span>
      <span>{numeros.format(dato.pulsaciones)} {unidad}</span>
    </p>
  );
}

function HistorialIndividual() {
  const [consulta, enviar, pendiente] = useActionState(consultarSesiones, { estado: "inicial" } as ConsultaSesiones);
  type Paso = Extract<ConsultaSesiones, { estado: "disponible" }>["eventos"][number];
  const sesiones = new Map<string, [Paso, ...Paso[]]>();
  if (consulta.estado === "disponible") {
    for (const evento of consulta.eventos) {
      const pasos = sesiones.get(evento.sesion_id);
      if (pasos) pasos.unshift(evento);
      else sesiones.set(evento.sesion_id, [evento]);
    }
  }

  return (
    <details className="rounded-xl border border-border/55 p-3">
      <summary className="cursor-pointer text-sm font-semibold">Recorrido de una cuenta</summary>
      <p className="mt-3 text-sm text-muted-foreground">Consulta sesiones de cuentas que autorizaron el historial individual.</p>
      <form action={enviar} className="mt-3 flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 basis-40 space-y-1 text-sm font-medium">
          <span>@usuario</span>
          <input name="usuario" maxLength={31} required autoComplete="off" autoCapitalize="none" spellCheck={false}
            className="min-h-11 w-full rounded-lg border border-border bg-background px-3" />
        </label>
        <button disabled={pendiente} className="min-h-11 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60">
          {pendiente ? "Consultando…" : "Consultar"}
        </button>
      </form>
      {consulta.estado === "disponible" ? (
        <div className="mt-4 space-y-3" aria-live="polite">
          <p className="text-sm font-medium">@{consulta.usuario} · Ciudad de México</p>
          {sesiones.size === 0 && <p className="text-sm text-muted-foreground">Sin eventos registrados en el periodo autorizado.</p>}
          {[...sesiones].map(([id, pasos]) => (
            <div key={id} className="space-y-2 rounded-lg border border-border/55 p-3">
              <h3 className="text-sm font-semibold">Sesión del {dias.format(new Date(pasos[0].ocurrio_en))}</h3>
              <ol className="space-y-2">
                {pasos.map((paso, index) => {
                  const etiqueta = eventosDeSesion[paso.evento];
                  return (
                    <li key={`${paso.ocurrio_en}:${index}`} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                      <time dateTime={paso.ocurrio_en} className="tabular-nums text-muted-foreground">{horas.format(new Date(paso.ocurrio_en))}</time>
                      <span>{etiqueta.pantalla} · {etiqueta.accion}</span>
                      {paso.titulo && <span className="break-words text-muted-foreground">{paso.titulo}</span>}
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </div>
      ) : <p className="mt-2 text-sm" role="status">{mensajeConsulta[consulta.estado]}</p>}
    </details>
  );
}

export function InteraccionesSesionPanel({ dato }: { dato: InteraccionesPanel }) {
  return (
    <section aria-labelledby="interacciones-sesion-titulo" className="space-y-4 rounded-2xl border border-border/55 bg-card p-4 sm:p-5">
      <h2 id="interacciones-sesion-titulo" className="font-heading text-lg font-semibold">Interacciones por sesión</h2>
      <p className="text-sm text-muted-foreground">Personas únicas, sesiones y acciones en Inicio, Siguiendo y Tienda.</p>
      {dato.estado === "disponible" ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{etiquetaCorte(dato.inicio, dato.fin)} · Ciudad de México</p>
          {dato.pantallas.map(total => (
            <div key={total.pantalla} className="space-y-2">
              <h3 className="text-sm font-semibold">{pantallas[total.pantalla]}</h3>
              <div className="rounded-lg bg-muted/60 px-3 py-2">
                <p className="text-sm font-medium">Tocaron algún botón medido</p>
                <Conteo dato={total} />
              </div>
              <ul className="space-y-2">
                {dato.filas.filter(fila => eventosDeSesion[fila.evento].pantalla === pantallas[total.pantalla]).map(fila => (
                  <li key={fila.evento} className="space-y-1 rounded-lg border border-border/55 px-3 py-2 text-sm">
                    <p className="font-medium">{eventosDeSesion[fila.evento].accion}</p>
                    <Conteo dato={fila} unidad={fila.evento.endsWith("_vista") ? "vistas" : "pulsaciones"} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : <p role="status" className="text-sm font-medium">{mensajeCorte[dato.estado]}</p>}
      <HistorialIndividual />
    </section>
  );
}
