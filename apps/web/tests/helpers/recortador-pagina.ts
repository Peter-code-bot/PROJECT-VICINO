/**
 * La pagina de recortador-isolated.spec.ts: los recortadores reales de la app, empaquetados como en
 * avisar-error-isolated.spec.ts, con el CSS de la app y con su politica de seguridad de contenido.
 *
 * Va aparte de la prueba para poder empaquetarla tambien sin navegador y ver que compila.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { NextConfig } from "next";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import type { Area, Caja, Rejilla, Tamano } from "../../lib/pruebas/recorte-en-pantalla";

const web = path.resolve(__dirname, "..", "..");
const requireLocal = createRequire(path.join(web, "package.json"));

/** Lo que se ve del recortador abierto; `marco` es null mientras no lo ha pintado. */
export interface Lectura {
  medio: Caja;
  marco: Caja | null;
  /** El cuadro negro donde vive el recorte. */
  cuadro: Caja;
  natural: Tamano;
  /** La foto ya esta decodificada, o el video ya esta detenido en su fotograma de portada. */
  cargado: boolean;
}

/** Una imagen que salio de la pagina. */
export interface Archivo {
  tipo: string;
  base64: string;
}

/** Lo que paso en la pagina desde que se abrio. */
export interface Informe {
  /** Cada llamada a las funciones de lib/crop-image.ts que cortan, con el area que recibieron. */
  cortes: Array<{ funcion: string; origen: string; area: Area }>;
  /** Lo que el recortador entrego al aceptar. */
  entregas: Array<{ tipo: string; imagen: Archivo | null; mismoArchivo?: boolean; segundoPortada?: number }>;
  /** Lo que la foto de perfil mando a guardar. */
  subidas: Array<{ cubeta: string; ruta: string; opciones: unknown; imagen: Archivo }>;
  fotosGuardadas: number;
  cancelados: number;
  /** Avisos flotantes y los que la foto de perfil le pasa a su pantalla. */
  avisos: string[];
  /** Errores mandados a reportar. */
  reportes: string[];
}

/** Un medio inventado: su tamano y la rejilla de colores que lo cubre. */
export interface Dibujo extends Tamano {
  rejilla: Rejilla;
}

export type Ensayo = Window & {
  /** Lo que la politica de contenido rechazo; lo anota un guion que corre antes que la pagina. */
  violaciones: string[];
  recorte: {
    abrirPublicarFoto(base64: string, nombre: string): Promise<void>;
    abrirPublicarVideo(dibujo: Dibujo, paleta: ReadonlyArray<readonly number[]>): Promise<void>;
    abrirPerfilRedondo(base64: string, nombre: string): Promise<void>;
    montarPerfilConRecorte(): void;
    medir(): Lectura | null;
    siguienteCuadro(): Promise<void>;
    informe(): Promise<Informe>;
  };
};

