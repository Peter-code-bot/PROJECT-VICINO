/**
 * «Editar perfil» sobre el enrutador de Next de verdad. La página, el formulario y la acción son
 * los de la app; Supabase y Sentry son de mentira y nada sale de esta máquina.
 *
 * Cuida lo que no ven las pruebas que simulan el enrutador: después de guardar un dato, las
 * secciones siguen abriendo. Con lo abierto en la dirección («?seccion=»), Next volvía a pedir la
 * página al regresar, se quedaba con un hueco y el editor no respondía hasta recargar.
 *
 *   node scripts/test-editar-perfil-next-real.mjs [texto de los casos que se quieren]
 */
import assert from "node:assert/strict";
import { recorre } from "./lib/next-de-prueba.mjs";

const LISTA = "Editar perfil";
const CONTACTO = "Contacto y redes sociales";
const DATOS = "Datos personales";

const archivos = {
  "sentry.js": "export const captureException = () => {}; export const captureMessage = () => {}; export const addBreadcrumb = () => {};",
  "supabase-navegador.js": `
    const cliente = { auth: {
      getUser: async () => ({ data: { user: { id: "cuenta-de-ana" } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    } };
    export const createClient = () => cliente;`,
  // Un perfil por visitante, en la memoria del servidor.
  "supabase-servidor.js": `
    import { cookies } from "next/headers";
    const perfiles = (globalThis.perfilesDePrueba ??= new Map());
    const nuevo = () => ({
      nombre: "Ana Estrada", bio: "Productos locales.", ubicacion: "Puebla", es_vendedor: true, seller_type: "business",
      nombre_negocio: "Casa Ana", trust_level: "nuevo", user_id: "ana", username: "ana_estrada", facebook_messenger: false,
    });
    const contesta = (data, count = 0) => {
      const cadena = new Proxy({}, {
        get: (_, metodo) => (metodo === "then" ? (bien, mal) => Promise.resolve({ data, error: null, count }).then(bien, mal) : () => cadena),
      });
      return cadena;
    };
    export async function createClient() {
      const quien = (await cookies()).get("quien")?.value ?? "nadie";
      if (!perfiles.has(quien)) perfiles.set(quien, nuevo());
      const perfil = perfiles.get(quien);
      return {
        auth: { getUser: async () => ({ data: { user: { id: "cuenta-de-ana", email: "ana@example.test" } }, error: null }) },
        from: (tabla) => contesta(tabla === "profiles" ? { ...perfil } : null, 2),
        rpc: (nombre, datos) => {
          if (nombre === "guardar_enlaces_negocio") Object.assign(perfil, datos.p_enlaces);
          return contesta(nombre === "tiene_confirmacion_visibilidad_vendedor" ? true : {});
        },
      };
    }`,
  "app/layout.jsx": "export default function Raiz({ children }) { return <html lang=\"es\"><body>{children}</body></html>; }",
  // El menú de la cabecera también lleva a «Editar perfil» estando dentro.
  "app/(marketplace)/layout.jsx": `
    import Link from "next/link";
    export default function Marco({ children }) { return <><Link href="/perfil/editar">Menú: Editar perfil</Link>{children}</>; }`,
  "app/(marketplace)/perfil/loading.jsx": "export default function Cargando() { return <p>Cargando perfil…</p>; }",
  "app/(marketplace)/perfil/page.jsx": `
    import Link from "next/link";
    import { cookies } from "next/headers";
    export default async function Perfil() {
      await cookies();
      return <main><h1>Mi perfil</h1><Link href="/perfil/editar">Editar perfil</Link></main>;
    }`,
  "app/(marketplace)/perfil/editar/loading.jsx": 'export { default } from "@/app/(marketplace)/perfil/editar/loading";',
  "app/(marketplace)/perfil/editar/page.jsx": 'export { default } from "@/app/(marketplace)/perfil/editar/page";',
};

/** Lo que hace una persona en su teléfono. Empieza en «Editar perfil», entrando desde «Mi perfil». */
async function persona(page) {
  const titulo = (texto) => page.getByRole("heading", { level: 1, name: texto, exact: true }).waitFor({ timeout: 10_000 });
  const toca = (nombre) => page.getByRole("button", { name: nombre }).click({ timeout: 10_000 });
  const abre = async (seccion) => { await toca(seccion); await titulo(seccion); };
  const entra = async () => { await page.getByRole("link", { name: LISTA, exact: true }).click(); await titulo(LISTA); };
  await entra();
  return {
    page, titulo, toca, abre, entra,
    guardaWhatsApp: async () => {
      await abre(CONTACTO);
      await toca(/^WhatsApp/);
      await titulo("WhatsApp");
      await page.locator("#whatsapp_nacional").fill("2221234567");
      await toca("Guardar whatsapp");
      await titulo(CONTACTO);
      await page.getByText("Cambios guardados en WhatsApp.", { exact: true }).waitFor({ timeout: 10_000 });
    },
    veSuWhatsApp: () => page.getByRole("button", { name: /^WhatsApp.*2221234567/ }).waitFor({ timeout: 10_000 }),
  };
}

