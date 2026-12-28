import type { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { atenderAviso } from "@/lib/redes/atender-aviso";
import { RE_CODIGO_DE_BORRADO } from "@/lib/redes/solicitud-de-borrado";
import { urlPublica } from "@/lib/seo/paginas-para-buscadores";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACCION = { route: "redes/meta/borrado" };

/** Lo que contesta pedir_borrado_de_meta. `encontrada`: si aquí hubo una llave de esa persona. */
const solicitudSchema = z.object({ codigo: z.string().regex(RE_CODIGO_DE_BORRADO), encontrada: z.boolean() });

/**
 * POST /api/redes/meta/borrado: alguien pidió en Meta que se borre lo suyo («Data deletion
 * callback»). Sus llaves se tiran, sus cuentas se desconectan y queda abierta su solicitud. Meta
 * le enseña la dirección donde se ve cómo va y su código, que es lo que se contesta aquí.
 *
 * Lo que se guardó de esas cuentas lo borra la tarea de la madrugada. El equipo se entera por
 * Sentry, y qué hacer está en docs/BANDEJA-INSTAGRAM-MESSENGER-2026-12-22.md. También si no se
 * encontró nada suyo: su cuenta pudo guardarse sin anotar de quién es, y seguiría conectada. Lo
 * que cierra esta dirección es la firma, no las banderas (lib/redes/atender-aviso.ts).
 */
export async function POST(request: Request): Promise<NextResponse> {
  return atenderAviso(request, {
    que: "borrado",
    enLaBase: (deQuien) => createAdminClient().rpc("pedir_borrado_de_meta", deQuien),
    contestar: (dijo) => {
      const leida = solicitudSchema.safeParse(dijo);
      if (!leida.success) return null;
      const { codigo } = leida.data;
      const encontrada = leida.data.encontrada ? "si" : "no";
      Sentry.captureMessage("Alguien pidió en Meta que se borre lo suyo", {
        // No es un fallo, pero alguien tiene que ver que se termine: «warning» no pasa por la regla de alerta.
        level: "error",
        tags: { ...ACCION, encontrada },
        // Sentry avisa cuando se abre un problema: cada día con solicitudes abre el suyo.
        fingerprint: [ACCION.route, encontrada, new Date().toISOString().slice(0, 10)],
      });
      return { url: urlPublica(`/borrado-de-datos/${codigo}`), confirmation_code: codigo };
    },
  });
}
