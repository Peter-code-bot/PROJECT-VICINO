/**
 * vicinomarket.com/vende: el enlace corto para invitar a quien vende. Lleva al registro, que se lo
 * dice en la tarjeta del enlace (WhatsApp) y en la pantalla, y de ahí a su alta.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Metadata } from "next";
import { WEB, cargarReal } from "../../../lib/pruebas/cargar-real";

type Pagina = { generateMetadata: (props: { searchParams?: Promise<{ next?: string | string[] }> }) => Promise<Metadata> };

async function tarjeta(next?: string | string[]): Promise<Metadata> {
  const pagina = await cargarReal<Pagina>("app/(auth)/register/page.tsx", {
    stubs: { "./register-form": { RegisterForm: () => null }, "@/lib/supabase/server": { createClient: () => assert.fail("la tarjeta no necesita la base") } },
  });
  return pagina.generateMetadata({ searchParams: Promise.resolve(next === undefined ? {} : { next }) });
}

test("el enlace corto manda al registro, y de ahí al alta de quien vende", () => {
  const reglas = readFileSync(path.join(WEB, "next.config.ts"), "utf8").replace(/\s+/g, " ");
  assert.match(reglas, /source: "\/vende", destination: "\/register\?next=\/empezar-a-vender", permanent: false/);
});

test("la tarjeta del enlace invita a vender, con su imagen", async () => {
  for (const next of ["/empezar-a-vender", "/vender", "/vender?from=/perfil"]) {
    const { title, openGraph } = await tarjeta(next);
    assert.equal(title, "Crea tu cuenta para vender", next);
    assert.equal(openGraph?.title, "Vende en VICINO", next);
    assert.match(String(openGraph?.description), /gratis/);
    assert.deepEqual(openGraph?.images, [{ url: "/og-image.jpg", width: 1200, height: 630, alt: "VICINO" }]);
  }
});

test("quien llega por otra cosa ve la tarjeta de siempre", async () => {
  for (const next of [undefined, "/", "/chat", "/vendedor/x", "/vender-algo", "//otro.example/vender", ["/vender", "/vender"]]) {
    const { title, openGraph } = await tarjeta(next);
    assert.equal(title, "Crear cuenta", String(next));
    assert.equal(openGraph, undefined, String(next));
  }
});
