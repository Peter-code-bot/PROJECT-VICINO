/**
 * El dialogo que da o quita un rol, cuando la accion no contesta.
 *
 * assignRole y removeRole lanzan si la peticion se corta y tambien si la sesion
 * vencio (requireAdmin). El dialogo no se puede cerrar mientras espera, asi que
 * un lanzamiento sin atrapar lo dejaba girando para siempre.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MENSAJE_SIN_RESPUESTA } from "../../../lib/sin-lanzar";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

type Roles = typeof import("./role-actions");

const PERSONA = "00000000-0000-4000-8000-000000000055";

async function pintar(currentRoles: string[], falla: boolean) {
  const llamadas: unknown[][] = [];
  const avisos: string[] = [];
  const refrescos: true[] = [];
  const pintor = pintorDeCliente();
  const accion =
    (nombre: string) =>
    async (...argumentos: unknown[]) => {
      llamadas.push([nombre, ...argumentos]);
      if (falla) throw new Error("Failed to fetch");
      return { success: true };
    };
  const { RoleActions } = await cargarReal<Roles>("app/admin/users/role-actions.tsx", {
    globales: { document: { body: null } },
    stubs: {
      react: pintor.react,
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      sonner: { toast: { success: (texto: string) => avisos.push(texto) } },
      "next/navigation": { useRouter: () => ({ refresh: () => refrescos.push(true) }) },
      "./actions": { assignRole: accion("assignRole"), removeRole: accion("removeRole") },
    },
  });
  const pantalla = pintor.montar(RoleActions, { userId: PERSONA, currentRoles, cuenta: "Persona de prueba" });
  const uno = (tipo: string) =>
    buscarElementos(pantalla.arbol(), tipo)[0]?.props as Record<string, (evento: unknown) => void>;
  return {
    pantalla,
    llamadas,
    avisos,
    refrescos,
    abierto: () => buscarElementos(pantalla.arbol(), "form").length === 1,
    confirmar: async () => {
      uno("input").onChange?.({ target: { value: "la-clave" } });
      uno("form").onSubmit?.({ preventDefault: () => {} });
      await new Promise((listo) => setImmediate(listo));
    },
  };
}

for (const [boton, roles, accion] of [
  ["Hacer Mod", [], "assignRole"],
  ["Quitar Mod", ["moderator"], "removeRole"],
] as const) {
  test(`«${boton}»: si la llamada se corta, el dialogo lo dice y se puede cerrar`, async () => {
    const { pantalla, llamadas, avisos, refrescos, abierto, confirmar } = await pintar([...roles], true);
    await pantalla.tocar(boton);
    await confirmar();
    assert.deepEqual(llamadas, [[accion, PERSONA, "moderator", "la-clave"]]);
    assert.ok(textoDe(pantalla.arbol()).includes(MENSAJE_SIN_RESPUESTA));
    assert.deepEqual([avisos, refrescos], [[], []], "no se da por hecho");
    await pantalla.tocar("Cancelar");
    assert.equal(abierto(), false);
  });

  test(`«${boton}»: si contesta que si, el dialogo se cierra y la lista se refresca`, async () => {
    const { pantalla, avisos, refrescos, abierto, confirmar } = await pintar([...roles], false);
    await pantalla.tocar(boton);
    await confirmar();
    assert.equal(abierto(), false);
    assert.equal(avisos.length, 1);
    assert.equal(refrescos.length, 1);
  });
}
