import type { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { atenderAviso } from "@/lib/redes/atender-aviso";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACCION = { route: "redes/meta/desautorizar" };

/**
 * POST /api/redes/meta/desautorizar: alguien le quitó el permiso a VICINO en Meta. Sus llaves se
 * tiran y sus cuentas quedan por reconectar.
 *
 * De este aviso Meta solo dice que existe y que su dirección se pone en el panel («Deauthorize
 * callback URL»). No dice qué forma tiene: se supone la del borrado. Si llega firmado y es otra,
 * se avisa a Sentry. Lo que lo cierra es la firma, no las banderas (lib/redes/atender-aviso.ts).
 */
export async function POST(request: Request): Promise<NextResponse> {
  return atenderAviso(request, {
    que: "desautorizar",
    enLaBase: (deQuien) => createAdminClient().rpc("quitar_permiso_de_meta", deQuien),
    contestar: (tiradas) => {
      // Null: aquí nunca hubo una llave suya. Quien no terminó de conectar es así, y una cuenta que
      // se guardó sin anotar de quién es la nota la revisión diaria: se sabe, sin despertar a nadie.
      if (tiradas === null) {
        Sentry.captureMessage("Meta avisó de alguien que aquí nadie conoce", {
          level: "warning", tags: ACCION, fingerprint: [ACCION.route, "no_encontrada"],
        });
      }
      // De todas formas quedó atendido: no hay nada que Meta deba repetir.
      return { ok: true };
    },
  });
}
