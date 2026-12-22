/**
 * «Termina tu alta de vendedor · Publica algo» le salía a quien ya tiene publicaciones: volver a
 * encender el modo vendedor deja otra vez el alta como pendiente, y publicar la cierra una vez,
 * sin reintento si falla.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";

type Invitacion = typeof import("./invitacion-vendedor");
const cargada = cargarReal<Invitacion>("app/(marketplace)/perfil/invitacion-vendedor.tsx");

/** El cartel que se lee en Mi perfil, o null si no sale. */
async function cartel(perfil: { es_vendedor: boolean; alta_vendedor_paso: string | null }, publicaciones: object[] | undefined, error?: string) {
  const { InvitacionVendedor } = await cargada;
  const datos: Record<string, unknown> = { core: { id: "u1", ...perfil }, products: publicaciones };
  const { ProfileSession } = await cargarReal<{ ProfileSession: (props: object) => unknown }>("app/(marketplace)/perfil/profile-session.tsx", {
    aislarEntrada: { reales: ["./invitacion-vendedor"] },
    stubs: {
      "./invitacion-vendedor": { InvitacionVendedor },
      "@/components/layout/session-data-provider": {
        DataRetry: () => null,
        useSessionData: (clave: string) => {
          const parte = new URLSearchParams(clave.split("?")[1]).get("part")!;
          return { data: datos[parte], error: parte === "products" ? error : undefined, retry: () => undefined, userId: "u1" };
        },
      },
    },
  });
  const [encontrado] = buscarElementos(ProfileSession({}), InvitacionVendedor);
  assert.ok(encontrado, "Mi perfil pinta la invitación");
  const pintado = InvitacionVendedor(encontrado.props as never);
  return pintado && textoDe(pintado);
}

const A_MEDIAS = { es_vendedor: true, alta_vendedor_paso: "publicacion" };

test("quien ya publicó no lee que le falta terminar el alta", async () => {
  assert.equal(await cartel(A_MEDIAS, [{ id: "p1" }]), null);
});

test("quien activó y no ha publicado nada, sí", async () => {
  assert.match((await cartel(A_MEDIAS, [])) ?? "", /Termina tu alta de vendedor/);
});

test("sin saber si hay publicaciones no se le pide que publique", async () => {
  assert.equal(await cartel(A_MEDIAS, undefined), null);
  assert.equal(await cartel(A_MEDIAS, undefined, "No pudimos cargar tus publicaciones."), null);
});

test("quien no vende sigue viendo por dónde empezar, tarde lo que tarde lo demás", async () => {
  assert.match((await cartel({ es_vendedor: false, alta_vendedor_paso: null }, undefined)) ?? "", /Empieza a vender/);
});
