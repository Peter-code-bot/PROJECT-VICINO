"use client";

import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { agruparClave, type Fallo } from "@/lib/admin/segundo-factor";
import { FormularioCodigo } from "./formulario-codigo";

interface Props {
  /** data URL de un SVG (qrComoDataUrl) o null si Supabase no dio uno utilizable. */
  qr: string | null;
  secreto: string;
  /** otpauth://totp/… validado, o null. */
  enlace: string | null;
  onVerificar: (codigo: string) => Promise<Fallo | null>;
  onGenerarOtro: () => void;
}

/**
 * Segundo paso de la inscripción: agregar la cuenta a la app (QR, clave o
 * enlace) y escribir el primer código, que es lo que verifica el factor.
 */
export function PasoEscanear({ qr, secreto, enlace, onVerificar, onGenerarOtro }: Props) {
  const titulo = useRef<HTMLHeadingElement>(null);
  const [copia, setCopia] = useState("");

  // El paso cambia la pantalla entera: el foco va al título para que un
  // lector de pantalla empiece a leer por aquí.
  useEffect(() => {
    titulo.current?.focus();
  }, []);

  async function copiar() {
    try {
      await navigator.clipboard.writeText(secreto);
      setCopia("Clave copiada.");
    } catch {
      setCopia("No se pudo copiar. Selecciona la clave y cópiala a mano.");
    }
  }

  return (
    <section aria-labelledby="sf-escanear-titulo" className="space-y-5">
      <h2 id="sf-escanear-titulo" ref={titulo} tabIndex={-1} className="font-heading text-lg font-semibold">
        Agrega tu cuenta a la app
      </h2>
      <ol className="list-decimal space-y-2 pl-5 text-sm text-foreground marker:text-muted-foreground">
        <li>Abre tu app de autenticación (Google Authenticator, Microsoft Authenticator, 1Password u otra) y elige agregar una cuenta.</li>
        <li>Escanea el código QR. Si no puedes, escribe la clave.</li>
        <li>Escribe abajo el código de 6 dígitos que te muestre la app.</li>
      </ol>

      {/*
        El QR, la clave y el enlace llevan el secreto del factor. Session Replay
        de Sentry graba los atributos del DOM (src, href) sin enmascarar
        (lib/observability/saneo-replay.ts), así que este bloque entero queda
        fuera de la grabación con data-sentry-block. No sacar nada de aquí.
      */}
      <div data-sentry-block className="space-y-4 rounded-2xl bg-muted p-4">
        {qr ? (
          // El QR trae su propio fondo blanco (qrComoDataUrl): se lee igual en modo oscuro.
          // eslint-disable-next-line @next/next/no-img-element -- data URL generado en el navegador: no hay nada que optimizar
          <img
            src={qr}
            alt="Código QR para agregar tu cuenta a la app de autenticación"
            width={192}
            height={192}
            className="mx-auto block h-48 w-48 rounded-lg"
          />
        ) : (
          <p className="text-sm text-foreground">No pudimos mostrar el código QR. Escribe la clave en tu app.</p>
        )}

        <div className="space-y-2">
          <p className="text-sm font-medium text-foreground">Clave para escribir a mano</p>
          <p className="select-all break-words font-mono text-base tracking-wider text-foreground">{agruparClave(secreto)}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button type="button" variant="secondary" onClick={copiar} className="min-h-11">
              <Copy className="h-4 w-4" aria-hidden="true" />
              Copiar clave
            </Button>
            {enlace ? (
              <a href={enlace} className="inline-flex min-h-11 items-center text-sm font-semibold text-foreground underline underline-offset-4">
                Abrir en la app de este teléfono
              </a>
            ) : null}
          </div>
          <p role="status" className="min-h-4 text-xs text-muted-foreground">
            {copia}
          </p>
        </div>
      </div>

      <FormularioCodigo
        id="sf-codigo-inscripcion"
        etiqueta="Código de 6 dígitos de la app"
        textoBoton="Verificar y activar"
        onEnviar={onVerificar}
      />

      <div className="space-y-1 border-t border-border/40 pt-4 text-xs text-muted-foreground">
        <p>Si en un intento anterior ya habías agregado una cuenta y no la terminaste de activar, bórrala de tu app: ya no sirve.</p>
        <button
          type="button"
          onClick={onGenerarOtro}
          className="min-h-11 text-sm font-semibold text-foreground underline underline-offset-4"
        >
          Generar otro código QR
        </button>
      </div>
    </section>
  );
}
