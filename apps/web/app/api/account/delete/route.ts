import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { check, writeRateLimit } from "@/lib/rate-limit";
import { mensajePagos } from "@/lib/pagos/errores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface DeleteAccountBody {
  confirmText?: string;
  /** La cuenta que la persona vio en pantalla. No la mandan las pestañas viejas. */
  userId?: string;
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const body = (await request.json().catch(() => ({}))) as DeleteAccountBody;
    const { confirmText, userId } = body;

    if (confirmText !== "ELIMINAR") {
      return NextResponse.json(
        { error: "Confirmación requerida. Escribe ELIMINAR para continuar." },
        { status: 400 }
      );
    }

    const supabase = await createClient();

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return NextResponse.json(
        { error: "Sesión inválida. Inicia sesión nuevamente." },
        { status: 401 }
      );
    }

    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();

    if (sessionError || !session || session.user.id !== user.id) {
      return NextResponse.json(
        { error: "Sesión inválida. Inicia sesión nuevamente." },
        { status: 401 }
      );
    }

    // Freno DESPUES de validar la sesion —para que la cuota sea del usuario y
    // no de una IP anonima— y ANTES de invocar la Edge Function, que es el
    // trabajo caro: cada peticion dispara una ejecucion de delete-account.
    //
    // Cubeta `write:` comun, no una propia: borrar la cuenta es una escritura
    // mas, y un identificador nuevo abriria una cuota paralela.
    //
    // check() y no enforce() porque aqui se responde con un codigo HTTP, no
    // con un string de Server Action.
    const cuota = await check(writeRateLimit, `write:${user.id}`);
    if (!cuota.success) {
      return NextResponse.json(
        { error: "Demasiadas solicitudes. Espera un momento e inténtalo de nuevo." },
        { status: 429, headers: { "Retry-After": "60", "Cache-Control": "private, no-store" } }
      );
    }

    // La sesion pudo cambiar de cuenta en otra pestaña: se borra la que la
    // persona vio en pantalla, o ninguna.
    if (userId !== undefined && userId !== user.id) {
      return NextResponse.json(
        {
          error: "Tu sesión cambió a otra cuenta. No se borró nada: recarga la página para ver con cuál estás.",
          code: "cuenta_distinta",
        },
        { status: 409 },
      );
    }

    const fnUrl = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/delete-account`;

    const fnResponse = await fetch(fnUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
        apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      },
    });

    const fnData = (await fnResponse.json()) as {
      error?: string;
      code?: string;
      details?: string;
    };

    // Baja bloqueada por Pago al recibir (B30): la cuenta tiene un pago con
    // tarjeta vivo o cerrado hace menos de 120 dias. No es una falla: no va a
    // Sentry, nada se borro y la sesion sigue. El texto sale de
    // lib/pagos/errores.ts, no de la funcion.
    if (fnResponse.status === 409 && fnData.code === "cuenta_con_ordenes") {
      return NextResponse.json(
        { error: mensajePagos("cuenta_con_ordenes"), code: "cuenta_con_ordenes" },
        { status: 409 }
      );
    }

    if (!fnResponse.ok) {
      // Antes el fallo se devolvia sin dejar rastro: el del 27-sep (FK de
      // audit_log) solo se diagnostico leyendo los logs de Auth. Se registra
      // con el status y el detalle de Postgres que manda la funcion.
      Sentry.captureException(new Error(`delete-account ${fnResponse.status}`), {
        tags: { route: "account/delete", step: "edge_function", code: fnData.code ?? "sin_codigo" },
        extra: { status: fnResponse.status, error: fnData.error, details: fnData.details },
      });
      // Borrado a medias (datos borrados, Auth vivo): la sesion local apunta a
      // una cuenta que ya no tiene perfil. Se cierra aqui tambien, y al volver
      // a entrar /confirmar-cuenta la lleva a terminar la baja. La v13
      // desplegada no manda `code`.
      const aMedias =
        fnData.code === "auth_delete_failed" || fnData.error?.startsWith("Datos eliminados") === true;
      if (aMedias) {
        try {
          await supabase.auth.signOut();
        } catch (signOutErr) {
          Sentry.captureException(signOutErr, { tags: { route: "account/delete", step: "sign_out_a_medias" } });
        }
        return NextResponse.json(
          {
            error:
              "Borramos tus datos, pero faltó cerrar tu cuenta. Vuelve a iniciar sesión y te llevaremos a terminar. " +
              "Si vuelve a pasar, escríbenos a admin@vicinomarket.com.",
          },
          { status: fnResponse.status },
        );
      }
      const esUltimoAdmin =
        fnData.code === "last_admin" ||
        /sole remaining admin/i.test(fnData.details ?? "") ||
        /sole remaining admin/i.test(fnData.error ?? "");
      if (esUltimoAdmin) {
        return NextResponse.json(
          { error: "No puedes eliminar tu cuenta mientras seas el único administrador." },
          { status: 409 },
        );
      }
      return NextResponse.json(
        {
          error: fnData.error ?? "No se pudo eliminar la cuenta.",
        },
        { status: fnResponse.status },
      );
    }

    // Cuando llegamos aqui la cuenta YA se borro. Si cerrar la sesion local
    // falla, el catch de abajo devolveria 500 y delete-account-section.tsx le
    // diria al usuario que su borrado fallo, empujandolo a reintentar algo que
    // ya se completo. Se registra el fallo; la respuesta sigue siendo exito.
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
    } catch (signOutErr) {
      Sentry.captureException(signOutErr, {
        tags: { route: "account/delete", step: "sign_out" },
      });
    }

    return NextResponse.json({
      success: true,
      message: "Cuenta eliminada exitosamente.",
    });
  } catch (err: unknown) {
    // El mensaje de la excepcion se REGISTRA, no se devuelve.
    //
    // Antes viajaba al cliente en `details`, y el mensaje de un error de
    // Postgres nombra tablas, columnas y policies: le regala a quien sondea la
    // ruta un mapa del esquema que de otro modo tendria que adivinar. Quien
    // necesita ese detalle es quien depura, y para eso esta Sentry.
    Sentry.captureException(err, {
      tags: { route: "account/delete", step: "catch_final" },
    });
    return NextResponse.json(
      { error: "Error interno del servidor." },
      { status: 500 }
    );
  }
}
