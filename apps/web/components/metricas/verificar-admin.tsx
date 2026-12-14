"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { createClient } from "@/lib/supabase/client";

type Factor = { id: string; nuevo?: { qr: string; clave: string } };
const boton = "min-h-11 rounded-xl bg-fg px-3 text-sm font-semibold text-background disabled:opacity-50";

export function VerificarAdmin() {
  const router = useRouter();
  const [factor, setFactor] = useState<Factor | null>(null);
  const [configurar, setConfigurar] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");

  async function iniciar() {
    setOcupado(true);
    setError("");
    try {
      const { data, error } = await createClient().auth.mfa.listFactors();
      if (error) throw error;
      const existente = data.totp.find(item => item.status === "verified");
      if (existente) setFactor({ id: existente.id });
      else setConfigurar(true);
    } catch {
      setError("No pudimos consultar tus métodos de verificación.");
    } finally {
      setOcupado(false);
    }
  }

  async function vincular() {
    setOcupado(true);
    setError("");
    try {
      const { data, error } = await createClient().auth.mfa.enroll({ factorType: "totp", issuer: "VICINO" });
      if (error) throw error;
      setFactor({ id: data.id, nuevo: { qr: data.totp.qr_code, clave: data.totp.secret } });
    } catch {
      setError("No pudimos iniciar la configuración del autenticador.");
    } finally {
      setOcupado(false);
    }
  }

  async function verificar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!factor || ocupado || !/^\d{6}$/.test(codigo)) return;
    setOcupado(true);
    setError("");
    try {
      const { error } = await createClient().auth.mfa.challengeAndVerify({ factorId: factor.id, code: codigo });
      if (error) throw error;
      setFactor(null);
      setConfigurar(false);
      router.refresh();
    } catch {
      setError("No se pudo verificar el código. Introduce el código actual de tu autenticador.");
    } finally {
      setCodigo("");
      setOcupado(false);
    }
  }

  return (
    <div className="space-y-2 rounded-xl bg-muted p-3 text-sm">
      {!factor ? (
        <button type="button" onClick={configurar ? vincular : iniciar} disabled={ocupado} className={boton}>
          {configurar ? "Configurar autenticador" : "Verificar sesión"}
        </button>
      ) : (
        <form onSubmit={verificar} className="space-y-2">
          {factor.nuevo && (
            <div className="space-y-2">
              <p>Escanea el código QR en tu aplicación de autenticación.</p>
              <Image src={factor.nuevo.qr} alt="Código QR para vincular tu autenticador" width={176} height={176} unoptimized className="rounded-lg bg-white p-2" />
              <details>
                <summary className="min-h-11 cursor-pointer py-3 font-medium">Configurar en este teléfono</summary>
                <p>En tu autenticador, agrega una cuenta con esta clave.</p>
                <code className="mt-1 block select-all break-all rounded-lg bg-card p-2">{factor.nuevo.clave}</code>
              </details>
            </div>
          )}
          <label className="grid max-w-64 gap-1">
            Código de seis dígitos
            <input
              type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required
              className="min-h-11 rounded-xl border border-border bg-card px-2 text-base tabular-nums"
              value={codigo} onChange={(event) => setCodigo(event.target.value.replace(/\D/g, ""))}
            />
          </label>
          <button type="submit" className={boton} disabled={ocupado || codigo.length !== 6}>Confirmar código</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
