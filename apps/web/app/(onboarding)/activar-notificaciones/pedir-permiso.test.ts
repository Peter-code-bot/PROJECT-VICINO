/**
 * Lo que se lee antes de que el teléfono pregunte si deja mandar avisos: qué va a sonar. Quien dice que no aquí ya solo
 * puede cambiarlo en los ajustes del teléfono, así que un recordatorio que sí suena no se puede quedar sin decir.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

test("antes de pedir el permiso se dice que suenan los recordatorios de eventos, y que lo demás espera en la campana", async () => {
  const pintor = pintorDeCliente();
  const { PedirPermiso } = await cargarReal<typeof import("./pedir-permiso")>("app/(onboarding)/activar-notificaciones/pedir-permiso.tsx", {
    stubs: { react: conEfectos(pintor.react).react, "next/navigation": { useRouter: () => ({}) } },
    aislarEntrada: { reales: [] },
  });
  const motivos = buscarElementos(pintor.montar(PedirPermiso, {}).arbol(), "li").map(textoDe);
  assert.ok(motivos.some((motivo) => /recordatorios de los eventos a los que vas/.test(motivo)), motivos.join(" "));
  assert.match(motivos.at(-1) ?? "", /Los demás avisos te esperan en la campana/);
});
