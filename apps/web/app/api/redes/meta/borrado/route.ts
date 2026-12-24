import type { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { atenderAviso } from "@/lib/redes/atender-aviso";
import { RE_CODIGO_DE_BORRADO } from "@/lib/redes/solicitud-de-borrado";
import { urlPublica } from "@/lib/seo/paginas-para-buscadores";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACCION = { route: "redes/meta/borrado" };

/**
 * POST /api/redes/meta/borrado: alguien pidió en Meta que se borre lo suyo («Data deletion
 * callback»). Sus llaves se tiran, sus cuentas se desconectan y queda abierta su solicitud. Meta
 * le enseña la dirección donde se ve cómo va y su código, que es lo que se contesta aquí.
 *
 * Lo que se guardó de esas cuentas no se borra solo: el equipo se entera por Sentry. Lo que
 * cierra esta dirección es la firma, no las banderas (lib/redes/atender-aviso.ts).
 */
export async function POST(request: Request): Promise<NextResponse> {
  return atenderAviso(request, {
    que: "borrado",
    enLaBase: (deQuien) => createAdminClient().rpc("pedir_borrado_de_meta", deQuien),
    contestar: (codigo) => {
      if (!RE_CODIGO_DE_BORRADO.test(codigo)) return null;
      Sentry.captureMessage("Alguien pidió en Meta que se borre lo suyo", {
        level: "warning",
        tags: ACCION,
        // Sentry avisa cuando se abre un problema: cada día con solicitudes abre el suyo.
        fingerprint: [ACCION.route, new Date().toISOString().slice(0, 10)],
      });
      return { url: urlPublica(`/borrado-de-datos/${codigo}`), confirmation_code: codigo };
    },
  });
}
