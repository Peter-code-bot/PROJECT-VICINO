"use client";

// MP#08 / SDD apk-google-oauth: deep link listener para el flujo de Google OAuth
// del APK. Captura vicino://auth/callback?code=... (delivered by Android al
// intent-filter en AndroidManifest.xml:32-38), intercambia el code por session
// Supabase y cierra el Custom Tab. En web es no-op (early return en useEffect).
//
// Ver openspec/changes/2026-06-01-apk-google-oauth-custom-tab/ para spec.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { tomarDestinoPendiente } from "@/lib/auth/destino-pendiente";
import { destinoCallbackSeguro } from "@/lib/auth/destino-seguro";
import { pantallaTrasErrorAuth } from "@/lib/auth/pantalla-tras-error";
import { App, type URLOpenListenerEvent } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { createClient } from "@/lib/supabase/client";
import { OAUTH_DEEP_LINK_CALLBACK } from "@/lib/auth/deep-link-constants";
import { Loader2 } from "lucide-react";

/** El mismo enlace dos veces en menos de esto es una sola apertura. */
const ECO_MS = 3_000;

const claveDeRegreso = (url: string) => `vicino:auth-regreso:${url}`;

/**
 * getLaunchUrl() devuelve el MISMO enlace despues de cada recarga (en iOS, el
 * ultimo que se abrio): sin esto, recargar volvia a explicar un enlace vencido o
 * a canjear un codigo ya usado. Se recuerda mientras viva el WebView; un arranque
 * en frio trae sessionStorage vacio, igual que en capacitor-init.tsx.
 */
function yaAtendido(url: string): boolean {
  try {
    return sessionStorage.getItem(claveDeRegreso(url)) !== null;
  } catch {
    return false;
  }
}

function anotarAtendido(url: string): void {
  try {
    sessionStorage.setItem(claveDeRegreso(url), "1");
  } catch { /* WebView sin almacenamiento: solo cubre esta carga. */ }
}

