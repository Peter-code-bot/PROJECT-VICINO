"use client";

import { useEffect, useRef, useState } from "react";
import { CodigoDeFactor } from "@/components/admin/segundo-factor/codigo-de-factor";
import { Button, clasesDeBoton } from "@/components/ui/button";
import { usePaginaArrancada } from "@/hooks/use-pagina-arrancada";
import { MINUTOS_SIN_CODIGO, type Etapa, type FactorMfa, type Fallo } from "@/lib/admin/segundo-factor";
import { quitarFactores, verificarCodigo } from "@/lib/admin/segundo-factor-flujo";
import { apiDeMfa, renovarSesion, reportarFallo, salirA } from "@/lib/admin/segundo-factor-navegador";
import { rutaDelCodigo } from "@/lib/auth/segundo-factor-al-entrar";
import { CerrarSesion } from "../confirmar-cuenta/cerrar-sesion";

interface Props {
  /** La cuenta que enseña la pantalla: la que cierra «Cerrar sesión». */
  userId: string;
  /** Los TOTP verificados de la cuenta. Sin ninguno, la página no pinta esto. */
  factores: FactorMfa[];
  /** La sesión ya puso su código. */
  verificada: boolean;
  destino: string;
}

const TITULO = "font-heading text-2xl font-bold outline-none";
const TEXTO = "text-sm text-muted-foreground";

const enfocar = (nodo: HTMLElement | null) => nodo?.focus();

/**
 * El factor ya no existe (se quitó en otro lado): no es algo que la persona
 * pueda corregir, así que la página vuelve a mirar qué toca.
 */
function explicar(etapa: Etapa, fallo: Fallo): Fallo | null {
  reportarFallo(etapa, fallo);
  if (fallo.motivo !== "factor_perdido") return fallo;
  window.location.reload();
  return null;
}

/** Escribir el código al entrar y seguir a `destino`, o quitar el segundo factor. */
export function CodigoDeLaCuenta({ userId, factores, verificada: verificadaAlAbrir, destino }: Props) {
  const [verificada, setVerificada] = useState(verificadaAlAbrir);
  const [paso, setPaso] = useState<"codigo" | "quitar" | "quitado">("codigo");
  // Supabase puede contestar después del tope: solo entonces, y si la persona sigue en ese paso, se sigue sin ella.
  const entrando = useRef(false);
  const arrancada = usePaginaArrancada();
  const volverA = rutaDelCodigo(destino);

  useEffect(() => {
    entrando.current = paso === "codigo";
    return () => {
      entrando.current = false;
    };
  }, [paso]);

  async function entrar(factorId: string, codigo: string): Promise<Fallo | null> {
    const resultado = await verificarCodigo(apiDeMfa(), factorId, codigo);
    if (resultado.ok) {
      salirA(destino);
      return null;
    }
    void resultado.tarde?.then((bien) => {
      if (bien && entrando.current) salirA(destino);
    });
    return explicar("verificar", resultado.fallo);
  }

  /** Pide el código aunque la sesión ya lo haya puesto: no basta con encontrar el teléfono desbloqueado. */
  async function quitar(factorId: string, codigo: string): Promise<Fallo | null> {
    const resultado = await verificarCodigo(apiDeMfa(), factorId, codigo);
    if (!resultado.ok) return explicar("verificar", resultado.fallo);
    setVerificada(true);
    const baja = await quitarFactores(apiDeMfa(), factorId);
    if (!baja.ok) return explicar("quitar", baja.fallo);
    await renovarSesion();
    setPaso("quitado");
    return null;
  }

  // Enlace normal, no <Link>: ver salirA.
  const continuar = (
    <a href={destino} className={`${clasesDeBoton("primary", "lg")} w-full`}>
      Continuar
    </a>
  );
  const irAQuitar = (
    <Button type="button" variant="ghost" disabled={!arrancada} className="min-h-11 w-full" onClick={() => setPaso("quitar")}>
      Quitar el segundo factor
    </Button>
  );

  if (paso === "quitado") {
    return (
      <div className="space-y-5">
        <div className="space-y-2">
          <h1 ref={enfocar} tabIndex={-1} className={TITULO}>
            Tu cuenta ya no tiene segundo factor
          </h1>
          <p className={TEXTO}>Desde ahora entras sin código.</p>
        </div>
        {continuar}
      </div>
    );
  }

  if (paso === "quitar") {
    return (
      <div className="space-y-5">
        <div className="space-y-2">
          <h1 className={TITULO}>Quitar el segundo factor</h1>
          <p className={TEXTO}>
            Para confirmarlo, escribe el código que muestra tu app ahora. Después, tu cuenta entrará sin código.
          </p>
        </div>
        <CodigoDeFactor key="quitar" factores={factores} textoBoton="Quitar segundo factor" onVerificar={quitar} volverA={volverA} />
        <Button type="button" variant="ghost" className="min-h-11 w-full" onClick={() => setPaso("codigo")}>
          Cancelar
        </Button>
      </div>
    );
  }

  if (verificada) {
    return (
      <div className="space-y-5">
        <div className="space-y-2">
          <h1 className={TITULO}>Tu sesión ya está verificada</h1>
          <p className={TEXTO}>Ya escribiste tu código en este dispositivo.</p>
        </div>
        {continuar}
        {irAQuitar}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <h1 className={TITULO}>Escribe el código de tu app</h1>
        <p className={TEXTO}>
          Tu cuenta tiene segundo factor. Abre tu app de autenticación y escribe el código que muestra para esta cuenta.
        </p>
        <p className={TEXTO}>
          Tienes {MINUTOS_SIN_CODIGO} minutos desde que entraste; si no lo escribes, tu sesión se cierra.
        </p>
      </div>
      <CodigoDeFactor key="entrar" factores={factores} textoBoton="Continuar" onVerificar={entrar} volverA={volverA} />
      <div className="space-y-1 text-center">
        {irAQuitar}
        <CerrarSesion userId={userId} />
      </div>
      <p className="text-xs text-muted-foreground">
        ¿Perdiste acceso a tu app? Escribe a{" "}
        <a href="mailto:admin@vicinomarket.com" className="font-medium text-foreground underline underline-offset-4">
          admin@vicinomarket.com
        </a>{" "}
        desde el correo de tu cuenta.
      </p>
    </div>
  );
}
