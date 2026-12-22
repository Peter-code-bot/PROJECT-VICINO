"use client";

import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { usePaginaArrancada } from "@/hooks/use-pagina-arrancada";
import { codigoCompleto, falloDeFormato, limpiarCodigo, type Fallo } from "@/lib/admin/segundo-factor";
import { AvisoDeFallo } from "./aviso-de-fallo";

/** Tras estos fallos el código escrito ya no sirve: se borra para escribir el nuevo. */
const CODIGO_INSERVIBLE: ReadonlySet<Fallo["motivo"]> = new Set(["codigo", "vencido", "ip"]);

interface Props {
  /** id del campo; el resto de ids del formulario se derivan de él. */
  id: string;
  etiqueta: string;
  textoBoton: string;
  /** null = salió bien y quien llama se encarga de lo siguiente (navegar). */
  onEnviar: (codigo: string) => Promise<Fallo | null>;
  /** A dónde se regresa si la sesión se perdió y hay que entrar otra vez. */
  volverA?: string;
  enfocarAlMontar?: boolean;
}

/**
 * Campo del código de seis dígitos de la app de autenticación.
 *
 * Un solo campo visible, no seis casillas: el autocompletado de códigos
 * (autoComplete="one-time-code"), pegar y los lectores de pantalla funcionan
 * sin trucos. Sin maxLength a propósito: el navegador cortaría "123 456"
 * pegado a "123 45" antes de que lo veamos; limpiarCodigo deja los dígitos y
 * se queda con los seis primeros. El botón no se deshabilita por estar
 * incompleto: al enviarlo se dice qué falta.
 *
 * El código no se guarda en ningún sitio más que en el estado del campo, ni
 * se registra.
 */
export function FormularioCodigo({ id, etiqueta, textoBoton, onEnviar, volverA, enfocarAlMontar = false }: Props) {
  const [codigo, setCodigo] = useState("");
  const [fallo, setFallo] = useState<Fallo | null>(null);
  const [enviando, setEnviando] = useState(false);
  const enCurso = useRef(false);
  const campo = useRef<HTMLInputElement>(null);
  const aviso = useRef<HTMLDivElement>(null);
  const arrancada = usePaginaArrancada();

  useEffect(() => {
    if (enfocarAlMontar && arrancada) campo.current?.focus();
  }, [enfocarAlMontar, arrancada]);

  // El aviso sale debajo del campo. Con el campo al borde de la pantalla quedaría
  // fuera o detrás de la barra, y solo se vería el campo vaciarse sin explicación.
  useEffect(() => {
    if (fallo) aviso.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [fallo]);

  const idAyuda = `${id}-ayuda`;
  const idError = `${id}-error`;

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enCurso.current) return;
    if (!codigoCompleto(codigo)) {
      setFallo(falloDeFormato());
      campo.current?.focus();
      return;
    }
    enCurso.current = true;
    setEnviando(true);
    setFallo(null);
    const resultado = await onEnviar(codigo);
    enCurso.current = false;
    // Salió bien: la pantalla se va; el botón sigue ocupado mientras tanto.
    if (resultado === null) return;
    setEnviando(false);
    setFallo(resultado);
    if (CODIGO_INSERVIBLE.has(resultado.motivo)) setCodigo("");
    campo.current?.focus();
  }

  function pegar(evento: ClipboardEvent<HTMLInputElement>) {
    // Lo pegado sustituye al contenido: un código nunca se pega a medias.
    evento.preventDefault();
    setCodigo(limpiarCodigo(evento.clipboardData.getData("text")));
    setFallo(null);
  }

  return (
    <form onSubmit={enviar} className="space-y-3" noValidate>
      <div className="space-y-1.5">
        <label htmlFor={id} className="block text-sm font-medium text-foreground">
          {etiqueta}
        </label>
        <input
          ref={campo}
          id={id}
          name="codigo"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          disabled={!arrancada}
          value={codigo}
          onChange={(evento) => {
            setCodigo(limpiarCodigo(evento.target.value));
            setFallo(null);
          }}
          onPaste={pegar}
          aria-invalid={fallo ? true : undefined}
          aria-describedby={fallo ? `${idAyuda} ${idError}` : idAyuda}
          className="block h-14 w-full rounded-xl bg-muted px-4 text-center font-mono text-2xl tabular-nums tracking-[0.35em] text-foreground shadow-[inset_0_0_0_1px_var(--border)] aria-[invalid=true]:shadow-[inset_0_0_0_2px_var(--danger)]"
        />
        <p id={idAyuda} className="text-xs text-muted-foreground">
          Son 6 dígitos y cambian cada 30 segundos.
        </p>
      </div>
      {fallo ? <AvisoDeFallo ref={aviso} id={idError} fallo={fallo} volverA={volverA} /> : null}
      <Button type="submit" size="lg" loading={enviando} disabled={!arrancada} className="min-h-12 w-full">
        {textoBoton}
      </Button>
    </form>
  );
}
