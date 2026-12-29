// supabase/functions/delete-account/index.ts
// Deno runtime — same pattern as expire-confirmations/index.ts

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { conAviso } from "../_shared/avisar-a-sentry.ts";
import {
  anotarTodo,
  barrerRezagados,
  borrarArchivosDeLaCuenta,
  recolectar,
  type Almacen,
  type Consultas,
  type FilaPendiente,
  type ResumenBarrido,
} from "./barrido.ts";
import { identidadReciente } from "./identidad.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Los tiempos se cuentan desde que llega la peticion. Supabase corta la funcion a
// los 150 s: el barrido para antes, con margen para anotar lo que falto, borrar la
// cuenta de Auth y contestar.
const BARRIDO_MS = 75_000;
const SEGUNDA_PASADA_MS = 130_000;
/** Una llamada a storage o a la base que no contesta no se lleva el tiempo de las demas. */
const LLAMADA_MS = 20_000;
/** Lo que se espera a que termine de llegar una foto que ya se estaba subiendo. */
const SUBIDAS_EN_CURSO_MS = 10_000;

const conLimite: typeof fetch = (entrada, opciones) =>
  fetch(entrada, { ...opciones, signal: opciones?.signal ?? AbortSignal.timeout(LLAMADA_MS) });

serve(conAviso("delete-account", async (req, anotar) => {
  const inicio = Date.now();
  const antesDe = (ms: number) => () => Date.now() - inicio < ms;

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse({ error: "Missing authorization header" }, 401);
    }

    const token = authHeader.replace(/^Bearer\s+/i, "");
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabasePublishableKey = Deno.env.get("SB_PUBLISHABLE_KEY")!;
    const supabaseSecretKey = Deno.env.get("SB_SECRET_KEY")!;

    // 1) Validate identity using caller's session. El token va explicito para
    // que el que se comprueba sea el mismo del que se lee la hora en 1b.
    const userClient = createClient(supabaseUrl, supabasePublishableKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user },
      error: userError,
    } = await userClient.auth.getUser(token);

    if (userError || !user) {
      return jsonResponse({ error: "Invalid session" }, 401);
    }

    // 1b) Esto no se deshace: una sesion abierta no basta, la persona tuvo que
    // identificarse hace poco. La app lo pide antes de llamar; aqui se exige
    // para cualquiera que llegue con un token.
    if (!identidadReciente(token)) {
      return jsonResponse(
        {
          // El mismo texto de /api/account/delete: lo lee quien usa una version
          // de la app que todavia no sabe pedir la confirmacion.
          error: "Confirma que eres tú para eliminar tu cuenta. Recarga la página o vuelve a abrir la app.",
          code: "identidad_requerida",
        },
        403,
      );
    }

    const userId = user.id;
    const userEmail = user.email;

    // 2) Admin client for the actual deletion
    const adminClient = createClient(supabaseUrl, supabaseSecretKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // 2b) ANTES de borrar nada: los chats, ventas, comunidades y comentarios
    // ajenos de la cuenta. delete_user_data borra esas filas, y despues ya no
    // hay forma de saber que carpetas de storage eran suyas: asi se quedaron
    // para siempre las fotos de resena ({usuario}/{venta}/) y las de chat
    // ({chat}/{usuario}/), que el barrido viejo buscaba en otra parte.
    // recolectar() no lanza por una lectura fallida: la anota y sigue.
    // Con su propio cliente, que limita cada llamada: delete_user_data y la baja
    // de Auth van sin limite, porque cortarlas dejaria sin saber si se hicieron.
    const clienteDelBarrido = createClient(supabaseUrl, supabaseSecretKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: conLimite },
    });
    const consultas = consultasDe(clienteDelBarrido);
    const almacen = almacenDe(clienteDelBarrido);
    const previos = await recolectar(consultas, userId);

    // 3) Delete relational data via SQL function
    const { data: deleteData, error: deleteError } = await adminClient.rpc(
      "delete_user_data",
      { target_user_id: userId }
    );

    if (deleteError) {
      // Pago al recibir: delete_user_data rechaza la baja con PT409
      // cuenta_con_ordenes mientras haya una orden viva o cerrada hace menos
      // de 120 dias. Es un rechazo esperado, no un fallo: 409 con texto fijo.
      if (deleteError.hint === "cuenta_con_ordenes") {
        return jsonResponse(
          {
            error: "Tienes pagos con tarjeta recientes. Podrás borrar tu cuenta 120 días después del último.",
            code: "cuenta_con_ordenes",
          },
          409
        );
      }
      console.error("delete_user_data RPC error:", deleteError);
      const isLastAdmin =
        deleteError.code === "22023" ||
        /sole remaining admin/i.test(deleteError.message ?? "");
      if (isLastAdmin) {
        return jsonResponse(
          {
            error: "No puedes eliminar la última cuenta de administrador activa.",
            code: "last_admin",
          },
          409,
        );
      }
      anotar("borrar_datos", deleteError);
      return jsonResponse(
        {
          error: "Failed to delete user data",
        },
        500
      );
    }

    // 4) Storage: todo lo de la cuenta y lo que la otra parte deja sin uso
    // (ver barrido.ts y rutas.ts). Best-effort: un fallo aqui no frena la baja,
    // pero queda en storage_cleanup_pending, porque despues de borrar la
    // cuenta de Auth ya nada lleva hasta esos archivos.
    let storage: ResumenBarrido | null = null;
    let interrupcion: { anotados: FilaPendiente[]; sinAnotar: FilaPendiente[] } | null = null;
    try {
      storage = await borrarArchivosDeLaCuenta({ almacen, consultas, usuario: userId, previos, hayTiempo: antesDe(BARRIDO_MS) });
      const { anotados, sinAnotar, ...numeros } = storage;
      if (storage.pendientes > 0 || storage.restantes > 0 || storage.sinComprobar || storage.descartados > 0) {
        console.warn("delete-account: limpieza de storage incompleta", { ...numeros, anotados: anotados.length });
      }
      if (storage.pendientes > 0) anotar("archivos_pendientes", undefined, storage.pendientes);
      if (sinAnotar.length > 0) {
        console.error("delete-account: no se pudo escribir storage_cleanup_pending", { sinAnotar: sinAnotar.length });
        anotar("archivos_sin_anotar", undefined, sinAnotar.length);
      }
    } catch (storageErr) {
      console.error("delete-account: el barrido de storage se interrumpio", storageErr);
      const fila: FilaPendiente = {
        bucket: "*",
        path: `owner:${userId}`,
        motivo: `barrido interrumpido: ${storageErr instanceof Error ? storageErr.message : String(storageErr)}`,
      };
      const sinAnotar = await anotarTodo(consultas, userId, [...previos.fallos, fila]);
      interrupcion = { anotados: sinAnotar.length > 0 ? [] : [...previos.fallos, fila], sinAnotar };
      if (sinAnotar.length > 0) console.error("delete-account: tampoco se pudo anotar la interrupcion");
      anotar(sinAnotar.length > 0 ? "barrido_sin_anotar" : "barrido", storageErr);
    }

    // 5) Delete from auth.users (irrevocable)
    const { error: authDeleteError } =
      await adminClient.auth.admin.deleteUser(userId);

    // 404: el usuario de Auth ya no existe (un reintento despues de un fallo
    // a medias). El trabajo esta hecho: se trata como exito para que reintentar
    // termine, en vez de fallar para siempre.
    const yaNoExiste =
      authDeleteError &&
      (authDeleteError.status === 404 || /user.?not.?found/i.test(authDeleteError.message ?? ""));

    if (authDeleteError && !yaNoExiste) {
      console.error("auth.admin.deleteUser error:", authDeleteError);
      anotar("baja_de_auth", authDeleteError);
      // Los datos ya se borraron: sin esto la cuenta quedaba sin perfil pero
      // con TODAS sus sesiones vivas (19 en el caso del 27-sep, causado por la
      // FK de audit_log; ver 20260927100000). Se cierran todas para que nadie
      // quede dentro de una cuenta vacia. Si esto tambien falla se registra y
      // se sigue: la respuesta de error no cambia.
      try {
        const { error: signOutError } = await adminClient.auth.admin.signOut(token, "global");
        if (signOutError) console.error("auth.admin.signOut(global) error:", signOutError);
      } catch (signOutErr) {
        console.error("auth.admin.signOut(global) threw:", signOutErr);
      }
      return jsonResponse(
        {
          error:
            "Datos eliminados, pero falló la baja en autenticación. Contacta a soporte.",
          code: "auth_delete_failed",
        },
        500
      );
    }

    // 6) Lo que llego entre el barrido y este punto: un video que se termino de
    // convertir, una foto que se subia desde otra pestana. La cuenta ya se
    // borro: va al fondo para no cambiar ni retrasar la respuesta.
    const enElFondo = typeof EdgeRuntime !== "undefined";
    const segundaPasada = new Promise<void>((listo) => setTimeout(listo, enElFondo ? SUBIDAS_EN_CURSO_MS : 0))
      .then(() => barrerRezagados({
        almacen,
        consultas,
        usuario: userId,
        anteriores: storage ?? interrupcion,
        hayTiempo: antesDe(SEGUNDA_PASADA_MS),
      }))
      .then((tardios) => {
        if (tardios.pendientes === 0) return;
        console.warn("delete-account: quedaron archivos por borrar", tardios);
        anotar("segunda_pasada", undefined, tardios.pendientes);
      })
      .catch((e) => {
        console.error("delete-account: la segunda pasada se interrumpio", e);
        anotar("segunda_pasada", e);
      });
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(segundaPasada);
    else await segundaPasada;

    return jsonResponse({
      success: true,
      message: "Account and all associated data deleted successfully.",
      user_id: userId,
      email: userEmail,
      deleted_at: new Date().toISOString(),
      summary: deleteData?.summary,
      storage: storage && {
        borrados: storage.borrados,
        pendientes: storage.pendientes,
        restantes: storage.restantes,
        sin_comprobar: storage.sinComprobar,
      },
    });
  } catch (err) {
    console.error("Unexpected error in delete-account:", err);
    anotar("inesperado", err);
    return jsonResponse(
      {
        error: "Internal server error",
      },
      500
    );
  }
}));

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// ---------------------------------------------------------------------------
// El cliente de Supabase, envuelto en lo poco que necesita barrido.ts. Todas
// las lecturas paginadas van ordenadas por una columna unica: sin orden fijo,
// dos paginas de .range() pueden repetir o saltarse filas.
// ---------------------------------------------------------------------------

