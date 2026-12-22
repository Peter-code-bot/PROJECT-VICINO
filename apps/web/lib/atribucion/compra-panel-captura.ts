import { createClient } from "@/lib/supabase/client";
import { claveCompra, compraPanelHabilitado } from "./chat-entry";
import { opaqueId } from "./contrato";

const STORAGE_KEY = "vicino:compra-chat-pendiente";
const VIGENCIA_MS = 5 * 60_000;
const LIMITE_RPC_MS = 4_000;
let pendiente: string | null = null;
const aperturasEnCurso = new Set<string>();

// La clave solo viaja del resultado de ChatEntry al chat de la misma pestaña.
export function prepararAperturaCompra(chatId: string, clave: string): boolean {
  if (!compraPanelHabilitado || !opaqueId(chatId) || !claveCompra(clave)) return false;
  pendiente = `${chatId}:${clave}:${Date.now() + VIGENCIA_MS}`;
  try {
    sessionStorage.setItem(STORAGE_KEY, pendiente);
  } catch {
    // El relevo en memoria alcanza la navegación interna si el WebView bloquea el storage.
  }
  return true;
}

function leerPendiente() {
  if (pendiente) return pendiente;
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function descartarPendiente(valor: string) {
  if (pendiente === valor) pendiente = null;
  try {
    if (sessionStorage.getItem(STORAGE_KEY) === valor) sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // El estado en memoria ya quedó limpio.
  }
}

async function conLimite<T>(operacion: (signal: AbortSignal) => PromiseLike<T>): Promise<T | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("VICINO_METRICA_TIMEOUT", "TimeoutError")), LIMITE_RPC_MS);
  try {
    return await operacion(controller.signal);
  } catch {
    // La captura es opcional y nunca interrumpe la navegación.
  } finally {
    clearTimeout(timer);
  }
}

export async function registrarToqueCompra(productId: string, clave: string) {
  if (!compraPanelHabilitado || !opaqueId(productId) || !claveCompra(clave)) return;
  await conLimite((signal) => createClient().rpc("registrar_toque_compra_panel", {
    p_clave: clave, p_producto_id: productId,
  }).abortSignal(signal));
}

export async function registrarAperturaCompra(chatId: string, clave: string) {
  if (!compraPanelHabilitado) return;
  const valor = leerPendiente();
  if (!valor) return;
  const [chatPendiente, clavePendiente, vence] = valor.split(":");
  if (!(Number(vence) > Date.now())) {
    descartarPendiente(valor);
    return;
  }
  if (chatPendiente !== chatId || clavePendiente !== clave || aperturasEnCurso.has(valor)) return;

  aperturasEnCurso.add(valor);
  try {
    const resultado = await conLimite((signal) => createClient().rpc("registrar_chat_compra_panel", {
      p_clave: clave, p_chat_id: chatId,
    }).abortSignal(signal));
    if (resultado && !resultado.error) descartarPendiente(valor);
  } finally {
    aperturasEnCurso.delete(valor);
  }
}
