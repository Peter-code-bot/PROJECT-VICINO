/**
 * «Enlace y QR» en la ficha de quien vende: elige dónde lo va a poner, copia el enlace con ese canal y baja el
 * QR de ese mismo enlace. A quien visita no se le ofrece.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

type Hoja = typeof import("./enlace-y-qr");
type Barra = typeof import("./gallery-top-bar");

const SITIO = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";
const RUTA = "/ropa/playera-a1b2";

async function abrir({ nativa = false, estatus = "disponible", portapapeles = true, sinQr = false } = {}) {
  const copiado: string[] = [];
  const avisos: string[] = [];
  const pintor = pintorDeCliente();
  const { EnlaceYQr } = await cargarReal<Hoja>("components/product/enlace-y-qr.tsx", {
    stubs: {
      react: {
        ...pintor.react,
        // Corre el efecto cada vez que cambia lo que mira, como React.
        useEffect: (efecto: () => unknown, mira: unknown[]) => {
          const antes = (pintor.react.useRef as (inicial: unknown) => { current: unknown })(null);
          const ahora = JSON.stringify(mira);
          if (antes.current !== ahora) { antes.current = ahora; efecto(); }
        },
      },
      qrcode: { default: { toDataURL: async (texto: string) => { if (sinQr) throw new Error("no"); return `data:dibujo,${texto}`; } } },
      sonner: { toast: { success: (texto: string) => avisos.push(texto), error: (texto: string) => avisos.push(texto) } },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => nativa } },
      "@/components/comunidades/enlace-externo": { EnlaceExterno: "a" },
      "./bottom-sheet": { BottomSheet: "section" },
    },
    aislarEntrada: { reales: ["@/lib/utils", "@/lib/publicaciones/enlace-de-canal"] },
    globales: {
      window: { location: new URL(`https://vicino.test${RUTA}?from=publication`) },
      navigator: { clipboard: { writeText: async (texto: string) => { if (!portapapeles) throw new Error("no"); copiado.push(texto); } } },
    },
  });
  const hoja = pintor.montar(EnlaceYQr, { open: true, onClose: () => {}, estatus });
  const asentar = async () => { hoja.arbol(); for (let i = 0; i < 5; i++) await new Promise((listo) => setImmediate(listo)); };
  await asentar();
  return {
    copiado, avisos, asentar,
    tocar: async (boton: string) => { await hoja.tocar(boton); await asentar(); },
    texto: () => textoDe(hoja.arbol()),
    dibujo: () => buscarElementos(hoja.arbol(), "img")[0]?.props?.src,
    enlaces: () => buscarElementos(hoja.arbol(), "a").map(({ props }) => ({ href: props?.href, download: props?.download })),
  };
}

test("copia el enlace del canal elegido y el QR es de ese mismo enlace", async () => {
  const hoja = await abrir();
  await hoja.tocar("Copiar enlace");
  assert.equal(hoja.dibujo(), `data:dibujo,${SITIO}${RUTA}?utm_source=instagram`);
  await hoja.tocar("Impreso");
  await hoja.tocar("Copiar enlace");
  assert.deepEqual(hoja.copiado, [`${SITIO}${RUTA}?utm_source=instagram`, `${SITIO}${RUTA}?utm_source=impreso`]);
  assert.deepEqual(hoja.avisos, ["Enlace copiado", "Enlace copiado"]);
  assert.equal(hoja.dibujo(), `data:dibujo,${SITIO}${RUTA}?utm_source=impreso`);
  assert.deepEqual(hoja.enlaces(), [{ href: `data:dibujo,${SITIO}${RUTA}?utm_source=impreso`, download: "qr-vicino-impreso.png" }]);
});

test("en la app, el QR se abre del servidor", async () => {
  const hoja = await abrir({ nativa: true });
  await hoja.tocar("WhatsApp");
  assert.deepEqual(hoja.enlaces(), [{ href: `https://vicino.test${RUTA}/qr?canal=whatsapp`, download: undefined }]);
});

test("si algo falla lo dice, y el enlace queda a la vista", async () => {
  const hoja = await abrir({ portapapeles: false, sinQr: true });
  await hoja.tocar("Copiar enlace");
  assert.match(hoja.avisos[0] ?? "", /No se pudo copiar el enlace/);
  assert.match(hoja.texto(), /No se pudo generar el código QR\. El enlace sí funciona\./);
  assert.ok(hoja.texto().includes(`${SITIO}${RUTA}?utm_source=instagram`));
  assert.deepEqual(hoja.enlaces(), [], "sin dibujo no hay nada que descargar");
});

test("con la publicación pausada avisa que nadie la va a ver", async () => {
  assert.match((await abrir({ estatus: "pausado" })).texto(), /quien abra este enlace no la va a ver/);
  assert.doesNotMatch((await abrir()).texto(), /no la va a ver/);
});

test("dice que para ver la publicación hay que entrar", async () => {
  assert.match((await abrir()).texto(), /Para verla hay que entrar a VICINO\./);
});

test("solo se le ofrece a quien vende", async () => {
  const Opciones = () => null;
  const { GalleryTopBar } = await cargarReal<Barra>("components/product/gallery-top-bar.tsx", {
    stubs: {
      react: pintorDeCliente().react,
      "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
      "@/components/auth/muro-sesion": { useMuroSesion: () => ({ pedirSesion: () => true }) },
      "@/components/shared/publication-options-sheet": { PublicationOptionsSheet: Opciones },
    },
    aislarEntrada: { reales: [] },
  });
  const ofrece = (isOwner: boolean) => {
    const arbol = pintorDeCliente().montar(GalleryTopBar, { productId: "p1", productTitle: "Playera", isFavorite: false, isOwner, estatus: "disponible", tipo: "producto" }).arbol();
    return (buscarElementos(arbol, Opciones)[0]?.props?.options as { label: string }[]).map(({ label }) => label);
  };
  assert.ok(ofrece(true).includes("Enlace y QR"));
  assert.ok(!ofrece(false).includes("Enlace y QR"));
});
