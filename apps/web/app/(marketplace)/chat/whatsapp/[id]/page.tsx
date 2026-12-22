import { notFound, redirect } from "next/navigation";
import { cleanDisplayName } from "@vicino/shared";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import { numeroLegible } from "@/lib/whatsapp/presentacion";
import { HiloWhatsApp, type EstadoCanal, type MensajeHilo } from "../hilo-whatsapp";

export const metadata = { title: "Conversación de WhatsApp" };

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ antes?: string | string[] }>;
}

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cuantos mensajes se cargan: los ULTIMOS, para que lo nuevo siempre aparezca. */
const MENSAJES_POR_HILO = 300;

/** ?antes= es la hora de un mensaje tal como la da la base; un Date le quitaria los microsegundos. */
const horaSchema = z.iso.datetime({ offset: true });

export default async function ConversacionWhatsAppPage({ params, searchParams }: Props) {
  if (!BANDEJA_WHATSAPP_ACTIVA) notFound();

  const { id } = await params;
  if (!RE_UUID.test(id)) notFound();
  const antes = horaSchema.safeParse((await searchParams).antes).data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/chat/whatsapp/${id}`);

  // La RLS solo devuelve conversaciones del negocio con sesion: una ajena es un 404.
  const { data: conversacion } = await supabase
    .from("conversaciones_whatsapp")
    .select("id, canal_id, wa_id, nombre_perfil, ultimo_entrante_at, no_leidos, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (!conversacion) notFound();

  // Los mas recientes primero (y created_at desempata cuando Meta manda el
  // mismo segundo); se invierten para pintarlos en orden. Pedir los primeros
  // 300 ascendentes dejaria fuera lo nuevo en una conversacion larga. El 301 no
  // se pinta: dice que hay anteriores y desde que hora seguir.
  const recientes = supabase
    .from("mensajes_whatsapp")
    .select("id, direccion, tipo, texto, estado, error_codigo, marca_tiempo")
    .eq("conversacion_id", id)
    .order("marca_tiempo", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(MENSAJES_POR_HILO + 1);

  const [canalConsulta, mensajesConsulta] = await Promise.all([
    supabase.from("canales_whatsapp").select("estado").eq("id", conversacion.canal_id).maybeSingle(),
    // Esa hora incluida: Meta manda segundos y puede haber otro mensaje igual.
    antes ? recientes.lte("marca_tiempo", antes) : recientes,
  ]);

  // Un fallo al leer el canal no es una pausa: se dice que no se pudo comprobar.
  const estadoCanal: EstadoCanal = canalConsulta.error || !canalConsulta.data
    ? "desconocido"
    : canalConsulta.data.estado === "activo"
      ? "activo"
      : "pausado";

  const filas = (mensajesConsulta.data ?? []) as MensajeHilo[];
  // Su fecha cambia con cada mensaje que entra. Ver los anteriores, o que no
  // carguen, no es haber leido los nuevos.
  const hayPorLeer = conversacion.no_leidos > 0 && !antes && !mensajesConsulta.error;
  const nombre = conversacion.nombre_perfil ? cleanDisplayName(conversacion.nombre_perfil) : numeroLegible(conversacion.wa_id);

  return (
    <HiloWhatsApp
      key={conversacion.id}
      conversacionId={conversacion.id}
      nombre={nombre}
      numero={numeroLegible(conversacion.wa_id)}
      ultimoEntranteAt={conversacion.ultimo_entrante_at}
      estadoCanal={estadoCanal}
      mensajes={filas.slice(0, MENSAJES_POR_HILO).reverse()}
      errorCarga={Boolean(mensajesConsulta.error)}
      anterioresDesde={filas[MENSAJES_POR_HILO]?.marca_tiempo ?? null}
      viendoAnteriores={Boolean(antes)}
      porLeer={hayPorLeer ? conversacion.updated_at : null}
    />
  );
}
