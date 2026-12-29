/**
 * Regresar a Inicio sobre el enrutador de Next de verdad. El orden por categoría y lo que vacía la memoria
 * al guardar son los de la app; la publicación y el chat son de mentira.
 *
 * Escoger una categoría cambia la dirección («?cats=») sin pedir la página. Si después algo vaciaba la
 * memoria de Next (un favorito, un mensaje, jalar para actualizar), al regresar la respuesta no cuadraba,
 * Inicio se quedaba guardado sin datos y tocar «Inicio» ya no abría nada durante 30 segundos. Lo mismo le
 * pasa a cualquier pantalla que abra sus pasos con pushState y guarde: el segundo «atrás» no hacía nada.
 *
 * Lo arregla patches/next@16.4.6.patch. Si al subir Next el parche ya no aplica y esto sigue en verde sin
 * él, sobra.
 *
 *   node scripts/test-regresar-next-real.mjs [texto de los casos que se quieren]
 */
import { recorre } from "./lib/next-de-prueba.mjs";

const archivos = {
  "app/layout.jsx": `
    import Link from "next/link";
    import { MuroSesionProvider } from "@/components/auth/muro-sesion";
    export default function Raiz({ children }) {
      return <html lang="es"><body>
        <MuroSesionProvider haySesion>{children}</MuroSesionProvider>
        <nav><Link href="/">Inicio</Link><Link href="/chat">Chat</Link><Link href="/pasos">Pasos</Link></nav>
      </body></html>;
    }`,
  "app/(home)/loading.jsx": "export default function Cargando() { return <p>Cargando inicio…</p>; }",
  "app/(home)/page.jsx": `
    import Link from "next/link";
    import { cookies } from "next/headers";
    import { HomeCategoryOrder } from "@/components/home/home-category-order";
    import { Jalar } from "../jalar";
    const filas = [["comida", "Comida"], ["ropa", "Ropa"]].map(([slug, name]) => ({ slug, name, content: <h2>{name} cerca de ti</h2> }));
    export default async function Inicio() {
      await cookies();
      return <main><h1>Inicio</h1><Jalar /><Link href="/publicacion">Ver publicación</Link>
        <HomeCategoryOrder rows={filas} intro={<p>Bienvenida</p>} recent={<p>Recientes</p>} tail={<p>Fin</p>} empty={null} /></main>;
    }`,
  // Lo que hace components/layout/pull-to-refresh-wrapper.tsx al soltar.
  "app/jalar.jsx": `
    "use client";
    import { useTransition } from "react";
    import { useRouter } from "next/navigation";
    export function Jalar() {
      const router = useRouter();
      const [actualizando, empezar] = useTransition();
      return <button type="button" aria-busy={actualizando} onClick={() => empezar(() => router.refresh())}>Jalar para actualizar</button>;
    }`,
  "app/publicacion/page.jsx": `
    import { cookies } from "next/headers";
    import { Favorito } from "./favorito";
    export default async function Publicacion() { await cookies(); return <main><h1>Publicación</h1><Favorito /></main>; }`,
  "app/publicacion/favorito.jsx": `
    "use client";
    import { useState } from "react";
    import { guardar } from "./acciones";
    export function Favorito() {
      const [guardado, setGuardado] = useState(false);
      return <button type="button" aria-pressed={guardado} onClick={async () => setGuardado(await guardar())}>Guardar en favoritos</button>;
    }`,
  "app/publicacion/acciones.js": `
    "use server";
    import { revalidatePath } from "@/lib/revalidate-session";
    export async function guardar() { await revalidatePath("/favoritos"); return true; }`,
  "app/pasos/page.jsx": `
    import { cookies } from "next/headers";
    import { Pasos } from "./pasos";
    export default async function Pagina() { await cookies(); return <Pasos />; }`,
  "app/pasos/pasos.jsx": `
    "use client";
    import { useSearchParams } from "next/navigation";
    import { guardar } from "../publicacion/acciones";
    export function Pasos() {
      const paso = useSearchParams().get("paso") ?? "Pasos";
      const abre = (cual) => window.history.pushState(null, "", "?paso=" + cual);
      return <main><h1>{paso}</h1><button type="button" onClick={() => abre("Uno")}>Abrir uno</button><button type="button" onClick={() => abre("Dos")}>Abrir dos</button>
        <button type="button" onClick={async () => { await guardar(); window.history.back(); }}>Guardar y regresar</button></main>;
    }`,
  "app/chat/page.jsx": `
    import { cookies } from "next/headers";
    export default async function Chat() { await cookies(); return <main><h1>Chat</h1></main>; }`,
};

