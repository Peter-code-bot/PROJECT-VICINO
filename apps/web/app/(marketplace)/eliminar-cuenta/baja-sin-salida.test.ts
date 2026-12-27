/**
 * Dos cuentas que no podian llegar a /configuracion y se quedaban sin forma de
 * borrarse: la que no ha confirmado los documentos y la que se quedo a medio
 * borrar (sesion viva sin fila en profiles). La salida de las dos es la pagina
 * publica /eliminar-cuenta.
 *
 * Y que cuenta se borra: la que se lee en pantalla. Que la ruta no toque otra lo
 * prueba app/api/account/delete/route.test.ts.
 *
 * Se cargan las paginas REALES. Solo se sustituyen Next, Sentry y el cliente de
 * Supabase con la sesion.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { TEXTOS_LEGALES } from "@vicino/shared";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { PLAZOS_DE_PAGO } from "../../../lib/pagos/plazos";

type Confirmar = typeof import("../../(auth)/confirmar-cuenta/page");
type Eliminar = typeof import("./page");
type SeccionDeBaja = typeof import("../configuracion/delete-account-section");

const ANA = "00000000-0000-4000-8000-00000000000a";
const BETO = "00000000-0000-4000-8000-00000000000b";
const CORREO = "ana@correo-de-prueba.example";

interface Escena {
  sesion?: boolean;
  /** «falla»: la consulta no contesto, que no es lo mismo que no haber fila. */
  perfil?: "existe" | "no existe" | "falla";
  confirmada?: boolean;
  /** El pago con tarjeta encendido. */
  conTarjeta?: boolean;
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
        { documento: "terminos", version: TEXTOS_LEGALES.terminos[0].version, confirmada },
        { documento: "aviso", version: TEXTOS_LEGALES.aviso[0].version, confirmada },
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
async function eliminarCuenta(escena: Escena, eliminar?: string) {
  const Baja = () => null;
  const CerrarSesion = () => null;
  const Enlace = () => null;
  const pagina = await cargarReal<Eliminar>("app/(marketplace)/eliminar-cuenta/page.tsx", {
    stubs: {
      ...fronteras(escena).stubs,
      "next/link": { default: Enlace },
      "@/lib/pagos/flag": { pagosHabilitado: () => escena.conTarjeta ?? false },
      "../configuracion/delete-account-section": { DeleteAccountSection: Baja },
      "../configuracion/logout-section": { LogoutSection: CerrarSesion },
    },
  });
  const arbol = await pagina.default({ searchParams: Promise.resolve({ eliminar }) });
  return {
    bajas: buscarElementos(arbol, Baja).map(({ props }) => props),
    cerrarSesion: buscarElementos(arbol, CerrarSesion).length,
    aMedias: JSON.stringify(arbol).includes("Falta un paso para eliminar tu cuenta"),
    texto: textoDe(arbol).replace(/\s+/g, " "),
    enlaces: buscarElementos(arbol, Enlace).map(({ props }) => props?.href),
  };
}

