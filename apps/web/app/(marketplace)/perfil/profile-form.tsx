"use client";

import { publicProfileName, unificarSaltosDeLinea } from "@vicino/shared";
import { Switch } from "glisse";
import { ChevronRight, Link2, ShieldAlert, ShieldCheck, Store, User, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { inicialDeNombre } from "@/lib/perfil/inicial-de-nombre";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { irAEntrar, seCerroLaSesion } from "@/lib/auth/sesion-cerrada";
import { SIN_SESION, SIN_SESION_Y_LO_ESCRITO } from "@/lib/perfil/sin-sesion";
import { AvatarInlineUpload } from "@/components/profile/avatar-inline-upload";
import { MetodosPagoSelector } from "@/components/profile/metodos-pago-selector";
import { ConfirmacionCuenta } from "@/components/cuentas/confirmacion-cuenta";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import { useCerrarConEscape } from "@/hooks/use-cerrar-con-escape";
import { useSalirSinGuardar } from "@/hooks/use-salir-sin-guardar";
import { AL_REGRESAR } from "@/lib/navigation/al-regresar";
import { invalidateSessionData } from "@/lib/session-events";
import { saveProfileEdits } from "./editar/actions";
import { fieldInfo, fieldLabels, sectionKeys, sections, type EditSection, type TextEditField } from "./editar/profile-edit-fields";
import { ProfileFieldEditor } from "./editar/profile-field-editor";
import { contactFields, sellerFields, type EditErrors, type EditField, type EditValues } from "./editar/profile-edits";

export type ProfileForEdit = EditValues & {
  nombre: string;
  email: string;
  es_vendedor: boolean;
  is_verified?: boolean | null;
};

const sinSuscripcion = () => () => {};
const editorPath = "/perfil/editar";
const sectionIcons = { "datos-personales": User, negocio: Store, contacto: Link2 };
const primaryButton = "min-h-11 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50";
const card = "divide-y divide-[color:var(--editar-perfil-separador)] overflow-hidden rounded-2xl border border-[color:var(--editar-perfil-separador)] bg-card";

function textValue(values: EditValues, field: EditField) {
  const value = values[field];
  return typeof value === "string" ? value : "";
}

function sectionOf(field: EditField): EditSection {
  if ((sellerFields as readonly EditField[]).includes(field)) return "negocio";
  if ((contactFields as readonly EditField[]).includes(field)) return "contacto";
  return "datos-personales";
}

/** Lo que está abierto: «seccion=contacto&campo=bio», o «» si es la lista. */
function getPlace(section?: EditSection, field?: TextEditField) {
  const query = new URLSearchParams();
  if (section) query.set("seccion", section);
  if (field) query.set("campo", field);
  return query.toString();
}

function SettingRow({ label, value, onClick, error, icon: Icon }: {
  label: string;
  value?: string;
  onClick: () => void;
  error?: string;
  icon?: LucideIcon;
}) {
  return (
    <button type="button" onClick={onClick}
      className="flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-sm text-foreground hover:bg-muted focus-visible:outline-offset-[-2px]">
      {Icon && <Icon className="size-4 shrink-0" aria-hidden="true" />}
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        {error && <span className="mt-1 block text-sm text-[color:var(--editar-perfil-error)]">{error}</span>}
      </span>
      {value && <span className="max-w-[46%] truncate text-sm text-muted-foreground">{value}</span>}
      <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
    </button>
  );
}

function SettingSwitch({ label, help, checked, onChange }: {
  label: string;
  help: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span className="block font-medium">{label}</span>
        <span id={`${id}-help`} className="mt-1 block text-sm text-muted-foreground">{help}</span>
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-label={label} aria-describedby={`${id}-help`} className="shrink-0" />
    </div>
  );
}

export function ProfileForm({ userId, profile, activeProductCount, vieneAVender = false, tieneConfirmacionVisibilidad }: {
  /** De quién es lo que se escribe aquí. En otra pestaña puede entrar otra cuenta. */
  userId: string;
  profile: ProfileForEdit | null;
  /** Null si no se pudieron contar. */
  activeProductCount: number | null;
  vieneAVender?: boolean;
  tieneConfirmacionVisibilidad: boolean;
}) {
  const mounted = useSyncExternalStore(sinSuscripcion, () => true, () => false);
  const router = useRouter();
  const address = useSearchParams();
  // Lo abierto va en el historial y la dirección no cambia. Con «?seccion=» en la dirección, al regresar
  // de un guardado Next vuelve a pedir la página, se queda con un hueco y ya no abre ninguna sección.
  const [spot, setSpot] = useState<{ perfilPlace?: string; perfilParent?: string }>({});
  const params = spot.perfilPlace === undefined ? address : new URLSearchParams(spot.perfilPlace);
  const [saved, setSaved] = useState<EditValues>(() => ({
    ...profile,
    bio: profile?.bio == null ? null : unificarSaltosDeLinea(String(profile.bio)),
    descripcion_negocio: profile?.descripcion_negocio == null ? null : unificarSaltosDeLinea(String(profile.descripcion_negocio)),
    seller_type: profile?.seller_type ?? "casual",
  }));
  const [draft, setDraft] = useState<EditValues>(() => vieneAVender && tieneConfirmacionVisibilidad && profile && !profile.es_vendedor ? { es_vendedor: true } : {});
  const [errors, setErrors] = useState<EditErrors>({});
  const [clientErrors, setClientErrors] = useState<EditErrors>({});
  const [status, setStatus] = useState("");
  const [generalError, setGeneralError] = useState("");
  const [avatarError, setAvatarError] = useState("");
  const [loading, setLoading] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const pendingAvatar = useRef<{ blob: Blob; preview: string } | null>(null);
  const [pendingDeactivation, setPendingDeactivation] = useState<EditField[] | null>(null);
  const [confirmarSalida, setConfirmarSalida] = useState(false);
  const saving = useRef(false);
  const moves = useRef(0);
  const confirmation = useRef<HTMLButtonElement>(null);
  const focoAlVolver = useRef<Element | null>(null);

  const section = sectionKeys.find((key) => params.get("seccion") === key)
    ?? (params.get("prompt") === "seller-mode" ? "negocio" : undefined);
  const contactsVisible = saved.es_vendedor === true;
  const seller = typeof draft.es_vendedor === "boolean" ? draft.es_vendedor : contactsVisible;
  const requiereAlta = !contactsVisible && !tieneConfirmacionVisibilidad;
  const sellerType = draft.seller_type ?? saved.seller_type;
  const fields: readonly TextEditField[] = section ? sections[section].fields : [];
  const canEditBusiness = contactsVisible && seller;
  const canOpenField = section === "contacto" ? contactsVisible : section !== "negocio" || (canEditBusiness && sellerType === "business");
  const field = canOpenField ? fields.find((candidate) => candidate === params.get("campo")) : undefined;
  const dirty = Object.keys(draft) as EditField[];
  const saveable = dirty.filter((key) => {
    if (sectionOf(key) === "contacto") return contactsVisible;
    if (sectionOf(key) === "negocio" && key !== "es_vendedor") return canEditBusiness;
    return true;
  });
  const sectionDirty = saveable.filter((key) => !section || sectionOf(key) === section);
  const value = (key: EditField) => Object.hasOwn(draft, key) ? draft[key] : saved[key];
  const text = (key: EditField) => String(value(key) ?? "");

  useCerrarConEscape(Boolean(pendingDeactivation), () => setPendingDeactivation(null));

  // Al estar dentro de una subsección o campo, «atrás» de Android debe subir
  // de nivel dentro del editor sin disparar la confirmación de salida.
  useEffect(() => {
    const alRegresar = (evento: Event) => {
      if (typeof window.history.state?.perfilParent === "string") {
        evento.stopImmediatePropagation();
      }
    };
    window.addEventListener(AL_REGRESAR, alRegresar);
    return () => window.removeEventListener(AL_REGRESAR, alRegresar);
  }, []);

  useEffect(() => {
    const alMoverse = () => {
      moves.current += 1;
      const { perfilPlace, perfilParent } = window.history.state ?? {};
      if (window.location.pathname === editorPath) setSpot({ perfilPlace, perfilParent });
    };
    alMoverse();
    window.addEventListener("popstate", alMoverse);
    return () => {
      moves.current += 1;
      window.removeEventListener("popstate", alMoverse);
    };
  }, []);

  // Al guardar, Next borra lo nuestro de la entrada del historial: se repone.
  useLayoutEffect(() => {
    const { history, location } = window;
    if (spot.perfilPlace !== undefined && history.state?.perfilPlace === undefined && location.pathname === editorPath) {
      history.replaceState({ ...history.state, ...spot }, "");
    }
  });

  const preguntaAlSalir = useSalirSinGuardar(
    () => !saving.current && dirty.length > 0,
    "Lo que cambiaste en tu perfil se va a perder.",
  );

  useEffect(() => {
    if (pendingDeactivation) confirmation.current?.focus();
  }, [pendingDeactivation]);

  useEffect(() => () => {
    if (pendingAvatar.current) URL.revokeObjectURL(pendingAvatar.current.preview);
  }, []);

  function navigate(nextSection?: EditSection, nextField?: TextEditField, back = false) {
    const { history } = window;
    const next = getPlace(nextSection, nextField);
    const current = getPlace(section, field);
    if (next === current) return;
    if (back && spot.perfilParent === next) {
      history.back();
    } else {
      const nextSpot = { perfilPlace: next, perfilParent: back ? undefined : current };
      // Next añade lo suyo al objeto que recibe: se le da una copia.
      if (back) {
        history.replaceState({ ...nextSpot }, "");
      } else {
        history.replaceState({ ...history.state, ...spot, perfilPlace: current }, "");
        history.pushState({ ...nextSpot }, "");
      }
      moves.current += 1;
      setSpot(nextSpot);
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // El menú de la cabecera también trae «Editar perfil»: estando aquí, abre la lista y conserva lo escrito.
  useEffect(() => {
    const alTocar = (evento: MouseEvent) => {
      if (evento.defaultPrevented || evento.button !== 0 || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
      if (!(evento.target instanceof Element) || !evento.target.closest(`a[href="${editorPath}"]`)) return;
      evento.preventDefault();
      navigate();
    };
    window.addEventListener("click", alTocar, true);
    return () => window.removeEventListener("click", alTocar, true);
  });

  /** Después de entrar se regresa a la dirección: se le pone lo que está abierto. */
  function goToLogin() {
    const place = getPlace(section, field);
    window.history.replaceState(window.history.state, "", place ? `${editorPath}?${place}` : editorPath);
    irAEntrar();
  }

  function returnToProfile() {
    if (!dirty.length) {
      router.push("/perfil");
      return;
    }
    focoAlVolver.current = document.activeElement;
    setConfirmarSalida(true);
  }

  function change(key: EditField, next: string | boolean, validationError = "") {
    setDraft((previous) => {
      const changed = { ...previous };
      if (next === (saved[key] ?? "")) delete changed[key];
      else changed[key] = next;
      return changed;
    });
    setErrors((previous) => ({ ...previous, [key]: undefined }));
    setClientErrors((previous) => ({ ...previous, [key]: validationError || undefined }));
    setStatus("");
    if (key !== "foto") setGeneralError("");
  }

  function prepareAvatar(blob: Blob) {
    if (pendingAvatar.current) URL.revokeObjectURL(pendingAvatar.current.preview);
    const preview = URL.createObjectURL(blob);
    pendingAvatar.current = { blob, preview };
    change("foto", preview);
  }

  async function save(requested: EditField[], confirmed = false) {
    if (saving.current || !requested.length || (avatarBusy && requested.includes("foto"))) return;
    const disabling = requested.includes("es_vendedor") && draft.es_vendedor === false;
    if (disabling && !confirmed) {
      setPendingDeactivation(requested);
      return;
    }

    const selected = disabling ? requested.filter((key) => key === "es_vendedor" || sectionOf(key) === "datos-personales") : requested;
    const form = new FormData();
    form.set("expectedUserId", userId);
    const attempted: EditField[] = [];
    const validation: EditErrors = {};
    for (const key of selected) {
      const problem = clientErrors[key];
      const current = draft[key];
      if (problem) validation[key] = problem;
      else if (current !== undefined && current !== null) {
        if (key === "foto") {
          const avatar = pendingAvatar.current;
          if (!avatar || avatar.preview !== current) {
            validation.foto = "Elige la foto de nuevo para guardarla.";
            continue;
          }
          form.set(key, avatar.blob, "avatar.jpg");
        } else {
          form.set(key, String(current));
        }
        attempted.push(key);
      }
    }

    saving.current = true;
    setLoading(true);
    setStatus("");
    setGeneralError("");
    const movesAtSubmit = moves.current;
    try {
      const result = attempted.length ? await saveProfileEdits(form) : { saved: {}, fieldErrors: {} };
      const fieldErrors = { ...validation, ...result.fieldErrors };
      const success = attempted.filter((key) => Object.hasOwn(result.saved, key));
      const failed = Object.keys(fieldErrors) as EditField[];
      const savedKeys = Object.keys(result.saved) as EditField[];
      setErrors((previous) => {
        const next = { ...previous };
        for (const key of selected) delete next[key];
        const merged = { ...next, ...fieldErrors };
        if (result.saved.es_vendedor === false) {
          for (const key of contactFields) delete merged[key];
        }
        return merged;
      });
      if ("error" in result && result.error) {
        setGeneralError(/sesión|No autenticado/i.test(result.error) ? SIN_SESION_Y_LO_ESCRITO : result.error);
      }
      if (savedKeys.length) {
        const avatar = pendingAvatar.current;
        if (success.includes("foto") && avatar && avatar.preview === draft.foto) {
          URL.revokeObjectURL(avatar.preview);
          pendingAvatar.current = null;
        }
        setSaved((previous) => ({ ...previous, ...result.saved }));
        setDraft((previous) => {
          const next = { ...previous };
          for (const key of success) {
            if (!fieldErrors[key] && previous[key] === draft[key]) delete next[key];
          }
          if (result.saved.es_vendedor === false) {
            for (const key of contactFields) delete next[key];
          }
          return next;
        });
        if (result.saved.es_vendedor === false) setClientErrors((previous) => {
          const next = { ...previous };
          for (const key of contactFields) delete next[key];
          return next;
        });
        invalidateSessionData();
      }
      if (success.length) {
        setStatus(`Cambios guardados en ${success.map((key) => fieldLabels[key]).join(", ")}.${failed.length ? " Corrige los campos señalados para terminar." : ""}`);
      }
      if (moves.current !== movesAtSubmit) return;
      if (field && success.includes(field) && !failed.length) navigate(section, undefined, true);
      else if (!field && failed.length) {
        const first = failed[0]!;
        const target = sectionOf(first);
        const targetFields: readonly TextEditField[] = sections[target].fields;
        if (target !== "negocio" || (canEditBusiness && sellerType === "business")) {
          const focused = targetFields.find((key) => key === first);
          if (focused) navigate(target, focused);
        }
      }
    } catch {
      setGeneralError(
        await seCerroLaSesion()
          ? SIN_SESION_Y_LO_ESCRITO
          : "No pudimos confirmar el guardado. Conservamos tus cambios para que reintentes.",
      );
    } finally {
      saving.current = false;
      setLoading(false);
    }
  }

  function fieldRow(key: TextEditField) {
    let display = text(key);
    if (key === "username" && display) display = `@${display}`;
    if (key === "facebook_ruta" && /^profile\.php\?id=\d+$/.test(display)) display = `facebook.com/${display}`;
    return <SettingRow key={key} label={fieldInfo[key].label} value={display || "Sin agregar"}
      error={errors[key] ?? clientErrors[key]} onClick={() => navigate(section, key)} />;
  }

  const heading = field ? fieldInfo[field].label : section ? sections[section].label : "Editar perfil";
  const onBack = field ? () => navigate(section, undefined, true) : section ? () => navigate(undefined, undefined, true) : returnToProfile;

  return (
    <div className="editar-perfil space-y-5">
      <header className="sticky top-[calc(3.5rem+env(safe-area-inset-top,0px))] z-20 flex min-h-12 items-center gap-3 bg-background py-1 md:top-0">
        <BotonRegresar variante="flotante" aria-label={field ? "Volver a la sección" : section ? "Volver a Editar perfil" : "Volver al perfil"}
          onClick={onBack} disabled={!mounted || loading || Boolean(pendingDeactivation)} />
        <h1 className="min-w-0 flex-1 font-heading text-xl font-bold leading-tight text-foreground">{heading}</h1>
        {field && (
          <button type="submit" form="perfil-campo-form" aria-label={`Guardar ${heading.toLowerCase()}`}
            aria-busy={!mounted || loading} disabled={!mounted || loading || !Object.hasOwn(draft, field)}
            className="min-h-11 shrink-0 rounded-lg px-2 text-sm font-semibold text-[color:var(--editar-perfil-acento)] hover:bg-muted disabled:bg-transparent disabled:text-muted-foreground">
            {loading ? "Guardando…" : "Listo"}
          </button>
        )}
      </header>

      {!mounted && <p role="status" className="text-sm text-muted-foreground">Cargando editor…</p>}
      {status && <p role="status" className="text-sm text-muted-foreground">{status}</p>}
      {generalError && (
        <div role="alert" className="space-y-1 text-sm text-[color:var(--editar-perfil-error)]">
          <p>{generalError}</p>
          {generalError === SIN_SESION_Y_LO_ESCRITO && (
            <button type="button" onClick={goToLogin} className="min-h-11 pr-4 font-semibold underline underline-offset-4">
              Entrar
            </button>
          )}
        </div>
      )}
      {!profile && <p role="alert" className="text-muted-foreground">No pudimos cargar tu perfil. Vuelve a abrir Editar perfil para reintentar.</p>}

      {profile && field && (
        <ProfileFieldEditor key={field} field={field} value={text(field)} saved={textValue(saved, field)}
          pending={!mounted || loading} error={errors[field] ?? clientErrors[field]}
          onChange={(next, error) => change(field, next, error)} onSubmit={() => void save([field])} />
      )}

      {profile && !field && (
        <fieldset disabled={!mounted || loading || Boolean(pendingDeactivation)} className="min-w-0 space-y-5">
          {!section && (
            <nav aria-label="Secciones de Editar perfil" className={card}>
              {sectionKeys.filter((key) => key !== "contacto" || contactsVisible).map((key) => (
                <SettingRow key={key} label={sections[key].label} icon={sectionIcons[key]} onClick={() => navigate(key)} />
              ))}
            </nav>
          )}

          {section === "datos-personales" && (
            <>
              <AvatarInlineUpload conRecorte avatarUrl={text("foto")}
                initial={inicialDeNombre(publicProfileName(saved))}
                onAvatarPrepared={prepareAvatar} onBusyChange={setAvatarBusy}
                onError={(aviso) => setAvatarError(aviso === SIN_SESION ? SIN_SESION_Y_LO_ESCRITO : aviso)} />
              {avatarError && (
                <div role="alert" className="space-y-1 text-sm text-[color:var(--editar-perfil-error)]">
                  <p>{avatarError}</p>
                  {avatarError === SIN_SESION_Y_LO_ESCRITO && generalError !== SIN_SESION_Y_LO_ESCRITO && (
                    <button type="button" onClick={goToLogin} className="min-h-11 pr-4 font-semibold underline underline-offset-4">
                      Entrar
                    </button>
                  )}
                </div>
              )}
              {errors.foto && <p role="alert" className="text-sm text-[color:var(--editar-perfil-error)]">{errors.foto}</p>}
              <div className={card}>
                {fields.map(fieldRow)}
                <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
                  <span className="text-sm font-medium">Correo</span>
                  <span className="min-w-0 break-all text-right text-sm text-muted-foreground">{profile.email}</span>
                </div>
              </div>
            </>
          )}

          {section === "negocio" && (
            <>
              {params.get("prompt") === "seller-mode" && !contactsVisible && !requiereAlta && (
                <p role="status" className="rounded-xl border border-primary/30 bg-primary/5 p-4 text-sm">
                  Ya casi eres vendedor. Guarda para activar Modo Vendedor y poder publicar.
                </p>
              )}
              <div className={card}>
                {requiereAlta ? (
                  <div className="space-y-3 p-4">
                    <p className="text-sm text-muted-foreground">Confirma qué datos se mostrarán en tu perfil público para empezar a vender.</p>
                    {mounted ? (
                      <Link href="/empezar-a-vender" className={`${primaryButton} inline-flex items-center`}
                        onNavigate={(event) => { if (loading || pendingDeactivation) event.preventDefault(); }}>
                        Activar Modo Vendedor
                      </Link>
                    ) : <span role="link" aria-disabled="true" className={`${primaryButton} inline-flex items-center opacity-50`}>Activar Modo Vendedor</span>}
                  </div>
                ) : (
                  <SettingSwitch label="Modo Vendedor" help="Publica productos y servicios." checked={seller}
                    onChange={(checked) => change("es_vendedor", checked)} />
                )}
                {canEditBusiness && (
                  <div className="space-y-3 p-4">
                    <p className="font-medium" id="seller-type-title">Tipo de vendedor</p>
                    <div className="grid grid-cols-2 gap-2" role="group" aria-labelledby="seller-type-title">
                      {(["casual", "business"] as const).map((type) => (
                        <button key={type} type="button" aria-pressed={sellerType === type}
                          onClick={() => change("seller_type", type)}
                          className="min-h-12 rounded-xl border border-[color:var(--editar-perfil-borde-campo)] p-3 text-left text-sm font-medium hover:bg-muted aria-pressed:border-[color:var(--ring)] aria-pressed:bg-primary/10">
                          {type === "casual" ? "Casual" : "Negocio"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {canEditBusiness && sellerType === "business" && fields.map(fieldRow)}
              </div>
              {canEditBusiness && (
                <>
                  <div className="space-y-2">
                    <p className="font-medium">Métodos de pago</p>
                    <MetodosPagoSelector metodosSeleccionados={text("metodos_pago_aceptados").split(",").map((method) => method.trim()).filter(Boolean)}
                      onChange={(methods) => change("metodos_pago_aceptados", methods.join(", "))} />
                  </div>
                  {mounted ? (
                    <Link href="/seller/verificacion" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-brand-texto hover:bg-muted"
                      onNavigate={(event) => { if (loading || pendingDeactivation) event.preventDefault(); }}>
                      {profile.is_verified ? <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />}
                      <span>{profile.is_verified ? "Identidad verificada" : "Verifica tu identidad"}</span>
                    </Link>
                  ) : (
                    <span role="link" aria-disabled="true" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm text-muted-foreground">
                      {profile.is_verified ? <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />}
                      <span>{profile.is_verified ? "Identidad verificada" : "Verifica tu identidad"}</span>
                    </span>
                  )}
                </>
              )}
              {sellerFields.filter((key) => key !== "nombre_negocio" && key !== "descripcion_negocio")
                .map((key) => errors[key] && <p key={key} role="alert" className="text-sm text-[color:var(--editar-perfil-error)]">{errors[key]}</p>)}
            </>
          )}

          {section === "contacto" && contactsVisible && (
            <>
              <p className="text-sm text-muted-foreground">Los enlaces que agregues se muestran en tu perfil público.</p>
              <div className={card}>
                {fields.map(fieldRow)}
                <SettingSwitch label="Recibir mensajes por Messenger" help="Requiere el usuario de tu página de Facebook."
                  checked={value("facebook_messenger") === true} onChange={(checked) => change("facebook_messenger", checked)} />
              </div>
              {errors.facebook_messenger && <p role="alert" className="text-sm text-[color:var(--editar-perfil-error)]">{errors.facebook_messenger}</p>}
            </>
          )}
          {section === "contacto" && !contactsVisible && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">Activa Modo Vendedor para agregar enlaces a tu perfil.</p>
              <button type="button" className={primaryButton} onClick={() => navigate("negocio")}>Ir a Modo Vendedor</button>
            </div>
          )}

          {sectionDirty.length > 0 && (
            <button type="button" className={`${primaryButton} w-full`} disabled={avatarBusy && sectionDirty.includes("foto")}
              onClick={() => void save(sectionDirty)}>
              {loading ? "Guardando…" : "Guardar cambios"}
            </button>
          )}
        </fieldset>
      )}

      {pendingDeactivation && (
        <div role="alertdialog" data-modal-open="true" aria-labelledby="disable-seller-title" aria-describedby="disable-seller-description"
          className="space-y-3 rounded-2xl border border-destructive/45 bg-card p-4 text-sm">
          <h2 id="disable-seller-title" className="font-semibold">¿Desactivar Modo Vendedor?</h2>
          <div id="disable-seller-description" className="space-y-2 text-muted-foreground">
            {activeProductCount !== 0 && <p>{activeProductCount === null
              ? "Si tienes publicaciones activas, se pausarán y dejarán de verse; se conservarán."
              : activeProductCount === 1
              ? "Tu publicación activa se pausará y dejará de verse; se conservará."
              : `Tus ${activeProductCount} publicaciones activas se pausarán y dejarán de verse; se conservarán.`}</p>}
            <p>Tus enlaces de contacto y redes se quitarán de tu perfil público.</p>
            <p>Para volver a publicar o mostrar tus publicaciones tendrás que reactivar el modo. Conservaremos los datos de tu negocio y tus métodos de pago.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button ref={confirmation} type="button" className="min-h-11 rounded-lg border border-border px-4 font-medium hover:bg-muted"
              onClick={() => setPendingDeactivation(null)}>Cancelar</button>
            <button type="button" className="min-h-11 rounded-lg px-4 font-semibold text-[color:var(--editar-perfil-error)] hover:bg-destructive/10"
              onClick={() => {
                // La petición se reevalúa con los cambios que siguen vigentes.
                if (draft.es_vendedor !== false) {
                  setPendingDeactivation(null);
                  return;
                }
                const requested = sectionDirty.filter((key) => pendingDeactivation.includes(key));
                if (!requested.includes("es_vendedor")) return;
                setPendingDeactivation(null);
                void save(requested, true);
              }}>Desactivar Modo Vendedor</button>
          </div>
        </div>
      )}
      {preguntaAlSalir}
      <ConfirmacionCuenta
        open={confirmarSalida}
        onClose={() => setConfirmarSalida(false)}
        titulo="¿Salir sin guardar?"
        descripcion="Lo que cambiaste en tu perfil se va a perder."
        cancelar="Seguir editando"
        confirmar="Salir sin guardar"
        botones="lg"
        pendiente={false}
        onConfirmar={() => {
          setConfirmarSalida(false);
          router.push("/perfil");
        }}
        restaurarFoco={() => {
          if (focoAlVolver.current instanceof HTMLElement) focoAlVolver.current.focus();
        }}
      />
    </div>
  );
}
