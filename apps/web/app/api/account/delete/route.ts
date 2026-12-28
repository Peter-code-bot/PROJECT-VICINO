import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { authRateLimit, check, checkStrict, otpVerifyRateLimit, writeRateLimit } from "@/lib/rate-limit";
import { comprobarIdentidad, type ResultadoIdentidad } from "@/lib/auth/comprobar-identidad";
import { identidadReciente, metodosDeIdentidad, type Credencial } from "@/lib/auth/identidad-reciente";
import { LARGO_CODIGO } from "@/lib/auth/otp-formato";
import { mensajePagos } from "@/lib/pagos/errores";
import { cuentasDe, paginasDelEquipo, prepararLasDeLaTienda, quitarAvisosTrasLaBaja, type CuentasDeLaTienda } from "@/lib/redes/avisos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const peticionDeBaja = z
  .object({
    confirmText: z.literal("ELIMINAR"),
    /** La cuenta que la persona vio en pantalla. No la mandan las pestañas viejas. */
    userId: z.string().uuid().optional(),
    contrasena: z.string().min(1).max(1000).optional(),
    codigo: z.string().regex(new RegExp(`^[0-9]{${LARGO_CODIGO}}$`)).optional(),
  })
  .refine((p) => p.contrasena === undefined || p.codigo === undefined);

function credencialDe(p: z.infer<typeof peticionDeBaja>): Credencial | null {
  if (p.contrasena !== undefined) return { contrasena: p.contrasena };
  if (p.codigo !== undefined) return { codigo: p.codigo };
  return null;
}

function pedirIdentidad(usuario: Parameters<typeof metodosDeIdentidad>[0]): NextResponse {
  return NextResponse.json(
    {
      // Solo lo enseña una pestaña abierta desde antes de que existiera este paso.
      error: "Confirma que eres tú para eliminar tu cuenta. Recarga la página o vuelve a abrir la app.",
      code: "identidad_requerida",
      metodos: metodosDeIdentidad(usuario),
    },
    { status: 403, headers: { "Cache-Control": "private, no-store" } },
  );
}