/** La confirmacion real, ya abierta y con ELIMINAR escrito. */
async function abrirConfirmacion(respuesta: { status: number; cuerpo: Record<string, unknown> }) {
  const pintor = pintorDeCliente();
  const peticiones: unknown[] = [];
  const rutas: string[] = [];
  const olvidadas: string[] = [];
  const sinBorradores: string[] = [];
  const pasos: string[] = [];
  let limpiezas = 0;
  const { DeleteAccountSection } = await cargarReal<SeccionDeBaja>("app/(marketplace)/configuracion/delete-account-section.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({ push: (ruta: string) => { rutas.push(ruta); }, refresh: () => undefined }) },
      "@/lib/cuentas/boveda": { quitarCuenta: (id: string) => { olvidadas.push(id); } },
      "@/lib/auth/aviso-de-cierre": { recordarQueSalioAqui: () => { pasos.push("salió aquí"); } },
      "@/lib/auth/limpiar-al-salir": { limpiarAlSalir: () => { limpiezas += 1; } },
      "@/lib/chat/pista-de-cuenta": { borrarPistasDeCuenta: (id: string) => { sinBorradores.push(id); } },
      "@/components/auth/confirmar-identidad": { ConfirmarIdentidad: () => null },
    },
    globales: {
      fetch: async (_url: string, { body }: { body: string }) => {
        pasos.push("pide borrar");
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
  return { texto: () => textoDe(seccion.arbol()), confirmar: () => seccion.tocar("Confirmar eliminación de cuenta"), peticiones, pasos, rutas, olvidadas, sinBorradores, limpiezas: () => limpiezas };
}

const enEstaPagina = { userId: ANA, correo: CORREO, pantalla: "/eliminar-cuenta" };

test("cuenta a medio borrar: cualquier pantalla la lleva a terminar la baja, y queda aviso", async () => {
  for (const next of ["/configuracion", "/", "/perfil"]) {
    assert.deepEqual(await confirmarCuenta(next, { perfil: "no existe" }), { destino: "/eliminar-cuenta", avisos: 1 }, next);
  }
});

test("cuenta a medio borrar: la pagina lo dice, abre la baja y deja cerrar sesion", async () => {
  const { bajas, cerrarSesion, aMedias } = await eliminarCuenta({ perfil: "no existe" });
  assert.deepEqual(bajas, [{ ...enEstaPagina, agrupado: true, pendiente: ANA }]);
  assert.equal(aMedias, true);
  assert.equal(cerrarSesion, 1);
});

test("si la consulta del perfil falla no se da la cuenta por medio borrada", async () => {
  assert.deepEqual(await confirmarCuenta("/configuracion", { perfil: "falla" }), { destino: null, avisos: 0 });
  const { bajas, aMedias } = await eliminarCuenta({ perfil: "falla" });
  assert.deepEqual(bajas, [{ ...enEstaPagina, agrupado: true, pendiente: undefined }]);
  assert.equal(aMedias, false);
});

test("cuenta sin confirmar: puede borrarse sin marcar las casillas", async () => {
  const { bajas, aMedias } = await eliminarCuenta({ confirmada: false });
  assert.deepEqual(bajas, [{ ...enEstaPagina, agrupado: true, pendiente: undefined }]);
  assert.equal(aMedias, false);
});

test("cuenta sin confirmar que vuelve de identificarse: sigue a la baja, no a las casillas", async () => {
  const regreso = `/eliminar-cuenta?eliminar=${ANA}`;
  assert.deepEqual(await confirmarCuenta(regreso, { confirmada: false }), { destino: regreso, avisos: 0 });
  assert.deepEqual((await eliminarCuenta({ confirmada: false }, ANA)).bajas, [{ ...enEstaPagina, agrupado: true, pendiente: ANA }]);
});

test("volvio con otra cuenta: la baja recibe cual era la pendiente", async () => {
  for (const perfil of ["existe", "no existe"] as const) {
    assert.deepEqual((await eliminarCuenta({ perfil }, BETO)).bajas, [{ ...enEstaPagina, agrupado: true, pendiente: BETO }], perfil);
  }
});

test("antes de borrar se lee que cuenta es, y se pide borrar esa", async () => {
  const { texto, confirmar, peticiones, pasos, rutas, olvidadas, sinBorradores, limpiezas } = await abrirConfirmacion({ status: 200, cuerpo: { success: true } });
  assert.ok(texto().includes(`Cuenta: ${CORREO}`), texto());
  await confirmar();
  assert.deepEqual(peticiones, [{ confirmText: "ELIMINAR", userId: ANA }]);
  assert.deepEqual(pasos, ["salió aquí", "pide borrar"], "si no, la pantalla de entrar diría que se cerró por fuera");
  assert.deepEqual([rutas, olvidadas], [["/cuenta-eliminada"], [ANA]]);
  assert.equal(limpiezas(), 1, "la zona y las búsquedas también se van");
  assert.deepEqual(sinBorradores, [ANA], "y lo que dejó a medio escribir en sus chats");
});

test("si la sesion ya es de otra cuenta, lo dice y no olvida ninguna", async () => {
  const { texto, confirmar, rutas, olvidadas, limpiezas } = await abrirConfirmacion({ status: 409, cuerpo: { error: "Tu sesión cambió a otra cuenta.", code: "cuenta_distinta" } });
  await confirmar();
  assert.ok(texto().includes("Tu sesión cambió a otra cuenta."));
  assert.deepEqual([rutas, olvidadas], [[], []]);
  assert.equal(limpiezas(), 0, "la cuenta sigue viva: no se borra nada del teléfono");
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

test("dice que las disputas se quedan sin la persona, en español y en inglés", async () => {
  // Lo que hace la baja desde 20261223233000_baja_conserva_disputas.sql.
  const { texto } = await eliminarCuenta({ sesion: false });
  const [conserva, retiene] = [/Datos que se conservan(.*?)¿Es reversible\?/, /Data we retain(.*?)Is it reversible\?/].map((parte) => parte.exec(texto)?.[1] ?? "");
  const disputas = [/Disputas de compraventa en las que participaste[^—]*—[^.]*\./.exec(conserva ?? "")?.[0] ?? "", /Purchase disputes you took part in[^—]*—[^.]*\./.exec(retiene ?? "")?.[0] ?? ""];
  assert.match(disputas[0] ?? "", /, abiertas o cerradas, desligadas de tu cuenta/);
  assert.match(disputas[1] ?? "", /, open or closed, detached from your account/);
  // Nada las borra a los cinco años: no se promete.
  assert.doesNotMatch(disputas.join(" "), /5 (años|years)/);
});

test("quien pagó o cobró con tarjeta lee cuánto espera, en español y en inglés; con los pagos apagados, lo de siempre", async () => {
  // La base niega la baja hasta entonces (pagos_bloquea_baja), por la app y por correo.
  const [dias] = PLAZOS_DE_PAGO.borrarMiCuenta.split(" ");
  const { texto } = await eliminarCuenta({ sesion: false, conTarjeta: true });
  assert.ok(texto.includes(`en cualquier momento. Si compraste o vendiste con tarjeta, podrás hacerlo ${dias} días después del último pago, aunque se haya cancelado. Tienes dos formas de hacerlo:`));
  assert.ok(texto.includes(`at any time. If you bought or sold by card, you can do it ${dias} days after the last payment, even if it was canceled. You have two ways to do it:`));
  const apagado = (await eliminarCuenta({ sesion: false })).texto;
  assert.doesNotMatch(apagado, /con tarjeta|by card/);
  assert.match(apagado, /en cualquier momento\. Tienes dos formas de hacerlo:.*at any time\. You have two ways to do it:/);
});
