/**
 * Dos cuentas que no podian llegar a /configuracion y se quedaban sin forma de
 * borrarse: la que no ha confirmado los documentos y la que se quedo a medio
 * borrar (sesion viva sin fila en profiles). La salida de las dos es la pagina
 * publica /eliminar-cuenta.
 *
 * Y que cuenta se borra: la que se lee en pantalla, o ninguna.
 *
 * Se cargan las paginas REALES. Solo se sustituyen Next, Sentry y el cliente de
 * Supabase con la sesion.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AVISO_PRIVACIDAD_VERSION, TERMINOS_VERSION } from "@vicino/shared";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

type Confirmar = typeof import("../../(auth)/confirmar-cuenta/page");
type Eliminar = typeof import("./page");
type RutaDeBaja = typeof import("../../api/account/delete/route");
type SeccionDeBaja = typeof import("../configuracion/delete-account-section");

const ANA = "00000000-0000-4000-8000-00000000000a";
const BETO = "00000000-0000-4000-8000-00000000000b";
const CORREO = "ana@correo-de-prueba.example";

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
    auth: { getUser: async () => ({ data: { user: sesion ? { id: ANA, email: CORREO } : null }, error: null }) },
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
    },
  };
}

/** Abre /confirmar-cuenta?next=…: a donde manda, o `null` si pide las casillas. */
async function confirmarCuenta(next: string, escena: Escena): Promise<{ destino: string | null; avisos: number }> {
  const { sentry, stubs } = fronteras(escena);
  const Casillas = () => null;
  const CerrarSesion = () => null;
  const pagina = await cargarReal<Confirmar>("app/(auth)/confirmar-cuenta/page.tsx", {
    stubs: { ...stubs, "./confirmacion-cuenta": { ConfirmacionCuenta: Casillas }, "./cerrar-sesion": { CerrarSesion } },
  });
  try {
    const arbol = await pagina.default({ searchParams: Promise.resolve({ next }) });
    // El botón del teléfono, que sabe volver a otra cuenta guardada; no la acción del servidor.
    // Van por cuenta: si la otra tampoco aceptó, no hereda las casillas ni un botón ocupado.
    assert.deepEqual([Casillas, CerrarSesion].map((tipo) => buscarElementos(arbol, tipo).map(({ key }) => key)), [[ANA], [ANA]]);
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

/** Pide la baja con la sesion de Ana: que contesta la ruta y si llego a llamar a la Edge Function. */
async function pedirBaja(cuerpo: Record<string, unknown>, { status = 500, ...peticion }: { status?: number; userId?: unknown } = {}) {
  const sentry = sentryEspia();
  let cierres = 0;
  let llamadas = 0;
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
    globales: { fetch: async () => { llamadas += 1; return new Response(JSON.stringify(cuerpo), { status }); } },
  });
  const respuesta = await ruta.POST(new Request("https://vicinomarket.test/api/account/delete", {
    method: "POST",
    body: JSON.stringify({ confirmText: "ELIMINAR", ...peticion }),
  }));
  const { error, code } = (await respuesta.json()) as { error?: string; code?: string };
  return { estado: respuesta.status, error, code, llamadas, cierres, registrados: sentry.captureException.llamadas.length };
}

/** La confirmacion real, ya abierta y con ELIMINAR escrito. */
async function abrirConfirmacion(respuesta: { status: number; cuerpo: Record<string, unknown> }) {
  const pintor = pintorDeCliente();
  const peticiones: unknown[] = [];
  const rutas: string[] = [];
  const olvidadas: string[] = [];
  const { DeleteAccountSection } = await cargarReal<SeccionDeBaja>("app/(marketplace)/configuracion/delete-account-section.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({ push: (ruta: string) => { rutas.push(ruta); }, refresh: () => undefined }) },
      "@/lib/cuentas/boveda": { quitarCuenta: (id: string) => { olvidadas.push(id); } },
    },
    globales: {
      fetch: async (_url: string, { body }: { body: string }) => {
        peticiones.push(JSON.parse(body));
        return new Response(JSON.stringify(respuesta.cuerpo), { status: respuesta.status });
      },
    },
  });
  const seccion = pintor.montar(DeleteAccountSection, { agrupado: true, userId: ANA, correo: CORREO });
  await seccion.tocar("Eliminar mi cuenta");
  const [campo] = buscarElementos(seccion.arbol(), "input");
  const alEscribir = campo?.props?.onChange as ((evento: { target: { value: string } }) => void) | undefined;
  assert.ok(alEscribir);
  alEscribir({ target: { value: "ELIMINAR" } });
  return { texto: () => textoDe(seccion.arbol()), confirmar: () => seccion.tocar("Confirmar eliminación de cuenta"), peticiones, rutas, olvidadas };
}

const BAJA = { userId: ANA, correo: CORREO, agrupado: true };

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
  const { estado, error, cierres, registrados } = await pedirBaja(falla);
  assert.deepEqual([estado, error, cierres, registrados], [500, falla.error, 0, 1]);
});

test("antes de borrar se lee que cuenta es, y se pide borrar esa", async () => {
  const { texto, confirmar, peticiones, rutas, olvidadas } = await abrirConfirmacion({ status: 200, cuerpo: { success: true } });
  assert.ok(texto().includes(`Cuenta: ${CORREO}`), texto());
  await confirmar();
  assert.deepEqual(peticiones, [{ confirmText: "ELIMINAR", userId: ANA }]);
  assert.deepEqual([rutas, olvidadas], [["/cuenta-eliminada"], [ANA]]);
});

test("si la sesion cambio a otra cuenta en otra pestaña, no se borra ninguna", async () => {
  // La pantalla enseñaba la de Beto y la sesion ya es la de Ana.
  for (const userId of [BETO, "no-es-un-id", null]) {
    const { estado, error, code, llamadas, cierres } = await pedirBaja({ success: true }, { status: 200, userId });
    assert.deepEqual([estado, code, llamadas, cierres], [409, "cuenta_distinta", 0, 0], String(userId));
    assert.match(String(error), /No se borró nada/);
  }
  const { texto, confirmar, rutas, olvidadas } = await abrirConfirmacion({ status: 409, cuerpo: { error: "Tu sesión cambió a otra cuenta.", code: "cuenta_distinta" } });
  await confirmar();
  assert.ok(texto().includes("Tu sesión cambió a otra cuenta."));
  assert.deepEqual([rutas, olvidadas], [[], []]);
});

test("con la cuenta que se vio en pantalla la baja sigue, y una pestaña vieja que no la manda tambien", async () => {
  for (const userId of [ANA, undefined]) {
    const { estado, llamadas, cierres } = await pedirBaja({ success: true }, { status: 200, userId });
    assert.deepEqual([estado, llamadas, cierres], [200, 1, 1], String(userId));
  }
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
