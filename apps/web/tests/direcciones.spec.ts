/** Direcciones que abre cualquiera sin cuenta, pedidas a la app compilada. Corre junto a la primera visita. */
import { expect, test } from "@playwright/test";

const APP = "http://localhost:4555";

test("una direccion con una letra codificada abre su pagina de siempre", async ({ page, request }) => {
  const salto = await request.get(`${APP}/termino%73?de=%2Fperfil&a=1`, { maxRedirects: 0 });
  expect(salto.status()).toBe(308);
  expect(new URL(salto.headers().location ?? "", APP).href).toBe(`${APP}/terminos?de=%2Fperfil&a=1`);

  const respuesta = await page.goto(`${APP}/termino%73`);
  expect(respuesta?.status()).toBe(200);
  expect(page.url()).toBe(`${APP}/terminos`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("security.txt se lee sin cuenta", async ({ request }) => {
  const respuesta = await request.get(`${APP}/.well-known/security.txt`, { maxRedirects: 0 });
  expect(respuesta.status()).toBe(200);
  expect(respuesta.headers()["content-type"]).toBe("text/plain; charset=utf-8");
  expect(await respuesta.text()).toMatch(/^Contact: mailto:\S+@\S+\nExpires: \S+Z\n/);
});
