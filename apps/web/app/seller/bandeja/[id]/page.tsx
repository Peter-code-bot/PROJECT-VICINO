import { notFound, redirect } from "next/navigation";

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Enlaces viejos de la bandeja: la conversacion ahora vive en /chat/whatsapp/[id].
export default async function ConversacionWhatsAppAntigua({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!RE_UUID.test(id)) notFound();
  redirect(`/chat/whatsapp/${id}`);
}
