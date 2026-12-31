/**
 * El menu «⋯»: nombra lo que se va a reportar, y pregunta antes de bloquear. El
 * nombre de cada tipo sale de REPORT_TARGET_LABELS, para que un tipo nuevo no se
 * lea como otra cosa.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ReportTargetType } from "@vicino/shared";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

type Menu = typeof import("./report-menu-button");
type Props = Parameters<Menu["ReportMenuButton"]>[0];
interface Pregunta {
  open: boolean;
  titulo: string;
  descripcion: string;
  confirmar: string;
  pendiente: boolean;
  onClose: () => void;
  onConfirmar: () => Promise<void>;
}

/** El menú ya abierto. `bloquear` contesta como el gancho: true si la persona quedó bloqueada. */
async function abrirMenu(props: Props, bloquear: () => Promise<boolean> = async () => true) {
  const pintor = pintorDeCliente();
  const bloqueadas: string[] = [];
  const ConfirmacionCuenta = () => null;
  const { ReportMenuButton } = await cargarReal<Menu>("components/moderation/report-menu-button.tsx", {
    globales: { document: { body: {} } },
    stubs: {
      react: pintor.react,
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      sonner: { toast: {} },
      "./report-modal": { ReportModal: () => null },
      "@/components/cuentas/confirmacion-cuenta": { ConfirmacionCuenta },
      "@/lib/moderation/use-block-user": { useBlockUser: () => (id: string) => { bloqueadas.push(id); return bloquear(); } },
    },
  });
  const menu = pintor.montar(ReportMenuButton, props);
  await menu.tocar("Más opciones");
  return {
    ...menu,
    /** A quién se mandó bloquear, en orden. */
    bloqueadas,
    /** La pregunta que está en pantalla, si hay. */
    pregunta: () => buscarElementos(menu.arbol(), ConfirmacionCuenta)
      .map(({ props: suyas }) => suyas as unknown as Pregunta)
      .find(({ open }) => open),
  };
}

const TEXTOS: Record<ReportTargetType, string> = {
  listing: "Reportar esta publicación",
  user: "Reportar usuario",
  message: "Reportar mensaje",
  review: "Reportar reseña",
  community_post: "Reportar publicación",
  community_event: "Reportar evento",
  community: "Reportar comunidad",
  purchase_request: "Reportar solicitud",
};

for (const [targetType, texto] of Object.entries(TEXTOS) as Array<[ReportTargetType, string]>) {
  test(`el menu de ${targetType} dice «${texto}»`, async () => {
    const menu = await abrirMenu({ targetType, targetId: "00000000-0000-4000-8000-000000000001" });
    assert.deepEqual(menu.botones(), ["Más opciones", texto]);
  });
}

/** Pone el menú en el navegador y devuelve de qué x a qué x se ve. `caja`: la lista que lo contiene y corta lo que se le sale. */
async function alAbrirse(izquierda: number, caja = 0) {
  const body = { parentElement: null };
  const lista = { overflowX: "auto", parentElement: body, getBoundingClientRect: () => ({ left: caja }) };
  const fila = { overflowX: "visible", parentElement: lista };
  const pintor = pintorDeCliente();
  const { ReportMenuButton } = await cargarReal<Menu>("components/moderation/report-menu-button.tsx", {
    globales: { document: { body }, getComputedStyle: (nodo: { overflowX: string }) => nodo },
    stubs: {
      react: pintor.react, sonner: { toast: {} }, "./report-modal": { ReportModal: () => null },
      "@/components/cuentas/confirmacion-cuenta": { ConfirmacionCuenta: () => null },
      "@/lib/moderation/use-block-user": { useBlockUser: () => async () => true },
    },
  });
  const menu = pintor.montar(ReportMenuButton, { targetType: "message", targetId: ANA });
  await menu.tocar("Más opciones");
  const nodo = { parentElement: fila, style: { transform: "" }, getBoundingClientRect: () => ({ left: izquierda }) };
  const [abierto] = buscarPorProp(menu.arbol(), "role", "menu");
  (abierto?.ref as ((n: object) => void) | undefined)?.(nodo);
  const corrido = Number(/^translateX\((.+)px\)$/.exec(nodo.style.transform)?.[1] ?? 0);
  return [izquierda + corrido, izquierda + corrido + 180];
}

test("junto a un mensaje corto de la otra persona, el menú queda entero dentro de la pantalla", async () => {
  assert.deepEqual(await alAbrirse(-79), [8, 188]);
  assert.deepEqual(await alAbrirse(150), [150, 330], "si ya cabe, no se mueve");
  assert.deepEqual(await alAbrirse(220, 300), [308, 488], "en la computadora la orilla es la de la conversación");
});

const ANA = "00000000-0000-4000-8000-000000000002";
const PERFIL_DE_ANA: Props = { targetType: "user", targetId: ANA, targetLabel: "Ana Torres", blockableUserId: ANA };

test("tocar «Bloquear usuario» pregunta y todavía no bloquea a nadie", async () => {
  const menu = await abrirMenu(PERFIL_DE_ANA);
  assert.equal(menu.pregunta(), undefined);
  await menu.tocar("Bloquear usuario");
  assert.deepEqual(menu.bloqueadas, []);
  assert.equal(menu.pregunta()?.titulo, "¿Bloquear a Ana Torres?");
  assert.equal(menu.pregunta()?.confirmar, "Bloquear");
  assert.deepEqual(menu.botones(), ["Más opciones"], "el menú ya se cerró detrás de la pregunta");
});

