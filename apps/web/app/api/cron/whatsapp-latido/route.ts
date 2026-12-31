import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { NOMBRE_DE_RED } from "@/lib/redes/estados-de-conexion";
import { createAdminClient } from "@/lib/supabase/admin";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import { resumenIngestaSchema } from "@/lib/whatsapp/webhook-schema";
import type { Json } from "@/types/database.types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HORA_MS = 60 * 60 * 1000;
const DIA_MS = 24 * HORA_MS;
/**
 * Aunque Vercel se salte una corrida, la siguiente todavia avisa. La hora de mas
 * es porque cada corrida puede salir hasta 59 minutos tarde.
 */
const TOPE_DE_SILENCIO_MS = 3 * DIA_MS + HORA_MS;

/**
 * Lo ultimo que recibio es de hace uno a tres dias: se acaba de callar. Lo que
 * lleva mas tiempo asi ya se aviso, y lo que nunca ha recibido nada no se usa,
 * como el numero de prueba de Meta: ninguno de los dos avisa cada dia.
 */
function seAcabaDeCallar(ultimo: string | null | undefined, ahora: number): boolean {
  if (!ultimo) return false;
  const silencio = ahora - Date.parse(ultimo);
  return silencio > DIA_MS && silencio <= TOPE_DE_SILENCIO_MS;
}

/** Una cuenta conectada, o un numero de WhatsApp. */
interface Canal {
  id: string;
  estado: string;
  conexion: string | null;
  /** Cuando le escribieron por ultima vez; nada, si nunca. */
  ultimo: string | null | undefined;
}
/** Lo mas reciente que recibio alguno de estos; 0 si ninguno ha recibido nada. */
const loUltimoDe = (canales: readonly Canal[]) => Math.max(0, ...canales.map(({ ultimo }) => Date.parse(ultimo ?? "") || 0));

/** Lo que se leyo de una red. */
interface Leida {
  canales: Canal[];
  /** Lo ultimo que mando Meta, de cualquiera, y que hizo la base con eso. */
  aviso: { recibido_at: string; resultado: Json | null } | undefined;
  /** Si de lo ultimo que mando Meta se sabe que era de alguna que ya no esta. */
  eraDeUnaQuitada: (conectados: readonly Canal[]) => boolean;
}

function medir({ canales, aviso, eraDeUnaQuitada }: Leida, ahora: number) {
  const conectados = canales.filter(({ conexion }) => conexion !== "desconectada");
  const desconectados = canales.filter(({ conexion }) => conexion === "desconectada");
  const activos = conectados.filter(({ estado }) => estado === "activo");
  const callados = activos.filter(({ ultimo }) => seAcabaDeCallar(ultimo, ahora));
  const traia = resumenIngestaSchema.safeParse(aviso?.resultado).data;
  // Si lo ultimo que llego era de uno que su tienda desconecto, que Meta calle no dice nada de los demas: se miran uno por uno.
  // Desde las migraciones 20261228001000 y 20261231000600 eso ya no mueve su conversacion, y solo se sabe por lo que conto ese aviso.
  const eraDelDesconectado = loUltimoDe(desconectados) > loUltimoDe(activos) || Boolean(traia?.sin_canal || traia?.desconectados);
  const sinAvisos = activos.length > 0 && !eraDelDesconectado && !eraDeUnaQuitada(conectados) && seAcabaDeCallar(aviso?.recibido_at, ahora);
  return { activos, callados, sinAvisos, ultimo: aviso?.recibido_at };
}

type Admin = ReturnType<typeof createAdminClient>;

async function leerWhatsApp(supabase: Admin, ahora: number): Promise<Leida> {
  const suConversacion = { referencedTable: "conversaciones_whatsapp" };
  const [canales, recibidos] = await Promise.all([
    // Cada numero con la conversacion donde le escribieron por ultima vez. Con la
    // llave nombrada, porque hay dos entre estas tablas; y con «*», porque
    // `conexion` llega con la migracion 20261228000000. Tambien los que estan en
    // pausa: siguen recibiendo, y lo ultimo que llego puede ser de uno.
    supabase
      .from("canales_whatsapp")
      .select("*, conversaciones_whatsapp!conversaciones_whatsapp_canal_id_fkey(ultimo_entrante_at)")
      .lt("created_at", new Date(ahora - DIA_MS).toISOString())
      .order("ultimo_entrante_at", { ...suConversacion, ascending: false, nullsFirst: false })
      .limit(1, suConversacion),
    // Lo ultimo que mando Meta, de cualquier numero: mensajes, entregados o leidos. Y que hizo la base con eso.
    supabase.from("eventos_webhook_whatsapp").select("recibido_at, resultado, cuerpo->phone_number_ids").order("recibido_at", { ascending: false }).limit(1),
  ]);
  if (canales.error || recibidos.error) throw canales.error ?? recibidos.error;
  const [aviso] = recibidos.data;
  const deMeta = new Map(canales.data.map(({ id, phone_number_id }) => [id, phone_number_id]));
  return {
    canales: canales.data.map(({ id, estado, conexion, conversaciones_whatsapp: [reciente] }) => ({ id, estado, conexion, ultimo: reciente?.ultimo_entrante_at })),
    aviso,
    // Del que ya se quito no queda fila: lo dice su aviso, que se vacia pero conserva de que numeros era (20261231001100).
    eraDeUnaQuitada: (conectados) => {
      const numeros = aviso?.phone_number_ids;
      return Array.isArray(numeros) && numeros.length > 0 && !conectados.some(({ id }) => numeros.includes(deMeta.get(id) ?? null));
    },
  };
}

