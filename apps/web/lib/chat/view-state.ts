import type { OperationCursor } from "./operations";
import { guardarTexto, olvidarGuardados, textoGuardado } from "./borrador-guardado";
type ChatView = { expanded: string[]; scrollTop: number; historyOpen: boolean; history: { ids: string[]; cursor: OperationCursor | null } };
/** Sin `view` solo hay texto a medias: el chat se abre como siempre, en lo ultimo. */
type ChatViewState = { draft: string; view?: ChatView };
// En memoria, por cuenta y chat. Solo el texto se guarda tambien en la pestaña (borrador-guardado.ts).
const states = new Map<string, ChatViewState>();
/** Cuentas que ya salieron del telefono: un chat suyo que siga abierto no vuelve a guardar al cerrarse. */
const olvidadas = new Set<string>();
/** Lo llama el chat al abrirse: si la cuenta habia salido, es que volvio a entrar. */
export function readChatViewState(account: string, chat: string) {
  olvidadas.delete(account);
  return states.get(`${account}:${chat}`);
}
/** Se repone una vez: en la siguiente entrada, ese borrador ya pudo haberse mandado. */
export function forgetChatViewState(account: string, chat: string) { states.delete(`${account}:${chat}`); }
export function saveChatViewState(account: string, chat: string, state: ChatViewState) {
  if (typeof window === "undefined" || olvidadas.has(account)) return;
  const key = `${account}:${chat}`;
  states.delete(key);
  states.set(key, state);
  guardarTexto(account, chat, state.draft);
  if (states.size > 20) states.delete(states.keys().next().value!);
}
/** Cada cambio de la caja: si la pagina se recarga sin aviso (sin red, sesion vencida), nada mas corre. */
export function guardarLoEscrito(account: string, chat: string, draft: string) {
  if (typeof window !== "undefined" && !olvidadas.has(account)) guardarTexto(account, chat, draft);
}
/** Deja un texto en la caja de un chat que se va a abrir. Lo que ya estaba a medias no se pisa. */
export function leaveChatDraft(account: string, chat: string, draft: string) {
  const saved = readChatViewState(account, chat);
  const aMedias = saved?.draft.trim() ? saved.draft : textoGuardado(account, chat);
  saveChatViewState(account, chat, { ...saved, draft: aMedias.trim() ? aMedias : draft });
}
/** Al salir del chat. Si iba a la publicacion, su vista ya esta guardada y se conserva, con lo que haya ahora en la caja. */
export function saveChatDraft(account: string, chat: string, draft: string) {
  const saved = states.get(`${account}:${chat}`);
  if (draft.trim() || saved?.view) saveChatViewState(account, chat, { ...saved, draft });
}
export function olvidarChatsDeCuenta(account: string) {
  olvidadas.add(account);
  for (const key of states.keys()) if (key.startsWith(`${account}:`)) states.delete(key);
  olvidarGuardados(account);
}
