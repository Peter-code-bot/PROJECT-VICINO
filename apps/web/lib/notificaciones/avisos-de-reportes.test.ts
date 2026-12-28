/**
 * Los avisos de reportes en la campana. A quien reportó se le dice que ya se revisó, con su icono y sin abrir nada: ni
 * lo que reportó ni lo que se decidió. A administración, que hay algo urgente (20261231006800): abre donde se atiende.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";

const Flag = () => null;
const ShieldAlert = () => null;
const ChevronRight = () => null;

async function abrir(aviso: object) {
  const pintor = pintorDeCliente();
  const navegar = espia<[string]>();
  const { NotificationList } = await cargarReal<{ NotificationList: (props: object) => unknown }>(
    "app/(marketplace)/notificaciones/notification-list.tsx",
    {
      stubs: {
        react: pintor.react,
        "lucide-react": { Flag, ShieldAlert, ChevronRight },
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

test("lo urgente de moderación dice que es de administración y abre la cola crítica", async () => {
  const pantalla = await abrir({
    tipo: "moderacion_urgente", titulo: "Hay algo urgente por revisar", mensaje: "Ábrelo para ver qué es y qué hacer.", data: {},
  });
  const arbol = pantalla.arbol();
  assert.equal(buscarElementos(arbol, ShieldAlert).length, 1);
  assert.equal(textoDe(arbol), "Hay algo urgente por revisarAdministraciónÁbrelo para ver qué es y qué hacer.");
  await pantalla.tocar(pantalla.botones()[0]!);
  assert.deepEqual(pantalla.navegar.llamadas, [["/admin/moderation/critical"]]);
});

test("«Ya revisamos tu reporte» sale con una bandera y al tocarlo no abre nada", async () => {
  const pantalla = await abrir({
    tipo: "reporte_revisado", titulo: "Ya revisamos tu reporte", mensaje: "Gracias por avisar.", data: {},
  });
  const arbol = pantalla.arbol();
  assert.equal(buscarElementos(arbol, Flag).length, 1);
  assert.equal(buscarElementos(arbol, ChevronRight).length, 0, "sin la flecha de los que llevan a otra pantalla");
  assert.equal(textoDe(arbol), "Ya revisamos tu reporteGracias por avisar.");
  await pantalla.tocar(pantalla.botones()[0]!);
  assert.deepEqual(pantalla.navegar.llamadas, []);
});
