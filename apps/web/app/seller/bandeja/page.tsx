import { redirect } from "next/navigation";

// La bandeja de WhatsApp se unio al chat principal: las conversaciones de
// WhatsApp aparecen en /chat junto a los demas chats, con su etiqueta. Esta
// ruta solo queda para que los enlaces viejos no den 404.
export default function BandejaWhatsAppAntigua() {
  redirect("/chat");
}