const SUSTITUTOS: Record<string, string> = {
  // Las funciones que cortan son las de verdad; aqui solo se anota con que area las llama cada recortador.
  "@/lib/crop-image": `
    import * as real from "./lib/crop-image";
    const anotar = (funcion, origen, area) => window.recorte.cortes.push({
      funcion, origen: String(origen).slice(0, 15), area: { x: area.x, y: area.y, width: area.width, height: area.height },
    });
    export const fileToDataURL = real.fileToDataURL;
    export function getCroppedBlob(origen, area, ...resto) {
      anotar("getCroppedBlob", origen, area);
      return real.getCroppedBlob(origen, area, ...resto);
    }
    export function getCroppedProductBlob(origen, area, ...resto) {
      anotar("getCroppedProductBlob", origen, area);
      return real.getCroppedProductBlob(origen, area, ...resto);
    }`,
  sonner: `
    const anotar = (tipo) => (texto) => { window.recorte.avisos.push(tipo + ": " + texto); };
    export const toast = Object.assign(anotar("aviso"), {
      error: anotar("error"), success: anotar("listo"), info: anotar("info"), warning: anotar("advertencia"),
    });`,
  // Como next/dynamic con ssr: false: primero lo que diga loading, y el componente cuando llega.
  "next/dynamic": `
    import { useEffect, useState } from "react";
    export default function dynamic(cargar, opciones = {}) {
      return function Diferido(props) {
        const [Componente, setComponente] = useState(null);
        useEffect(() => {
          let montado = true;
          cargar().then((modulo) => { if (montado) setComponente(() => modulo.default ?? modulo); });
          return () => { montado = false; };
        }, []);
        if (Componente) return <Componente {...props} />;
        const Cargando = opciones.loading;
        return Cargando ? <Cargando /> : null;
      };
    }`,
  "@/lib/observability/reportar": `
    export const reportarError = (error) => { window.recorte.reportes.push(String(error?.message ?? error)); };
    export const reportarMensaje = (mensaje) => { window.recorte.reportes.push(String(mensaje)); };`,
  // Un almacen que se queda con lo que le suben y lo devuelve como direccion local, que la politica si deja pintar.
  "@/lib/supabase/client": `
    export const createClient = () => ({
      auth: { getUser: async () => ({ data: { user: { id: "persona-de-prueba" } } }) },
      storage: {
        from: (cubeta) => ({
          upload: async (ruta, blob, opciones) => {
            window.recorte.subidas.push({ cubeta, ruta, opciones, blob });
            return { error: null };
          },
          getPublicUrl: (ruta) => ({
            data: { publicUrl: URL.createObjectURL(window.recorte.subidas.find((subida) => subida.ruta === ruta).blob) },
          }),
        }),
      },
    });`,
};

