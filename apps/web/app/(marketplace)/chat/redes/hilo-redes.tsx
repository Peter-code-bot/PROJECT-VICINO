"use client";

import {
  LARGO_DE_RED,
  etiquetaVentanaDeRed,
  mensajeParaUsuarioDeRed,
  textoDeMensajeDeRed,
  yaNoEstaConectada,
  type Red,
} from "@/lib/redes/presentacion";
import { HiloWhatsApp, type CanalDeHilo, type PropsDeHilo } from "../whatsapp/hilo-whatsapp";
import { marcarLeidaRedes, responderRedes } from "./actions";

const canalDe = (red: Red, pausado: string, burbuja: string): CanalDeHilo => ({
  red,
  ruta: "/chat/redes",
  tablaMensajes: "mensajes_meta",
  tablaConversaciones: "conversaciones_meta",
  ...LARGO_DE_RED[red],
  responder: responderRedes,
  marcarLeida: marcarLeidaRedes,
  etiquetaVentana: (ventana) => etiquetaVentanaDeRed(red, ventana),
  textoDeMensaje: textoDeMensajeDeRed,
  mensajeParaUsuario: (codigo) => mensajeParaUsuarioDeRed(red, codigo),
  avisos: {
    pausado: `${pausado} Los mensajes que te lleguen se siguen guardando.`,
    desconectado: yaNoEstaConectada(red),
    desconocido: "No se pudo comprobar el estado de tu cuenta. Vuelve a entrar en un momento; si sigue así, avisa al equipo de VICINO.",
  },
  burbuja,
});

const CANALES: Record<Red, CanalDeHilo> = {
  instagram: canalDe("instagram", "Tu Instagram está en pausa: no puedes responder hasta que el equipo de VICINO lo reactive.", "bg-pink-700"),
  messenger: canalDe("messenger", "Tu página de Facebook está en pausa: no puedes responder hasta que el equipo de VICINO la reactive.", "bg-blue-700"),
};

/** El hilo de WhatsApp con lo que cambia en Instagram y Messenger. */
export function HiloRedes({ red, ...hilo }: PropsDeHilo & { red: Red }) {
  return <HiloWhatsApp {...hilo} canal={CANALES[red]} />;
}
