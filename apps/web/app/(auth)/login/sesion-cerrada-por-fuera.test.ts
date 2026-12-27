/** La pantalla de entrar dice que la sesión se cerró, y solo a quien se le cerró sin que la cerrara aquí. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";

type Pagina = { default: (props: { searchParams: Promise<Direccion> }) => Promise<unknown> };
type Direccion = Record<string, string | string[]>;

async function abrir(galletas: Record<string, string>, direccion: Direccion, sesion: { id: string } | null = null) {
  const { default: Entrar } = await cargarReal<Pagina>("app/(auth)/login/page.tsx", {
    stubs: {
      "next/headers": { cookies: async () => ({ get: (nombre: string) => (Object.hasOwn(galletas, nombre) ? { value: galletas[nombre] } : undefined) }) },
      "next/navigation": { redirect: (destino: string) => { throw new Error(`redirige a ${destino}`); } },
      "@/lib/supabase/server": { createClient: async () => ({}) },
      "@/lib/session-auth": { usuarioOInvitado: async () => sesion },
      "@/lib/seo/tarjeta-del-destino": { tarjetaDelDestino: async () => ({}), tituloDelDestino: async (next: unknown) => (next === "/hogar/silla" ? "Silla de pino" : null) },
    },
    aislarEntrada: { reales: ["@/lib/auth/aviso-de-cierre", "@/lib/auth/destino-seguro", "@/lib/cuentas/agregando-cuenta"] },
  });
  return textoDe(await Entrar({ searchParams: Promise.resolve(direccion) }));
}

const CERRADA = { vicino_cierre: "fuera" };

test("a quien se le cerró se le dice, y que al entrar regresa a donde estaba", async () => {
  for (const next of ["/chat", "/hogar/silla", "/buscar?q=mesa"]) {
    const texto = await abrir(CERRADA, { next });
    assert.match(texto, /Tu sesión se cerró\. Entra otra vez y regresas a donde estabas\./, next);
    assert.doesNotMatch(texto, /crea tu cuenta gratis/, "ya tiene cuenta");
  }
});

test("sin un sitio al que regresar no se promete", async () => {
  const sinSitio: Direccion[] = [{}, { next: "" }, { next: "/login" }, { next: "//otro.invalid" }, { next: ["/chat", "/perfil"] }];
  for (const direccion of sinSitio) {
    const texto = await abrir(CERRADA, direccion);
    assert.match(texto, /Tu sesión se cerró\. Entra otra vez para continuar\./, JSON.stringify(direccion));
    assert.doesNotMatch(texto, /regresas/);
  }
});

test("a quien llega por primera vez o salió aquí no se le dice, ni con un enlace armado", async () => {
  const armada = { next: "/hogar/silla", cierre: "fuera", vicino_cierre: "fuera", mensaje: "Tu sesión se cerró" };
  const sinMarca: Record<string, string>[] = [{}, { vicino_cierre: "aqui" }, { vicino_cierre: "<b>fuera</b>" }];
  for (const galletas of sinMarca) {
    const texto = await abrir(galletas, armada);
    assert.doesNotMatch(texto, /se cerró/);
    assert.match(texto, /Entra o crea tu cuenta gratis para ver «Silla de pino»\./);
  }
});

test("quien agrega otra cuenta tiene la suya abierta: tampoco", async () => {
  assert.doesNotMatch(await abrir({ ...CERRADA, vicino_agregando_cuenta: "1" }, { next: "/perfil" }, { id: "ana" }), /se cerró/);
});
