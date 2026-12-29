"use client";

import { useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { normalizarNumeroWhatsApp } from "@vicino/shared";
import { desglosarWhatsApp, digitosWhatsApp, existeEnMexico, mostrarWhatsApp, PAISES_WHATSAPP, type TelefonoWhatsApp } from "@/lib/perfil/telefono-whatsapp";

const control = "min-h-11 rounded-lg border border-[color:var(--editar-perfil-borde-campo,var(--border))] bg-bg-elev-1 px-2 text-base text-foreground focus-visible:ring-2 focus-visible:ring-primary/40";
const sinSuscripcion = () => () => {};

export function CampoWhatsApp({ inicial, guardado, activo, descritoPor, invalido, onDraftChange }: {
  /** Lo que trae al abrir: puede ser algo escrito antes y sin guardar. */
  inicial: string;
  /** Lo que ya está en el perfil: es lo único que no se revisa ni se cambia. */
  guardado: string;
  activo: boolean;
  descritoPor?: string;
  invalido?: boolean;
  onDraftChange?: (value: string, error: string) => void;
}) {
  const original = desglosarWhatsApp(guardado);
  const [telefono, setTelefono] = useState(() => desglosarWhatsApp(inicial));
  const numeroRef = useRef<HTMLInputElement>(null);
  // Intl pone los nombres y su orden, y el servidor y el teléfono pueden traer versiones
  // distintas. El primer pintado tiene que salir igual en los dos: solo lleva el país elegido.
  const montado = useSyncExternalStore(sinSuscripcion, () => true, () => false);
  const paises = montado ? PAISES_WHATSAPP : PAISES_WHATSAPP.filter(({ pais }) => pais === telefono.pais);
  // Se guarda el campo oculto, que solo cambia React: lo escrito antes de que cargue la
  // página se perdería sin aviso.
  const apagado = !activo || !montado;

  function valorParaGuardar(siguiente: TelefonoWhatsApp) {
    return siguiente.pais === original.pais && siguiente.nacional === original.nacional
      ? guardado
      : digitosWhatsApp(siguiente);
  }

  function aplicarValidez(input: HTMLInputElement, siguiente: TelefonoWhatsApp) {
    const digitos = valorParaGuardar(siguiente);
    const requiereDiezDigitos = siguiente.pais === "MX" && siguiente.nacional.length !== 10;
    let mensaje = "";
    if (digitos && digitos !== guardado) {
      if (requiereDiezDigitos) mensaje = "Escribe los 10 dígitos del número de México.";
      else if (!normalizarNumeroWhatsApp(digitos)) mensaje = "El número con lada debe tener entre 11 y 15 dígitos.";
      else if (!desglosarWhatsApp(digitos).pais) mensaje = "No reconocemos esa lada. Revísala.";
      else if (siguiente.pais === "MX" && !existeEnMexico(digitos)) mensaje = "Ese número de México no existe. Revísalo.";
    }
    input.setCustomValidity(mensaje);
    onDraftChange?.(digitos, mensaje);
  }

  function cambiarNumero(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const valor = input.value;
    const digitos = valor.replace(/\D/g, "");
    const esLocal = /^[\d\s().-]*$/.test(valor);
    const pegadoConLadaMexicana = telefono.pais === "MX" && esLocal && /^521?\d{10}$/.test(digitos);
    const internacional = pegadoConLadaMexicana || /^(?:\s*\+|\s*00|(?:https?:\/\/)?(?:wa\.me\/|api\.whatsapp\.com\/send))/i.test(valor)
      ? normalizarNumeroWhatsApp(valor)
      : null;
    if (!internacional && !esLocal) return;
    // Escrito a mano, el 1 de los de México se queda delante de los diez dígitos.
    const nacional = telefono.pais === "MX" ? digitos.replace(/^1(?=\d{10}$)/, "") : digitos;
    const siguiente = internacional
      ? desglosarWhatsApp(internacional)
      : { ...telefono, nacional: nacional.slice(0, 15) };
    setTelefono(siguiente);
    aplicarValidez(input, siguiente);
    if (!internacional && input.selectionStart !== null) {
      const antesDelCursor = valor.slice(0, input.selectionStart).replace(/\D/g, "").length;
      const formateado = mostrarWhatsApp(siguiente);
      let posicion = 0;
      let digitosVistos = 0;
      while (posicion < formateado.length && digitosVistos < antesDelCursor) {
        if (/\d/.test(formateado.charAt(posicion))) digitosVistos++;
        posicion++;
      }
      requestAnimationFrame(() => {
        if (document.activeElement === input && input.value === formateado) {
          input.setSelectionRange(posicion, posicion);
        }
      });
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label="Lada del país de WhatsApp"
        disabled={apagado}
        className={`${control} min-w-0 max-w-[min(100%,11rem)] text-sm`}
        value={telefono.pais}
        onChange={(event) => {
          const pais = PAISES_WHATSAPP.find((opcion) => opcion.pais === event.currentTarget.value)?.pais ?? "";
          const siguiente: TelefonoWhatsApp = { ...telefono, pais };
          setTelefono(siguiente);
          const input = numeroRef.current;
          if (input) aplicarValidez(input, siguiente);
        }}
      >
        {!telefono.pais && <option value="">Internacional</option>}
        {paises.map(({ pais, nombre, lada }) => (
          <option key={pais} value={pais}>{nombre} (+{lada})</option>
        ))}
      </select>
      <input
        ref={numeroRef}
        id="whatsapp_nacional"
        disabled={apagado}
        aria-describedby={descritoPor}
        aria-invalid={invalido}
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        className={`${control} min-w-[9rem] flex-1 placeholder:text-muted-foreground`}
        value={mostrarWhatsApp(telefono)}
        placeholder={telefono.pais === "MX" ? "222 123 4567" : "Número local"}
        onChange={cambiarNumero}
      />
      <input type="hidden" name="whatsapp_numero" value={valorParaGuardar(telefono)} />
    </div>
  );
}
