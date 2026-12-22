"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { CodigoInput } from "@/components/auth/codigo-input";
import { conTope } from "@/lib/auth/con-tope";
import {
  rutaParaTerminarBaja,
  type Credencial,
  type MetodosDeIdentidad,
  type ProveedorIdentidad,
} from "@/lib/auth/identidad-reciente";
import { signInWithApple, signInWithGoogle } from "@/lib/auth/native-oauth";
import { LARGO_CODIGO } from "@/lib/auth/otp-formato";

type Forma = "contrasena" | "codigo" | ProveedorIdentidad;

/** Lo que Auth hace esperar entre un correo y el siguiente. */
const ESPERA_REENVIO_S = 60;

const NOMBRE: Record<ProveedorIdentidad, string> = { google: "Google", apple: "Apple" };

const OPCION: Record<Forma, string> = {
  contrasena: "Usar mi contraseña",
  codigo: "Recibir un código por correo",
  google: "Volver a entrar con Google",
  apple: "Volver a entrar con Apple",
};

/**
 * Contraseña a quien tiene; codigo por correo a quien entra con Google o Apple.
 * Salvo con el correo oculto de Apple, al que el codigo puede no llegarle.
 */
function formasDisponibles({ contrasena, correo, correoOculto, proveedores }: MetodosDeIdentidad): Forma[] {
  const formas: Forma[] = [];
  if (contrasena) formas.push("contrasena");
  if (correo && !correoOculto) formas.push("codigo");
  formas.push(...proveedores);
  if (correo && correoOculto) formas.push("codigo");
  return formas;
}

interface ConfirmarIdentidadProps {
  userId: string;
  metodos: MetodosDeIdentidad;
  /** Pantalla a la que vuelve quien se identifica con Google o con Apple. */
  pantalla: string;
  /** Intenta la baja con esa credencial. Devuelve el error, o null si se borro. */
  onConfirmar: (credencial: Credencial) => Promise<string | null>;
  /** Se abrio Google o Apple. Al volver toca escribir ELIMINAR. */
  onSalir: () => void;
  onCancelar: () => void;
}

const BOTON = "inline-flex min-h-11 items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50";
const BOTON_NEUTRO = `${BOTON} bg-[color:var(--card-2)] text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]`;
const BOTON_PELIGRO = `${BOTON} bg-[color:var(--danger)] text-white transition-[filter] hover:brightness-95`;

