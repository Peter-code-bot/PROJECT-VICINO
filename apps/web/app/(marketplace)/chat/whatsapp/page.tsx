import { redirect } from "next/navigation";

// Las conversaciones de WhatsApp se listan en /chat, con los demas chats.
export default function WhatsAppIndice() {
  redirect("/chat");
}
