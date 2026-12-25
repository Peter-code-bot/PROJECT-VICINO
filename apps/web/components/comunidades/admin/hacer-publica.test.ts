/** Hacer publica una comunidad cancela las solicitudes sin avisar a nadie: antes se pregunta. */
import assert from "node:assert/strict";
import test from "node:test";
import { COMUNIDAD, cortada, pantalla, reposo, type Props } from "../../../lib/pruebas/pantalla-de-comunidad";

async function administrar(cola: () => Promise<unknown>) {
  const cambios: unknown[] = [];
  const panel = await pantalla(
    "admin/admin-panel.tsx",
    "AdminPanel",
    {
      detalle: { id: COMUNIDAD, nombre: "Vecinos", descripcion: "", mi_rol: "owner", es_privada: true },
      centro: null, solicitudes: { items: [], cursor: null }, miembros: { items: [], cursor: null }, miUserId: "yo", topeModeradores: 5,
      invitaciones: { items: [] }, eventos: { items: [] },
    },
    {
      cargarSolicitudes: cola,
      editarVisibilidad: async (cambio: { es_privada: boolean }) => {
        cambios.push(cambio);
        return { data: { es_privada: cambio.es_privada } };
      },
    },
    { stubs: { "./use-padron": { usePadron: () => ({}) } } },
  );
  const pregunta = () => panel.uno("confirmar", "Hacer pública") as Props & { onConfirmar: () => void; onOpenChange: (v: boolean) => void };
  const cambiar = async () => {
    panel.uno("role", "switch").onClick?.();
    await reposo();
  };
  return { ...panel, cambios, pregunta, cambiar };
}
const enCola = (cuantas: number, nextCursor: object | null = null) => async () => ({
  items: Array.from({ length: cuantas }, (_, i) => ({ id: `s${i}` })),
  nextCursor,
});

test("con una solicitud en cola pregunta, y «Responder antes» no cambia nada", async () => {
  const p = await administrar(enCola(1));
  await p.cambiar();
  assert.equal(p.pregunta().open, true);
  assert.equal(p.pregunta().titulo, "Hay 1 solicitud por responder");
  assert.equal(p.pregunta().cancelar, "Responder antes");
  p.pregunta().onOpenChange(false);
  assert.equal(p.pregunta().open, false);
  assert.deepEqual(p.cambios, []);
  assert.equal(p.uno("role", "switch")["aria-checked"], true);
});

test("al confirmar se hace publica", async () => {
  const p = await administrar(enCola(30, { id: "s29" }));
  await p.cambiar();
  assert.equal(p.pregunta().titulo, "Hay 30 o más solicitudes por responder");
  p.pregunta().onConfirmar();
  await reposo();
  assert.deepEqual(p.cambios, [{ community_id: COMUNIDAD, es_privada: false }]);
  assert.equal(p.pregunta().open, false);
  assert.equal(p.uno("role", "switch")["aria-checked"], false);
});

test("sin solicitudes no pregunta nada", async () => {
  const p = await administrar(enCola(0));
  await p.cambiar();
  assert.equal(p.cambios.length, 1);
  assert.equal(p.pregunta().open, false);
});

test("si no se pudo revisar la cola, sigue privada y lo dice", async () => {
  const p = await administrar(cortada);
  await p.cambiar();
  assert.deepEqual(p.cambios, []);
  assert.deepEqual(p.avisos, [["mal", "No se pudieron revisar las solicitudes. La comunidad sigue privada; inténtalo de nuevo."]]);
  assert.equal(p.uno("role", "switch").disabled, false);
});
