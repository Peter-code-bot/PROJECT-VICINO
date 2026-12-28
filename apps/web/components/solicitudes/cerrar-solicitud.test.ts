/** Cerrar una solicitud no se deshace: se pregunta antes, y el aviso dice lo que de verdad pasó. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

type Modulo = typeof import("./cerrar-solicitud");
type Resultado = Awaited<ReturnType<typeof import("../../app/actions/purchase-request").closePurchaseRequest>>;

interface Pregunta {
  open: boolean;
  titulo: string;
  descripcion: string;
  confirmar: string;
  cancelar: string;
  pendiente: boolean;
  onClose(): void;
  onConfirmar(): Promise<void>;
  restaurarFoco(): void;
}

const SOLICITUD = "20000000-0000-4000-8000-000000000001";
const AL_DIA = ["se vuelve a pedir lo guardado", "se actualiza la página"];
const NO_SE_SABE = "mal: No sabemos si se cerró. Revisa tu conexión y vuelve a intentarlo.";

async function abrir(cerrar: () => Promise<Resultado> = async () => ({ status: "closed" })) {
  const pintor = pintorDeCliente();
  const pedidas: unknown[] = [];
  const sucesos: string[] = [];
  const enfocados: string[] = [];
  const avisa = (tipo: string) => (texto: string) => { sucesos.push(`${tipo}: ${texto}`); };
  const ConfirmacionCuenta = () => null;
  const { CerrarSolicitud } = await cargarReal<Modulo>("components/solicitudes/cerrar-solicitud.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({ refresh: () => { sucesos.push("se actualiza la página"); } }) },
      sonner: { toast: { success: avisa("bien"), info: avisa("dato"), error: avisa("mal") } },
      "@/app/actions/purchase-request": { closePurchaseRequest: (id: unknown) => { pedidas.push(id); return cerrar(); } },
      "@/components/cuentas/confirmacion-cuenta": { ConfirmacionCuenta },
      "@/lib/session-events": { invalidateSessionData: () => { sucesos.push("se vuelve a pedir lo guardado"); } },
    },
    globales: { document: { getElementById: (id: string) => ({ focus: () => { enfocados.push(`#${id}`); } }) } },
  });
  const pantalla = pintor.montar(CerrarSolicitud, { requestId: SOLICITUD });
  return {
    ...pantalla,
    pedidas,
    sucesos,
    /** Dónde queda el foco cuando la pregunta termina de cerrarse. */
    foco: () => {
      const [boton] = buscarElementos(pantalla.arbol(), "button");
      (boton!.props!.ref as { current: object }).current = { focus: () => { enfocados.push("Cerrar solicitud"); } };
      (buscarElementos(pantalla.arbol(), ConfirmacionCuenta)[0]!.props as unknown as Pregunta).restaurarFoco();
      return enfocados;
    },
    /** La pregunta que se ve, si hay alguna abierta. */
    pregunta: () => buscarElementos(pantalla.arbol(), ConfirmacionCuenta).map(({ props }) => props as unknown as Pregunta).find(({ open }) => open),
  };
}

/** Toca el botón y da la pregunta que sale. */
async function preguntar(cerrar?: () => Promise<Resultado>) {
  const pantalla = await abrir(cerrar);
  await pantalla.tocar("Cerrar solicitud");
  const pregunta = pantalla.pregunta();
  assert.ok(pregunta, "antes de cerrar se pregunta");
  return { ...pantalla, confirmar: pregunta.onConfirmar, cancelar: pregunta.onClose, texto: pregunta };
}

test("tocar «Cerrar solicitud» pregunta, y echarse para atrás no cierra nada", async () => {
  const { texto, cancelar, pregunta, pedidas } = await preguntar();
  assert.equal(texto.titulo, "¿Cerrar tu solicitud?");
  assert.equal(texto.confirmar, "Cerrar solicitud");
  assert.equal(texto.cancelar, "No, volver", "«Cancelar» se leería como cancelar la solicitud");
  cancelar();
  assert.equal(pregunta(), undefined);
  assert.deepEqual(pedidas, []);
});

