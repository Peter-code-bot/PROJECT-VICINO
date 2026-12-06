/**
 * Las marcas con que NavigationMetrics (components/layout/navigation-metrics.tsx)
 * mide la llegada a /chat/<id>: el tipo de pantalla y el token que dice que
 * el contenido ya esta pintado.
 *
 * El chat de otra cuenta no las pone (D15 de
 * openspec/changes/chat-multicuentas/design.md): sus tiempos son los de una
 * carga en el navegador y no deben mezclarse con los del chat de la activa.
 * Sin marca, esa navegacion se queda sin muestra de llegada; nada mas cambia.
 */
export function atributosDeNavegacion(medir: boolean, token: string | undefined): Record<string, string | undefined> {
  if (!medir) return {};
  return { "data-navigation-kind": "chat_detail", "data-navigation-ready": token };
}