const ENTRADA = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { ProductMediaCropper } from "./components/product/product-media-cropper";
  import { AvatarCropperModal } from "./components/profile/avatar-cropper-modal";
  import { AvatarInlineUpload } from "./components/profile/avatar-inline-upload";
  import { fileToDataURL } from "./lib/crop-image";
  import { prepareProductImage } from "./lib/media/prepare-product-image";

  const ensayo = { cortes: [], entregas: [], subidas: [], fotosGuardadas: 0, cancelados: 0, avisos: [], reportes: [], videoOriginal: null };
  window.recorte = ensayo;

  const archivoDe = (base64, nombre, tipo) =>
    new File([Uint8Array.from(atob(base64), (letra) => letra.charCodeAt(0))], nombre, { type: tipo });

  /** Un video corto de una rejilla de colores quieta. Devuelve el archivo que elegiria la persona. */
  async function grabarVideo({ ancho, alto, rejilla }, paleta) {
    const lienzo = document.createElement("canvas");
    lienzo.width = ancho;
    lienzo.height = alto;
    const pincel = lienzo.getContext("2d");
    const color = (lugar, baja = 0) => {
      const [rojo, verde, azul] = paleta[lugar];
      return "rgb(" + Math.max(0, rojo - baja) + "," + Math.max(0, verde - baja) + "," + Math.max(0, azul - baja) + ")";
    };
    let cuadros = 0;
    const pintar = () => {
      const anchoDeCelda = ancho / rejilla.columnas;
      const altoDeCelda = alto / rejilla.filas;
      for (let fila = 0; fila < rejilla.filas; fila++) {
        for (let columna = 0; columna < rejilla.columnas; columna++) {
          pincel.fillStyle = color(rejilla.colores[fila * rejilla.columnas + columna]);
          pincel.fillRect(Math.round(columna * anchoDeCelda), Math.round(fila * altoDeCelda), Math.ceil(anchoDeCelda), Math.ceil(altoDeCelda));
        }
      }
      // Un lienzo que no cambia no manda cuadros a la grabadora: en la esquina, dos pixeles alternan un tono casi igual.
      pincel.fillStyle = color(rejilla.colores[0], (cuadros++ % 2) * 8);
      pincel.fillRect(0, 0, 2, 2);
    };
    pintar();
    const tipo = ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm"].find((uno) => MediaRecorder.isTypeSupported(uno));
    if (!tipo) throw new Error("este navegador no graba video webm");
    const flujo = lienzo.captureStream(30);
    const grabadora = new MediaRecorder(flujo, { mimeType: tipo, videoBitsPerSecond: 2500000 });
    const trozos = [];
    grabadora.ondataavailable = (evento) => { if (evento.data.size > 0) trozos.push(evento.data); };
    const alParar = new Promise((listo, fallo) => {
      grabadora.onstop = () => listo();
      grabadora.onerror = (evento) => fallo(evento.error ?? new Error("la grabadora de video fallo"));
    });
    grabadora.start();
    const inicio = performance.now();
    await new Promise((listo) => {
      const reloj = setInterval(() => {
        pintar();
        if (performance.now() - inicio < 800) return;
        clearInterval(reloj);
        listo();
      }, 33);
    });
    grabadora.stop();
    await alParar;
    flujo.getTracks().forEach((pista) => pista.stop());
    if (trozos.length === 0) throw new Error("la grabadora no entrego ningun cuadro");
    return new File(trozos, "video-de-prueba.webm", { type: "video/webm" });
  }

  /** Como product-form.tsx: una cola, aqui de un solo archivo, que avanza al recortar o al cancelar. */
  function Publicar({ medio }) {
    const [cola, setCola] = useState([medio]);
    const actual = cola[0] ?? null;
    const avanzar = () => {
      if (actual) URL.revokeObjectURL(actual.src);
      setCola([]);
    };
    return (
      <ProductMediaCropper
        open={cola.length > 0}
        mediaSrc={actual?.src ?? null}
        mediaType={actual?.esVideo ? "video" : "image"}
        originalFile={actual?.archivo}
        onCancel={() => { ensayo.cancelados += 1; avanzar(); }}
        onCropComplete={(resultado) => { ensayo.entregas.push(resultado); avanzar(); }}
      />
    );
  }

  /** Como avatar-with-upload.tsx, sin la subida: el corte se queda aqui. */
  function PerfilRedondo({ foto }) {
    const [src, setSrc] = useState(foto);
    const [guardando, setGuardando] = useState(false);
    return (
      <AvatarCropperModal
        open={src !== null}
        imageSrc={src}
        saving={guardando}
        onCancel={() => { ensayo.cancelados += 1; setSrc(null); }}
        onSave={async (blob) => {
          setGuardando(true);
          ensayo.entregas.push({ type: "image", blob });
          setSrc(null);
          setGuardando(false);
        }}
      />
    );
  }

  /** La foto de perfil de completar-perfil, de editar perfil y del alta de vendedor: elige, recorta y sube. */
  function PerfilConRecorte() {
    const [foto, setFoto] = useState("");
    return (
      <AvatarInlineUpload
        initial="A"
        avatarUrl={foto}
        conRecorte
        onUploadSuccess={(url) => { ensayo.fotosGuardadas += 1; setFoto(url); }}
        onError={(aviso) => { if (aviso) ensayo.avisos.push("foto de perfil: " + aviso); }}
      />
    );
  }

  const raiz = createRoot(document.getElementById("root"));

  ensayo.abrirPublicarFoto = async (base64, nombre) => {
    const archivo = archivoDe(base64, nombre, "image/png");
    // Lo que hace handleImageSelect antes de abrir el recortador: una vista JPEG acotada, por direccion blob.
    const vista = await prepareProductImage(archivo);
    raiz.render(<Publicar medio={{ archivo, src: URL.createObjectURL(vista), esVideo: false }} />);
  };
  /** Si el navegador lee el archivo, cuadro incluido. No tiene plazo: el de la prueba corta si no contesta. */
  const seLee = (archivo) => new Promise((listo) => {
    const video = document.createElement("video");
    const direccion = URL.createObjectURL(archivo);
    const acabar = (si) => {
      video.onloadeddata = video.onerror = null;
      // Se suelta antes de quitarle la direccion: si siguiera leyendo, dejaria un error en la consola.
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(direccion);
      listo(si);
    };
    video.onloadeddata = () => acabar(true);
    video.onerror = () => acabar(false);
    video.muted = true;
    video.preload = "auto";
    video.src = direccion;
  });

  ensayo.abrirPublicarVideo = async (dibujo, paleta) => {
    // El recortador se cierra solo si en 6 s no lee el video. Con la maquina cargada, preparar con que
    // leer el primero tarda mas, y a veces la grabadora entrega uno sin cuadros: se arregla antes de abrirlo.
    let archivo = await grabarVideo(dibujo, paleta);
    for (let otras = 2; otras > 0 && !(await seLee(archivo)); otras--) archivo = await grabarVideo(dibujo, paleta);
    ensayo.videoOriginal = archivo;
    raiz.render(<Publicar medio={{ archivo, src: URL.createObjectURL(archivo), esVideo: true }} />);
  };
  ensayo.abrirPerfilRedondo = async (base64, nombre) => {
    // Lo que hace handleFileSelect de avatar-with-upload.tsx: la foto tal cual, por direccion data.
    const foto = await fileToDataURL(archivoDe(base64, nombre, "image/png"));
    raiz.render(<PerfilRedondo foto={foto} />);
  };
  ensayo.montarPerfilConRecorte = () => raiz.render(<PerfilConRecorte />);

  const caja = (nodo) => {
    const { x, y, width, height } = nodo.getBoundingClientRect();
    return { x, y, ancho: width, alto: height };
  };
  ensayo.medir = () => {
    const dialogo = document.querySelector('[role="dialog"]');
    const foto = dialogo?.querySelector("img") ?? null;
    const video = dialogo?.querySelector("video") ?? null;
    const medio = foto ?? video;
    const cuadro = medio?.parentElement;
    if (!medio || !cuadro) return null;
    // El marco del recorte es lo otro que el recortador pinta junto al medio; no se busca por sus clases.
    const marco = [...cuadro.children].find((nodo) => nodo !== medio);
    return {
      medio: caja(medio),
      marco: marco ? caja(marco) : null,
      cuadro: caja(cuadro),
      natural: foto ? { ancho: foto.naturalWidth, alto: foto.naturalHeight } : { ancho: video.videoWidth, alto: video.videoHeight },
      cargado: foto
        ? foto.complete && foto.naturalWidth > 0
        : video.videoWidth > 0 && video.readyState >= 2 && video.paused && !video.seeking,
    };
  };
  ensayo.siguienteCuadro = () => new Promise((listo) => requestAnimationFrame(() => requestAnimationFrame(() => listo())));

  const enBase64 = (blob) => new Promise((listo, fallo) => {
    const lector = new FileReader();
    lector.onload = () => listo({ tipo: blob.type, base64: String(lector.result).split(",")[1] ?? "" });
    lector.onerror = () => fallo(lector.error);
    lector.readAsDataURL(blob);
  });
  ensayo.informe = async () => ({
    cortes: ensayo.cortes,
    entregas: await Promise.all(ensayo.entregas.map(async (entrega) => entrega.type === "video"
      ? {
          tipo: "video",
          imagen: entrega.portada ? await enBase64(entrega.portada) : null,
          mismoArchivo: entrega.file === ensayo.videoOriginal,
          segundoPortada: entrega.segundoPortada,
        }
      : { tipo: entrega.type, imagen: await enBase64(entrega.blob) })),
    subidas: await Promise.all(ensayo.subidas.map(async ({ cubeta, ruta, opciones, blob }) => (
      { cubeta, ruta, opciones, imagen: await enBase64(blob) }
    ))),
    fotosGuardadas: ensayo.fotosGuardadas,
    cancelados: ensayo.cancelados,
    avisos: ensayo.avisos,
    reportes: ensayo.reportes,
  });
