"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { requestPasswordReset } from "../actions";
import { conTope, esTope } from "@/lib/auth/con-tope";
import { useSearchParams } from "next/navigation";
import { guardarCorreoAuth, useCorreoAuth, hrefAuth } from "@/lib/auth/contexto-temporal";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { ENLACE_VENCIDO } from "@/lib/auth/mensaje-error-login";
import { createClient } from "@/lib/supabase/client";
import { Suspense } from "react";

function ForgotPasswordForm() {
  const [correoDeSesion, setCorreoDeSesion] = useState("");
  const [email, setEmail] = useCorreoAuth(correoDeSesion);
  const searchParams = useSearchParams();
  const destino = destinoAutenticadoSeguro(searchParams.get("next"));
  const enlaceVencido = searchParams.get("error") === ENLACE_VENCIDO;
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const submittingRef = useRef(false);

  // Quien llega de un enlace vencido con la sesion abierta no tiene que escribir
  // su correo: se propone el de su cuenta y se puede cambiar.
  useEffect(() => {
    if (!enlaceVencido) return;
    let vigente = true;
    createClient().auth.getSession().then(({ data }) => {
      if (vigente) setCorreoDeSesion(data.session?.user.email ?? "");
    }).catch(() => { /* Sin propuesta: lo escribe. */ });
    return () => { vigente = false; };
  }, [enlaceVencido]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setError("");
    setSent(false);
    setLoading(true);
    // El aviso ya cumplio. En la app la pantalla sigue montada: si el motivo se
    // quedara en la direccion, el siguiente enlace vencido no la cambiaria y la
    // persona no se enteraria.
    if (enlaceVencido) window.history.replaceState(null, "", hrefAuth("/forgot-password", destino));
    try {
    // /auth/callback is the CLIENT loader page (no code exchange happens
    // there; web hits this path only as an APK-shared legacy and gets a
    // safety-net redirect to /). /auth/callback-server is the server
    // route.ts handler that calls exchangeCodeForSession + redirects via
    // 303 + Cache-Control: private, no-store. Password recovery MUST
    // land on the server handler so the recovery code is exchanged for
    // a session; otherwise the user is redirected to / unauthenticated
    // and the editar-password flow never gets a usable session.
    const next = `/reset-password?next=${encodeURIComponent(destino)}`;
    const sitio = process.env.NEXT_PUBLIC_SITE_URL ?? window.location.origin;
    const redirectTo = `${sitio}/auth/callback-server?next=${encodeURIComponent(next)}`;
    const result = await conTope(requestPasswordReset(email, redirectTo));

    if (result.error) {
      setError(result.error);
      return;
    }

    // Si el enlace nuevo tambien vence, en la app ya no hay que escribirlo.
    guardarCorreoAuth(email);
    setSent(true);
    } catch (err) {
      setError(esTope(err)
        ? "Tardó demasiado. El correo podría estar en camino; revisa tu bandeja antes de pedir otro enlace."
        : "No pudimos conectar. Revisa tu conexión e intenta de nuevo.");
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center space-y-2">
          <h1 className="text-3xl font-bold">VICINO</h1>
          <p className="text-muted-foreground">Recuperar contraseña</p>
        </div>

        {sent && !enlaceVencido ? (
          <div className="space-y-4 text-center">
            <p className="text-sm">
              Si este correo puede recibir recuperación, encontrarás un enlace en <strong>{email}</strong>.
              Revisa tu bandeja de entrada. Si pediste varios, solo sirve el más reciente.
            </p>
            <Link href={hrefAuth("/login", destino)} className="text-sm text-brand-texto hover:underline">
              Volver a iniciar sesión
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {enlaceVencido && (
              <p role="status" className="rounded-md bg-[color:var(--brand-tint)] p-3 text-sm text-foreground shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]">
                Ese enlace venció o ya se usó. Si pediste varios, solo sirve el del correo más reciente. Si era ese, {correoDeSesion
                  ? "pide otro aquí mismo; si era de otra cuenta, cambia antes el correo."
                  : "pide otro y te llegará a tu correo."}
              </p>
            )}
            {error && (
              <div className="rounded-md bg-[rgba(255,59,48,0.08)] p-3 text-sm text-[color:var(--danger)] shadow-[inset_0_0_0_1px_rgba(255,59,48,0.25)]">
                {error}
              </div>
            )}

            <div className="space-y-2">
              <label htmlFor="email" className="text-sm font-medium">
                Email
              </label>
              <input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="tu@email.com"
                className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {loading ? "Enviando..." : "Enviar enlace de recuperación"}
            </button>

            <p className="text-center text-sm text-muted-foreground">
              <Link href={hrefAuth("/login", destino)} className="text-brand-texto hover:underline">
                Volver a iniciar sesión
              </Link>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}

export default function ForgotPasswordPage() {
  return <Suspense fallback={<p role="status">Cargando recuperación…</p>}><ForgotPasswordForm /></Suspense>;
}
