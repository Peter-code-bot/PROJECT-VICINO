import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { bandejaUnificadaActiva } from "@/lib/chat/bandeja-unificada";
import { cargarChat } from "@/lib/chat/cargar-chat";
import { LISTA_SIN_ESE_CHAT } from "@/lib/chat/sin-ese-chat";
import { ChatDeOtraCuenta } from "./chat-de-otra-cuenta";
import { ChatWindow } from "./chat-window";
import type { SalesSeed } from "@/hooks/use-deferred-sales";
import { opaqueId } from "@/lib/atribucion/contrato";
import { claveCompra } from "@/lib/atribucion/chat-entry";
import { CapturaCompra } from "./captura-compra";

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ intentFailed?: string; sinIntencion?: string; consultaProducto?: string; k?: string | string[] }>;
}

const ERROR_DE_CARGA: Record<"chat" | "mensajes", string> = {
  chat: "No se pudo cargar la conversación. Intenta de nuevo.",
  mensajes: "No se pudieron cargar los mensajes. Intenta de nuevo.",
};

export async function generateMetadata() {
  return { title: "Chat" };
}

export default async function ChatDetailPage({ params, searchParams }: Props) {
  const { id: chatId } = await params;
  // chat/page.tsx redirige aqui con ?intentFailed=1 cuando el mensaje
  // automatico de "quiere comprar" no se pudo insertar. El aviso tiene que
  // vivir DENTRO de ChatWindow: chat/[id]/layout.tsx es un flex column de
  // altura fija con overflow-hidden y ChatWindow monta con h-full, asi que
  // un hermano encima lo desbordaria y quedaria recortado.
  const { intentFailed, sinIntencion, consultaProducto, k } = await searchParams;
  const supabase = await createClient();

  // `getUser()` VA SOLO Y VA PRIMERO. NO LO CORRAS A LA VEZ QUE cargarChat()
  // NI LO METAS EN SU Promise.all.
  //
  // Cuando el access token esta vencido, getUser() lo REFRESCA y reescribe la
  // cookie. Cualquier consulta que salga a la vez que el refresco viaja con el
  // token viejo, se come un 401 y devuelve `data: null` — o sea que un chat
  // legitimo se daria por borrado de forma intermitente, y solo para sesiones
  // largas. Ese viaje extra es el precio de la correccion.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login?next=/chat");

  // La carga vive en lib/chat/cargar-chat.ts, que tambien corre en el
  // navegador; aqui solo se traduce su resultado.
  const resultado = await cargarChat({ supabase, userId: user.id }, { chatId, consultaProducto });
  if (resultado.estado === "no_encontrado") {
    // Con la bandeja unificada el chat puede ser de otra cuenta guardada en el
    // telefono: lo resuelve el cascaron en el navegador, sin consultar nada mas
    // aqui (D9). La llave lo rehace si cambian la cuenta activa o el chat.
    if (bandejaUnificadaActiva()) return <ChatDeOtraCuenta key={`${user.id}:${chatId}`} chatId={chatId} activa={user.id} />;
    redirect(LISTA_SIN_ESE_CHAT);
  }
  if (resultado.estado === "error") throw new Error(ERROR_DE_CARGA[resultado.motivo]);

  const ventana = (
    <ChatWindow
      key={`${user.id}:${chatId}`}
      {...resultado.datos}
      initialSaleConfirmations={[]}
      readinessToken={crypto.randomUUID()}
      buyIntentFailed={intentFailed === "1"}
      missingPurchaseIntent={sinIntencion === "1"}
    />
  );
  const clave = claveCompra(k);
  return clave && !intentFailed && !sinIntencion && !consultaProducto
    ? <><CapturaCompra key={`${user.id}:${chatId}:${clave}`} chatId={chatId} clave={clave} />{ventana}</>
    : ventana;
}
