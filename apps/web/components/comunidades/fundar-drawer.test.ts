/**
 * Fundar cuando la primera respuesta se pierde: la comunidad ya existe con los
 * datos de ese primer envio, y lo que la persona cambio antes de reintentar no
 * se guardo. El aviso lo tiene que decir.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { COMMUNITY_CATEGORIES } from "@vicino/shared";
import { MENSAJE_GENERICO } from "../../lib/comunidades/errores";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

type Modulo = typeof import("./fundar-drawer");
type Datos = { nombre: string; creation_id: string; es_privada: boolean };

const CUOTA = { puede_fundar: true, motivo: null, siguiente_en: null, fundadas_vivas: 0, tope_vivas: 3 };

async function abrirCajon(respuestas: Array<() => Promise<unknown>>) {
  const enviados: Datos[] = [];
  const avisos: Array<[string, string]> = [];
  const rutas: string[] = [];
  const avisar = (tipo: string) => (texto: string) => void avisos.push([tipo, texto]);
  const pintor = pintorDeCliente();
  const { FundarDrawer } = await cargarReal<Modulo>("components/comunidades/fundar-drawer.tsx", {
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/comunidades/errores"] },
    globales: { document: { body: null, addEventListener() {}, removeEventListener() {} } },
    stubs: {
      react: { ...pintor.react, useId: () => "id", useEffect: (efecto: () => unknown) => void efecto() },
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      "next/navigation": { useRouter: () => ({ push: (ruta: string) => void rutas.push(ruta) }) },
      sonner: { toast: { success: avisar("bien"), warning: avisar("ojo"), error: avisar("mal") } },
      "@/app/(marketplace)/comunidades/actions": {
        estadoCuotaFundacion: async () => CUOTA,
        editarIdentidad: async () => ({ data: {} }),
        fundarComunidad: async (datos: Datos) => {
          enviados.push(datos);
          return respuestas[enviados.length - 1]?.();
        },
      },
    },
  });
  const cajon = pintor.montar(FundarDrawer, {
    onClose: () => void rutas.push("cerrar"),
    lat: 19.04,
    lng: -98.2,
    cuotaInicial: CUOTA,
  });
  cajon.arbol();
  const cambiar = (tipo: "input" | "select", value: string) => {
    const campo = buscarElementos(cajon.arbol(), tipo)[0]?.props as { onChange: (evento: unknown) => void };
    campo.onChange({ target: { value } });
  };
  cambiar("input", "Vecinos Torre B");
  cambiar("select", COMMUNITY_CATEGORIES[0].id);
  return {
    ...cajon,
    enviados,
    avisos,
    rutas,
    hacerPrivada: () => {
      const [interruptor] = buscarPorProp(cajon.arbol(), "aria-label", "Comunidad privada");
      (interruptor as { onCheckedChange: (activo: boolean) => void }).onCheckedChange(true);
    },
  };
}

const cortada = async () => {
  throw new TypeError("Failed to fetch");
};

test("si el primer envio si se guardo, el aviso dice que los cambios de despues no", async () => {
  const cajon = await abrirCajon([cortada, async () => ({ error: "Esta creación ya no se puede repetir." })]);
  await cajon.tocar("Fundar comunidad");
  assert.ok(textoDe(cajon.arbol()).includes(MENSAJE_GENERICO));

  cajon.hacerPrivada();
  await cajon.tocar("Fundar comunidad");
  const [primero, segundo] = cajon.enviados;
  assert.deepEqual([primero?.es_privada, segundo?.es_privada], [false, true]);
  assert.equal(segundo?.creation_id, primero?.creation_id);
  assert.deepEqual(cajon.avisos, [
    [
      "ojo",
      "Tu comunidad ya estaba creada con los datos de tu primer intento. Lo que cambiaste después no se guardó; revísala en Administrar.",
    ],
  ]);
  assert.deepEqual(cajon.rutas, ["cerrar", `/comunidades/${primero?.creation_id}`]);
});

test("otro rechazo de la base se queda en el cajon, con su motivo", async () => {
  const cajon = await abrirCajon([async () => ({ error: "Ya existe una comunidad con ese nombre por aquí." })]);
  await cajon.tocar("Fundar comunidad");
  assert.ok(textoDe(cajon.arbol()).includes("Ya existe una comunidad con ese nombre por aquí."));
  assert.deepEqual([cajon.avisos, cajon.rutas], [[], []]);
});