/** Segundo paso de la baja: la sesion lleva rato abierta y hay que confirmar quien es. */
export function ConfirmarIdentidad({ userId, metodos, pantalla, onConfirmar, onSalir, onCancelar }: ConfirmarIdentidadProps) {
  const id = useId();
  const tituloRef = useRef<HTMLParagraphElement>(null);
  const formas = formasDisponibles(metodos);
  const [forma, setForma] = useState<Forma>(formas[0] ?? "contrasena");
  const [contrasena, setContrasena] = useState("");
  const [codigo, setCodigo] = useState("");
  const [enviado, setEnviado] = useState(false);
  const [segundos, setSegundos] = useState(0);
  const [ocupado, setOcupado] = useState<"borrando" | "enviando" | "saliendo" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // El paso aparece solo, tras contestar el servidor: sin mover el foco, un
  // lector de pantalla se queda en el boton que ya no existe.
  useEffect(() => tituloRef.current?.focus(), []);

  useEffect(() => {
    if (segundos <= 0) return;
    const reloj = setTimeout(() => setSegundos((s) => s - 1), 1000);
    return () => clearTimeout(reloj);
  }, [segundos]);

  function elegir(nueva: Forma): void {
    setForma(nueva);
    setError(null);
  }

  async function confirmar(evento: React.SyntheticEvent): Promise<void> {
    evento.preventDefault();
    if (ocupado) return;
    setOcupado("borrando");
    setError(null);
    const fallo = await onConfirmar(forma === "codigo" ? { codigo } : { contrasena });
    // Sin fallo la cuenta ya no existe y la pantalla se va: el boton sigue ocupado.
    if (fallo === null) return;
    setError(fallo);
    setCodigo("");
    setOcupado(null);
  }

  async function enviarCodigo(): Promise<void> {
    if (ocupado) return;
    setOcupado("enviando");
    setError(null);
    try {
      const respuesta = await conTope(fetch("/api/account/delete/codigo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      }));
      const datos = (await respuesta.json()) as { code?: string; error?: string; segundos?: number };
      // «espera»: hace menos de un minuto ya se le mando uno, y sirve.
      if (respuesta.ok || datos.code === "espera") {
        setEnviado(true);
        setCodigo("");
        setSegundos(datos.segundos ?? ESPERA_REENVIO_S);
      }
      if (!respuesta.ok) setError(datos.error ?? "No pudimos enviarte el código.");
    } catch {
      setError("No pudimos conectar. Revisa tu conexión e inténtalo de nuevo.");
    } finally {
      setOcupado(null);
    }
  }

  async function volverAEntrar(proveedor: ProveedorIdentidad): Promise<void> {
    if (ocupado) return;
    setOcupado("saliendo");
    setError(null);
    const regreso = rutaParaTerminarBaja(userId, pantalla);
    const resultado = proveedor === "google"
      ? await signInWithGoogle(regreso, { elegirCuenta: true })
      : await signInWithApple(regreso);
    if (resultado.error) {
      setError(resultado.error);
      setOcupado(null);
      return;
    }
    // En la app se abre encima y esta pantalla sigue montada debajo: entre o
    // cierre sin entrar, la persona vuelve aqui y tiene que poder seguir.
    onSalir();
  }

  const listo = forma === "codigo" ? codigo.length === LARGO_CODIGO : contrasena.length > 0;
  const borrar = (
    <button type="submit" disabled={ocupado !== null || !listo} className={`${BOTON_PELIGRO} w-full`}>
      {ocupado === "borrando" ? "Eliminando..." : "Eliminar mi cuenta"}
    </button>
  );

  return (
    <form onSubmit={(evento) => void confirmar(evento)} className="space-y-4">
      <div className="space-y-1">
        <p ref={tituloRef} tabIndex={-1} className="text-sm font-semibold text-[color:var(--fg)] outline-none">
          Confirma que eres tú
        </p>
        <p className="text-xs text-[color:var(--fg-muted)]">
          Llevas un rato con la sesión abierta. Para borrar esta cuenta necesitamos saber que eres tú.
        </p>
        {metodos.correo && (
          <p className="break-all text-xs font-medium text-[color:var(--fg)]">{metodos.correo}</p>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm font-medium text-[color:var(--danger)]">
          {error}
        </p>
      )}

      {forma === "contrasena" && (
        <div className="space-y-3">
          {/* Para que el gestor de contraseñas ofrezca la de ESTA cuenta. */}
          <input type="email" autoComplete="username" value={metodos.correo ?? ""} readOnly hidden />
          <label htmlFor={`${id}-contrasena`} className="block text-xs font-medium text-[color:var(--fg)]">
            Tu contraseña
          </label>
          <input
            id={`${id}-contrasena`}
            type="password"
            autoComplete="current-password"
            value={contrasena}
            onChange={(evento) => setContrasena(evento.target.value)}
            disabled={ocupado !== null}
            aria-invalid={error !== null}
            className="w-full rounded-lg bg-[color:var(--card-2)] px-3 py-2 text-base text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] focus:outline-none focus:shadow-[inset_0_0_0_1px_rgba(255,59,48,0.45)] disabled:opacity-50"
          />
          {borrar}
        </div>
      )}

      {forma === "codigo" && !enviado && (
        <button type="button" onClick={() => void enviarCodigo()} disabled={ocupado !== null} className={`${BOTON_NEUTRO} w-full`}>
          {ocupado === "enviando" ? "Enviando..." : "Enviarme un código"}
        </button>
      )}

      {forma === "codigo" && enviado && (
        <div className="space-y-3">
          <p role="status" className="text-xs text-[color:var(--fg-muted)]">
            Escribe el código de {LARGO_CODIGO} dígitos que te enviamos. Vence en 10 minutos.
          </p>
          <CodigoInput
            valor={codigo}
            onChange={(valor) => { setCodigo(valor); setError(null); }}
            // Nada se borra solo: completar el codigo no lo envia.
            onCompleto={() => undefined}
            deshabilitado={ocupado !== null}
            error={error !== null}
            etiqueta={`Código de ${LARGO_CODIGO} dígitos para eliminar tu cuenta`}
          />
          {borrar}
          <p className="text-center text-xs text-[color:var(--fg-muted)]">
            {segundos > 0 ? (
              <>¿No llegó? Revisa tu correo no deseado. Puedes pedir otro en {segundos} s.</>
            ) : (
              <button type="button" onClick={() => void enviarCodigo()} disabled={ocupado !== null} className="min-h-11 font-semibold text-[color:var(--fg)] underline disabled:opacity-50">
                {ocupado === "enviando" ? "Enviando..." : "Enviar otro código"}
              </button>
            )}
          </p>
        </div>
      )}

      {(forma === "google" || forma === "apple") && (
        <div className="space-y-3">
          <p className="text-xs text-[color:var(--fg-muted)]">
            Entra otra vez con {NOMBRE[forma]}. Al volver, escribe ELIMINAR para terminar.
          </p>
          <button type="button" onClick={() => void volverAEntrar(forma)} disabled={ocupado !== null} className={`${BOTON_NEUTRO} w-full`}>
            {ocupado === "saliendo" ? "Abriendo..." : `Continuar con ${NOMBRE[forma]}`}
          </button>
        </div>
      )}

      <button type="button" onClick={onCancelar} disabled={ocupado !== null} className={`${BOTON_NEUTRO} w-full`}>
        Cancelar
      </button>

      <div className="space-y-1 pt-3 text-xs text-[color:var(--fg-muted)] shadow-[inset_0_1px_0_0_var(--border)]">
        {formas.filter((otra) => otra !== forma).map((otra) => (
          <button
            key={otra}
            type="button"
            onClick={() => elegir(otra)}
            disabled={ocupado !== null}
            className="block min-h-11 w-full text-left font-semibold text-[color:var(--fg)] underline disabled:opacity-50"
          >
            {OPCION[otra]}
          </button>
        ))}
        <p>
          ¿No puedes confirmar?{" "}
          <Link href="/eliminar-cuenta#por-correo" className="font-semibold text-[color:var(--fg)] underline">
            Pide la baja por correo
          </Link>
          .
        </p>
      </div>
    </form>
  );
}
