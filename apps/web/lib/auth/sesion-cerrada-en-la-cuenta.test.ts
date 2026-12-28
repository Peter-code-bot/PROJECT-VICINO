/**
 * Con la sesión vencida, estas pantallas culpaban a la conexión o decían «No autenticado», y
 * repetir fallaba siempre. Ahora dicen qué pasó y dejan entrar.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../pruebas/cargar-real";
import { pintorDeCliente } from "../pruebas/pintar-cliente";

type Componente = (props: object) => unknown;
interface Boton { label: string; onClick: () => void }
interface Aviso { texto: string; boton?: Boton }

async function abrir(archivo: string, exporta: string, props: object, stubs: Record<string, object>, sesionCerrada: boolean) {
  const pintor = pintorDeCliente();
  const avisos: Aviso[] = [];
  const entrar = espia<[]>();
  const modulo = await cargarReal<Record<string, Componente>>(archivo, {
    aislarEntrada: { reales: ["@/hooks/use-optimistic-mutation", "@/lib/auth/con-tope", "@/lib/avisar-error", "@/lib/sin-lanzar", "@/lib/utils"] },
    stubs: {
      react: { ...pintor.react, useCallback: (f: unknown) => f },
      sonner: {
        toast: {
          error: (texto: string, o?: { id?: number; action?: Boton }) => {
            const aviso = { texto, boton: o?.action };
            if (o?.id) avisos[o.id - 1] = aviso;
            else avisos.push(aviso);
            return o?.id ?? avisos.length;
          },
          success: () => assert.fail("no se guardó"),
        },
      },
      "@/lib/auth/sesion-cerrada": { seCerroLaSesion: async () => sesionCerrada, irAEntrar: entrar },
      ...stubs,
    },
  });
  const pantalla = pintor.montar(modulo[exporta]!, props);
  return { pantalla, avisos, entrar };
}

const cortada = () => Promise.reject(new TypeError("Failed to fetch"));
const sinSesion = async () => ({ error: "No autenticado" });
const asentar = async () => { for (let i = 0; i < 5; i += 1) await new Promise((seguir) => setImmediate(seguir)); };

const AVISO = { id: "n1", tipo: "review", titulo: "Nueva reseña", mensaje: "", leida: false, created_at: null, data: {} };

const PANTALLAS: Record<string, (accion: () => Promise<unknown>, cerrada: boolean) => Promise<{ avisos: Aviso[]; entrar: { llamadas: unknown[] } }>> = {
  "marcar los avisos como leídos": async (accion, cerrada) => {
    const abierta = await abrir("app/(marketplace)/notificaciones/notification-list.tsx", "NotificationList", { notifications: [AVISO] }, {
      "./actions": { markAsRead: accion, markAllAsRead: accion },
      "next/navigation": { useRouter: () => ({ push: () => undefined }) },
      "@/components/layout/notification-unread-provider": {
        useNotificationUnread: () => ({ decrement: () => undefined, decrementAll: () => undefined, increment: () => undefined }),
      },
    }, cerrada);
    await abierta.pantalla.tocar("Marcar todo como leído");
    return abierta;
  },
  "quitar un guardado": async (accion, cerrada) => {
    const favoritos = espia<[string, boolean]>();
    const abierta = await abrir("app/(marketplace)/favoritos/favorito-inactivo-card.tsx", "FavoritoInactivoCard",
      { productoId: "p1", motivo: "pausado", onRemove: accion },
      { "@/components/layout/favorites-provider": { useFavorites: () => ({ setFavorite: favoritos }) } }, cerrada);
    const boton = buscarPorProp(abierta.pantalla.arbol(), "aria-label", "Quitar de favoritos")[0]!;
    await (boton.onClick as (evento: object) => Promise<void>)({ preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(favoritos.llamadas.at(-1), ["p1", true], "sigue guardada");
    assert.ok(abierta.pantalla.arbol(), "la tarjeta sigue ahí");
    return abierta;
  },
  "cambiar la foto": async (accion, cerrada) => {
    const reportarError = espia<unknown[]>();
    const abierta = await abrir("components/profile/avatar-with-upload.tsx", "AvatarWithUpload",
      { userId: "u1", currentAvatarUrl: null, displayName: "Ana", isOwnProfile: true },
      {
        "next/navigation": { useRouter: () => ({ refresh: () => assert.fail("no se guardó") }) },
        "next/dynamic": { default: () => "recortador" },
        "@/components/home/pestana-diferida": { bajarPestana: () => Object.assign(async () => null, { yaLlego: () => true }) },
        "@/lib/crop-image": { fileToDataURL: async () => "data:image/jpeg;base64,AA==" },
        "@/lib/observability/reportar": { reportarError },
        "@/lib/supabase/client": {
          createClient: () => ({ storage: { from: () => ({ upload: async () => { await accion(); return { error: new Error("sin permiso") }; } }) } }),
        },
      }, cerrada);
    const elegir = buscarElementos(abierta.pantalla.arbol(), "input")[0]!.props!.onChange as (evento: object) => Promise<void>;
    await elegir({ target: { files: [new File(["x"], "foto.jpg", { type: "image/jpeg" })] } });
    const recortador = buscarPorProp(abierta.pantalla.arbol(), "saving", false)[0]!;
    await (recortador.onSave as (foto: Blob) => Promise<void>)(new Blob(["x"]));
    assert.equal(reportarError.llamadas.length, 1);
    return abierta;
  },
};

for (const [pantalla, tocar] of Object.entries(PANTALLAS)) {
  for (const [caso, accion] of [["el servidor lo dice", sinSesion], ["la petición se cae", cortada]] as const) {
    test(`${pantalla} con la sesión cerrada lo dice y deja entrar (${caso})`, async () => {
      const { avisos, entrar } = await tocar(accion, true);
      await asentar();
      assert.equal(avisos.length, 1, "un solo aviso");
      assert.match(avisos[0]!.texto, /^Tu sesión se cerró\. Entra otra vez/);
      assert.equal(avisos[0]!.boton?.label, "Entrar");
      avisos[0]!.boton?.onClick();
      assert.equal(entrar.llamadas.length, 1);
    });
  }

  test(`${pantalla} sin conexión no manda a entrar`, async () => {
    const { avisos } = await tocar(cortada, false);
    await asentar();
    assert.equal(avisos.length, 1);
    assert.match(avisos[0]!.texto, /^No se pud/);
    assert.equal(avisos[0]!.boton, undefined);
  });
}
