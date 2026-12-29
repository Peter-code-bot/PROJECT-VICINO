"use client";

import { useState } from "react";
import { usePaginaArrancada } from "@/hooks/use-pagina-arrancada";
import { etiquetaDeFactor, type FactorMfa, type Fallo } from "@/lib/admin/segundo-factor";
import { FormularioCodigo } from "./formulario-codigo";

interface Props {
  factores: readonly FactorMfa[];
  textoBoton: string;
  /** null = salió bien y quien llama se encarga de lo siguiente. */
  onVerificar: (factorId: string, codigo: string) => Promise<Fallo | null>;
  /** A dónde se regresa si la sesión se perdió y hay que entrar otra vez. */
  volverA?: string;
}

/** Elegir la app de autenticación, si hay varias, y escribir su código. */
export function CodigoDeFactor({ factores, textoBoton, onVerificar, volverA }: Props) {
  const [elegido, setElegido] = useState(factores[0]?.id ?? "");
  const arrancada = usePaginaArrancada();
  return (
    <>
      {factores.length > 1 ? (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium text-foreground">¿Con qué app?</legend>
          {factores.map((factor, indice) => (
            <label
              key={factor.id}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 text-sm text-foreground shadow-[inset_0_0_0_1px_var(--border)]"
            >
              <input
                type="radio"
                name="sf-factor"
                disabled={!arrancada}
                value={factor.id}
                checked={elegido === factor.id}
                onChange={() => setElegido(factor.id)}
                className="h-4 w-4 accent-brand"
              />
              {etiquetaDeFactor(factor, indice)}
            </label>
          ))}
        </fieldset>
      ) : null}
      <FormularioCodigo
        id="sf-codigo-reto"
        etiqueta="Código de 6 dígitos"
        textoBoton={textoBoton}
        onEnviar={(codigo) => onVerificar(elegido, codigo)}
        volverA={volverA}
        enfocarAlMontar
      />
    </>
  );
}
