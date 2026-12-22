/**
 * El aviso de una oferta recibida se ve como un trato. Un tipo que la campana no conoce
 * sale con el icono de un mensaje de chat.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";

const Handshake = () => null;
const AVISO = {
  id: "n1", tipo: "solicitud_oferta", titulo: "Nueva oferta", mensaje: 'Recibiste una oferta en "Busco silla"',
  data: { request_id: "00000000-0000-4000-8000-000000000101" }, leida: false, created_at: null,
};

test("una oferta recibida sale con el icono de un trato, no con el de un mensaje", async () => {
  const pintor = pintorDeCliente();
  const { NotificationList } = await cargarReal<{ NotificationList: (props: object) => unknown }>(
    "app/(marketplace)/notificaciones/notification-list.tsx",
    {
      stubs: {
        react: pintor.react,
        "lucide-react": { Handshake },
        "@/hooks/use-optimistic-mutation": { useOptimisticMutation: () => ({ mutate: async () => {}, isPending: false }) },
        "@/components/layout/notification-unread-provider": { useNotificationUnread: () => ({}) },
      },
      aislarEntrada: { reales: ["@/lib/utils", "@/lib/notificaciones/destino"] },
    },
  );
  const arbol = pintor.montar(NotificationList, { notifications: [AVISO] }).arbol();
  assert.match(textoDe(arbol), /Nueva oferta.*Recibiste una oferta en "Busco silla"/);
  assert.equal(buscarElementos(arbol, Handshake).length, 1);
});
