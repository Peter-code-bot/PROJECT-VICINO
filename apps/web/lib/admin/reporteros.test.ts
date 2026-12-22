import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { crearSupabaseFalso } from "../pruebas/supabase-falso";

type Modulo = typeof import("./reporteros");
type Cliente = Parameters<Modulo["reporterosPorId"]>[0];

const cargar = (): Promise<Modulo> => cargarReal<Modulo>("lib/admin/reporteros.ts");

test("un reporte de una cuenta borrada dice que la cuenta ya no existe", async () => {
  const { nombreDeReportero } = await cargar();
  assert.equal(nombreDeReportero(new Map(), null), "una cuenta eliminada");
});

test("quien sigue teniendo cuenta sale con su nombre", async () => {
  const { nombreDeReportero } = await cargar();
  const reporteros = new Map([["u1", { id: "u1", nombre: "Ana Prueba", user_id: "ana" }]]);
  assert.equal(nombreDeReportero(reporteros, "u1"), "Ana Prueba");
});

test("si hay persona pero su perfil no cargo, no se confunde con una cuenta borrada", async () => {
  const { nombreDeReportero } = await cargar();
  assert.equal(nombreDeReportero(new Map(), "u1"), "?");
});

test("reporterosPorId no pide perfiles por los reportes sin persona", async () => {
  const { reporterosPorId } = await cargar();
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "admin-1" },
    tablas: { profiles: [{ id: "u1", nombre: "Ana Prueba", user_id: "ana" }] },
  });
  const nadie = await reporterosPorId(cliente as unknown as Cliente, [null, null]);
  assert.equal(nadie.size, 0);
  assert.equal(peticiones.length, 0, "con puros reportes sin persona no hay consulta");
  const uno = await reporterosPorId(cliente as unknown as Cliente, [null, "u1", "u1"]);
  assert.deepEqual([...uno.keys()], ["u1"]);
  assert.equal(uno.get("u1")?.nombre, "Ana Prueba");
});
