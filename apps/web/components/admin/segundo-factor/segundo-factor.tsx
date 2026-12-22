"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { reportarMensaje } from "@/lib/observability/reportar";
import { Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  MINUTOS_SIN_CODIGO,
  RUTA_METRICAS_PRODUCTO,
  type FactorMfa,
  type Fallo,
  type Pantalla,
} from "@/lib/admin/segundo-factor";
import {
  cargarEstado,
  prepararInscripcion,
  verificarCodigo,
  type Estado,
} from "@/lib/admin/segundo-factor-flujo";
import { apiDeMfa, reportarFallo, salirA } from "@/lib/admin/segundo-factor-navegador";
import { rutaDelCodigo } from "@/lib/auth/segundo-factor-al-entrar";
import { AvisoDeFallo, RUTA_SEGUNDO_FACTOR } from "./aviso-de-fallo";
import { CodigoDeFactor } from "./codigo-de-factor";
import { PasoEscanear } from "./paso-escanear";

type Fase =
  | { tipo: "cargando" }
  | { tipo: "error"; fallo: Fallo }
  | { tipo: "verificada" }
  | { tipo: "otro_factor" }
  | { tipo: "reto"; factores: FactorMfa[] }
  | { tipo: "inscripcion"; preparando: boolean; fallo: Fallo | null }
  | { tipo: "escanear"; factorId: string; qr: string | null; secreto: string; enlace: string | null }
  | { tipo: "saliendo" };

function faseDe(pantalla: Pantalla): Fase {
  switch (pantalla.tipo) {
    case "verificada":
      return { tipo: "verificada" };
    case "otro_factor":
      return { tipo: "otro_factor" };
    case "reto":
      return { tipo: "reto", factores: pantalla.factores };
    case "inscripcion":
      return { tipo: "inscripcion", preparando: false, fallo: null };
  }
}

/** Al verificar, Supabase cierra las sesiones de esa cuenta que no han puesto el código. */
const OTRAS_SESIONES = "Al verificar, se cerrará tu sesión en tus otros dispositivos; solo vuelve a entrar.";

/**
 * Pantalla del segundo factor (TOTP) de los admins: inscribir la app de
 * autenticación si no hay un factor verificado, o pedir el código si ya lo
 * hay. Al terminar, la sesión es aal2 y vuelve a `destino`; si no se dice otro,
 * a los indicadores generales, donde el panel de métricas ya carga. La lógica
 * vive en lib/admin/segundo-factor*.ts.
 */
