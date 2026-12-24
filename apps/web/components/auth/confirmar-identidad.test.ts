/**
 * Para borrar una cuenta que entra con Google o con Apple hay que volver a entrar con ellos.
 * Si el proveedor no contestaba nunca, «Abriendo...» dejaba todos los botones apagados,
 * «Cancelar» incluido, y solo quedaba cerrar la app.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

const ANA = "00000000-0000-4000-8000-00000000000a";
type Entrar = (...datos: unknown[]) => Promise<{ error?: string }>;
const Aviso = () => null;

async function abrir(proveedor: "google" | "apple", contesta: Entrar) {
  const pintor = pintorDeCliente();
  const pedidas = espia<unknown[]>();
  const onSalir = espia<[]>();
  const esperas: { tarea: () => void; ms: number }[] = [];
  const entrar: Entrar = (...datos) => { pedidas(...datos); return contesta(...datos); };
  const { ConfirmarIdentidad } = await cargarReal<{ ConfirmarIdentidad: (props: object) => unknown }>("components/auth/confirmar-identidad.tsx", {
    aislarEntrada: { reales: ["@/hooks/use-entrar-con-proveedor", "@/lib/auth/identidad-reciente", "@/lib/auth/otp-formato"] },
    stubs: {
      react: { ...pintor.react, useId: () => "id" },
      "@capacitor/core": { Capacitor: { isNativePlatform: () => true } },
      "@/lib/auth/native-oauth": { signInWithGoogle: entrar, signInWithApple: entrar },
      "@/components/auth/aviso-navegador-de-otra-app": { AvisoNavegadorDeOtraApp: Aviso },
    },
    globales: { setTimeout: (tarea: () => void, ms: number) => { esperas.push({ tarea, ms }); return esperas.length; } },
  });
  const pantalla = pintor.montar(ConfirmarIdentidad as never, {
    userId: ANA, pantalla: "/configuracion", metodos: { contrasena: false, correo: null, correoOculto: false, proveedores: [proveedor] },
    onConfirmar: async () => null, onSalir, onCancelar: () => undefined,
  } as never);
  return {
    pedidas: pedidas.llamadas,
    salidas: () => onSalir.llamadas.length,
    tocar: () => {
      const boton = buscarElementos(pantalla.arbol(), "button").find((b) => textoDe(b).startsWith("Continuar con"));
      (boton?.props?.onClick as () => void)();
    },
    pasan: (ms: number) => esperas.filter((espera) => espera.ms <= ms).forEach(({ tarea }) => tarea()),
    botones: () => buscarElementos(pantalla.arbol(), "button").map((b) => [textoDe(b), b.props?.disabled === true]),
    avisa: () => buscarElementos(pantalla.arbol(), Aviso).length === 1,
    error: () => buscarPorProp(pantalla.arbol(), "role", "alert").map(({ children }) => textoDe(children)).join(""),
  };
}

const unMomento = () => new Promise((listo) => setImmediate(listo));

test("si Google nunca contesta, a los 10 segundos vuelven los botones", async () => {
  const pantalla = await abrir("google", () => new Promise(() => undefined));
  pantalla.tocar();
  assert.deepEqual(pantalla.botones(), [["Abriendo...", true], ["Cancelar", true]]);
  pantalla.pasan(10_000);
  assert.deepEqual(pantalla.botones(), [["Continuar con Google", false], ["Cancelar", false]]);
  assert.equal(pantalla.salidas(), 0);
});

test("se abre con el regreso a la baja, y Google pregunta con qué cuenta", async () => {
  const google = await abrir("google", async () => ({}));
  google.tocar();
  await unMomento();
  assert.equal(google.salidas(), 1);
  assert.deepEqual(google.pedidas, [[`/configuracion?eliminar=${ANA}`, { elegirCuenta: true }]]);

  const apple = await abrir("apple", async () => ({}));
  apple.tocar();
  await unMomento();
  assert.equal(apple.salidas(), 1);
  assert.deepEqual(apple.pedidas, [[`/configuracion?eliminar=${ANA}`]]);
});

test("si se abre después de los 10 segundos, no se lleva a la persona de donde ya va", async () => {
  let abrirse: (resultado: { error?: string }) => void = () => undefined;
  const pantalla = await abrir("google", () => new Promise((listo) => { abrirse = listo; }));
  pantalla.tocar();
  pantalla.pasan(10_000);
  abrirse({});
  await unMomento();
  assert.equal(pantalla.salidas(), 0);
});

test("un error se dice y se puede repetir, aunque lo lance", async () => {
  const conAviso = await abrir("google", async () => ({ error: "Error al conectar con Google." }));
  conAviso.tocar();
  await unMomento();
  assert.deepEqual([conAviso.error(), conAviso.salidas()], ["Error al conectar con Google.", 0]);
  assert.deepEqual(conAviso.botones(), [["Continuar con Google", false], ["Cancelar", false]]);

  const lanzando = await abrir("apple", async () => { throw new Error("sin red"); });
  lanzando.tocar();
  await unMomento();
  assert.match(lanzando.error(), /No pudimos abrir Apple/);
  assert.deepEqual(lanzando.botones(), [["Continuar con Apple", false], ["Cancelar", false]]);
});

test("con Google lleva el aviso para quien abrió VICINO dentro de otra app, donde Google no deja entrar", async () => {
  const nunca: Entrar = () => new Promise(() => undefined);
  assert.deepEqual([(await abrir("google", nunca)).avisa(), (await abrir("apple", nunca)).avisa()], [true, false]);
});
