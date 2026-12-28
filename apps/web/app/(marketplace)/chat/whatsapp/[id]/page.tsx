import { PostgrestError } from "@supabase/supabase-js";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import { nombreDeCliente, usuarioONumero } from "@/lib/whatsapp/presentacion";
import { estadoDelCanal } from "../../estado-del-canal";
import { HiloWhatsApp, type MensajeHilo } from "../hilo-whatsapp";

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
  // Todas las columnas, aqui y en el numero: pedir por su nombre las de 20261227000700,
  // 20261228000000 y 20261231001100 fallaria en la base de antes.
  const { data: conversacion, error } = await supabase.from("conversaciones_whatsapp").select("*").eq("id", id).maybeSingle();
  // Un fallo no es que no exista: va a la pantalla que deja reintentar.
  if (error) throw new PostgrestError(error);
  if (!conversacion) notFound();
  // Era de la misma persona que otra y se juntaron: sus mensajes estan en la que quedo.
  if (conversacion.unida_a) redirect(`/chat/whatsapp/${conversacion.unida_a}`);
  // Su tienda la borro y nadie ha vuelto a escribir en ella.
  if (conversacion.ultimo_mensaje_at === null) redirect("/chat");

  // Los mas recientes primero (y created_at desempata cuando Meta manda el
  // mismo segundo); se invierten para pintarlos en orden. Pedir los primeros
  // 300 ascendentes dejaria fuera lo nuevo en una conversacion larga. El 301 no
  // se pinta: dice que hay anteriores y desde que hora seguir.
  const recientes = supabase
    .from("mensajes_whatsapp")
    .select("id, direccion, tipo, texto, estado, error_codigo, marca_tiempo, editado_at, eliminado_at")
    .eq("conversacion_id", id)
    .order("marca_tiempo", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(MENSAJES_POR_HILO + 1);

  const [{ data: canal }, mensajesConsulta] = await Promise.all([
    supabase.from("canales_whatsapp").select("*").eq("id", conversacion.canal_id).maybeSingle(),
    // Esa hora incluida: Meta manda segundos y puede haber otro mensaje igual.
    antes ? recientes.lte("marca_tiempo", antes) : recientes,
  ]);

  // Al navegador va solo lo que se pinta: ni quien respondio ni el detalle de un error se piden.
  const filas = (mensajesConsulta.data ?? []).map((m): MensajeHilo => ({
    id: m.id,
    direccion: m.direccion as MensajeHilo["direccion"],
    tipo: m.tipo,
    texto: m.texto,
    estado: m.estado,
    error_codigo: m.error_codigo,
    marca_tiempo: m.marca_tiempo,
    editado_at: m.editado_at,
    eliminado_at: m.eliminado_at,
  }));
  // Su fecha cambia con cada mensaje que entra. Ver los anteriores, o que no
  // carguen, no es haber leido los nuevos.
  const hayPorLeer = conversacion.no_leidos > 0 && !antes && !mensajesConsulta.error;

  return (
    <HiloWhatsApp
      key={conversacion.id}
      conversacionId={conversacion.id}
      nombre={nombreDeCliente(conversacion)}
      numero={usuarioONumero(conversacion)}
      ultimoEntranteAt={conversacion.ultimo_entrante_at}
      estadoCanal={estadoDelCanal(canal)}
      mensajes={filas.slice(0, MENSAJES_POR_HILO).reverse()}
      errorCarga={Boolean(mensajesConsulta.error)}
      anterioresDesde={filas[MENSAJES_POR_HILO]?.marca_tiempo ?? null}
      viendoAnteriores={Boolean(antes)}
      porLeer={hayPorLeer ? conversacion.updated_at : null}
      sePuedeBorrar={"borrada_hasta" in conversacion}
    />
  );
}
