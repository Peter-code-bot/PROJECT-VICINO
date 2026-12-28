/**
 * Las cuentas se guardan en el teléfono y en la computadora: lo que Configuración dice de ellas
 * habla de «este dispositivo». Las secciones y la lista guardada son las de verdad.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { guardarCuenta, quitarCuenta, type Cuenta } from "../../lib/cuentas/boveda";
import { instalarWindowFalso } from "../../lib/cuentas/pruebas-entorno";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const LUPE = "00000000-0000-4000-8000-00000000000a";
const TIENDA = "00000000-0000-4000-8000-00000000000b";

let avisos: string[];
beforeEach(() => {
  avisos = [];
  instalarWindowFalso();
  guardarCuenta({ userId: TIENDA, email: "tienda@example.invalid", nombre: "Tienda Lupe", username: "tiendalupe", foto: null, accessToken: "acceso-b", refreshToken: "refresco-b" }, 50);
  guardarCuenta({ userId: LUPE, email: "lupe@example.invalid", nombre: "Lupe", username: null, foto: null, accessToken: "acceso-a", refreshToken: "refresco-a" }, 100);
});

/** Abre una sección de Configuración con la sesión de Lupe. */
async function abrir(archivo: string, nombre: string) {
  const pintor = pintorDeCliente();
  const ConfirmacionCuenta = () => null;
  const avisar = (texto: string) => avisos.push(texto);
  const modulo = await cargarReal<Record<string, (props: { userId: string }) => unknown>>(archivo, {
    stubs: {
      react: {
        ...pintor.react,
        useMemo: (calcular: () => unknown) => calcular(),
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      sonner: { toast: { success: avisar, error: avisar } },
      "./confirmacion-cuenta": { ConfirmacionCuenta },
      "@/components/ui/user-avatar": { UserAvatar: () => null },
      "@/hooks/use-logout": { useLogout: () => async () => ({}) },
      "@/lib/cuentas/puertos": {
        reportarCuentas: () => undefined,
        revocarCuentaGuardada: async ({ userId }: Cuenta) => ({ ok: quitarCuenta(userId) }),
      },
    },
  });
  const Seccion = modulo[nombre];
  assert.ok(Seccion, nombre);
  const pantalla = pintor.montar(Seccion, { userId: LUPE });
  return { pantalla, dialogo: () => buscarElementos(pantalla.arbol(), ConfirmacionCuenta)[0]?.props };
}

test("la lista de cuentas habla de «este dispositivo», también al quitar una y al quedar vacía", async () => {
  const { pantalla, dialogo } = await abrir("components/cuentas/cuentas-guardadas-section.tsx", "CuentasGuardadasSection");
  assert.equal(textoDe(buscarElementos(pantalla.arbol(), "h2")), "Cuentas guardadas en este dispositivo");

  const quitar = buscarPorProp(pantalla.arbol(), "aria-label", "Quitar Tienda Lupe de este dispositivo")[0];
  assert.equal(textoDe(quitar?.children), "Quitar de este dispositivo");
  (quitar?.onClick as (evento: object) => void)({ currentTarget: {} });
  assert.equal(dialogo()?.titulo, "¿Quitar Tienda Lupe?");
  assert.equal(dialogo()?.confirmar, "Quitar", "el nombre va en el título: en el botón, uno largo se sale");
  assert.match(String(dialogo()?.descripcion), /^Se cerrará solo su sesión guardada en este dispositivo\./);

  (dialogo()?.onConfirmar as () => void)();
  await new Promise(setImmediate);
  assert.deepEqual(avisos, ["Tienda Lupe ya no está en este dispositivo"]);

  quitarCuenta(LUPE);
  assert.match(textoDe(pantalla.arbol()), /No hay cuentas guardadas en este dispositivo\./);
});

test("«Cerrar sesión» dice que la otra cuenta sigue guardada en este dispositivo", async () => {
  const { pantalla } = await abrir("app/(marketplace)/configuracion/logout-section.tsx", "LogoutSection");
  await pantalla.tocar("Cerrar sesión");
  assert.match(textoDe(pantalla.arbol()), /pasarás a Tienda Lupe, que sigue guardada en este dispositivo\./);
});

test("«Salir de todas las cuentas» dice que cierra las guardadas en este dispositivo", async () => {
  const { pantalla, dialogo } = await abrir("components/cuentas/salir-de-todas-section.tsx", "SalirDeTodasSection");
  await pantalla.tocar("Salir de todas las cuentas");
  assert.equal(dialogo()?.open, true);
  assert.match(String(dialogo()?.descripcion), /^Se cerrarán las sesiones guardadas en este dispositivo\./);
});
