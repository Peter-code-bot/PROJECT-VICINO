/**
 * El alta sobre el enrutador de Next de verdad. Las páginas y sus acciones son las de la app; Supabase y
 * Sentry son de mentira y nada sale de esta máquina.
 *
 * Cuida que la pantalla nunca se quede vacía. Cuando una página redirige desde el servidor y se llega sin
 * recargar, Next la quita y no pinta nada hasta que contesta la otra. Aquí la otra se detiene, como en una
 * red lenta, y se mira qué ve la persona.
 *
 *   node scripts/test-alta-next-real.mjs [texto de los casos que se quieren]
 */
import assert from "node:assert/strict";
import { recorre } from "./lib/next-de-prueba.mjs";

const pagina = (cual) => `export { default } from "@/app/(onboarding)/${cual}";`;

const archivos = {
  "sentry.js": "export const captureException = () => {}; export const captureMessage = () => {}; export const addBreadcrumb = () => {};",
  "supabase-navegador.js": `
    const cliente = { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } };
    export const createClient = () => cliente;`,
  // Un perfil por visitante, en la memoria del servidor. Le faltan tres preguntas.
  "supabase-servidor.js": `
    import { cookies } from "next/headers";
    const id = "11111111-1111-4111-8111-111111111111";
    const perfiles = (globalThis.perfilesDePrueba ??= new Map());
    const nuevo = () => ({
      id, username: "ana_estrada", nombre: "Ana Estrada", bio: null, foto: null, intereses: null, onboarding_camino: "explorar", onboarding_paso: "descripcion",
      onboarding_revision: 0, has_seen_onboarding: false, es_vendedor: false, seller_type: "casual", categoria_negocio: null, nombre_negocio: null,
      descripcion_negocio: null, metodos_pago_aceptados: null,
    });
    const contesta = (data) => {
      const cadena = new Proxy({}, {
        get: (_, metodo) => (metodo === "then" ? (bien, mal) => Promise.resolve({ data, error: null }).then(bien, mal) : () => cadena),
      });
      return cadena;
    };
    export async function createClient() {
      const quien = (await cookies()).get("quien")?.value ?? "nadie";
      if (!perfiles.has(quien)) perfiles.set(quien, nuevo());
      const guarda = (cambios) => {
        const perfil = { ...perfiles.get(quien), ...cambios, onboarding_revision: perfiles.get(quien).onboarding_revision + 1 };
        perfiles.set(quien, perfil);
        return { status: "saved", revision: perfil.onboarding_revision, paso: perfil.onboarding_paso, camino: perfil.onboarding_camino, snapshot: perfil };
      };
      const rpc = {
        mi_perfil: () => perfiles.get(quien),
        estado_confirmacion_legal: () => ({ confirmed: true, documents: ["terminos", "aviso"].map((documento) => ({ documento, version: "1.0", confirmada: true })) }),
        guardar_checkpoint_onboarding_v3: (datos) => guarda({ ...datos.p_fields, onboarding_paso: datos.p_next_step, onboarding_camino: datos.p_camino }),
        finalizar_onboarding_v3: () => guarda({ has_seen_onboarding: true }),
      };
      return {
        auth: { getUser: async () => ({ data: { user: { id, email: "ana@example.test" } }, error: null }) },
        rpc: (nombre, datos) => contesta(rpc[nombre]?.(datos) ?? null),
      };
    }`,
  "app/layout.jsx": "export default function Raiz({ children }) { return <html lang=\"es\"><body>{children}</body></html>; }",
  "app/page.jsx": `
    import Link from "next/link";
    import { cookies } from "next/headers";
    export default async function Inicio() {
      await cookies();
      return <main><h1>Inicio</h1><Link href="/completar-perfil" prefetch={false}>Terminar mi alta</Link><Link href="/empezar-a-vender" prefetch={false}>Empezar a vender</Link></main>;
    }`,
  "app/(onboarding)/layout.jsx": pagina("layout"),
  "app/(onboarding)/empezar-a-vender/page.jsx": pagina("empezar-a-vender/page"),
  "app/(onboarding)/completar-perfil/layout.jsx": pagina("completar-perfil/layout"),
  "app/(onboarding)/completar-perfil/page.jsx": pagina("completar-perfil/page"),
  "app/(onboarding)/completar-perfil/[paso]/page.jsx": pagina("completar-perfil/[paso]/page"),
};

/** Lo que hace una persona en su teléfono. Empieza en Inicio. */
async function persona(page) {
  const titulo = (texto) => page.getByRole("heading", { level: 1, name: texto, exact: true }).waitFor({ timeout: 10_000 });
  const abriendo = page.getByRole("status").filter({ hasText: "Abriendo…" });
  await titulo("Inicio");
  return {
    page, titulo, abriendo,
    entra: (enlace) => page.getByRole("link", { name: enlace, exact: true }).click(),
    omite: () => page.getByRole("button", { name: "Omitir", exact: true }).click({ timeout: 10_000 }),
    /** Más de lo que Next recuerda una página (staleTimes): la que sigue la tiene que pedir. */
    pasaUnRato: () => page.evaluate(() => { const ahora = Date.now; Date.now = () => ahora() + 31_000; }),
    /** Detiene lo que Next pide de una dirección. `pedida()` espera a que la pida. */
    detiene: async (direccion) => {
      const pedida = Promise.withResolvers();
      const contestada = Promise.withResolvers();
      await page.route((url) => url.pathname === direccion, async (ruta) => {
        if (ruta.request().headers().rsc) { pedida.resolve(); await contestada.promise; }
        return ruta.fallback();
      });
      return {
        pedida: () => Promise.race([pedida.promise, page.waitForTimeout(10_000).then(() => assert.fail(`Next no pidió ${direccion}`))]),
        contesta: contestada.resolve,
      };
    },
    diceQueAbre: () => abriendo.waitFor({ timeout: 3_000 }).catch(async () => {
      assert.fail(`no dice que está abriendo; en la pantalla se lee «${(await page.locator("body").innerText()).trim()}»`);
    }),
  };
}

const casos = {
  "terminar y regresar con el atrás del teléfono: dice que está abriendo mientras vuelve Inicio": async ({ page, titulo, entra, omite, abriendo, pasaUnRato, detiene, diceQueAbre }) => {
    await entra("Terminar mi alta");
    for (const pregunta of ["Cuéntanos de ti", "¿Qué te interesa?", "¿Dónde estás?", "Tu perfil está listo"]) {
      await titulo(pregunta);
      assert.equal(await abriendo.count(), 0);
      await omite();
    }
    await titulo("Inicio");
    await pasaUnRato();
    const inicio = await detiene("/");
    await page.goBack();
    await inicio.pedida();
    await diceQueAbre();
    inicio.contesta();
    await titulo("Inicio");
    assert.equal(await abriendo.count(), 0);
  },
  "empezar a vender sin haber terminado el alta: dice que está abriendo mientras llega la primera pregunta": async ({ titulo, entra, abriendo, detiene, diceQueAbre }) => {
    const pregunta = await detiene("/completar-perfil/categoria");
    await entra("Empezar a vender");
    await pregunta.pedida();
    await diceQueAbre();
    pregunta.contesta();
    await titulo("¿Qué vendes?");
    assert.equal(await abriendo.count(), 0);
  },
};

await recorre({
  carpeta: "alta-next-real",
  alias: {
    "@/lib/supabase/server$": "supabase-servidor.js",
    "@/lib/supabase/client$": "supabase-navegador.js",
    "@sentry/nextjs$": "sentry.js",
  },
  archivos,
  inicio: "/",
  persona,
  casos,
});
