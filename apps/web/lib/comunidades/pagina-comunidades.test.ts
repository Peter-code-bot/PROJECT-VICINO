/**
 * /comunidades a secas manda a la seccion de Comunidades del inicio. Sin esta
 * pagina la direccion daba 404, tambien al volver de iniciar sesion.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { requiereSesion } from "../auth/acceso-invitado";
import { cargarReal } from "../pruebas/cargar-real";

test("/comunidades lleva a la seccion de Comunidades del inicio, que tambien se ve sin cuenta", async () => {
  const destinos: string[] = [];
  const pagina = await cargarReal<{ default: () => unknown }>("app/(marketplace)/comunidades/page.tsx", {
    stubs: {
      "next/navigation": {
        redirect: (ruta: string) => {
          destinos.push(ruta);
          throw new Error("NEXT_REDIRECT");
        },
      },
    },
  });
  assert.throws(() => pagina.default(), /NEXT_REDIRECT/);
  assert.deepEqual(destinos, ["/?feed=comunidades"]);
  assert.equal(requiereSesion("/?feed=comunidades"), false);
});
