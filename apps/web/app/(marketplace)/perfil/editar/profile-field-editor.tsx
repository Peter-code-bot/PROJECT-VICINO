"use client";

import { editUsernameSchema, usernameCharacterError } from "@vicino/shared";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { CampoWhatsApp } from "@/components/profile/campo-whatsapp";
import { usernameLookupSchema } from "@/lib/onboarding/username-suggestions";
import { fieldInfo, type TextEditField } from "./profile-edit-fields";

const lookupMessages = {
  available: "Este ID está disponible.",
  taken: "Este ID ya está en uso. Elige otro.",
  reserved: "Este ID está reservado. Elige otro.",
  invalid: "Revisa el formato del ID.",
  empty: "Escribe un ID.",
};

function useUsernameAvailability(value: string, enabled: boolean) {
  const [feedback, setFeedback] = useState<{ value: string; message: string; invalid?: boolean } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const timeout = window.setTimeout(() => controller.abort("timeout"), 8_000);
      try {
        const response = await fetch("/api/onboarding/usuario", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: value }),
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("username lookup failed");
        const parsed = usernameLookupSchema.safeParse(await response.json());
        if (!parsed.success || parsed.data.username !== value) throw new Error("username lookup mismatch");
        if (!controller.signal.aborted) {
          const status = parsed.data.status;
          setFeedback({ value, message: lookupMessages[status], invalid: status !== "available" });
        }
      } catch {
        if (!controller.signal.aborted || controller.signal.reason === "timeout") {
          setFeedback({ value, message: "Disponibilidad sin confirmar. Puedes intentar guardar." });
        }
      } finally {
        window.clearTimeout(timeout);
      }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, value]);

  if (!enabled) return null;
  return feedback?.value === value ? feedback : { value, message: "Comprobando disponibilidad…" };
}

export function ProfileFieldEditor({ field, value, saved, pending, error, onChange, onSubmit }: {
  field: TextEditField;
  value: string;
  saved: string;
  pending: boolean;
  error?: string;
  onChange: (value: string, validationError?: string) => void;
  onSubmit: () => void;
}) {
  const info = fieldInfo[field];
  const isUsername = field === "username";
  const format = isUsername && value !== saved ? editUsernameSchema.safeParse(value) : null;
  const formatError = format && !format.success ? format.error.issues[0]?.message : undefined;
  const availability = useUsernameAvailability(value, format?.success === true);
  const [notice, setNotice] = useState("");
  const [whatsappKey, setWhatsappKey] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const input = formRef.current?.querySelector<HTMLElement>("textarea, input:not([type=hidden])");
    if (!pending) input?.focus({ preventScroll: true });
  }, [field, error, pending]);

  function change(next: string, pasted = false) {
    if (!isUsername) {
      onChange(next);
      return;
    }
    const normalized = next.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
    const characterError = usernameCharacterError(normalized);
    if (characterError && !pasted && !usernameCharacterError(value)) {
      setNotice(characterError);
      return;
    }
    setNotice(normalized === next ? "" : "Convertimos las mayúsculas a minúsculas.");
    onChange(normalized);
  }

  function paste(event: ClipboardEvent<HTMLInputElement>) {
    if (!isUsername) return;
    event.preventDefault();
    const { selectionStart, selectionEnd } = event.currentTarget;
    const next = value.slice(0, selectionStart ?? value.length)
      + event.clipboardData.getData("text") + value.slice(selectionEnd ?? value.length);
    change(next, true);
  }

  function clear() {
    setNotice("");
    onChange("");
    setWhatsappKey((key) => key + 1);
    formRef.current?.querySelector<HTMLElement>("textarea, input:not([type=hidden])")?.focus();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!formatError && !availability?.invalid && value !== saved) onSubmit();
  }

  const inputClass = "campo-sin-anillo min-w-0 flex-1 bg-transparent py-2 text-base text-foreground placeholder:text-muted-foreground";
  const visibleError = error || formatError;
  const description = ["edit-field-help", "edit-field-feedback"].join(" ");

  return (
    <form id="perfil-campo-form" ref={formRef} onSubmit={submit} onReset={(event) => event.preventDefault()} noValidate className="space-y-3">
      <fieldset disabled={pending} className="min-w-0">
        <div className="space-y-1.5">
          <label htmlFor={field === "whatsapp_numero" ? "whatsapp_nacional" : field} className="block text-sm font-medium text-foreground">
            {info.label}
          </label>
          <div className={field === "whatsapp_numero"
            ? "flex min-h-11 items-center gap-2"
            : "editar-perfil-campo flex min-h-11 items-center gap-2 rounded-xl border border-[color:var(--editar-perfil-borde-campo)] bg-bg-elev-1 px-3"}>
            {isUsername && <span aria-hidden="true" className="text-muted-foreground">@</span>}
            {field === "whatsapp_numero" ? (
              <div className="min-w-0 flex-1 py-2">
                <CampoWhatsApp key={whatsappKey} inicial={value} guardado={saved} activo={!pending} descritoPor={description}
                  invalido={Boolean(visibleError)} onDraftChange={onChange} />
              </div>
            ) : info.multiline ? (
              <textarea id={field} value={value} rows={4} maxLength={info.max} placeholder={info.placeholder}
                aria-invalid={Boolean(visibleError)} aria-describedby={description}
                onChange={(event) => change(event.target.value)} className={inputClass} />
            ) : (
              <input id={field} value={value} placeholder={info.placeholder}
                maxLength={isUsername ? undefined : info.max ?? 600} inputMode={info.contact ? "url" : "text"}
                autoComplete={isUsername ? "username" : undefined}
                autoCapitalize={isUsername || info.contact ? "none" : undefined}
                autoCorrect={isUsername || info.contact ? "off" : undefined}
                spellCheck={isUsername || info.contact ? false : undefined}
                aria-invalid={Boolean(visibleError || availability?.invalid)} aria-describedby={description}
                onChange={(event) => change(event.target.value)} onPaste={paste} className={inputClass} />
            )}
            <button type="button" onClick={clear} disabled={!value} aria-label={`Limpiar ${info.label.toLowerCase()}`}
              className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted disabled:opacity-30">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </fieldset>
      <div id="edit-field-help" className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {info.help && <p>{info.help}</p>}
        {info.max && <p className="ml-auto tabular-nums">{value.length}/{info.max}</p>}
      </div>
      <div id="edit-field-feedback" className="space-y-1 text-sm">
        {notice && <p role="status" className="text-muted-foreground">{notice}</p>}
        {visibleError ? <p role="alert" className="font-medium text-[color:var(--editar-perfil-error)]">{visibleError}</p>
          : availability && <p role="status" className={availability.invalid ? "font-medium text-[color:var(--editar-perfil-error)]" : "text-muted-foreground"}>{availability.message}</p>}
      </div>
    </form>
  );
}
