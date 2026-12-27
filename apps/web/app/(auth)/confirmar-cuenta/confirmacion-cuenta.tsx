"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { confirmarDocumentosCuenta } from "@/app/actions/legal";
import { conTope } from "@/lib/auth/con-tope";
import { rutaDelTexto } from "@/lib/legal/documentos";
import { sinLanzar } from "@/lib/sin-lanzar";
import { EnlaceExterno } from "@/components/comunidades/enlace-externo";
import { BotonActualizar } from "@/components/shared/boton-actualizar";

/**
 * `enPantalla`: se confirma encima de otra pantalla y no se sale de ella. Por eso los textos
 * se abren aparte también en la app de Android, que un enlace a VICINO lo abre en su lugar.
 * Y el foco va a la primera casilla: si cambian las versiones, se quita la que lo tenía.
 */
export function ConfirmacionCuenta({ userId, destino, terminosVersion, avisoVersion, enPantalla }: {
  userId: string; destino: string; terminosVersion: string; avisoVersion: string;
  enPantalla?: { confirmar: typeof confirmarDocumentosCuenta; alConfirmar: () => void };
}) {
  const router = useRouter();
  const [terminos, setTerminos] = useState(false);
  const [aviso, setAviso] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  return <form className="space-y-5" onSubmit={async event => {
    event.preventDefault();
    if (submitting.current || !terminos || !aviso) return;
    submitting.current = true; setBusy(true); setError("");
    try {
      const result = await sinLanzar(
        conTope((enPantalla?.confirmar ?? confirmarDocumentosCuenta)({ expectedUserId: userId, terminosVersion, avisoVersion, aceptaTerminos: true, acusaAviso: true })),
        "No pudimos comprobar si se guardó. Puedes reintentar: tu confirmación no se duplicará.",
      );
      if ("error" in result) { setError(result.error ?? "No pudimos guardar la confirmación."); return; }
      if (enPantalla) { enPantalla.alConfirmar(); return; }
      router.replace(destino); router.refresh();
    } finally { submitting.current = false; setBusy(false); }
  }}>
    <fieldset disabled={busy} className="space-y-4">
      <label className="flex min-h-12 items-start gap-3 rounded-xl border border-border p-4">
        <input type="checkbox" autoFocus={enPantalla !== undefined} checked={terminos} onChange={event => setTerminos(event.target.checked)} className="mt-1 h-5 w-5 shrink-0 accent-brand" />
        <span>Acepto los <EnlaceExterno href={rutaDelTexto("terminos", terminosVersion)} className="underline">Términos y Condiciones</EnlaceExterno><span className="block text-sm text-fg-muted">Versión {terminosVersion}</span></span>
      </label>
      <label className="flex min-h-12 items-start gap-3 rounded-xl border border-border p-4">
        <input type="checkbox" checked={aviso} onChange={event => setAviso(event.target.checked)} className="mt-1 h-5 w-5 shrink-0 accent-brand" />
        <span>He leído el <EnlaceExterno href={rutaDelTexto("aviso", avisoVersion)} className="underline">Aviso de Privacidad</EnlaceExterno><span className="block text-sm text-fg-muted">Versión {avisoVersion}</span></span>
      </label>
    </fieldset>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <BotonActualizar mensaje={error} />
    <button type="submit" disabled={busy || !terminos || !aviso} className="min-h-12 w-full rounded-xl bg-brand px-5 py-3 font-semibold text-primary-foreground disabled:opacity-50">{busy ? "Guardando…" : "Aceptar y continuar"}</button>
  </form>;
}
