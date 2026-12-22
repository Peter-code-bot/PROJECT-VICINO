/**
 * Dos cuentas que no podian llegar a /configuracion y se quedaban sin forma de
 * borrarse: la que no ha confirmado los documentos y la que se quedo a medio
 * borrar (sesion viva sin fila en profiles). La salida de las dos es la pagina
 * publica /eliminar-cuenta.
 *
 * Se cargan las paginas REALES. Solo se sustituyen Next, Sentry y el cliente de
 * Supabase con la sesion.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AVISO_PRIVACIDAD_VERSION, TERMINOS_VERSION } from "@vicino/shared";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";

type Confirmar = typeof import("../../(auth)/confirmar-cuenta/page");
type Eliminar = typeof import("./page");
type RutaDeBaja = typeof import("../../api/account/delete/route");

const ANA = "00000000-0000-4000-8000-00000000000a";

interface Escena {
  sesion?: boolean;
  /** «falla»: la consulta no contesto, que no es lo mismo que no haber fila. */
  perfil?: "existe" | "no existe" | "falla";
  confirmada?: boolean;
}

class Redireccion extends Error {
  constructor(readonly destino: string) {
    super(`redirect ${destino}`);
  }
}

function fronteras({ sesion = true, perfil = "existe", confirmada = false }: Escena) {
  const sentry = sentryEspia();
  const respuesta = {
    existe: { data: { id: ANA }, error: null },
    "no existe": { data: null, error: null },
    falla: { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } },
  }[perfil];
  const cliente = {
    auth: { getUser: async () => ({ data: { user: sesion ? { id: ANA } : null }, error: null }) },
    from: (tabla: string) => {
      assert.equal(tabla, "profiles");
      return {
        select: () => ({
          eq: (columna: string, valor: string) => {
            assert.deepEqual([columna, valor], ["id", ANA]);
            return { maybeSingle: async () => respuesta };
          },
        }),
      };
    },
    rpc: async (nombre: string) => {
      assert.equal(nombre, "estado_confirmacion_legal");
      const documents = [
        { documento: "terminos", version: TERMINOS_VERSION, confirmada },
        { documento: "aviso", version: AVISO_PRIVACIDAD_VERSION, confirmada },
      ];
      return { data: { confirmed: confirmada, documents }, error: null };
    },
  };
  return {
    sentry,
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { redirect: (destino: string) => { throw new Redireccion(destino); } },
      "../actions": { signOut: async () => undefined },
    },
  };
}

/** Abre /confirmar-cuenta?next=…: a donde manda, o `null` si pide las casillas. */
async function confirmarCuenta(next: string, escena: Escena): Promise<{ destino: string | null; avisos: number }> {
  const { sentry, stubs } = fronteras(escena);
  const Casillas = () => null;
  const pagina = await cargarReal<Confirmar>("app/(auth)/confirmar-cuenta/page.tsx", {
    stubs: { ...stubs, "./confirmacion-cuenta": { ConfirmacionCuenta: Casillas } },
  });
  try {
    const arbol = await pagina.default({ searchParams: Promise.resolve({ next }) });
    assert.equal(buscarElementos(arbol, Casillas).length, 1);
    return { destino: null, avisos: sentry.captureMessage.llamadas.length };
  } catch (error) {
    if (!(error instanceof Redireccion)) throw error;
    return { destino: error.destino, avisos: sentry.captureMessage.llamadas.length };
  }
}

/** Abre /eliminar-cuenta y dice que se puede hacer ahi. */
async function eliminarCuenta(escena: Escena) {
  const Baja = () => null;
  const CerrarSesion = () => null;
  const Enlace = () => null;
  const pagina = await cargarReal<Eliminar>("app/(marketplace)/eliminar-cuenta/page.tsx", {
    stubs: {
      ...fronteras(escena).stubs,
      "next/link": { default: Enlace },
      "../configuracion/delete-account-section": { DeleteAccountSection: Baja },
      "../configuracion/logout-section": { LogoutSection: CerrarSesion },
    },
  });
  const arbol = await pagina.default();
  return {
    bajas: buscarElementos(arbol, Baja).map(({ props }) => props),
    cerrarSesion: buscarElementos(arbol, CerrarSesion).length,
    aMedias: JSON.stringify(arbol).includes("Falta un paso para eliminar tu cuenta"),
    enlaces: buscarElementos(arbol, Enlace).map(({ props }) => props?.href),
  };
}

