/**
 * La página pública de una tienda, según quién la abre. A su dueño le salía «Contactar», que
 * intentaba abrir un chat consigo mismo y terminaba en un error.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";

const TIENDA = { id: "11111111-1111-4111-8111-111111111111", nombre: "Ana", es_vendedor: true };
const COMPRADOR = "22222222-2222-4222-8222-222222222222";

/** Los enlaces de la cabecera: lo que dicen y a dónde llevan. */
async function enlacesPara(quienMira: string | null, perfil: object = TIENDA) {
  const Link = () => null;
  const { ProfileHeader } = await cargarReal<{ ProfileHeader: (props: object) => unknown }>("app/(marketplace)/perfil/profile-header.tsx", {
    stubs: { "next/link": { default: Link } },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/utils", "@/lib/perfil/confianza", "@/lib/chat/entrada-chat", "@/lib/navigation/url-perfil-vendedor"] },
  });
  return buscarElementos(ProfileHeader({ profile: perfil, productCount: 0, isPublic: true, currentUserId: quienMira }), Link)
    .map(({ props }) => [textoDe(props?.children), props?.href]);
}

test("su dueño puede editarla, no escribirse", async () => {
  assert.deepEqual(await enlacesPara(TIENDA.id), [["Editar perfil", "/perfil/editar"]]);
  assert.deepEqual(await enlacesPara(TIENDA.id, { ...TIENDA, es_vendedor: false }), [["Editar perfil", "/perfil/editar"]]);
});

test("quien la visita puede escribirle, con cuenta o sin ella", async () => {
  assert.deepEqual(await enlacesPara(COMPRADOR), [["Mensaje", `/chat?seller=${TIENDA.id}`]]);
  assert.deepEqual(await enlacesPara(null), [["Contactar", `/chat?seller=${TIENDA.id}`]]);
});