const casos = {
  "guardar, regresar con el atrás del teléfono y abrir otra sección": async ({ page, titulo, abre, guardaWhatsApp }) => {
    await guardaWhatsApp();
    await page.waitForTimeout(2_000);
    await page.goBack();
    await titulo(LISTA);
    await abre(DATOS);
  },
  "guardar, salir a Perfil y volver a entrar enseguida": async ({ page, toca, titulo, abre, entra, guardaWhatsApp, veSuWhatsApp }) => {
    await guardaWhatsApp();
    await page.waitForTimeout(2_000);
    await toca("Volver a Editar perfil");
    await titulo(LISTA);
    await toca("Volver al perfil");
    await titulo("Mi perfil");
    await entra();
    await abre(CONTACTO);
    await veSuWhatsApp();
  },
  "guardar y tocar otro dato mientras el servidor vuelve a dar la página": async ({ page, toca, titulo, guardaWhatsApp }) => {
    let lecturas = 0;
    let suelta;
    let avisa;
    const detenida = new Promise((seguir) => { suelta = seguir; });
    const segunda = new Promise((seguir) => { avisa = seguir; });
    await page.route((url) => url.pathname === "/perfil/editar", async (ruta) => {
      const peticion = ruta.request();
      if (peticion.method() === "GET" && peticion.headers().rsc && ++lecturas === 2) {
        avisa();
        await detenida;
      }
      return ruta.fallback();
    });
    await guardaWhatsApp();
    await Promise.race([segunda, page.waitForTimeout(600)]);
    await toca(/^Instagram/);
    suelta();
    await titulo("Instagram");
  },
  "regresar mientras se guarda: al contestar el servidor no regresa otra vez": async ({ page, abre, toca, titulo }) => {
    let suelta;
    const detenido = new Promise((seguir) => { suelta = seguir; });
    await page.route((url) => url.pathname === "/perfil/editar", async (ruta) => {
      if (ruta.request().method() === "POST") await detenido;
      return ruta.fallback();
    });
    await abre(CONTACTO);
    await toca(/^WhatsApp/);
    await titulo("WhatsApp");
    await page.locator("#whatsapp_nacional").fill("2221234567");
    await toca("Guardar whatsapp");
    await page.goBack();
    await titulo(CONTACTO);
    suelta();
    await page.getByText("Cambios guardados en WhatsApp.", { exact: true }).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(800);
    await titulo(CONTACTO);
  },
  "guardar desde la sección y recargar: sigue en la sección": async ({ page, abre, toca, titulo }) => {
    await abre(CONTACTO);
    await page.getByRole("switch", { name: "Recibir mensajes por Messenger" }).click();
    await toca("Guardar cambios");
    await page.getByText(/^Cambios guardados en/).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1_000);
    await page.reload();
    await titulo(CONTACTO);
  },
  "guardar y recargar: sigue en la sección, y el atrás de Android sube un nivel sin preguntar": async ({ page, titulo, guardaWhatsApp, veSuWhatsApp }) => {
    await guardaWhatsApp();
    await page.reload();
    await titulo(CONTACTO);
    await veSuWhatsApp();
    await page.getByRole("switch", { name: "Recibir mensajes por Messenger" }).click();
    await page.getByRole("button", { name: "Guardar cambios" }).waitFor();
    const sigue = await page.evaluate(() => window.dispatchEvent(new Event("vicino:al-regresar", { cancelable: true })));
    assert.equal(sigue, true, "preguntó antes de subir un nivel dentro del editor");
    await page.goBack();
    await titulo(LISTA);
  },
  "el menú de la cabecera, dentro de una sección, regresa a la lista sin perder lo escrito": async ({ page, titulo, toca, abre }) => {
    const menu = () => page.getByRole("link", { name: "Menú: Editar perfil" }).click();
    await abre(DATOS);
    await menu();
    await titulo(LISTA);
    await abre(DATOS);
    await toca(/^Biografía/);
    await titulo("Biografía");
    await page.locator("#bio").fill("Lo que todavía no guardo");
    await menu();
    await titulo(LISTA);
    await abre(DATOS);
    await page.getByText("Lo que todavía no guardo").waitFor({ timeout: 10_000 });
  },
  "con la dirección a la que regresa «Entrar», el menú pregunta por lo escrito y abre la lista": async ({ page, titulo, toca }) => {
    await page.goto(new URL("/perfil/editar?seccion=datos-personales&campo=bio", page.url()).href);
    await titulo("Biografía");
    await toca("Volver a la sección");
    await titulo(DATOS);
    await toca(/^Nombre/);
    await titulo("Nombre");
    await page.locator("#nombre").fill("Ana que no guardó");
    await page.getByRole("link", { name: "Menú: Editar perfil" }).click();
    await toca("Salir sin guardar");
    await titulo(LISTA);
  },
  "sin guardar: atrás y adelante van de uno en uno y recargar conserva lo abierto": async ({ page, titulo, toca, abre }) => {
    await abre(CONTACTO);
    await toca(/^WhatsApp/);
    await titulo("WhatsApp");
    await page.reload();
    await titulo("WhatsApp");
    await page.goBack();
    await titulo(CONTACTO);
    await page.goBack();
    await titulo(LISTA);
    await page.goForward();
    await titulo(CONTACTO);
    await toca("Volver a Editar perfil");
    await titulo(LISTA);
    await page.goBack();
    await titulo("Mi perfil");
  },
};

await recorre({
  carpeta: "editar-perfil-next-real",
  alias: {
    "@/lib/supabase/server$": "supabase-servidor.js",
    "@/lib/supabase/client$": "supabase-navegador.js",
    "@sentry/nextjs$": "sentry.js",
  },
  archivos,
  inicio: "/perfil",
  persona,
  casos,
});