test("la pregunta dice qué pasa y dónde se deshace", async () => {
  const menu = await abrirMenu(PERFIL_DE_ANA);
  await menu.tocar("Bloquear usuario");
  const dicho = menu.pregunta()?.descripcion ?? "";
  assert.match(dicho, /No podrán escribirse/);
  assert.match(dicho, /ninguno verá el perfil ni las publicaciones del otro/);
  assert.match(dicho, /una venta por confirmar, podrás cancelarla en su chat/);
  assert.match(dicho, /deshacer el bloqueo en Configuración, «Personas bloqueadas»/);
});

test("al confirmar se bloquea a esa persona, y la pregunta se cierra", async () => {
  const menu = await abrirMenu(PERFIL_DE_ANA);
  await menu.tocar("Bloquear usuario");
  const pregunta = menu.pregunta();
  assert.ok(pregunta, "antes de bloquear se pregunta");
  await pregunta.onConfirmar();
  assert.deepEqual(menu.bloqueadas, [ANA]);
  assert.equal(menu.pregunta(), undefined);
});

test("cerrar la pregunta no bloquea a nadie", async () => {
  const menu = await abrirMenu(PERFIL_DE_ANA);
  await menu.tocar("Bloquear usuario");
  menu.pregunta()?.onClose();
  assert.equal(menu.pregunta(), undefined);
  assert.deepEqual(menu.bloqueadas, []);
});

test("mientras se bloquea, la pregunta espera; si no se pudo, se puede volver a intentar", { timeout: 10_000 }, async () => {
  let contestar: (sePudo: boolean) => void = () => {};
  const menu = await abrirMenu(PERFIL_DE_ANA, () => new Promise((listo) => { contestar = listo; }));
  await menu.tocar("Bloquear usuario");
  const bloqueando = menu.pregunta()?.onConfirmar();
  assert.equal(menu.pregunta()?.pendiente, true);
  await menu.pregunta()?.onConfirmar();
  assert.deepEqual(menu.bloqueadas, [ANA], "un segundo toque no manda otro bloqueo");
  contestar(false);
  await bloqueando;
  assert.equal(menu.pregunta(), undefined);
  await menu.tocar("Más opciones");
  assert.ok(menu.botones().includes("Bloquear usuario"));
});

for (const conFoco of [true, false]) {
  test(`al elegir «Reportar» ${conFoco ? "con el foco en el menú, pasa a «Más opciones», que es a donde regresa al cerrar la ventana" : "sin el foco ahí, como con el dedo en iPhone, no se mueve"}`, async () => {
    const menu = await abrirMenu({ targetType: "listing", targetId: ANA });
    const ref = (nodo?: { ref?: unknown; props?: { ref?: unknown } }) => (nodo?.ref ?? nodo?.props?.ref) as { current: unknown };
    let enfocado = 0;
    ref(buscarPorProp(menu.arbol(), "aria-label", "Más opciones")[0]).current = { focus: () => { enfocado += 1; } };
    ref(buscarPorProp(menu.arbol(), "className", "relative inline-block")[0]).current = { matches: (selector: string) => selector === ":focus-within" && conFoco, closest: () => null };
    await menu.tocar("Reportar esta publicación");
    assert.equal(enfocado, conFoco ? 1 : 0);
    assert.deepEqual(menu.botones(), ["Más opciones"]);
  });
}

/** Abre «Reportar usuario» y dice en qué nodo queda la ventana. `alrededor`: el diálogo donde ya está el botón, si hay. */
async function reportar(alrededor: object | null) {
  const body = { nombre: "body" };
  let donde: unknown = null;
  const ReportModal = () => null;
  const pintor = pintorDeCliente();
  const { ReportMenuButton } = await cargarReal<Menu>("components/moderation/report-menu-button.tsx", {
    globales: { document: { body } },
    stubs: {
      react: pintor.react, sonner: { toast: {} }, "./report-modal": { ReportModal },
      "react-dom": { createPortal: (nodo: unknown, destino: unknown) => { donde = destino; return nodo; } },
      "@/components/cuentas/confirmacion-cuenta": { ConfirmacionCuenta: () => null },
      "@/lib/moderation/use-block-user": { useBlockUser: () => async () => true },
    },
  });
  const menu = pintor.montar(ReportMenuButton, PERFIL_DE_ANA);
  await menu.tocar("Más opciones");
  const [caja] = buscarPorProp(menu.arbol(), "className", "relative inline-block");
  (caja?.ref as { current: object }).current = {
    matches: () => false,
    closest: (selector: string) => { assert.equal(selector, '[role="dialog"]'); return alrededor; },
  };
  await menu.tocar("Reportar usuario");
  const ventana = () => buscarElementos(menu.arbol(), ReportModal)[0]?.props as { open: boolean; targetId: string; onClose: () => void } | undefined;
  return { body, donde: () => { ventana(); return donde; }, ventana };
}

test("la ventana de reportar se pinta en body, y no dentro de la tienda o de la barra donde está el botón", async () => {
  const { body, donde, ventana } = await reportar(null);
  assert.equal(donde(), body);
  assert.deepEqual([ventana()?.open, ventana()?.targetId], [true, ANA]);
  ventana()?.onClose();
  assert.equal(ventana(), undefined);
});

test("dentro de un diálogo se queda en él: lo de afuera no se puede tocar mientras está abierto", async () => {
  const cajon = { nombre: "cajón de reseñas" };
  assert.equal((await reportar(cajon)).donde(), cajon);
});
