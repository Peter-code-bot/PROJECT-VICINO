/**
 * El menu «⋯»: nombra lo que se va a reportar, y pregunta antes de bloquear. El
 * nombre de cada tipo sale de REPORT_TARGET_LABELS, para que un tipo nuevo no se
 * lea como otra cosa.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ReportTargetType } from "@vicino/shared";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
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
    stubs: {
      react: pintor.react,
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
};

for (const [targetType, texto] of Object.entries(TEXTOS) as Array<[ReportTargetType, string]>) {
  test(`el menu de ${targetType} dice «${texto}»`, async () => {
    const menu = await abrirMenu({ targetType, targetId: "00000000-0000-4000-8000-000000000001" });
    assert.deepEqual(menu.botones(), ["Más opciones", texto]);
  });
}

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
  assert.match(dicho, /Configuración, «Personas bloqueadas»/);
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
