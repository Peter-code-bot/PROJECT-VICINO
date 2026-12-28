/**
 * Un enlace que no debe sacar a nadie de su pantalla. En la app de Android, uno a VICINO se
 * abría en su lugar y se perdía lo escrito: hay que abrirlo en el navegador del teléfono.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, espia } from "../../lib/pruebas/cargar-real";

type Enlace = (props: { href: string; children: string }) => { props: { href: string; target: string; onClick: (evento: object) => void } };

async function tocar(href: string, nativa: boolean) {
  const abrir = espia<[{ url: string }]>();
  const { EnlaceExterno } = await cargarReal<{ EnlaceExterno: Enlace }>("components/comunidades/enlace-externo.tsx", {
    stubs: {
      "@capacitor/core": { Capacitor: { isNativePlatform: () => nativa, getPlatform: () => "android" } },
      "@capacitor/browser": { Browser: { open: async (opciones: { url: string }) => { abrir(opciones); } } },
    },
    globales: { window: { location: { href: "https://vicino.example/vender", origin: "https://vicino.example" } } },
  });
  let detenido = false;
  const { props } = EnlaceExterno({ href, children: "Leer" });
  props.onClick({ preventDefault: () => { detenido = true; } });
  return { href: props.href, target: props.target, detenido, abiertas: abrir.llamadas.map(([{ url }]) => url) };
}

test("en la app, una página de VICINO se abre aparte y con su dirección completa", async () => {
  const { detenido, abiertas } = await tocar("/terminos?version=1.1", true);
  assert.equal(detenido, true);
  assert.deepEqual(abiertas, ["https://vicino.example/terminos?version=1.1"]);
});

test("en la web, y con lo que ya sale de la app, es un enlace normal en otra pestaña", async () => {
  for (const [href, nativa] of [["/terminos?version=1.1", false], ["https://wa.me/5210000000000", true]] as const) {
    assert.deepEqual(await tocar(href, nativa), { href, target: "_blank", detenido: false, abiertas: [] });
  }
});
