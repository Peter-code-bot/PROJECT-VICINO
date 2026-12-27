/**
 * «Mis ventas» de quien vende, en Chrome con la página y el CSS de verdad: «Evaluar» y «Abrir chat» se ven de 24 px y se
 * tocan en 44, sin encimarse y sin que cambie nada de lo que se ve. En un teléfono y en una pantalla grande, con ventas
 * que dejan los dos enlaces juntos y otras que ponen uno debajo del otro. Son inventadas: sin cuentas y sin red.
 *
 *   pnpm exec tsx scripts/test-mis-ventas-browser.ts
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { cargarReal } from "../apps/web/lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../apps/web/lib/pruebas/supabase-falso";
import { abrir, motor } from "./lib/navegador.mjs";
import { faltaZona, zonasParaTocar } from "./lib/zona-para-tocar.mjs";

const web = path.resolve("apps/web");
const req = createRequire(path.join(web, "package.json"));
const { createElement } = req("react");
const { renderToStaticMarkup } = req("react-dom/server");

const venta = (n: number, titulo: string, mas: Fila = {}): Fila => ({
  id: `v${n}`, product_id: `p${n}`, chat_id: `c${n}`, precio_acordado: 1_250, cantidad: 1, status: "completed", seller_confirmed: true, modo_cobro: "directo",
  created_at: "2026-12-20T18:00:00Z", completed_at: "2026-12-20T19:00:00Z", terms_snapshot: null, products_services: { titulo }, buyer: { nombre: "Ana López" }, ...mas,
});
const PENDIENTE = { status: "pending_confirmation", completed_at: null, seller_confirmed: false };
const VENTAS = [
  venta(1, "Pan"),
  venta(2, "Silla plegable"),
  venta(3, "Mesa de madera con cuatro sillas y un mantel"),
  venta(4, "Bicicleta", PENDIENTE),
  venta(5, "Mesa de madera con cuatro sillas y un mantel", { ...PENDIENTE, cantidad: 12 }),
  venta(6, "Pan", { chat_id: null }),
  // El total deja tan poco lugar que un enlace queda justo debajo del otro.
  venta(7, "Pan", { cantidad: 1_200, precio_acordado: 125_000 }),
];

/** La página, con el ancho que le deja el panel de quien vende. */
async function pagina(): Promise<string> {
  const { cliente } = crearSupabaseFalso({ usuario: { id: "00000000-0000-4000-8000-0000000000b1" }, tablas: { sale_confirmations: VENTAS } });
  const { default: Ventas } = await cargarReal<{ default: () => Promise<unknown> }>("app/seller/ventas/page.tsx", {
    stubs: {
      "next/navigation": { redirect: () => assert.fail("no deberia redirigir") },
      "next/link": { default: (props: object) => createElement("a", props) },
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
  });
  return `<!doctype html><html lang="es"><meta name="viewport" content="width=device-width,initial-scale=1">
    <body><div class="px-4 sm:px-6 md:px-8 lg:px-12 py-8"><main class="min-w-0 overflow-x-clip md:p-8 lg:p-10">${renderToStaticMarkup(await Ventas())}</main></div></body></html>`;
}

async function estilos(): Promise<string> {
  const postcss = createRequire(req.resolve("@tailwindcss/postcss"))("postcss");
  const archivo = path.join(web, "app/globals.css");
  return (await postcss([req("@tailwindcss/postcss")({ base: web })]).process(await readFile(archivo, "utf8"), { from: archivo })).css;
}

/** Corre en la página. Lo que más cambia un punto de una captura a la otra, de 0 a 255. */
async function loQueCambia(capturas: string[]): Promise<number> {
  const [una, otra] = await Promise.all(capturas.map(async (captura) => {
    const imagen = new Image();
    imagen.src = `data:image/png;base64,${captura}`;
    await imagen.decode();
    const lienzo = Object.assign(document.createElement("canvas"), { width: imagen.width, height: imagen.height }).getContext("2d")!;
    lienzo.drawImage(imagen, 0, 0);
    return lienzo.getImageData(0, 0, imagen.width, imagen.height).data;
  })) as [Uint8ClampedArray, Uint8ClampedArray];
  return una.length === otra.length ? una.reduce((mayor, valor, i) => Math.max(mayor, Math.abs(valor - otra[i]!)), 0) : 255;
}

async function main(): Promise<void> {
  const [html, css] = await Promise.all([pagina(), estilos()]);
  const navegador = await abrir(motor(req("@playwright/test")));
  try {
    for (const [width, tema] of [[375, "claro"], [375, "oscuro"], [1280, "claro"], [1280, "oscuro"]] as const) {
      const ventana = await navegador.newPage({ viewport: { width, height: 900 } });
      await ventana.route("**/*", (ruta: { abort(): Promise<void> }) => ruta.abort());
      await ventana.setContent(html);
      await ventana.addStyleTag({ content: css });
      // tsx le pone __name a las funciones, y en la página no existe.
      await ventana.evaluate(`window.__name = (f) => f; document.documentElement.classList.toggle("dark", ${tema === "oscuro"})`);
      const enlaces = ventana.locator('a[href^="/historial/review"], a[href^="/chat/"]');
      assert.equal(await enlaces.count(), 11);
      if (width === 375) {
        const [evaluar, abrirChat] = (await enlaces.evaluateAll((todos: Element[]) => todos.map((enlace) => enlace.getBoundingClientRect().toJSON() as DOMRect))).slice(-2);
        assert.ok(evaluar.left === abrirChat.left && evaluar.bottom < abrirChat.top, "la última venta ya no pone un enlace debajo del otro: falta ese caso");
      }

      const zonas: ReturnType<typeof zonasParaTocar> = await enlaces.evaluateAll(zonasParaTocar);
      assert.deepEqual(faltaZona(zonas), [], `${width} ${tema}: se tocan en menos de 44 px o se enciman`);
      assert.deepEqual(zonas.filter(({ seVe }) => seVe > 24.5), [], `${width} ${tema}: se ven más grandes`);
      assert.equal(await ventana.evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `${width}: se sale de lado`);

      // Sin la zona, la pantalla es la misma: tampoco cambia el contorno de quien usa teclado. Se deja pasar lo que
      // Chrome suaviza de más o de menos en el borde de una letra, que no se distingue.
      const captura = async (): Promise<string> => {
        await enlaces.first().focus();
        return (await ventana.screenshot({ fullPage: true })).toString("base64");
      };
      const conZona = await captura();
      await enlaces.evaluateAll((todos: Element[]) => todos.forEach((enlace) => enlace.classList.remove(...[...enlace.classList].filter((clase) => clase.startsWith("after:")))));
      assert.equal(faltaZona(await enlaces.evaluateAll(zonasParaTocar)).length, 11, "sin esa zona se tocaban en 24 px");
      const cambio: number = await ventana.evaluate(loQueCambia, [conZona, await captura()]);
      assert.ok(cambio < 12, `${width} ${tema}: cambia lo que se ve, un punto hasta ${cambio} de 255`);
      console.log(`PASA ${width} ${tema}: ${zonas.length} enlaces, el menor se toca en ${Math.min(...zonas.map(({ ancho }) => ancho))} × ${Math.min(...zonas.map(({ alto }) => alto))}`);
      await ventana.close();
    }
  } finally {
    await navegador.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