/** Comprueba la contraseña o el codigo: da la identificacion nueva, o la respuesta de por que no. */
async function identificar(
  usuario: { id: string; correo: string },
  credencial: Credencial,
): Promise<Extract<ResultadoIdentidad, { ok: true }> | NextResponse> {
  const conCodigo = "codigo" in credencial;
  // Sin tope no se prueba nada: con una sesion abierta seria adivinar sin limite.
  const intentos = await checkStrict(conCodigo ? otpVerifyRateLimit : authRateLimit, `baja:${usuario.id}`);
  const identidad: ResultadoIdentidad =
    intentos === "pasa"
      ? await comprobarIdentidad(usuario, credencial)
      : intentos === "tope"
        ? { ok: false, motivo: "limite" }
        : { ok: false, motivo: "no_disponible", error: new Error("El tope de intentos de la baja no contesta") };
  if (identidad.ok) return identidad;

  if (identidad.motivo === "limite") {
    return NextResponse.json(
      { error: "Demasiados intentos. Espera unos minutos o confirma de otra forma.", code: "limite" },
      { status: 429 },
    );
  }
  if (identidad.motivo === "incorrecta") {
    return NextResponse.json(
      {
        error: conCodigo ? "El código no es correcto o ya venció." : "La contraseña no es correcta.",
        code: "identidad_incorrecta",
      },
      { status: 403 },
    );
  }
  Sentry.captureException(identidad.error, {
    tags: { route: "account/delete", step: "identidad", con: conCodigo ? "codigo" : "contrasena" },
  });
  return NextResponse.json(
    {
      // Volver a entrar tambien identifica, y no pasa por este tope. Si lo que no contesta es Auth, no serviria.
      error:
        intentos === "sin_freno"
          ? "No pudimos comprobar que eres tú. Inténtalo en unos minutos, o cierra sesión, vuelve a entrar y elimina tu cuenta."
          : "No pudimos comprobar que eres tú. Inténtalo de nuevo en unos minutos.",
      code: "identidad_no_disponible",
    },
    { status: 503 },
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  // Cierra la identificacion aparte si la cuenta sigue viva al terminar.
  let cerrarIdentidad: (() => Promise<void>) | null = null;
  // Si no se supo si la cuenta se borro, el registro del fallo es lo unico que
  // queda para saber de que paginas era.
  let paginasDeMeta: string[] = [];
  // Y de que cuentas, de las que conecto su propia tienda.
  let deLaTienda: CuentasDeLaTienda | null = null;
  try {
    const peticion = peticionDeBaja.safeParse(await request.json().catch(() => null));
    if (!peticion.success) {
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
    if (peticion.data.userId !== undefined && peticion.data.userId !== user.id) {
      return NextResponse.json(
        {
          error: "Tu sesión cambió a otra cuenta. No se borró nada: recarga la página para ver con cuál estás.",
          code: "cuenta_distinta",
        },
        { status: 409 },
      );
    }

    // Una sesion abierta no basta para algo que no se deshace: hay que haberse
    // identificado hace poco. delete-account lo exige tambien; aqui se
    // comprueba la contraseña o el codigo y se dice con que confirmar.
    let token = session.access_token;
    const credencial = credencialDe(peticion.data);
    if (credencial && user.email) {
      const identidad = await identificar({ id: user.id, correo: user.email }, credencial);
      if (identidad instanceof NextResponse) return identidad;
      token = identidad.token;
      cerrarIdentidad = identidad.cerrar;
    }
    if (!identidadReciente(token)) return pedirIdentidad(user);

    const cuentas = await cuentasDe(supabase, user.id);
    paginasDeMeta = paginasDelEquipo(cuentas);
    deLaTienda = await prepararLasDeLaTienda(cuentas, user.id, paginasDeMeta);

    const fnUrl = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/delete-account`;

    const fnResponse = await fetch(fnUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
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

    // La funcion es la que manda: si no le basta, se pide igual que arriba.
    if (fnResponse.status === 403 && fnData.code === "identidad_requerida") return pedirIdentidad(user);

    if (!fnResponse.ok) {
      // Antes el fallo se devolvia sin dejar rastro: el del 27-sep (FK de
      // audit_log) solo se diagnostico leyendo los logs de Auth. Se registra
      // con el status y el detalle de Postgres que manda la funcion.
      Sentry.captureException(new Error(`delete-account ${fnResponse.status}`), {
        tags: { route: "account/delete", step: "edge_function", code: fnData.code ?? "sin_codigo" },
        extra: { status: fnResponse.status, error: fnData.error, details: fnData.details, paginasDeMeta, cuentasDeMeta: deLaTienda.enMeta },
      });
      // Borrado a medias (datos borrados, Auth vivo): la sesion local apunta a
      // una cuenta que ya no tiene perfil. Se cierra aqui tambien, y al volver
      // a entrar /confirmar-cuenta la lleva a terminar la baja. La v13
      // desplegada no manda `code`.
      const aMedias =
        fnData.code === "auth_delete_failed" || fnData.error?.startsWith("Datos eliminados") === true;
      if (aMedias) {
        quitarAvisosTrasLaBaja(paginasDeMeta);
        deLaTienda.quitarAvisosTrasLaBaja();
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

    cerrarIdentidad = null;
    quitarAvisosTrasLaBaja(paginasDeMeta);
    deLaTienda.quitarAvisosTrasLaBaja();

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
      extra: { paginasDeMeta, cuentasDeMeta: deLaTienda?.enMeta },
    });
    return NextResponse.json(
      { error: "Error interno del servidor." },
      { status: 500 }
    );
  } finally {
    await cerrarIdentidad?.().catch((err: unknown) => {
      Sentry.captureException(err, { tags: { route: "account/delete", step: "cerrar_identidad" } });
    });
  }
}
