/** La lista de quién puede conectar sus redes, y la página del panel donde vive: con qué interruptores existen. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const REDES = ["instagram", "messenger", "whatsapp"] as const;
/** La ventana de Meta de las tres, configurada. */
const VENTANAS = { META_LOGIN_CONFIG_INSTAGRAM: "400000000000004", META_LOGIN_CONFIG_MESSENGER: "200000000000002", META_LOGIN_CONFIG_WHATSAPP: "900000000000009" };

for (const [conectar, meta, whatsapp, lista, pagina] of [
  [false, false, false, false, false],
  // «Mis redes» sola no conecta nada: cada red pide su bandeja.
  [true, false, false, false, false],
  [false, false, true, false, false],
  // La página es también la de las cuentas de Instagram y Messenger.
  [false, true, false, false, true],
  [false, true, true, false, true],
  [true, true, false, true, true],
  [true, false, true, true, true],
  [true, true, true, true, true],
] as const) {
  const caso = Object.entries({ "«Mis redes»": conectar, "Instagram y Messenger": meta, WhatsApp: whatsapp }).filter(([, puesta]) => puesta).map(([cual]) => cual).join(", ");
  test(`${caso || "todo apagado"}: ${lista ? "sale la lista" : pagina ? "la página, sin la lista" : "nada"}`, async () => {
    const stubs = {
      "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: meta },
      "@/lib/redes/bandera-conectar": { CONECTAR_REDES_ACTIVO: conectar },
      "@/lib/whatsapp/bandera": { BANDEJA_WHATSAPP_ACTIVA: whatsapp },
    };
    const { LISTA_DE_TIENDAS_ACTIVA, PANEL_DE_REDES_ACTIVO } = await cargarReal<typeof import("./bandera-lista")>("lib/redes/bandera-lista.ts", { stubs });
    assert.deepEqual([LISTA_DE_TIENDAS_ACTIVA, PANEL_DE_REDES_ACTIVO], [lista, pagina]);
    // Es lo mismo que decide si alguna red se puede conectar.
    const { configuracionDeLaVentana } = await cargarReal<typeof import("./config")>("lib/redes/config.ts", { stubs });
    assert.equal(LISTA_DE_TIENDAS_ACTIVA, conectar && REDES.some((red) => configuracionDeLaVentana(red, VENTANAS) !== null));
  });
}