test("la pregunta dice qué pasa con las ofertas, a quién se avisa y que no se deshace", async () => {
  const { descripcion } = (await preguntar()).texto;
  assert.match(descripcion, /Dejará de recibir ofertas y de salir en Inicio/);
  assert.match(descripcion, /Las que ya recibiste se quedan/);
  assert.match(descripcion, /Les avisaremos a quienes te hicieron una oferta\./);
  assert.match(descripcion, /No podrás volver a abrirla/);
});

test("al confirmar la cierra, lo dice y pone al día la página y lo guardado", async () => {
  const { confirmar, pregunta, pedidas, sucesos } = await preguntar();
  await confirmar();
  assert.deepEqual(pedidas, [SOLICITUD]);
  assert.deepEqual(sucesos, ["bien: Solicitud cerrada.", ...AL_DIA]);
  assert.equal(pregunta(), undefined);
});

test("al cerrarla el botón se va con la página al día: el foco pasa al título de las ofertas", async () => {
  const cerrada = await preguntar();
  await cerrada.confirmar();
  assert.deepEqual(cerrada.foco(), ["#ofertas-titulo"]);
});

test("si no se cerró, el foco vuelve al botón", async () => {
  const arrepentida = await preguntar();
  arrepentida.cancelar();
  assert.deepEqual(arrepentida.foco(), ["Cerrar solicitud"]);
  const fallida = await preguntar(async () => ({ error: "No pudimos cerrar tu solicitud. Intenta de nuevo." }));
  await fallida.confirmar();
  assert.deepEqual(fallida.foco(), ["Cerrar solicitud"]);
});

test("si ya no estaba abierta lo dice sin tono de error, y también se pone al día", async () => {
  const { confirmar, sucesos } = await preguntar(async () => ({ status: "not_open", message: "Tu solicitud ya estaba cerrada." }));
  await confirmar();
  assert.deepEqual(sucesos, ["dato: Tu solicitud ya estaba cerrada.", ...AL_DIA]);
});

test("si no se pudo, lo dice y se puede volver a intentar", async () => {
  const { confirmar, pregunta, botones, sucesos } = await preguntar(async () => ({ error: "No pudimos cerrar tu solicitud. Intenta de nuevo." }));
  await confirmar();
  assert.deepEqual(sucesos, ["mal: No pudimos cerrar tu solicitud. Intenta de nuevo."]);
  assert.equal(pregunta(), undefined);
  assert.deepEqual(botones(), ["Cerrar solicitud"]);
});

test("si la petición se corta no dice que falló: pudo cerrarse", async () => {
  const { confirmar, sucesos } = await preguntar(async () => { throw new TypeError("Failed to fetch"); });
  await confirmar();
  assert.deepEqual(sucesos, [NO_SE_SABE]);
});

test("mientras se cierra la pregunta espera, y un segundo toque no manda otra", { timeout: 10_000 }, async () => {
  let contestar: (resultado: Resultado) => void = () => {};
  const { confirmar, pregunta, pedidas } = await preguntar(() => new Promise((listo) => { contestar = listo; }));
  const espera = confirmar();
  assert.equal(pregunta()?.pendiente, true);
  await pregunta()?.onConfirmar();
  assert.equal(pedidas.length, 1);
  contestar({ status: "closed" });
  await espera;
  assert.equal(pregunta(), undefined);
});

test("si nadie contesta, a los 20 segundos la pregunta se cierra y se puede volver a intentar", { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { confirmar, pregunta, sucesos } = await preguntar(() => new Promise(() => {}));
  const espera = confirmar();
  t.mock.timers.tick(20_000);
  await espera;
  assert.deepEqual(sucesos, [NO_SE_SABE]);
  assert.equal(pregunta(), undefined);
});
