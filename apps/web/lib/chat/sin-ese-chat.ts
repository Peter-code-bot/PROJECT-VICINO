/**
 * A donde se va al abrir un chat que ya no existe o que no es de ninguna cuenta del
 * telefono: la lista, con el motivo (`chatError`, en chat-list.tsx). Pasa con los avisos
 * viejos: la otra persona se dio de baja y su chat se borro, pero el aviso sigue ahi.
 */
export const LISTA_SIN_ESE_CHAT = `/chat?chatError=${encodeURIComponent("Esa conversación ya no está disponible.")}`;
