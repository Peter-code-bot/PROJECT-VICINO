"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { pausarCobros, reanudarCobros } from "./actions";
import { FormularioAdmin, control } from "./panel-pagos";

export interface SeccionPausaProps {
  /** Desde cuándo están en pausa, en palabras; null si no lo están. */
  desde: string | null;
  /** Los que pueden cobrar o van a medio alta: a quienes detendría la pausa. null si no se pudo contar. */
  cobran: number | null;
  /** En pausa, los que ella detuvo; si no, los que se quedaron detenidos al terminar otra. null si no se pudo contar. */
  detenidos: number | null;
  /** De los que detuvo la pausa, los que regresan al quitarla. null si no se pudo contar. */
  vuelven: number | null;
}

const NO_SE_CONTO = "No se pudo contar a cuántos vendedores afecta.";

function comoEstan({ desde, cobran, detenidos }: SeccionPausaProps): string {
  if (desde !== null) {
    const cuantos =
      detenidos === null ? NO_SE_CONTO
      : detenidos === 0 ? "No hay ningún vendedor detenido por la pausa."
      : detenidos === 1 ? "Hay 1 vendedor detenido por la pausa."
      : `Hay ${detenidos} vendedores detenidos por la pausa.`;
    // La fecha va en medio: acaba en «p.m.» y con otro punto se vería doble.
    return `Desde el ${desde} están en pausa los cobros de todos. ${cuantos}`;
  }
  if (cobran === null) return NO_SE_CONTO;
  if (cobran === 0) return "Hoy ningún vendedor puede cobrar ni va a medio alta.";
  return cobran === 1 ? "Hoy 1 vendedor puede cobrar o va a medio alta." : `Hoy ${cobran} vendedores pueden cobrar o van a medio alta.`;
}

/** «los cobros de 3 vendedores»; sin un número que decir, «los cobros de todos los vendedores». */
const losCobrosDe = (cuantos: number | null): string =>
  !cuantos ? "los cobros de todos los vendedores" : cuantos === 1 ? "los cobros de 1 vendedor" : `los cobros de ${cuantos} vendedores`;

/** Con cuántos regresan de verdad: quien tiene una alerta abierta sigue detenido. */
function preguntaAlVolver(vuelven: number | null): string {
  if (vuelven === 0) return "¿Volver a permitir los cobros? Por ahora ningún vendedor vuelve a cobrar.";
  return `¿Volver a permitir ${vuelven === null ? "los cobros" : losCobrosDe(vuelven)}?`;
}

/** Al aparecer toma el foco. Vive aquí afuera para no volver a pedirlo en cada pintada. */
const tomarElFoco = (elemento: HTMLElement | null): void => elemento?.focus();

export function SeccionPausa(props: SeccionPausaProps) {
  const enPausa = props.desde !== null;
  const [paso, setPaso] = useState<"cancelo" | "pausar" | "volver" | null>(null);
  const preguntando = paso === (enPausa ? "volver" : "pausar");
  // Lo que se preguntaba ya se hizo: el formulario se quitó solo y el foco pasa a la frase que dice cómo quedaron.
  const yaSeHizo = paso === (enPausa ? "pausar" : "volver");
  const estado = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (yaSeHizo) estado.current?.focus();
  }, [yaSeHizo]);

  return (
    <section aria-labelledby="pausa-general" className="space-y-3">
      <h2 id="pausa-general" className="text-lg font-semibold">
        Pausa general
      </h2>
      <p ref={estado} tabIndex={-1} className={cn("text-sm", enPausa && "font-semibold")}>
        {comoEstan(props)}
      </p>
      {!enPausa && !!props.detenidos && (
        <p className="text-sm text-muted-foreground">
          {props.detenidos === 1
            ? "1 vendedor sigue detenido desde una pausa anterior porque tenía una alerta abierta. Después de atenderla, decide si reactivas su cuenta en «Vendedores del piloto»."
            : `${props.detenidos} vendedores siguen detenidos desde una pausa anterior porque tenían una alerta abierta. Después de atenderlas, decide si reactivas sus cuentas en «Vendedores del piloto».`}
        </p>
      )}
      {preguntando ? (
        <FormularioAdmin
          accion={enPausa ? reanudarCobros : pausarCobros}
          boton={enPausa ? "Sí, volver a permitirlos" : "Sí, pausar todos los cobros"}
          hecho={enPausa ? "Listo: los cobros ya no están en pausa." : "Listo: los cobros están en pausa."}
          peligroso={!enPausa}
          alCancelar={() => setPaso("cancelo")}
        >
          <h3 ref={tomarElFoco} tabIndex={-1} className="text-sm font-semibold">
            {enPausa ? preguntaAlVolver(props.vuelven) : `¿Pausar ${losCobrosDe(props.cobran)}?`}
          </h3>
          {enPausa ? (
            <p className="text-sm">
              Vuelven a cobrar solo los que detuvo la pausa. Quien ya estaba detenido por otra causa, o tenga una alerta abierta, sigue detenido.
            </p>
          ) : (
            <p className="text-sm">
              Nadie podrá empezar a pagarles con tarjeta, ellos no podrán cobrar con un código de entrega y tú no podrás
              habilitar ni reactivar a nadie hasta que vuelvas a permitirlos. A quien ya tenía abierto el formulario de la
              tarjeta, el banco todavía le puede apartar el monto, pero no se le cobra mientras dure la pausa. Lo apartado se
              puede cancelar y, si se acaba el plazo de entrega, se libera solo. Un cobro que ya empezó termina.
            </p>
          )}
        </FormularioAdmin>
      ) : (
        <button
          type="button"
          // Al cancelar, el foco regresa a donde estaba.
          ref={paso === "cancelo" ? tomarElFoco : null}
          onClick={() => setPaso(enPausa ? "volver" : "pausar")}
          className={cn(control, "w-full border border-border bg-card-2 sm:w-auto", !enPausa && "text-danger")}
        >
          {enPausa ? "Volver a permitirlos" : "Pausar todos los cobros"}
        </button>
      )}
    </section>
  );
}
