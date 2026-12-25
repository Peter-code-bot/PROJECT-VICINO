import { notFound, redirect } from "next/navigation";
import { z } from "zod";

import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { NOMBRE_DE_RED, nombreDeContacto, redDe } from "@/lib/redes/presentacion";
import { createClient } from "@/lib/supabase/server";
import type { EstadoCanal, MensajeHilo } from "../../whatsapp/hilo-whatsapp";
import { HiloRedes } from "../hilo-redes";

export const metadata = { title: "Conversación" };

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ antes?: string | string[] }>;
}

const MENSAJES_POR_HILO = 300;

/** Soltada va antes que en pausa: aunque el equipo quite la pausa, por ahi ya no se contesta. */
function estadoDe(canal: { estado: string; conexion?: string } | null): EstadoCanal {
  if (!canal) return "desconocido";
  if (canal.conexion === "desconectada") return "desconectado";
  return canal.estado === "activo" ? "activo" : "pausado";
}

/** Se carga igual que la de WhatsApp (../../whatsapp/[id]/page.tsx), que explica cada decision. */
export default async function ConversacionDeRedPage({ params, searchParams }: Props) {
  if (!BANDEJA_META_ACTIVA) notFound();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const antes = z.iso.datetime({ offset: true }).safeParse((await searchParams).antes).data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/chat/redes/${id}`);

  // La RLS solo devuelve las del negocio con sesion: una ajena es un 404.
  const { data: conversacion } = await supabase
    .from("conversaciones_meta")
    .select("id, canal_id, plataforma, nombre_perfil, usuario_perfil, ultimo_mensaje_at, ultimo_entrante_at, no_leidos, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (!conversacion) notFound();
  if (conversacion.ultimo_mensaje_at === null) redirect("/chat");

  const recientes = supabase
    .from("mensajes_meta")
    .select("id, direccion, tipo, texto, estado, error_codigo, marca_tiempo")
    .eq("conversacion_id", id)
    .order("marca_tiempo", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(MENSAJES_POR_HILO + 1);
  const [{ data: canal }, mensajes] = await Promise.all([
    // Con «*»: `conexion` llega con la migracion 20261228000000.
    supabase.from("canales_meta").select("*").eq("id", conversacion.canal_id).maybeSingle(),
    antes ? recientes.lte("marca_tiempo", antes) : recientes,
  ]);

  const filas = (mensajes.data ?? []) as MensajeHilo[];
  const red = redDe(conversacion.plataforma);
  const usuario = conversacion.usuario_perfil;
  const hayPorLeer = conversacion.no_leidos > 0 && !antes && !mensajes.error;

  return (
    <HiloRedes
      key={conversacion.id}
      red={red}
      conversacionId={conversacion.id}
      nombre={nombreDeContacto(conversacion)}
      numero={usuario ? `${NOMBRE_DE_RED[red]} · @${usuario}` : NOMBRE_DE_RED[red]}
      ultimoEntranteAt={conversacion.ultimo_entrante_at}
      estadoCanal={estadoDe(canal)}
      mensajes={filas.slice(0, MENSAJES_POR_HILO).reverse()}
      errorCarga={Boolean(mensajes.error)}
      anterioresDesde={filas[MENSAJES_POR_HILO]?.marca_tiempo ?? null}
      viendoAnteriores={Boolean(antes)}
      porLeer={hayPorLeer ? conversacion.updated_at : null}
    />
  );
}