`;

interface Esbuild {
  build(opciones: object): Promise<{ outputFiles: Array<{ text: string }> }>;
}
interface Constructor {
  onResolve(filtro: object, cb: (args: { path: string }) => object | undefined): void;
  onLoad(filtro: object, cb: (args: { path: string }) => object): void;
}

/** El script de la pagina: los componentes reales, con las fronteras de arriba sustituidas. */
export async function empaquetar(): Promise<string> {
  const esbuild = requireLocal(requireLocal.resolve("esbuild", { paths: [requireLocal.resolve("tsx")] })) as Esbuild;
  const { outputFiles } = await esbuild.build({
    stdin: { contents: ENTRADA, resolveDir: web, loader: "tsx" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "sustitutos",
        setup(build: Constructor) {
          build.onResolve({ filter: /.*/ }, ({ path: modulo }) =>
            Object.hasOwn(SUSTITUTOS, modulo) ? { path: modulo, namespace: "sustituto" } : undefined,
          );
          build.onLoad({ filter: /.*/, namespace: "sustituto" }, ({ path: modulo }) => ({
            contents: SUSTITUTOS[modulo],
            loader: "jsx",
            resolveDir: web,
          }));
        },
      },
    ],
  });
  const codigo = outputFiles[0]?.text;
  if (!codigo) throw new Error("esbuild no produjo el script de la prueba");
  return codigo;
}

/** El CSS de la app: de el depende cuanto mide el recortador, y sus reglas para img y video le caen encima. */
export async function compilarEstilos(): Promise<string> {
  const postcss = requireLocal(requireLocal.resolve("postcss", { paths: [requireLocal.resolve("@tailwindcss/postcss")] })) as (
    plugins: unknown[],
  ) => { process: (css: string, opciones: object) => Promise<{ css: string }> };
  const tailwind = requireLocal("@tailwindcss/postcss") as () => unknown;
  const hoja = path.join(web, "app/globals.css");
  return (await postcss([tailwind()]).process(readFileSync(hoja, "utf8"), { from: hoja })).css;
}

/** La Content-Security-Policy que next.config.ts le pone a todas las rutas, leida de ahi mismo. */
export async function leerPolitica(): Promise<string> {
  const pasar = () => (config: unknown) => config;
  const { default: nextConfig } = await cargarReal<{ default: NextConfig }>("next.config.ts", {
    stubs: {
      "@ducanh2912/next-pwa": { default: pasar },
      "@sentry/nextjs": { withSentryConfig: (config: unknown) => config },
      "@next/bundle-analyzer": { default: pasar },
    },
  });
  const reglas = await nextConfig.headers!();
  const politica = reglas
    .find((regla) => regla.source === "/:path*")
    ?.headers.find((cabecera) => cabecera.key === "Content-Security-Policy")?.value;
  if (!politica) throw new Error("next.config.ts ya no pone Content-Security-Policy en /:path*");
  return politica;
}

/**
 * El documento. El script y la hoja van como archivos del mismo origen, igual que los sirve Next desde /_next/static:
 * asi la politica se manda SIN TOCAR, porque 'self' los cubre. En linea, el script solo pasaria por 'unsafe-inline'.
 * El icono va como data: para que el navegador no pida /favicon.ico. Con DOCTYPE, como la app: sin el, el navegador
 * mide en modo de compatibilidad.
 */
export const DOCUMENTO = `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="icon" href="data:,">
    <link rel="stylesheet" href="/estilos.css">
  </head>
  <body><div id="root"></div><script src="/pantalla.js"></script></body>
</html>`;

export interface PaginaDeRecorte {
  script: string;
  estilos: string;
  politica: string;
}

export async function prepararPagina(): Promise<PaginaDeRecorte> {
  const [script, estilos, politica] = await Promise.all([empaquetar(), compilarEstilos(), leerPolitica()]);
  return { script, estilos, politica };
}
