/**
 * La hermana de columna-de-la-ficha.test.ts, para el teléfono. Ahí los controles de la foto cuelgan de una franja
 * fija (`sticky z-30`), que encierra la capa de lo que lleva dentro; los botones de abajo van después, con la misma
 * capa, y les quedaban encima a las hojas: «Copiar enlace» abría «Ver como visitante». Por eso las hojas que abre
 * la barra se pintan en body.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

type Barra = typeof import("./gallery-top-bar");
type Opcion = { label: string; onSelect: () => void };

const Opciones = () => null;
const Enlace = () => null;
const Reporte = () => null;
const CUERPO = { nombre: "body" };

async function barra({ isOwner = true, llega = true, lenta = false } = {}) {
  const avisos: string[] = [];
  const enBody: unknown[] = [];
  let falla = !llega;
  const pintor = pintorDeCliente();
  const avisar = (tipo: string) => (texto: string, { id }: { id?: string } = {}) => {
    avisos.push(`${tipo}: ${texto}${id ? ` (en lugar de ${id})` : ""}`);
    return "aviso-1";
  };
  const { GalleryTopBar } = await cargarReal<Barra>("components/product/gallery-top-bar.tsx", {
    stubs: {
      react: pintor.react,
      "react-dom": { createPortal: (nodo: unknown, donde: unknown) => { assert.equal(donde, CUERPO); enBody.push(nodo); return null; } },
      "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
      sonner: { toast: { loading: avisar("carga"), error: avisar("mal"), dismiss: (id: string) => avisos.push(`quita ${id}`) } },
      "@/components/auth/muro-sesion": { useMuroSesion: () => ({ pedirSesion: () => true }) },
      "@/components/shared/publication-options-sheet": { PublicationOptionsSheet: Opciones },
      "@/components/moderation/report-modal": { ReportModal: Reporte },
      "./enlace-y-qr": { get EnlaceYQr() { if (falla) throw new Error("ChunkLoadError"); return Enlace; } },
    },
    aislarEntrada: { reales: [] },
    globales: {
      document: { body: CUERPO },
      setTimeout: (accion: () => void) => { if (lenta) accion(); return 1; },
      clearTimeout: () => {},
    },
  });
  const pintada = pintor.montar(GalleryTopBar, { productId: "p1", productTitle: "Playera", isFavorite: false, isOwner, estatus: "disponible", tipo: "producto" });
  const pintar = () => { enBody.length = 0; return pintada.arbol(); };
  return {
    avisos,
    vuelveLaRed: () => { falla = false; },
    async elegir(opcion: string) {
      const lista = buscarElementos(pintar(), Opciones)[0]?.props?.options as Opcion[];
      lista.find(({ label }) => label === opcion)!.onSelect();
      for (let i = 0; i < 5; i++) await new Promise((listo) => setImmediate(listo));
    },
    /** Las hojas que quedan en body, y las que se quedaron dentro de la barra. */
    hojas(pieza: unknown) {
      const arbol = pintar();
      return { enBody: buscarElementos(enBody, pieza).map(({ props }) => props?.open), enLaBarra: buscarElementos(arbol, pieza).length };
    },
  };
}

test("«Enlace y QR» se pinta en body, no dentro de la franja fija", async () => {
  const ficha = await barra();
  assert.deepEqual(ficha.hojas(Enlace), { enBody: [], enLaBarra: 0 }, "cerrada no pide su código");
  await ficha.elegir("Enlace y QR");
  assert.deepEqual(ficha.hojas(Enlace), { enBody: [true], enLaBarra: 0 });
  assert.deepEqual(ficha.avisos, [], "con buena red abre sin avisos");
});

test("reportar, para quien visita, también", async () => {
  const ficha = await barra({ isOwner: false });
  await ficha.elegir("Reportar publicación");
  assert.deepEqual(ficha.hojas(Reporte), { enBody: [true], enLaBarra: 0 });
});

test("con mala red enseña que está abriendo, y si no llega lo dice y se puede volver a tocar", async () => {
  const lenta = await barra({ lenta: true });
  await lenta.elegir("Enlace y QR");
  assert.deepEqual(lenta.avisos, ["carga: Abriendo enlace y QR…", "quita aviso-1"]);

  const cortada = await barra({ llega: false, lenta: true });
  await cortada.elegir("Enlace y QR");
  assert.deepEqual(cortada.avisos.slice(1), ["mal: No se pudo abrir. Revisa tu conexión e inténtalo de nuevo. (en lugar de aviso-1)"]);
  assert.deepEqual(cortada.hojas(Enlace), { enBody: [], enLaBarra: 0 });
  cortada.vuelveLaRed();
  await cortada.elegir("Enlace y QR");
  assert.deepEqual(cortada.hojas(Enlace).enBody, [true]);
});

test("las hojas que van a body tapan la barra de navegación, que también está en body", async () => {
  assert.match(await readFile(new URL("./bottom-sheet.tsx", import.meta.url), "utf8"), /zIndex = 60/);
  assert.match(await readFile(new URL("../moderation/report-modal.tsx", import.meta.url), "utf8"), /fixed inset-0 z-\[60\]/);
});
