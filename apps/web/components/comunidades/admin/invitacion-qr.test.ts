/**
 * El codigo QR de una invitacion se abre debajo de sus botones: en un telefono quedaba detras de la barra de abajo.
 * Al aparecer se trae a la vista entero, dejando libre lo que ocupa esa barra.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";
import { reposo } from "../../../lib/pruebas/pantalla-de-comunidad";

type Componente = (props: object) => unknown;
type Gancho = (...datos: unknown[]) => unknown;
const INVITACION = { invite_id: "i1", token: "t", expira_at: "2027-01-20T00:00:00Z", max_usos: null, usos: 0, entra_directo: true, revocada_at: null };

test("al abrir el QR, la imagen y su boton quedan a la vista por encima de la barra", async () => {
  const deFila = pintorDeCliente();
  const dePanel = pintorDeCliente();
  const { react: conPanel, correr } = conEfectos(dePanel.react);
  // La fila y su panel comparten modulo, pero cada uno guarda lo suyo.
  let ganchos: Record<string, unknown> = deFila.react;
  const gancho = (nombre: string): Gancho => (...datos) => (ganchos[nombre] as Gancho)(...datos);
  const { InvitacionFilaItem } = await cargarReal<{ InvitacionFilaItem: Componente }>("components/comunidades/admin/invitacion-fila.tsx", {
    aislarEntrada: { reales: ["@/lib/comunidades/invitaciones", "@/lib/traer-a-la-vista"] },
    stubs: {
      react: { useState: gancho("useState"), useEffect: gancho("useEffect") },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => false } },
      qrcode: { default: { toDataURL: async () => "data:image/png;base64,AA==" } },
    },
  });
  const fila = deFila.montar(InvitacionFilaItem, {
    invitacion: INVITACION, nombreComunidad: "Vecinos", esPrivada: false, ahora: new Date("2026-12-28T00:00:00Z"), onRevocar: () => {},
  });
  await fila.tocar("QR");
  const panel = (fila.arbol() as { props: { children: unknown[] } }).props.children.at(-1) as { type: Componente; props: object };
  assert.equal(typeof panel?.type, "function", "se abre el panel del QR");

  ganchos = conPanel;
  const abierto = dePanel.montar(panel.type, panel.props);
  abierto.arbol();
  correr();
  await reposo();
  await reposo();
  assert.equal(buscarElementos(abierto.arbol(), "img").length, 1);
  const caja = buscarElementos(abierto.arbol(), "div")[0]?.props as { ref?: (caja: object) => void; className: string };
  const traidas: unknown[] = [];
  caja.ref?.({ scrollIntoView: (como: unknown) => traidas.push(como) });
  assert.deepEqual(traidas, [{ block: "nearest" }]);
  assert.ok(caja.className.split(" ").includes("scroll-mb-[calc(env(safe-area-inset-bottom)+7rem)]"));
});