/** Instagram y Messenger: cada una tiene sus avisos en Meta, y se cae sin la otra. */
async function leerDeMeta(red: "instagram" | "messenger", supabase: Admin, ahora: number): Promise<Leida> {
  const suConversacion = { referencedTable: "conversaciones_meta" };
  const [canales, recibidos] = await Promise.all([
    supabase
      .from("canales_meta")
      .select("*, conversaciones_meta(ultimo_entrante_at)")
      .eq("plataforma", red)
      .lt("created_at", new Date(ahora - DIA_MS).toISOString())
      .order("ultimo_entrante_at", { ...suConversacion, ascending: false, nullsFirst: false })
      .limit(1, suConversacion),
    supabase.from("eventos_webhook_meta").select("recibido_at, resultado").eq("plataforma", red).order("recibido_at", { ascending: false }).limit(1),
  ]);
  if (canales.error || recibidos.error) throw canales.error ?? recibidos.error;
  return {
    canales: canales.data.map(({ id, estado, conexion, conversaciones_meta: [reciente] }) => ({ id, estado, conexion, ultimo: reciente?.ultimo_entrante_at })),
    aviso: recibidos.data[0],
    // Estos avisos no guardan de que cuenta eran. Si ninguna de las que siguen se acaba de callar, era de una que se quito.
    eraDeUnaQuitada: (conectados) => !conectados.some(({ ultimo }) => seAcabaDeCallar(ultimo, ahora)),
  };
}

const ACCION = "cron_whatsapp_latido";

interface Vigilada {
  /** Como sale en la respuesta y en la huella. WhatsApp va sin clave: es como salia antes de las otras. */
  clave?: "instagram" | "messenger";
  nombre: string;
  una: string;
  leer: (supabase: Admin, ahora: number) => Promise<Leida>;
}
const DE_META = (["instagram", "messenger"] as const).map((red): Vigilada => ({
  clave: red, nombre: NOMBRE_DE_RED[red], una: "una cuenta activa", leer: (supabase, ahora) => leerDeMeta(red, supabase, ahora),
}));
const VIGILADAS: readonly Vigilada[] = [
  ...(BANDEJA_WHATSAPP_ACTIVA ? [{ nombre: "WhatsApp", una: "un numero activo", leer: leerWhatsApp }] : []),
  ...(BANDEJA_META_ACTIVA && CONECTAR_REDES_ACTIVO ? DE_META : []),
];

/** Lo que se contesta de una red; null si no se pudo mirar. */
async function vigilar({ clave, nombre, una, leer }: Vigilada, supabase: Admin, ahora: number) {
  const tags = { action: ACCION, ...(clave && { red: clave }) };
  const huella = [ACCION, ...(clave ? [clave] : [])];
  let leida: Leida;
  try {
    leida = await leer(supabase, ahora);
  } catch (error) {
    Sentry.captureException(error, { tags });
    return null;
  }
  const { activos, callados, sinAvisos, ultimo } = medir(leida, ahora);
  if (sinAvisos) {
    // Con la hora de lo ultimo recibido, cada caida es otro problema. Sentry avisa
    // cuando se abre uno: en uno compartido, si nadie lo cerro, no diria nada.
    Sentry.captureMessage(`${nombre}: Meta lleva 24 horas sin mandar nada`, {
      level: "error",
      fingerprint: [...huella, String(ultimo)],
      tags,
      extra: { ultimo },
    });
  } else {
    for (const { id } of callados) {
      Sentry.captureMessage(`${nombre}: ${una} lleva 24 horas sin recibir mensajes`, {
        level: "warning",
        fingerprint: [...huella, id],
        tags,
        extra: { canal: id },
      });
    }
  }
  const cuentas = { activos: activos.length, callados: callados.length, sinAvisos };
  return clave ? { [clave]: cuentas } : cuentas;
}

/**
 * Avisa en Sentry si Meta venia mandando mensajes de una red y lleva 24 horas
 * sin mandar nada. Cuando se cae el webhook no falla nada: la bandeja solo se
 * queda quieta, y sin esto no se entera nadie. Mira WhatsApp y, con «Mis redes»
 * encendida, tambien Instagram y Messenger.
 *
 * Un numero o una cuenta que se calla mientras los demas reciben queda como
 * advertencia, porque puede ser un dia sin clientes. Lo que su tienda desconecto
 * o quito no cuenta: ya no recibe. Vercel Cron la llama una vez al dia
 * (apps/web/vercel.json), igual que a wallet-sync: el aviso llega uno o dos dias
 * despues de lo ultimo que se recibio, tres si Vercel se salta una corrida.
 */
async function revisar(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 500 });
  }
  const esperado = Buffer.from(`Bearer ${cronSecret}`);
  const recibido = Buffer.from(request.headers.get("authorization") ?? "");
  if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  if (VIGILADAS.length === 0) return NextResponse.json({ ok: true, omitido: "bandeja_apagada" });

  const ahora = Date.now();
  const supabase = createAdminClient();
  // Que no se pueda mirar una no calla lo que se vio de las otras.
  const resultados = await Promise.all(VIGILADAS.map((vigilada) => vigilar(vigilada, supabase, ahora)));
  if (resultados.includes(null)) return NextResponse.json({ ok: false, error: "query_failed" }, { status: 500 });
  return NextResponse.json(Object.assign({ ok: true }, ...resultados));
}

export const GET = revisar;
export const POST = revisar;
