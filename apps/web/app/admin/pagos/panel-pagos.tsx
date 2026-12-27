"use client";

import { useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { useFormularioQueConserva } from "@/hooks/use-formulario-que-conserva";
import { sinLanzar } from "@/lib/sin-lanzar";
import { cn } from "@/lib/utils";
import {
  atenderAlerta,
  desvincularCuenta,
  habilitarVendedor,
  reactivarCuenta,
  resolverCapturaFallida,
  resolverDisputa,
  resolverReclamo,
  type EstadoAccionPagos,
} from "./actions";

export const control =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";
const campo = "mt-1 min-h-12 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm";

type Accion = (prev: EstadoAccionPagos, formData: FormData) => Promise<EstadoAccionPagos>;

/**
 * Un formulario del panel: los campos propios, la nota (10 a 1000) y la clave
 * de seguridad. El error se queda en el formulario para corregir sin perder lo
 * escrito; el exito lo dice en una linea y la pagina se revalida sola.
 */
export function FormularioAdmin({
  accion,
  boton,
  hecho,
  peligroso = false,
  alCancelar,
  children,
}: {
  accion: Accion;
  boton: string;
  hecho: string;
  peligroso?: boolean;
  /** Pone un boton «Cancelar», que no se puede tocar mientras se envia. */
  alCancelar?: () => void;
  children?: React.ReactNode;
}) {
  const { estado, pendiente, formulario } = useFormularioQueConserva<EstadoAccionPagos>(
    (previo, datos) => sinLanzar(accion(previo, datos)),
    {},
  );
  const idNota = useId();
  const idClave = useId();
  return (
    <form {...formulario} className="space-y-2 rounded-xl bg-card-2 p-3">
      {children}
      <label htmlFor={idNota} className="block text-sm">
        Nota (10 a 1000 caracteres)
        <textarea id={idNota} name="nota" required minLength={10} maxLength={1000} disabled={pendiente} className={cn(campo, "min-h-20")} />
      </label>
      <label htmlFor={idClave} className="block text-sm">
        Clave de seguridad
        <input id={idClave} name="clave" type="password" autoComplete="off" required disabled={pendiente} className={campo} />
      </label>
      {estado.error && <p role="alert" className="text-sm text-danger">{estado.error}</p>}
      {estado.ok && !pendiente && <p role="status" className="text-sm text-brand-texto">{hecho}</p>}
      <button type="submit" disabled={pendiente} className={cn(control, "w-full", peligroso ? "border border-border bg-card text-danger" : "bg-brand text-white")}>
        {pendiente && <Loader2 size={16} aria-hidden className="animate-spin" />}
        {boton}
      </button>
      {alCancelar && (
        <button type="button" onClick={alCancelar} disabled={pendiente} className={cn(control, "w-full border border-border bg-card")}>
          Cancelar
        </button>
      )}
    </form>
  );
}

export function FormHabilitarVendedor() {
  const idUsuario = useId();
  const idHabilitar = useId();
  return (
    <FormularioAdmin accion={habilitarVendedor} boton="Guardar" hecho="Listo: se guardó el cambio del piloto.">
      <p className="text-sm font-semibold">Agregar o quitar un vendedor del piloto</p>
      <label htmlFor={idUsuario} className="block text-sm">
        Id del usuario
        <input id={idUsuario} name="userId" required pattern="[0-9a-fA-F\-]{36}" autoComplete="off" className={cn(campo, "font-mono")} />
      </label>
      <label htmlFor={idHabilitar} className="block text-sm">
        Acción
        <select id={idHabilitar} name="habilitar" defaultValue="true" className={campo}>
          <option value="true">Habilitar en el piloto</option>
          <option value="false">Quitar del piloto</option>
        </select>
      </label>
    </FormularioAdmin>
  );
}

export function FormDesvincularCuenta({ userId }: { userId: string }) {
  const [abierto, setAbierto] = useState(false);
  if (!abierto) {
    return (
      <button type="button" onClick={() => setAbierto(true)} className={cn(control, "border border-border bg-card-2")}>
        Desvincular cuenta del procesador
      </button>
    );
  }
  return (
    <FormularioAdmin accion={desvincularCuenta} boton="Desvincular" hecho="Listo: la cuenta quedó sin vincular." peligroso>
      <input type="hidden" name="userId" value={userId} />
      <p className="text-sm">
        El vendedor tendrá que volver a dar de alta su cuenta de cobro. No se puede con pagos en curso. Si está suspendida,
        lo seguirá estando hasta que la reactives.
      </p>
    </FormularioAdmin>
  );
}

export function FormReactivarCuenta({ userId }: { userId: string }) {
  const [abierto, setAbierto] = useState(false);
  if (!abierto) {
    return (
      <button type="button" onClick={() => setAbierto(true)} className={cn(control, "border border-border bg-card-2")}>
        Reactivar cuenta suspendida
      </button>
    );
  }
  return (
    <FormularioAdmin accion={reactivarCuenta} boton="Reactivar" hecho="Listo: la cuenta ya no está suspendida.">
      <input type="hidden" name="userId" value={userId} />
      <p className="text-sm">
        Vuelve a cobrar si el procesador ya la aceptó. Los códigos fallidos de antes dejan de contar y se atiende la alerta de
        la suspensión.
      </p>
    </FormularioAdmin>
  );
}

export function FormResolverReclamo({ reclamoId }: { reclamoId: string }) {
  const [resultado, setResultado] = useState("");
  const idResultado = useId();
  const idMonto = useId();
  return (
    <FormularioAdmin accion={resolverReclamo} boton="Resolver reclamo" hecho="Listo: el reclamo quedó resuelto.">
      <input type="hidden" name="reclamoId" value={reclamoId} />
      <label htmlFor={idResultado} className="block text-sm">
        Resultado
        <select id={idResultado} name="resultado" required value={resultado} onChange={(e) => setResultado(e.target.value)} className={campo}>
          <option value="" disabled>
            Elige un resultado
          </option>
          <option value="anular">Anular: liberar el monto (sin cobro)</option>
          <option value="capturar">Cobrar: el código se verificó (sin cobro aún)</option>
          <option value="reembolso_total">Reembolso total (ya cobrado)</option>
          <option value="reembolso_parcial">Reembolso parcial (ya cobrado)</option>
          <option value="sin_efecto">Sin efecto: dejar el cobro (ya cobrado)</option>
        </select>
      </label>
      {resultado === "reembolso_parcial" && (
        <label htmlFor={idMonto} className="block text-sm">
          Monto a reembolsar en pesos (por ejemplo 150.50)
          <input id={idMonto} name="monto" required inputMode="decimal" autoComplete="off" pattern="\d{1,9}(\.\d{1,2})?" className={campo} />
        </label>
      )}
    </FormularioAdmin>
  );
}

export function FormResolverDisputa({ ordenId }: { ordenId: string }) {
  const [resultado, setResultado] = useState("");
  const idResultado = useId();
  const idMonto = useId();
  return (
    <FormularioAdmin accion={resolverDisputa} boton="Resolver disputa" hecho="Listo: la disputa quedó resuelta.">
      <input type="hidden" name="ordenId" value={ordenId} />
      <label htmlFor={idResultado} className="block text-sm">
        Resultado
        <select id={idResultado} name="resultado" required value={resultado} onChange={(e) => setResultado(e.target.value)} className={campo}>
          <option value="" disabled>
            Elige un resultado
          </option>
          <option value="anular">Anular: liberar el monto (sin cobro)</option>
          <option value="capturar">Cobrar: el código se verificó (sin cobro aún)</option>
          <option value="reembolso_total">Reembolso total (ya cobrado)</option>
          <option value="reembolso_parcial">Reembolso parcial (ya cobrado)</option>
          <option value="sin_efecto">Sin efecto: dejar el cobro (ya cobrado)</option>
        </select>
      </label>
      {resultado === "reembolso_parcial" && (
        <label htmlFor={idMonto} className="block text-sm">
          Monto a reembolsar en pesos (por ejemplo 150.50)
          <input id={idMonto} name="monto" required inputMode="decimal" autoComplete="off" pattern="\d{1,9}(\.\d{1,2})?" className={campo} />
        </label>
      )}
    </FormularioAdmin>
  );
}

export function FormCapturaFallida({ ordenId }: { ordenId: string }) {
  const idAccion = useId();
  return (
    <FormularioAdmin accion={resolverCapturaFallida} boton="Aplicar" hecho="Listo: se registró la decisión.">
      <input type="hidden" name="ordenId" value={ordenId} />
      <label htmlFor={idAccion} className="block text-sm">
        Acción
        <select id={idAccion} name="accion" required defaultValue="" className={campo}>
          <option value="" disabled>
            Elige una acción
          </option>
          <option value="reintentar">Reintentar el cobro</option>
          <option value="cancelar">Cancelar y liberar el monto</option>
        </select>
      </label>
    </FormularioAdmin>
  );
}

export function FormAtenderAlerta({ alertaId }: { alertaId: string }) {
  return (
    <FormularioAdmin accion={atenderAlerta} boton="Marcar como atendida" hecho="Listo: la alerta quedó atendida.">
      <input type="hidden" name="alertaId" value={alertaId} />
    </FormularioAdmin>
  );
}
