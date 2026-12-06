import { z } from "zod";
import { opaqueId } from "./contrato";

const purchaseKeySchema = z.string().uuid();

export function chatEntryRequest(sellerId: string, productId?: string, intent?: string, key?: string) {
  const compra = intent === "buy" && !!opaqueId(productId) && purchaseKeySchema.safeParse(key).success;
  return { sellerId, productId, intencion: compra ? "compra" as const : "contacto" as const, clave: compra ? key : undefined };
}

export function chatEntryDestination(chatId: string, productId?: string, intent?: string, key?: string): string {
  const query = new URLSearchParams();
  const product = opaqueId(productId);
  const { intencion } = chatEntryRequest("", productId, intent, key);
  if (product && intencion === "contacto") query.set("consultaProducto", product);
  if (intent === "buy" && intencion === "contacto") query.set("sinIntencion", "1");
  return `/chat/${chatId}${query.size ? `?${query}` : ""}`;
}
