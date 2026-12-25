/**
 * Lo escrito en un chat, y lo mandado que no se sabe si salio, sobreviven a que la pagina se
 * recargue: pasa sola al vencerse la sesion o al navegar sin red.
 *
 * Vive en sessionStorage, por cuenta y chat: en esta pestaña y hasta cerrarla, como la pista de
 * cuenta (pista-de-cuenta.ts). Se va al enviarse, y cuando la cuenta sale del telefono. Las fotos no caben.
 */
import type { Envio } from "./envio-sin-confirmar";

/** Un mensaje mandado y sin confirmar, con lo que hace falta para reconocerlo si al final si se guardo. */
export interface PorSalir {
  id: string;
  autor_id: string;
  texto: string;
  attachments: unknown;
  created_at: string | null;
  envio?: Envio;
}

interface Guardado { texto: string; porSalir: PorSalir[] }

const PREFIJO = "vicino:borrador-chat:";
const clave = (cuenta: string, chat: string) => `${PREFIJO}${cuenta}:${chat}`;
/** Los que siguen en camino desde esta misma pagina: todavia pueden salir. */
const enCamino = new Set<string>();

/** Tocarlo puede lanzar. */
function almacen(): Storage | null {
  return typeof window === "undefined" ? null : window.sessionStorage ?? null;
}

function leer(cuenta: string, chat: string): Guardado {
  try {
    const guardado = JSON.parse(almacen()?.getItem(clave(cuenta, chat)) ?? "null") as Partial<Guardado> | null;
    return {
      texto: typeof guardado?.texto === "string" ? guardado.texto : "",
      porSalir: Array.isArray(guardado?.porSalir) ? guardado.porSalir.filter((m) => typeof m?.id === "string" && typeof m.texto === "string") : [],
    };
  } catch {
    return { texto: "", porSalir: [] };
  }
}

function poner(cuenta: string, chat: string, guardado: Guardado): void {
  try {
    if (guardado.texto.trim() || guardado.porSalir.length > 0) almacen()?.setItem(clave(cuenta, chat), JSON.stringify(guardado));
    else almacen()?.removeItem(clave(cuenta, chat));
  } catch {
    // Sin almacenamiento no sobrevive a una recarga; el chat funciona igual.
  }
}

export const textoGuardado = (cuenta: string, chat: string): string => leer(cuenta, chat).texto;

export function guardarTexto(cuenta: string, chat: string, texto: string): void {
  poner(cuenta, chat, { ...leer(cuenta, chat), texto });
}

/** Se mando: deja de estar en la caja, pero no se olvida hasta que se confirme. */
export function apuntarEnvio(cuenta: string, chat: string, mensaje: PorSalir): void {
  const yaIba = enCamino.has(mensaje.id);
  enCamino.add(mensaje.id);
  if (!mensaje.texto) return;
  const { texto, porSalir } = leer(cuenta, chat);
  // La cuenta salio mientras subian sus fotos: lo que se borro no se vuelve a guardar.
  if (yaIba && !porSalir.some((m) => m.id === mensaje.id)) return;
  const { id, autor_id, attachments, created_at, envio } = mensaje;
  poner(cuenta, chat, { texto, porSalir: [...porSalir.filter((m) => m.id !== id), { id, autor_id, texto: mensaje.texto, attachments, created_at, envio }] });
}

/** Ya no va en camino. Con `salio` no vuelve; sin el, regresa a la caja la proxima vez que se abra el chat. */
export function terminarEnvio(cuenta: string, chat: string, id: string, salio: boolean): void {
  enCamino.delete(id);
  if (!salio) return;
  const { texto, porSalir } = leer(cuenta, chat);
  poner(cuenta, chat, { texto, porSalir: porSalir.filter((m) => m.id !== id) });
}

/** Lo que vuelve a la caja al abrir el chat: lo que no salio y, despues, lo que se estaba escribiendo. */
export function recuperarEscrito(cuenta: string, chat: string, yaSalio: (mensaje: PorSalir) => boolean): string {
  const { texto, porSalir } = leer(cuenta, chat);
  const sinSalir = porSalir.filter((m) => !enCamino.has(m.id) && !yaSalio(m)).map((m) => m.texto);
  const escrito = [...sinSalir, texto].filter((parte) => parte.trim()).join("\n");
  poner(cuenta, chat, { texto: escrito, porSalir: porSalir.filter((m) => enCamino.has(m.id)) });
  return escrito;
}

/**
 * Lo guardado mas lo que ya habia en la caja cuando la pagina empezo a responder. Al recargar, el
 * navegador repone la caja por su cuenta, y ahi se pudo seguir escribiendo: eso no se repite.
 */
export function juntarConLaCaja(guardado: string, enLaCaja: string): string {
  if (enLaCaja.startsWith(guardado)) return enLaCaja;
  return !enLaCaja || guardado.endsWith(`\n${enLaCaja}`) ? guardado : `${guardado}\n${enLaCaja}`;
}

export function olvidarGuardados(cuenta: string): void {
  try {
    const sesion = almacen();
    if (!sesion) return;
    const claves = Array.from({ length: sesion.length }, (_, i) => sesion.key(i));
    for (const una of claves) if (una?.startsWith(clave(cuenta, ""))) sesion.removeItem(una);
  } catch {
    // Sin almacenamiento no hay nada que borrar.
  }
}