/** Lo que hace una persona en su teléfono. Empieza en Inicio. */
async function persona(page) {
  const titulo = (texto) => page.getByRole("heading", { level: 1, name: texto, exact: true }).waitFor({ timeout: 10_000 });
  const boton = (nombre, estado = {}) => page.getByRole("button", { name: nombre, exact: true, ...estado });
  const ve = async (nombre, pantalla = nombre) => { await page.getByRole("link", { name: nombre, exact: true }).click(); await titulo(pantalla); };
  await titulo("Inicio");
  return {
    ve, titulo,
    toca: (nombre) => boton(nombre).click({ timeout: 10_000 }),
    escogida: (nombre) => boton(nombre, { pressed: true }).waitFor({ timeout: 10_000 }),
    escoge: async (nombre) => { await boton(nombre).click(); await page.waitForURL(/\?cats=/); },
    atras: async (pantalla) => { await page.goBack(); await titulo(pantalla); },
    guardaUnFavorito: async () => {
      await ve("Ver publicación", "Publicación");
      await boton("Guardar en favoritos").click();
      await boton("Guardar en favoritos", { pressed: true }).waitFor({ timeout: 10_000 });
      await page.waitForTimeout(500);
    },
    jala: async () => {
      await boton("Jalar para actualizar").click();
      await page.waitForTimeout(100);
      await page.locator("button[aria-busy=false]").waitFor({ timeout: 10_000 });
      await page.waitForTimeout(500);
    },
  };
}

const casos = {
  "categoría, favorito y atrás: «Inicio» abre desde el chat": async ({ ve, escoge, escogida, guardaUnFavorito, atras }) => {
    await escoge("Ropa");
    await guardaUnFavorito();
    await atras("Inicio");
    await escogida("Ropa");
    await ve("Chat");
    await ve("Inicio");
  },
  "categoría, favorito y atrás: del chat se regresa a Inicio con el atrás del teléfono": async ({ ve, escoge, escogida, guardaUnFavorito, atras }) => {
    await escoge("Ropa");
    await guardaUnFavorito();
    await atras("Inicio");
    await ve("Chat");
    await atras("Inicio");
    await escogida("Ropa");
  },
  "categoría y jalar para actualizar: «Inicio» abre desde el chat": async ({ ve, escoge, escogida, jala }) => {
    await escoge("Comida");
    await jala();
    await escogida("Comida");
    await ve("Chat");
    await ve("Inicio");
  },
  "pasos con pushState: guardar, regresar dos veces y abrir otro": async ({ ve, titulo, toca, atras }) => {
    await ve("Pasos");
    await toca("Abrir uno");
    await titulo("Uno");
    await toca("Abrir dos");
    await titulo("Dos");
    await toca("Guardar y regresar");
    await titulo("Uno");
    await new Promise((sigue) => setTimeout(sigue, 1_000));
    await atras("Pasos");
    await toca("Abrir dos");
    await titulo("Dos");
  },
  "sin categoría: favorito, atrás, chat e Inicio": async ({ ve, guardaUnFavorito, atras }) => {
    await guardaUnFavorito();
    await atras("Inicio");
    await ve("Chat");
    await ve("Inicio");
  },
};

await recorre({ carpeta: "regresar-next-real", archivos, inicio: "/", persona, casos });
