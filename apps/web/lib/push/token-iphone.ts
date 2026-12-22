import { Capacitor, registerPlugin } from "@capacitor/core";

/** Lo implementa ios/App/App/VicinoAvisosPlugin.swift. */
interface VicinoAvisosPlugin {
  /** El token de Firebase de este telefono. Falla si Firebase no lo da. */
  token(): Promise<{ token: string }>;
}

const NOMBRE = "VicinoAvisos";
const VicinoAvisos = registerPlugin<VicinoAvisosPlugin>(NOMBRE);

/**
 * Si esta app de iPhone entrega el token cuando se le pide (desde la 1.2). Las
 * anteriores lo mandan por el puente del AppDelegate: FCM_TOKEN_DEEP_LINK_PREFIX.
 */
export function traePluginDeAvisos(): boolean {
  return Capacitor.getPlatform() === "ios" && Capacitor.isPluginAvailable(NOMBRE);
}

/**
 * Pide a la app el token de FCM. Va despues de registrar el telefono: sin el
 * token de APNs, Firebase no tiene con que contestar.
 */
export async function pedirTokenAlIphone(): Promise<string> {
  // Cruza el puente nativo sin tipo: se comprueba antes de guardarlo.
  const respuesta: unknown = await VicinoAvisos.token();
  const token = typeof respuesta === "object" && respuesta !== null && "token" in respuesta ? respuesta.token : null;
  if (typeof token !== "string" || token === "") throw new Error("La app no entrego el token de avisos");
  return token;
}
