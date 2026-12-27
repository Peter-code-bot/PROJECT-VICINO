import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

const resolver = cargarReal<typeof import("./facebook-share")>("lib/perfil/facebook-share.ts");
const share = "https://www.facebook.com/share/ABCDEFG123/";

test("permite un destino https de Facebook o el next de una pantalla de acceso", async () => {
  const { resolveFacebookShare } = await resolver;
  const location = "/login/?next=" + encodeURIComponent("https://m.facebook.com/@Mi.Tienda/");
  let count = 0;
  const result = await resolveFacebookShare(share, async () => {
    count++;
    return new Response(null, { status: 302, headers: { location } });
  });
  assert.deepEqual(result, { value: "mi.tienda" });
  assert.equal(count, 1);
});

test("solo se consultan URLs de compartir perfil admitidas", async () => {
  const { resolveFacebookShare } = await resolver;
  const unused: typeof fetch = async () => assert.fail("No debe consultar");
  assert.equal(await resolveFacebookShare("https://example.com/share/ABCDEFG123/", unused), null);
  assert.equal(await resolveFacebookShare("http://www.facebook.com/share/ABCDEFG123/", unused), null);
  for (const kind of ["p", "r", "v", "g"]) {
    const result = await resolveFacebookShare(`https://www.facebook.com/share/${kind}/ABCDEFG123/`, unused);
    assert.ok(result && "error" in result);
  }
});

test("una redirección a contenido o a otro sitio deja una guía y nunca se sigue", async () => {
  const { resolveFacebookShare } = await resolver;
  for (const location of ["https://example.com/mitienda", "/mitienda/posts/123", "/reel/123", "/share/HIJKLMN456/"]) {
    let count = 0;
    const result = await resolveFacebookShare(share, async () => {
      count++;
      return new Response(null, { status: 302, headers: { location } });
    });
    assert.ok(result && "error" in result);
    assert.equal(count, 1);
  }
});

test("un HEAD que expira devuelve instrucciones para pegar el enlace directo", async () => {
  const { resolveFacebookShare } = await resolver;
  const result = await resolveFacebookShare(share, async () => { throw new DOMException("Timeout", "TimeoutError"); });
  assert.ok(result && "error" in result);
  assert.match(result.error, /copia la dirección/);
});
