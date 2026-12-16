import { z } from "zod";
import { opaqueId } from "./contrato";

const purchaseKeySchema = z.string().uuid();

export function claveCompra(value: unknown): string | null {
  const parsed = purchaseKeySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const compraPanelHabilitado = process.env.NEXT_PUBLIC_VICINO_COMPRA_PANEL_ENABLED === "true";

export function chatEntryRequest(sellerId: string, productId?: string, intent?: string, key?: string) {
  const compra = intent === "buy" && !!opaqueId(productId) && !!claveCompra(key);
  return { sellerId, productId, intencion: compra ? "compra" as const : "contacto" as const, clave: compra ? key : undefined };
}

export function chatEntryDestination(chatId: string, productId?: string, intent?: string, key?: string, purchaseReady = false): string {
  const query = new URLSearchParams();
  const product = opaqueId(productId);
  const { intencion, clave } = chatEntryRequest("", productId, intent, key);
  if (product && intencion === "contacto") query.set("consultaProducto", product);
  if (intent === "buy" && intencion === "contacto") query.set("sinIntencion", "1");
  if (purchaseReady && clave) query.set("k", clave);
  return `/chat/${chatId}${query.size ? `?${query}` : ""}`;
}
