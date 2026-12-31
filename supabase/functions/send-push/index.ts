import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.6";
import { conAviso } from "../_shared/avisar-a-sentry.ts";
import {
  AVISOS_DE_LA_CAMPANA,
  abrirVenta,
  avisarTelefonos,
  construirAps,
  contarNoLeidos,
  esVentaRepetida,
  interruptorDelMensaje,
  leerTelefonos,
  yaSuenaPorOtroLado,
} from "./avisos.ts";
import { conReintentos } from "./reintentos.ts";
import { textoDelAviso } from "./textos.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

interface WebhookPayload {
  type: "INSERT" | "UPDATE" | "DELETE";
  table: string;
  record: any;
  schema: "public";
  old_record: null | any;
}

/**
 * Comparacion en tiempo constante.
 *
 * Comparar secretos con === se rinde en el primer byte distinto, y esa
 * diferencia de tiempo es medible desde fuera. Aqui el atacante controla el
 * bearer y puede pedir todas las veces que quiera, que es justo el escenario
 * donde eso deja de ser teorico.
 */
function igualEnTiempoConstante(a: string, b: string): boolean {
  const ba = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

/**
 * Lo que hace sonar un telefono: una fila nueva de estas tablas o, de otra red,
 * una conversacion que pasa a tener algo sin leer (disparadores de 20261228000800).
 */
const EVENTOS: ReadonlyMap<string, WebhookPayload["type"]> = new Map([
  ["messages", "INSERT"],
  ["appointments", "INSERT"],
  ["sale_confirmations", "INSERT"],
  ["notifications", "INSERT"],
  ["conversaciones_whatsapp", "UPDATE"],
  ["conversaciones_meta", "UPDATE"],
]);

/**
 * De que tabla sale cada grupo de preferencia. Faltan dos, que lo deciden fila por
 * fila (grupoDe): los mensajes, por quien los escribe, y la campana, por su tipo. Lo
 * de otra red lo escribe siempre una persona.
 *
 * Los grupos son los del catalogo de la app
 * (apps/web/lib/notificaciones/claves.ts). Esta es la TERCERA copia de esas
 * cadenas y la unica que TypeScript no puede vigilar: este archivo corre en
 * Deno, no comparte tsconfig ni alias con apps/web, asi que un renombre alla no
 * rompe nada aqui — solo deja de casar. Al tocar los grupos hay que venir.
 *
 * Del catalogo solo falta «novedades», que todavia no tiene quien empuje nada: su
 * preferencia se guarda y vale el dia que exista el emisor
 * (docs/AUDITORIA-push-2026-09-16.md, secciones 3 y 6).
 */
const GRUPOS_DE_PREFERENCIA: Record<string, string> = {
  appointments: "ventas",
  sale_confirmations: "ventas",
  conversaciones_whatsapp: "chat",
  conversaciones_meta: "chat",
};

/** El grupo que calla este aviso. */
function grupoDe({ table, record }: WebhookPayload): string | undefined {
  if (table === "messages") return interruptorDelMensaje(record);
  if (table === "notifications") return AVISOS_DE_LA_CAMPANA.get(record.tipo)?.interruptor;
  return GRUPOS_DE_PREFERENCIA[table];
}

/** Lo mas que tarda el envio con sus reintentos, y lo que se le guarda a FCM si Google se atora. */
const TOPE_DE_ENVIO_MS = 10_000;
const RESERVA_PARA_FCM_MS = 3_000;

serve(conAviso("send-push", async (req, anotar) => {
  // Manejar solicitudes CORS (preflight)
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  // LA PUERTA, QUE NO EXISTIA.
  //
  // Esta funcion esta desplegada con verify_jwt apagado, asi que la pasarela
  // no comprueba nada, y el cuerpo tampoco comprobaba nada: leia el JSON y
  // pasaba directo a consultar la base con la llave service_role.
  //
  // Comprobado contra produccion el 27-ago-2026, sin ninguna cabecera de
  // autorizacion:
  //
  //   POST /functions/v1/send-push  ->  500 {"error":"Chat not found"}
  //   POST /functions/v1/expire-confirmations -> 401 {"error":"unauthorized"}
  //
  // Ese "Chat not found" solo se puede generar DESPUES de consultar
  // public.chats con la service_role. O sea que la peticion anonima ejecuto el
  // cuerpo entero. Quien conozca un chat_id y un autor_id reales -- y los
  // conoce cualquiera de los dos participantes de un chat -- podia mandar una
  // notificacion push con el texto que quisiera a la pantalla de bloqueo de la
  // otra persona. Es un vector de phishing, no solo ruido.
  //
  // Se valida contra el mismo bearer que ya mandan los triggers: las funciones
  // call_send_push_* envian 'Bearer ' || vault.decrypted_secrets.service_role_key
  // (ver migracion 20260826090000). PUSH_WEBHOOK_SECRET es la salida por si se
  // prefiere un secreto propio en vez de reutilizar la llave de servicio.
  //
  // NO falla abierto si no hay secreto configurado. Un guardian que se aparta
  // cuando no sabe que hacer no es un guardian, y de eso ya hubo bastante hoy:
  // delete_user_data borraba cuentas de cualquiera exactamente por eso.
  const esperados = [
    Deno.env.get("PUSH_WEBHOOK_SECRET"),
    Deno.env.get("SB_SECRET_KEY"),
  ].filter((s): s is string => typeof s === "string" && s.length > 0);

  if (esperados.length === 0) {
    console.error("send-push: ni PUSH_WEBHOOK_SECRET ni SB_SECRET_KEY configurados");
    anotar("sin_configurar");
    return new Response(JSON.stringify({ error: "not configured" }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 500,
    });
  }

  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!bearer || !esperados.some((s) => igualEnTiempoConstante(bearer, s))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 401,
    });
  }

  // Lo que se le dice a Sentry si algo de aqui abajo lanza.
  let paso: string | null = "peticion";
  const fallosDeFcm: unknown[] = [];
  try {
    const payload: WebhookPayload = await req.json();

    const evento = EVENTOS.get(payload.table);
    if (!evento || payload.type !== evento) {
      return new Response(JSON.stringify({ error: "Unsupported table/event" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 400,
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SB_SECRET_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseKey);

    // Aqui, a quien le llega y que abre. Lo que dice lo arma textos.ts.
    let receiverId: string | null = null;
    let pushUrl = "/";
    let targetId = payload.record.id; // Just for logging/response

    if (payload.table === "messages") {
        const message = payload.record;
        if (!message.autor_id) {
            return new Response(JSON.stringify({ ignored: true, reason: "System message" }), {
                headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
        }
        if (yaSuenaPorOtroLado(message)) {
            return new Response(JSON.stringify({ ignored: true, reason: "Rings with its own row" }), {
                headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
        }
        paso = "chat";
        const { data: chat, error: errorDelChat } = await supabase
          .from("chats")
          .select("comprador_id, vendedor_id")
          .eq("id", message.chat_id)
          .single();

        // No hay fila: borraron el chat mientras salia el aviso. No es una falla.
        if (errorDelChat?.code === "PGRST116") paso = null;
        if (!chat) throw Object.assign(new Error("Chat not found"), { code: errorDelChat?.code });

        receiverId = message.autor_id === chat.comprador_id ? chat.vendedor_id : chat.comprador_id;
        pushUrl = `/chat/${message.chat_id}`;

    } else if (payload.table === "appointments") {
        const appointment = payload.record;
        // INSERT en appointments lo dispara el comprador desde
        // appointment-scheduler.tsx → notificar al vendedor (seller_id).
        receiverId = appointment.seller_id;
        pushUrl = `/citas`;

    } else if (payload.table === "sale_confirmations") {
        const sale = payload.record;
        if (await esVentaRepetida(supabase, sale)) {
            return new Response(JSON.stringify({ ignored: true, reason: "Same sale proposed moments ago" }), {
                headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
        }
        // Notificamos al que NO inició la confirmación
        receiverId = sale.initiated_by === sale.buyer_id ? sale.seller_id : sale.buyer_id;
        pushUrl = await abrirVenta(supabase, sale);

    } else if (payload.table === "notifications") {
        // La fila de la campana ya trae para quien es.
        const aviso = payload.record;
        const campana = AVISOS_DE_LA_CAMPANA.get(aviso.tipo);
        if (!campana) {
            return new Response(JSON.stringify({ error: "Unsupported notification type" }), {
                headers: { ...corsHeaders, "Content-Type": "application/json" },
                status: 400,
            });
        }
        receiverId = aviso.user_id;
        pushUrl = campana.abre(aviso.data ?? {});

    } else if (payload.table === "conversaciones_whatsapp" || payload.table === "conversaciones_meta") {
        // Le escribieron a la cuenta que esta tienda tiene conectada.
        const conversacion = payload.record;
        receiverId = conversacion.negocio_id;
        pushUrl = `/chat/${payload.table === "conversaciones_whatsapp" ? "whatsapp" : "redes"}/${conversacion.id}`;
    }

    if (!receiverId) {
        return new Response(JSON.stringify({ error: "Could not determine receiverId" }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 400,
        });
    }

    // LA PREFERENCIA DE QUIEN LO RECIBE, QUE ES LO QUE NADIE MIRABA.
    //
    // La pantalla de /configuracion/notificaciones lleva cuatro interruptores y
    // hasta aqui no gobernaban nada: esta funcion construia el mensaje leyendo
    // solo fcm_token y nombre, y public.acepta_notificacion —creada justo para
    // esto en la migracion 20260916180000— no tenia un solo llamador en el
    // repo. O sea que la pantalla prometia un control que el backend no
    // ejercia, que es peor que no tener la pantalla.
    //
    // Se pregunta ANTES de leer sus telefonos: si la persona lo tiene apagado
    // no hacen falta.
    const grupo = grupoDe(payload);
    if (!grupo) {
      // Hoy no puede pasar: las demas tablas de EVENTOS estan en el mapa.
      // Si alguien anade otra y se olvida del mapa, el push sale sin
      // consultar la preferencia — y que eso no sea silencioso es justo la
      // leccion de esta area.
      console.error(
        "send-push: tabla aceptada sin grupo de preferencia, se envia sin consultarla: " +
          payload.table,
      );
    } else {
      const { data: quiere, error: errorPreferencia } = await supabase.rpc(
        "acepta_notificacion",
        { p_user_id: receiverId, p_tipo: grupo },
      );

      if (errorPreferencia) {
        // FALLA ABIERTO A PROPOSITO (DECISION 3 de la migracion): si la
        // preferencia no se puede leer —red, un EXECUTE que se perdio en una
        // rotacion de llaves, la funcion todavia sin desplegar— se manda. Un
        // sistema de preferencias que se traga el mensaje de quien quiere
        // comprarte hace mas dano que un aviso de mas.
        //
        // Pero se deja constancia: sin esto, un REVOKE accidental dejaria de
        // respetar las preferencias de todo el mundo y el sintoma seria que
        // todo funciona.
        console.error(
          "send-push: no se pudo leer la preferencia, se envia igual",
          JSON.stringify({
            grupo,
            code: errorPreferencia.code ?? null,
            message: errorPreferencia.message ?? null,
            details: errorPreferencia.details ?? null,
          }),
        );
        anotar("preferencia", errorPreferencia);
      } else if (quiere === false) {
        // === false y no !quiere: clave ausente y perfil ausente devuelven
        // true, y un null por cualquier rareza NO es un "no quiere".
        return new Response(
          JSON.stringify({ ignored: true, reason: `Preference off: ${grupo}` }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 200,
          },
        );
      }
    }

    paso = "telefonos";
    const telefonos = await leerTelefonos(supabase, receiverId);
    if (telefonos.length === 0) {
        return new Response(JSON.stringify({ ignored: true, reason: "User has no FCM token" }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 200, 
        });
    }

    // 3. Enviar Push Notification vía Firebase Cloud Messaging (FCM HTTP v1 API)
    paso = "credencial";
    const serviceAccountRaw = Deno.env.get("FIREBASE_SERVICE_ACCOUNT");
    if (!serviceAccountRaw) throw new Error("Missing FIREBASE_SERVICE_ACCOUNT environment variable");

    const serviceAccount = JSON.parse(serviceAccountRaw);
    // El globo con los pendientes reales se cuenta en paralelo con el token de
    // Google; si el conteo falla, null y el globo no se toca (avisos.ts). El
    // nombre y el producto se leen aqui, cuando ya se sabe que el aviso sale.
    const limite = performance.now() + TOPE_DE_ENVIO_MS;
    paso = "google";
    const [token, badge, texto] = await Promise.all([
      getGoogleAccessToken(serviceAccount, limite - RESERVA_PARA_FCM_MS),
      contarNoLeidos(supabase, receiverId),
      textoDelAviso(supabase, payload.table, payload.record),
    ]);

    const fcmUrl = `https://fcm.googleapis.com/v1/projects/${serviceAccount.project_id}/messages:send`;
    
    const fcmPayload = (telefono: string) => ({
      message: {
        token: telefono,
        notification: {
          title: texto.titulo,
          body: texto.cuerpo,
        },
        data: {
          url: pushUrl,
          recordId: targetId
        },
        // El id del hecho como etiqueta: si FCM recibio el primero pero no
        // contesto, el reenvio ocupa su lugar en la pantalla, no se suma.
        android: {
          priority: 'high',
          notification: {
            channel_id: 'default',
            tag: targetId,
          },
        },
        apns: {
          headers: {
            'apns-priority': '10',
            'apns-push-type': 'alert',
            'apns-collapse-id': targetId,
          },
          payload: {
            // Antes badge: 1 fijo: el icono decia 1 aunque hubiera 5 pendientes.
            aps: construirAps(texto.titulo, texto.cuerpo, badge),
          },
        },
      }
    });

    paso = "fcm";
    // Cada telefono reintenta por su cuenta: al que ya le entro no se le repite.
    const envios = await avisarTelefonos(supabase, receiverId, telefonos, (telefono) =>
      conReintentos((signal) => fetch(fcmUrl, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(fcmPayload(telefono)),
        signal,
      }), limite), (motivo) => fallosDeFcm.push(motivo));

    // Un 500 no repite el aviso (pg_net llama una sola vez): deja el fallo a la vista.
    if (envios.includes("fallo")) throw new Error("FCM request failed");
    if (!envios.includes("enviado")) {
        return new Response(JSON.stringify({ ignored: true, reason: "Token unregistered, cleared" }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 200,
        });
    }

    return new Response(JSON.stringify({ success: true, targetId }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 200,
    });
  } catch (error) {
    console.error(error);
    // De varios telefonos sale el primer motivo: una credencial mala los rechaza a todos igual.
    anotar(paso, fallosDeFcm[0] ?? error, fallosDeFcm.length || undefined);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 500,
    });
  }
}));

// Helper para generar el Access Token OAuth2 para Firebase en Deno
async function getGoogleAccessToken(serviceAccount: any, limite: number) {
    // Implementación usando Web Crypto API pura en Deno para crear el JWT de Google
    const header = {
        alg: "RS256",
        typ: "JWT",
        kid: serviceAccount.private_key_id
    };
    
    const now = Math.floor(Date.now() / 1000);
    const claim = {
        iss: serviceAccount.client_email,
        sub: serviceAccount.client_email,
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600,
        scope: "https://www.googleapis.com/auth/cloud-platform"
    };

    const encoder = new TextEncoder();
    const base64UrlEncode = (obj: any) => btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    
    const unsignedToken = `${base64UrlEncode(header)}.${base64UrlEncode(claim)}`;
    
    // Importar la llave privada
    const pemHeader = "-----BEGIN PRIVATE KEY-----";
    const pemFooter = "-----END PRIVATE KEY-----";
    const pemContents = serviceAccount.private_key.substring(
        serviceAccount.private_key.indexOf(pemHeader) + pemHeader.length,
        serviceAccount.private_key.indexOf(pemFooter)
    ).replace(/\s/g, '');
    
    const binaryDerString = atob(pemContents);
    const binaryDer = new Uint8Array(binaryDerString.length);
    for (let i = 0; i < binaryDerString.length; i++) {
        binaryDer[i] = binaryDerString.charCodeAt(i);
    }
    
    const key = await crypto.subtle.importKey(
        "pkcs8",
        binaryDer,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["sign"]
    );
    
    // Firmar
    const signature = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        key,
        encoder.encode(unsignedToken)
    );
    
    const signedBase64 = btoa(String.fromCharCode(...new Uint8Array(signature)))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        
    const jwt = `${unsignedToken}.${signedBase64}`;
    
    // Solicitar el access_token
    const res = await conReintentos((signal) => fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
        signal,
    }), limite);
    
    const data = await res.json();
    if (!data.access_token) {
        throw Object.assign(new Error(data.error_description || data.error || `Google token: ${res.status}`), { status: res.status });
    }
    return data.access_token;
}
