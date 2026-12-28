/**
 * El recordatorio de un evento se ve en la campana como los demás avisos de eventos. Un tipo
 * que la campana no conoce sale con el icono de un mensaje de chat y no abre nada.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";

const CalendarDays = () => null;
const [COMUNIDAD, EVENTO] = ["00000000-0000-4000-8000-000000000201", "00000000-0000-4000-8000-000000000202"];
const AVISO = {
  id: "n1", tipo: "comunidad_evento_recordatorio", titulo: "Recordatorio: Limpieza del parque",
  mensaje: "Mañana, sábado 26, a las 6:00 p.m. en Parque del barrio",
  data: { community_id: COMUNIDAD, event_id: EVENTO, accion: "recordatorio_1d" }, leida: true, created_at: null,
};

test("el recordatorio de un evento sale con el icono y la etiqueta de un evento, y al tocarlo lo abre", async () => {
  const pintor = pintorDeCliente();
  const abiertas: string[] = [];
  const { NotificationList } = await cargarReal<{ NotificationList: (props: object) => unknown }>(
    "app/(marketplace)/notificaciones/notification-list.tsx",
    {
      stubs: {
        react: pintor.react,
        "next/navigation": { useRouter: () => ({ push: (ruta: string) => { abiertas.push(ruta); } }) },
        "lucide-react": { CalendarDays },
        "@/hooks/use-optimistic-mutation": { useOptimisticMutation: () => ({ mutate: async () => {}, isPending: false }) },
        "@/components/layout/notification-unread-provider": { useNotificationUnread: () => ({}) },
      },
      aislarEntrada: { reales: ["@/lib/utils", "@/lib/notificaciones/destino"] },
    },
  );
  const arbol = pintor.montar(NotificationList, { notifications: [AVISO] }).arbol();
  assert.match(textoDe(arbol), /Recordatorio: Limpieza del parque.*Evento.*Mañana, sábado 26, a las 6:00 p\.m\. en Parque del barrio/);
  assert.equal(buscarElementos(arbol, CalendarDays).length, 1);

  for (const { props } of buscarElementos(arbol, "button")) (props?.onClick as () => void)();
  assert.deepEqual(abiertas, [`/comunidades/${COMUNIDAD}/eventos/${EVENTO}`]);
});
