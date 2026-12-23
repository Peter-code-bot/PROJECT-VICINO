import type { OperationCursor } from "./operations";
type ChatView = { expanded: string[]; scrollTop: number; historyOpen: boolean; history: { ids: string[]; cursor: OperationCursor | null } };
/** Sin `view` solo hay texto a medias: el chat se abre como siempre, en lo ultimo. */
type ChatViewState = { draft: string; view?: ChatView };
// Memory only, partitioned by authenticated account and chat. Never persist drafts to disk.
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
  if (states.size > 20) states.delete(states.keys().next().value!);
}
/** Deja un texto en la caja de un chat que se va a abrir. Lo que ya estaba a medias no se pisa. */
export function leaveChatDraft(account: string, chat: string, draft: string) {
  const saved = readChatViewState(account, chat);
  saveChatViewState(account, chat, { ...saved, draft: saved?.draft.trim() ? saved.draft : draft });
}
/** Al salir del chat. Si iba a la publicacion, su vista ya esta guardada y se conserva, con lo que haya ahora en la caja. */
export function saveChatDraft(account: string, chat: string, draft: string) {
  const saved = states.get(`${account}:${chat}`);
  if (draft.trim() || saved?.view) saveChatViewState(account, chat, { ...saved, draft });
}
export function olvidarChatsDeCuenta(account: string) {
  olvidadas.add(account);
  for (const key of states.keys()) if (key.startsWith(`${account}:`)) states.delete(key);
}