/** Pide la baja con la Edge Function fallando: que se le dice a la persona y si se cierra su sesion. */
async function pedirBaja(cuerpo: Record<string, unknown>) {
  const sentry = sentryEspia();
  let cierres = 0;
  const auth = {
    getUser: async () => ({ data: { user: { id: ANA } }, error: null }),
    getSession: async () => ({ data: { session: { access_token: "sin-valor", user: { id: ANA } } }, error: null }),
    signOut: async () => { cierres += 1; return { error: null }; },
  };
  const ruta = await cargarReal<RutaDeBaja>("app/api/account/delete/route.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => ({ auth }) },
      "@/lib/rate-limit": { writeRateLimit: "escrituras", check: async () => ({ success: true }) },
    },
    globales: { fetch: async () => new Response(JSON.stringify(cuerpo), { status: 500 }) },
  });
  const respuesta = await ruta.POST(new Request("https://vicinomarket.test/api/account/delete", {
    method: "POST",
    body: JSON.stringify({ confirmText: "ELIMINAR" }),
  }));
  const { error } = (await respuesta.json()) as { error?: string };
  return { estado: respuesta.status, error, cierres, registrados: sentry.captureException.llamadas.length };
}

const BAJA = { userId: ANA, agrupado: true };

test("cuenta a medio borrar: cualquier pantalla la lleva a terminar la baja, y queda aviso", async () => {
  for (const next of ["/configuracion", "/", "/perfil"]) {
    assert.deepEqual(await confirmarCuenta(next, { perfil: "no existe" }), { destino: "/eliminar-cuenta", avisos: 1 }, next);
  }
});

test("cuenta a medio borrar: la pagina lo dice, abre la baja y deja cerrar sesion", async () => {
  const { bajas, cerrarSesion, aMedias } = await eliminarCuenta({ perfil: "no existe" });
  assert.deepEqual(bajas, [BAJA]);
  assert.equal(aMedias, true);
  assert.equal(cerrarSesion, 1);
});

test("si la consulta del perfil falla no se da la cuenta por medio borrada", async () => {
  assert.deepEqual(await confirmarCuenta("/configuracion", { perfil: "falla" }), { destino: null, avisos: 0 });
  const { bajas, aMedias } = await eliminarCuenta({ perfil: "falla" });
  assert.deepEqual(bajas, [BAJA]);
  assert.equal(aMedias, false);
});

test("cuenta sin confirmar: puede borrarse sin marcar las casillas", async () => {
  const { bajas, aMedias } = await eliminarCuenta({ confirmada: false });
  assert.deepEqual(bajas, [BAJA]);
  assert.equal(aMedias, false);
});

test("cuenta sin confirmar que inicia sesion desde la pagina: sigue a la baja, no a las casillas", async () => {
  for (const next of ["/eliminar-cuenta", "/eliminar-cuenta?desde=ajustes"]) {
    assert.deepEqual(await confirmarCuenta(next, { confirmada: false }), { destino: next, avisos: 0 }, next);
  }
});

test("si la baja se queda a medias, dice como terminarla y cierra la sesion", async () => {
  for (const cuerpo of [
    { code: "auth_delete_failed", error: "Datos eliminados, pero falló la baja en autenticación. Contacta a soporte." },
    // La funcion de antes no mandaba `code`.
    { error: "Datos eliminados, pero falló la baja en autenticación. Contacta a soporte." },
  ]) {
    const { estado, error, cierres, registrados } = await pedirBaja(cuerpo);
    assert.deepEqual([estado, cierres, registrados], [500, 1, 1]);
    assert.match(String(error), /vuelve a iniciar sesión/i);
    assert.match(String(error), /si vuelve a pasar.*admin@vicinomarket\.com/i);
  }
});

test("si no se borro nada, el mensaje es el de siempre y la sesion sigue abierta", async () => {
  const falla = { error: "No se pudieron borrar tus archivos. Intenta de nuevo." };
  assert.deepEqual(await pedirBaja(falla), { estado: 500, error: falla.error, cierres: 0, registrados: 1 });
});

test("lo demas sigue pidiendo confirmar los documentos", async () => {
  for (const next of ["/", "/configuracion", "/eliminar-cuenta-falsa", "/eliminar-cuenta/otra", "/terminos"]) {
    assert.deepEqual(await confirmarCuenta(next, { confirmada: false }), { destino: null, avisos: 0 }, next);
  }
  assert.equal((await confirmarCuenta("/perfil", { confirmada: true })).destino, "/perfil");
});

test("sin sesion la pagina publica explica como borrar la cuenta y ofrece entrar", async () => {
  const { bajas, cerrarSesion, enlaces } = await eliminarCuenta({ sesion: false });
  assert.deepEqual([bajas, cerrarSesion], [[], 0]);
  assert.ok(enlaces.includes("/login?next=%2Feliminar-cuenta"));
  assert.equal((await confirmarCuenta("/perfil", { sesion: false })).destino, "/login?next=%2Fconfirmar-cuenta%3Fnext%3D%252Fperfil");
});
