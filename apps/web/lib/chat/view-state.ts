import type { OperationCursor } from "./operations";
/** Sin `scrollTop` ni `history`, el chat abre como siempre: solo trae el borrador. */
type ChatViewState = { draft: string; expanded: string[]; scrollTop?: number; historyOpen: boolean; history?: { ids: string[]; cursor: OperationCursor | null } };
// Memory only, partitioned by authenticated account and chat. Never persist drafts to disk.
const states = new Map<string, ChatViewState>();
export function readChatViewState(account: string, chat: string) { return states.get(`${account}:${chat}`); }
/** Se repone una vez: en la siguiente entrada, ese borrador ya pudo haberse mandado. */
export function forgetChatViewState(account: string, chat: string) { states.delete(`${account}:${chat}`); }
export function saveChatViewState(account: string, chat: string, state: ChatViewState) {
  if (typeof window === "undefined") return;
  const key = `${account}:${chat}`;
  states.delete(key);
  states.set(key, state);
  if (states.size > 20) states.delete(states.keys().next().value!);
}
/** Deja un texto en la caja de un chat que se va a abrir. Lo que ya estaba a medias no se pisa. */
export function leaveChatDraft(account: string, chat: string, draft: string) {
  const previous = readChatViewState(account, chat);
  saveChatViewState(account, chat, previous ? { ...previous, draft: previous.draft || draft } : { draft, expanded: [], historyOpen: false });
}
