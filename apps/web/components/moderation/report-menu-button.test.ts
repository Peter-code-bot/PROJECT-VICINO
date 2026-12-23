/**
 * El menu «⋯» nombra lo que se va a reportar. El nombre de cada tipo sale de
 * REPORT_TARGET_LABELS, para que un tipo nuevo no se lea como otra cosa.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ReportTargetType } from "@vicino/shared";
import { cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../lib/pruebas/pintar-cliente";

type Menu = typeof import("./report-menu-button");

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
    const pintor = pintorDeCliente();
    const { ReportMenuButton } = await cargarReal<Menu>("components/moderation/report-menu-button.tsx", {
      stubs: {
        react: pintor.react,
        sonner: { toast: {} },
        "./report-modal": { ReportModal: () => null },
        "@/lib/moderation/use-block-user": { useBlockUser: () => async () => true },
      },
    });
    const menu = pintor.montar(ReportMenuButton, { targetType, targetId: "00000000-0000-4000-8000-000000000001" });
    await menu.tocar("Más opciones");
    assert.deepEqual(menu.botones(), ["Más opciones", texto]);
  });
}
