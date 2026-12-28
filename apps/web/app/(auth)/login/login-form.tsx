"use client";

import { useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { signInWithPassword } from "../actions";
import { anotarLlegada } from "@/lib/auth/llegada";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { useEntrarConProveedor, type ProveedorDeEntrada } from "@/hooks/use-entrar-con-proveedor";
import { hapticLight } from "@/lib/haptics";
import { conTope, esTope } from "@/lib/auth/con-tope";
import { ArrowRight, Loader2 } from "lucide-react";
import { guardarCorreoAuth, useCorreoAuth, limpiarCorreoAuth, hrefAuth } from "@/lib/auth/contexto-temporal";
import { reenviarCodigo } from "../actions";
import { VerificarCodigo } from "../register/verificar-codigo";
import { guardarPendiente, borrarPendiente } from "@/lib/auth/verificacion-pendiente";
import { AvisoNavegadorDeOtraApp } from "@/components/auth/aviso-navegador-de-otra-app";
import { LegalFooter } from "@/components/auth/legal-footer";
import { PARAM_AGREGANDO, hrefAgregarCuenta } from "@/lib/cuentas/agregando-cuenta";
import { AvisoAgregandoCuenta } from "@/components/cuentas/aviso-agregando-cuenta";
import { traerALaVista } from "@/lib/traer-a-la-vista";
import { ContinuarComo } from "@/components/cuentas/continuar-como";
import { mensajeErrorDeLogin } from "@/lib/auth/mensaje-error-login";
import { rutaDelCodigo } from "@/lib/auth/segundo-factor-al-entrar";

export function LoginForm() {
  const [email, setEmail] = useCorreoAuth();
  const [sinConfirmar, setSinConfirmar] = useState(false);
  const [verificar, setVerificar] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const submittingRef = useRef(false);
  // Una entrada a la vez: con dos, la cookie se queda con la última en contestar y la pantalla puede enseñar la otra.
  const [entrandoGuardada, setEntrandoGuardada] = useState<string | null>(null);
  const ocupado = loading || entrandoGuardada !== null;
  const router = useRouter();
  const searchParams = useSearchParams();
  const destino = searchParams.get("next");
  const errorMostrado = error || mensajeErrorDeLogin(searchParams.get("error"));
  const proveedor = useEntrarConProveedor(destino, setError);
  // Agregando OTRA cuenta (lib/cuentas/agregando-cuenta.ts): hay sesion, se
  // pinta el aviso y el salto a registro conserva la intencion.
  const agregando = searchParams.get(PARAM_AGREGANDO) === "1";
  const hrefRegistro = agregando
    ? hrefAgregarCuenta("/register")
    : destino
      ? `/register?next=${encodeURIComponent(destinoAutenticadoSeguro(destino))}`
      : "/register";

  // Se quita de la dirección y no con un estado: en la app esta pantalla sigue montada
  // mientras la persona está con Google o Apple, y puede regresar con el mismo motivo.
  function descartarErrorDeUrl() {
    if (!searchParams.has("error")) return;
    const resto = new URLSearchParams(searchParams);
    resto.delete("error");
    const consulta = resto.toString();
    window.history.replaceState(null, "", consulta ? `/login?${consulta}` : "/login");
  }

  function cambiarCorreo(correo: string) {
    setEmail(correo);
    setSinConfirmar(false);
    descartarErrorDeUrl();
  }

  function mostrarError(mensaje: string) {
    setError(mensaje);
    descartarErrorDeUrl();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current || entrandoGuardada !== null) return;
    submittingRef.current = true;
    mostrarError("");
    setSinConfirmar(false);
    setLoading(true);
    try {
      const result = await conTope(signInWithPassword(email, password));
      if (result.error) {
        const msg = result.error.toLowerCase();
        if (msg.includes("invalid login credentials")) {
          setError("Email o contraseña incorrectos");
        } else if (result.requiereConfirmacion || msg.includes("email not confirmed")) {
          setSinConfirmar(true);
          setError("Te falta confirmar tu correo. Puedes pedir un código para continuar.");
        } else if (result.error.startsWith("Demasiados intentos")) {
          // Trae los minutos que faltan.
          setError(result.error);
        } else if (msg.includes("too many requests") || msg.includes("demasiadas")) {
          setError("Demasiados intentos. Espera un momento e intenta de nuevo.");
        } else {
          setError("Error al iniciar sesión. Intenta de nuevo.");
        }
        return;
      }
      limpiarCorreoAuth();
      borrarPendiente();
      // Reemplaza: si esta página queda en el historial, «atrás» cae en ella y vuelve a mandar al mismo sitio.
      anotarLlegada(destino);
      const siguiente = destinoAutenticadoSeguro(destino);
      router.replace(result.faltaCodigo ? rutaDelCodigo(siguiente) : siguiente);
      router.refresh();
    } catch (err) {
      setError(esTope(err)
        ? "Tardó demasiado. Comprueba si ya iniciaste sesión antes de volver a intentarlo."
        : "No pudimos conectar. Revisa tu conexión e intenta de nuevo.");
      if (esTope(err)) router.refresh();
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  }

  function entrarCon(cual: ProveedorDeEntrada) {
    void hapticLight();
    mostrarError("");
    return proveedor.entrar(cual);
  }

  async function confirmarCorreo() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    descartarErrorDeUrl();
    setLoading(true);
    try {
      const result = await conTope(reenviarCodigo(email));
      if (!result.ok && result.motivo !== "espera") { setError(result.mensaje); return; }
      guardarCorreoAuth(email);
      guardarPendiente(email);
      setPassword("");
      setVerificar(true);
    } catch { setError("No pudimos conectar. Intenta de nuevo."); }
    finally { submittingRef.current = false; setLoading(false); }
  }

  if (verificar) return <VerificarCodigo email={email} destino={destino} onCambiarCorreo={() => { borrarPendiente(); setVerificar(false); setSinConfirmar(false); setError(""); }} onVerificado={() => { borrarPendiente(); limpiarCorreoAuth(); }} />;

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <AvisoNavegadorDeOtraApp />

      {agregando ? <AvisoAgregandoCuenta /> : (
        <ContinuarComo destino={destino} entrando={entrandoGuardada} setEntrando={setEntrandoGuardada}
          bloqueado={loading || proveedor.ocupado} setError={mostrarError} setEmail={cambiarCorreo} />
      )}
      {/* Otro motivo, otro recuadro: al tocar, el que vino en la dirección sigue puesto un momento y React solo le cambiaría el texto. */}
      {errorMostrado && (
        <div key={errorMostrado} ref={traerALaVista} role="alert" className="rounded-xl bg-[rgba(255,59,48,0.08)] p-3 text-sm text-[color:var(--danger)] shadow-[inset_0_0_0_1px_rgba(255,59,48,0.25)]">
          {errorMostrado}
        </div>
      )}
      {sinConfirmar && <button type="button" disabled={ocupado} onClick={() => void confirmarCorreo()} className="min-h-12 w-full rounded-xl border border-primary px-4 py-3 text-sm font-semibold text-brand-texto">Enviar código de confirmación</button>}

      <div className="space-y-2">
        <label htmlFor="email" className="text-sm font-medium text-foreground/80">
          Email
        </label>
        <input
          id="email"
          type="email"
          value={email}
          onChange={(e) => cambiarCorreo(e.target.value)}
          required
          placeholder="tu@email.com"
          className="w-full rounded-xl border border-border/50 bg-auth-input text-auth-text px-4 py-3 text-sm outline-none transition-all focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label htmlFor="password" className="text-sm font-medium text-foreground/80">
            Contraseña
          </label>
          <Link
            href={hrefAuth("/forgot-password", destino)}
            onClick={() => guardarCorreoAuth(email)}
            className="text-xs font-medium text-brand-texto hover:underline transition-colors"
          >
            ¿Olvidaste?
          </Link>
        </div>
        <input
          id="password"
          type="password"
          value={password}
          onChange={(e) => { setPassword(e.target.value); descartarErrorDeUrl(); }}
          required
          placeholder="••••••••"
          className="w-full rounded-xl border border-border/50 bg-auth-input text-auth-text px-4 py-3 text-sm outline-none transition-all focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
        />
      </div>

      <button
        type="submit"
        disabled={ocupado}
        className="group relative flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-all duration-200 hover:bg-primary/90 hover:shadow-md active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none mt-2"
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <>
            Iniciar sesión
            <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
          </>
        )}
      </button>

      <div className="relative py-2">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t border-border/50" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-auth-card px-3 text-muted-foreground font-medium tracking-wider">o continuar con</span>
        </div>
      </div>

      <button
        type="button"
        onClick={() => entrarCon("google")}
        disabled={proveedor.ocupado || entrandoGuardada !== null}
        className="flex w-full items-center justify-center gap-3 rounded-xl border border-border/50 bg-white text-black px-4 py-3 text-sm font-medium transition-colors hover:bg-gray-50 disabled:opacity-50"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
          <path d="M12.0003 4.75C13.7703 4.75 15.3553 5.36002 16.6053 6.54998L20.0303 3.125C17.9502 1.19 15.2353 0 12.0003 0C7.31028 0 3.25527 2.69 1.28027 6.60998L5.27028 9.70498C6.21525 6.86002 8.87028 4.75 12.0003 4.75Z" fill="#EA4335" />
          <path d="M23.49 12.275C23.49 11.49 23.415 10.73 23.3 10H12V14.51H18.47C18.18 15.99 17.34 17.25 16.08 18.1L19.945 21.1C22.2 19.01 23.49 15.92 23.49 12.275Z" fill="#4285F4" />
          <path d="M5.26498 14.2949C5.02498 13.5699 4.88501 12.7999 4.88501 11.9999C4.88501 11.1999 5.01998 10.4299 5.26498 9.7049L1.275 6.60986C0.46 8.22986 0 10.0599 0 11.9999C0 13.9399 0.46 15.7699 1.28 17.3899L5.26498 14.2949Z" fill="#FBBC05" />
          <path d="M12.0004 24.0001C15.2404 24.0001 17.9654 22.935 19.9454 21.095L16.0804 18.095C15.0054 18.82 13.6204 19.245 12.0004 19.245C8.8704 19.245 6.21537 17.135 5.26538 14.29L1.27539 17.385C3.25539 21.31 7.3104 24.0001 12.0004 24.0001Z" fill="#34A853" />
        </svg>
        Google
      </button>

      <button
        type="button"
        onClick={() => entrarCon("apple")}
        disabled={proveedor.ocupado || entrandoGuardada !== null}
        aria-label="Continuar con Apple"
        className="flex w-full items-center justify-center gap-3 rounded-xl bg-black text-white dark:bg-white dark:text-black px-4 py-3 text-sm font-medium transition-colors hover:bg-black/90 dark:hover:bg-white/90 disabled:opacity-50"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true" fill="currentColor">
          <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
        </svg>
        Continuar con Apple
      </button>

      <LegalFooter />

      <p className="text-center text-sm text-muted-foreground pt-2">
        ¿No tienes cuenta?{" "}
        {/* Conserva el destino al saltar a registro. */}
        <Link href={hrefRegistro} className="font-semibold text-brand-texto hover:underline">
          Regístrate gratis
        </Link>
      </p>
    </form>
  );
}
