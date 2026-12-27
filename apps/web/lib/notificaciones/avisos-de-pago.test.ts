/**
 * Los dos avisos de pagos en la campana: cada uno con su icono y con lo que abre. Un tipo que la campana no conoce
 * sale con el icono de un mensaje de chat y no abre nada.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";

const CreditCard = () => null;
const ShieldAlert = () => null;
const CHAT = "00000000-0000-4000-8000-000000000101";

async function abrir(aviso: object) {
  const pintor = pintorDeCliente();
  const navegar = espia<[string]>();
  const { NotificationList } = await cargarReal<{ NotificationList: (props: object) => unknown }>(
    "app/(marketplace)/notificaciones/notification-list.tsx",
    {
      stubs: {
        react: pintor.react,
        "lucide-react": { CreditCard, ShieldAlert },
        "next/navigation": { useRouter: () => ({ push: navegar }) },
        "@/hooks/use-optimistic-mutation": { useOptimisticMutation: () => ({ mutate: async () => {}, isPending: false }) },
        "@/components/layout/notification-unread-provider": { useNotificationUnread: () => ({}) },
      },
      aislarEntrada: { reales: ["@/lib/utils", "@/lib/notificaciones/destino"] },
    },
  );
  const pantalla = pintor.montar(NotificationList, { notifications: [{ id: "n1", leida: true, created_at: null, ...aviso }], esVendedor: false });
  return { ...pantalla, navegar };
}

test("un pago que cambió sale con el icono de una tarjeta y abre el chat de esa venta", async () => {
  const pantalla = await abrir({
    tipo: "aviso_de_pago", titulo: "Pago al recibir de $1,250.00", mensaje: "Se acabó el plazo para entregar.",
    data: { chat_id: CHAT, orden_id: CHAT, aviso: "pago_vencido" },
  });
  const arbol = pantalla.arbol();
  assert.equal(buscarElementos(arbol, CreditCard).length, 1);
  assert.equal(textoDe(arbol), "Pago al recibir de $1,250.00Se acabó el plazo para entregar.", "sin etiqueta: el título ya dice de qué es");
  await pantalla.tocar(pantalla.botones()[0]!);
  assert.deepEqual(pantalla.navegar.llamadas, [[`/chat/${CHAT}`]]);
});

test("una alerta de pagos dice que es de administración y abre donde se atiende", async () => {
  const pantalla = await abrir({
    tipo: "alerta_de_pago", titulo: "Un banco revisa un cobro", mensaje: "Mira hasta cuándo se puede contestar.",
    data: { alerta_id: CHAT, tipo: "contracargo" },
  });
  const arbol = pantalla.arbol();
  assert.equal(buscarElementos(arbol, ShieldAlert).length, 1);
  assert.match(textoDe(arbol), /Administración/);
  await pantalla.tocar(pantalla.botones()[0]!);
  assert.deepEqual(pantalla.navegar.llamadas, [["/admin/pagos"]]);
});
