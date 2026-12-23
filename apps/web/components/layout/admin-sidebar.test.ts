import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";

type Barra = { items: Array<{ href: string }>; value: string | null };

async function abrir(ruta: string, banderas: { whatsapp: boolean; meta: boolean }): Promise<Barra> {
  const TabBar = () => null;
  const { AdminSidebar } = await cargarReal<{ AdminSidebar: (props: object) => unknown }>("components/layout/admin-sidebar.tsx", {
    aislarEntrada: { reales: ["@/lib/utils"] },
    stubs: {
      glisse: { TabBar },
      "next/navigation": { usePathname: () => ruta },
      "@/lib/pagos/flag": { pagosHabilitado: () => false },
      "@/lib/whatsapp/bandera": { BANDEJA_WHATSAPP_ACTIVA: banderas.whatsapp },
      "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: banderas.meta },
    },
  });
  return buscarElementos(AdminSidebar({ esAdmin: true }), TabBar)[0]?.props as unknown as Barra;
}

test("las cuentas de otras redes son una sola entrada: en el teléfono no caben más", async () => {
  const deRedes = async (banderas: { whatsapp: boolean; meta: boolean }) =>
    (await abrir("/admin", banderas)).items.map((i) => i.href).filter((h) => /whatsapp|redes/.test(h));
  assert.deepEqual(await deRedes({ whatsapp: false, meta: false }), []);
  assert.deepEqual(await deRedes({ whatsapp: true, meta: false }), ["/admin/whatsapp"]);
  assert.deepEqual(await deRedes({ whatsapp: false, meta: true }), ["/admin/redes"]);
  assert.deepEqual(await deRedes({ whatsapp: true, meta: true }), ["/admin/redes"]);
});

test("esa entrada queda marcada en las dos páginas", async () => {
  const ambas = { whatsapp: true, meta: true };
  assert.equal((await abrir("/admin/redes", ambas)).value, "/admin/redes");
  assert.equal((await abrir("/admin/whatsapp", ambas)).value, "/admin/redes");
  assert.equal((await abrir("/admin/whatsapp", { whatsapp: true, meta: false })).value, "/admin/whatsapp");
  assert.equal((await abrir("/admin/users", ambas)).value, "/admin/users");
});
