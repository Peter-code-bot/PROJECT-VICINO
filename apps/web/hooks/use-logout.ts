"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { reportarError } from "@/lib/observability/reportar";
import { recordarQueSalioAqui } from "@/lib/auth/aviso-de-cierre";
import { conTope } from "@/lib/auth/con-tope";
import { hayCookieDeSesion } from "@/lib/auth/cookie-de-sesion";
import { rutaDelCodigo } from "@/lib/auth/segundo-factor-al-entrar";
import { limpiarAlSalir } from "@/lib/auth/limpiar-al-salir";
import { buscarCuenta, cuentaMasReciente, cuentasDormidas, quitarCuenta, vaciarBoveda } from "@/lib/cuentas/boveda";
import { desmarcarCambioEnCurso, marcarCambioEnCurso } from "@/lib/cuentas/cambio-en-curso";
import { aplicarCuenta } from "@/lib/cuentas/cambio";
import { cerrarSesionConCuentas, type OpcionesCierre } from "@/lib/cuentas/cierre";
import { cerrarCuentaGuardada, puertoCambioReal, revocarCuentaGuardada } from "@/lib/cuentas/puertos";
import { DESTINO_TRAS_AGREGAR } from "@/lib/cuentas/agregando-cuenta";
import { borrarPistasDeCuenta } from "@/lib/chat/pista-de-cuenta";
import { pedirRegistroPush } from "@/lib/push/registro";

export interface OpcionesLogout extends Omit<OpcionesCierre, "cuenta"> {
  /** Al pasar a la otra cuenta, carga la app de nuevo en vez de navegar por dentro. */
  recargar?: boolean;
}

/**
 * Implementacion unica de cierre de sesion en cliente.
 *
 * auth-js sale de _signOut() devolviendo { error } ANTES de _removeSession()
 * cuando el fallo no es 401/403/404: red caida, timeout, 5xx o 429 de GoTrue
 * llegan como AuthRetryableFetchError, que no es AuthApiError y por eso no
 * entra en la lista de excepciones que permiten limpiar igual. Descartar ese
 * error y navegar a /login deja la sesion viva en el dispositivo mientras la
 * interfaz ya dice que cerro: en un telefono compartido, el siguiente en
 * usarlo entra como el usuario anterior.
 *
 * Por eso solo navegamos cuando signOut() confirma exito. Si falla, devolvemos
 * el mensaje para que quien llama lo muestre y el usuario pueda reintentar.
 *
 * Consciente de cuentas (decision D3): la logica vive en lib/cuentas/cierre.ts
 * con puertos y pruebas; aqui solo estan los cables (Supabase, boveda, Sentry)
 * y la navegacion. signOut() sigue siendo GLOBAL a proposito (es lo que este
 * boton ha hecho siempre y lo que se espera de el en un telefono compartido);
 * lo local es "Quitar" (components/cuentas/use-quitar-cuenta.tsx).
 *
 * `cuenta` es la que enseña la pantalla: sin ella no se sabria a quien cerrar
 * cuando la cookie ya no esta.
 */
export function useLogout(cuenta: string) {
  const router = useRouter();

  return async (opciones?: OpcionesLogout): Promise<{ error?: string }> => {
    const supabase = createClient();
    recordarQueSalioAqui();
    const resultado = await cerrarSesionConCuentas(
      {
        async sesionActual() {
          // getSession refresca por dentro si quedan < 90 s, y un error ahi
          // llega con session null: no es "sin sesion", es "no se sabe".
          const { data, error } = await conTope(supabase.auth.getSession());
          if (error) throw error;
          return data.session?.user.id ?? null;
        },
        hayCookie: () => hayCookieDeSesion(document.cookie),
        // El token de FCM es por dispositivo, no por persona. Si no se limpia, el
        // perfil del que se va sigue apuntando a ESTE telefono, y cuando otra
        // persona entra, las notificaciones del anterior aterrizan en su
        // pantalla. Ya hubo dos cuentas compartiendo token en produccion.
        soltarTokenPush: (userId) => puertoCambioReal().soltarTokenPush(userId),
        pedirRegistroPush,
        // Con el candado de la cuenta y su entrada releida dentro; guarda los
        // tokens rotados sin subir `ultimoUso` (lib/cuentas/revocar-guardada.ts).
        revocar: revocarCuentaGuardada,
        cerrarCopia: cerrarCuentaGuardada,
        signOut: () => conTope(supabase.auth.signOut()),
        aplicar: (destino) => aplicarCuenta(destino, puertoCambioReal()),
        boveda: { buscar: buscarCuenta, quitar: quitarCuenta, vaciar: vaciarBoveda, cuentaMasReciente, cuentasDormidas },
        marcar: marcarCambioEnCurso,
        desmarcar: desmarcarCambioEnCurso,
        olvidarPistas: borrarPistasDeCuenta,
        reportar(paso, error, nivel = "error") {
          const estado = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
          reportarError(error, {
            level: nivel,
            tags: { hook: "useLogout", step: paso },
            contexts: { auth: { status: typeof estado === "number" ? estado : null } },
          });
        },
      },
      { cuenta, todas: opciones?.todas },
    );

    if (!resultado.ok) return { error: resultado.mensaje };

    // Antes de navegar: olvidar la zona refresca la ruta, y la navegacion descarta ese refresco.
    limpiarAlSalir();

    // Ya se salio: el aviso va por toast porque quien llamo se desmonta.
    if (resultado.aviso) toast.error(resultado.aviso);
    if (!resultado.siguiente) {
      router.push("/login");
      router.refresh();
      return {};
    }
    const destino = resultado.siguiente.faltaCodigo ? rutaDelCodigo(DESTINO_TRAS_AGREGAR) : DESTINO_TRAS_AGREGAR;
    if (opciones?.recargar) {
      // Mismo compas de 50 ms: en iOS, una carga pegada a la cookie puede salir sin ella.
      setTimeout(() => window.location.replace(destino), 50);
      return {};
    }
    // Navegacion blanda, como en la hoja de cuentas (carrera de la cookie en iOS).
    router.refresh();
    setTimeout(() => router.replace(destino), 50);
    return {};
  };
}