function consultasDe(admin: SupabaseClient): Consultas {
  return {
    chats: (u, desde, hasta) =>
      admin.from("chats").select("id")
        .or(`comprador_id.eq.${u},vendedor_id.eq.${u}`)
        .order("id").range(desde, hasta),
    ventas: (u, desde, hasta) =>
      admin.from("sale_confirmations").select("id, buyer_id, seller_id")
        .or(`buyer_id.eq.${u},seller_id.eq.${u}`)
        .order("id").range(desde, hasta),
    membresias: (u, desde, hasta) =>
      admin.from("community_members").select("community_id")
        .eq("user_id", u)
        .order("community_id").range(desde, hasta),
    comunidadesPropias: (u, desde, hasta) =>
      admin.from("communities").select("id")
        .or(`owner_id.eq.${u},fundador_id.eq.${u}`)
        .order("id").range(desde, hasta),
    publicaciones: (u, desde, hasta) =>
      admin.from("community_posts").select("id")
        .eq("author_id", u)
        .order("id").range(desde, hasta),
    comentariosAjenos: (u, padres, desde, hasta) =>
      admin.from("community_posts").select("id, community_id, author_id, imagenes")
        .in("parent_post_id", padres)
        .neq("author_id", u)
        .neq("imagenes", "{}")
        .order("id").range(desde, hasta),
    existentes: (tabla, ids) => admin.from(tabla).select("id").in("id", ids),
    archivosDelDueno: (u, despues) =>
      admin.rpc("archivos_de_la_cuenta", { p_usuario: u, p_despues: despues }),
    anotar: (u, filas) =>
      admin.from("storage_cleanup_pending").insert(
        filas.map((f) => ({ bucket: f.bucket, path: f.path, former_user_id: u, motivo: f.motivo })),
      ),
  };
}

function almacenDe(admin: SupabaseClient): Almacen {
  return {
    list: (bucket, carpeta, { limit, offset }) =>
      admin.storage.from(bucket).list(carpeta, { limit, offset, sortBy: { column: "name", order: "asc" } }),
    remove: (bucket, rutas) => admin.storage.from(bucket).remove(rutas),
  };
}