export function SegundoFactor({ destino = RUTA_METRICAS_PRODUCTO }: { destino?: string }) {
  const [fase, setFase] = useState<Fase>({ tipo: "cargando" });
  // Una sola operación a la vez: mientras se prepara o se verifica no se
  // genera otro QR (eso borraría el factor que se está verificando).
  const ocupado = useRef(false);
  const montada = useRef(false);

  const aplicarEstado = useCallback((estado: Estado) => {
    if (estado.ok) {
      setFase(faseDe(estado.pantalla));
      return;
    }
    reportarFallo("cargar", estado.fallo);
    setFase({ tipo: "error", fallo: estado.fallo });
  }, []);

  useEffect(() => {
    let activa = true;
    montada.current = true;
    void cargarEstado(apiDeMfa()).then((estado) => {
      if (activa) aplicarEstado(estado);
    });
    return () => {
      activa = false;
      montada.current = false;
    };
  }, [aplicarEstado]);

  function recargar() {
    setFase({ tipo: "cargando" });
    void cargarEstado(apiDeMfa()).then(aplicarEstado);
  }

  async function preparar() {
    if (ocupado.current) return;
    ocupado.current = true;
    setFase({ tipo: "inscripcion", preparando: true, fallo: null });
    const resultado = await prepararInscripcion(apiDeMfa(), new Date());
    ocupado.current = false;
    switch (resultado.tipo) {
      case "lista":
        if (!resultado.qr) {
          reportarMensaje("Segundo factor: QR inutilizable", {
            level: "warning",
            tags: { pantalla: "segundo-factor", etapa: "preparar", motivo: "qr" },
          });
        }
        setFase({ tipo: "escanear", factorId: resultado.factorId, qr: resultado.qr, secreto: resultado.secreto, enlace: resultado.enlace });
        return;
      case "cambio":
        setFase(faseDe(resultado.pantalla));
        return;
      case "fallo":
        reportarFallo("preparar", resultado.fallo);
        setFase({ tipo: "inscripcion", preparando: false, fallo: resultado.fallo });
        return;
    }
  }

  function salirAlPanel() {
    setFase({ tipo: "saliendo" });
    salirA(destino);
  }

  /** null = verificado: la pantalla se va al panel. */
  async function verificar(factorId: string, codigo: string, enReto: boolean): Promise<Fallo | null> {
    ocupado.current = true;
    const resultado = await verificarCodigo(apiDeMfa(), factorId, codigo);
    if (resultado.ok) {
      salirAlPanel();
      return null;
    }
    ocupado.current = false;
    reportarFallo("verificar", resultado.fallo);
    // Tras un tope la verificación sigue viva: si acaba bien, el aviso de que
    // tardó demasiado ya no es cierto y la sesión sí puede ver el panel.
    void resultado.tarde?.then((verificada) => {
      if (verificada && montada.current) salirAlPanel();
    });
    // En el reto, un factor que ya no existe (lo quitaron mientras tanto)
    // significa que la cuenta cambió: se vuelve a leer qué toca.
    if (enReto && resultado.fallo.motivo === "factor_perdido") recargar();
    return resultado.fallo;
  }

  switch (fase.tipo) {
    case "cargando":
      return <Progreso texto="Comprobando tu verificación…" />;
    case "saliendo":
      return <Progreso texto="Listo. Volviendo al panel…" />;
    case "error":
      return (
        <section aria-label="No se pudo continuar" className="space-y-4">
          <AvisoDeFallo fallo={fase.fallo} />
          {fase.fallo.motivo === "sesion" ? null : (
            <Button type="button" variant="secondary" className="min-h-11" onClick={recargar}>
              Intentar de nuevo
            </Button>
          )}
        </section>
      );
    case "verificada":
      return (
        <section aria-labelledby="sf-verificada-titulo" className="space-y-4">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 h-6 w-6 shrink-0 text-emerald-trust" aria-hidden="true" />
            <div className="space-y-1">
              <h2 id="sf-verificada-titulo" className="font-heading text-lg font-semibold">
                Tu sesión ya está verificada
              </h2>
              <p className="text-sm text-muted-foreground">Ya puedes continuar en el panel.</p>
            </div>
          </div>
          <EnlaceAlPanel destino={destino} texto="Ir al panel" />
          <p className="text-sm text-muted-foreground">
            ¿Cambiaste de teléfono?{" "}
            <a href={rutaDelCodigo(RUTA_SEGUNDO_FACTOR)} className="inline-block py-2 font-semibold text-foreground underline underline-offset-4">
              Quita este segundo factor
            </a>{" "}
            y configura otro.
          </p>
        </section>
      );
    case "otro_factor":
      return (
        <section aria-labelledby="sf-otro-titulo" className="space-y-4">
          <h2 id="sf-otro-titulo" className="font-heading text-lg font-semibold">
            No podemos verificarte desde aquí
          </h2>
          <p className="text-sm text-muted-foreground">
            Tu cuenta tiene otro tipo de segundo factor que esta pantalla no maneja. Pide al equipo técnico que lo revise.
          </p>
          <EnlaceAlPanel destino={destino} texto="Volver al panel" />
        </section>
      );
    case "reto":
      return <Reto factores={fase.factores} onVerificar={(factorId, codigo) => verificar(factorId, codigo, true)} />;
    case "inscripcion":
      return (
        <section aria-labelledby="sf-inscripcion-titulo" className="space-y-4">
          <h2 id="sf-inscripcion-titulo" className="font-heading text-lg font-semibold">
            Configura tu app de autenticación
          </h2>
          <p className="text-sm text-muted-foreground">
            Necesitas una app de autenticación en tu teléfono, como Google Authenticator, Microsoft Authenticator o
            1Password. Se configura una sola vez.
          </p>
          <p className="text-sm text-muted-foreground">
            {OTRAS_SESIONES} Cada vez que inicies sesión, VICINO te pedirá el código. Tienes {MINUTOS_SIN_CODIGO} minutos
            para escribirlo; si no, esa sesión se cierra.
          </p>
          {fase.fallo ? <AvisoDeFallo fallo={fase.fallo} /> : null}
          <Button type="button" size="lg" className="min-h-12 w-full" loading={fase.preparando} onClick={() => void preparar()}>
            Configurar app de autenticación
          </Button>
        </section>
      );
    case "escanear": {
      const { factorId } = fase;
      return (
        <PasoEscanear
          // Un QR nuevo es un paso nuevo: sin key, React reusaría el campo con lo escrito para el anterior.
          key={factorId}
          qr={fase.qr}
          secreto={fase.secreto}
          enlace={fase.enlace}
          onVerificar={(codigo) => verificar(factorId, codigo, false)}
          onGenerarOtro={() => void preparar()}
        />
      );
    }
  }
}

/**
 * Enlace normal, no <Link>: navegación dura a propósito (ver salirA). Un
 * <Link> podría enseñar el panel cacheado con el aviso de aal1.
 */
function EnlaceAlPanel({ destino, texto }: { destino: string; texto: string }) {
  return (
    <a
      href={destino}
      className="inline-flex min-h-11 items-center justify-center rounded-xl bg-card-2 px-4 text-sm font-semibold text-fg shadow-[inset_0_0_0_1px_var(--border)]"
    >
      {texto}
    </a>
  );
}

function Progreso({ texto }: { texto: string }) {
  return (
    <p role="status" className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      {texto}
    </p>
  );
}

function Reto({
  factores,
  onVerificar,
}: {
  factores: FactorMfa[];
  onVerificar: (factorId: string, codigo: string) => Promise<Fallo | null>;
}) {
  return (
    <section aria-labelledby="sf-reto-titulo" className="space-y-5">
      <div className="space-y-1">
        <h2 id="sf-reto-titulo" className="font-heading text-lg font-semibold">
          Escribe el código de tu app
        </h2>
        <p className="text-sm text-muted-foreground">Abre tu app de autenticación y escribe el código que muestra para esta cuenta.</p>
        <p className="text-sm text-muted-foreground">{OTRAS_SESIONES}</p>
      </div>
      <CodigoDeFactor factores={factores} textoBoton="Verificar" onVerificar={onVerificar} />
      <p className="text-xs text-muted-foreground">
        ¿Perdiste acceso a tu app? Pide al equipo técnico que quite tu segundo factor para volver a configurarlo.
      </p>
    </section>
  );
}