export function OAuthUrlListener() {
  const router = useRouter();
  const [isProcessing, setIsProcessing] = useState(false);
  // CODEX C1: guard contra doble-procesamiento del mismo URL (cold-launch
  // de getLaunchUrl + remount del effect bajo router dep). Guarda cuando se
  // atendio cada uno.
  const processedUrlsRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let unmounted = false;
    const supabase = createClient();
    const processedUrls = processedUrlsRef.current;
    let destinoEnProceso: string = "/";

    async function handleUrl(url: string) {
      if (unmounted) return;
      
      // Intercept both custom scheme OAuth callbacks and Universal Link email callbacks.
      // By exchanging the code client-side in the WebView, we guarantee access to the
      // PKCE cookie and avoid fragile server-side GET requests that email scanners break.
      const isCustomScheme = url.startsWith(OAUTH_DEEP_LINK_CALLBACK);
      const isUniversalLink = url.startsWith("https://vicinomarket.com/auth/callback");
      
      if (!isCustomScheme && !isUniversalLink) return;
      
      let code: string | null = null;
      let errorParam: string | null = null;
      let errorCode: string | null = null;
      let nextEmail: string | null = null;
      try {
        const parsed = new URL(url);
        code = parsed.searchParams.get("code");
        errorParam = parsed.searchParams.get("error");
        errorCode = parsed.searchParams.get("error_code");
        nextEmail = isUniversalLink ? parsed.searchParams.get("next") : null;
      } catch {
        // URL malformada -> ignorar; no es un retorno OAuth valido.
        return;
      }

      // CODEX C1: un `code` se canjea una sola vez. exchangeCodeForSession no es
      // idempotente: la segunda llamada falla y descarrila el redirect a home.
      // Un error si puede volver: Auth responde con la misma direccion a todos
      // los enlaces vencidos, y ahi solo se descarta el eco del arranque.
      const antes = processedUrls.get(url);
      if (antes !== undefined && (code !== null || Date.now() - antes < ECO_MS)) return;
      processedUrls.set(url, Date.now());

      const pending = tomarDestinoPendiente();
      destinoEnProceso = destinoCallbackSeguro(nextEmail ?? pending);

      // CODEX I2: Supabase puede redirigir con ?error=... (user denego scope,
      // cancelo en la pantalla Google, etc.). Sin manejarlo el user queda
      // visualmente esperando a algo que nunca llega.
      if (errorParam) {
        await Browser.close().catch(() => {});
        if (unmounted) return;
        anotarAtendido(url);
        router.push(pantallaTrasErrorAuth(destinoEnProceso, errorParam, errorCode));
        return;
      }
      if (!code) return;

      setIsProcessing(true);

      const { error } = await supabase.auth.exchangeCodeForSession(code);
      anotarAtendido(url);
      // Cerrar el Custom Tab regardless of success -- user ya esta de vuelta
      // en la app via el deep link.
      await Browser.close().catch(() => {});
      
      if (unmounted) return;
      
      if (error) {
        setIsProcessing(false);
        router.push(pantallaTrasErrorAuth(destinoEnProceso, "auth_callback_failed", error.code));
        return;
      }

      // Bugfix: En iOS WKWebView, document.cookie (usado por @supabase/ssr) 
      // tarda unos milisegundos en sincronizarse con el proceso de red nativo.
      // Si usamos window.location.replace("/"), la petición de recarga completa (GET HTML)
      // la hace la capa nativa y puede irse SIN la cookie, renderizando la sesión como Guest.
      // Solución: Usar navegación del cliente de Next.js. El router usa fetch() internamente
      // para obtener el layout RSC, el cual lee el document.cookie de forma síncrona en JS.
      router.refresh();
      setTimeout(() => {
        if (!unmounted) {
          // Volver a donde se queria ir, no a la portada. Sin esto, entrar con
          // Google desde "Quiero comprarlo" dejaba a la persona en el home y sin
          // el producto, justo en el momento de mayor intencion de compra.
          router.replace(destinoEnProceso.startsWith("/reset-password?") ? destinoEnProceso
            : `/confirmar-cuenta?next=${encodeURIComponent(destinoEnProceso)}`);
          // En Next.js, la navegación cliente no desmonta el Root Layout.
          // Debemos limpiar explícitamente el estado de carga después
          // de un breve periodo para permitir que la navegación termine.
          setTimeout(() => {
            if (!unmounted) {
              setIsProcessing(false);
            }
          }, 500);
        }
      }, 50);
    }

    // handleUrl pinta el overlay de "Completando inicio de sesión..." y es el
    // unico que lo apaga. Con `void`, una excepcion a mitad (fetch caido durante
    // el intercambio del code, plugin sin responder) se pierde y el overlay se
    // queda encima de la app para siempre: es fixed y a pantalla completa, no
    // hay nada debajo que tocar y solo se sale matando el APK. Lo apagamos aqui
    // y mandamos al login, que si tiene salida.
    function startHandleUrl(url: string) {
      handleUrl(url).catch(() => {
        if (unmounted) return;
        setIsProcessing(false);
        router.push(pantallaTrasErrorAuth(destinoEnProceso, "auth_callback_failed"));
      });
    }

    // Cold-launch: app fue iniciada POR el deep link.
    App.getLaunchUrl()
      .then((res) => {
        if (res?.url && !yaAtendido(res.url)) startHandleUrl(res.url);
      })
      .catch(() => {
        // Sin launch url no hay nada que procesar; el listener de abajo sigue
        // cubriendo el hot-launch.
      });

    // Hot-launch: app ya estaba corriendo cuando el deep link llego.
    const subPromise = App.addListener("appUrlOpen", (event: URLOpenListenerEvent) => {
      startHandleUrl(event.url);
    });

    return () => {
      unmounted = true;
      void subPromise.then((s) => s.remove()).catch(() => {});
    };
  }, [router]);

  if (!isProcessing) return null;

  return (
    <div className="fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-background/80 backdrop-blur-sm">
      <Loader2 className="mb-4 h-10 w-10 animate-spin text-primary" />
      <p className="text-lg font-medium text-foreground">Completando inicio de sesión...</p>
    </div>
  );
}
