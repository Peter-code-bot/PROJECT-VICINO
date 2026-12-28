"use client";

import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { anotarLlegada } from "@/lib/auth/llegada";
import { signInWithApple, signInWithGoogle } from "@/lib/auth/native-oauth";
import { navegadorDeOtraApp } from "@/lib/auth/navegador-de-otra-app";

export type ProveedorDeEntrada = "google" | "apple";

const NOMBRE: Record<ProveedorDeEntrada, string> = { google: "Google", apple: "Apple" };

/** Si a estas alturas la página sigue aquí, el proveedor no se abrió: se puede repetir. */
const ESPERA_A_ABRIRSE_MS = 10_000;

interface OpcionesDeEntrada {
  /** Google pregunta con qué cuenta, aunque solo haya una abierta. */
  elegirCuenta?: boolean;
  /** El proveedor se abrió bien, dentro de la espera. */
  alAbrir?: () => void;
}

/**
 * Entrar con Google o con Apple, un intento a la vez.
 *
 * Cada intento guarda su clave encima de la anterior: con dos seguidos, el regreso del
 * primero ya no encuentra la suya y la entrada falla.
 */
export function useEntrarConProveedor(
  destino: string | null,
  alFallar: (mensaje: string) => void,
  { elegirCuenta = false, alAbrir }: OpcionesDeEntrada = {},
) {
  const enCurso = useRef<object | null>(null);
  const [ocupado, setOcupado] = useState(false);

  // En la web la página se va al proveedor. Al regresar con «atrás», el navegador puede
  // devolverla tal como quedó: con los botones apagados.
  useEffect(() => {
    const alMostrarse = (evento: PageTransitionEvent) => {
      if (!evento.persisted) return;
      enCurso.current = null;
      setOcupado(false);
    };
    window.addEventListener("pageshow", alMostrarse);
    return () => window.removeEventListener("pageshow", alMostrarse);
  }, []);

  async function entrar(proveedor: ProveedorDeEntrada): Promise<void> {
    if (enCurso.current) return;
    // Dentro de otra app Google solo enseña un error, sin manera de seguir: se dice antes de ir.
    // La de VICINO lo abre por fuera.
    const otraApp = proveedor === "google" && !Capacitor.isNativePlatform() ? navegadorDeOtraApp(navigator.userAgent) : null;
    if (otraApp) {
      // En este mismo toque la pantalla quitó el aviso anterior. Si React junta los dos cambios, el
      // recuadro es el mismo: no se trae a la vista ni lo vuelve a leer un lector de pantalla.
      await null;
      alFallar(`Google no deja entrar desde ${otraApp.nombre ?? "el navegador de otra app"}. Abre VICINO en tu navegador para seguir.`);
      return;
    }
    const intento = {};
    enCurso.current = intento;
    setOcupado(true);
    anotarLlegada(destino);
    const liberar = () => {
      // Al regresar con «atrás» este intento ya terminó, y puede haber otro empezado.
      if (enCurso.current !== intento) return;
      enCurso.current = null;
      setOcupado(false);
    };
    // Corre desde el principio porque en la app `Browser.open` puede no contestar nunca.
    setTimeout(liberar, ESPERA_A_ABRIRSE_MS);

    try {
      const { error } = proveedor === "google"
        ? await signInWithGoogle(destino ?? undefined, { elegirCuenta })
        : await signInWithApple(destino ?? undefined);
      if (error) alFallar(error);
      // Pasada la espera los botones ya volvieron, y la persona puede ir en otra cosa.
      else if (enCurso.current === intento) alAbrir?.();
      // En la app se abre encima y esta pantalla sigue debajo: si la persona lo cierra,
      // aquí tiene que poder seguir. En la web, si salió bien, la página ya se va.
      if (error || Capacitor.isNativePlatform()) liberar();
    } catch {
      alFallar(`No pudimos abrir ${NOMBRE[proveedor]}. Revisa tu conexión e intenta de nuevo.`);
      liberar();
    }
  }

  return { entrar, ocupado };
}
