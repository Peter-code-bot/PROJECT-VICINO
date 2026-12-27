/**
 * Las acciones de servidor que también atiende una ruta de /api, para tenerlas registradas en todas las pantallas: las trae
 * el marco de la app (app/layout.tsx).
 *
 * Una acción sale hacia la pantalla en la que se está cuando le toca turno, que puede no ser la que la pidió: un mensaje que
 * espera a otro sale cuando ya se cerró el chat. Si esa pantalla no la tiene registrada, Next se la pasa a la primera
 * dirección que la tenga, y si esa es una ruta la acción no corre: el mensaje se pierde.
 *
 * Nadie llama a esta función. Con nombrarlas aquí Next las registra, y así no se cargan al abrir cada pantalla. Que no falte
 * ninguna lo revisa scripts/test-acciones-en-todas.mjs con la app ya compilada.
 */
export const accionesEnTodas = (): Promise<object>[] => [
  import("@/app/(marketplace)/actions"),
  import("@/app/(marketplace)/chat/actions"),
  import("@/app/(marketplace)/chat/sales-actions"),
  import("@/app/(marketplace)/comunidades/acciones-buscar"),
  import("@/app/(marketplace)/comunidades/acciones-eventos"),
  import("@/app/(marketplace)/comunidades/acciones-miembros"),
  import("@/app/(marketplace)/comunidades/acciones-muro"),
  import("@/app/(marketplace)/comunidades/actions"),
  import("@/app/(marketplace)/notificaciones/actions"),
  import("@/app/actions/enlaces-negocio"),
  import("@/app/actions/legal"),
  import("@/lib/atribucion/actions"),
];
